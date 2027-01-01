import { describe, expect, it } from "vitest"
import { getSpellSlotTable, resolveEffectiveClassSpellcasting } from "@/lib/compendium/spell-slots"
import { collectImportModifierReview, collectUnmatchedModifierFeatures } from "@/lib/import/import-modifier-previews"
import { applyImportEnrichmentPresets } from "@/lib/import/enrichment-presets/apply"
import { loadMageHandPressPack } from "@/lib/seed-packs/mage-hand-press/load"
import type { DndClass, Subclass } from "@/lib/types"

const content = loadMageHandPressPack().files

describe("Mage Hand Press subclass casting", () => {
  it("shows Arcane Strike as an attack substitution without adding a spell", () => {
    const subclass = content.flatMap(file => file.subclasses ?? []).find(entry => entry.name === "Mage Brand")!
    const strike = subclass.features.find(feature => feature.name === "Arcane Strike")!
    const bare = { ...strike, activation: undefined, sheetDisplay: undefined }
    const imported = applyImportEnrichmentPresets({ subclasses: [{ ...subclass, features: [bare] }] })
    for (const feature of [strike, imported.subclasses![0].features[0]]) {
      expect(feature).toMatchObject({
        activation: { action: true, usesExistingClassFeature: true, existingClassFeatureName: "Extra Attack" },
        sheetDisplay: { combatActions: true },
      })
      expect(feature.linkedModifiers?.flatMap(mod => mod.characteristics ?? []).some(c => c.type === "spells_known")).toBeFalsy()
    }
  })

  it("recognizes Bishop slots on the subclass without granting the recommended examples", () => {
    const file = content.find(file => file.classes?.some(entry => entry.name === "Warmage"))!
    const cls = file.classes![0] as unknown as DndClass
    const bishop = file.subclasses!.find(entry => entry.name === "House of Bishops")!
    const effective = resolveEffectiveClassSpellcasting({ class: cls, subclass: bishop as unknown as Subclass })
    expect(effective).toMatchObject({ ability: "Intelligence", caster_progression: "third", prepared: true })
    expect(getSpellSlotTable(cls.name, 7, effective)?.slotsByLevel.slice(0, 2)).toEqual([4, 2])
    const feature = bishop.features.find(entry => entry.name === "Spellcasting")!
    expect(feature.linkedModifiers?.flatMap(mod => mod.characteristics ?? []).some(c => c.type === "spells_known")).toBeFalsy()
    const isolated = { subclasses: [{ ...bishop, features: [feature] }] }
    expect(collectImportModifierReview(isolated)[0]).toMatchObject({ status: "structural", note: expect.stringContaining("subclass spellcasting") })
    expect(collectUnmatchedModifierFeatures(isolated)).toEqual([])
    const missingConfiguration = { subclasses: [{ ...bishop, spellcasting: null, features: [feature] }] }
    expect(collectImportModifierReview(missingConfiguration)[0].status).toBe("unwired")
    expect(collectUnmatchedModifierFeatures(missingConfiguration)).toHaveLength(1)
  })
})
