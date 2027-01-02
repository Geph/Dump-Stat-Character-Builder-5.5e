import { expect, it } from "vitest"
import { COMMON_MODIFIERS_CATALOG_ID } from "@/lib/compendium/modifier-catalog"
import { buildWiringPack } from "../wiring-pack"
import { planWiringPack } from "../wiring-pack-plan"

const acRef = "cat_char_ac"
const override = {
  id: COMMON_MODIFIERS_CATALOG_ID, name: "Common Modifier Effects", modifier_catalog: [{
    id: acRef, characteristics: [{id:"private-instance",type:"ac",mode:"flat_bonus",flatBonus:7}],
  }],
}
const library = { classes: [{id:"c",name:"Guide",source:"Workshop",features:[
  {name:"Inherit", level:1, modifierRefs:[acRef]},
  {name:"Explicit", level:2, modifierRefs:[acRef], linkedModifiers:[{catalogRefId:acRef,
    characteristics:[{type:"ac",mode:"flat_bonus",flatBonus:1}]}]},
]}] }

it("omits shared targets that depend on edited source defaults, but keeps explicitly configured effects", () => {
  const result = buildWiringPack("c",{...library,custom_abilities:[override]})
  expect(result.pack.targets.map(t => t.name)).toEqual(["Explicit"])
  expect(result.omissions).toEqual([expect.stringMatching(/Inherit.*edited local catalog defaults/)])
  expect(JSON.stringify(result.pack)).not.toContain("private-instance")
})

it("requires keeping a local target if shared defaults would mean something different in this library", () => {
  const {pack} = buildWiringPack("c", library)
  const dest = {classes:[{...library.classes[0],features:[{name:"Inherit",level:1},{name:"Explicit",level:2}]}],custom_abilities:[override]}
  const preview = planWiringPack(pack, dest, {}, "pack")
  const issue = preview.entries.find(e => e.name.includes("Inherit"))!
  expect(issue).toMatchObject({status:"unresolved",options:[{value:"keep"}]})
  expect(preview.writes).toEqual([])
  const accepted = planWiringPack(pack,dest,{[issue.key]:"keep"},"pack")
  expect(accepted.canApply).toBe(true)
  expect(accepted.writes[0].row.features).toMatchObject([dest.classes[0].features[0], {
    linkedModifiers:[{catalogRefId:acRef,characteristics:[{flatBonus:1}]}],
  }])
})
