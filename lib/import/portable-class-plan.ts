import { enrichSrdSubclassRow } from "@/lib/compendium/enrich-srd-subclasses"
import { customAbilityIdentity, normalizeAbilityKey } from "@/lib/compendium/custom-ability-identity"
import type { CompendiumTable } from "@/lib/db/tables"
import { formatCompendiumSource } from "@/lib/srd/source"
import { normalizeEquipmentRows } from "./normalize-equipment"
import { nativeStoredFields, syncExistingNativeAliases } from "./dump-stat-export-format"
import { classNamesFuzzyMatch } from "./resolve-parent-class"
import { createAbilityAttachmentResolver } from "./resolve-ability-attachment"
import { combineEligibleClasses, createSharedKnackMatcher } from "./merge-shared-ability-rows"
import { isRecord, keyOf, mapLinks, PortableIndex, type PortableLibrary, type PortableRow } from "./portable-class-links"
import type { ParsedPortableContent, PortableItem } from "./portable-class"
import { inlineTemplateDefaults, libraryTemplates, visitCatalogRefs, type Template } from "./portable-class-catalog"

type Status = "add" | "unchanged" | "conflict" | "kept" | "replace" | "unresolved"
export type PortableEntry = {
  key: string; name: string; table: CompendiumTable; status: Status; message?: string
  options?: {value: string; label: string}[]
  details?: {field: string; existing: string; incoming: string}[]
}
type Entry = PortableEntry
export type PortableWrite = { table: CompendiumTable; row: PortableRow & { id: string }; before: PortableRow | null }
export type PortablePlan = { entries: Entry[]; writes: PortableWrite[]; canApply: boolean }
type Candidate = PortableItem & {
  entryKey: string; doc: number; legacy: boolean; destination?: string; before?: PortableRow;
  owner?: string; error?: string; matches?: PortableRow[]; skipped?: boolean
}

type SharedBinding = { leader: Candidate; destination: string; before?: PortableRow; useLocalBody: boolean; fields: PortableRow }

/** Use already-decoded destination IDs when comparing grants. Ordinary same-owner file conflicts keep their review. */
function findSharedKnacks(items: Candidate[], library: PortableLibrary, decode: (item: Candidate) => PortableRow) {
  const bindings = new Map<string, SharedBinding>()
  if (!items.some(item => item.table === "custom_abilities" && normalizeAbilityKey(item.data.ability_role) === "knack")) return bindings
  const importedOwners = (table: "classes" | "subclasses") => items
    .filter(item => item.table === table && item.destination && !item.skipped && !item.error)
    .map(item => ({...item.data, id: item.destination, ...(table === "subclasses" ? {class_id:item.owner} : {})}))
  const {ownerClass, shareableWith} = createSharedKnackMatcher({
    classes: [...importedOwners("classes"), ...library.classes ?? []],
    subclasses: [...importedOwners("subclasses"), ...library.subclasses ?? []],
  })
  type Group = {id: string; local?: PortableRow; members: {item: Candidate; row: PortableRow}[]; shared?: boolean; blocked?: boolean}
  const destinations = new Map<string, Group>()
  for (const row of library.custom_abilities ?? []) {
    if (normalizeAbilityKey(row.ability_role) === "knack") destinations.set(String(row.id), {id:String(row.id), local:row, members:[]})
  }
  for (const item of items) {
    if (item.table !== "custom_abilities" || normalizeAbilityKey(item.data.ability_role) !== "knack" ||
        !item.destination || item.skipped || item.error || item.matches) continue
    try {
      const group: Group = destinations.get(item.destination) ?? {id:item.destination, members:[]}
      group.members.push({item, row:decode(item)})
      destinations.set(group.id, group)
    } catch {
      // The normal entry review reports missing dependencies and collects its link choices.
    }
  }
  const groups = new Map<string, Group[]>()
  const base = (group: Group) => group.local ?? group.members[0].row
  const ambiguousFiles = (group: Group) => group.members.some(({row}, index) =>
    index > 0 && canonical(row) !== canonical(group.members[0].row))
  for (const group of destinations.values()) {
    const key = normalizeAbilityKey(base(group).name)
    const anchors = groups.get(key) ?? []
    groups.set(key, anchors)
    group.blocked = ambiguousFiles(group)
    if (!group.local && !group.blocked) {
      const row = group.members[0].row
      const matches = anchors.filter(other => !other.blocked && shareableWith(row, base(other)) &&
        other.members.every(member => {
          // An incoming replacement for the same stored owner may itself change the mechanics.
          return customAbilityIdentity(member.row) === customAbilityIdentity(row) || shareableWith(row, member.row)
        }))
      if (matches.length === 1) {
        matches[0].members.push(...group.members)
        matches[0].shared = true
        continue
      }
      // Never choose between two existing compatible records by their iteration order.
      if (matches.length > 1) {
        for (const {item} of group.members) item.error = "Several existing abilities share these rules. Skip this entry or import it with its original owner."
        continue
      }
    }
    anchors.push(group)
  }
  for (const anchors of groups.values()) for (const group of anchors) {
    if (!group.shared) continue
    const leader = group.members[0].item
    const anchor = base(group)
    const rows = [anchor, ...group.members.map(member => member.row)]
    const fields: PortableRow = {
      eligible_classes: combineEligibleClasses(...rows.flatMap(row => [row.eligible_classes, [ownerClass(row)]])),
    }
    const levels = rows.flatMap(row => typeof row.level_requirement === "number" && row.level_requirement > 0 ? [row.level_requirement] : [])
    if (levels.length) fields.level_requirement = Math.min(...levels)
    const execution = rows.find(row => row.execution)?.execution
    if (execution) fields.execution = execution
    const binding = {leader, destination:group.id, before:group.local,
      useLocalBody: Boolean(group.local && !leader.before), fields}
    for (const {item} of group.members) bindings.set(item.entryKey, binding)
  }
  return bindings
}

