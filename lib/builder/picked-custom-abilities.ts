import { isDisciplinePackageAbility } from "@/lib/builder/aggregate-psionic-talents"
import type { CustomAbility, DndClass, Subclass } from "@/lib/types"
import { abilityPickNamesMatch, featureAbilityRole, resolveAbilityChoice } from "./ability-choice-resolution"
import { featureChoiceKey } from "./choices"
import { customAbilityMatchesClass, type ClassAbilityMatchTarget } from "./class-ability-match"
import { abilityAttachmentType } from "@/lib/compendium/custom-ability-identity"

function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ")
}

/**
 * Roles that represent a player-chosen pool entry. These must be unlocked via
 * feature/feat picks or grant_custom_ability before their modifiers apply.
 */
export function isPickGatedAbilityRole(role: string | null | undefined): boolean {
  return (
    role === "discipline" ||
    role === "knack" ||
    role === "upgrade" ||
    role === "weapon_mastery" ||
    role === "class_talent" ||
    role === "bomb_formula" ||
    role === "discovery"
  )
}

/** Catalog packages are never granted as a whole — only their nested options. */
export function isCatalogPackageAbility(ability: CustomAbility): boolean {
  return ability.ability_role === "talent_pool"
}

export function isPickGatedCustomAbility(ability: CustomAbility): boolean {
  if (isCatalogPackageAbility(ability)) return false
  if (isPickGatedAbilityRole(ability.ability_role)) return true
  return isDisciplinePackageAbility(ability)
}

export function abilityNameIsSelected(
  abilityName: string,
  selectedNames: Iterable<string>,
): boolean {
  for (const selected of selectedNames) {
    if (abilityPickNamesMatch(abilityName, selected)) return true
  }
  return false
}

/** Flatten pick maps + fixed grants into the set of unlocked custom-ability names. */
export function collectSelectedCustomAbilityNames(params: {
  featureChoicePicks?: Record<string, string[]>
  featChoicePicks?: Record<string, string[]>
  grantedCustomAbilityNames?: string[]
}): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  const push = (raw: string) => {
    const name = raw.trim()
    if (!name) return
    const key = normalizeName(name)
    if (seen.has(key)) return
    seen.add(key)
    names.push(name)
  }

  for (const picks of Object.values(params.featureChoicePicks ?? {})) {
    for (const pick of picks) push(pick)
  }
  for (const picks of Object.values(params.featChoicePicks ?? {})) {
    for (const pick of picks) push(pick)
  }
  for (const grant of params.grantedCustomAbilityNames ?? []) push(grant)

  return names
}

/**
 * Keep always-on abilities; keep pick-gated ones only when selected/granted.
 * Catalog packages (talent_pool) are excluded from modifier application.
 */
export function filterUnlockedCustomAbilities(
  abilities: CustomAbility[],
  selectedNames: readonly string[],
  selectedIds?: ReadonlySet<string>,
  owners?: AbilityPickOwner[],
): CustomAbility[] {
  const pickedIds = selectedIds ?? resolvePickedAbilityIds(abilities, { grantedCustomAbilityNames: selectedNames })
  const scopes = owners?.map(abilityPickScope)
  return abilities.filter((ability) => {
    if (isCatalogPackageAbility(ability)) return false
    if (!isPickGatedCustomAbility(ability)) return !scopes || abilityAppliesToClassOwners(ability, scopes)
    return pickedIds.has(ability.id)
  })
}

export function abilityAppliesToClassOwners(ability: CustomAbility, scopes: ClassAbilityMatchTarget[]): boolean {
  const type = abilityAttachmentType(ability.attached_to_type)
  if (!((type === "class" || type === "subclass") && ability.attached_to_id) && !ability.eligible_classes?.length) return true
  return scopes.some(scope => customAbilityMatchesClass(ability, scope))
}

export type AbilityPickOwner = {
  row: { class_id: string; subclass_id?: string | null }
  class?: DndClass
  subclass?: Subclass | null
}

export function abilityPickOwners(
  classLevels: {classId: string}[], classes: DndClass[], subclasses: Subclass[] = [],
  subclassByClassId: Record<string, string> = {},
): AbilityPickOwner[] {
  return classLevels.map(({classId}) => ({
    row: {class_id: classId, subclass_id: subclassByClassId[classId]},
    class: classes.find(row => row.id === classId),
    subclass: subclasses.find(row => row.id === subclassByClassId[classId]),
  }))
}

export function abilityPickScope(owner: AbilityPickOwner) {
  return {
    classIds: [owner.row.class_id], classNames: owner.class ? [owner.class.name] : [],
    subclassId: owner.row.subclass_id, subclassName: owner.subclass?.name, source: owner.class?.source,
  }
}

/** Keep each saved name in the class and feature that supplied its picker. */
export function resolvePickedAbilityIds(abilities: CustomAbility[], params: {
  owners?: AbilityPickOwner[]
  featureChoicePicks?: Record<string, string[]>
  featChoicePicks?: Record<string, string[]>
  grantedCustomAbilityNames?: readonly string[]
}): Set<string> {
  const ids = new Set<string>()
  const owners = params.owners ?? []
  const scopes = owners.map(abilityPickScope)
  const pool = abilities.filter(isPickGatedCustomAbility)
  const unscoped = (name: string) => {
    // A feat can grant an ability from another class. Accept that fallback only for a unique row.
    const match = resolveAbilityChoice(name, pool, scopes) ?? resolveAbilityChoice(name, pool)
    if (match) ids.add(match.id)
  }
  for (const [key, picks] of Object.entries(params.featureChoicePicks ?? {})) {
    const i = owners.findIndex(owner => key.startsWith(owner.row.class_id + ":"))
    if (i < 0) { picks.forEach(unscoped); continue }
    const owner = owners[i]
    const matchesKey = (f: import("@/lib/types").Feature) =>
      key === featureChoiceKey(owner.row.class_id, f.name, f.level) || key === featureChoiceKey(owner.row.class_id, f.name)
    const subFeature = owner.subclass?.features?.find(matchesKey)
    const feature = subFeature ?? owner.class?.features?.find(matchesKey)
    const role = feature && featureAbilityRole(feature)
    const scope = {...scopes[i], source: subFeature ? owner.subclass?.source : owner.class?.source}
    for (const pick of picks) {
      const match = resolveAbilityChoice(pick, pool, [scope], role)
      if (match) ids.add(match.id)
    }
  }
  for (const picks of Object.values(params.featChoicePicks ?? {})) picks.forEach(unscoped)
  params.grantedCustomAbilityNames?.forEach(unscoped)
  return ids
}
