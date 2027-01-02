import { SRD_CLASS_RESOURCES_BY_NAME } from "@/lib/compendium/class-resources-defaults"
import { CLASS_RESOURCE_SUBCLASS_PREFIX, classResourcePrerequisitesForSubclass } from "@/lib/compendium/class-resource-rows"
import { canonicalSpellLookupKey } from "@/lib/compendium/spell-name-aliases"
import type { CompendiumTable } from "@/lib/db/tables"
import { isRecord, keyOf, type PortableLibrary, type PortableRow } from "./portable-class-links"
import { customizedWiringDefaults } from "./portable-class-catalog"
import type { PortablePlan, PortableWrite } from "./portable-class-plan"
import { wiringFamily, type WiringPack, type WiringTarget } from "./wiring-pack"
import { mergeWiring, projectWiring } from "./wiring-values"

type Entry = PortablePlan["entries"][number]
type Location = {
  table: CompendiumTable
  row: PortableRow
  value: PortableRow
  source: string
  label: string
  field?: "features" | "class_resources"
  index?: number
  fallback?: unknown[]
}

const skip = { value: "skip", label: "Skip this target" }
const keep = { value: "keep", label: "Keep my wiring" }
const replace = { value: "replace", label: "Apply the pack’s settings" }

function matchingName<T>(rows: T[], name: string, getName: (row: T) => unknown): T[] {
  const exact = rows.filter(row => getName(row) === name)
  return exact.length ? exact : rows.filter(row => keyOf(getName(row)) === keyOf(name))
}

function location(table: CompendiumTable, row: PortableRow, fallbackSource: string): Location {
  return {table, row, value: row, source: String(row.source || fallbackSource), label: String(row.name)}
}

function embedded(parent: Location, field: "features" | "class_resources", fallback?: unknown[]): Location[] {
  const values = Array.isArray(parent.row[field]) && parent.row[field].length ? parent.row[field] : (fallback ?? [])
  return values.flatMap((value, index) => isRecord(value) ? [{
    ...parent, value, field, index, fallback,
    label: `${parent.label} · ${String(value.name)} (#${index + 1})`,
  }] : [])
}

function resourceSubclass(row: PortableRow): string {
  if (typeof row.subclassName === "string") return row.subclassName
  if (typeof row.subclass_name === "string") return row.subclass_name
  const rules: unknown[] = Array.isArray(row.prerequisite_rules) ? row.prerequisite_rules : []
  for (const rule of rules) {
    if (isRecord(rule) && rule.category === "other" && typeof rule.value === "string" &&
        rule.value.toLowerCase().startsWith(CLASS_RESOURCE_SUBCLASS_PREFIX.toLowerCase())) {
      return rule.value.slice(CLASS_RESOURCE_SUBCLASS_PREFIX.length).trim()
    }
  }
  return ""
}

function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => sameData(item, b[index]))
  }
  if (!isRecord(a) || !isRecord(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameData(a[key], b[key]))
}

function displaySetting(value: unknown) {
  if (value === undefined || value === null) return "Unset"
  const text = typeof value === "string" ? value : JSON.stringify(value)
  return text.length > 160 ? text.slice(0, 157) + "…" : text
}

/** Describe only validated, shareable settings, never a local content row or private field. */
function changeDetails(target: WiringTarget, local?: PortableRow) {
  const current = local ? projectWiring(target.kind, local).values : {}
  const details: {field: string; existing: string; incoming: string}[] = []
  function compare(path: string, before: unknown, after: unknown, unshareable: boolean) {
    if (details.length >= 12 || sameData(before, after)) return
    if (isRecord(after) && (before === undefined || isRecord(before))) {
      for (const [field, value] of Object.entries(after)) {
        compare(`${path} · ${field}`, isRecord(before) ? before[field] : undefined, value, unshareable)
      }
      return
    }
    if (Array.isArray(after) && after.length && after.every(isRecord)) {
      // Focus the preview on the matching level/toggle/effect, even inside a long table.
      const identity = ["level", "key", "catalogRefId", "name", "type", "kind"].find(key =>
        after.every(row => typeof row[key] === "number" || typeof row[key] === "string"))
      if (identity) {
        for (const row of after) {
          const item = Array.isArray(before) ? before.find(entry => isRecord(entry) && entry[identity] === row[identity]) : undefined
          compare(`${path} · ${identity} ${String(row[identity])}`, item, row, unshareable)
        }
        return
      }
    }
    const label = path.split(" · ").map(part => {
      const words = part.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, (_match, a, b) => a + " " + b.toLowerCase())
      return words[0].toUpperCase() + words.slice(1)
    }).join(" · ")
    details.push({field: label,
      existing: unshareable ? "Local configuration" : displaySetting(before), incoming: displaySetting(after)})
  }
  for (const [field, value] of Object.entries(target.values)) {
    const stored = field.replace(/[A-Z]/g, char => "_" + char.toLowerCase())
    const unshareable = current[field] === undefined && (local?.[field] != null || local?.[stored] != null)
    compare(field, current[field], value, unshareable)
  }
  return details
}

