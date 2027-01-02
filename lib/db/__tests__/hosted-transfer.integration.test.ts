import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { randomUUID } from "node:crypto"
import { closeDbPool } from "@/lib/db"
import { hostedTransferStore } from "@/lib/db/transfer-store"
import { runTransfer, snapshotText, STALE_PREVIEW } from "@/lib/import/transfer-plan"
import { buildWiringPack } from "@/lib/import/wiring-pack"

// Opt-in integration fixture. Start a disposable MySQL with mysql/schema.sql applied.
// Deliberately never fall back to the application's configured database.
const url = process.env.DUMP_STAT_TEST_MYSQL_URL
describe.skipIf(!url)("hosted compendium transfers on MySQL", () => {
  beforeAll(() => {
    const target = new URL(url!)
    if (target.protocol !== "mysql:" || target.hostname !== "127.0.0.1" ||
        !target.port || target.port === "3306" || target.username !== "transfer_test" ||
        target.pathname !== "/dump_stat_transfer_test" || target.search) {
      throw new Error("Use the dedicated transfer_test user and dump_stat_transfer_test database on a loopback test port.")
    }
    vi.stubEnv("DATABASE_URL", url!)
  })
  afterAll(async () => {
    await closeDbPool()
    vi.unstubAllEnvs()
  })

  it("commits a child, class and wiring as one batch, supports retries, and rejects a stale preview", async () => {
    const name = `Clockwright ${randomUUID().slice(0, 8)}`
    const source = "Test Workshop"
    const feature = {name: "Wind Up", level: 1, description: "Keep my notes"}
    const pack = buildWiringPack("sender", {classes: [{id: "sender", name, source,
      features: [{...feature, limitedUses: {type: "fixed", fixedAmount: 3}}]}]}).pack
    const documents = [
      pack,
      {type: "dnd-subclass", version: 1, data: {class_name: name, name: `Brass ${name}`, features: [], source}},
      {type: "dnd-class", version: 1, data: {name, source, features: [feature]}},
    ]
    const preview = await runTransfer(documents, {}, hostedTransferStore)
    expect(preview.canApply).toBe(true)
    expect((await hostedTransferStore.read(["classes"])).classes?.some(row => row.name === name)).toBe(false)
    expect((await runTransfer(documents, {}, hostedTransferStore, preview.token)).count).toBe(2)
    const saved = await hostedTransferStore.read(["classes", "subclasses"])
    const parent = saved.classes!.find(row => row.name === name)!
    expect(parent.id).not.toBe("sender")
    expect(parent.features).toMatchObject([{...feature, limitedUses: {type: "fixed", fixedAmount: 3}}])
    expect(saved.subclasses!.find(row => row.name === `Brass ${name}`)?.class_id).toBe(parent.id)
    const repeat = await runTransfer([pack], {}, hostedTransferStore)
    expect((await runTransfer([pack], {}, hostedTransferStore, repeat.token)).count).toBe(0)

    const snapshot = await hostedTransferStore.read(["classes"])
    const original = snapshot.classes!.find(row => row.name === name)!
    await hostedTransferStore.commit(["classes"], snapshotText(snapshot), [{
      table: "classes", before: original, row: {...original, id: String(original.id), description: "Edited after preview"},
    }])
    await expect(runTransfer([pack], {}, hostedTransferStore, repeat.token)).rejects.toThrow(STALE_PREVIEW)
    await expect(hostedTransferStore.commit(["classes"], snapshotText(snapshot), [])).rejects.toThrow(STALE_PREVIEW)
    expect((await hostedTransferStore.read(["classes"])).classes!.find(row => row.name === name)?.description).toBe("Edited after preview")
  })

  it("rolls back earlier writes when a later INSERT fails", async () => {
    const row = {id: randomUUID(), name: `Rollback ${randomUUID()}`}
    const snapshot = await hostedTransferStore.read(["classes"])
    await expect(hostedTransferStore.commit(["classes"], snapshotText(snapshot), [
      {table: "classes", before: null, row},
      {table: "classes", before: null, row: {...row, id: randomUUID()}},
    ])).rejects.toThrow()
    expect((await hostedTransferStore.read(["classes"])).classes!.some(existing => existing.name === row.name)).toBe(false)
  })

  it("requires consent before dropping a nonempty field MySQL cannot store", async () => {
    const name = `Field mapping ${randomUUID()}`
    const documents = [{type: "dnd-class", version: 1, data: {name, source: "Test Workshop", custom_notes: "Private homebrew note"}}]
    const preview = await runTransfer(documents, {}, hostedTransferStore)
    const problem = preview.entries.find(entry => entry.message?.includes("custom_notes"))
    expect(problem?.status).toBe("unresolved")
    expect(preview.canApply).toBe(false)
    await expect(runTransfer(documents, {}, hostedTransferStore, preview.token)).rejects.toThrow(/resolve/i)
    const choices = {[problem!.key]: "omit"}
    const accepted = await runTransfer(documents, choices, hostedTransferStore)
    expect((await runTransfer(documents, choices, hostedTransferStore, accepted.token)).count).toBe(1)
    expect((await hostedTransferStore.read(["classes"])).classes!.find(row => row.name === name)).toMatchObject({name, source: "Test Workshop"})
  })
})
