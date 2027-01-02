import { describe, expect, it } from "vitest"
import { COMMON_MODIFIERS_CATALOG_ID } from "@/lib/compendium/modifier-catalog"
import { getTableColumns } from "drizzle-orm"
import { customAbilities } from "@/lib/db/schema"
import { buildPortableClassBundle, parsePortableContent, planPortableContent, portableTables, type PortableLibrary } from "../portable-class"

const sender: PortableLibrary = {
  classes: [{ id: "old-class", name: "Navigator", source: "Home", creator_url: "https://example.org", features: [
    { name: "Signal", level: 1, linkedModifiers: [{ instanceId: "keep-instance", catalogRefId: "cat_char_spells_known",
      characteristics: [{ type: "spells_known", spells: [{ spellId: "old-spell" }] }] }],
      effects: [{ type: "activate_custom_ability", customAbilityId: "old-ability" }],
    },
  ] }],
  subclasses: [{ id: "old-sub", class_id: "old-class", name: "Guide", source: "Home", features: [] }],
  class_resources: [{ id: "old-resource", class_id: "old-class", name: "Bearings", resource_key: "bearings", uses: { type: "fixed", fixedAmount: 2 } }],
  spells: [{ id: "old-spell", name: "Signal Flare", source: "Home" }, { id: "irrelevant", name: "Other Spell" }],
  custom_abilities: [{ id: "old-ability", name: "Survey", source: "Home", attached_to_type: "subclass", attached_to_id: "old-sub" }],
}

