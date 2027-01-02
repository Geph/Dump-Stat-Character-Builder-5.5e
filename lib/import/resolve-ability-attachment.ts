import { abilityAttachmentType, abilityPublisherKey, normalizeAbilityKey } from "@/lib/compendium/custom-ability-identity"

type Row = Record<string, unknown>
type AttachmentMaps = {
  classIdByName: Map<string, string>
  subclassIdByName: Map<string, string>
  speciesIdByName: Map<string, string>
  backgroundIdByName: Map<string, string>
  featIdByName: Map<string, string>
}

function resolveRow(row: Row, ownerId: (type: string, name: string) => string): Row {
  const { source_type, source_name, ...rest } = row
  if (typeof row.attached_to_id === "string" && row.attached_to_id.trim() && row.attached_to_type) return rest
  const type = abilityAttachmentType(source_type ?? row.attached_to_type)
  const name = String(source_name ?? row.attached_to_id ?? "").trim()
  if (!name || !["class", "subclass", "species", "background", "feat", "item", "spell", "ability"].includes(type)) return rest
  return { ...rest, attached_to_type: type, attached_to_id: ownerId(type, name) }
}

/** For callers with already-disambiguated owner maps. */
export function resolveAbilityAttachmentRow(row: Row, maps: AttachmentMaps): Row {
  const byType: Record<string, Map<string, string>> = {
    class: maps.classIdByName, subclass: maps.subclassIdByName, species: maps.speciesIdByName,
    background: maps.backgroundIdByName, feat: maps.featIdByName,
  }
  return resolveRow(row, (type, name) => byType[type]?.get(name) ?? name)
}

export type AbilityOwnerLibrary = {
  classes: Row[]; subclasses: Row[]; species?: Row[]; backgrounds?: Row[]; feats?: Row[]
  equipment?: Row[]; spells?: Row[]; abilities?: Row[]
}

export function abilityOwnerTypes(rows: Row[]) {
  return new Set(rows.map(row => abilityAttachmentType(row.attached_to_type ?? row.source_type)))
}

/** Resolve a whole batch using publisher and an explicit parent before falling back to a unique owner. */
export function createAbilityAttachmentResolver(library: AbilityOwnerLibrary) {
  const owners = new Map<string, Row[]>()
  const ids = new Map<string, Set<unknown>>()
  const classesById = new Map(library.classes.map(row => [row.id, row]))
  const types = {class: library.classes, subclass: library.subclasses, species: library.species,
    background: library.backgrounds, feat: library.feats, item: library.equipment, spell: library.spells, ability: library.abilities}
  for (const [type, rows] of Object.entries(types)) {
    ids.set(type, new Set(rows?.map(row => row.id)))
    for (const row of rows ?? []) {
      const key = JSON.stringify([type, normalizeAbilityKey(row.name)])
      const group = owners.get(key)
      if (group) group.push(row)
      else owners.set(key, [row])
    }
  }
  function ownerId(row: Row, type: string, name: string, strict: boolean) {
    let matches = owners.get(JSON.stringify([type, normalizeAbilityKey(name)])) ?? []
    if (!matches.length) return name // A separate file can supply the owner later.
    const parent = normalizeAbilityKey(row.parent_class_name)
    if (type === "subclass" && parent) {
      matches = matches.filter(sub => normalizeAbilityKey(classesById.get(sub.class_id)?.name) === parent)
      if (!matches.length) {
        if (strict) throw new Error(`No subclass "${name}" belongs to "${row.parent_class_name}" for ability "${row.name}".`)
        return name
      }
    }
    const publisher = abilityPublisherKey(row.source)
    const sameSource = matches.filter(owner => abilityPublisherKey(owner.source) === publisher)
    if (sameSource.length) matches = sameSource
    if (matches.length !== 1) {
      if (strict) throw new Error(`Multiple ${type} entries match "${name}" for ability "${row.name}". Specify the publisher and parent, or an explicit owner ID.`)
      return name
    }
    return String(matches[0].id)
  }
  return (row: Row, bindLegacyOwnerName = false) => {
    const type = abilityAttachmentType(row.attached_to_type)
    const id = row.attached_to_id
    if (bindLegacyOwnerName && typeof id === "string" && id && type && !ids.get(type)?.has(id)) {
      const resolved = ownerId(row, type, id, false)
      if (resolved !== id) return {...row, attached_to_type: type, attached_to_id: resolved}
    }
    return resolveRow(row, (type, name) => ownerId(row, type, name, true))
  }
}
