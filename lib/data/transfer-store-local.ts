import type { CompendiumTable } from "@/lib/db/tables"
import type { PortableLibrary } from "@/lib/import/portable-class"
import { snapshotText, STALE_PREVIEW, type TransferStore, type TransferWrite } from "@/lib/import/transfer-plan"
import { openDb } from "./indexed-db-store"

async function transact(
  tables: CompendiumTable[],
  update?: { expected: string; writes: TransferWrite[] },
): Promise<PortableLibrary> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(tables, update ? "readwrite" : "readonly")
    const library: PortableLibrary = {}
    let remaining = tables.length
    tx.oncomplete = () => resolve(library)
    tx.onabort = () => reject(tx.error ?? new Error("Import transaction was cancelled."))
    for (const table of tables) {
      const request = tx.objectStore(table).getAll()
      request.onsuccess = () => {
        library[table] = request.result
        if (--remaining || !update) return
        try {
          if (snapshotText(library) !== update.expected) throw new Error(STALE_PREVIEW)
          const now = new Date().toISOString()
          for (const {table, row, before} of update.writes) {
            const store = tx.objectStore(table)
            if (before) store.put({...before, ...row})
            else store.add({...row, created_at: now})
          }
        } catch (error) {
          tx.abort()
          reject(error)
        }
      }
    }
  })
}

export const localTransferStore: TransferStore = {
  read: tables => transact(tables),
  async commit(tables, expected, writes) {
    await transact(tables, {expected, writes})
  },
}
