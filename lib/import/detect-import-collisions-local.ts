import {
  deleteIndexedDbRow,
  getAllFromStore,
  putRows,
} from "@/lib/data/indexed-db-store"
import type { Filter } from "@/lib/db/repository"
import type { CompendiumTable } from "@/lib/db/tables"
import {
  buildImportCollisions,
  type ImportCollision,
} from "@/lib/import/import-collisions"
import type { ImportContent } from "@/lib/import/content-schema"

import { loadImportCollisionLibrary } from "./import-collision-library"

function applyFilters(rows: Record<string, unknown>[], filters: Filter[]): Record<string, unknown>[] {
  return rows.filter((row) =>
    filters.every((f) => {
      const val = row[f.column]
      if (f.op === "eq") return val === f.value || String(val) === String(f.value)
      if (f.op === "in") {
        return (f.values ?? []).some((v) => v === val || String(v) === String(val))
      }
      return true
    }),
  )
}

async function listRowsLocal(
  table: CompendiumTable,
  options: { filters?: Filter[] } = {},
): Promise<Record<string, unknown>[]> {
  const rows = await getAllFromStore(table)
  return applyFilters(rows, options.filters ?? [])
}

async function deleteWhereLocal(table: CompendiumTable, filters: Filter[]): Promise<void> {
  if (!filters.length) throw new Error("Refusing to delete without filters")
  const rows = await listRowsLocal(table, { filters })
  for (const row of rows) {
    if (typeof row.id === "string") {
      await deleteIndexedDbRow(table, row.id)
    }
  }
}

function newId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`
}

async function insertRowsLocal(
  table: CompendiumTable,
  rows: Record<string, unknown>[],
): Promise<void> {
  const now = new Date().toISOString()
  await putRows(
    table,
    rows.map((row) => ({
      ...row,
      id: typeof row.id === "string" ? row.id : newId(),
      created_at: row.created_at ?? now,
      updated_at: now,
    })),
  )
}

export async function fetchExistingForImportCollisionsLocal(content?: ImportContent) {
  return loadImportCollisionLibrary(content, async table => (await getAllFromStore(table)).map(row => ({
    id: row.id, name: String(row.name ?? ""), source: typeof row.source === "string" ? row.source : null,
    ...(table === "subclasses" ? {class_id: row.class_id} : {}),
    ...(table === "custom_abilities" ? {ability_role: row.ability_role, attached_to_id: row.attached_to_id,
      attached_to_type: row.attached_to_type, source_name: row.source_name, source_type: row.source_type,
      parent_class_name: row.parent_class_name} : {}),
  })))
}

export async function detectImportCollisionsLocal(content: ImportContent, materialSource = "Custom"): Promise<ImportCollision[]> {
  const existingByKind = await fetchExistingForImportCollisionsLocal(content)
  return buildImportCollisions(content, existingByKind, materialSource)
}

export {
  listRowsLocal,
  deleteWhereLocal,
  insertRowsLocal,
}
