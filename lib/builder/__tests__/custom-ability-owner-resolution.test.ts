import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { resolveFeatureChoiceOptions } from "../aggregate-psionic-talents"
import { resolveAbilityChoice } from "../ability-choice-resolution"
import { filterUnlockedCustomAbilities, resolvePickedAbilityIds } from "../picked-custom-abilities"
import { validateUpgradeSelectionChange } from "../upgrade-choices"
import { collectBuilderModifierRefIds } from "@/lib/compendium/builder-modifier-refs"
import { collectSheetActions } from "@/lib/character/sheet-actions"
import { filterCustomAbilitiesForCharacterSheet, filterFeatureTabCustomAbilities, type CharacterSheetAbilityContext } from "@/lib/character/filter-sheet-custom-abilities"
import type { CustomAbility, DndClass, Feature, Subclass } from "@/lib/types"

type SeedAbility = {name: string; source: string; source_name: string; level_requirement: number; prerequisite?: string}
const inventorPack = JSON.parse(readFileSync("lib/seed-packs/kibbles-tasty/kibbles-inventor-class.json", "utf8"))
const cloaks: CustomAbility[] = (inventorPack.abilities as SeedAbility[])
  .filter(row => row.name === "Cloaking Device")
  .map(row => ({
    name: row.name, source: row.source, level_requirement: row.level_requirement,
    description: null, characteristics: null, uses: null, show_in_builder: true, icon: null,
    creator_url: null, created_at: "", updated_at: "",
    id: row.source_name + "-cloak", attached_to_type: "subclass", attached_to_id: row.source_name + "-id",
    prerequisites: row.prerequisite ?? null, ability_role: "upgrade",
    linked_modifiers: [{instanceId: row.source_name, catalogRefId: "cat_char_ac", characteristics: [{
      id: "ac", type: "ac", mode: "flat_bonus", flatBonus: row.level_requirement,
    }]}],
  }))

const feature: Feature = {
  name: "Upgrades", level: 1, description: "", choices: {category: "Upgrades", optionsSource: "class_upgrades", options: [], count: 1},
}
const inventor = {id: "inventor-id", name: "Inventor", source: "Kibbles Tasty", features: [feature]} as DndClass
const golem = {id: "Golemsmith-id", name: "Golemsmith", class_id: inventor.id, source: inventor.source} as Subclass
const scope = {classIds: [inventor.id], classNames: [inventor.name], subclassId: golem.id, subclassName: golem.name, source: inventor.source}
const sheet: CharacterSheetAbilityContext = {
  classIds: scope.classIds, classNames: scope.classNames, subclassIds: [golem.id], subclassNames: [golem.name],
  speciesId: null, speciesName: null, backgroundId: null, backgroundName: null, featIds: [], featNames: [],
  equipmentIds: [], equipmentCategories: [], spellIds: [],
}

