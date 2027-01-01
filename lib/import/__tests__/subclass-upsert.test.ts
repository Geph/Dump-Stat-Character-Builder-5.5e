import { describe, expect, it } from "vitest"
import { prepareSubclassUpserts } from "@/lib/import/subclass-upsert"
import { SRD_SOURCE } from "@/lib/srd/source"

const champion = { id: "original", name: "Champion", class_id: "fighter", source: "SRD" }

describe("subclass persistence", () => {
  it("retains the selected subclass across a legacy SRD refresh and keeps display choices", () => {
    const saved = { ...champion, icon: "custom", enabled: false, created_at: "original date" }
    const incoming = { ...champion, id: "foreign", source: SRD_SOURCE, enabled: true, icon: "default", description: "Revised" }
    const writes = prepareSubclassUpserts([saved], [incoming], () => "new")
    expect(writes).toEqual([{ insert: false, row: { ...saved, source: SRD_SOURCE, description: "Revised" } }])
  })

  it("keeps homonyms on other classes and from other sources separate", () => {
    const incoming = { ...champion, name: " champion ", source: "Publisher" }
    const stored = [
      champion,
      { ...incoming, class_id: "paladin", id: "elsewhere" },
      { ...incoming, source: "publisher", id: "local" },
    ]
    const writes = prepareSubclassUpserts(stored, [incoming], () => "new")
    expect(writes).toMatchObject([{ insert: false, row: { id: "local", class_id: "fighter" } }])
    expect(prepareSubclassUpserts([champion], [incoming, incoming], () => "new"))
      .toMatchObject([{ insert: true, row: { id: "new", source: "Publisher" } }])
  })

  it("merges existing feature choices on an explicit parent-class update", () => {
    const existing = { ...champion, features: [{ name: "Existing pick" }] }
    const incoming = { ...champion, source: "Revised source", features: [{ name: "Added pick" }] }
    expect(prepareSubclassUpserts([existing], [incoming], () => "new", new Set(["fighter"])))
      .toMatchObject([{ insert: false, row: { id: champion.id, features: [...existing.features, ...incoming.features] } }])
  })

  it("retains omitted spellcasting and toggles, and honors an explicit spellcasting removal", () => {
    const stored = { ...champion, spellcasting: { caster_progression: "third" }, new_toggles: [{ key: "focus" }] }
    const incoming = { ...champion, spellcasting: undefined, new_toggles: undefined }
    expect(prepareSubclassUpserts([stored], [incoming], () => "new")[0].row).toMatchObject(stored)
    expect(prepareSubclassUpserts([stored], [{ ...incoming, spellcasting: null }], () => "new")[0].row)
      .toMatchObject({ spellcasting: null, new_toggles: stored.new_toggles })
  })

  it("does not overwrite one of several ambiguous matches", () => {
    const alternative = { ...champion, id: "other", source: "Supplement" }
    const incoming = { ...champion, source: "New source" }
    expect(prepareSubclassUpserts([champion, alternative], [incoming], () => "new", new Set(["fighter"])))
      .toMatchObject([{ insert: true, row: { id: "new" } }])
    expect(() => prepareSubclassUpserts([champion, { ...champion, id: "duplicate" }], [champion], () => "new"))
      .toThrow(/Multiple stored subclasses/)
  })
})
