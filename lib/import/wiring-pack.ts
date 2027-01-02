import { z } from "zod"
import { subclassNameFromClassResourcePrerequisites } from "@/lib/compendium/class-resource-rows"
import type { ClassResourceRow } from "@/lib/types"
import {
  abilityMatchesClassFilter, type ClassFilterAbility, type ClassFilterSubclass,
} from "@/lib/compendium/compendium-class-filter"
import { isRecord, keyOf, mapLinks, type PortableLibrary, type PortableRow } from "./portable-class-links"
import { customizedWiringDefaults } from "./portable-class-catalog"
import { parseWiringValues, projectWiring, type WiringValues } from "./wiring-values"

export const WIRING_PACK_TYPE = "dump-stat-wiring-pack"
export const wiringTables = ["classes", "subclasses", "class_resources", "custom_abilities", "spells"] as const
const name = z.string().trim().min(1).max(150).regex(/^[\p{L}\p{M}\p{N} &'’‘"“”.,:()\[\]/+_#–—-]+$/u, "Expected a short item or source name")
  .refine(value => !value.includes("://") && value.split(/\s+/).length <= 16, "Expected an item or source name")
const bookVersion = z.string().trim().min(1).max(32).regex(/^[\p{L}\p{N} ._+-]+$/u)
const manifestSchema = z.object({
  className: name, source: name, bookVersion: bookVersion.optional(), subclasses: z.array(name),
}).strict()
const targetSchema = z.object({
  kind: z.enum(["class", "subclass", "feature", "resource", "ability", "spell"]), source: name, name,
  subclass: name.optional(), level: z.number().int().min(0).max(20).optional(),
  abilityRole: z.string().max(32).regex(/^[a-z0-9_]+$/i).nullable().optional(),
  resourceKey: z.string().min(1).max(64).regex(/^[\w-]+$/)
    .refine(value => !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value), "Expected a resource key").optional(),
  values: z.unknown(),
}).strict()
const packSchema = z.object({
  type: z.literal(WIRING_PACK_TYPE), version: z.literal(1), manifest: manifestSchema,
  targets: z.array(targetSchema).min(1),
}).strict()

export type WiringTarget = Omit<z.infer<typeof targetSchema>, "values"> & {values: WiringValues}
export type WiringPack = {
  type: typeof WIRING_PACK_TYPE; version: 1; manifest: z.infer<typeof manifestSchema>; targets: WiringTarget[]
}

function targetKey(target: Omit<WiringTarget, "values">): string {
  return JSON.stringify([target.kind, keyOf(target.subclass), target.level, keyOf(target.abilityRole),
    ...(target.kind === "resource" ? [keyOf(target.resourceKey)] : [keyOf(target.source), keyOf(target.name)])])
}

export function parseWiringPack(document: unknown): WiringPack {
  const result = packSchema.safeParse(document)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw new Error(`Invalid wiring pack at ${issue.path.join(".") || "manifest"}: ${issue.message}`)
  }
  const {manifest, targets} = result.data
  const seen = new Set<string>()
  return {...result.data, targets: targets.map(target => {
    if ((target.kind === "feature") !== (target.level !== undefined) ||
        (target.kind === "resource") !== (target.resourceKey !== undefined) ||
        (target.subclass && (target.kind === "spell" || !manifest.subclasses.includes(target.subclass))) ||
        (target.kind === "class" && (target.subclass || target.name !== manifest.className || target.source !== manifest.source)) ||
        (target.kind === "subclass" && (!target.subclass || target.subclass !== target.name))) {
      throw new Error(`Invalid wiring target scope for “${target.name}”.`)
    }
    const key = targetKey(target)
    if (target.abilityRole !== undefined && target.kind !== "ability") throw new Error("Only an ability target can specify an ability role.")
    if (seen.has(key)) throw new Error(`Repeated wiring target “${target.name}”. Each target must be unique.`)
    seen.add(key)
    const values = parseWiringValues(target.kind, target.values)
    if (!Object.keys(values).length) throw new Error(`No mechanics supplied for “${target.name}”.`)
    return {...target, values}
  })}
}

