import { isStaticDeploy, withBasePath } from "@/lib/config/deploy-mode"
import { localTransferStore } from "@/lib/data/transfer-store-local"
import { buildPortableClassBundle, classExportTables } from "./portable-class"
import { runTransfer, type TransferPreview } from "./transfer-plan"
import { buildWiringPack, wiringTables } from "./wiring-pack"

export type { TransferPreview } from "./transfer-plan"

export function isTransferDocument(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(isTransferDocument)
  if (!value || typeof value !== "object" || !("type" in value)) return false
  return typeof value.type === "string" &&
    (value.type.startsWith("dnd-") || value.type.startsWith("dump-stat-"))
}

async function requestTransfer<T>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch(withBasePath("/api/import/transfer"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const details = await response.json().catch(() => null)
    throw new Error(details?.error ?? `Import service returned HTTP ${response.status}.`)
  }
  return response.json()
}

export async function previewTransfers(documents: unknown[], choices: Record<string, string> = {}, previousToken?: string): Promise<TransferPreview> {
  return isStaticDeploy() ? runTransfer(documents, choices, localTransferStore, undefined, previousToken)
    : requestTransfer({action: "preview", documents, choices, previousToken})
}

export async function applyTransfers(documents: unknown[], choices: Record<string, string>, token: string): Promise<{count: number}> {
  return isStaticDeploy() ? runTransfer(documents, choices, localTransferStore, token)
    : requestTransfer({action: "apply", documents, choices, token})
}

export async function exportClassContent(classId: string) {
  if (!isStaticDeploy()) return requestTransfer<ReturnType<typeof buildPortableClassBundle>>({action: "export", classId})
  const library = await localTransferStore.read([...classExportTables])
  return buildPortableClassBundle(classId, library)
}

export async function exportClassWiring(classId: string, bookVersion?: string) {
  if (!isStaticDeploy()) return requestTransfer<ReturnType<typeof buildWiringPack>>({action: "export-wiring", classId, bookVersion})
  return buildWiringPack(classId, await localTransferStore.read([...wiringTables]), bookVersion)
}
