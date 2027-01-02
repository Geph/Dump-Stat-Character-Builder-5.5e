import { extractUsesConfig, normalizeCharacteristics } from "@/lib/compendium/characteristic-modifiers"
import { normalizeBackgroundRow } from "@/lib/compendium/normalize-backgrounds"
import type { CompendiumTable } from "@/lib/db/tables"
import { sanitizeImportRowSource } from "@/lib/import/sanitize-import-source"
import type { UsesConfig } from "@/lib/types"

export const DUMP_STAT_EXPORT_TYPE = "dump-stat-export" as const

export const EXPORT_ITEM_TYPES = [
  "dnd-class",
  "dnd-subclass",
  "dnd-species",
  "dnd-background",
  "dnd-spell",
  "dnd-feat",
  "dnd-creature",
  "dnd-equipment",
  "dnd-class-resource",
  "dnd-ability",
] as const

export type ExportItemType = (typeof EXPORT_ITEM_TYPES)[number]

export type DumpStatExportItem = {
  type: ExportItemType
  version: number
  data: Record<string, unknown>
}

export type DumpStatBulkExport = {
  type: typeof DUMP_STAT_EXPORT_TYPE
  version: number
  section?: string
  exportedAt?: string
  items: DumpStatExportItem[]
}

export const TAB_TO_EXPORT_TYPE: Record<string, ExportItemType> = {
  classes: "dnd-class",
  subclasses: "dnd-subclass",
  species: "dnd-species",
  backgrounds: "dnd-background",
  spells: "dnd-spell",
  feats: "dnd-feat",
  creatures: "dnd-creature",
  equipment: "dnd-equipment",
  magic_items: "dnd-equipment",
  class_resources: "dnd-class-resource",
  abilities: "dnd-ability",
}

export const EXPORT_TYPE_TO_TABLE: Record<ExportItemType, CompendiumTable> = {
  "dnd-class": "classes",
  "dnd-subclass": "subclasses",
  "dnd-species": "species",
  "dnd-background": "backgrounds",
  "dnd-spell": "spells",
  "dnd-feat": "feats",
  "dnd-creature": "creatures",
  "dnd-equipment": "equipment",
  "dnd-class-resource": "class_resources",
  "dnd-ability": "custom_abilities",
}

const STRIP_FIELDS = new Set(["id", "created_at", "updated_at"])

