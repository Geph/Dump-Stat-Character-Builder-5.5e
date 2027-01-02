import { wiringSchemas } from "./wiring-values-schema"

export type WiringKind = keyof typeof wiringSchemas
export type WiringValues = Record<string, unknown>
type Row = Record<string, unknown>

const isRecord = (value: unknown): value is Row =>
  value !== null && typeof value === "object" && !Array.isArray(value)

function storedKey(kind: WiringKind, key: string): string {
  if (kind === "ability" || kind === "spell") {
    if (key === "linkedModifiers") return "linked_modifiers"
    if (key === "modifierRefs") return "modifier_refs"
    if (key === "isChoice") return "is_choice"
  }
  return key
}

/** Remove only storage identities and presentation fields, in the record shapes that define them. */
function projectValue(key: string, raw: unknown): unknown {
  if (Array.isArray(raw)) return raw.map(item => projectValue(key, item))
  if (!isRecord(raw)) return raw
  const result: Row = {}
  for (const [field, value] of Object.entries(raw)) {
    if (value === undefined) continue
    if (field === "instanceId" && key === "linkedModifiers") continue
    if (field === "id" && ["characteristics", "effects", "limitations", "augments", "new_toggles"].includes(key)) continue
    if (field === "label" && ["characteristics", "effects"].includes(key)) continue
    if (field === "description" && ["options", "augments"].includes(key)) continue
    if (field === "sourceLabel" && key === "options") continue
    if (field === "prerequisite" && key === "options" && !value) continue
    if (["__proto__", "prototype", "constructor"].includes(field)) throw new Error("Invalid wiring field.")
    result[field] = projectValue(field, value)
  }
  return result
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameValue(v, b[i]))
  if (!isRecord(a) || !isRecord(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && sameValue(a[k], b[k]))
}

function entryIdentity(key: string, value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  if (key === "options" || key === "augments") return String(value.name).trim().toLowerCase()
  if (key === "new_toggles") return String(value.key)
  if (key === "progression" || key === "explicit_slot_progression") return String(value.level)
  if (key === "linkedModifiers") return String(value.catalogRefId)
  if (key === "characteristics") return String(value.type)
  if (key === "effects") return String(value.kind)
  if (key === "limitations") return JSON.stringify([value.kind, value.rule, value.value])
}

function validateChoices(raw: unknown): void {
  if (Array.isArray(raw)) return raw.forEach(validateChoices)
  if (!isRecord(raw)) return
  for (const [key, value] of Object.entries(raw)) {
    if ((key === "options" || key === "augments") && Array.isArray(value)) {
      const names = value.map(item => entryIdentity(key, item))
      if (new Set(names).size !== names.length) throw new Error("Option and augment names must be unique within a list.")
    }
    validateChoices(value)
  }
}

/** Parse hostile or hand-edited input without running normal import enrichment or accepting unknown keys. */
export function parseWiringValues(kind: WiringKind, raw: unknown): WiringValues {
  const parsed = wiringSchemas[kind].safeParse(raw)
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join(".")
    throw new Error("Unsupported or invalid wiring value" + (field ? " at " + field : "") + ".")
  }
  validateChoices(parsed.data)
  return parsed.data
}

const knownOutsideV1 = ["companion_stat_block", "companion_stat_blocks", "companion_creature_names", "resourceId",
  "unresolvedMechanics", "prerequisite_rules", "modifier_catalog"]

