import { describe, expect, it } from "vitest"
import { parseDumpStatExportJson, rowToExportItem } from "../dump-stat-export-format"
import { parseImportContentJsonDetailed } from "../parse-import-content-json"
import { prepareClassResourceUpserts } from "../class-resource-upsert"
import { combineImportContents } from "../merge-import-content"
import type { ImportContent } from "../content-schema"

describe("legacy import identities and validation", () => {
  it("rejects whole malformed or future native batches and keeps versionless v1 exports readable", () => {
    const valid = {type: "dnd-feat", data: {name: "Beacon"}}
    const bulk = (extra: object) => JSON.stringify({type: "dump-stat-export", items: [valid], ...extra})
    expect(parseDumpStatExportJson(bulk({}))).toEqual([{...valid, version: 1}])
    expect(() => parseDumpStatExportJson(bulk({version: 99}))).toThrow(/version/)
    expect(() => parseDumpStatExportJson(bulk({items: [valid, {type: "dnd-unknown"}]}))).toThrow(/item 2/)
    expect(() => parseDumpStatExportJson(bulk({items: [{type: "dnd-subclass", data: {name: "Orphan"}}]}))).toThrow(/parent/)
    expect(rowToExportItem("classes", {id: "old", creator_url: "https://example.com", name: "Beacon"})?.data)
      .toEqual({creator_url: "https://example.com", name: "Beacon"})
  })

  it("keeps same-named subclasses and abilities under different parents", () => {
    const parts = ["First Class", "Second Class"].map(class_name => ({subclasses: [{name: "Twin", class_name, features: [], description: null}]}))
    expect(combineImportContents(parts).subclasses?.map(row => row.class_name)).toEqual(["First Class", "Second Class"])
    const abilities = ["First Class", "Second Class"].map(source_name => ({abilities: [{name: "Twin", source_name, source_type: "class"}]})) as ImportContent[]
    expect(combineImportContents(abilities).abilities?.map(row => row.source_name)).toEqual(["First Class", "Second Class"])
    expect(parseImportContentJsonDetailed(JSON.stringify([parts[0], {mistyped: []}]))).toMatchObject({ok: false, error: expect.stringMatching(/item 2/)})
  })

  it("updates a resource by parent and key in place and leaves unrelated definitions intact", () => {
    const original = {id: "stable", class_id: "parent", resource_key: "pool", name: "My Pool", enabled: false, icon: "mine"}
    const revised = {...original, id: "elsewhere", name: "Pool", enabled: true, icon: "exported"}
    const other = {...revised, class_id: "other"}
    const result = prepareClassResourceUpserts([original], [revised, other], () => "new-id")
    expect(result[0]).toMatchObject({insert: false, row: {id: "stable", enabled: false, icon: "mine", name: "Pool"}})
    expect(result[1]).toMatchObject({insert: true, row: {id: "new-id", class_id: "other"}})
    expect(prepareClassResourceUpserts([original], [revised], () => "new-id", new Set(["parent"]))).toEqual([])
    expect(() => prepareClassResourceUpserts([original, {...original, id: "duplicate"}], [revised], () => "new-id")).toThrow(/Multiple resources/)
  })
})
