import { describe, expect, it } from "vitest"
import {
  buildWeaponMasteryDescriptionsLookup,
  describeWeaponMastery,
  weaponMasteryCatalogEntriesFromAbilities,
  weaponMasteryPropertyNames,
} from "@/lib/compendium/weapon-mastery"
import { getWeaponMastery } from "@/lib/compendium/combat-stats"
import { loadMageHandPressPack } from "@/lib/seed-packs/mage-hand-press/load"
import {
  buildDefaultWeaponMasteryOptions,
  WEAPON_MASTERY_PROPERTIES_CATALOG_ID,
} from "@/lib/compendium/system-option-catalogs"
import type { CustomAbility, Equipment } from "@/lib/types"

describe("weapon mastery", () => {
  it("describes standard mastery properties case-insensitively", () => {
    expect(describeWeaponMastery("Topple")).toMatch(/Prone/)
    expect(describeWeaponMastery("graze")).toMatch(/misses/)
    expect(describeWeaponMastery("Mounted")).toMatch(/Bonus Action/)
  })

  it("returns null for unknown homebrew masteries without catalog", () => {
    expect(describeWeaponMastery("Explode")).toBeNull()
  })

  it("resolves descriptions from the system catalog when provided", () => {
    const catalogEntries = buildDefaultWeaponMasteryOptions()
    expect(describeWeaponMastery("Topple", catalogEntries)).toMatch(/Prone/)
    expect(describeWeaponMastery("Explode", catalogEntries)).toBeNull()
  })

  it("prefers catalog text over built-in fallback for matching names", () => {
    const catalogEntries = buildDefaultWeaponMasteryOptions().map((entry) =>
      entry.name === "Vex"
        ? { ...entry, description: "<p>Homebrew Vex rules from the catalog.</p>" }
        : entry,
    )
    expect(describeWeaponMastery("Vex", catalogEntries)).toBe("Homebrew Vex rules from the catalog.")
  })

  it("falls back to SRD defaults when catalog entry is missing", () => {
    expect(describeWeaponMastery("Sap", [])).toMatch(/Disadvantage/)
  })

  it("unions catalog property names with the fixed eight SRD names", () => {
    const catalogEntries = [
      ...buildDefaultWeaponMasteryOptions(),
      {
        id: "cat_weapon_mastery_homebrew",
        name: "Explode",
        group: "Mastery Properties",
        summary: "On hit, boom",
        description: "<p>On hit, boom.</p>",
        characteristics: [],
        activation: null,
      },
    ]
    expect(weaponMasteryPropertyNames(catalogEntries)).toEqual(
      expect.arrayContaining(["Cleave", "Explode", "Vex"]),
    )
    expect(weaponMasteryPropertyNames(catalogEntries)).toHaveLength(9)
  })

  it("exposes imported weapon-mastery abilities as catalog entries", () => {
    const entries = weaponMasteryCatalogEntriesFromAbilities([
      {
        id: "explode",
        name: "Explode",
        description: "<p>Replace one attack with a projectile explosion.</p>",
        ability_role: "weapon_mastery",
      } as unknown as CustomAbility,
    ])
    expect(describeWeaponMastery("Explode", entries)).toMatch(/projectile explosion/)
    expect(weaponMasteryPropertyNames(entries)).toContain("Explode")
  })

  it("builds a lookup map from catalog entries with fallback defaults", () => {
    const lookup = buildWeaponMasteryDescriptionsLookup(buildDefaultWeaponMasteryOptions())
    expect(lookup.Cleave).toMatch(/second creature/)
    expect(lookup.Explode).toBeUndefined()
  })

  it("prefers the owning class's Shift and falls back to the compendium reference regardless of seed order", () => {
    const variants = loadMageHandPressPack().files.flatMap(file => (file.abilities ?? [])
      .filter(row => row.name === "Shift")
      .map(row => ({
        id: row.source_name ?? "generic", name: row.name, description: row.description, source: row.source,
        ability_role: row.ability_role, eligible_classes: row.eligible_classes,
        attached_to_type: row.source_type === "class" ? "class" : null, attached_to_id: row.source_name,
      }) as CustomAbility))
    expect(variants).toHaveLength(3)
    const dancer = {classNames: ["Dancer"], source: "Mage Hand Press"}
    const craftsman = {classNames: ["Craftsman"], source: "Mage Hand Press"}
    for (const rows of [variants, [...variants].reverse()]) {
      const reference = (scopes: typeof dancer[]) => weaponMasteryCatalogEntriesFromAbilities(rows, scopes)[0]
      expect(reference([dancer]).description).toBe(variants.find(row => row.id === "Dancer")!.description)
      expect(reference([craftsman]).description).toBe(variants.find(row => row.id === "Craftsman")!.description)
      for (const scopes of [[], [{classNames: ["Wizard"], source: "SRD"}], [dancer, craftsman]]) {
        expect(reference(scopes).id).toBe("cat_weapon_mastery_generic")
      }
      const loneDancer = rows.filter(row => row.id === "Dancer")
      expect(weaponMasteryCatalogEntriesFromAbilities(loneDancer, [craftsman])).toEqual([])
      expect(weaponMasteryCatalogEntriesFromAbilities(loneDancer)).toEqual([])
    }
  })

  it("seeds default catalog entries with stable ids and summaries", () => {
    const entries = buildDefaultWeaponMasteryOptions()
    expect(entries).toHaveLength(8)
    expect(entries[0]?.id).toBe("cat_weapon_mastery_0")
    expect(entries.find((entry) => entry.name === "Graze")?.summary).toMatch(/misses/)
  })

  it("uses the expected system catalog id", () => {
    expect(WEAPON_MASTERY_PROPERTIES_CATALOG_ID).toBe("00000000-0000-4000-8000-000000000004")
  })

  it("reads mastery from top-level equipment field", () => {
    const weapon = { mastery: "Sap" } as unknown as Equipment
    expect(getWeaponMastery(weapon)).toBe("Sap")
  })
})
