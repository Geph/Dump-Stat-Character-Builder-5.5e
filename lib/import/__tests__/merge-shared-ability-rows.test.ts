import { describe, expect, it } from "vitest"
import { knackAbilitiesForClass } from "@/lib/builder/knack-choices"
import { prepareCustomAbilityUpserts } from "@/lib/import/merge-shared-ability-rows"
import { customAbilityIdentity } from "@/lib/compendium/custom-ability-identity"
import { createAbilityAttachmentResolver } from "@/lib/import/resolve-ability-attachment"
import type { CustomAbility } from "@/lib/types"

const lookups = {
  classes: [
    { id: "vagabond", name: "Vagabond" },
    { id: "warden", name: "Warden" },
  ],
  subclasses: [{ id: "grey-watchman", name: "Grey Watchman", class_id: "warden" }],
}

const TEXT = "<p>When you hit a creature, you can expend one Battle Die as a Bonus Action to grapple it.</p>"

const wardenRow = {
  id: "row-1",
  name: "Test Hug",
  ability_role: "knack",
  description: TEXT,
  attached_to_type: "subclass",
  attached_to_id: "grey-watchman",
  eligible_classes: ["Warden"],
  level_requirement: 3,
}

const vagabondRow = {
  name: "Test Hug",
  ability_role: "knack",
  description: TEXT,
  attached_to_type: "class",
  attached_to_id: "vagabond",
  eligible_classes: null,
  level_requirement: 1,
}

type Row = Record<string, unknown>
function prepare(incoming: Row[], existing: Row[], update?: string[]) {
  let id = 0
  return prepareCustomAbilityUpserts(existing, incoming, lookups, () => `new-${++id}`, update)
}

