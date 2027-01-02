import { buildDefaultModifierCatalog, COMMON_MODIFIERS_CATALOG_ID } from "@/lib/compendium/modifier-catalog"
import { isRecord, type PortableLibrary, type PortableRow } from "./portable-class-links"

export type Template = { id: string; characteristics: unknown[]; activation: PortableRow | null }

// Characteristic instance IDs are generated even on a fresh, unchanged default catalog.
function payloadKey(fields: unknown): string {
  return JSON.stringify(fields, (key, value) => {
    if (key === "id" && typeof value === "string" && value.startsWith("mod_")) return undefined
    return isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value
  })
}

function mechanicKey(template: Template): string {
  return payloadKey([template.characteristics, template.activation])
}

function templates(input: unknown): Map<string, Template> {
  const result = new Map<string, Template>()
  if (Array.isArray(input)) for (const row of input) {
    if (isRecord(row) && typeof row.id === "string") {
      result.set(row.id, {
        id: row.id, characteristics: Array.isArray(row.characteristics) ? row.characteristics : [],
        activation: isRecord(row.activation) ? row.activation : null,
      })
    }
  }
  return result
}

export function libraryTemplates(library: PortableLibrary): Map<string, Template> {
  return templates(library.custom_abilities?.find(row => row.id === COMMON_MODIFIERS_CATALOG_ID)?.modifier_catalog)
}

export function nonstandardTemplates(library: PortableLibrary, defaults?: Map<string, Template>) {
  const entries = libraryTemplates(library)
  if (!entries.size) return entries
  defaults ??= templates(buildDefaultModifierCatalog())
  for (const [id, entry] of entries) {
    const standard = defaults.get(id)
    if (standard && mechanicKey(entry) === mechanicKey(standard)) entries.delete(id)
  }
  return entries
}

export function visitCatalogRefs(value: unknown, visit: (ref: string, instance?: PortableRow) => void): void {
  if (Array.isArray(value)) return value.forEach(child => visitCatalogRefs(child, visit))
  if (!isRecord(value)) return
  for (const [key, child] of Object.entries(value)) {
    if (key === "catalogRefId" && typeof child === "string") visit(child, value)
    else if ((key === "modifierRefs" || key === "modifier_refs") && Array.isArray(child)) {
      const links = value.linkedModifiers ?? value.linked_modifiers
      const linkedRefs = new Set(Array.isArray(links) ? links.filter(isRecord).map(link => link.catalogRefId) : [])
      for (const ref of child) if (typeof ref === "string" && !linkedRefs.has(ref)) visit(ref)
    } else visitCatalogRefs(child, visit)
  }
}

/** A shareable bare reference is safe only when each inherited component has the built-in value. */
export function customizedWiringDefaults(library: PortableLibrary): (values: PortableRow) => string[] {
  const defaults = templates(buildDefaultModifierCatalog())
  const overrides = nonstandardTemplates(library, defaults)
  return values => {
    const changed = new Set<string>()
    if (overrides.size) visitCatalogRefs(values, (ref, instance) => {
      const local = overrides.get(ref)
      if (!local) return
      const standard = defaults.get(ref)
      const usesCharacteristics = !Array.isArray(instance?.characteristics) || !instance.characteristics.length
      if ((usesCharacteristics && payloadKey(local.characteristics) !== payloadKey(standard?.characteristics ?? [])) ||
          (instance?.activation === undefined && payloadKey(local.activation) !== payloadKey(standard?.activation ?? null))) {
        changed.add(ref)
      }
    })
    return [...changed]
  }
}

/** Supply just the mechanical defaults the recipient lacks, without changing a global catalog. */
export function inlineTemplateDefaults(row: PortableRow, snapshot: Template[], local: Map<string, Template>): PortableRow {
  const needed = new Map(snapshot.filter(entry => {
    const found = local.get(entry.id)
    return !found || mechanicKey(found) !== mechanicKey(entry)
  }).map(entry => [entry.id, entry]))
  if (!needed.size) return row
  function expand(value: unknown, path: string): unknown {
    if (Array.isArray(value)) return value.map((child, i) => expand(child, `${path}.${i}`))
    if (!isRecord(value)) return value
    const next: PortableRow = Object.fromEntries(Object.entries(value).map(([k,v]) => [k, expand(v, `${path}.${k}`)]))
    const refField = Array.isArray(value.modifier_refs) ? "modifier_refs" : "modifierRefs"
    const linkField = "linked_modifiers" in value || refField === "modifier_refs" ? "linked_modifiers" : "linkedModifiers"
    const refs = value[refField]
    if ((!Array.isArray(value[linkField]) || value[linkField].length === 0) &&
        Array.isArray(refs) && refs.some(ref => needed.has(ref))) {
      next[linkField] = refs.map((ref, i) => expand({instanceId: `portable:${path}:${i}`, catalogRefId: ref}, path))
    }
    const template = typeof value.catalogRefId === "string" && needed.get(value.catalogRefId)
    if (template) {
      if (!Array.isArray(value.characteristics) || !value.characteristics.length) {
        next.characteristics = template.characteristics
        // An empty override must not inherit a different local template's characteristics.
        if (!template.characteristics.length && local.get(template.id)?.characteristics.length) next.catalogRefId = "cat_migrated_inline"
      }
      if (value.activation === undefined) next.activation = template.activation
    }
    return next
  }
  return expand(row, String(row.name)) as PortableRow
}