function canonical(value: unknown, legacy = false): string {
  return JSON.stringify(value, (key, item) => {
    // Legacy enrichment can generate fresh modifier-instance IDs for the same inputs.
    if (legacy && (key === "instanceId" || key === "id") && typeof item === "string" &&
        /^(?:modinst_|mod_)\d{12,}_/.test(item)) return "[generated]"
    if (!isRecord(item)) return item
    return Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]]))
  })
}

const keepOption = { value: "keep", label: "Keep my existing entry" }
const skipOption = { value: "skip", label: "Skip this entry" }
const localFields = ["icon", "accent_color", "card_image_url", "enabled"]
const sourceKey = (value: unknown) => keyOf(formatCompendiumSource(typeof value === "string" ? value : null))

/** Missing keys mean “unspecified”; null and empty arrays are explicit values. */
function preserveUnspecified(existing: unknown, imported: unknown): unknown {
  if (Array.isArray(imported) && Array.isArray(existing)) {
    return imported.map((item, i) => preserveUnspecified(existing[i], item))
  }
  if (!isRecord(imported) || !isRecord(existing)) return imported
  for (const key of ["id", "name", "level", "type", "kind", "instanceId", "catalogRefId"]) {
    if (key in existing && key in imported && existing[key] !== imported[key]) return imported
  }
  return { ...existing, ...Object.fromEntries(Object.entries(imported).map(
    ([key, value]) => [key, preserveUnspecified(existing[key], value)],
  )) }
}

