import {
  extractPrerequisiteFromDescription,
  isChoicePrerequisiteMet,
  parseMinimumLevelFromPrerequisite,
  type ChoicePrerequisiteContext,
} from "@/lib/builder/choice-prerequisite"
import type { CustomAbility, FeatureChoice } from "@/lib/types"
import { resolveAbilityChoice } from "./ability-choice-resolution"
import type { ClassAbilityMatchTarget } from "./class-ability-match"

export type ChoiceOptionLike = {
  name: string
  value?: string
  description?: string | null
  prerequisite?: string | null
  /** Optional numeric gate when present on nested options or ability rows. */
  level_requirement?: number | null
}

type OptionLibrary = {
  customAbilities?: CustomAbility[]
  scope?: ClassAbilityMatchTarget
  role?: CustomAbility["ability_role"]
}

/**
 * Effective minimum level for a catalog/choice option:
 * max of freeform prerequisite text, option.level_requirement, and matching CustomAbility.level_requirement.
 */
export function resolveChoiceOptionLevelRequirement(
  option: ChoiceOptionLike,
  customAbilities?: CustomAbility[],
  library?: OptionLibrary,
): number | null {
  const ability = resolveAbilityChoice(option.value ?? option.name, customAbilities ?? [], library?.scope ? [library.scope] : [], library?.role)
  return optionMinimumLevel(option, ability)
}

function optionMinimumLevel(option: ChoiceOptionLike, ability?: CustomAbility): number | null {
  const prerequisite =
    option.prerequisite?.trim() ||
    extractPrerequisiteFromDescription(option.description) ||
    null
  const fromText = parseMinimumLevelFromPrerequisite(prerequisite)
  const fromOption = option.level_requirement ?? null
  const fromAbility = ability?.level_requirement ?? null
  const values = [fromText, fromOption, fromAbility].filter(
    (value): value is number => value != null && Number.isFinite(value),
  )
  if (!values.length) return null
  return Math.max(...values)
}

/**
 * Shared eligibility for builder choice catalogs (talents, knacks, upgrades, exploits, formulas…).
 * Combines numeric level_requirement with freeform prerequisite evaluation.
 */
export function isChoiceOptionEligible(
  option: ChoiceOptionLike,
  context: ChoicePrerequisiteContext,
  extras?: OptionLibrary & {
    levelRequirement?: number | null
  },
): boolean {
  const ability = resolveAbilityChoice(option.value ?? option.name, extras?.customAbilities ?? [], extras?.scope ? [extras.scope] : [], extras?.role)
  const prerequisite =
    option.prerequisite?.trim() ||
    extractPrerequisiteFromDescription(option.description) ||
    ability?.prerequisites ||
    null
  const levelRequirement =
    extras?.levelRequirement ??
    optionMinimumLevel(option, ability)
  return isChoicePrerequisiteMet(prerequisite, context, { levelRequirement })
}

export function filterChoiceOptionsByEligibility(
  options: FeatureChoice["options"] | ChoiceOptionLike[],
  context: ChoicePrerequisiteContext,
  extras?: OptionLibrary,
): FeatureChoice["options"] {
  return options.filter((option) =>
    isChoiceOptionEligible(option, context, extras),
  ) as FeatureChoice["options"]
}

/** Whether a CustomAbility row itself is eligible at the current build context. */
export function isCustomAbilityEligible(
  ability: CustomAbility,
  context: ChoicePrerequisiteContext,
): boolean {
  return isChoiceOptionEligible(
    {
      name: ability.name,
      description: ability.description,
      prerequisite: ability.prerequisites,
      level_requirement: ability.level_requirement,
    },
    context,
  )
}
