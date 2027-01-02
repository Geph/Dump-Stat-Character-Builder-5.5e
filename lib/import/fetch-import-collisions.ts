import { listCompendiumNames } from "@/lib/db/repository"
import {
  buildImportCollisions,
  type ImportCollision,
} from "@/lib/import/import-collisions"
import type { ImportContent } from "@/lib/import/content-schema"

import { loadImportCollisionLibrary } from "./import-collision-library"

/** Load compendium names for import collision detection. */
export async function fetchExistingForImportCollisions(content?: ImportContent) {
  return loadImportCollisionLibrary(content, listCompendiumNames)
}

export async function detectImportCollisions(content: ImportContent, materialSource = "Custom"): Promise<ImportCollision[]> {
  const existingByKind = await fetchExistingForImportCollisions(content)
  return buildImportCollisions(content, existingByKind, materialSource)
}

const COLLISION_CHECK_TIMEOUT_MS = 8_000

/** Collision detection with timeout — returns [] when MySQL is slow or unreachable. */
export async function detectImportCollisionsSafe(
  content: ImportContent, materialSource = "Custom",
): Promise<{ collisions: ImportCollision[]; warning?: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const collisions = await Promise.race([
      detectImportCollisions(content, materialSource),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Compendium collision check timed out")),
          COLLISION_CHECK_TIMEOUT_MS,
        )
      }),
    ])
    return { collisions }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Collision check failed"
    console.warn("Import collision check skipped:", message)
    return {
      collisions: [],
      warning:
        "Could not check your compendium for matching entries. Retry when the database is available.",
    }
  } finally {
    clearTimeout(timer)
  }
}
