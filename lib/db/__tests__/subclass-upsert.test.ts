import { afterEach, expect, it, vi } from "vitest"
import { getTableColumns } from "drizzle-orm"
import { drizzle } from "drizzle-orm/mysql2"
import type { Connection } from "mysql2/promise"
import * as db from "@/lib/db"
import { upsertByName } from "@/lib/db/repository"
import { SRD_SOURCE } from "@/lib/srd/source"

afterEach(() => vi.restoreAllMocks())

it("refreshes the selected hosted subclass inside a transaction and inserts a separate source", async () => {
  const raw = { id: "saved-champion", class_id: "fighter", name: "Champion", source: "SRD", enabled: 0 }
  const columns = Object.keys(getTableColumns(db.schema.subclasses))
  const sqlCalls: { sql: string; params: unknown[] }[] = []
  // Use Drizzle's MySQL compiler and mapper with a connection that returns driver-format rows.
  const connection = {
    query: async ({ sql }: { sql: string }, params: unknown[]) => {
      sqlCalls.push({ sql, params })
      if (sql.startsWith("select") && sql.includes("from `subclasses`")) {
        return [[columns.map(key => raw[key as keyof typeof raw] ?? null)], []]
      }
      if (sql.startsWith("select")) return [[["fighter"]], []]
      return [{ affectedRows: 1 }, []]
    },
  } as unknown as Connection
  vi.spyOn(db, "getDb").mockReturnValue(drizzle(connection, { schema: db.schema, mode: "default" }))
  await upsertByName("subclasses", [
    { class_id: "fighter", name: "Champion", source: SRD_SOURCE, description: "Refreshed" },
    { class_id: "fighter", name: "Champion", source: "Supplement" },
  ])
  expect(sqlCalls.map(({ sql }) => sql.split(" ")[0])).toEqual(["begin", "select", "select", "update", "insert", "commit"])
  expect(sqlCalls[1].sql).toMatch(/from `classes`.*for update$/)
  expect(sqlCalls[2].sql).toMatch(/from `subclasses`.*for update$/)
  expect(sqlCalls[3].sql).toMatch(/update `subclasses` set .* where `subclasses`\.`id` = \?$/)
  expect(sqlCalls[3].params.at(-1)).toBe(raw.id)
  expect(sqlCalls[3].params).toContain("Refreshed")
  expect(sqlCalls[4].params).toContain("Supplement")
  expect(sqlCalls[4].params).not.toContain(raw.id)
})
