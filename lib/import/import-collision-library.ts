import type { CompendiumTable } from "@/lib/db/tables"
import { abilityAttachmentType } from "@/lib/compendium/custom-ability-identity"
import { importCollisionKinds, type ImportCollisionKind } from "./import-collisions"
import type { ImportContent } from "./content-schema"

export type CollisionLibraryRow = {name: string; source?: string | null} & Record<string, unknown>
const tables: Record<ImportCollisionKind, CompendiumTable> = {
  class: "classes", feat: "feats", species: "species", spell: "spells",
  background: "backgrounds", ability: "custom_abilities", language: "languages",
}
const ownerTables = {class: "classes", subclass: "subclasses", species: "species", background: "backgrounds",
  feat: "feats", item: "equipment", spell: "spells", ability: "custom_abilities"} as const

/** Fetch owner metadata once so raw owner names can be compared with stored IDs. */
export async function loadImportCollisionLibrary(
  content: ImportContent | undefined,
  read: (table: CompendiumTable) => Promise<CollisionLibraryRow[]>,
) {
  const kinds = importCollisionKinds(content)
  const needed = new Set(kinds.map(kind => tables[kind]))
  for (const row of content?.abilities ?? []) {
    const type = abilityAttachmentType(row.attached_to_type ?? row.source_type)
    if (!Object.hasOwn(ownerTables, type)) continue
    needed.add(ownerTables[type as keyof typeof ownerTables])
    if (type === "subclass") needed.add("classes")
  }
  const loaded = new Map(await Promise.all([...needed].map(async table => [table, await read(table)] as const)))
  const byKind: Partial<Record<ImportCollisionKind, CollisionLibraryRow[]>> = {}
  for (const kind of kinds) byKind[kind] = loaded.get(tables[kind])
  return {...byKind, abilityOwners: {
    classes: loaded.get("classes") ?? [], subclasses: loaded.get("subclasses") ?? [],
    species: loaded.get("species") ?? [], backgrounds: loaded.get("backgrounds") ?? [], feats: loaded.get("feats") ?? [],
    equipment: loaded.get("equipment"), spells: loaded.get("spells"), abilities: loaded.get("custom_abilities"),
  }}
}
