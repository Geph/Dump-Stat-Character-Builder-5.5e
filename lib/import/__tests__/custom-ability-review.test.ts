import { describe, expect, it } from "vitest"
import type { ImportContent } from "../content-schema"
import { buildImportCollisions } from "../import-collisions"
import { loadImportCollisionLibrary, type CollisionLibraryRow } from "../import-collision-library"
import { collectImportProposals, defaultProposalSelections } from "../import-proposals"
import { finalizeImportWithPersist } from "../prepare-import"
import { parsePortableContent, planPortableContent } from "../portable-class"
import { buildWiringPack, parseWiringPack } from "../wiring-pack"
import { planWiringPack } from "../wiring-pack-plan"

type Ability = NonNullable<ImportContent["abilities"]>[number]
const ability = (source: string, owner: string, role: Ability["ability_role"] = "upgrade"): Ability => ({
  name: "Pulse", source, source_name: owner, source_type: "class", ability_role: role,
  description: "Test ability.", level_requirement: null,
})

describe("custom ability identity through import review", () => {
  it("resolves parent-qualified subclasses and the selected publisher before comparing stored IDs", async () => {
    const row = {...ability("North", "Scout"), source_type: "subclass" as const, source: undefined}
    const content = {abilities: ["First", "Second"].map(parent_class_name => ({...row, parent_class_name}))}
    const tables: Record<string, CollisionLibraryRow[]> = {
      classes: [{id: "a", name: "First"}, {id: "b", name: "Second"}],
      subclasses: [{id: "as", name: "Scout", class_id: "a"}, {id: "bs", name: "Scout", class_id: "b"}],
      custom_abilities: [{name: "Pulse", source: "North", ability_role: "upgrade", attached_to_type: "subclass", attached_to_id: "bs"}],
    }
    const library = await loadImportCollisionLibrary(content, async table => tables[table] ?? [])
    expect(buildImportCollisions(content, library, "South")).toEqual([])
    const matches = buildImportCollisions(content, library, "North")
    expect(matches.map(match => match.abilityLabel)).toEqual([expect.stringContaining("Second")])
    expect(collectImportProposals(content).customAbilities).toHaveLength(2)
  })

  it("reviews publishers, roles and owners separately and applies a rename or skip only to the chosen row", async () => {
    const abilities = [ability("North", "Smith"), ability("South", "Smith"), ability("North", "Smith", "knack"), ability("North", "Sage")]
    const content = {abilities}
    const library = {
      ability: abilities.slice(0, 3).map(row => ({name: row.name, source: row.source, attached_to_id: "smith",
        attached_to_type: "class", ability_role: row.ability_role})),
      abilityOwners: {classes: [{id: "smith", name: "Smith"}], subclasses: []},
    }
    const collisions = buildImportCollisions(content, library)
    expect(collisions).toHaveLength(3)
    expect(new Set(collisions.map(row => row.id)).size).toBe(3)
    const selections = defaultProposalSelections(collectImportProposals(content))
    expect(new Set(selections.customAbilityIds).size).toBe(4)
    let result: ImportContent = {}
    await finalizeImportWithPersist(content, selections, "Custom", async rows => {
      result = rows
      return {totalImported: rows.abilities?.length ?? 0, breakdown: {}, warnings: []}
    }, {[collisions[0].id]: "Pulse II"}, collisions, {
      [collisions[0].id]: "rename", [collisions[1].id]: "skip", [collisions[2].id]: "update",
    })
    expect(result.abilities?.map(row => [row.name, row.source, row.source_name, row.ability_role])).toEqual([
      ["Pulse II", "North", "Smith", "upgrade"], ["Pulse", "North", "Smith", "knack"], ["Pulse", "North", "Sage", "upgrade"],
    ])
  })

  it("keeps role-specific native exports distinct and cannot apply a pack to another role", () => {
    const cls = {id: "smith", name: "Smith", source: "North"}
    const rows = ["knack", "upgrade"].map((ability_role, i) => ({
      id: ability_role, attached_to_type: "class", attached_to_id: cls.id, name: "Pulse", source: "North", ability_role,
      linked_modifiers: [{catalogRefId: "cat_char_ac", characteristics: [{type: "ac", mode: "flat_bonus", flatBonus: i + 1}]}],
    }))
    const docs = rows.map(({id: _id, ...data}) => parsePortableContent({type: "dnd-ability", version: 1, data})!)
    const library = {classes: [cls], custom_abilities: rows}
    const absent = planPortableContent(docs, {classes: [cls]})
    expect(absent.canApply).toBe(true)
    expect(new Set(absent.writes.map(write => write.row.id)).size).toBe(2)
    expect(planPortableContent(docs, library).writes).toEqual([])
    const pack = parseWiringPack(buildWiringPack(cls.id, library).pack)
    const abilityTargets = pack.targets.filter(t => t.kind === "ability")
    expect(abilityTargets.map(row => row.abilityRole).sort()).toEqual(["knack", "upgrade"])
    const target = abilityTargets.find(t => t.abilityRole === "upgrade")!
    const onlyKnack = {classes: [cls], custom_abilities: [rows[0]]}
    expect(planWiringPack({...pack, targets: [target]}, onlyKnack, {}, "test")).toMatchObject({canApply: false, writes: []})
  })
})
