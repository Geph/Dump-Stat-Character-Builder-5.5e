export function importSpellCatalog(rows: Record<string, unknown>[]) {
  return rows.map(row => ({
    id: row.id as string,
    name: row.name as string,
    source: (row.source as string | null | undefined) ?? null,
  }))
}
