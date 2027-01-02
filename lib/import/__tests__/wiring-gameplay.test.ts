import { describe, expect, it } from "vitest"
import { baseInputs, fighterClass } from "@/lib/character/__tests__/fixtures"
import { computeDerivedCharacter } from "@/lib/character/compute-derived"
import { resolveClassResourcesForClass } from "@/lib/compendium/resolve-class-resources"
import { resolveUsesAtLevel } from "@/lib/compendium/resolve-uses-config"
import type { ClassResourceRow, DndClass } from "@/lib/types"
import type { PortableLibrary } from "../portable-class-links"
import { buildWiringPack, parseWiringPack } from "../wiring-pack"
import { planWiringPack } from "../wiring-pack-plan"

function sheetValues(library: PortableLibrary, level: number) {
  const cls = library.classes![0] as unknown as DndClass
  const resources = resolveClassResourcesForClass(cls, library.class_resources as unknown as ClassResourceRow[])
  const derived = computeDerivedCharacter(baseInputs({
    primaryClassId: cls.id, classes: [cls], classLevels: [{classId: cls.id, level}],
  }))
  const charges = resources.find(pool => pool.id === "cogs")
  return {armorClass: derived.armorClass, charges: charges ? resolveUsesAtLevel(charges.uses, level) : 0}
}

describe("mechanics-only class transfers in play", () => {
  it("reproduces level-gated armor and resource progression on a different library without stacking on reapply", () => {
    const cls = {...fighterClass, name: "Clockwright", source: "Workshop", class_resources: []}
    const feature = {level: 3, name: "Brass Plating", description: "A note from the sender"}
    const library: PortableLibrary = {
      classes: [{...cls, id: "sender", features: [{...feature, linkedModifiers: [{
        instanceId: "sender-instance", catalogRefId: "cat_char_ac",
        characteristics: [{id: "sender-ac", type: "ac", mode: "flat_bonus", flatBonus: 2}],
      }]}]}],
      class_resources: [{id: "sender-pool", class_id: "sender", name: "Cogs", resource_key: "cogs", source: "Workshop",
        uses: {type: "at_level", atLevelTable: [{level: 1, count: 2}, {level: 5, count: 4}], recharges: [{rest: "long_rest"}]}}],
    }
    const recipient: PortableLibrary = {
      classes: [{...cls, id: "recipient", features: [{...feature, description: "Our local notes"}]}],
    }
    const emitted = buildWiringPack("sender", library)
    const document = parseWiringPack(JSON.parse(JSON.stringify(emitted.pack)))
    expect(sheetValues(recipient, 5)).toEqual({armorClass: 10, charges: 0})
    const changes = planWiringPack(document, recipient, {}, "pack")
    expect(changes.canApply).toBe(true)
    for (const {table, row} of changes.writes) {
      recipient[table] = [...(recipient[table] ?? []).filter(existing => existing.id !== row.id), row]
    }
    expect(recipient.classes![0].features).toMatchObject([{description: "Our local notes"}])
    expect(recipient.class_resources![0].class_id).toBe("recipient")
    const levels = [1, 3, 5]
    const expected = levels.map(level => sheetValues(library, level))
    expect(expected).toEqual([
      {armorClass: 10, charges: 2}, {armorClass: 12, charges: 2}, {armorClass: 12, charges: 4},
    ])
    expect(levels.map(level => sheetValues(recipient, level))).toEqual(expected)
    expect(planWiringPack(document, recipient, {}, "again").writes).toEqual([])
    expect(sheetValues(recipient, 5)).toEqual({armorClass: 12, charges: 4})
  })
})
