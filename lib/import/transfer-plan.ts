import type { CompendiumTable } from "@/lib/db/tables"
import {
  parsePortableContent, planPortableContent, portableTables, type PortableLibrary, type ParsedPortableContent,
} from "./portable-class"
import { parseWiringPack, wiringTables, WIRING_PACK_TYPE, type WiringPack } from "./wiring-pack"
import { planWiringPack } from "./wiring-pack-plan"
import type { PortableEntry, PortableWrite } from "./portable-class-plan"

export type TransferEntry = Omit<PortableEntry, "table"> & {table: string}
export type TransferPreview = { entries: TransferEntry[]; canApply: boolean; token: string }
export type TransferWrite = PortableWrite
export interface TransferStore {
  columns?(table: CompendiumTable): ReadonlySet<string>
  read(tables: CompendiumTable[]): Promise<PortableLibrary>
  commit(tables: CompendiumTable[], snapshot: string, writes: TransferWrite[]): Promise<void>
}

export const STALE_PREVIEW = "Your library changed since this preview. Preview the files again."

// Sort keys and records so IndexedDB and SQL iteration order never implies an edit.
export function snapshotText(library: PortableLibrary): string {
  const rows = Object.fromEntries(Object.entries(library).map(([table, records]) =>
    [table, [...records].sort((a, b) => String(a.id).localeCompare(String(b.id)))],
  ))
  return JSON.stringify(rows, (_key, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
  })
}

function parseTransfers(documents: unknown[], store: TransferStore) {
  if (!Array.isArray(documents) || !documents.length) throw new Error("Choose at least one import file.")
  const content: ParsedPortableContent[] = []
  const unsupported = new Map<string, {table: CompendiumTable; fields: string[]; names: string[]}>()
  const packs: WiringPack[] = []
  for (const document of documents) {
    if (document && typeof document === "object" && "type" in document && document.type === WIRING_PACK_TYPE) {
      packs.push(parseWiringPack(document))
    } else {
      const result = parsePortableContent(document)
      if (!result) throw new Error("Unrecognized Dump Stat import format.")
      if (store.columns) {
        for (const item of result.items) {
          const columns = store.columns(item.table)
          const omitted: string[] = []
          const data = {...item.data}
          for (const [field, value] of Object.entries(data)) {
            if (columns.has(field)) continue
            // Legacy files may use the parent name to bind class_id during planning.
            if (result.format === "legacy" && (item.table === "subclasses" || item.table === "class_resources") &&
                (field === "class_name" || field === "className")) continue
            delete data[field]
            if (value != null && value !== "" && !(Array.isArray(value) && !value.length)) omitted.push(field)
          }
          item.data = data
          if (omitted.length) {
            const fields = omitted.sort()
            const key = `columns/${item.table}/${JSON.stringify(fields)}`
            const group = unsupported.get(key)
            if (group) group.names.push(String(data.name))
            else unsupported.set(key, {table: item.table, fields, names: [String(data.name)]})
          }
        }
      }
      content.push(result)
    }
  }
  const required = new Set([...portableTables(content), ...(packs.length ? wiringTables : [])])
  const tables = [...required].sort()
  if (!tables.length) throw new Error("The selected files contain no items.")
  return {content, packs, tables, unsupported}
}

async function fingerprint(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")
}

export async function runTransfer(
  documents: unknown[], choices: Record<string, string>, store: TransferStore, applyToken?: string,
  previousToken?: string,
): Promise<TransferPreview & {count: number}> {
  const {content, packs, tables, unsupported} = parseTransfers(documents, store)
  const library = await store.read(tables)
  const snapshot = snapshotText(library)
  const revision = await fingerprint(JSON.stringify(documents) + "\n" + snapshot)
  if (previousToken !== undefined && previousToken.split(".")[0] !== revision) throw new Error(STALE_PREVIEW)
  const token = revision + "." + await fingerprint(JSON.stringify(Object.entries(choices).sort()))
  if (applyToken !== undefined && token !== applyToken) throw new Error(STALE_PREVIEW)
  // Candidate IDs must survive re-preview. A wiring choice can refer to an item added by this batch.
  const candidateIds = new Map<string, string>()
  for (const [index, doc] of content.entries()) {
    for (const item of doc.items) {
      const suffix = (candidateIds.size + 1).toString(16).padStart(12, "0")
      const id = `${revision.slice(0,8)}-${revision.slice(8,12)}-8${revision.slice(12,15)}-a${revision.slice(15,18)}-${suffix}`
      candidateIds.set(`${index}/${item.key}`, id)
    }
  }
  const plan = planPortableContent(content, library, choices, key => candidateIds.get(key)!)
  const compatibility: TransferEntry[] = [...unsupported].map(([key, {table, fields, names}]) => ({
    key, table, name: names.length === 1 ? names[0] : `${names.length} ${table.replaceAll("_", " ")}`,
    status: choices[key] === "omit" ? "kept" : "unresolved",
    message: `The hosted database cannot store these fields: ${fields.join(", ")}.` +
      (names.length === 1 ? "" : ` Affected entries include ${names.slice(0, 4).join(", ")}.`),
    options: [{value: "omit", label: names.length === 1 ? "Import without these fields" : `Omit these fields on all ${names.length} entries`}],
  }))
  const entries: TransferEntry[] = [...compatibility, ...plan.entries]
  let canApply = plan.canApply && compatibility.every(entry => entry.status === "kept")
  // Match against the post-import library so a class and its pack can arrive in either order.
  const changes = new Map<string, TransferWrite>()
  const projected: PortableLibrary = { ...library }
  function stage(writes: TransferWrite[]) {
    const changedTables = new Map<CompendiumTable, Map<string, TransferWrite["row"]>>()
    for (const write of writes) {
      const key = `${write.table}:${write.row.id}`
      const previous = changes.get(key)
      changes.set(key, previous ? {...write, before: previous.before} : write)
      let rows = changedTables.get(write.table)
      if (!rows) changedTables.set(write.table, rows = new Map())
      rows.set(write.row.id, write.row)
    }
    for (const [table, updates] of changedTables) {
      projected[table] = [...(projected[table] ?? []).filter(row => !updates.has(String(row.id))), ...updates.values()]
    }
  }
  stage(plan.writes)
  for (const [index, pack] of packs.entries()) {
    if (!canApply) {
      entries.push({key: `pack-${index}/pending`, table: "wiring", name: pack.manifest.className,
        status: "unresolved", message: "Resolve the preceding import choices to preview this wiring pack."})
      continue
    }
    const wiring = planWiringPack(pack, projected, choices, `pack-${index}`)
    entries.push(...wiring.entries)
    canApply = wiring.canApply
    stage(wiring.writes)
  }
  // Hosted subclasses and resources have foreign keys; input files may arrive child-first.
  const writes = [...changes.values()].sort((a, b) => Number(b.table === "classes") - Number(a.table === "classes"))
  if (applyToken !== undefined) {
    if (!canApply) throw new Error("Resolve the items needing attention before applying.")
    if (writes.length) await store.commit(tables, snapshot, writes)
  }
  return {entries, canApply, token, count: writes.length}
}
