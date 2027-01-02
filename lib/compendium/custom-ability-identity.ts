import { LEGACY_SRD_SOURCES, SRD_SOURCE } from "@/lib/srd/source"

export function normalizeAbilityKey(value: unknown): string {
  return typeof value === "string" ? value.normalize("NFKC").trim().replace(/[’‘]/g, "'").replace(/\s+/g, " ").toLowerCase() : ""
}

const srdLabels = new Set(LEGACY_SRD_SOURCES.map(normalizeAbilityKey))

export function abilityPublisherKey(source: unknown): string {
  const key = normalizeAbilityKey(source) || "custom"
  return srdLabels.has(key) ? normalizeAbilityKey(SRD_SOURCE) : key
}

export function abilityAttachmentType(value: unknown): string {
  const type = normalizeAbilityKey(value)
  if (type === "class_feature") return "class"
  if (type === "subclass_feature") return "subclass"
  if (type === "equipment") return "item"
  return type === "compendium" ? "" : type
}

export type AbilityIdentityFields = {
  name?: unknown; source?: unknown; ability_role?: unknown
  attached_to_type?: unknown; attached_to_id?: unknown
  source_type?: unknown; source_name?: unknown; parent_class_name?: unknown
}

/** Use resolved attachment IDs when comparing records in a library. Raw imports can use owner names. */
export function customAbilityIdentity(row: AbilityIdentityFields): string {
  const type = abilityAttachmentType(row.attached_to_type ?? row.source_type)
  const ownerId = typeof row.attached_to_id === "string" ? row.attached_to_id.trim() : ""
  const owner = ownerId || normalizeAbilityKey(row.source_name)
  const rawParent = type === "subclass" && !ownerId ? normalizeAbilityKey(row.parent_class_name) : ""
  return JSON.stringify([normalizeAbilityKey(row.name), abilityPublisherKey(row.source), normalizeAbilityKey(row.ability_role),
    type, type ? owner : "", ...(rawParent ? [rawParent] : [])])
}
