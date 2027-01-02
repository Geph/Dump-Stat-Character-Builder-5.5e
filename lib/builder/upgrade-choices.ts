import { isBombFormulaAbility } from "@/lib/builder/aggregate-bomb-formulas"
import { isDiscoveryAbility } from "@/lib/builder/aggregate-discoveries"
import { isChoiceOptionEligible } from "@/lib/builder/choice-option-eligibility"
import type { ChoicePrerequisiteContext } from "@/lib/builder/choice-prerequisite"
import { customAbilityMatchesClass, type ClassAbilityMatchTarget } from "@/lib/builder/class-ability-match"
import { resolveAbilityChoice, namedAbilityOptions } from "./ability-choice-resolution"
import type { CustomAbility } from "@/lib/types"

function normalizeName(value: string): string {
  return value.trim().toLowerCase()
}

export function upgradeAbilitiesForClass(
  customAbilities: CustomAbility[],
  classNames: string[],
  options?: Omit<ClassAbilityMatchTarget, "classNames">,
): CustomAbility[] {
  const targets = { ...options, classNames }
  return customAbilities.filter((ability) => {
    if (ability.ability_role !== "upgrade" && ability.ability_role !== "weapon_mastery") return false
    if (isBombFormulaAbility(ability)) return false
    if (isDiscoveryAbility(ability)) return false
    return customAbilityMatchesClass(ability, targets, { subclassName: options?.subclassName })
  })
}

export function isUpgradeEligible(
  upgrade: CustomAbility,
  classLevel: number,
  context?: Pick<ChoicePrerequisiteContext, "classNames" | "weapon" | "selectedAbilityNames">,
): boolean {
  return isChoiceOptionEligible(
    {
      name: upgrade.name,
      description: upgrade.description,
      prerequisite: upgrade.prerequisites,
      level_requirement: upgrade.level_requirement,
    },
    {
      classLevel,
      selectedAbilityNames: context?.selectedAbilityNames ?? [],
      classNames: context?.classNames,
      weapon: context?.weapon,
    },
  )
}

export function aggregateUpgradeOptions(params: {
  customAbilities: CustomAbility[]
  classNames: string[]
  classLevel: number
  selectedUpgradeNames: string[]
  subclassName?: string | null
  classIds?: string[]
  subclassId?: string | null
  source?: string | null
}): { name: string; value?: string; description: string; prerequisite?: string | null; repeatable?: boolean | null }[] {
  const upgrades = namedAbilityOptions(upgradeAbilitiesForClass(params.customAbilities, params.classNames, params), params, params.selectedUpgradeNames)
  const selected = params.selectedUpgradeNames
  const selectedNames = selected.map(pick => params.customAbilities.find(row => row.id === pick)?.name ?? pick)
  const options: {
    name: string
    value?: string
    description: string
    prerequisite?: string | null
    repeatable?: boolean | null
  }[] = []

  for (const {row: upgrade, name, value} of upgrades) {
    if (!isUpgradeEligible(upgrade, params.classLevel, { classNames: params.classNames, selectedAbilityNames: selectedNames })) continue
    const countInSelection = selected.filter((name) => normalizeName(name) === normalizeName(upgrade.name)).length
    if (!value && !upgrade.repeatable && countInSelection > 0) continue
    options.push({
      name, ...(value ? {value} : {}),
      description: upgrade.description ?? "",
      prerequisite: upgrade.prerequisites,
      repeatable: upgrade.repeatable ?? false,
    })
  }

  return options.sort((a, b) => a.name.localeCompare(b.name))
}

export function aggregateWeaponMasteryOptionsForWeapon(params: {
  customAbilities: CustomAbility[]
  classNames: string[]
  classLevel: number
  weapon: NonNullable<ChoicePrerequisiteContext["weapon"]>
  subclassName?: string | null
}): { name: string; description: string; prerequisite?: string | null }[] {
  return upgradeAbilitiesForClass(params.customAbilities, params.classNames, {
    subclassName: params.subclassName,
  })
    .filter((upgrade) => upgrade.ability_role === "weapon_mastery")
    .filter((upgrade) =>
      isWeaponMasteryEligibleForWeapon(upgrade, params.classLevel, params.weapon, params.classNames),
    )
    .map((upgrade) => ({
      name: upgrade.name,
      description: upgrade.description ?? "",
      prerequisite: upgrade.prerequisites,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function isWeaponMasteryEligibleForWeapon(
  upgrade: CustomAbility,
  classLevel: number,
  weapon: NonNullable<ChoicePrerequisiteContext["weapon"]>,
  classNames: string[] = [],
): boolean {
  return isUpgradeEligible(upgrade, classLevel, { classNames, weapon })
}

export function validateUpgradeSelectionChange(params: {
  scope?: ClassAbilityMatchTarget
  next: string[]
  customAbilities: CustomAbility[]
  classLevel: number
}): { ok: true } | { ok: false; message: string } {
  const scope = params.scope
  const pool = scope ? upgradeAbilitiesForClass(params.customAbilities, scope.classNames, scope)
    : params.customAbilities.filter(row => row.ability_role === "upgrade" || row.ability_role === "weapon_mastery")

  const counts = new Map<string, number>()
  for (const name of params.next) {
    const upgrade = resolveAbilityChoice(name, pool, scope ? [scope] : [])
    if (!upgrade) continue
    if (!isUpgradeEligible(upgrade, params.classLevel, { selectedAbilityNames: params.next.map(pick => pool.find(row => row.id === pick)?.name ?? pick) })) {
      return { ok: false, message: `${name} is not available with your current prerequisites.` }
    }
    if (upgrade.repeatable) {
      counts.set(normalizeName(name), (counts.get(normalizeName(name)) ?? 0) + 1)
      continue
    }
    const count = (counts.get(normalizeName(name)) ?? 0) + 1
    if (count > 1) {
      return { ok: false, message: `${name} cannot be selected more than once.` }
    }
    counts.set(normalizeName(name), count)
  }

  return { ok: true }
}
