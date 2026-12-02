import { mergeRowForUpdate } from "@/lib/import/merge-collision-update"
import { LEGACY_SRD_SOURCES, SRD_SOURCE } from "@/lib/srd/source"

type Row = Record<string, unknown>

function normalizedKey(value: unknown): string {
  return String(value ?? "").trim().toLowerCase()
}

function sourceKey(source: unknown): string {
  const key = normalizedKey(source) || "custom"
  return LEGACY_SRD_SOURCES.some(label => normalizedKey(label) === key) ? SRD_SOURCE : key
}

/** Refresh rows by parent, source and name. A saved character references the existing primary key. */
export function prepareSubclassUpserts(
  stored: Row[],
  incoming: Row[],
  newId: () => string,
  mergeClassIds: ReadonlySet<string> = new Set(),
) {
  const catalog = [...stored]
  const writes = new Map<string, { row: Row; insert: boolean }>()
  for (const item of incoming) {
    const name = normalizedKey(item.name)
    if (!name || !item.class_id) throw new Error("A subclass requires a name and parent class")
    const matches = catalog.filter(row => row.class_id === item.class_id && normalizedKey(row.name) === name)
    const source = sourceKey(item.source)
    const sameSource = matches.filter(row => sourceKey(row.source) === source)
    if (sameSource.length > 1) {
      throw new Error(`Multiple stored subclasses match "${item.name}" for the same class and source (${item.source}). Check the duplicate entries before retrying.`)
    }
    const merge = mergeClassIds.has(String(item.class_id))
    const previous = sameSource[0] ?? (merge && matches.length === 1 ? matches[0] : undefined)
    const id = previous ? String(previous.id) : newId()
    const supplied = Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined))
    const row = previous && merge ? mergeRowForUpdate(previous, supplied) : { ...previous, ...supplied }
    row.id = id
    if (previous) {
      row.created_at = previous.created_at
      if ("enabled" in previous) row.enabled = previous.enabled
      for (const field of ["icon", "card_image_url", "accent_color"]) {
        if (previous[field]) row[field] = previous[field]
      }
      catalog[catalog.indexOf(previous)] = row
    } else {
      catalog.push(row)
    }
    writes.set(id, { row, insert: writes.get(id)?.insert ?? !previous })
  }
  return [...writes.values()]
}
