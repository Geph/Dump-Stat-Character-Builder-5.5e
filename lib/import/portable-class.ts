import { abilityMatchesClassFilter, type ClassFilterAbility, type ClassFilterSubclass } from "@/lib/compendium/compendium-class-filter"
import type { CompendiumTable } from "@/lib/db/tables"
import {
  EXPORT_TYPE_TO_TABLE, exportItemToRow, nativeStoredFields, parseDumpStatExportJson,
} from "./dump-stat-export-format"
import {
  classExportTables, isRecord, keyOf, mapLinks, PortableIndex, withoutMeta,
  type PortableLibrary, type PortableRow,
} from "./portable-class-links"
import { nonstandardTemplates, visitCatalogRefs, type Template } from "./portable-class-catalog"

export { classExportTables, type PortableLibrary } from "./portable-class-links"
export { planPortableContent, type PortablePlan, type PortableWrite } from "./portable-class-plan"

export type PortableItem = { key: string; table: CompendiumTable; data: PortableRow }
export type ClassBundle = {
  type: "dump-stat-class-bundle"
  version: 1
  root: string
  items: PortableItem[]
  templates?: Template[]
}
export type ParsedPortableContent = { format: "portable" | "legacy"; items: PortableItem[]; templates?: Template[] }

/** Export a dependency closure from one snapshot, using file-local links instead of database row IDs. */
export function buildPortableClassBundle(classId: string, library: PortableLibrary): ClassBundle {
  const index = new PortableIndex(library)
  const klass = index.byId("classes", classId)
  if (!klass) throw new Error("The selected class is no longer in the compendium.")
  const queue: { table: CompendiumTable; row: PortableRow; key: string }[] = []
  const included = new Map<string, string>()
  function include(table: CompendiumTable, row: PortableRow) {
    const identity = `${table}:${row.id}`
    const found = included.get(identity)
    if (found) return found
    const key = `r${queue.length + 1}`
    included.set(identity, key)
    queue.push({ table, row, key })
    return key
  }
  const root = include("classes", klass)
  for (const table of ["subclasses", "class_resources"] as const) {
    for (const row of library[table] ?? []) {
      if (row.class_id === classId) include(table, row)
    }
  }
  const classNames = Object.fromEntries((library.classes ?? []).map(row => [String(row.id), String(row.name)]))
  for (const row of library.custom_abilities ?? []) {
    if (abilityMatchesClassFilter(row as ClassFilterAbility, classId, classNames, library.subclasses as ClassFilterSubclass[])) {
      include("custom_abilities", row)
    }
  }
  for (const row of library.spells ?? []) {
    if (Array.isArray(row.classes) && row.classes.some(name => keyOf(name) === keyOf(klass.name))) include("spells", row)
  }
  const items: PortableItem[] = []
  const overrides = nonstandardTemplates(library)
  const templates = new Map<string, Template>()
  // References may enqueue more rows. Assign their keys before descending so cycles terminate.
  for (const { table, row, key } of queue) {
    const encode: Parameters<typeof mapLinks>[1] = (target, value, byName, field) => {
      if (typeof value !== "string") throw new Error(`${row.name}: invalid ${field} reference.`)
      const byId = !byName && index.byId(target, value)
      if (byId) return { $ref: include(target, byId) }
      const named = index.byName(target, value.replace(/^import_spell_name:/i, ""))
      const sameSource = named.filter(hit => keyOf(hit.source) === keyOf(row.source))
      const matches = sameSource.length ? sameSource : named
      if (matches.length > 1) throw new Error(`${row.name}: “${value}” matches multiple ${target} entries.`)
      if (matches.length === 1) {
        const ref = include(target, matches[0])
        // An authored spell-name grant is already portable. Keep its original lookup semantics.
        if (byName || (target === "spells" && value.startsWith("import_spell_name:"))) return value
        return { $ref: ref }
      }
      // Name lists and unresolved spell-name placeholders are valid stored forms.
      if (byName || value.startsWith("import_spell_name:")) return value
      throw new Error(`${row.name}: ${field} refers to “${value}”, which is missing from ${target}.`)
    }
    const data = mapLinks(withoutMeta(row), encode)
    if (overrides.size) visitCatalogRefs(data, ref => {
      const template = overrides.get(ref)
      if (template && !templates.has(ref)) templates.set(ref, mapLinks(template, encode) as Template)
    })
    items.push({ key, table, data })
  }
  return { type: "dump-stat-class-bundle", version: 1, root, items,
    ...(templates.size ? { templates: [...templates.values()] } : {}) }
}

