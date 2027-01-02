import { describe, expect, it } from "vitest"
import { getSpellLimits } from "@/lib/builder/spell-limits"
import { getSpellSlotTable } from "@/lib/compendium/spell-slots"
import { sheetToggleDefinitionsFromNewToggles } from "@/lib/compendium/sheet-toggle-registry"
import type { DndClass, Subclass } from "@/lib/types"
import { buildWiringPack, parseWiringPack } from "../wiring-pack"
import { planWiringPack } from "../wiring-pack-plan"
import { type PortableLibrary } from "../portable-class"

const name = "Clockwright"
const source = "Table Rules"
const subclass = "Brass Guide"
const toggle = { key: "brass_guard", name: "Brass Guard", grantingFeature: "Brass Plating" }
const levels = [{ level: 1, cantrips: 2, prepared: 3, max_spell_level: 1 },
  { level: 3, cantrips: 3, prepared: 5, max_spell_level: 2 }]
const spellcasting = {ability: "Intelligence", caster_progression: "full", progression: levels,
  explicit_slot_progression: [{level: 1, slots: [2]}, {level: 3, slots: [3, 2]}]}
const base = {id: "sender", name, source, features: [{name: "Brass Plating", level: 1}]}
const sub = {id: "sender-sub", name: subclass, class_id: base.id, source, features: [{name: "Brass Form", level: 3}]}
const classSettings = {
  spellcasting, new_toggles: [toggle],
  special_ability: {save_dc_ability: "intelligence", dc_formula: "8_plus_prof_plus_ability_mod"},
}

describe("wiring for a class and its subclasses", () => {
  it("round-trips authored casting tables and toggles while retaining local-only tiers, IDs and notes", () => {
    const {pack, omissions} = buildWiringPack(base.id, {classes: [{...base, ...classSettings}], subclasses: [
      {...sub, spellcasting: {...spellcasting, caster_progression: "third"},
        new_toggles: [{key: "brass_form", name: "Brass Form", grantingFeature: "Brass Form"}]},
    ]})
    expect(omissions).toEqual([])
    const recipient: PortableLibrary = {
      classes: [{...base, id: "local", spellcasting: {ability: "Intelligence",
        progression: [{level: 10, cantrips: 7, prepared: 9, max_spell_level: 4}], privateSetting: "Local info"},
        new_toggles: [{key: toggle.key, id: "custom-id", name: "Local Guard", grantingFeature: toggle.grantingFeature, note: "Local notes"},
          {key: "mine", name: "My toggle", grantingFeature: "Brass Plating"}]}],
      subclasses: [{...sub, id: "local-sub", class_id: "local"}],
    }
    const document = parseWiringPack(JSON.parse(JSON.stringify(pack)))
    const preview = planWiringPack(document, recipient, {}, "p")
    const conflict = preview.entries.find(row => row.status === "conflict")!
    expect(conflict.table).toBe("classes")
    expect(JSON.stringify(conflict.details)).not.toContain("Local notes")
    const accepted = planWiringPack(document, recipient, {[conflict.key]: "replace"}, "p")
    expect(accepted.canApply).toBe(true)
    for (const {table, row} of accepted.writes) recipient[table] = [row]
    const cls = recipient.classes![0] as unknown as DndClass
    const archetype = recipient.subclasses![0] as unknown as Subclass
    expect(cls.id).toBe("local")
    expect(cls.new_toggles).toMatchObject([{...toggle, id: "custom-id", note: "Local notes"}, {key: "mine"}])
    expect(sheetToggleDefinitionsFromNewToggles(archetype.new_toggles)).toMatchObject([{id: "brass_form", sourceId: "Brass Form"}])
    expect(cls.spellcasting).toMatchObject({privateSetting: "Local info"})
    expect(cls.special_ability).toEqual(classSettings.special_ability)
    expect(getSpellLimits(cls.spellcasting, 3)).toEqual({cantrips: 3, prepared: 5, maxSpellLevel: 2})
    expect(getSpellLimits(cls.spellcasting, 10)).toEqual({cantrips: 7, prepared: 9, maxSpellLevel: 4})
    expect(getSpellSlotTable(name, 3, archetype.spellcasting)?.slotsByLevel.slice(0, 3)).toEqual([3, 2, 0])
    expect(planWiringPack(document, recipient, {}, "retry").writes).toEqual([])
  })

  it("rejects scope changes, repeated levels, unsupported nested fields and injected prose", () => {
    const {pack} = buildWiringPack(base.id, {classes: [{...base, ...classSettings}], subclasses: [sub]})
    const asTarget = (patch: object) => ({...pack, targets: [{...pack.targets[0], ...patch}]})
    expect(() => parseWiringPack(asTarget({name: "Different class"}))).toThrow(/scope/)
    expect(() => parseWiringPack(asTarget({source: "Different source"}))).toThrow(/scope/)
    expect(() => parseWiringPack(asTarget({kind: "subclass", name: subclass}))).toThrow(/scope/)
    expect(() => parseWiringPack(asTarget({values: {spellcasting: {...spellcasting, progression: [levels[0], levels[0]]}}}))).toThrow(/invalid/i)
    expect(() => parseWiringPack(asTarget({values: {new_toggles: [{...toggle, description: "private text"}]}}))).toThrow(/invalid/i)
    const {pack: safe, omissions} = buildWiringPack(base.id, {classes: [{...base, ...classSettings,
      spellcasting: {...spellcasting, unknownSetting: "private value"}}]})
    expect(omissions.some(item => item.includes("spellcasting"))).toBe(true)
    expect(safe.targets[0].values).not.toHaveProperty("spellcasting")
    expect(JSON.stringify(safe)).not.toContain("private value")
  })
})