function isExportItemType(value: unknown): value is ExportItemType {
  return typeof value === "string" && (EXPORT_ITEM_TYPES as readonly string[]).includes(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function checkVersion(version: unknown, label: string): void {
  if (version !== undefined && version !== 1) {
    throw new Error(`${label} uses unsupported version ${String(version)}. This importer reads version 1.`)
  }
}

function hasText(value: unknown): boolean {
  return typeof value === "string" && Boolean(value.trim())
}

function readExportItem(value: unknown, index: number): DumpStatExportItem {
  const label = `Export item ${index + 1}`
  if (!isRecord(value) || !isExportItemType(value.type)) {
    throw new Error(`${label} has an unknown item type.`)
  }
  checkVersion(value.version, label)
  const data = value.data
  if (!isRecord(data) || !hasText(data.name)) throw new Error(`${label} needs a data object with a name.`)
  if (value.type === "dnd-class-resource" && !hasText(data.resource_key)) {
    throw new Error(`${label} (${data.name}) needs a resource_key.`)
  }
  if (value.type === "dnd-class-resource" || value.type === "dnd-subclass") {
    if (![data.class_name, data.className, data.class_id].some(hasText)) {
      throw new Error(`${label} (${data.name}) needs a parent class name or ID.`)
    }
  }
  return { type: value.type, version: 1, data }
}

function stripExportMeta(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(data).filter(([key]) => !STRIP_FIELDS.has(key)))
}

// Top-level database columns. Feature/choice objects in JSON columns keep their original keys.
const aliasesByTable: Partial<Record<CompendiumTable, readonly string[]>> = {
  spells: ["linkedModifiers", "companionCreatureNames"],
  feats: ["linkedModifiers", "modifierRefs", "isChoice", "recommendedClasses"],
  species: ["linkedModifiers", "modifierRefs"],
  custom_abilities: ["linkedModifiers", "modifierRefs", "isChoice", "specializationChoices", "parentAbilityName",
    "eligibleClasses", "attachedToType", "attachedToId", "abilityRole", "showInBuilder", "levelRequirement"],
}

export function nativeStoredFields(table: CompendiumTable, data: Record<string, unknown>): Record<string, unknown> {
  const next = { ...data }
  if (table === "custom_abilities" && Object.hasOwn(next, "prerequisite") &&
      (!next.prerequisites || !next.prerequisite || next.prerequisite === next.prerequisites)) {
    next.prerequisites = next.prerequisites || next.prerequisite || null
    delete next.prerequisite
  }
  for (const alias of aliasesByTable[table] ?? []) {
    if (!Object.hasOwn(next, alias)) continue
    const column = alias.replace(/[A-Z]/g, char => `_${char.toLowerCase()}`)
    // Match the existing compendium readers' precedence for legacy rows containing both aliases.
    const camelFirst = alias === "linkedModifiers" || alias === "modifierRefs"
    next[column] = camelFirst ? next[alias] ?? next[column] : next[column] ?? next[alias]
    delete next[alias]
  }
  return next
}

/** An old IndexedDB row may be read by either edition using one of its legacy keys. */
export function syncExistingNativeAliases(table: CompendiumTable, before: Record<string, unknown>, row: Record<string, unknown>) {
  if (table === "custom_abilities" && Object.hasOwn(before, "prerequisite") && !Object.hasOwn(row, "prerequisite")) {
    row.prerequisite = row.prerequisites
  }
  for (const alias of aliasesByTable[table] ?? []) {
    const column = alias.replace(/[A-Z]/g, char => `_${char.toLowerCase()}`)
    if (Object.hasOwn(before, alias) && Object.hasOwn(row, column)) row[alias] = row[column]
  }
}

/** Convert the v1 presentation fields back into the stored shape on both backends. */
export function exportItemToRow(item: DumpStatExportItem, source: string): Record<string, unknown> {
  const row = nativeStoredFields(EXPORT_TYPE_TO_TABLE[item.type], stripExportMeta(item.data))
  row.source = sanitizeImportRowSource(row.source, source)
  if (item.type === "dnd-feat") {
    row.benefits = normalizeCharacteristics(row.characteristics ?? row.benefits, null)
    delete row.characteristics
  } else if (item.type === "dnd-ability") {
    const characteristics = normalizeCharacteristics(row.characteristics, row.uses as UsesConfig | null | undefined)
    row.characteristics = characteristics
    row.uses = extractUsesConfig(characteristics)
    row.show_in_builder ??= true
  } else if (item.type === "dnd-species") {
    row.characteristics = normalizeCharacteristics(row.characteristics, null)
  } else if (item.type === "dnd-background") {
    return normalizeBackgroundRow(row)
  }
  return row
}

export function parseDumpStatExportJson(raw: string): DumpStatExportItem[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }

  if (Array.isArray(parsed)) {
    return parsed.some((item) => isRecord(item) && isExportItemType(item.type))
      ? parsed.map(readExportItem)
      : null
  }
  if (!isRecord(parsed)) return null
  if (parsed.type === DUMP_STAT_EXPORT_TYPE) {
    checkVersion(parsed.version, "Dump Stat export")
    if (!Array.isArray(parsed.items)) throw new Error("Dump Stat export needs an items array.")
    return parsed.items.map(readExportItem)
  }
  if (typeof parsed.type === "string" && parsed.type.startsWith("dnd-")) {
    return [readExportItem(parsed, 0)]
  }

  return null
}

export function buildBulkExportJson(
  section: string,
  items: DumpStatExportItem[],
): DumpStatBulkExport {
  return {
    type: DUMP_STAT_EXPORT_TYPE,
    version: 1,
    section,
    exportedAt: new Date().toISOString(),
    items,
  }
}

export function rowToExportItem(tab: string, row: Record<string, unknown>): DumpStatExportItem | null {
  const exportType = TAB_TO_EXPORT_TYPE[tab]
  if (!exportType) return null

  const data = stripExportMeta({ ...row })

  if (exportType === "dnd-feat") {
    data.characteristics = normalizeCharacteristics(data.benefits, null)
    delete data.benefits
  }

  if (exportType === "dnd-ability") {
    data.characteristics = normalizeCharacteristics(data.characteristics, data.uses as import("@/lib/types").UsesConfig | null | undefined)
  }

  if (exportType === "dnd-species") {
    data.characteristics = normalizeCharacteristics(data.characteristics, null)
  }

  return { type: exportType, version: 1, data }
}
