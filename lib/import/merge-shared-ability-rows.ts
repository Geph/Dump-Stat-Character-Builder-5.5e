import { abilityAttachmentType, abilityPublisherKey, customAbilityIdentity, normalizeAbilityKey } from "@/lib/compendium/custom-ability-identity"
import { mergeRowForUpdate } from "./merge-collision-update"
import { createAbilityAttachmentResolver, type AbilityOwnerLibrary } from "./resolve-ability-attachment"

type Row = Record<string, unknown>
export type SharedAbilityOwnerLookups = AbilityOwnerLibrary
type Write = { row: Row; insert: boolean }

function rulesText(row: Row) {
  return normalizeAbilityKey(String(row.description ?? "").replace(/<[^>]+>/g, " "))
}

function canonicalMechanics(value: unknown, field: string): unknown {
  if (Array.isArray(value)) return value.map(entry => canonicalMechanics(entry, field))
  if (value === null || typeof value !== "object") return value
  const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
  return Object.fromEntries(entries.flatMap(([key, child]) => {
    // Only these instance IDs are generated during enrichment. IDs of granted spells, resources, etc. matter.
    if ((field === "characteristics" && key === "id") ||
        ((field === "linked_modifiers" || field === "linkedModifiers") && key === "instanceId")) return []
    return [[key, canonicalMechanics(child, key)]]
  }))
}

const mechanicalFields = [
  "characteristics", "modifier_refs", "linked_modifiers", "modifier_catalog", "effects", "activation", "grants",
  "prerequisites", "prerequisite_rules", "choices", "specialization_choices", "is_choice", "repeatable", "uses",
  "parent_ability_name", "psi_cost", "psionic_augments", "companion_stat_block", "companion_stat_blocks",
  "companion_creature_names", "casting_time", "range", "components", "duration", "concentration",
] as const

function mechanicsKey(row: Row) {
  const fields: Row = {...row, modifier_refs: row.modifier_refs ?? row.modifierRefs,
    linked_modifiers: row.linked_modifiers ?? row.linkedModifiers, is_choice: row.is_choice ?? row.isChoice,
    prerequisites: row.prerequisites ?? row.prerequisite}
  return JSON.stringify(mechanicalFields.map(key => {
    const value = fields[key]
    return value == null || value === false || value === "" || (Array.isArray(value) && !value.length)
      ? null : canonicalMechanics(value, key)
  }))
}

function labels(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((name): name is string => typeof name === "string" && Boolean(name.trim())) : []
}

