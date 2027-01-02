import { normalizeSpellLookupKey } from "@/lib/compendium/spell-name-aliases"
import { customAbilityIdentity } from "@/lib/compendium/custom-ability-identity"
import { unwrapImportJsonCandidate } from "./parse-import-content-json"

type Row = Record<string, unknown>
type ExtractFile = { filename: string; document: unknown }
type Occurrence = { document: number; section: string; index: number; row: Row }
type Group = { key: string; section: string; name: string; rows: Occurrence[]; compatible: Occurrence[] }
export type IncomingVersionConflict = {
  key: string; section: string; name: string; fields: string[]
  versions: { id: string; file: string; row: Row }[]
}
export type ExtractVersionReview = { files: ExtractFile[]; groups: Group[]; conflicts: IncomingVersionConflict[] }

const rowSections = ["classes", "subclasses", "species", "backgrounds", "spells", "feats", "creatures",
  "equipment", "abilities", "languages", "class_resources", "import_proposals.class_resources", "import_proposals.custom_abilities"]
const record = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value)
const norm = (value: unknown) => typeof value === "string" ? normalizeSpellLookupKey(value) : ""
const empty = (value: unknown) => value == null || value === "" || (Array.isArray(value) && value.length === 0)
const invalid = Symbol("different fields")

function sectionOf(content: Row, section: string): { owner: Row; key: string } | undefined {
  if (!section.startsWith("import_proposals.")) return {owner: content, key: section}
  if (record(content.import_proposals)) return {owner: content.import_proposals, key: section.split(".")[1]}
}

function nestedKey(field: string, value: unknown): string | undefined {
  if (!record(value)) return
  if (field === "features" && norm(value.name)) return JSON.stringify([value.level ?? null, norm(value.name)])
  if (field === "traits" && norm(value.name)) return norm(value.name)
  if (["atLevelTable", "choiceCountByLevel", "dieSidesByLevel"].includes(field) && typeof value.level === "number") {
    return String(value.level)
  }
}

/** Fill only missing fields or distinct chapter features. Never guess between two supplied values. */
function combine(left: unknown, right: unknown, field: string): unknown {
  if (left === right || empty(right)) return left ?? right
  if (empty(left)) return right
  if (record(left) && record(right)) {
    const result = { ...left }
    for (const [key, value] of Object.entries(right)) {
      if (["__proto__", "prototype", "constructor"].includes(key)) return invalid
      const merged = combine(left[key], value, key)
      if (merged === invalid) return invalid
      result[key] = merged
    }
    return result
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    const entries = [...left, ...right]
    if (entries.every(entry => nestedKey(field, entry) !== undefined)) {
      const unique = new Map<string, unknown>()
      for (const entry of entries) {
        const key = nestedKey(field, entry)!
        const merged = combine(unique.get(key), entry, "")
        if (merged === invalid) return invalid
        unique.set(key, merged)
      }
      return [...unique.values()]
    }
    if (left.length !== right.length) return invalid
    const values = left.map((value, i) => combine(value, right[i], ""))
    return values.includes(invalid) ? invalid : values
  }
  if (["name", "source", "class_name", "source_name", "source_type"].includes(field) && norm(left) && norm(left) === norm(right)) return left
  return invalid
}

function identity(section: string, row: Row): string | undefined {
  const parent = norm(row.class_name)
  const name = norm(row.name)
  if (name && (section === "abilities" || section === "import_proposals.custom_abilities")) {
    return JSON.stringify([section, customAbilityIdentity(row)])
  }
  if (section.endsWith("class_resources") && norm(row.resource_key)) return JSON.stringify([section, parent, norm(row.resource_key)])
  if (name) return JSON.stringify([section, section === "subclasses" ? parent : "", name])
}

export function reviewExtractVersions(files: ExtractFile[]): ExtractVersionReview {
  const groups = new Map<string, Group>()
  const conflicts: IncomingVersionConflict[] = []
  for (const [i, file] of files.entries()) {
    const content = unwrapImportJsonCandidate(file.document)
    if (!record(content)) continue
    for (const section of rowSections) {
      const location = sectionOf(content, section)
      const rows = location?.owner[location.key]
      if (!Array.isArray(rows)) continue
      for (const [index, row] of rows.entries()) {
        if (!record(row)) continue
        const key = identity(section, row)
        if (!key) continue
        const group = groups.get(key) ?? {key, section, name: String(row.name ?? row.resource_key), rows: [], compatible: []}
        group.rows.push({document: i, section, index, row})
        groups.set(key, group)
      }
    }
  }
  const duplicates = [...groups.values()].filter(group => group.rows.length > 1)
  for (const group of duplicates) {
    const competing = new Set<Occurrence>()
    const fields = new Set<string>()
    for (const [i, a] of group.rows.entries()) {
      for (const b of group.rows.slice(i + 1)) {
        for (const key of Object.keys(a.row)) {
          if (combine(a.row[key], b.row[key], key) !== invalid) continue
          competing.add(a)
          competing.add(b)
          fields.add(key)
        }
      }
    }
    group.compatible = group.rows.filter(row => !competing.has(row))
    if (competing.size) conflicts.push({
      key: group.key, section: group.section, name: group.name, fields: [...fields],
      versions: [...competing].map(entry => ({
        id: occurrenceId(entry), row: entry.row, file: files[entry.document].filename,
      })),
    })
  }
  return {files, groups: duplicates, conflicts}
}

function occurrenceId(entry: Occurrence): string {
  return JSON.stringify([entry.document, entry.section, entry.index])
}

export function resolveExtractVersions(review: ExtractVersionReview, choices: Record<string, string>): string {
  const documents = review.files.map(file => structuredClone(file.document))
  const changes = new Map<string, Row | null>()
  for (const group of review.groups) {
    let selected = group.compatible
    if (selected.length !== group.rows.length) {
      const version = group.rows.find(row => occurrenceId(row) === choices[group.key] && !group.compatible.includes(row))
      if (!version) throw new Error(`Choose an incoming version of "${group.name}" before reviewing your import.`)
      selected = [version, ...selected]
    }
    let merged: unknown = {}
    for (const entry of selected) merged = combine(merged, entry.row, "")
    if (!record(merged)) throw new Error(`Could not combine the selected rows for "${group.name}".`)
    group.rows.forEach(entry => changes.set(occurrenceId(entry), null))
    changes.set(occurrenceId(selected[0]), merged)
  }
  const result = documents.filter((document, i) => {
    const content = unwrapImportJsonCandidate(document)
    if (!record(content)) return true
    for (const section of rowSections) {
      const location = sectionOf(content, section)
      if (!location) continue
      const rows = location.owner[location.key]
      if (!Array.isArray(rows)) continue
      location.owner[location.key] = rows.flatMap((row, index) => {
        const key = JSON.stringify([i, section, index])
        if (!changes.has(key)) return [row]
        const replacement = changes.get(key)
        return replacement ? [replacement] : []
      })
    }
    // A file that supplied only a rejected or duplicate row should not become an empty import.
    return [...rowSections, "card_art"].some(section => {
      const location = sectionOf(content, section)
      const rows = location?.owner[location.key]
      return Array.isArray(rows) && rows.length > 0
    })
  })
  return JSON.stringify(result.length === 1 ? result[0] : result)
}
