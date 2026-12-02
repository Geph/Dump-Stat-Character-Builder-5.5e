import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { normalizeBundledSpellReference } from "@/lib/seed-packs/spell-references"
import { loadExampleSeedPack } from "@/lib/seed-packs/load-pack"
import { EXAMPLE_SEED_PACK_IDS } from "@/lib/seed-packs/pack-ids"
import { resolveSpellIdEntry } from "@/lib/import/resolve-linked-modifier-spells"
import { enrichSrdClassList } from "@/lib/compendium/enrich-srd-classes"
import { enrichSrdSubclassRow } from "@/lib/compendium/enrich-srd-subclasses"
import { getSrdSeedData } from "@/lib/srd/load-seed"
import { SPELL_REFERENCE_IMPORT_NOTICE } from "@/lib/import/spell-reference-placeholder"
import { fillEmptySpellWriteup } from "@/lib/compendium/fill-spell-writeup-from-srd"
import { SRD_SOURCE, SRD_CREATOR_URL } from "@/lib/srd/source"
import srd from "@/lib/srd/seed-data/spells.json"

function collectSpellGrants(value: unknown, owner: string, grants: Map<string, Set<string>>) {
  if (!value || typeof value !== "object") return
  const node = value as Record<string, unknown>
  const name = typeof node.name === "string" ? node.name : owner
  if (node.type === "spells_known" && Array.isArray(node.spells)) {
    for (const entry of node.spells) {
      if (typeof entry?.spellId !== "string") continue
      const owners = grants.get(entry.spellId) ?? new Set<string>()
      owners.add(name)
      grants.set(entry.spellId, owners)
    }
  }
  for (const child of Object.values(node)) collectSpellGrants(child, name, grants)
}

describe("bundled spell references", () => {
  it("resolves SRD class and bundled publisher spell grants against the combined library", async () => {
    const packs = await Promise.all(EXAMPLE_SEED_PACK_IDS.map(loadExampleSeedPack))
    const files = packs.flatMap(pack => pack.files)
    const spells = [...srd, ...files.flatMap(file => file.spells ?? [])]
    const catalog = spells.map(({ name, source }) => ({ id: `catalog:${name}`, name, source }))
    const catalogIds = new Set(catalog.map(spell => spell.id))
    const grants = new Map<string, Set<string>>()
    const seed = getSrdSeedData()
    collectSpellGrants(enrichSrdClassList(seed.classes), "", grants)
    for (const subclass of seed.subclasses) {
      collectSpellGrants(enrichSrdSubclassRow(subclass, subclass.class_name, catalog), subclass.name, grants)
    }
    for (const file of files) collectSpellGrants(file, "", grants)

    const missing: string[] = []
    for (const [ref, owners] of grants) {
      if (catalogIds.has(resolveSpellIdEntry(ref, catalog, catalogIds))) continue
      for (const owner of owners) {
        // Both Martyr features explicitly grant this separately sourced spell.
        if (ref === "import_spell_name:Word of Transience" &&
            (owner === "Burden of Truth Spells" || owner === "Word of Revelation")) continue
        missing.push(`${owner}: ${ref}`)
      }
    }
    expect(grants.size).toBeGreaterThan(0)
    expect(missing.sort()).toEqual([])
  })

  it("restores every SRD spell's description and attribution after a reference-only class import", () => {
    for (const spell of srd) {
      const reference = normalizeBundledSpellReference({ name: spell.name, description: null, source: "Addon Author" }, srd)
      const restored = fillEmptySpellWriteup(reference)
      expect(restored.description, spell.name).toBe(spell.description)
      expect(restored.source, spell.name).toBe(SRD_SOURCE)
      expect((restored as Record<string, unknown>).creator_url, spell.name).toBe(SRD_CREATOR_URL)
    }
  })

  it("keeps non-SRD WotC names as references without importing their prose", () => {
    for (const name of ["Blade Ward", "Feeblemind"]) {
      const reference = normalizeBundledSpellReference({ name, description: null, source: "Addon Author" }, srd)
      expect(reference.source).toBe("Wizards of the Coast")
      expect(fillEmptySpellWriteup(reference).description).toBe(SPELL_REFERENCE_IMPORT_NOTICE)
    }
    const packs = ["mage-hand-press", "kibbles-tasty"].flatMap((publisher) => {
      const folder = join(process.cwd(), "lib/seed-packs", publisher)
      return readdirSync(folder).filter((name) => name.endsWith(".json")).map((name) =>
        JSON.parse(readFileSync(join(folder, name), "utf8")) as { spells?: Array<{ name: string; description?: string; source?: string }> })
    })
    for (const pack of packs) {
      for (const spell of pack.spells ?? []) {
        expect(spell.description?.trim(), spell.name).toBeTruthy()
        if (spell.source === "Wizards of the Coast") expect(spell.description, spell.name).toBe(SPELL_REFERENCE_IMPORT_NOTICE)
      }
    }
  })
})
