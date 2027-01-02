import { describe, expect, it } from "vitest"
import { mergeWiring, parseWiringValues, projectWiring } from "../wiring-values"

const hitPoints = {
  instanceId: "private-instance",
  catalogRefId: "cat_char_hit_points",
  characteristics: [{id: "private-characteristic", type: "hit_points", mode: "per_level", value: 2, label: "Private label"}],
}
const uses = {type: "at_level", atLevelTable: [{level: 1, count: 2}, {level: 5, count: 4}], recharges: [{rest: "long_rest"}]}

describe("mechanics-only wiring values", () => {
  it("projects typed settings without local IDs, text, art or a fallback for unsupported instances", () => {
    const projected = projectWiring("feature", {
      description: "Private text", card_image_url: "data:image/webp;base64,private",
      modifierRefs: ["cat_char_hit_points", "cat_char_ac", "private-catalog", "cat_char_initiative"],
      linkedModifiers: [hitPoints, {...hitPoints, catalogRefId: "private-catalog"},
        {catalogRefId: "cat_char_ac", characteristics: [{type: "ac", mode: "flat_bonus", doNotShare: "private"}]}],
      limitedUses: uses,
    })
    expect(projected.omitted).toEqual(["linkedModifiers[2]", "linkedModifiers[3]"])
    expect(projected.values).toEqual({
      modifierRefs: ["cat_char_initiative"],
      linkedModifiers: [{catalogRefId: "cat_char_hit_points", characteristics: [{type: "hit_points", mode: "per_level", value: 2}]}],
      limitedUses: uses,
    })
    expect(JSON.stringify(projected.values)).not.toMatch(/private/i)
    const applied = mergeWiring("feature", {modifierRefs: ["cat_char_speed"]}, projected.values).row
    expect(applied.modifierRefs).toEqual(["cat_char_speed", "cat_char_hit_points", "cat_char_initiative"])
    expect(mergeWiring("feature", applied, projected.values)).toEqual({row: applied, conflict: false})
  })

  it("omits an entire action when an unsupported local gate or price is necessary to use it", () => {
    for (const guard of [
      {limitedUses: {type: "custom_ability", customAbilityId: "not-portable"}},
      {activation: {requirements: [{kind: "custom", text: "private condition"}]}},
      {prerequisite_rules: [{category: "other", value: "Only while attuned"}]},
      {resourceId: "legacy-pool"},
      {choices: {category: "Knack", count: 1, options: [{name: "Veil", prerequisite: "Private prerequisite"}]}},
    ]) {
      const projected = projectWiring("feature", {linkedModifiers: [hitPoints], ...guard})
      expect(projected.values).toEqual({})
      expect(projected.omitted).toContain(Object.keys(guard)[0])
    }
    expect(projectWiring("ability", {modifier_refs: ["cat_char_ac"], uses: {type: "special", specialDescription: "price"}}))
      .toEqual({values: {}, omitted: ["uses"]})
  })

  it("rejects unknown, prose or incompatible nested values in a pack before applying", () => {
    for (const input of [
      {name: "replacement name"},
      {modifierRefs: ["cat_char_unknown_type"]},
      {linkedModifiers: [{catalogRefId: "cat_char_ac", instanceId: "incoming-id"}]},
      {linkedModifiers: [{catalogRefId: "cat_char_ac", activation: {effects: [{kind: "heal_self", description: "book"}]}}]},
      {limitedUses: {type: "fixed"}},
      {limitedUses: {type: "fixed", fixedAmount: 1, recharges: [{rest: "long_rest", html: "<p>text</p>"}]}},
      {choices: {count: 1, category: "Talent", options: [{name: "Duplicate"}, {name: "duplicate"}]}},
    ]) expect(() => parseWiringValues("feature", input)).toThrow()
    expect(() => parseWiringValues("resource", {linkedModifiers: []})).toThrow()
  })

  it("keeps local IDs, customized fields and unrelated entries through an explicitly chosen replacement", () => {
    const source = projectWiring("feature", {linkedModifiers: [hitPoints], limitedUses: uses}).values
    const target = {description: "Local rules", linkedModifiers: [
      {instanceId: "local-instance", catalogRefId: "cat_char_hit_points",
        characteristics: [{id: "local-hp", type: "hit_points", mode: "per_level", value: 1, label: "My HP"}]},
      {instanceId: "local-extra", catalogRefId: "local-unregistered"},
    ]}
    expect(mergeWiring("feature", target, source)).toEqual({row: target, conflict: true})
    const { row } = mergeWiring("feature", target, source, true)
    expect(row).toMatchObject({description: "Local rules", limitedUses: uses, linkedModifiers: [
      {instanceId: "local-instance", characteristics: [{id: "local-hp", label: "My HP", value: 2}]},
      target.linkedModifiers[1],
    ]})
    expect(mergeWiring("feature", row, source)).toEqual({row, conflict: false})
  })

  it("leaves an already-wired legacy feature byte-for-byte intact even when its derived refs are absent", () => {
    const feature = {linkedModifiers: [hitPoints], description: "Private notes"}
    expect(mergeWiring("feature", feature, projectWiring("feature", feature).values).row).toBe(feature)
  })

  it("preserves the recipient's option text, extra choices and augment IDs on repeated application", () => {
    const choices = {category: "Talent", count: 1, choiceCountByLevel: [{level: 3, count: 1}], options: [
      {name: "Sight", description: "Private source", modifierRefs: ["cat_char_ac"]},
    ]}
    const augments = {resourceKey: "psi_points", allowMultiple: false, augments: [
      {id: "original-id", name: "Widen", resourceKey: "psi_points", cost: {min: 1, max: 3}, description: "Private rule"},
    ]}
    const { values, omitted } = projectWiring("ability", {choices, psionic_augments: augments})
    expect(omitted).toEqual([])
    expect(JSON.stringify(values)).not.toMatch(/Private|original-id/)
    const local = {choices: {category: "Talent", count: 1, options: [
      {name: "Sight", description: "My note"}, {name: "Reserve", description: "Homebrew"},
    ]}, psionic_augments: {...augments, augments: [{...augments.augments[0], id: "recipient-id", description: "My augment"}]}}
    const first = mergeWiring("ability", local, values)
    expect(first.conflict).toBe(false)
    expect(first.row).toMatchObject({choices: {options: [
      {name: "Sight", description: "My note", modifierRefs: ["cat_char_ac"]}, local.choices.options[1],
    ]}, psionic_augments: local.psionic_augments})
    expect(mergeWiring("ability", first.row, values)).toEqual(first)
  })

  it("round trips activation effects with local IDs and retains the original resource mapping", () => {
    const { values, omitted } = projectWiring("feature", {activation: {
      bonusAction: true, effects: [{id: "old", kind: "class_resource", classResourceKey: "focus_points", classResourceChange: "reduce", classResourceAmount: 1}],
    }})
    expect(omitted).toEqual([])
    const first = mergeWiring("feature", {}, values)
    expect(first.row).toMatchObject({activation: {effects: [{id: expect.any(String), classResourceKey: "focus_points"}]}})
    expect(JSON.stringify(first.row)).not.toContain('"old"')
    expect(mergeWiring("feature", first.row, values)).toEqual(first)
    expect(parseWiringValues("resource", {uses})).toEqual({uses})
    expect(projectWiring("resource", {uses, prerequisite_rules: [{category: "other", value: "Requires local rule"}]}))
      .toEqual({values: {}, omitted: ["prerequisite_rules"]})
  })
})
