import { preferredAbilityCandidate, type ClassAbilityMatchTarget } from "./class-ability-match"
import type { CustomAbility, Feature } from "@/lib/types"
import { isWeaponMasteryFeature } from "@/lib/compendium/weapon-mastery-choice"
import { abilityAttachmentType, normalizeAbilityKey } from "@/lib/compendium/custom-ability-identity"

export { preferredAbilityCandidate } from "./class-ability-match"

export function abilityNameKey(value: string): string {
  return normalizeAbilityKey(value).replace(/[’‘]/g, "'")
}

/** Old discipline saves sometimes omit the final "Discipline". */
export function abilityPickNamesMatch(name: string, pick: string): boolean {
  const a = abilityNameKey(name)
  const b = abilityNameKey(pick)
  return Boolean(a && b && (a === b || a.replace(/ discipline$/, "") === b.replace(/ discipline$/, "")))
}

export function featureAbilityRole(feature: Feature): CustomAbility["ability_role"] {
  if (feature.choices?.resourceKey === "weapon_mastery" || isWeaponMasteryFeature(feature)) return "weapon_mastery"
  switch (feature.choices?.optionsSource) {
    case "class_upgrades": return "upgrade"
    case "class_knacks": return "knack"
    case "class_disciplines": return "discipline"
    case "class_talents": return "class_talent"
    case "class_bomb_formulas": return "bomb_formula"
    case "class_discoveries": return "discovery"
  }
}

/** Resolve only an unambiguous pick. Old saves encode the display name within a feature's key. */
export function resolveAbilityChoice(
  pick: string, abilities: readonly CustomAbility[], scopes: readonly ClassAbilityMatchTarget[] = [],
  role?: CustomAbility["ability_role"],
): CustomAbility | undefined {
  const exactId = abilities.find(row => row.id === pick)
  if (exactId) return preferredAbilityCandidate([exactId], scopes, role)
  const key = abilityNameKey(pick)
  if (!key) return undefined
  let candidates = abilities.filter(row => abilityPickNamesMatch(row.name, pick))
  const exact = candidates.filter(row => abilityNameKey(row.name) === key)
  if (exact.length) candidates = exact
  return preferredAbilityCandidate(candidates, scopes, role)
}

/** Keep old names for unambiguous choices and expose competing publishers by stable ID. */
export function namedAbilityOptions(abilities: CustomAbility[], scope: ClassAbilityMatchTarget, selected: string[] = []) {
  const groups = new Map<string, CustomAbility[]>()
  for (const row of abilities) {
    const key = abilityNameKey(row.name)
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }
  const options: {row: CustomAbility; name: string; value?: string}[] = []
  for (const group of groups.values()) {
    const preferred = group.length === 1 ? group[0] : preferredAbilityCandidate(group, [scope])
    for (const row of group) {
      // A single compatible owner keeps the old name-based save. Competing
      // publishers can always be picked explicitly without inventing new IDs.
      const comparable = !preferred || row === preferred ||
        (abilityAttachmentType(row.attached_to_type) === abilityAttachmentType(preferred.attached_to_type) &&
          row.attached_to_id === preferred.attached_to_id)
      if (!comparable && !selected.includes(row.id)) continue
      if (preferred === row && !selected.includes(row.id)) options.push({row, name: row.name})
      else options.push({row, name: abilityPickLabel(row), value: row.id})
    }
  }
  return options
}

export function abilityPickLabel(row: CustomAbility): string {
  return row.source ? `${row.name} (${row.source})` : row.name
}

export function abilityPickLabels(picks: string[], abilities: CustomAbility[]): string[] {
  return picks.map(pick => {
    const row = abilities.find(ability => ability.id === pick)
    return row ? abilityPickLabel(row) : pick
  })
}
