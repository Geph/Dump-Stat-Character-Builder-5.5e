import { expect, it } from "vitest"
import { enrichSrdClassList } from "@/lib/compendium/enrich-srd-classes"
import { enrichSrdSpellList } from "@/lib/compendium/enrich-srd-spells"
import { enrichSrdSubclassList } from "@/lib/compendium/enrich-srd-subclasses"
import { buildSrdClassResourceRows } from "@/lib/compendium/seed-class-resources"
import { buildSrdCreatureSeedRows } from "@/lib/compendium/seed-srd-creatures"
import { getSrdSeedData } from "@/lib/srd/load-seed"
import { buildPortableClassBundle, parsePortableContent, planPortableContent, type PortableLibrary } from "../portable-class"

it("round-trips each shipped SRD class and its enriched subclass features through a separate library", () => {
  const seed = getSrdSeedData()
  const withIds = (rows: Record<string, unknown>[]) => rows.map(row => ({...row, id: crypto.randomUUID()}))
  const classes = withIds(enrichSrdClassList(seed.classes as Record<string, unknown>[]))
  const spells = withIds(enrichSrdSpellList(seed.spells as unknown as Record<string, unknown>[]))
  const parents = new Map(classes.map((row: Record<string, unknown> & {id: string}) => [String(row.name), row.id]))
  const subclasses = enrichSrdSubclassList(
    seed.subclasses.map(({class_name, ...row}) => ({...row, class_id: parents.get(class_name)})),
    new Map(Array.from(parents, ([name,id]) => [id,name])),
    spells.map((row: Record<string, unknown> & {id:string}) => ({id:row.id, name:String(row.name)})),
  )
  const library: PortableLibrary = {
    classes, spells, subclasses: withIds(subclasses), class_resources: withIds(buildSrdClassResourceRows(parents)),
    creatures: withIds(buildSrdCreatureSeedRows()), feats: withIds(seed.feats as Record<string, unknown>[]),
    equipment: withIds(seed.equipment as Record<string, unknown>[]),
  }
  for (const [name, id] of parents) {
    const bundle = buildPortableClassBundle(id, library)
    const doc = parsePortableContent(JSON.parse(JSON.stringify(bundle)))!
    const first = planPortableContent([doc], {})
    expect(first.entries.filter(e => e.status !== "add"), name).toEqual([])
    const destination: PortableLibrary = {}
    for (const write of first.writes) (destination[write.table] ??= []).push(write.row)
    const retry = planPortableContent([doc], destination)
    expect(retry.entries.filter(e => e.status !== "unchanged"), name).toEqual([])
    expect(retry.writes, name).toEqual([])
  }
})