function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>()
  return names.filter(name => {
    const key = normalizeAbilityKey(name)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function combineEligibleClasses(...lists: unknown[]): string[] {
  return uniqueNames(lists.flatMap(labels))
}

function minimumLevel(a: unknown, b: unknown) {
  const levels = [a, b].filter((n): n is number => typeof n === "number" && n > 0)
  return levels.length ? Math.min(...levels) : null
}

export function createSharedKnackMatcher(owners: SharedAbilityOwnerLookups) {
  const classes = new Map(owners.classes.map(row => [row.id, row]))
  const subclasses = new Map(owners.subclasses.map(row => [row.id, row]))
  function ownerClass(row: Row): string {
    const type = abilityAttachmentType(row.attached_to_type)
    const id = row.attached_to_id
    if (type === "class") return String(classes.get(id)?.name ?? "")
    if (type === "subclass") return String(classes.get(subclasses.get(id)?.class_id)?.name ?? "")
    return ""
  }
  function shareableWith(row: Row, prior: Row) {
    const owner = ownerClass(row)
    const other = ownerClass(prior)
    return normalizeAbilityKey(row.ability_role) === "knack" && normalizeAbilityKey(prior.ability_role) === "knack"
      && normalizeAbilityKey(row.name) === normalizeAbilityKey(prior.name)
      && abilityPublisherKey(row.source) === abilityPublisherKey(prior.source)
      && Boolean(owner && other && normalizeAbilityKey(owner) !== normalizeAbilityKey(other))
      && Boolean(rulesText(row)) && rulesText(row) === rulesText(prior)
      && (!row.execution || !prior.execution || normalizeAbilityKey(row.execution) === normalizeAbilityKey(prior.execution))
      && mechanicsKey(row) === mechanicsKey(prior)
  }
  return {ownerClass, shareableWith}
}

/** Same-name records coexist unless their publisher, role and attachment match, or they share an identical maneuver across classes. */
export function prepareCustomAbilityUpserts(
  stored: Row[], incoming: Row[], owners: SharedAbilityOwnerLookups, newId: () => string,
  updateExisting: readonly string[] = [],
): Write[] {
  const subclasses = new Map(owners.subclasses.map(row => [row.id, row]))
  const {ownerClass, shareableWith} = createSharedKnackMatcher(owners)
  const resolveAttachment = createAbilityAttachmentResolver(owners)
  const byName = new Map<string, Row[]>()
  const usedIds = new Set<unknown>()
  for (const row of stored) {
    usedIds.add(row.id)
    const key = normalizeAbilityKey(row.name)
    const group = byName.get(key)
    if (group) group.push(row)
    else byName.set(key, [row])
  }
  const update = new Set(updateExisting.map(key => key.startsWith("[") ? key : normalizeAbilityKey(key)))
  const writes = new Map<unknown, Write>()
  for (const item of incoming) {
    const name = normalizeAbilityKey(item.name)
    if (!name) continue
    const candidates = byName.get(name) ?? []
    const identity = customAbilityIdentity(item)
    const exact = candidates.filter(row => customAbilityIdentity(row) === identity || customAbilityIdentity(resolveAttachment(row, true)) === identity)
    if (abilityAttachmentType(item.attached_to_type) === "subclass" && !subclasses.has(item.attached_to_id)) {
      const parent = normalizeAbilityKey(item.parent_class_name)
      if (parent && exact.some(row => row.parent_class_name && normalizeAbilityKey(row.parent_class_name) !== parent)) {
        throw new Error(`Ability "${item.name}" names different parents for the missing subclass "${item.attached_to_id}". Import its owners first.`)
      }
    }
    const matches = exact.length ? exact : candidates.filter(row => shareableWith(item, row))
    const prior = matches.find(row => row.id === item.id) ?? (matches.length === 1 ? matches[0] : undefined)
    if (matches.length && !prior) throw new Error(`Multiple stored entries match ability "${item.name}". Resolve the duplicate identities before importing.`)

    const id = prior?.id ?? (typeof item.id === "string" && item.id && !usedIds.has(item.id) ? item.id : newId())
    const fields = Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined))
    const merging = prior && (update.has(name) || update.has(identity) || update.has(customAbilityIdentity(prior)))
    let row: Row = merging ? mergeRowForUpdate(prior, fields) : {...prior, ...fields}
    if (prior) {
      const crossedOwners = !exact.length
      const incomingOwner = ownerClass(item)
      const previousOwner = ownerClass(prior)
      const priorEligible = labels(prior.eligible_classes)
      const incomingEligible = labels(item.eligible_classes)
      if (crossedOwners && !merging) {
        // Use the same primary attachment in either import order (class first, then owner name).
        const rank = (r: Row, owner: string) => [abilityAttachmentType(r.attached_to_type) === "class" ? "0" : "1", normalizeAbilityKey(owner)].join("/")
        if (rank(prior, previousOwner) < rank(item, incomingOwner)) row = {...fields, ...prior}
      }
      if (exact.length && prior.attached_to_id !== item.attached_to_id) {
        row.attached_to_id = item.attached_to_id
        row.attached_to_type = item.attached_to_type
      }
      if (crossedOwners && !row.execution) row.execution = prior.execution || item.execution
      if (crossedOwners || priorEligible.length) {
        const eligible = crossedOwners
          ? uniqueNames([...incomingEligible, incomingOwner, ...priorEligible, previousOwner])
          : uniqueNames([...incomingEligible, ...priorEligible])
        row.eligible_classes = eligible
        const current = new Set([incomingOwner, ...incomingEligible].map(normalizeAbilityKey))
        if (crossedOwners || (previousOwner && priorEligible.some(n => !current.has(normalizeAbilityKey(n))))) {
          row.level_requirement = minimumLevel(prior.level_requirement, item.level_requirement)
        }
      }
      if ("enabled" in prior) row.enabled = prior.enabled
      for (const key of ["card_image_url", "icon", "accent_color"]) if (prior[key]) row[key] = prior[key]
      row.created_at = prior.created_at
    }
    row.id = id
    if (prior) candidates[candidates.indexOf(prior)] = row
    else candidates.push(row)
    byName.set(name, candidates)
    usedIds.add(id)
    writes.set(id, {row, insert: writes.get(id)?.insert ?? !prior})
  }
  return [...writes.values()]
}
