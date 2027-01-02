import { eq, getTableColumns } from "drizzle-orm"
import type { PortableLibrary } from "@/lib/import/portable-class"
import { snapshotText, STALE_PREVIEW, type TransferStore } from "@/lib/import/transfer-plan"
import { getDb, schema } from "./index"
import { serializeRows } from "./serialize"
import { COMPENDIUM_TABLES } from "./tables"

const columns = new Map(COMPENDIUM_TABLES.map(name => [name, new Set(Object.keys(getTableColumns(schema.tableMap[name])))]))

export const hostedTransferStore: TransferStore = {
  columns: table => columns.get(table)!,
  async read(tables) {
    return getDb().transaction(async tx => {
      const library: PortableLibrary = {}
      for (const table of tables) {
        library[table] = serializeRows(await tx.select().from(schema.tableMap[table]))
      }
      return library
    }, {isolationLevel: "repeatable read"})
  },
  async commit(tables, expected, writes) {
    await getDb().transaction(async tx => {
      const library: PortableLibrary = {}
      for (const name of tables) {
        const table = schema.tableMap[name]
        library[name] = serializeRows(await tx.select().from(table).orderBy(table.id).for("update"))
      }
      if (snapshotText(library) !== expected) throw new Error(STALE_PREVIEW)
      for (const {table: name, row, before} of writes) {
        const table = schema.tableMap[name]
        const {id, created_at: _created, updated_at: _updated, ...fields} = row
        if (before) await tx.update(table).set(fields).where(eq(table.id, id))
        else await tx.insert(table).values({id, ...fields} as typeof table.$inferInsert)
      }
    }, {isolationLevel: "repeatable read"})
  },
}
