import type { CompendiumTable } from "@/lib/db/tables"
import { abilityAttachmentType, normalizeAbilityKey } from "@/lib/compendium/custom-ability-identity"
import { SYSTEM_MODIFIER_CATALOG_IDS } from "@/lib/compendium/modifier-catalog"
import { normalizeClassLookupKey } from "./resolve-parent-class"

export type PortableRow = Record<string, unknown>
export type PortableLibrary = Partial<Record<CompendiumTable, PortableRow[]>>
export const classExportTables = [
  "classes", "subclasses", "class_resources", "spells", "custom_abilities", "feats",
  "species", "backgrounds", "creatures", "equipment",
] as const satisfies readonly CompendiumTable[]

export function isRecord(value: unknown): value is PortableRow {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function keyOf(value: unknown): string {
  return typeof value === "string" ? normalizeClassLookupKey(value) : ""
}

const idFields: Record<string, CompendiumTable> = {
  class_id: "classes", subclass_id: "subclasses", prerequisite_class_ids: "classes",
  prerequisite_feat_ids: "feats", prerequisite_species_ids: "species",
  prerequisite_background_ids: "backgrounds", spellId: "spells", spellIds: "spells",
  customAbilityId: "custom_abilities", attached_ability_ids: "custom_abilities", catalogAbilityId: "custom_abilities",
  featId: "feats", featIds: "feats", spell_ids: "spells",
  base_equipment_ids: "equipment", selected_base_equipment_id: "equipment",
}

const nameFields: Record<string, CompendiumTable> = {
  spell_list: "spells", spellName: "spells", spellNames: "spells", castSpellName: "spells",
  companion_creature_names: "creatures", companionCreatureNames: "creatures", creatureNames: "creatures", equipmentNames: "equipment",
  attachToEquipmentNames: "equipment", concentrationImmuneForSpell: "spells",
  abilityNames: "custom_abilities", parent_ability_name: "custom_abilities",
  alsoFeatNames: "feats", feat_granted: "feats",
}

const attachmentTypes: Record<string, CompendiumTable> = {
  class: "classes", subclass: "subclasses", species: "species", background: "backgrounds",
  feat: "feats", spell: "spells", ability: "custom_abilities", item: "equipment",
}

const meta = new Set(["id", "created_at", "updated_at"])
export function withoutMeta(row: PortableRow): PortableRow {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !meta.has(key)))
}

export type ReferenceVisitor = (table: CompendiumTable, value: unknown, byName: boolean, field: string) => unknown

/** Visit only actual compendium references. Feature, resource and modifier-instance keys are local to the row. */
export function mapLinks(data: PortableRow, visit: ReferenceVisitor): PortableRow {
  function walk(value: unknown, field: string, owner: PortableRow): unknown {
    if (value == null || value === "") return value
    if (Array.isArray(value)) return value.map((item) => walk(item, field, owner))
    const attachmentType = abilityAttachmentType(owner.attached_to_type ?? owner.attachedToType)
    const table = (field === "attached_to_id" || field === "attachedToId") && Object.hasOwn(attachmentTypes, attachmentType)
      ? attachmentTypes[attachmentType]
      : Object.hasOwn(idFields, field) ? idFields[field] : undefined
    if (table) {
      if (table === "custom_abilities" && (SYSTEM_MODIFIER_CATALOG_IDS as readonly unknown[]).includes(value)) return value
      return visit(table, value, false, field)
    }
    if (Object.hasOwn(nameFields, field)) return visit(nameFields[field], value, true, field)
    if (field === "choiceOptions" && owner.type === "grant_creature") return visit("creatures", value, true, field)
    if (field === "granted_spells" && isRecord(value)) {
      return Object.fromEntries(Object.entries(value).map(([level, names]) => [level, walk(names, "spellNames", value)]))
    }
    if (isRecord(value)) {
      if (Object.hasOwn(value, "$ref")) throw new Error(`Unexpected reference in ${field}.`)
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, walk(child, key, value)]))
    }
    return value
  }
  return Object.fromEntries(Object.entries(data).map(([key, child]) => [key, walk(child, key, data)]))
}

export class PortableIndex {
  private readonly ids = new Map<string, PortableRow>()
  private readonly names = new Map<string, PortableRow[]>()

  constructor(library: PortableLibrary) {
    for (const table of classExportTables) {
      for (const row of library[table] ?? []) this.add(table, row)
    }
  }

  add(table: CompendiumTable, row: PortableRow) {
    this.ids.set(`${table}:${row.id}`, row)
    const key = `${table}:${table === "custom_abilities" ? normalizeAbilityKey(row.name) : keyOf(row.name)}`
    const hits = this.names.get(key)
    if (hits) hits.push(row)
    else this.names.set(key, [row])
  }

  byId(table: CompendiumTable, id: unknown) {
    return typeof id === "string" ? this.ids.get(`${table}:${id}`) : undefined
  }

  byName(table: CompendiumTable, name: unknown): PortableRow[] {
    return this.names.get(`${table}:${table === "custom_abilities" ? normalizeAbilityKey(name) : keyOf(name)}`) ?? []
  }
}
