import { localTransferStore } from "@/lib/data/transfer-store-local"
import { importLegacyItemsWithStore } from "@/lib/import/import-legacy-items"
import type { DumpStatExportItem } from "@/lib/import/dump-stat-export-format"

export type { DumpStatExportItem, ExportItemType } from "@/lib/import/dump-stat-export-format"
export type { ImportDumpStatResult } from "@/lib/import/import-legacy-items"
export { parseDumpStatExportJson } from "@/lib/import/dump-stat-export-format"

export async function importDumpStatExportItemsLocal(
  items: DumpStatExportItem[],
  source = "Dump Stat Export",
) {
  return importLegacyItemsWithStore(items, source, localTransferStore)
}
