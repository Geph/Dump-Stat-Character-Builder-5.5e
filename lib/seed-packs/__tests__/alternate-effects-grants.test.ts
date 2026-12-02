import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vitest"
import { parseAlternateEffectsCostRows } from "@/lib/import/parse-alternate-effects-table"
import type { LinkedModifierInstance } from "@/lib/compendium/linked-modifiers"

it.each([
  "kibbles-tasty/kibbles-inventor-class",
  "kibbles-tasty/kibbles-psionics-custom",
  "mage-hand-press/magehandpress-alchemist-class",
  "mage-hand-press/magehandpress-captain-class",
  "mage-hand-press/magehandpress-warmage-class",
])("keeps the default Alternate Effects grants and costs consistent with %s", (file) => {
  const raw = readFileSync(join(process.cwd(), "lib/seed-packs", file + ".json"), "utf8")
  const pack: { abilities: { name: string; description: string; linkedModifiers?: LinkedModifierInstance[] }[] } = JSON.parse(raw)
  for (const ability of pack.abilities) {
    const key = ability.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")
    const grants = (ability.linkedModifiers ?? []).flatMap((instance) => instance.characteristics ?? [])
      .filter((char) => char.id === `mod_import_ability_${key}_alt_effects`)
      .flatMap((char) => char.type === "spells_known" ? char.spells ?? [] : [])
    const costs = parseAlternateEffectsCostRows(ability.description)
    const expected = costs.flatMap((row) => row.spellNames.map((name) =>
      [`import_spell_name:${name}`, "psi_points", row.pointCost],
    ))
    expect(grants.map((grant) => [grant.spellId, grant.castCost?.resourceKey, grant.castCost?.amount]), ability.name)
      .toEqual(expected)
  }
})