describe("portable class content", () => {
  const bundle = buildPortableClassBundle("old-class", sender)
  const doc = parsePortableContent(bundle)!
  it("exports only the reachable content and replaces database links while keeping catalog and instance IDs", () => {
    expect(bundle.items).toHaveLength(5)
    const json = JSON.stringify(bundle)
    expect(json).not.toMatch(/old-|irrelevant/)
    expect(json).toContain("keep-instance")
    expect(json).toContain("cat_char_spells_known")
    expect(json).toContain("https://example.org")
    expect(portableTables([doc]).sort()).toEqual(["classes", "class_resources", "custom_abilities", "subclasses", "spells"].sort())
  })

  it("binds to a recipient spell, retains the recipient class ID and resource key, and repeats without a write", () => {
    const library: PortableLibrary = {
      spells: [{ id: "local-spell", name: "Signal Flare", source: "Home" }],
      classes: [{ id: "local-class", name: "Navigator", source: "Home", icon: "custom.svg", features: [], custom: "mine" }],
      class_resources: [{id: "local-resource", name: "Old resource name", resource_key: "bearings", class_id: "local-class", uses: { type: "unlimited" }}],
    }
    const plan = planPortableContent([doc], library)
    expect(plan.canApply).toBe(false)
    expect(plan.writes).toEqual([])
    const choices = Object.fromEntries(plan.entries.filter(entry => entry.status === "conflict").map(entry => [entry.key, "replace"]))
    const applied = planPortableContent([doc], library, choices)
    expect(applied.canApply).toBe(true)
    const klass = applied.writes.find(w => w.table === "classes")!.row
    expect(klass).toMatchObject({id: "local-class", icon: "custom.svg", custom: "mine"})
    expect(JSON.stringify(klass.features)).toContain("local-spell")
    expect(JSON.stringify(klass.features)).toContain(applied.writes.find(w => w.table === "custom_abilities")!.row.id)
    expect(applied.writes.find(w => w.table === "class_resources")!.row).toMatchObject({id: "local-resource", class_id: "local-class"})
    for (const { table, row } of applied.writes) library[table] = [...(library[table] ?? []).filter(existing => existing.id !== row.id), row]
    expect(planPortableContent([doc], library)).toMatchObject({canApply: true, writes: []})
  })

  it("can retain customized mechanics while attaching new subclasses to the same local class", () => {
    const library = { classes: [{id: "edited", name: "Navigator", source: "My copy", features: [{name: "Hand wired"}]}] }
    const plan = planPortableContent([doc], library)
    const keep = plan.entries.find(entry => entry.table === "classes")!
    const result = planPortableContent([doc], library, {[keep.key]: "keep"})
    expect(result.canApply).toBe(true)
    expect(result.writes.some(w => w.table === "classes")).toBe(false)
    expect(result.writes.find(w => w.table === "subclasses")!.row.class_id).toBe("edited")
  })

  it("asks before binding ambiguous same-source spells and keeps the selected existing spell", () => {
    const library = {spells: ["one", "two"].map(id => ({id, name:"Signal Flare", source:"Home"}))}
    const preview = planPortableContent([doc], library)
    const spell = preview.entries.find(v => v.table === "spells")!
    expect(spell.status).toBe("unresolved")
    const result = planPortableContent([doc], library, {[spell.key]: "use:two"})
    expect(result.canApply).toBe(true)
    expect(JSON.stringify(result.writes.find(w => w.table === "classes")!.row.features)).toContain("two")
  })

  it("rejects future formats and broken typed references", () => {
    expect(() => parsePortableContent({...bundle, version: 99})).toThrow(/version/i)
    const copy = structuredClone(bundle)
    copy.items.find(i => i.table === "subclasses")!.data.class_id = {$ref: "absent"}
    expect(() => parsePortableContent(copy)).toThrow(/reference/i)
  })

  it("retains two sources for same-named class options when importing multiple files", () => {
    const subclass = (source: string) => parsePortableContent({type:"dnd-subclass", version:1, data:{name:"Guide", class_name:"Navigator", source, features:[]}})!
    const docs = [subclass("Source A"), subclass("Source B")]
    const result = planPortableContent(docs, {classes:[{id:"c",name:"Navigator"}]})
    expect(result.canApply).toBe(true)
    expect(new Set(result.writes.map(w => w.row.id)).size).toBe(2)
    const second = planPortableContent(docs, {classes:[{id:"c",name:"Navigator"}],subclasses:result.writes.map(w => w.row)})
    expect(second.writes).toEqual([])
  })

  it("carries the mechanics of referenced custom templates without copying or modifying the global catalog", () => {
    const klass = {id:"local-class",name:"Guide",source:"Home",features:[{name:"Signal",modifierRefs:["custom-flare"]}]}
    const customTemplate = {id:"custom-flare", name:"Custom flare", characteristics:[{type:"spells_known", spells:[{spellId:"old-spell"}]}]}
    const library = {classes:[klass], spells:sender.spells, custom_abilities:[{
      id:COMMON_MODIFIERS_CATALOG_ID, name:"Common Modifier Effects", modifier_catalog:[customTemplate,{id:"unrelated-custom",name:"Private local notes"}],
    }]}
    const bundle = buildPortableClassBundle(klass.id, library)
    expect(JSON.stringify(bundle)).not.toMatch(/unrelated-custom|Private local notes|old-spell/)
    const parsed = parsePortableContent(bundle)!
    expect(planPortableContent([parsed], library)).toMatchObject({canApply: true, writes: []})
    const result = planPortableContent([parsed], {})
    expect(result.writes.map(write => write.table).sort()).toEqual(["classes","spells"])
    const feature = (result.writes.find(write => write.table === "classes")!.row.features as Record<string, unknown>[])[0]
    expect(feature.linkedModifiers).toMatchObject([{catalogRefId:"custom-flare", characteristics:[{type:"spells_known",
      spells:[{spellId:result.writes.find(write => write.table === "spells")!.row.id}]}]}])
  })

  it("includes the spell library but keeps an authored spell-name grant intact on retry", () => {
    const library = {classes:[{id:"local-class", name:"Guide", features:[{name:"Signal", linkedModifiers:[
      {catalogRefId:"cat_char_spells_known",characteristics:[{type:"spells_known", spells:[{spellId:"import_spell_name:Signal Flare"}]}]},
    ]}]}],spells:sender.spells}
    const pack = buildPortableClassBundle("local-class",library)
    expect(pack.items).toHaveLength(2)
    expect(planPortableContent([parsePortableContent(pack)!],library)).toMatchObject({canApply:true,writes:[]})
  })

  it("preserves extra nested wiring on retry and reports genuine setting differences", () => {
    const doc = parsePortableContent({type:"dnd-class",data:{name:"Guide",source:"Local",features:[{name:"Signal",level:1,description:"Import"}]}})!
    const local = {classes:[{id:"guide",name:"Guide",source:"Local", features:[{name:"Signal",level:1,description:"Import",limitedUses:{type:"fixed",fixedAmount:3}}]}]}
    expect(planPortableContent([doc], local)).toMatchObject({canApply:true,writes:[]})
    local.classes[0].features[0].description = "My edit"
    const preview = planPortableContent([doc], local)
    expect(preview.entries[0].status).toBe("conflict")
    const result = planPortableContent([doc], local, {[preview.entries[0].key]:"replace"})
    expect(result.writes[0].row.features).toMatchObject([{description:"Import",limitedUses:{type:"fixed",fixedAmount:3}}])
  })

  it("normalizes v1 top-level UI aliases into real hosted columns without touching nested keys or losing old IDs", () => {
    const linked = [{instanceId:"old-instance",catalogRefId:"cat_char_ac", characteristics:[{id:"old-mod",type:"ac",bonus:1}]}]
    const choices = {options:[{name:"Guard", linkedModifiers:linked}]}
    const doc = parsePortableContent({type:"dnd-ability",data:{name:"Compass Guard",source:"Local",prerequisite:"Level 3",linkedModifiers:linked,modifierRefs:["cat_char_ac"],
      isChoice:true,choices,eligibleClasses:["Guide"],prerequisite_rules:[{category:"other",value:"Guide"}],card_image_url:"/my-original.webp"}})!
    const row = planPortableContent([doc],{}).writes[0].row
    expect(row).toMatchObject({linked_modifiers:linked, modifier_refs:["cat_char_ac"], is_choice:true, choices, eligible_classes:["Guide"],prerequisites:"Level 3"})
    expect(Object.keys(row).filter(k => !(k in getTableColumns(customAbilities)))).toEqual([])
    const old = { ...row, id:"saved-ability", linkedModifiers:linked }
    expect(planPortableContent([doc],{custom_abilities:[old]}).writes).toEqual([])
    const update = structuredClone(doc)
    update.items[0].data.linked_modifiers = [{...linked[0],instanceId:"changed"}]
    const preview = planPortableContent([update],{custom_abilities:[old]})
    const replaced = planPortableContent([update],{custom_abilities:[old]},{[preview.entries[0].key]:"replace"}).writes[0].row
    expect(replaced.id).toBe("saved-ability")
    expect(replaced.linkedModifiers).toEqual(replaced.linked_modifiers)
  })

  it("treats numeric and SQL DECIMAL representations of an equipment weight as equal", () => {
    const doc = parsePortableContent({type:"dnd-equipment",data:{name:"Field Case",category:"Gear",weight:2}})!
    const item = planPortableContent([doc],{}).writes[0].row
    const hosted = {equipment:[{...item,weight:"2.00"}]}
    expect(planPortableContent([doc],hosted)).toMatchObject({canApply:true, writes:[]})
    doc.items[0].data.weight = 3
    expect(planPortableContent([doc],hosted).entries[0].status).toBe("conflict")
  })

  it("previews legacy parents by name; a missing parent cannot produce a silent partial import", () => {
    const legacy = parsePortableContent({type: "dnd-subclass", version: 1, data: {name:"Guide", class_name:"Navigator", features:[]}})!
    expect(planPortableContent([legacy], {}).entries[0]).toMatchObject({status:"unresolved"})
    const result = planPortableContent([legacy], {classes: [{id:"local-class",name:"Navigator"}]})
    expect(result.writes[0].row).toMatchObject({class_id:"local-class", name:"Guide"})
  })

  it("lets the user rebind an old prerequisite ID without changing the existing destination feat or class", () => {
    const legacy = parsePortableContent({type:"dnd-feat", version:1, data:{name:"Map Reader", prerequisite_class_ids:["lost-old-id"]}})!
    const library = {classes:[{id:"unique-local", name:"Navigator"}]}
    const preview = planPortableContent([legacy], library)
    const question = preview.entries.find(entry => entry.table === "classes")!
    expect(question.options?.[0].value).toBe("unique-local")
    const accepted = planPortableContent([legacy], library, {[question.key]:"unique-local"})
    expect(accepted.writes[0].row.prerequisite_class_ids).toEqual(["unique-local"])
  })
})
