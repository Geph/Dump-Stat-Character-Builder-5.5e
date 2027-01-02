import { z } from "zod"
import {
  ABILITY_MODIFIER_KEYS, ABILITY_SCORE_KEYS, DAMAGE_TYPES, SKILL_NAMES,
} from "@/lib/compendium/characteristic-modifiers"
import { buildDefaultModifierCatalog } from "@/lib/compendium/modifier-catalog"

// Sharing is intentionally opt-in per field. Ordinary class transfers retain the full record.
const num = z.number().finite().int().min(-10000).max(10000)
const count = num.min(0)
const level = count.min(1).max(20)
const flag = z.boolean()
const shortAbility = z.enum(ABILITY_MODIFIER_KEYS)
const ability = z.enum(ABILITY_SCORE_KEYS)
const die = z.enum(["d4", "d6", "d8", "d10", "d12", "d20"])
const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const resourceKey = z.string().max(64).regex(/^[a-z][a-z0-9]*(?:[_-][a-z0-9]+)*$/i).refine(s => !uuid.test(s))
const name = z.string().min(1).max(80).regex(/^[\p{L}\p{N}][\p{L}\p{N} '&’():,-]*$/u)
  .refine(s => s.trim() === s && s.split(/\s+/).length <= 9 && !uuid.test(s))
const list = <T extends z.ZodTypeAny>(item: T) => z.array(item).max(256)
const obj = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict()
const optional = <T extends z.ZodRawShape>(shape: T) => obj(shape).partial()
const atLevel = list(obj({ level, count })).max(20)
const rest = z.enum(["short_rest", "long_rest", "initiative"])
const recharge = z.union([
  obj({
    kind: z.literal("rest").optional(), rest, amount: count.nullish(),
    amountFormula: z.enum(["half_class_level_round_up", "half_class_level_round_down", "ability_modifier", "proficiency_bonus"]).nullish(),
    amountFormulaAbility: shortAbility.nullish(), amountFormulaBonus: num.nullish(),
    amountFormulaMinimum: num.nullish(), maxPerLongRest: count.nullish(),
  }),
  obj({
    kind: z.literal("real_time"), mode: z.enum(["cooldown", "decay"]), minutes: count.min(1),
    scope: z.enum(["global", "per_target"]).optional(), period: z.enum(["rolling", "calendar_day"]).optional(),
  }),
])
const uses = obj({
  type: z.enum(["fixed", "proficiency", "ability_modifier", "at_level", "class_resource", "unlimited", "spell_slots"]),
  fixedAmount: count.optional(), abilityModifier: shortAbility.optional(),
  casterType: z.enum(["full", "half", "third", "pact"]).optional(),
  classResourceKey: resourceKey.optional(), classResourceAmount: count.optional(), resourceCostReduction: count.optional(),
  classResourceCostMode: z.enum(["fixed", "up_to_proficiency_bonus", "up_to_ability_modifier", "up_to_available"]).optional(),
  classResourceCostAbility: shortAbility.optional(), useShareKey: resourceKey.nullish(),
  atLevelTable: atLevel.optional(), atLevelMode: z.enum(["tier", "multiply_level"]).optional(),
  recharge: rest.nullish(), recharges: list(recharge).optional(), dieType: die.nullish(),
  dieCount: count.optional(), dieSidesByLevel: atLevel.optional(),
  rechargeOnInitiative: z.union([flag, count]).optional(), freeUseAfterLevel: level.optional(),
  restoreBySpellSlot: obj({ minSpellLevel: count.max(9), restores: count, pactOnly: flag.optional() }).optional(),
  restoreByResource: obj({ resourceKey, resourceAmount: count.optional(), restores: count }).optional(),
  rechargeOverrides: list(obj({ atClassLevel: level, recharges: list(recharge) })).optional(),
}).refine(value => {
  switch (value.type) {
    case "fixed": return value.fixedAmount !== undefined
    case "at_level": return !!value.atLevelTable?.length
    case "ability_modifier": return !!value.abilityModifier
    case "class_resource": return !!value.classResourceKey
    case "spell_slots": return !!value.casterType
    default: return true
  }
}, "Missing the parameters for this pool type")

let ids: Set<string> | undefined
const catalogRef = z.string().max(100).refine(ref => {
  ids ??= new Set(buildDefaultModifierCatalog().map(entry => entry.id))
  return ids.has(ref)
}, "Unknown built-in modifier")
const damage = z.string().refine(v => DAMAGE_TYPES.some(d => d.toLowerCase() === v.toLowerCase()))
const condition = z.enum(["Blinded", "Charmed", "Deafened", "Exhaustion", "Frightened", "Grappled", "Incapacitated", "Invisible", "Paralyzed", "Petrified", "Poisoned", "Prone", "Restrained", "Stunned", "Unconscious"])
const limitation = z.union([
  obj({ kind: z.literal("armor_type"), rule: z.enum(["requires_wearing", "requires_not_wearing"]), value: z.enum(["Any armor", "Light armor", "Medium armor", "Heavy armor", "Shield"]) }),
  obj({ kind: z.literal("condition"), rule: z.literal("blocked_when_has"), value: condition }),
  obj({ kind: z.literal("sheet_toggle"), rule: z.literal("requires_active"), value: resourceKey }),
  obj({ kind: z.literal("hp_threshold"), rule: z.enum(["requires_at_most_hp", "requires_above_hp"]), value: z.string().regex(/^\d{1,4}$/) }),
])
const gates = {
  limitations: list(limitation).optional(), sharedChoiceGroup: resourceKey.optional(),
  sharedChoiceCount: count.optional(), requiresSheetToggle: resourceKey.optional(),
}
const characteristic = z.discriminatedUnion("type", [
  obj({ type: z.literal("ability_scores"), ...gates, mode: z.enum(["fixed", "asi_pool"]),
    bonuses: optional({strength: num, dexterity: num, constitution: num, intelligence: num, wisdom: num, charisma: num}),
    points: count.optional(), allowedAbilities: list(ability).optional() }),
  obj({ type: z.literal("hit_points"), ...gates, mode: z.enum(["flat", "per_level"]), value: num, levelScope: z.enum(["character", "owning_class"]).optional() }),
  obj({ type: z.literal("ac"), ...gates, mode: z.enum(["flat_bonus", "set_fixed", "ability_modifiers", "add_proficiency"]),
    flatBonus: num.optional(), flatBonusAbility: shortAbility.optional(), flatBonusMinimum: num.optional(), fixedAc: num.optional(),
    abilities: list(shortAbility).optional(), base: num.optional(), includeProficiency: flag.optional(), requiresArmor: flag.optional(),
    flatBonusFromClassResourceKey: resourceKey.nullish(), flatBonusClassResourceScale: z.enum(["full", "half_ceil"]).nullish() }),
  obj({ type: z.literal("initiative"), ...gates, mode: z.enum(["flat_bonus", "add_proficiency", "ability_modifier", "add_ability_modifier"]),
    flatBonus: num.optional(), ability: shortAbility.optional(), bonus: num.optional() }),
  obj({ type: z.literal("skills"), ...gates, entries: list(obj({ skill: z.enum(SKILL_NAMES), expertise: flag })), allowAnySkill: flag.optional(),
    fromClassSkillList: flag.optional(), choiceCount: count.nullish(), grantExpertise: flag.optional(), expertiseIfProficient: flag.optional(),
    grantsProficiency: flag.optional(), choiceCountUnlocks: list(obj({unlocksAtClassLevel: level, count})).optional() }),
  obj({ type: z.literal("vision"), ...gates, visionType: z.enum(["darkvision", "blindsight", "tremorsense", "truesight"]), rangeFeet: count }),
  obj({ type: z.literal("speed"), ...gates, speedType: z.enum(["walk", "fly", "swim", "climb", "burrow"]), mode: z.enum(["set", "add", "equal_to_walk"]), value: num }),
  obj({ type: z.enum(["damage_resistance", "damage_immunity"]), ...gates, damageTypes: list(damage), choiceCount: count.nullish(),
    choiceOptions: list(damage).nullish(), fromSpells: flag.optional() }),
  obj({ type: z.literal("damage_reduction"), ...gates, amount: num, amountMode: z.enum(["fixed", "proficiency"]).optional(),
    damageTypes: list(damage).optional(), requiresArmorCategory: z.enum(["Light armor", "Medium armor", "Heavy armor"]).nullish() }),
  obj({ type: z.literal("spellcasting_ability"), ...gates, ability, abilityOptions: list(ability).optional() }),
  obj({ type: z.literal("spell_list_access"), ...gates, classNames: list(name), spellNames: list(name).optional() }),
  obj({ type: z.literal("saving_throws"), ...gates, values: list(z.enum(["Strength", "Dexterity", "Constitution", "Intelligence", "Wisdom", "Charisma"])) }),
  obj({ type: z.literal("uses"), ...gates, uses }),
  obj({ type: z.literal("subclass_unlock"), ...gates }),
])
const effect = obj({
  kind: z.enum(["heal_self", "heal_from_pool", "grant_temp_hp", "grant_inspiration", "class_resource", "standard_action", "movement_option", "cast_spell", "damage_reduction", "check_roll_modifier"]),
  healMode: z.enum(["fixed", "dice", "character_level", "proficiency", "ability_modifier", "hit_dice"]).nullish(),
  healAmount: num.nullish(), healFixed: num.nullish(), healDiceCount: count.nullish(), healDieType: die.nullish(), healAbility: shortAbility.nullish(),
  healMinimum: num.nullish(), healFlatBonus: num.nullish(), healLevelMultiplier: count.nullish(),
  healProficiencyMultiplier: count.nullish(), healTarget: z.enum(["self", "choose_ally"]).nullish(),
  tempHpTrigger: z.enum(["passive", "on_kill", "on_action", "bonus_action"]).nullish(),
  classResourceKey: resourceKey.nullish(), classResourceChange: z.enum(["increase", "reduce", "reset"]).nullish(), classResourceAmount: count.nullish(),
  resourceRefreshOnInitiative: flag.optional(), resourceRefreshOnCriticalHit: flag.optional(), resourceRefreshCap: count.nullish(),
  resourceRefreshOnRest: z.enum(["short_rest", "long_rest", "short_or_long_rest"]).nullish(),
  resourceRefreshFormula: z.enum(["half_level", "half_level_down", "full"]).nullish(), resourceRefreshOncePerLongRest: flag.optional(),
  spellSlotMaxLevel: count.max(9).nullish(), spellSlotMinLevel: count.max(9).nullish(), restoreFromSpellSlot: flag.optional(),
  standardActionStudy: flag.optional(), standardActionSearch: flag.optional(), moveWithoutOpportunityAttacks: flag.optional(),
  movementTeleport: flag.optional(), moveDistanceFixed: count.nullish(), moveDistanceMultiplier: count.nullish(),
  moveDistanceMode: z.enum(["fixed", "multiplier", "speed"]).nullish(),
  castSpellLevel: count.max(9).nullish(), castSpellName: name.nullish(), castSpellListClasses: list(name).optional(),
  castSpellWithoutSlot: flag.optional(), castSpellRitual: flag.optional(),
  damageTypes: list(damage).optional(), mitigation: z.enum(["resistance", "immunity", "reduction"]).nullish(), reductionAmount: num.nullish(),
  checkRollMode: z.enum(["bonus", "advantage", "disadvantage", "replace_failure"]).nullish(),
  checkCategory: z.enum(["ability", "skill", "attack", "spell_attack", "save", "death_save", "spell_save_dc", "initiative", "other"]).nullish(),
  checkAbility: shortAbility.nullish(), checkSkills: list(z.enum(SKILL_NAMES)).optional(), bonusAmount: num.nullish(),
  unlocksAtClassLevel: level.nullish(), limitations: list(limitation).optional(),
})
const activation = optional({
  action: flag, bonusAction: flag, reaction: flag, noEconomyCost: flag, oncePerTurn: flag,
  onInitiative: flag, onDropToZeroHp: flag, onFailedSave: flag, onSuccessfulSave: flag, firstUseNoAction: flag,
  firstUseNoActionFromLevel: level.nullable(), spendClassResourceKey: resourceKey.nullable(),
  spendClassResourceAmount: count.nullable(), spendHitDice: count.nullable(), spendHitPoints: count.nullable(),
  usesExistingClassFeature: flag, existingClassFeatureName: name.nullable(), alsoActivateFeatureNames: list(name),
  requirements: list(z.union([
    obj({kind: z.enum(["drop_to_zero_hp", "while_raging", "on_hit", "on_attack", "on_cast_spell", "on_crit"])}),
    obj({kind: z.literal("while_condition"), condition}), obj({kind: z.enum(["make_saving_throw", "fail_saving_throw"]), ability: shortAbility.nullish()}),
  ])), effects: list(effect),
})
const instance = obj({
  catalogRefId: catalogRef, characteristics: list(characteristic).optional(), activation: activation.nullish(), effects: list(effect).optional(),
})
const links = { modifierRefs: list(catalogRef), linkedModifiers: list(instance) }
const choices = obj({
  category: name, count, options: list(obj({
    name, repeatable: flag.nullish(), level_requirement: level.nullish(), resourceCost: count.nullish(),
    modifierRefs: links.modifierRefs.optional(), linkedModifiers: links.linkedModifiers.optional(),
  })),
  choiceCountByLevel: atLevel.optional(), resourceKey: resourceKey.nullish(),
  optionsSource: z.enum(["known_discipline_talents", "fusion_talents", "class_talents", "class_disciplines", "class_knacks", "class_upgrades", "class_bomb_formulas", "class_discoveries"]).nullish(),
  applyTo: z.enum(["self", "companion"]).optional(), applyToCompanionFeature: name.nullish(),
  swappableOnRest: flag.optional(), swappableOnLevelUp: flag.optional(), swapRestType: z.enum(["short", "long"]).nullish(),
})
const augments = obj({
  resourceKey, allowMultiple: flag, augments: list(obj({
    name, resourceKey, cost: optional({fixed: count.nullable(), min: count, max: count.nullable(), scalesPerPoint: flag})
      .refine(v => v.fixed != null || (v.min != null && (v.max == null || v.max >= v.min)), "Expected a fixed or ranged augment cost"),
  })),
})
const abilityTerm = "(?:str(?:ength)?|dex(?:terity)?|con(?:stitution)?|int(?:elligence)?|wis(?:dom)?|cha(?:risma)?)"
// SRD rows include both single abilities and paired names such as "Strength and Charisma".
const castingAbility = z.string().max(50).regex(new RegExp(`^${abilityTerm}(?: (?:or|and) ${abilityTerm})?$`, "i"))
const spellCosts = z.record(z.string().regex(/^[0-9]$/), count)
const distinctLevels = <T extends {level: number}>(rows: T[]) => new Set(rows.map(row => row.level)).size === rows.length
const spellcasting = obj({
  ability: castingAbility,
  type: z.enum(["prepared", "pact"]).optional(),
  caster_progression: z.enum(["full", "half", "third", "pact"]).optional(),
  cantrips: count.optional(), spells_known: count.optional(), prepared: flag.optional(),
  spellbook: flag.optional(), pact_magic: flag.optional(), starts_at: level.optional(),
  progression: list(obj({level, cantrips: count, prepared: count, max_spell_level: count.max(9)}))
    .max(20).refine(distinctLevels, "Repeated casting level").optional(),
  explicit_slot_progression: list(obj({level, slots: list(count).max(9)}))
    .max(20).refine(distinctLevels, "Repeated slot level").nullish(),
  point_pool: obj({
    resource_key: resourceKey, cost_by_level: spellCosts, base_cost_cap_resource_key: resourceKey.optional(),
    metamagic_cost_cap: z.literal("proficiency_bonus").optional(), replaces_spell_slots: flag,
  }).nullish(),
  hit_point_cost_by_level: spellCosts.nullish(),
})
const newToggles = list(obj({key: resourceKey, name, grantingFeature: name}))
  .refine(rows => new Set(rows.map(row => row.key)).size === rows.length, "Repeated sheet toggle key")
const classDc = obj({save_dc_ability: z.string().regex(new RegExp(`^${abilityTerm}$`, "i")),
  label: name.nullish(), dc_formula: z.literal("8_plus_prof_plus_ability_mod").optional()})
export const wiringSchemas = {
  class: optional({spellcasting, special_ability: classDc, new_toggles: newToggles}),
  subclass: optional({spellcasting, new_toggles: newToggles}),
  feature: optional({ ...links, choices, isChoice: flag, limitedUses: uses, activation, psionic_augments: augments,
    duration: z.enum(["1_round", "until_ended", "until_end_next_turn", "until_next_day", "1_minute", "10_minutes"]),
    sheetDisplay: optional({ abilitiesActions: flag, combatActions: flag, featuresTab: flag, restDialogues: flag }) }),
  resource: optional({ uses }),
  ability: optional({ ...links, characteristics: list(characteristic), choices, isChoice: flag, specialization_choices: choices, uses, psionic_augments: augments }),
  spell: optional({ ...links, psionic_augments: augments }),
}
