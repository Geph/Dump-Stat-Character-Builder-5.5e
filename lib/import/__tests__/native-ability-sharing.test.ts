import { describe, expect, it } from "vitest"
import { parsePortableContent, planPortableContent, portableTables, type PortableLibrary } from "../portable-class"

const classes = [
  {id:"a", name:"First", source:"Workshop"}, {id:"b", name:"Second", source:"Workshop"},
  {id:"c", name:"Third", source:"Workshop"},
]
const spell = {id:"cast-1", name:"Test Spell", source:"Workshop"}
function knack(id: string, spellId = spell.id) {
  return {
    name:"Maneuver", source:"Workshop", ability_role:"knack", description:"Same rules.",
    attached_to_type:"class", attached_to_id:id,
    linked_modifiers:[{catalogRefId:"grant", instanceId:"instance-"+id,
      characteristics:[{id:"modifier-"+id, type:"spell", spellId}]}],
  }
}
const doc = (data: Record<string, unknown>) => parsePortableContent({type:"dnd-ability", version:1, data})!
const base: PortableLibrary = {classes, spells:[spell]}

describe("native ability sharing", () => {
  it("retains existing eligible classes on an explicit replacement of the same exact ability", () => {
    const row = {...knack("a"), id:"saved", eligible_classes:["First","Local class"]}
    const files = [doc({...knack("a"), description:"Revised text.", eligible_classes:["First","Third"]})]
    const library = {...base, custom_abilities:[row]}
    expect(planPortableContent(files, library)).toMatchObject({canApply:false, writes:[]})
    const plan = planPortableContent(files, library, {"0/r1":"replace"})
    expect(plan.writes).toMatchObject([{before:row, row:{id:"saved", eligible_classes:["First","Local class","Third"]}}])
    expect(planPortableContent(files, {...base, custom_abilities:[plan.writes[0].row]}).writes).toEqual([])
  })

  it("previews an existing compatible cross-owner maneuver, keeps local instance IDs, and reapplies without writes", () => {
    const row = {...knack("a"), id:"saved", eligible_classes:["First","Local class"], icon:"local-icon"}
    const files = [doc(knack("b"))]
    expect(portableTables(files)).toEqual(expect.arrayContaining(["classes","subclasses","spells"]))
    const library = {...base, custom_abilities:[row]}
    expect(planPortableContent(files, library)).toMatchObject({canApply:false, entries:[{status:"conflict"}], writes:[]})
    expect(planPortableContent(files, library, {"0/r1":"keep"})).toMatchObject({canApply:true, writes:[]})
    const plan = planPortableContent(files, library, {"0/r1":"replace"})
    expect(plan.writes).toMatchObject([{row:{...row, eligible_classes:["First","Local class","Second"]}}])
    expect(planPortableContent(files, {...base, custom_abilities:[plan.writes[0].row]})).toMatchObject({canApply:true, writes:[]})
  })

  it("shares compatible owners in one batch, while grants with different destination IDs stay distinct", () => {
    for (const owners of [["a","b"], ["b","a"]]) {
      const files = owners.map(owner => doc(knack(owner)))
      const plan = planPortableContent(files, base)
      expect(plan.canApply).toBe(true)
      expect(plan.writes).toHaveLength(1)
      expect(plan.writes[0].row.eligible_classes).toEqual(expect.arrayContaining(["First","Second"]))
      expect(planPortableContent(files, {...base, custom_abilities:[plan.writes[0].row]})).toMatchObject({canApply:true,writes:[]})
    }
    const different = planPortableContent([doc(knack("a")), doc(knack("b","cast-2"))],
      {...base, spells:[spell,{...spell,id:"cast-2"}]})
    expect(different.canApply).toBe(true)
    expect(different.writes).toHaveLength(2)
  })

  it("rebinds a bundle's $ref to a shared ability before checking dependent items", () => {
    const existing = {...knack("a"), id:"saved", eligible_classes:["First","Second"]}
    const child = {id:"child", name:"Follow-up", source:"Workshop", ability_role:"upgrade",
      attached_to_type:"ability", attached_to_id:"saved"}
    const parent = {...knack("b"), attached_to_id:{$ref:"class"},
      linked_modifiers:[{catalogRefId:"grant",instanceId:"remote",characteristics:[{id:"remote-mod",type:"spell",spellId:{$ref:"spell"}}]}]}
    const files = [parsePortableContent({type:"dump-stat-class-bundle",version:1,root:"class",items:[
      {table:"custom_abilities",key:"child",data:{...child, attached_to_id:{$ref:"parent"}}},
      {table:"custom_abilities",key:"parent",data:parent}, {table:"classes",key:"class",data:classes[1]},
      {table:"spells",key:"spell",data:spell},
    ]})!]
    expect(planPortableContent(files,{...base,custom_abilities:[existing,child]})).toMatchObject({canApply:true,writes:[]})
  })

  it("blocks ambiguous existing shared matches and preserves review for two different incoming versions", () => {
    const row = {...knack("a"), id:"a0"}
    const other = {...knack("b"), id:"b0"}
    const ambiguous = planPortableContent([doc(knack("c"))], {...base, custom_abilities:[row, other]})
    expect(ambiguous).toMatchObject({canApply:false,writes:[]})
    expect(ambiguous.entries[0].message).toMatch(/several/i)
    const conflict = planPortableContent([doc(knack("a")),doc({...knack("a"),description:"Another version."})],base)
    expect(conflict).toMatchObject({canApply:false,writes:[]})
  })

  it("maps legacy attachment type aliases to the same dependency tables", () => {
    for (const [type, table] of [["equipment","equipment"],["class_feature","classes"],["subclass_feature","subclasses"]]) {
      const files = [doc({name:"Test", source:"Workshop", ability_role:"upgrade", attached_to_type:type, attached_to_id:"Owner"})]
      expect(portableTables(files)).toContain(table)
      const library = {[table]:[{id:"local-owner",name:"Owner",source:"Workshop"}]}
      expect(planPortableContent(files, library).writes[0]?.row.attached_to_id).toBe("local-owner")
    }
  })
})
