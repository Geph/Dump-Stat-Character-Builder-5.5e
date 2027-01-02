import { describe, expect, it } from "vitest"
import type { PortableLibrary, PortableRow } from "../portable-class-links"
import { type WiringPack, type WiringTarget } from "../wiring-pack"
import { planWiringPack } from "../wiring-pack-plan"

const source = "Copper Workshop"
const fixed = (fixedAmount: number) => ({ uses: {type: "fixed", fixedAmount} })
const klass = (properties: PortableRow = {}): PortableRow => ({
  id: "recipient-class", name: "Tinker", source, ...properties,
})
const resource = (properties: Partial<WiringTarget> = {}): WiringTarget => ({
  kind: "resource", source, resourceKey: "gears", name: "Gears", values: fixed(3), ...properties,
})
const feature = (name: string, level: number, properties: Partial<WiringTarget> = {}): WiringTarget => ({
  kind: "feature", source, name, level, values: { modifierRefs: ["cat_char_ac"] }, ...properties,
})
const pack = (...targets: WiringTarget[]): WiringPack => ({
  type: "dump-stat-wiring-pack", version: 1,
  manifest: {className: "Tinker", source, subclasses: ["Clockmaker"]}, targets,
})

describe("wiring pack application", () => {
  it("matches scope and level, combines feature changes on a parent and preserves local text", () => {
    const library: PortableLibrary = {
      classes: [klass({features: [
        {name: "Guard", level: 1, description: "Local notes", id: "custom-id"},
        {name: "Guard", level: 3},
        {name: "Tune", level: 4},
      ]})],
      subclasses: [{id: "sub", class_id: "recipient-class", source, name: "Clockmaker",
        features: [{name: "Guard", level: 1}]}],
    }
    const document = pack(feature("Guard", 1), feature("Tune", 4), feature("Guard", 1, {subclass: "Clockmaker"}))
    const result = planWiringPack(document, library, {}, "pack")
    expect(result.canApply).toBe(true)
    expect(result.writes).toHaveLength(2)
    const classRow = result.writes.find(write => write.table === "classes")!.row
    const subRow = result.writes.find(write => write.table === "subclasses")!.row
    expect(classRow.features).toEqual([
      expect.objectContaining({id: "custom-id", description: "Local notes", modifierRefs: ["cat_char_ac"]}),
      {name: "Guard", level: 3},
      expect.objectContaining({name: "Tune", modifierRefs: ["cat_char_ac"]}),
    ])
    expect(subRow.features).toEqual([expect.objectContaining({modifierRefs: ["cat_char_ac"]})])
    expect(planWiringPack(document, {classes: [classRow], subclasses: [subRow]}, {}, "again").writes).toEqual([])
    expect(library.subclasses![0].features).toEqual([{name: "Guard", level: 1}])
  })

  it("asks about duplicate coordinates, a different source and missing targets before writing", () => {
    const library = {classes: [klass({source: "Home Notes", features: [
      {name: "Guard", level: 1, id: "first"}, {name: "Guard", level: 1, id: "second"},
    ]})]}
    const document = pack(feature("Guard", 1), feature("Missing", 1))
    const pending = planWiringPack(document, library, {}, "p")
    expect(pending.canApply).toBe(false)
    const choices = {"p/class": "match:0", "p/target/0/match": "match:1", "p/target/1/match": "skip"}
    const selected = planWiringPack(document, library, choices, "p")
    expect(selected.canApply).toBe(true)
    expect(selected.writes[0].row.features).toEqual([
      {name: "Guard", level: 1, id: "first"},
      expect.objectContaining({id: "second", modifierRefs: ["cat_char_ac"]}),
    ])
  })

  it("updates both representations of a resource only after resolving a local conflict", () => {
    const table = {id: "existing", class_id: "recipient-class", resource_key: "gears", name: "Gears", source,
      description: "Our tracker", ...fixed(2)}
    const library = {classes: [klass({class_resources: [{id: "gears", name: "Gears", ...fixed(2)}]})], class_resources: [table]}
    const document = pack(resource())
    const preview = planWiringPack(document, library, {}, "p")
    expect(preview.entries[0].status).toBe("conflict")
    expect(preview.entries[0].details).toContainEqual({field: "Uses · Fixed amount", existing: "2", incoming: "3"})
    expect(preview.writes).toEqual([])
    expect(planWiringPack(document, library, {"p/target/0": "keep"}, "p").writes).toEqual([])
    const accepted = planWiringPack(document, library, {"p/target/0": "replace"}, "p")
    expect(accepted.writes.find(row => row.table === "class_resources")?.row).toMatchObject({
      id: "existing", description: "Our tracker", ...fixed(3),
    })
    expect(accepted.writes.find(row => row.table === "classes")?.row.class_resources).toEqual([
      expect.objectContaining({id: "gears", ...fixed(3)}),
    ])
  })

  it("adding a resource leaves siblings in an embedded-only library visible", () => {
    const sibling = {id: "rivets", name: "Rivets", uses: {type: "fixed", fixedAmount: 2}, description: "My rivets"}
    const library = {classes: [klass({class_resources: [sibling]})]}
    const document = pack(resource())
    const additions = planWiringPack(document, library, {}, "p")
    expect(additions.writes.map(write => write.table)).toEqual(["classes"])
    expect(additions.writes[0].row.class_resources).toEqual([sibling, expect.objectContaining({id: "gears", ...fixed(3)})])
    expect(planWiringPack(document, {classes: [additions.writes[0].row]}, {}, "p").writes).toEqual([])
    expect(planWiringPack(document, library, {"p/target/0": "skip"}, "p").writes).toEqual([])
  })

  it("requires the pool a feature spends, including when the pool occurs later in the file", () => {
    const library = {classes: [klass({features: [{name: "Tune", level: 1}]})]}
    const tune = feature("Tune", 1, {values: {limitedUses: {type: "class_resource", classResourceKey: "gears", classResourceAmount: 1}}})
    const missing = planWiringPack(pack(tune), library, {}, "p")
    expect(missing.entries[0]).toMatchObject({status: "unresolved", message: expect.stringContaining("gears")})
    expect(missing.writes).toEqual([])
    const document = pack(tune, resource())
    expect(planWiringPack(document, library, {}, "p").writes).toHaveLength(2)
    expect(planWiringPack(document, library, {"p/target/1": "skip"}, "p").canApply).toBe(false)
  })

  it("matches spells and stored abilities within the selected class family", () => {
    const library: PortableLibrary = {
      classes: [klass()],
      spells: [
        {id: "mine", name: "Bell", source, classes: ["Tinker"], description: "Personal spell text"},
        {id: "other-spell", name: "Bell", source, classes: ["Glassblower"]},
      ],
      custom_abilities: [
        {id: "tool", name: "Tune", source, attached_to_type: "class", attached_to_id: "recipient-class"},
        {id: "other-tool", name: "Tune", source, attached_to_type: "class", attached_to_id: "elsewhere"},
      ],
    }
    const document = pack(
      {kind: "spell", name: "Bell", source, values: {linkedModifiers: [{catalogRefId: "cat_char_ac"}]}},
      {kind: "ability", name: "Tune", source, values: fixed(3)},
    )
    const result = planWiringPack(document, library, {}, "p")
    expect(result.canApply).toBe(true)
    expect(result.writes.map(write => write.row.id)).toEqual(["mine", "tool"])
    expect(result.writes[0].row).toMatchObject({description: "Personal spell text", linked_modifiers: [{catalogRefId: "cat_char_ac", instanceId: expect.any(String)}]})
    const recipient = { ...library, spells: [result.writes[0].row], custom_abilities: [result.writes[1].row] }
    expect(planWiringPack(document, recipient, {}, "p").writes).toEqual([])
  })
})
