import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { IDBFactory } from "fake-indexeddb"
import { openDb, getAllFromStore, upsertByName as localUpsert, deleteIndexedDbRow } from "@/lib/data/indexed-db-store"
import { persistImportedContentLocal } from "@/lib/data/persist-import-content-local"
import { closeDbPool } from "@/lib/db"
import { clearTable, listRows, upsertByName, deleteRowById } from "@/lib/db/repository"
import { persistImportedContent } from "@/lib/import/persist-import-content"
import { loadExampleSeedPack } from "../load-pack"
import { seedExamplePack, type ExamplePackPersistFn } from "../seed-example-pack"
import type { ExampleSeedPackId } from "../pack-ids"

type Row = Record<string, unknown>
type AbilityTable = "classes" | "subclasses" | "custom_abilities"
type Backend = {
  persist: ExamplePackPersistFn
  read: (table: AbilityTable) => Promise<Row[]>
  upsert: (table: AbilityTable, rows: Row[]) => Promise<unknown>
  removeAbility: (id: string) => Promise<void>
  clearAbilities: () => Promise<void>
}

const kibbles = "kibbles-tasty"
const mhp = "mage-hand-press"
const orders: ExampleSeedPackId[][] = [[kibbles, mhp], [mhp, kibbles]]

// Use real seed records and normal import normalization, attachment resolution and upserts.
// Only materialize the parent class/subclass rows and abilities relevant to these assertions.
async function prepareOwners(store: Backend) {
  for (const packId of orders[0]) {
    const {files, source} = await loadExampleSeedPack(packId)
    const classes = files.flatMap(file => (file.classes ?? []).map(c => ({name: c.name, source})))
    await store.upsert("classes", classes)
    const classIds = new Map((await store.read("classes")).map(row => [row.name, row.id]))
    const subclasses = files.flatMap(file => (file.subclasses ?? []).map(sub =>
      ({name: sub.name, class_id: classIds.get(sub.class_name), source})))
    await store.upsert("subclasses", subclasses)
  }
}

async function seed(store: Backend, order: ExampleSeedPackId[]) {
  for (const packId of order) {
    const result = await seedExamplePack(packId, async (file, source, opts) => file.abilities?.length
      ? store.persist({abilities: file.abilities}, source, opts)
      : {totalImported: 0, breakdown: {}, warnings: []})
    expect(result.errors).toEqual([])
  }
}

const lostUpgrades = [
  ["Cloaking Device", "Golemsmith"], ["Iron Fortress", "Golemsmith"], ["Powered Charge", "Golemsmith"],
  ["Crushing Grip", "Fleshsmith"], ["Extended Range", "Thundersmith"],
]

async function verifyAbilities(store: Backend) {
  const rows = await store.read("custom_abilities")
  const owners = [...await store.read("classes"), ...await store.read("subclasses")]
  const owner = (row: Row) => owners.find(parent => parent.id === row.attached_to_id)?.name
  const named = (name: string) => rows.filter(row => row.name === name)
  const ownerNames = (name: string) => named(name).map(row => owner(row) ?? "Compendium").sort()
  const sourceRows = rows.filter(row => row.source === "Kibbles Tasty")
  expect(sourceRows).toHaveLength(570)
  expect(sourceRows.filter(row => row.ability_role === "upgrade")).toHaveLength(366)
  for (const name of ["Cloaking Device", "Iron Fortress", "Powered Charge"]) {
    expect(ownerNames(name)).toEqual(["Golemsmith", "Warsmith"])
  }
  expect(ownerNames("Crushing Grip")).toEqual(["Fleshsmith", "Warden (Kibbles Tasty)"])
  expect(ownerNames("Extended Range")).toEqual(["Thundersmith", "Warmage"])
  expect(ownerNames("Eagle Eye [Maneuver]")).toEqual(["Deadeye", "Eagle Banner"])
  expect(ownerNames("Dodge Roll")).toEqual(["Gunslinger", "Vagabond"])
  expect(ownerNames("Morale Boost")).toEqual(["Captain", "House of Kings"])
  expect(named("Morale Boost").map(row => row.ability_role).sort()).toEqual(["discipline", "knack"])
  expect(ownerNames("Shift")).toEqual(["Compendium", "Craftsman", "Dancer"])
  const strikes = named("Staggering Strike")
  expect(strikes).toHaveLength(2)
  expect(strikes.find(row => owner(row) === "Captain")?.eligible_classes).toEqual(["Captain"])
  for (const shared of [strikes.find(row => owner(row) !== "Captain"), ...named("Bear Hug")]) {
    expect([...(shared?.eligible_classes as string[] ?? [])].sort()).toEqual(["Vagabond", "Warden", "Warden (Mage Hand Press)"])
  }
  expect(named("Bear Hug")).toHaveLength(1)
  const ids = new Map(rows.map(row =>
    [JSON.stringify([row.name, row.source, row.ability_role, row.attached_to_type, owner(row)]), row.id]))
  expect(ids.size).toBe(rows.length)
  return {ids, lost: lostUpgrades.map(([name, parent]) => String(named(name).find(row => owner(row) === parent)!.id))}
}