export function projectWiring(kind: WiringKind, row: Row): {values: WiringValues; omitted: string[]} {
  const values: WiringValues = {}
  const omitted: string[] = []
  const shape = wiringSchemas[kind].shape
  // Unsupported costs or gates belong to the entire action. Sharing only its effect changes play.
  if (kind === "feature" || kind === "ability") {
    const guardFields = ["prerequisite", "prerequisites", "prerequisite_rules", "resourceId",
      "requiresSheetToggle", "limitations", "limitedUses", "uses", "activation"]
    for (const key of guardFields) {
      const field = row[key]
      if (!Object.hasOwn(shape, key) && field && (!Array.isArray(field) || field.length)) omitted.push(key)
    }
    if (omitted.length) return {values, omitted}
  }
  const prerequisites = row.prerequisite_rules
  if (kind === "resource" && Array.isArray(prerequisites) && prerequisites.length) {
    // A recipient can create an absent pool. Only the subclass gate travels on its pack target.
    const gate = prerequisites[0]
    if (prerequisites.length !== 1 || !isRecord(gate) || gate.category !== "other" ||
        typeof gate.value !== "string" || !/^Subclass:\s*\S/i.test(gate.value)) {
      return {values, omitted: ["prerequisite_rules"]}
    }
  }
  const configured = row[storedKey(kind, "linkedModifiers")] ?? row.linkedModifiers
  const configuredRefs = new Set(Array.isArray(configured)
    ? configured.filter(isRecord).map(link => link.catalogRefId)
    : [])
  for (const key of Object.keys(shape)) {
    let raw = row[storedKey(kind, key)] ?? row[key]
    if (raw == null || (Array.isArray(raw) && raw.length === 0) || (key === "isChoice" && raw === false)) continue
    if (key === "modifierRefs" && Array.isArray(raw)) raw = raw.filter(ref => !configuredRefs.has(ref))
    // A failing linked instance must never become a bare reference with different catalog defaults.
    if (Array.isArray(raw) && ["linkedModifiers", "modifierRefs", "characteristics"].includes(key)) {
      const accepted: unknown[] = []
      for (const [index, item] of raw.entries()) {
        const wire = projectValue(key, item)
        const tested = wiringSchemas[kind].safeParse({[key]: [wire]})
        if (tested.success && index < 256) accepted.push(wire)
        else omitted.push(key + "[" + (index + 1) + "]")
      }
      if (accepted.length) values[key] = accepted
      continue
    }
    const wire = projectValue(key, raw)
    try {
      parseWiringValues(kind, { [key]: wire })
      values[key] = wire
    } catch {
      omitted.push(key)
    }
  }
  // A choice flag without its unsupported pool would create a different, empty choice.
  if (["choices", "specialization_choices", "psionic_augments", "activation", "limitedUses", "uses"].some(key => omitted.includes(key))) {
    // A partially shared action could lose its trigger or price and become an unconditional grant.
    return {values: {}, omitted}
  }
  for (const key of knownOutsideV1) {
    if (kind === "resource" && key === "prerequisite_rules") continue
    const field = row[key]
    if (field && (!Array.isArray(field) || field.length)) omitted.push(key)
  }
  return {values, omitted}
}

const identityFields: Record<string, string> = {
  linkedModifiers: "instanceId", characteristics: "id", effects: "id", limitations: "id", augments: "id",
}

type Change = {value: unknown; conflict: boolean}

function hydrateEntry(key: string, existing: unknown, wire: unknown): Change {
  if (!isRecord(wire)) return { value: wire, conflict: existing != null && !sameValue(existing, wire) }
  const local = isRecord(existing) ? existing : {}
  const next = { ...local }
  let conflict = false
  for (const [child, value] of Object.entries(wire)) {
    if (key === "options" && (child === "modifierRefs" || child === "linkedModifiers")) continue
    const merged = mergeField(child, local[child], value)
    next[child] = merged.value
    conflict ||= merged.conflict
  }
  if (key === "options") conflict = mergeLinks("feature", local, wire, next) || conflict
  const idKey = identityFields[key]
  if (idKey && !next[idKey]) next[idKey] = crypto.randomUUID()
  if ((key === "augments" || key === "options") && next.description == null) next.description = ""
  return {value: next, conflict}
}

