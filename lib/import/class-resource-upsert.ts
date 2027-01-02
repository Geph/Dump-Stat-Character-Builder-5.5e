type Row = Record<string, unknown>

function resourceIdentity(row: Row): string {
  const key = String(row.resource_key ?? "").trim().toLowerCase()
  if (!row.class_id || !key) throw new Error("A class resource needs a parent class and a resource key.")
  return JSON.stringify([row.class_id, key])
}

/** Both stores identify resource definitions by parent and key. Preserve their row IDs on refresh. */
export function prepareClassResourceUpserts(
  stored: Row[],
  incoming: Row[],
  newId: () => string,
  keepExistingForClasses: ReadonlySet<string> = new Set(),
) {
  const matches = new Map<string, Row[]>()
  for (const row of stored) {
    if (!row.class_id || !row.resource_key) continue
    const key = resourceIdentity(row)
    const group = matches.get(key) ?? []
    group.push(row)
    matches.set(key, group)
  }
  const writes = new Map<string, { row: Row; insert: boolean }>()
  for (const item of incoming) {
    const key = resourceIdentity(item)
    const candidates = matches.get(key) ?? []
    if (candidates.length > 1) throw new Error(`Multiple resources match "${item.resource_key}" on the same class. Resolve the duplicate before importing.`)
    const existing = candidates[0]
    if (existing && keepExistingForClasses.has(String(item.class_id))) continue
    const row: Row = { ...existing, ...item, id: existing?.id ?? newId() }
    if (existing) {
      // Spent charges and linked actions refer to this stored key as well as the parent ID.
      row.resource_key = existing.resource_key
      for (const field of ["created_at", "enabled", "icon", "accent_color", "card_image_url"] as const) {
        if (existing[field] != null) row[field] = existing[field]
      }
    }
    writes.set(key, { row, insert: writes.get(key)?.insert ?? !existing })
    matches.set(key, [row])
  }
  return [...writes.values()]
}