function exerciseSeeds(store: Backend) {
  beforeAll(() => prepareOwners(store))
  afterEach(() => store.clearAbilities())

  it("keeps distinct owners and one ID per identity across overlapping imports", async () => {
    const owners = (await store.read("subclasses")).filter(row => row.name === "Golemsmith" || row.name === "Warsmith")
    expect(owners).toHaveLength(2)
    const abilities = owners.map(row => ({
      name: "Cloaking Device", source: "Kibbles Tasty", ability_role: "upgrade",
      attached_to_type: "subclass", attached_to_id: row.id,
    }))
    await Promise.all([
      store.upsert("custom_abilities", abilities),
      store.upsert("custom_abilities", [...abilities].reverse()),
    ])
    const rows = await store.read("custom_abilities")
    expect(rows.map(row => row.attached_to_id).sort()).toEqual(owners.map(owner => owner.id).sort())
    expect(new Set(rows.map(row => row.id)).size).toBe(2)
  })

  for (const order of orders) {
    it(`retains every ability and its ID when seeding ${order.join(" then ")} and reseeding`, async () => {
      expect(await store.read("custom_abilities")).toHaveLength(0)
      await seed(store, order)
      const {ids, lost} = await verifyAbilities(store)
      await seed(store, [...order].reverse())
      expect((await verifyAbilities(store)).ids).toEqual(ids)

      // The former name-only upsert left exactly these five identities absent. The
      // surviving rows are the only evidence available to a manual reseed.
      if (order[0] === kibbles) {
        for (const id of lost) await store.removeAbility(id)
        expect((await store.read("custom_abilities")).filter(row => row.source === "Kibbles Tasty")).toHaveLength(565)
        await seed(store, [kibbles])
        const repaired = await verifyAbilities(store)
        for (const [identity, id] of ids) {
          if (!lost.includes(String(id))) expect(repaired.ids.get(identity)).toBe(id)
        }
        await seed(store, [kibbles])
        expect((await verifyAbilities(store)).ids).toEqual(repaired.ids)
      }
    }, 120_000)
  }
}

describe("publisher ability seeds on IndexedDB", () => {
  beforeAll(() => vi.stubGlobal("indexedDB", new IDBFactory()))
  afterAll(() => vi.unstubAllGlobals())
  exerciseSeeds({
    persist: persistImportedContentLocal, read: getAllFromStore, upsert: localUpsert,
    removeAbility: id => deleteIndexedDbRow("custom_abilities", id),
    async clearAbilities() {
      const db = await openDb()
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("custom_abilities", "readwrite")
        tx.objectStore("custom_abilities").clear()
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      })
    },
  })
})

// Opt-in only: provision an empty disposable MySQL schema with migrations applied.
// Never use DATABASE_URL or the database configured for the running application.
const mysqlUrl = process.env.DUMP_STAT_ABILITY_TEST_MYSQL_URL
describe.skipIf(!mysqlUrl)("publisher ability seeds on MySQL", () => {
  let ready = false
  beforeAll(async () => {
    const target = new URL(mysqlUrl!)
    if (target.protocol !== "mysql:" || target.hostname !== "127.0.0.1" || !target.port ||
        target.port === "3306" || target.username !== "ability_test" ||
        target.pathname !== "/dump_stat_ability_test" || target.search) {
      throw new Error("Use ability_test on a dedicated dump_stat_ability_test MySQL database on a loopback test port.")
    }
    vi.stubEnv("DATABASE_URL", mysqlUrl!)
    if ((await listRows("custom_abilities")).length) throw new Error("The disposable ability test table must be empty.")
    ready = true
  })
  afterAll(async () => {await closeDbPool(); vi.unstubAllEnvs()})
  exerciseSeeds({
    persist: persistImportedContent, read: listRows, upsert: upsertByName,
    removeAbility: id => deleteRowById("custom_abilities", id),
    async clearAbilities() { if (ready) await clearTable("custom_abilities") },
  })
})