function missingDependencies(
  values: unknown, resources: Set<string>, spells: Set<string>, featureNames: Set<string>,
): string[] {
  const missing = new Set<string>()
  function visit(field: string, value: unknown) {
    if (Array.isArray(value)) return value.forEach(item => visit(field, item))
    if (isRecord(value)) return Object.entries(value).forEach(([key, item]) => visit(key, item))
    if (typeof value !== "string" || !value) return
    if (["classResourceKey", "spendClassResourceKey", "flatBonusFromClassResourceKey", "resourceKey",
      "resource_key", "base_cost_cap_resource_key"].includes(field) && !resources.has(value)) {
      missing.add(`resource “${value}”`)
    }
    if (["spellNames", "castSpellName"].includes(field) && !spells.has(canonicalSpellLookupKey(value))) {
      missing.add(`spell “${value}”`)
    }
    if (["existingClassFeatureName", "alsoActivateFeatureNames", "applyToCompanionFeature", "grantingFeature"].includes(field) && !featureNames.has(keyOf(value))) {
      missing.add(`feature “${value}”`)
    }
  }
  visit("", values)
  return [...missing]
}

/** Plan narrowly scoped wiring edits against the recipient's existing class family. */
export function planWiringPack(
  pack: WiringPack, library: PortableLibrary, choices: Record<string, string>, prefix: string,
): PortablePlan {
  const entries: Entry[] = []
  const writes = new Map<string, PortableWrite>()
  const targetsToCheck = new Map<Entry, WiringTarget>()
  const { className, source } = pack.manifest
  function select(key: string, name: string, table: CompendiumTable, candidates: Location[], expectedSource: string) {
    const qualified = matchingName(candidates, expectedSource, candidate => candidate.source)
    if (qualified.length === 1) return qualified[0]
    const options = qualified.length ? qualified : candidates
    // The original snapshot order of duplicate feature names within a level is meaningful.
    const sorted = options.slice().sort((a, b) =>
      a.label.localeCompare(b.label) || a.source.localeCompare(b.source) || String(a.row.id).localeCompare(String(b.row.id)))
    const choice = choices[key]
    const selected = sorted.find((_, i) => choice === `match:${i}`)
    const message = !sorted.length ? "No matching entry in this library."
      : !qualified.length ? `No exact source match for “${expectedSource}”. Choose the local entry.`
      : "More than one local entry matches. Choose the one this pack describes."
    entries.push({
      key, table, name, status: selected || choice === "skip" ? "kept" : "unresolved",
      message: choice === "skip" ? "Skipped." : selected ? `Using ${selected.label}.` : message,
      options: [...sorted.map((match, index) => ({
        value: `match:${index}`, label: `${match.label} · ${match.source} · ${match.row.id}`,
      })), skip],
    })
    return selected
  }
  function rowKey(table: CompendiumTable, row: PortableRow) { return `${table}:${row.id}` }
  function current(loc: Location) { return writes.get(rowKey(loc.table, loc.row))?.row ?? loc.row }
  function contents(loc: Location): unknown[] {
    const field = loc.field!
    const list = current(loc)[field]
    return Array.isArray(list) && list.length ? list : (loc.fallback ?? [])
  }
  function currentValue(loc: Location): PortableRow {
    return loc.field ? (contents(loc)[loc.index!] as PortableRow) : current(loc)
  }
  function write(table: CompendiumTable, row: PortableRow, before: PortableRow | null) {
    const key = rowKey(table, row)
    const original = writes.get(key)
    writes.set(key, {table, row: {...row, id: String(row.id)}, before: original ? original.before : before})
  }
  function update(loc: Location, value: PortableRow) {
    if (!loc.field) return write(loc.table, value, loc.row)
    const list = contents(loc).slice()
    list[loc.index!] = value
    write(loc.table, {...current(loc), [loc.field]: list}, loc.row)
  }
  function finish(): PortablePlan {
    const canApply = entries.every(entry => entry.status !== "unresolved" && entry.status !== "conflict")
    return {entries, canApply, writes: canApply ? [...writes.values()] : []}
  }

  const classRows = matchingName(library.classes ?? [], className, row => row.name)
  const root = select(`${prefix}/class`, className, "classes", classRows.map(row => location("classes", row, "Custom")), source)
  if (!root) return finish()
  const family = wiringFamily(library, String(root.row.id))
  const changedDefaults = customizedWiringDefaults(library)
  const subLocations = family.subclasses.map(row => location("subclasses", row, root.source))
  const resourceDefaults = SRD_CLASS_RESOURCES_BY_NAME[String(root.row.name)] ?? []
  const embeddedResources = embedded(root, "class_resources", family.resources.length ? undefined : resourceDefaults)
  const tableResources = family.resources.map(row => location("class_resources", row, root.source))

  function addResource(target: WiringTarget, key: string, name: string) {
    const options = [{value: "add", label: "Add this resource"}, skip]
    const entry: Entry = {table: "class_resources", key, name, status: "add", options, details: changeDetails(target)}
    entries.push(entry)
    targetsToCheck.set(entry, target)
    if (choices[key] === "skip") { entry.status = "kept"; entry.message = "Skipped."; return }
    if (!isRecord(target.values.uses) || !target.resourceKey) {
      entry.status = "unresolved"; entry.message = "The resource is missing and the pack has no complete uses definition."; entry.options = [skip]; return
    }
    const useEmbedded = !tableResources.length && embeddedResources.length > 0
    const base: PortableRow = {name: target.name, ...(useEmbedded
      ? {id: target.resourceKey, ...(target.subclass && {subclassName: target.subclass})}
      : {id: crypto.randomUUID(), resource_key: target.resourceKey, class_id: root!.row.id, source: target.source,
          prerequisite_rules: classResourcePrerequisitesForSubclass(target.subclass)})}
    const row = mergeWiring("resource", base, target.values).row
    if (useEmbedded) {
      const loc = {...root!, field: "class_resources" as const, fallback: resourceDefaults}
      write("classes", {...current(root!), class_resources: [...contents(loc), row]}, root!.row)
    } else {
      write("class_resources", row, null)
    }
    entry.message = useEmbedded ? "Adds a resource to the class’s existing resource list." : "Adds a resource for this class."
  }

  for (const [index, target] of pack.targets.entries()) {
    const key = `${prefix}/target/${index}`
    const name = `${target.subclass ?? className} · ${target.name}${target.level == null ? "" : ` (level ${target.level})`}`
    const subs = target.subclass ? matchingName(subLocations, target.subclass, loc => loc.row.name) : []
    if (target.subclass && !subs.length) {
      select(`${key}/match`, name, "subclasses", [], target.source)
      continue
    }
    let candidates: Location[]
    let table: CompendiumTable
    let mirrors: Location[] = []
    if (target.kind === "class" || target.kind === "subclass") {
      table = target.kind === "class" ? "classes" : "subclasses"
      candidates = target.kind === "class" ? [root] : subs
    } else if (target.kind === "feature") {
      table = target.subclass ? "subclasses" : "classes"
      const features = (target.subclass ? subs : [root]).flatMap(parent => embedded(parent, "features"))
      candidates = matchingName(features.filter(loc => loc.value.level === target.level), target.name, loc => loc.value.name)
    } else if (target.kind === "resource") {
      table = "class_resources"
      const sameKey = (loc: Location) => (loc.value.resource_key ?? loc.value.id) === target.resourceKey
      const sameScope = (loc: Location) => keyOf(resourceSubclass(loc.value)) === keyOf(target.subclass)
      const active = tableResources.length ? tableResources : embeddedResources
      candidates = active.filter(loc => sameKey(loc) && sameScope(loc))
      if (!candidates.length) {
        if (active.some(loc => sameKey(loc) || (sameScope(loc) && keyOf(loc.value.name) === keyOf(target.name)))) {
          const skipped = choices[key] === "skip"
          entries.push({key, name, table, status: skipped ? "kept" : "unresolved", options: [skip],
            message: skipped ? "Skipped." : "A local resource uses this name or key with a different identity."})
        } else addResource(target, key, name)
        continue
      }
      if (tableResources.length) mirrors = embeddedResources.filter(loc => sameKey(loc) && sameScope(loc))
    } else {
      table = target.kind === "ability" ? "custom_abilities" : "spells"
      let rows = target.kind === "ability" ? family.abilities : family.spells
      if (target.kind === "ability") {
        if (target.abilityRole !== undefined) {
          rows = rows.filter(row => keyOf(row.ability_role) === keyOf(target.abilityRole))
        }
        rows = rows.filter(row => target.subclass
          ? row.attached_to_type === "subclass" && subs.some(sub => sub.row.id === row.attached_to_id || keyOf(sub.row.name) === keyOf(row.attached_to_id))
          : !(row.attached_to_type === "subclass" && subLocations.some(sub => sub.row.id === row.attached_to_id || keyOf(sub.row.name) === keyOf(row.attached_to_id))))
      }
      candidates = matchingName(rows, target.name, row => row.name).map(row => location(table, row, root.source))
    }
    const selected = target.kind === "class" ? root : select(`${key}/match`, name, table, candidates, target.source)
    if (!selected) continue
    const entry: Entry = {key, name, table, status: "unchanged"}
    entries.push(entry)
    targetsToCheck.set(entry, target)
    const choice = choices[key]
    const inherited = changedDefaults(target.values)
    if (inherited.length) {
      entry.status = choice === "keep" ? "kept" : "unresolved"
      entry.message = `This library uses edited defaults for ${inherited.join(", ")}. Keep the local wiring or restore the catalog defaults before applying this target.`
      entry.options = [keep]
      continue
    }
    const locations = [selected, ...mirrors]
    const changes = locations.map(loc => mergeWiring(target.kind, currentValue(loc), target.values, choice === "replace"))
    if (choice === "keep") {
      entry.status = "kept"; entry.options = [keep, replace]; continue
    }
    if (changes.some(change => change.conflict) && choice !== "replace") {
      entry.status = "conflict"; entry.message = "The pack and your local wiring have different settings."
      entry.details = changeDetails(target, currentValue(locations[changes.findIndex(change => change.conflict)]))
      entry.options = [keep, replace]
      continue
    }
    const original = currentValue(selected)
    changes.forEach((change, i) => {
      if (sameData(change.row, currentValue(locations[i]))) return
      update(locations[i], change.row)
      entry.status = "replace"
    })
    if (entry.status === "replace") {
      entry.details = changeDetails(target, original)
      entry.message = "Updates wiring on the existing entry."
      entry.options = [keep, replace]
    }
  }

  // Check after staging resources so a feature can consume a pool added later in the same pack.
  const madeResources = [...writes.values()].filter(write => write.table === "class_resources").map(write => write.row)
  const tablePools = [...family.resources, ...madeResources]
  const embeddedPools = contents({...root, field: "class_resources", fallback: resourceDefaults}).filter(isRecord)
  const pools = tablePools.length ? tablePools : embeddedPools
  const spellNames = new Set((library.spells ?? []).map(row => canonicalSpellLookupKey(String(row.name))))
  for (const [entry, target] of targetsToCheck) {
    if (entry.status !== "add" && entry.status !== "replace") continue
    const resourceKeys = new Set(pools.filter(row => !resourceSubclass(row) || keyOf(resourceSubclass(row)) === keyOf(target.subclass))
      .map(row => String(row.resource_key ?? row.id)))
    const parents = [root, ...subLocations.filter(sub => keyOf(sub.row.name) === keyOf(target.subclass))]
    const featureNames = new Set(parents.flatMap(parent => embedded(parent, "features").map(loc => keyOf(loc.value.name))))
    const missing = missingDependencies(target.values, resourceKeys, spellNames, featureNames)
    if (missing.length) {
      const allowed = entry.status === "add" ? skip : keep
      entry.status = "unresolved"
      entry.options = [allowed]
      entry.message = `Missing dependencies: ${missing.join(", ")}. Include the dependency or skip this change.`
    }
  }
  return finish()
}