function validateData(value: unknown): void {
  if (Array.isArray(value)) return value.forEach(validateData)
  if (!isRecord(value)) return
  for (const [key, child] of Object.entries(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") throw new Error("Invalid object key in content.")
    validateData(child)
  }
}

/** Return null for other formats. A recognized but damaged/future format is never partially imported. */
export function parsePortableContent(value: unknown): ParsedPortableContent | null {
  if (isRecord(value) && value.type === "dump-stat-class-bundle") {
    if (value.version !== 1) throw new Error("Unsupported class bundle version.")
    if (!Array.isArray(value.items) || !value.items.length) throw new Error("The class bundle has no items.")
    validateData(value)
    const keys = new Map<string, CompendiumTable>()
    const items = value.items.map((item, i): PortableItem => {
      if (!isRecord(item) || typeof item.key !== "string" || !item.key || keys.has(item.key) ||
          !classExportTables.some(table => table === item.table) || !isRecord(item.data) || !keyOf(item.data.name)) {
        throw new Error(`Invalid or duplicate class bundle item ${i + 1}.`)
      }
      if (item.table === "class_resources" && !keyOf(item.data.resource_key)) throw new Error(`${item.data.name}: missing resource key.`)
      const table = item.table as CompendiumTable
      keys.set(item.key, table)
      return { key: item.key, table, data: nativeStoredFields(table, withoutMeta(item.data)) }
    })
    if (typeof value.root !== "string" || keys.get(value.root) !== "classes") throw new Error("Missing class bundle root.")
    let templates: Template[] | undefined
    if (value.templates !== undefined) {
      if (!Array.isArray(value.templates)) throw new Error("Invalid class template defaults.")
      const ids = new Set<string>()
      templates = value.templates.map(template => {
        if (!isRecord(template) || typeof template.id !== "string" || !template.id || ids.has(template.id) ||
            !Array.isArray(template.characteristics) || (template.activation !== null && !isRecord(template.activation))) {
          throw new Error("Invalid class template default.")
        }
        ids.add(template.id)
        return {id: template.id, characteristics: template.characteristics, activation: template.activation}
      })
    }
    for (const item of [...items, ...(templates ?? []).map(data => ({ data: {name:data.id, ...data} }))]) {
      mapLinks(item.data, (target, link, byName, field) => {
        if (typeof link === "string" && (byName || link.startsWith("import_spell_name:"))) return link
        if (!isRecord(link) || Object.keys(link).length !== 1 || typeof link.$ref !== "string" || keys.get(link.$ref) !== target || byName) {
          throw new Error(`${item.data.name}: invalid ${field} reference to ${target}.`)
        }
        return link
      })
    }
    return { format: "portable", items, ...(templates ? {templates} : {}) }
  }
  const items = parseDumpStatExportJson(JSON.stringify(value) ?? "")
  if (!items) return null
  validateData(items)
  return { format: "legacy", items: items.map((item, i) => {
    const data = exportItemToRow(item, "Dump Stat Export")
    if (!data) throw new Error(`Invalid data for item ${i + 1}.`)
    return { key: `r${i + 1}`, table: EXPORT_TYPE_TO_TABLE[item.type], data }
  }) }
}

export function portableTables(documents: ParsedPortableContent[]): CompendiumTable[] {
  const tables = new Set<CompendiumTable>()
  for (const doc of documents) {
    if (doc.templates?.length) {
      tables.add("custom_abilities")
      for (const template of doc.templates) mapLinks(template, (table, value) => {tables.add(table); return value})
    }
    for (const item of doc.items) {
      tables.add(item.table)
      if (item.table === "custom_abilities" && String(item.data.ability_role ?? "").trim().toLowerCase() === "knack") {
        // A matching local maneuver may belong to a different class or subclass.
        tables.add("classes")
        tables.add("subclasses")
      }
      if (item.table === "subclasses" || item.table === "class_resources") tables.add("classes")
      if (doc.format === "legacy" && item.table === "subclasses") tables.add("spells")
      mapLinks(item.data, (table, value) => { tables.add(table); return value })
    }
  }
  return [...tables]
}
