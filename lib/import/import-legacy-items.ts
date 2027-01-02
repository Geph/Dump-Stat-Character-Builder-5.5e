import { DUMP_STAT_EXPORT_TYPE, type DumpStatExportItem } from "./dump-stat-export-format"
import { sanitizeImportRowSource } from "./sanitize-import-source"
import { runTransfer, type TransferStore } from "./transfer-plan"

export type ImportDumpStatResult = { count: number; breakdown: Record<string, number> }

/** Compatibility entry point for v1 imports. Use interactive review for any conflicting records. */
export async function importLegacyItemsWithStore(
  items: DumpStatExportItem[], source: string, store: TransferStore,
): Promise<ImportDumpStatResult> {
  if (!items.length) return { count: 0, breakdown: {} }
  const documents = [{
    type: DUMP_STAT_EXPORT_TYPE, version: 1,
    items: items.map(item => ({
      ...item, data: { ...item.data, source: sanitizeImportRowSource(item.data.source, source) },
    })),
  }]
  const preview = await runTransfer(documents, {}, store)
  if (!preview.canApply) {
    const problems = preview.entries.filter(row => row.status === "conflict" || row.status === "unresolved")
    throw new Error(`Open the JSON in Import to review these entries: ${problems.map(row => row.message ? `${row.name} (${row.message})` : row.name).join(", ")}.`)
  }
  const result = await runTransfer(documents, {}, store, preview.token)
  const breakdown: Record<string, number> = {}
  for (const row of result.entries) {
    if (row.status !== "add" && row.status !== "replace") continue
    const key = row.table === "custom_abilities" ? "abilities" : row.table
    breakdown[key] = (breakdown[key] ?? 0) + 1
  }
  return { count: result.count, breakdown }
}
