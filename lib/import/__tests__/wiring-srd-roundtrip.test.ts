import { expect, it } from "vitest"
import { enrichSrdClassList } from "@/lib/compendium/enrich-srd-classes"
import { buildSrdClassResourceRows } from "@/lib/compendium/seed-class-resources"
import { getSrdSeedData } from "@/lib/srd/load-seed"
import type { PortableLibrary, PortableRow } from "../portable-class-links"
import { buildWiringPack, parseWiringPack } from "../wiring-pack"
import { planWiringPack } from "../wiring-pack-plan"

it("recognizes supported settings already present on each enriched SRD class", () => {
  const classes: PortableRow[] = enrichSrdClassList(getSrdSeedData().classes as PortableRow[]).map(row => ({
    ...row, id: crypto.randomUUID(), source: "SRD",
  }))
  const ids = new Map(classes.map(row => [String(row.name), String(row.id)]))
  const library: PortableLibrary = {
    classes, class_resources: buildSrdClassResourceRows(ids).map(row => ({...row, id: crypto.randomUUID()})),
  }
  for (const [className, id] of ids) {
    const { pack } = buildWiringPack(id, library)
    const spellcasting = classes.find(row => row.id === id)?.spellcasting
    if (spellcasting) {
      expect(pack.targets.find(target => target.kind === "class")?.values.spellcasting, className).toEqual(spellcasting)
    }
    const parsed = parseWiringPack(JSON.parse(JSON.stringify(pack)))
    const planned = planWiringPack(parsed, library, {}, "srd")
    expect(planned.entries.filter(row => row.status !== "unchanged"), className).toEqual([])
    expect(planned.writes, className).toEqual([])
  }
})
