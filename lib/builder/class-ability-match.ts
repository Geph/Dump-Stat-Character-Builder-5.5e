/** Match custom-ability class attachment after persist (name or class UUID). */
import type { CustomAbility } from "@/lib/types"
import { abilityAttachmentType, abilityPublisherKey, normalizeAbilityKey } from "@/lib/compendium/custom-ability-identity"

export type ClassAbilityMatchTarget = {
  classNames: string[]
  classIds?: string[]
  subclassId?: string | null
  subclassName?: string | null
  /** Publisher of the feature whose options are being resolved. */
  source?: string | null
}

export function classLabelMatches(value: string, targets: ClassAbilityMatchTarget): boolean {
  const key = normalizeAbilityKey(value)
  if (!key) return false
  if ((targets.classIds ?? []).some((id) => normalizeAbilityKey(id) === key)) return true
  return targets.classNames.some(name => normalizeAbilityKey(name) === key)
}

export function customAbilityMatchesClass(
  ability: {
    attached_to_type?: string | null
    attached_to_id?: string | null
    eligible_classes?: string[] | null
    source?: string | null
    source_name?: string | null
    parent_class_name?: string | null
  },
  targets: ClassAbilityMatchTarget,
  options?: { subclassName?: string | null; includeUnassigned?: boolean },
): boolean {
  const eligible = ability.eligible_classes ?? []
  if (eligible.some((name) => classLabelMatches(name, targets))) return true

  const type = abilityAttachmentType(ability.attached_to_type)
  const attachedId = ability.attached_to_id?.trim() ?? ""

  if (type === "class" && attachedId) {
    return classLabelMatches(attachedId, targets)
  }

  if (type === "subclass" && attachedId) {
    if (targets.subclassId && attachedId === targets.subclassId) return true
    const subclassKey = (options?.subclassName ?? targets.subclassName)?.trim()
    if (!subclassKey) return false
    const attachKey = normalizeAbilityKey(attachedId)
    const sub = normalizeAbilityKey(subclassKey)
    return attachKey === sub
  }

  if (ability.source?.trim() && classLabelMatches(ability.source, targets)) return true
  if (ability.source_name?.trim() && classLabelMatches(ability.source_name, targets)) return true
  if (ability.parent_class_name?.trim() && classLabelMatches(ability.parent_class_name, targets)) {
    return true
  }

  const subclassKey = (options?.subclassName ?? targets.subclassName)?.trim()
  if (subclassKey && ability.source?.trim()) {
    if (normalizeAbilityKey(ability.source) === normalizeAbilityKey(subclassKey)) return true
  }

  // Unassigned formula/discovery libraries should still appear on the class picker.
  if (!type || !attachedId) {
    return Boolean(options?.includeUnassigned) || targets.classNames.length === 0
  }
  return false
}

/** Disambiguate already name-matched candidates, including surface-specific legacy spellings. */
export function preferredAbilityCandidate(
  candidates: readonly CustomAbility[], scopes: readonly ClassAbilityMatchTarget[],
  role?: CustomAbility["ability_role"],
): CustomAbility | undefined {
  if (role) {
    const typed = candidates.filter(row => row.ability_role === role)
    candidates = typed.length ? typed : candidates.filter(row => !row.ability_role)
  }
  if (scopes.length) {
    const owned = candidates.filter(row => scopes.some(scope => customAbilityMatchesClass(row, scope)))
    candidates = owned.length ? owned : candidates.filter(row =>
      !row.attached_to_id && !row.eligible_classes?.length)
    // An over-broad eligible_classes list can survive an old name-only merge.
    // A direct subclass or class attachment is stronger evidence than that list.
    const directlyAttached = (type: "class" | "subclass") => candidates.filter(row =>
      abilityAttachmentType(row.attached_to_type) === type && row.attached_to_id &&
      scopes.some(scope => customAbilityMatchesClass({...row, eligible_classes: []}, scope)))
    const directSubclass = directlyAttached("subclass")
    const directClass = directlyAttached("class")
    if (directSubclass.length) candidates = directSubclass
    else if (directClass.length) candidates = directClass
    const fromSource = candidates.filter(row => scopes.some(scope =>
      scope.source && abilityPublisherKey(scope.source) === abilityPublisherKey(row.source)))
    if (fromSource.length) candidates = fromSource
  }
  return candidates.length === 1 ? candidates[0] : undefined
}