/** Related spells and abilities can be named in a feature even when they lack a class tag. */
export function wiringFamily(library: PortableLibrary, classId: string) {
  const klass = library.classes?.find(row => row.id === classId)
  if (!klass) throw new Error("The selected class is no longer in the compendium.")
  const subclasses = (library.subclasses ?? []).filter(row => row.class_id === classId)
  const classNames = {[classId]: String(klass.name)}
  const abilities = new Set((library.custom_abilities ?? []).filter(row =>
    abilityMatchesClassFilter(row as ClassFilterAbility, classId, classNames, subclasses as ClassFilterSubclass[])))
  const spells = new Set((library.spells ?? []).filter(row =>
    Array.isArray(row.classes) && row.classes.some(item => keyOf(item) === keyOf(klass.name))))
  const names = new Map<string, PortableRow[]>()
  const ids = new Map<string, PortableRow>()
  for (const table of ["spells", "custom_abilities"] as const) {
    for (const row of library[table] ?? []) {
      ids.set(`${table}:${row.id}`, row)
      const key = `${table}:${keyOf(row.name)}`
      const hits = names.get(key)
      if (hits) hits.push(row)
      else names.set(key, [row])
    }
  }
  const visit = (row: PortableRow) => {
    mapLinks(row, (table, value) => {
      if ((table === "custom_abilities" || table === "spells") && typeof value === "string") {
        const direct = ids.get(`${table}:${value}`)
        const hits = names.get(`${table}:${keyOf(value.replace(/^import_spell_name:/, ""))}`) ?? []
        const sameSource = hits.filter(hit => keyOf(hit.source) === keyOf(row.source))
        for (const hit of direct ? [direct] : sameSource.length ? sameSource : hits) {
          if (table === "spells") spells.add(hit)
          else abilities.add(hit)
        }
      }
      return value
    })
  }
  visit(klass)
  subclasses.forEach(visit)
  for (const row of abilities) visit(row)
  return {klass, subclasses, abilities: [...abilities], spells: [...spells],
    resources: (library.class_resources ?? []).filter(row => row.class_id === classId)}
}

export function buildWiringPack(classId: string, library: PortableLibrary, version?: string): {
  pack: WiringPack; omissions: string[]
} {
  const {klass, subclasses, abilities, spells, resources} = wiringFamily(library, classId)
  const source = String(klass.source || "Custom")
  const manifest = manifestSchema.parse({className: klass.name, source,
    ...(version?.trim() ? {bookVersion: version.trim()} : {}),
    subclasses: [...new Set(subclasses.map(row => String(row.name)))],
  })
  const targets: WiringTarget[] = []
  const counts = new Map<string, number>()
  const omissions: string[] = []
  const changedDefaults = customizedWiringDefaults(library)
  function add(row: PortableRow, target: Omit<WiringTarget, "values">) {
    const {values, omitted} = projectWiring(target.kind, row)
    for (const field of omitted) omissions.push(`${target.name} · ${field}`)
    const inherited = changedDefaults(values)
    if (inherited.length) {
      omissions.push(`${target.name} · uses edited local catalog defaults (${inherited.join(", ")})`)
      return
    }
    if (Object.keys(values).length) {
      if (!targetSchema.safeParse({...target, values}).success ||
          (target.subclass && !manifest.subclasses.includes(target.subclass))) {
        omissions.push(`${target.name} · missing or unsupported target name, scope, or resource key`)
        return
      }
      targets.push({...target, values})
      const key = targetKey(target)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  for (const parent of [klass, ...subclasses]) {
    add(parent, {kind: parent === klass ? "class" : "subclass", name: String(parent.name),
      source: String(parent.source || source), ...(parent !== klass && {subclass: String(parent.name)})})
    for (const feature of Array.isArray(parent.features) ? parent.features : []) {
      if (!isRecord(feature)) continue
      add(feature, {kind: "feature", source: String(parent.source || source), name: String(feature.name),
        level: Number(feature.level), ...(parent !== klass ? {subclass: String(parent.name)} : {})})
    }
  }
  // The gameplay resolver gives separately stored resources precedence over embedded ones.
  const activeResources = resources.length ? resources : Array.isArray(klass.class_resources) ? klass.class_resources : []
  for (const resource of activeResources) {
    if (!isRecord(resource)) continue
    const subclass = resource.subclassName ?? resource.subclass_name ??
      subclassNameFromClassResourcePrerequisites(resource.prerequisite_rules as ClassResourceRow["prerequisite_rules"])
    add(resource, {kind: "resource", source: String(resource.source || source), name: String(resource.name),
      resourceKey: String(resource.resource_key ?? resource.id),
      ...(subclass ? {subclass: String(subclass)} : {})})
  }
  for (const [kind, rows] of [["ability", abilities], ["spell", spells]] as const) {
    for (const row of rows) {
      const parent = row.attached_to_type === "subclass" &&
        subclasses.find(sub => row.attached_to_id === sub.id || keyOf(row.attached_to_id) === keyOf(sub.name))
      add(row, {kind, name: String(row.name), source: String(row.source || source),
        ...(kind === "ability" ? {abilityRole: typeof row.ability_role === "string" ? row.ability_role : null} : {}),
        ...(parent ? {subclass: String(parent.name)} : {})})
    }
  }
  const unique = targets.filter(target => {
    if (counts.get(targetKey(target)) === 1) return true
    omissions.push(`${target.name} · multiple entries have the same source, owner and match key`)
    return false
  })
  if (!unique.length) throw new Error("This class has no unambiguous supported mechanics to share." +
    (omissions.length ? ` Omitted: ${omissions.slice(0, 4).join(", ")}.` : ""))
  return {pack: parseWiringPack({type: WIRING_PACK_TYPE, version: 1, manifest, targets: unique}), omissions}
}
