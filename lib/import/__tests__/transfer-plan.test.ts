import { describe, expect, it } from "vitest"
import type { PortableLibrary } from "../portable-class"
import { runTransfer, snapshotText, STALE_PREVIEW, type TransferStore } from "../transfer-plan"
import { buildWiringPack, parseWiringPack } from "../wiring-pack"

function memoryStore(rows: PortableLibrary) {
  let library = structuredClone(rows)
  const store: TransferStore = {
    async read(tables) {
      return Object.fromEntries(tables.map(table => [table, structuredClone(library[table] ?? [])]))
    },
    async commit(tables, expected, writes) {
      const current = await this.read(tables)
      if (snapshotText(current) !== expected) throw new Error(STALE_PREVIEW)
      const next = structuredClone(library)
      for (const {table, row} of writes) {
        const rows = next[table] ?? []
        next[table] = [...rows.filter(r => r.id !== row.id), row]
      }
      library = next
    },
  }
  return {store, rows: () => library}
}

describe("confirmed compendium transfers", () => {
  const document = {type: "dnd-class", version: 1, data: {name: "Surveyor", source: "Table rules", features: []}}
  it("previews without writing, applies once and retains destination IDs on retry", async () => {
    const {store, rows} = memoryStore({})
    const preview = await runTransfer([document], {}, store)
    expect(preview.canApply).toBe(true)
    expect(rows().classes).toBeUndefined()
    await runTransfer([document], {}, store, preview.token)
    const added = structuredClone(rows().classes)
    expect(added).toHaveLength(1)
    const repeated = await runTransfer([document], {}, store)
    expect(repeated.entries[0].status).toBe("unchanged")
    await runTransfer([document], {}, store, repeated.token)
    expect(rows().classes).toEqual(added)
  })
  it("asks for a fresh preview if the library changed in the meantime", async () => {
    const {store, rows} = memoryStore({classes: []})
    const preview = await runTransfer([document], {}, store)
    rows().classes!.push({id: "new", name: "Surveyor", source: "Table rules", description: "Locally edited"})
    await expect(runTransfer([document], {}, store, preview.token)).rejects.toThrow(STALE_PREVIEW)
    await expect(runTransfer([document], {"0/r1": "replace"}, store, undefined, preview.token)).rejects.toThrow(STALE_PREVIEW)
    expect(rows().classes?.[0].description).toBe("Locally edited")
  })
  it("requires consent before dropping a nonempty setting a destination cannot store", async () => {
    const {store, rows} = memoryStore({})
    store.columns = () => new Set(["name", "features", "source"])
    const docs = [{...document, data: {...document.data, multiclass_prerequisite_groups: [{options: [{ability: "wisdom", minimum: 13}]}]}}]
    const initial = await runTransfer(docs, {}, store)
    expect(initial.canApply).toBe(false)
    const question = initial.entries.find(e => e.message?.includes("multiclass_prerequisite_groups"))!
    await expect(runTransfer(docs, {}, store, initial.token)).rejects.toThrow(/resolve/i)
    expect(rows().classes).toBeUndefined()
    const choices = {[question.key]: "omit"}
    const accepted = await runTransfer(docs, choices, store)
    await runTransfer(docs, choices, store, accepted.token)
    expect(rows().classes?.[0]).not.toHaveProperty("multiclass_prerequisite_groups")
    expect((await runTransfer(docs, choices, store)).count).toBe(0)
  })
  it("applies a class, its child, and a preceding wiring pack in one parent-first commit", async () => {
    const feature = {name: "Field Notes", level: 1, description: "My private source notes"}
    const wire = buildWiringPack("sender", {classes: [{
      id: "sender", name: "Surveyor", source: "Table rules", features: [{...feature, limitedUses: {type: "fixed", fixedAmount: 3}}],
    }]}, "2.1").pack
    expect(JSON.stringify(wire)).not.toContain(feature.description)
    expect(wire.manifest.bookVersion).toBe("2.1")
    const parent = {...document, data: {...document.data, features: [{...feature, description: "Recipient’s own text"}]}}
    const child = {type: "dnd-subclass", version: 1, data: {name: "Guide", class_name: "Surveyor", features: []}}
    const docs = [wire, child, parent]
    const {store, rows} = memoryStore({})
    const writes: string[][] = []
    const original = store.commit.bind(store)
    store.commit = async (tables, snapshot, changes) => {
      writes.push(changes.map(w => w.table))
      await original(tables, snapshot, changes)
    }
    const preview = await runTransfer(docs, {}, store)
    expect(preview.entries.filter(e => e.status === "unresolved" || e.status === "conflict")).toEqual([])
    await runTransfer(docs, {}, store, preview.token)
    expect(writes).toEqual([["classes", "subclasses"]])
    const klass = rows().classes![0]
    expect(klass.features).toEqual([{...feature, description: "Recipient’s own text", limitedUses: {type: "fixed", fixedAmount: 3}}])
    expect(rows().subclasses?.[0].class_id).toBe(klass.id)
    const repeated = await runTransfer([wire], {}, store)
    expect(repeated.canApply).toBe(true)
    expect(repeated.count).toBe(0)
    const batchAgain = await runTransfer(docs, {}, store)
    expect(batchAgain.entries.filter(e => e.status === "conflict" || e.status === "unresolved")).toEqual([])
    expect(batchAgain.count).toBe(0)
  })
  it("rejects prose even inside a nested settings object and rejects duplicate targets", () => {
    const target = {kind: "feature", name: "Field Notes", source: "Table rules", level: 1,
      values: {limitedUses: {type: "fixed", fixedAmount: 2}}}
    const pack = {type: "dump-stat-wiring-pack", version: 1, manifest: {source: "Table rules", className: "Surveyor", subclasses: []}, targets: [target]}
    expect(() => parseWiringPack({...pack, targets: [target, target]})).toThrow(/repeated/i)
    expect(() => parseWiringPack({...pack, targets: [{...target,
      values: {limitedUses: {...target.values.limitedUses, description: "Private text"}}}]})).toThrow(/invalid|unsupported/i)
  })
  it("can apply a feature-only pack spending a pool already in the recipient’s library", async () => {
    const {store} = memoryStore({
      classes: [{id: "recipient", name: "Surveyor", source: "Table rules", features: [{name: "Field Notes", level: 1}]}],
      class_resources: [{id: "pool", class_id: "recipient", name: "Bearings", resource_key: "bearings", uses: {type: "fixed", fixedAmount: 3}}],
    })
    const pack = {type: "dump-stat-wiring-pack", version: 1, manifest: {source: "Table rules", className: "Surveyor", subclasses: []},
      targets: [{kind: "feature", name: "Field Notes", source: "Table rules", level: 1,
        values: {limitedUses: {type: "class_resource", classResourceKey: "bearings", classResourceAmount: 1}}}]}
    const preview = await runTransfer([pack], {}, store)
    expect(preview.entries.filter(e => e.status === "unresolved")).toEqual([])
    expect((await runTransfer([pack], {}, store, preview.token)).count).toBe(1)
  })
})
