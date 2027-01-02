import type { CustomAbility } from "@/lib/types"
import {
  classLabelMatches,
  customAbilityMatchesClass,
  type ClassAbilityMatchTarget,
} from "@/lib/builder/class-ability-match"
import { resolveAbilityChoice, namedAbilityOptions } from "./ability-choice-resolution"
import {
  isChoicePrerequisiteMet,
  parseMinimumLevelFromPrerequisite,
  prerequisiteMentionsAbility,
  type ChoicePrerequisiteContext,
} from "@/lib/builder/choice-prerequisite"

function normalizeName(value: string): string {
  return value.trim().toLowerCase()
}

export function knackAbilitiesForClass(
  customAbilities: CustomAbility[],
  classNames: string[],
  options?: Omit<ClassAbilityMatchTarget, "classNames">,
): CustomAbility[] {
  const targets = { ...options, classNames }
  const subclassKey = options?.subclassName?.trim()
    ? normalizeName(options.subclassName)
    : null
  return customAbilities.filter((ability) => {
    const isKnackRole = ability.ability_role === "knack"
    const eligible = ability.eligible_classes ?? []
    const eligibleHit =
      eligible.length > 0 && eligible.some((name) => classLabelMatches(name, targets))
    // Exploit / shared libraries often omit ability_role and use eligible_classes only.
    if (!isKnackRole && (ability.ability_role || !eligibleHit)) return false
    if (eligibleHit) return true
    return customAbilityMatchesClass(ability, targets, { subclassName: subclassKey })
  })
}

export type KnackEligibilityContext = ChoicePrerequisiteContext

export function isKnackEligible(
  knack: CustomAbility,
  classLevelOrContext: number | KnackEligibilityContext,
  selectedKnackNames?: string[],
): boolean {
  const context: KnackEligibilityContext =
    typeof classLevelOrContext === "number"
      ? {
          classLevel: classLevelOrContext,
          selectedAbilityNames: selectedKnackNames ?? [],
        }
      : {
          ...classLevelOrContext,
          selectedAbilityNames:
            classLevelOrContext.selectedAbilityNames ?? selectedKnackNames ?? [],
        }

  return isChoicePrerequisiteMet(knack.prerequisites, context, {
    levelRequirement: knack.level_requirement ?? parseMinimumLevelFromPrerequisite(knack.prerequisites),
  })
}

export function aggregateKnackOptions(params: {
  abilityScores?: ChoicePrerequisiteContext["abilityScores"]
  proficientSkills?: string[]
  proficientTools?: string[]
  knownLanguages?: string[]
  customAbilities: CustomAbility[]
  classNames: string[]
  classLevel: number
  selectedKnackNames: string[]
  knownSpellNames?: string[]
  subclassName?: string | null
  classIds?: string[]
  subclassId?: string | null
  source?: string | null
}): { name: string; value?: string; description: string; prerequisite?: string | null; repeatable?: boolean | null }[] {
  const knacks = namedAbilityOptions(knackAbilitiesForClass(params.customAbilities, params.classNames, params), params, params.selectedKnackNames)
  const selected = params.selectedKnackNames
  const context: KnackEligibilityContext = {
    abilityScores: params.abilityScores,
    proficientSkills: params.proficientSkills,
    proficientTools: params.proficientTools,
    knownLanguages: params.knownLanguages,
    classLevel: params.classLevel,
    selectedAbilityNames: selected.map(pick => params.customAbilities.find(row => row.id === pick)?.name ?? pick),
    knownSpellNames: params.knownSpellNames,
    subclassName: params.subclassName,
  }
  const options: { name: string; value?: string; description: string; prerequisite?: string | null; repeatable?: boolean | null }[] =
    []

  for (const {row: knack, name, value} of knacks) {
    if (!isKnackEligible(knack, context)) continue
    const countInSelection = selected.filter((name) => normalizeName(name) === normalizeName(knack.name)).length
    if (!value && !knack.repeatable && countInSelection > 0) continue
    options.push({
      name, ...(value ? {value} : {}),
      description: knack.description ?? "",
      prerequisite: knack.prerequisites,
      repeatable: knack.repeatable ?? false,
    })
  }

  return options.sort((a, b) => a.name.localeCompare(b.name))
}

export function validateKnackSelectionChange(params: {
  scope?: ClassAbilityMatchTarget
  abilityScores?: ChoicePrerequisiteContext["abilityScores"]
  proficientSkills?: string[]
  proficientTools?: string[]
  knownLanguages?: string[]
  previous: string[]
  next: string[]
  customAbilities: CustomAbility[]
  classLevel: number
  knownSpellNames?: string[]
  subclassName?: string | null
}): { ok: true } | { ok: false; message: string } {
  const scope = params.scope
  const pool = scope ? knackAbilitiesForClass(params.customAbilities, scope.classNames, scope)
    : params.customAbilities.filter(row => row.ability_role === "knack")
  const knackFor = (name: string) => resolveAbilityChoice(name, pool, scope ? [scope] : [])

  const removed = params.previous.filter((name) => !params.next.includes(name))
  for (const removedName of removed) {
    for (const keptName of params.next) {
      const kept = knackFor(keptName)
      if (!kept?.prerequisites) continue
      const removedLabel = knackFor(removedName)?.name ?? removedName
      if (prerequisiteMentionsAbility(kept.prerequisites, removedLabel)) {
        return {
          ok: false,
          message: `Cannot replace ${removedLabel} — ${kept.name} requires it as a prerequisite.`,
        }
      }
    }
  }

  const repeatableCounts = new Map<string, number>()
  for (const name of params.next) {
    const knack = knackFor(name)
    if (knack?.repeatable) {
      repeatableCounts.set(normalizeName(name), (repeatableCounts.get(normalizeName(name)) ?? 0) + 1)
      continue
    }
    const count = (repeatableCounts.get(normalizeName(name)) ?? 0) + 1
    if (count > 1) {
      return { ok: false, message: `${name} cannot be selected more than once.` }
    }
    repeatableCounts.set(normalizeName(name), count)
  }

  for (const name of params.next) {
    const knack = knackFor(name)
    if (!knack) continue
    const others = params.next.filter((entry) => entry !== name).map(pick => knackFor(pick)?.name ?? pick)
    if (
      !isKnackEligible(knack, {
        abilityScores: params.abilityScores,
        proficientSkills: params.proficientSkills,
        proficientTools: params.proficientTools,
        knownLanguages: params.knownLanguages,
        classLevel: params.classLevel,
        selectedAbilityNames: others,
        knownSpellNames: params.knownSpellNames,
        subclassName: params.subclassName,
      })
    ) {
      return { ok: false, message: `${name} prerequisites are not met.` }
    }
  }

  return { ok: true }
}