function mergeField(key: string, existing: unknown, wire: unknown): Change {
  if (sameValue(existing, wire)) return {value: existing, conflict: false}
  if (key === "modifierRefs" && Array.isArray(wire)) {
    return {value: [...new Set([...(Array.isArray(existing) ? existing : []), ...wire])], conflict: false}
  }
  if (Array.isArray(wire) && ["linkedModifiers", "characteristics", "effects", "limitations", "augments", "options",
    "new_toggles", "progression", "explicit_slot_progression"].includes(key)) {
    const local = Array.isArray(existing) ? existing : []
    const result = [...local]
    const used = new Set<number>()
    let conflict = false
    // Reserve exact matches before assigning a changed instance to a local ID.
    const exacts = wire.map(item => {
      const index = local.findIndex((value, i) => !used.has(i) && sameValue(projectValue(key, value), item))
      if (index !== -1) used.add(index)
      return index
    })
    for (const [ordinal, item] of wire.entries()) {
      if (exacts[ordinal] !== -1) continue
      const identity = entryIdentity(key, item)
      const matches = local.map((value, index) => ({value, index}))
        .filter(match => !used.has(match.index) && entryIdentity(key, match.value) === identity)
      const match = matches[0]
      if (match) {
        used.add(match.index)
        const merged = hydrateEntry(key, match.value, item)
        result[match.index] = merged.value
        conflict ||= matches.length > 1 || merged.conflict
      } else {
        result.push(hydrateEntry(key, undefined, item).value)
      }
    }
    return {value: result, conflict}
  }
  if (["choices", "specialization_choices", "psionic_augments", "activation", "sheetDisplay",
    "spellcasting", "point_pool", "cost_by_level", "hit_point_cost_by_level", "special_ability"].includes(key) && isRecord(wire)) {
    return hydrateEntry(key, existing, wire)
  }
  return {value: wire, conflict: existing != null && !(Array.isArray(existing) && !existing.length)}
}

/** Keyed collection edits preserve unrelated options, local descriptions and character-facing IDs. */
export function mergeWiring(kind: WiringKind, row: Row, raw: WiringValues, replace = false): {row: Row; conflict: boolean} {
  const values = parseWiringValues(kind, raw)
  // Old rows can have just a linked instance, without its derived modifierRefs sidecar.
  // Matching published settings require no normalization or write to the recipient's row.
  const local = projectWiring(kind, row).values
  if (Object.keys(values).every(key => sameValue(local[key], values[key]))) return {row, conflict: false}
  const next = { ...row }
  let conflict = false
  for (const [key, value] of Object.entries(values)) {
    if (key === "modifierRefs" || key === "linkedModifiers") continue
    const storage = storedKey(kind, key)
    const change = mergeField(key, row[storage] ?? row[key], value)
    next[storage] = change.value
    conflict ||= change.conflict
  }
  conflict = mergeLinks(kind, row, values, next) || conflict
  return {row: conflict && !replace ? row : next, conflict}
}

function mergeLinks(kind: WiringKind, row: Row, values: WiringValues, next: Row): boolean {
  if (values.modifierRefs || values.linkedModifiers) {
    const linksKey = storedKey(kind, "linkedModifiers")
    const refsKey = storedKey(kind, "modifierRefs")
    const localRefs = row[refsKey] ?? row.modifierRefs
    const localLinks = row[linksKey] ?? row.linkedModifiers
    const refs = Array.isArray(localRefs) ? localRefs : []
    const configured = Array.isArray(localLinks) && localLinks.length > 0
    if (configured || values.linkedModifiers || kind === "spell") {
      const links = configured ? localLinks : refs.map(catalogRefId => ({catalogRefId, instanceId: crypto.randomUUID()}))
      const incoming = Array.isArray(values.linkedModifiers) ? [...values.linkedModifiers] : []
      for (const catalogRefId of Array.isArray(values.modifierRefs) ? values.modifierRefs : []) {
        if (![...incoming, ...links].some(link => link.catalogRefId === catalogRefId)) incoming.push({catalogRefId})
      }
      const change = mergeField("linkedModifiers", links, incoming)
      const result = change.value as Row[]
      next[linksKey] = result
      if (kind !== "spell") next[refsKey] = [...new Set([...refs, ...result.map(link => link.catalogRefId)])]
      if (linksKey !== "linkedModifiers" && "linkedModifiers" in row) next.linkedModifiers = next[linksKey]
      if (refsKey !== "modifierRefs" && "modifierRefs" in row) next.modifierRefs = next[refsKey]
      return change.conflict
    } else {
      next[refsKey] = mergeField("modifierRefs", refs, values.modifierRefs).value
      if (refsKey !== "modifierRefs" && "modifierRefs" in row) next.modifierRefs = next[refsKey]
    }
  }
  return false
}