describe("custom ability upserts", () => {
  it("keeps a maneuver shared by two classes eligible for both", () => {
    const [{row: merged, insert}] = prepare([vagabondRow], [wardenRow])
    expect(insert).toBe(false)
    expect(merged).toMatchObject({
      attached_to_type: "class",
      attached_to_id: "vagabond",
      eligible_classes: ["Vagabond", "Warden"],
      level_requirement: 1,
    })
    const rows = [merged as unknown as CustomAbility]
    expect(knackAbilitiesForClass(rows, ["Vagabond"]).map((a) => a.name)).toEqual(["Test Hug"])
    expect(
      knackAbilitiesForClass(rows, ["Warden"], { subclassName: "Grey Watchman" }).map((a) => a.name),
    ).toEqual(["Test Hug"])
  })

  it("merges the other way when the Warden is imported second", () => {
    const vagabondExisting = { ...vagabondRow, id: "row-2" }
    const [{row: merged}] = prepare([{ ...wardenRow, id: undefined }], [vagabondExisting])
    expect(merged?.eligible_classes).toEqual(["Warden", "Vagabond"])
    expect(merged?.level_requirement).toBe(1)
  })

  it("leaves same-class re-imports and different rules text alone", () => {
    expect(prepare([vagabondRow], [{ ...vagabondRow, id: "x" }])[0]).toMatchObject({insert:false, row:{id:"x"}})
    const different = { ...vagabondRow, description: "<p>Something else entirely.</p>" }
    expect(prepare([different], [wardenRow])[0].insert).toBe(true)
    const notKnack = { ...vagabondRow, ability_role: null }
    expect(prepare([notKnack], [wardenRow])[0].insert).toBe(true)
  })

  it("uses the whole rules text, role and publisher before sharing across classes", () => {
    const prefix = "Same opening words. ".repeat(12)
    const prior = {...wardenRow, description: prefix + "Different ending.", source: "Publisher A"}
    for (const fields of [{description: prefix + "Another ending."}, {source: "Publisher B"}, {ability_role: "upgrade"}]) {
      expect(prepare([{...vagabondRow, source: prior.source, description: prior.description, ...fields}], [prior])[0].insert).toBe(true)
    }
    expect(prepare([{...vagabondRow, description: ""}], [{...wardenRow, description: ""}])[0].insert).toBe(true)
  })

  it("keeps different mechanical effects distinct even when the displayed rules match", () => {
    const link = (bonus: number, instanceId: string) => [{catalogRefId:"ac", instanceId,
      characteristics:[{id:`mod-${instanceId}`, type:"ac", flatBonus:bonus}]}]
    const prior = {...wardenRow, linked_modifiers:link(2, "old")}
    const next = {...vagabondRow, linkedModifiers:link(2, "new")}
    expect(prepare([next], [prior])[0].insert).toBe(false)
    expect(prepare([{...next, linkedModifiers:link(3, "new")}], [prior])[0].insert).toBe(true)
    expect(prepare([{...next, grants:[{id:"different"}]}], [{...prior, grants:[{id:"original"}]}])[0].insert).toBe(true)
  })

  it("rebinds a previously unresolved owner name only when unique and preserves the saved ability ID on update", () => {
    const stored = {...vagabondRow, id:"saved", description:"My notes", attached_to_id:"Vagabond"}
    for (const reviewedKey of [customAbilityIdentity(stored), customAbilityIdentity(vagabondRow)]) {
      expect(prepare([vagabondRow], [stored], [reviewedKey])).toMatchObject([{
        insert:false, row:{id:"saved", attached_to_id:"vagabond", description:"My notes"},
      }])
    }
    const ambiguous = {...lookups, classes:[...lookups.classes, {id:"different", name:"Vagabond"}]}
    expect(prepareCustomAbilityUpserts([stored], [vagabondRow], ambiguous, () => "new")).toMatchObject([{
      insert:true, row:{id:"new", attached_to_id:"vagabond"},
    }])
  })

  it("scopes the review decision to one identity and leaves same-named siblings eligible for normal refresh", () => {
    const first = {...vagabondRow, id: "first", source: "Book A", description: "Local notes", icon: "local-icon", enabled: false}
    const second = {...first, id: "second", source: "Book B"}
    const changes = prepare([first, second].map(row => ({...row, name: " TEST   HUG ", description: "New edition", icon: null})),
      [first, second], [customAbilityIdentity(first)])
    expect(changes.map(c => [c.row.id, c.row.description, c.row.icon, c.row.enabled])).toEqual([
      ["first", "Local notes", "local-icon", false], ["second", "New edition", "local-icon", false],
    ])
  })

  it("allocates a fresh ID if the supplied ID already belongs to another identity", () => {
    const incoming = {...wardenRow, source: "Another publisher"}
    expect(prepare([incoming], [wardenRow])).toMatchObject([{insert:true, row:{id:"new-1", source:incoming.source}}])
  })

  it("resolves same-named subclass owners by parent and publisher and refuses ambiguity", () => {
    const classes = [{id:"one", name:"First"}, {id:"two", name:"Second"}]
    const subclasses = [
      {id:"one-a", name:"Specialist", class_id:"one", source:"Book A"},
      {id:"one-b", name:"Specialist", class_id:"one", source:"Book B"},
      {id:"two-b", name:"Specialist", class_id:"two", source:"Book B"},
    ]
    const resolve = createAbilityAttachmentResolver({classes, subclasses})
    const input = {name:"Test", source_type:"subclass_feature", source_name:"  specialist ", source:"book b"}
    expect(customAbilityIdentity({...input, parent_class_name:"First"}))
      .not.toBe(customAbilityIdentity({...input, parent_class_name:"Second"}))
    expect(customAbilityIdentity({...input, parent_class_name:"FIRST", attached_to_id:"one-b"}))
      .toBe(customAbilityIdentity({...input, attached_to_id:"one-b"}))
    expect(resolve({...input, parent_class_name:"FIRST"}).attached_to_id).toBe("one-b")
    expect(() => resolve(input)).toThrow(/multiple subclass/i)
    expect(resolve({...input, attached_to_type:"subclass", attached_to_id:"two-b"}).attached_to_id).toBe("two-b")
  })

  it("binds item owners by publisher and recognizes an older equipment attachment on re-import", () => {
    const equipment = [{id:"forge-a", name:"Forge", source:"Book A"}, {id:"forge-b", name:"Forge", source:"Book B"}]
    const owners = {...lookups, equipment}
    const source = {name:"Spark", source:"Book B", source_type:"item", source_name:"Forge"}
    const row = createAbilityAttachmentResolver(owners)(source)
    expect(row.attached_to_id).toBe("forge-b")
    const prior = {...row, id:"saved", attached_to_type:"equipment", attached_to_id:"Forge"}
    expect(prepareCustomAbilityUpserts([prior], [row], owners, () => "new")).toMatchObject([{
      insert:false, row:{id:"saved", attached_to_type:"item", attached_to_id:"forge-b"},
    }])
  })

  it("refuses a batch whose absent subclass owners would collapse to the same saved name", () => {
    const resolve = createAbilityAttachmentResolver(lookups)
    const raw = {name:"Spark", source:"Book", source_type:"subclass", source_name:"Unloaded", ability_role:"upgrade"}
    const incoming = ["First", "Second"].map(parent_class_name => resolve({...raw, parent_class_name}))
    expect(() => prepare(incoming, [])).toThrow(/import its owners first/i)
  })
})