describe("ability picks with colliding names", () => {
  for (const rows of [cloaks, [...cloaks].reverse()]) {
    it(`shows and applies only the Golemsmith's level-five Cloaking Device when ${rows[0].id} is first`, () => {
      const params = {...scope, classLevel: 5, customAbilities: rows, featureChoicePicks: {}}
      expect(resolveFeatureChoiceOptions(feature, params).map(row => row.name)).toEqual(["Cloaking Device"])
      const inline = {...feature, choices: {...feature.choices!, optionsSource: null, options: [{name: "Cloaking Device", description: ""}]}}
      expect(resolveFeatureChoiceOptions(inline, params)).toHaveLength(1)
      expect(resolveFeatureChoiceOptions(inline, {...params, subclassId: "Warsmith-id", subclassName: "Warsmith"})).toEqual([])
      expect(validateUpgradeSelectionChange({scope, classLevel: 5, customAbilities: rows, next: ["Cloaking Device"]})).toEqual({ok: true})
      const featureChoicePicks = {"inventor-id:L1:Upgrades": ["Cloaking Device"]}
      const mods = collectBuilderModifierRefIds({
        classLevels: [{classId: inventor.id, level: 5}], classes: [inventor], subclasses: [golem],
        subclassByClassId: {[inventor.id]: golem.id}, featureChoicePicks, customAbilities: rows,
        catalog: [], speciesTraitPicks: {}, selectedFeatIds: [], feats: [],
      })
      expect(mods.filter(m => m.type === "ac")).toMatchObject([{flatBonus: 5}])
      const selectedAbilityIds = resolvePickedAbilityIds(rows, {featureChoicePicks,
        owners: [{row: {class_id: inventor.id, subclass_id: golem.id}, class: inventor, subclass: golem}]})
      expect(filterCustomAbilitiesForCharacterSheet(rows, {...sheet, selectedAbilityIds}).map(row => row.id)).toEqual(["Golemsmith-cloak"])
    })
  }

  it("preserves shared eligibility, honors publisher and role, and leaves an ambiguous name unresolved", () => {
    const shared = {...cloaks[0], id: "shared", name: "Eagle Eye [Maneuver]", ability_role: "knack", attached_to_type: "class",
      attached_to_id: "Vagabond-id", eligible_classes: ["Vagabond", "Warden"], source: "Mage Hand Press"} as CustomAbility
    const other = {...shared, id: "other", source: "Other Press"}
    const unrelated = {...shared, id: "other-role", ability_role: "upgrade"} as CustomAbility
    const warden = {classIds: ["warden-id"], classNames: ["Warden"], source: shared.source}
    expect(resolveAbilityChoice(shared.name, [other, unrelated, shared], [warden], "knack")?.id).toBe("shared")
    expect(resolveAbilityChoice(shared.name, [other, shared], [{...warden, source: "Homebrew"}], "knack")).toBeUndefined()
    expect(filterCustomAbilitiesForCharacterSheet([shared], {...sheet, ...warden, selectedAbilityIds: new Set(["shared"])})).toEqual([shared])
    expect(filterFeatureTabCustomAbilities([cloaks[0], cloaks[1]], {
      sheetActionCustomAbilityIds: [cloaks[0].id], sheetActionNames: ["Cloaking Device"],
    })).toEqual([cloaks[1]])
  })

  it("keeps a multiclass pick with its owning class even when both variants are eligible on the sheet", () => {
    const a = {...cloaks[0], id: "a", name: "Dodge Roll", ability_role: "knack", attached_to_type: "class", attached_to_id: "a-id"} as CustomAbility
    const b = {...a, id: "b", attached_to_id: "b-id"}
    const owners = [a, b].map(row => ({row: {class_id: row.attached_to_id!}, class: {id: row.attached_to_id, name: row.id, features: []} as unknown as DndClass}))
    expect([...resolvePickedAbilityIds([b, a], {owners, featureChoicePicks: {"a-id:L2:Tricks": [a.name]}})]).toEqual(["a"])
    expect([...resolvePickedAbilityIds([b, a], {owners, featureChoicePicks: {"a-id:L2:Tricks": [a.id]}})]).toEqual(["a"])
    expect([...resolvePickedAbilityIds([b, a], {owners, featureChoicePicks: {"a-id:L2:Tricks": [b.id]}})]).toEqual([])
    expect([...resolvePickedAbilityIds([b, a], {owners, grantedCustomAbilityNames: [a.name]})]).toEqual([])
  })

  it("recovers Captain's own Staggering Strike over a stale eligible_classes match", () => {
    const shared = {...cloaks[0], id: "vagabond", name: "Staggering Strike", source: "Mage Hand Press",
      attached_to_type: "class", attached_to_id: "vagabond-id", ability_role: "knack",
      eligible_classes: ["Vagabond", "Warden", "Captain"], execution: "Bonus Action"} as CustomAbility
    const captain = {...shared, id: "captain", attached_to_id: "captain-id", eligible_classes: ["Captain"]}
    const owner = {...scope, classIds: ["captain-id"], classNames: ["Captain"], source: "Mage Hand Press"}
    const choice = {...feature, choices: {...feature.choices!, optionsSource: "class_knacks" as const}}
    const params = {...owner, customAbilities: [shared, captain], featureChoicePicks: {}, classLevel: 8}
    expect(resolveFeatureChoiceOptions(choice, params).map(option => option.name)).toEqual([captain.name])
    expect(resolveAbilityChoice(captain.name, params.customAbilities, [owner], "knack")?.id).toBe(captain.id)
    const actions = collectSheetActions({classDetails: [{row: {class_id: "warden-id", level: 8, order: 0},
      class: {id: "warden-id", name: "Warden", features: []} as unknown as DndClass}], species: null, customAbilities: [shared]})
    expect(actions.find(a => a.customAbilityId === shared.id)?.classId).toBe("warden-id")
  })

  it("keeps an untyped Eagle Eye [Maneuver] passive on its own subclass", () => {
    const eagle = {...cloaks[0], id: "eagle", name: "Eagle Eye [Maneuver]", attached_to_id: "eagle-banner", ability_role: null}
    const deadeye = {...eagle, id: "deadeye-ability", attached_to_id: "deadeye"}
    const owner = {row: {class_id: "gunslinger", subclass_id: "deadeye"}, class: {id: "gunslinger", name: "Gunslinger"} as DndClass}
    expect(filterUnlockedCustomAbilities([eagle, deadeye], [], new Set(), [owner]).map(row => row.id)).toEqual([deadeye.id])
  })

  it("offers each equally eligible publisher with a readable label and restores the explicit row ID", () => {
    const other = {...cloaks[0], id: "other", source: "Other Press"}
    const rows = [other, cloaks[0]]
    const options = resolveFeatureChoiceOptions(feature, {...scope, source: "Custom", classLevel: 5, customAbilities: rows, featureChoicePicks: {}})
    expect(options.map(o => [o.name, o.value]).sort()).toEqual([
      ["Cloaking Device (Kibbles Tasty)", "Golemsmith-cloak"], ["Cloaking Device (Other Press)", "other"],
    ])
    const owners = [{row: {class_id: inventor.id, subclass_id: golem.id}, class: {...inventor,source:"Custom"}, subclass: {...golem,source:"Custom"}}]
    expect([...resolvePickedAbilityIds(rows, {owners, featureChoicePicks: {"inventor-id:L1:Upgrades": [other.id]}})]).toEqual([other.id])
    expect([...resolvePickedAbilityIds(rows, {owners, featureChoicePicks: {"inventor-id:L1:Upgrades": [other.name]}})]).toEqual([])
  })
})