/** Plan against a single read snapshot. No store calls or writes occur during review. */
export function planPortableContent(
  documents: ParsedPortableContent[], library: PortableLibrary, choices: Record<string, string> = {},
  allocateId: (key: string) => string = () => crypto.randomUUID(),
): PortablePlan {
  let index = new PortableIndex(library)
  const items: Candidate[] = documents.flatMap((doc, i) => doc.items.map(item => ({
    ...item, entryKey: `${i}/${item.key}`, doc: i, legacy: doc.format === "legacy",
  })))
  const byKey = new Map(items.map(item => [item.entryKey, item]))
  const candidateIds = new Map<string, string>()
  function newDestination(item: Candidate) {
    const id = candidateIds.get(item.entryKey) ?? allocateId(item.entryKey)
    candidateIds.set(item.entryKey, id)
    return id
  }
  const resolving = new Set<Candidate>()
  const assigned = new Set<Candidate>()
  const incoming = new Map<string, Candidate>()
  let shared = new Map<string, SharedBinding>()
  const existing = new PortableIndex(library)
  const resolveStoredAbility = createAbilityAttachmentResolver({
    classes: library.classes ?? [], subclasses: library.subclasses ?? [], species: library.species,
    backgrounds: library.backgrounds, feats: library.feats,
    equipment: library.equipment, spells: library.spells, abilities: library.custom_abilities,
  })
  const catalog = libraryTemplates(library)
  const linkQuestions = new Map<string, { item: Candidate; entry: Entry }>()
  const resourceRows = new Map<string, PortableRow[]>()
  for (const row of library.class_resources ?? []) {
    const key = JSON.stringify([row.class_id, keyOf(row.resource_key)])
    const matches = resourceRows.get(key)
    if (matches) matches.push(row)
    else resourceRows.set(key, [row])
  }

  function resolveReference(item: Candidate, target: CompendiumTable, value: unknown, hits: PortableRow[]): string {
    if (hits.length === 1) return String(hits[0].id)
    const key = JSON.stringify([item.entryKey, target, value])
    const options = (hits.length ? hits : library[target] ?? []).filter(row => existing.byId(target, row.id))
      .map(row => ({ value: String(row.id), label: `${row.name} · ${row.source ?? "Local"} (${row.id})` }))
    const selected = options.find(option => option.value === choices[key])
    const message = `${hits.length ? "Ambiguous" : "Missing"} ${target} reference “${String(value ?? "")}”.`
    if (options.length) linkQuestions.set(key, {item, entry: {
      table: target, key, name: `${item.data.name} → ${String(value)}`, message, options,
      status: selected ? "kept" : "unresolved",
    }})
    if (selected) return selected.value
    throw new Error(message)
  }

  function ownerId(item: Candidate, target: CompendiumTable, value: unknown): string {
    if (isRecord(value) && typeof value.$ref === "string") {
      const other = byKey.get(`${item.doc}/${value.$ref}`)
      if (!other || other.table !== target) throw new Error(`Invalid reference to ${target}.`)
      bind(other)
      if (!other.destination) throw new Error(`Resolve or include “${other.data.name}” first.`)
      return other.destination
    }
    const parentName = target === "classes" && (item.table === "subclasses" || item.table === "class_resources")
      ? item.data.class_name ?? item.data.className : undefined
    const direct = index.byId(target, value)
    if (direct && (!parentName || keyOf(direct.name) === keyOf(parentName))) return String(direct.id)
    const search = parentName ?? value
    const candidates = items.filter(other => other.table === target && other !== item && keyOf(other.data.name) === keyOf(search))
    for (const other of candidates) bind(other)
    let hits = index.byName(target, search)
    if (!hits.length && target === "classes" && typeof search === "string") {
      const fuzzy = (library.classes ?? []).filter(row => classNamesFuzzyMatch(search, String(row.name)))
      if (fuzzy.length) hits = fuzzy
    }
    return resolveReference(item, target, search, hits)
  }

  function bind(item: Candidate) {
    if (assigned.has(item)) return
    if (resolving.has(item)) throw new Error("Circular ownership in imported entries.")
    resolving.add(item)
    try {
      const data = item.data
      let ownerField: string | undefined
      if (item.table === "subclasses" || item.table === "class_resources") {
        item.owner = ownerId(item, "classes", data.class_id)
        ownerField = "class_id"
      } else if (item.table === "custom_abilities" && data.attached_to_id) {
        const links = mapLinks({ attached_to_id: data.attached_to_id, attached_to_type: data.attached_to_type }, (target, v) => ownerId(item, target, v))
        item.owner = String(links.attached_to_id)
        ownerField = "attached_to_id"
      }
      const owned = (row: PortableRow) => ownerField !== "class_id" || row.class_id === item.owner
      let hits = item.table === "class_resources"
        ? resourceRows.get(JSON.stringify([item.owner, keyOf(data.resource_key)])) ?? []
        : existing.byName(item.table, data.name).filter(owned)
      const abilityKey = item.table === "custom_abilities"
        ? customAbilityIdentity({...data, attached_to_id: item.owner ?? data.attached_to_id}) : undefined
      if (abilityKey) {
        hits = hits.filter(row => customAbilityIdentity(resolveStoredAbility(row, true)) === abilityKey &&
          keyOf(row.parent_ability_name) === keyOf(data.parent_ability_name))
      }
      const sourceHits = hits.filter(row => sourceKey(row.source) === sourceKey(data.source))
      const perSource = item.table === "custom_abilities" || item.table === "subclasses"
      if (!abilityKey && (perSource || sourceHits.length)) hits = sourceHits
      const choice = choices[item.entryKey] ?? ""
      if (hits.length > 1) {
        item.matches = hits
        const chosen = hits.find(row => choice === `use:${row.id}`)
        if (!chosen) throw new Error("Several entries match. Choose which local entry to keep and link.")
        hits = [chosen]
      }
      const identity = abilityKey ? canonical([item.table, abilityKey, keyOf(data.parent_ability_name)]) :
        canonical([item.table, item.owner, keyOf(item.table === "class_resources" ? data.resource_key : data.name),
          perSource ? sourceKey(data.source) : null])
      const binding = shared.get(item.entryKey)
      item.before = binding?.before ?? hits[0]
      if (choice === "skip") {
        item.skipped = true
        item.destination = hits[0] ? String(hits[0].id) : undefined
        return
      }
      const sibling = incoming.get(identity)
      item.destination = binding?.destination ?? (hits[0] ? String(hits[0].id) : sibling?.destination ?? newDestination(item))
      if (!sibling) {
        incoming.set(identity, item)
        if (!index.byId(item.table, item.destination)) index.add(item.table, { ...data, id: item.destination })
      }
    } catch (err) {
      item.error = err instanceof Error ? err.message : String(err)
      item.skipped = choices[item.entryKey] === "skip"
    } finally {
      resolving.delete(item)
      assigned.add(item)
    }
  }
  items.forEach(bind)
  function decodeItem(item: Candidate) {
    const {table, data} = item
    const decode: Parameters<typeof mapLinks>[1] = (target, value, byName, field) => {
      if (byName) return value
      if (field === "class_id" && item.owner && (table === "subclasses" || table === "class_resources")) return item.owner
      if (field === "attached_to_id" && item.owner && table === "custom_abilities") return item.owner
      if (isRecord(value) && typeof value.$ref === "string") {
        const other = byKey.get(`${item.doc}/${value.$ref}`)
        if (other?.table !== target || !other.destination) throw new Error(`Include or resolve “${other?.data.name ?? value.$ref}” first.`)
        return other.destination
      }
      if (typeof value !== "string") throw new Error(`Invalid ${field}.`)
      if (value.startsWith("import_spell_name:") && target === "spells") return value
      const direct = index.byId(target, value)
      if (direct) return direct.id
      const hits = index.byName(target, value)
      return resolveReference(item, target, value, hits)
    }
    let row = mapLinks(data, decode)
    const templates = documents[item.doc].templates
    if (templates?.length) {
      const refs = new Set<string>()
      visitCatalogRefs(row, ref => refs.add(ref))
      const defaults = templates.filter(template => refs.has(template.id)).map(template => mapLinks(template, decode) as Template)
      row = inlineTemplateDefaults(row, defaults, catalog)
    }
    return row
  }

  shared = findSharedKnacks(items, library, decodeItem)
  if (shared.size) {
    // Rebind referrers (including a child ability) to the agreed destinations before comparing or writing any record.
    index = new PortableIndex(library)
    incoming.clear()
    assigned.clear()
    linkQuestions.clear()
    for (const item of items) {
      delete item.before
      delete item.destination
      delete item.owner
      delete item.matches
    }
    items.forEach(bind)
  }

  const spellCatalog = [...(library.spells ?? []), ...items.filter(item => item.table === "spells" && item.destination && !item.before)
    .map((item): PortableRow => ({ ...item.data, id: item.destination }))]
    .map(row => ({id: String(row.id), name: String(row.name)}))
  const entries: Entry[] = []
  const writes: PortableWrite[] = []
  const claimed = new Map<string, string>()
  for (const item of items) {
    const { table, entryKey: key, data, destination, before } = item
    const entry: Entry = { table, key, name: String(data.name), status: "unresolved" }
    entries.push(entry)
    if (item.skipped) { entry.status = "kept"; entry.message = "Skipped."; continue }
    if (item.error || !destination) {
      entry.message = item.error ?? "Missing destination."
      entry.options = [...(item.matches ?? []).map(row => ({value: `use:${row.id}`, label: `${row.name} · ${row.source ?? ""} (${row.id})`})), skipOption]
      continue
    }
    const binding = shared.get(key)
    if (binding && binding.leader !== item) {
      entry.status = "unchanged"
      entry.message = "Included in the shared maneuver."
      continue
    }
    if (before && (choices[key] === "keep" || item.matches)) { entry.status = "kept"; continue }
    try {
      let row = decodeItem(item)
      if (binding) row = {...(binding.useLocalBody && before ? nativeStoredFields(table, before) : row), ...binding.fields}
      if (table === "subclasses" || table === "class_resources") {
        row.class_id = item.owner
        delete row.class_name
        delete row.className
      }
      if (item.legacy && table === "subclasses") row = enrichSrdSubclassRow(row, String(index.byId("classes", item.owner)?.name ?? ""), spellCatalog)
      if (item.legacy && table === "equipment") {
        const [normalized] = normalizeEquipmentRows([row])
        if (!normalized) throw new Error("Invalid equipment.")
        row = normalized
      }
      const comparable = before && nativeStoredFields(table, before)
      const merged: PortableRow & {id: string} = { ...comparable, ...Object.fromEntries(Object.entries(row).map(
        ([field, value]) => [field, preserveUnspecified(comparable?.[field], value)],
      )), id: destination }
      if (table === "custom_abilities" && Array.isArray(before?.eligible_classes) && before.eligible_classes.length) {
        merged.eligible_classes = combineEligibleClasses(before.eligible_classes, merged.eligible_classes)
      }
      // The MySQL driver returns DECIMAL as text. Equal numeric weights retain the destination representation.
      if (table === "equipment" && comparable?.weight != null && merged.weight != null &&
          String(merged.weight).trim() && String(comparable.weight).trim() &&
          Number(merged.weight) === Number(comparable.weight)) merged.weight = comparable.weight
      // Existing local presentation choices also survive an explicit content replacement.
      if (before) for (const field of localFields) if (before[field] != null) merged[field] = before[field]
      const identity = `${table}:${destination}`
      const content = canonical(merged, item.legacy)
      const prior = claimed.get(identity)
      if (prior && prior !== content) throw new Error("Two files supply different content for this entry. Skip one version.")
      claimed.set(identity, content)
      if (prior || (comparable && canonical(comparable, item.legacy) === content)) { entry.status = "unchanged"; continue }
      if (before && choices[key] !== "replace") {
        entry.status = "conflict"
        entry.message = binding ? `Shared maneuver. Eligible classes after import: ${(merged.eligible_classes as string[]).join(", ")}.` :
          `Local source: ${before.source ?? "unspecified"}. Incoming source: ${data.source ?? "unspecified"}.`
        entry.options = [keepOption, { value: "replace", label: "Use imported content" }]
        continue
      }
      entry.status = before ? "replace" : "add"
      if (before) syncExistingNativeAliases(table, before, merged)
      writes.push({ table, row: merged, before: before ?? null })
    } catch (err) {
      entry.message = err instanceof Error ? err.message : String(err)
      entry.options = [before ? keepOption : skipOption]
    }
  }
  for (const {item, entry} of linkQuestions.values()) {
    if (!item.skipped && choices[item.entryKey] !== "keep") entries.push(entry)
  }
  const canApply = entries.every(entry => entry.status !== "conflict" && entry.status !== "unresolved")
  return { entries, canApply, writes: canApply ? writes : [] }
}
