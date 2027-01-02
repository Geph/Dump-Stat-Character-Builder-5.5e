import { describe, expect, it } from "vitest"
import { readJsonBatch } from "@/components/import/read-json-batch"
import { resolveExtractVersions } from "@/lib/import/incoming-extract-versions"
import { getMultipleClassImportBlock } from "@/lib/import/import-class-limits"
import { parseImportContentJsonDetailed } from "@/lib/import/parse-import-content-json"

const native = { type: "dnd-spell", version: 1, data: { name: "Glass Bell" } }
const extracted = { equipment: [{ name: "Copper Cup", category: "Other", description: "" }] }
const foundry = { _id: "glass", type: "spell", name: "Glass Bell", system: { level: 1, school: "abj" } }
const file = (name: string, document: unknown) => ({ name, text: JSON.stringify(document) })

describe("JSON intake", () => {
  it("keeps native documents intact, in their selected order", () => {
    const section = { type: "dump-stat-export", version: 1, items: [native] }
    expect(readJsonBatch([file("one.json", [native]), file("two.json", section)])).toEqual({
      kind: "transfer", documents: [native, section],
    })
  })

  it("submits supporting extracts as one review", () => {
    const library = { feats: [{ name: "Copper Working", description: "Shape metal." }] }
    expect(readJsonBatch([file("chapter.json", extracted), file("library.json", library)])).toEqual({
      kind: "extract", text: JSON.stringify([extracted, library]),
    })
  })

  it("retains Foundry documents together for cross-file UUID resolution", () => {
    const feature = { ...foundry, _id: "mark", type: "feat", name: "Glass Mark" }
    expect(readJsonBatch([file("bell.json", foundry), file("mark.json", feature)])).toEqual({
      kind: "extract", text: JSON.stringify([foundry, feature]),
    })
    expect(readJsonBatch([{ name: "items.db", text: [foundry, feature].map(item => JSON.stringify(item)).join("\n") }])).toEqual({
      kind: "extract", text: JSON.stringify([foundry, feature]),
    })
  })

  it("asks which filename supplies a conflicting raw row and preserves all other input", () => {
    const alpha = {name: "Copper Cup", category: "Other", description: "First version", icon: "existing"}
    const beta = {...alpha, description: "Second version", weight: 3}
    const other = {name: "Copper Spoon", category: "Other"}
    const reviewed = readJsonBatch([
      file("old.json", {equipment: [alpha, other]}),
      file("revised.json", {type: "import-content", edition: "second", content: {equipment: [beta]}}),
    ])
    expect(reviewed.kind).toBe("versions")
    if (reviewed.kind !== "versions") return
    const [group] = reviewed.review.conflicts
    expect(group.fields).toEqual(["description"])
    expect(group.versions.map(version => version.file)).toEqual(["old.json", "revised.json"])
    expect(() => resolveExtractVersions(reviewed.review, {})).toThrow(/Choose an incoming version/)
    const selected = resolveExtractVersions(reviewed.review, {[group.key]: group.versions[1].id})
    expect(JSON.parse(selected)).toEqual([
      {equipment: [other]},
      {type: "import-content", edition: "second", content: {equipment: [beta]}},
    ])
    expect(parseImportContentJsonDetailed(selected).ok).toBe(true)
  })

  it("keeps same-named abilities belonging to different owners in a single import", () => {
    const ability = (owner: string) => ({abilities: [{name: "Pulse", description: "A pulse.", source_type: "class", source_name: owner}]})
    const parsed = readJsonBatch([file("first.json", ability("Inventor")), file("second.json", ability("Mystic"))])
    expect(parsed.kind).toBe("extract")
    if (parsed.kind !== "extract") return
    const result = parseImportContentJsonDetailed(parsed.text)
    expect(result.ok && result.content.abilities?.map(row => row.source_name)).toEqual(["Inventor", "Mystic"])
  })

  it("merges identical and complementary chapter extracts without dropping original features or array metadata", () => {
    const writeup = {level: 1, name: "Craft", description: "Gain craft training."}
    const chapter = (features: unknown[], extras = {}) => ({classes: [{name: "Copperwright", features, ...extras}]})
    const feature = {level: 2, name: "Draw"}
    const result = readJsonBatch([
      file("first.json", chapter([writeup], {hit_die: 8})),
      file("duplicate.json", chapter([writeup])),
      file("second.json", chapter([feature], {description: "Works with metal."})),
    ])
    expect(result.kind).toBe("extract")
    if (result.kind === "extract") expect(JSON.parse(result.text)).toEqual(
      chapter([writeup, feature], {hit_die: 8, description: "Works with metal."}),
    )
  })

  it("keeps explicit subclass parents separate and leaves the class-family validation intact", () => {
    const family = (name: string) => ({classes: [{name, hit_die: 6, features: []}], subclasses: [{class_name: name, name: "Anchor", features: []}]})
    const result = readJsonBatch([file("tide.json", family("Tide")), file("gale.json", family("Gale"))])
    if (result.kind !== "extract") throw new Error("Expected two distinct families")
    const pending = parseImportContentJsonDetailed(result.text)
    if (!pending.ok) throw new Error(pending.error)
    expect(pending.content.subclasses?.map(row => row.class_name)).toEqual(["Tide", "Gale"])
    expect(getMultipleClassImportBlock(pending.content, "text")).toBeTruthy()
  })

  it("rejects a mixed or unrecognized file before starting either importer", () => {
    expect(() => readJsonBatch([file("native.json", native), file("extract.json", extracted)])).toThrow(/each format separately/)
    expect(() => readJsonBatch([file("valid.json", extracted), file("wrong.json", { somethingElse: [] })])).toThrow(/wrong\.json/)
  })
})
