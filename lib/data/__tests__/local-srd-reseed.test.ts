import { expect, it, vi } from "vitest"
import { ensureLocalSrdSeed, seedLocalSrd } from "@/lib/data/local-seed"
import { getSrdSeedData } from "@/lib/srd/load-seed"
import { prepareSubclassUpserts } from "@/lib/import/subclass-upsert"

type Row = Record<string, unknown>
const tables = new Map<string, Row[]>()
function rows(table: string) {
  return tables.get(table) ?? []
}

vi.mock("@/lib/data/indexed-db-store", () => ({
  getAllFromStore: (table: string) => rows(table),
  // Seed fixtures only need class and language catalog reads and subclass writes.
  upsertByName: (table: string, incoming: Row[]) => {
    if (table !== "classes" && table !== "languages") return
    const stored = rows(table)
    tables.set(table, incoming.map(row => ({
      ...row, id: stored.find(prev => prev.name === row.name)?.id ?? crypto.randomUUID(),
    })))
  },
  upsertSubclasses: (incoming: Row[]) => {
    const writes = prepareSubclassUpserts(rows("subclasses"), incoming, crypto.randomUUID.bind(crypto))
    tables.set("subclasses", writes.map(({ row }) => row))
  },
  putRows: vi.fn(),
  deleteIndexedDbRow: vi.fn(),
  isIndexedDbEmpty: () => !tables.size,
  getIndexedDbRowCounts: vi.fn(),
}))
vi.mock("@/lib/db/client", () => ({ createClient: vi.fn() }))
vi.mock("@/lib/compendium/ensure-modifier-catalog", () => ({ ensureModifierCatalog: vi.fn() }))

it("keeps the seeded subclass IDs and all reported languages after explicit reseeding and a version refresh", async () => {
  const settings = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => settings.get(key) ?? null,
    setItem: (key: string, value: string) => settings.set(key, value),
    removeItem: (key: string) => settings.delete(key),
  })
  try {
    const seed = getSrdSeedData()
    const first = await seedLocalSrd()
    const expectedLanguages = seed.languages.map(row => row.name).sort()
    const savedSelections = new Map(rows("subclasses").map(row => [row.name, row.id]))
    expect(savedSelections.size).toBe(seed.subclasses.length)
    expect(savedSelections.has("Champion")).toBe(true)
    expect(rows("languages").map(row => row.name).sort()).toEqual(expectedLanguages)
    expect(first.breakdown.languages).toBe(expectedLanguages.length)

    const verifyCatalog = () => {
      expect(new Map(rows("subclasses").map(row => [row.name, row.id]))).toEqual(savedSelections)
      expect(rows("languages").map(row => row.name).sort()).toEqual(expectedLanguages)
    }
    await seedLocalSrd()
    verifyCatalog()
    settings.set("dump-stat-srd-version", "old")
    await ensureLocalSrdSeed()
    verifyCatalog()
  } finally {
    vi.unstubAllGlobals()
  }
})
