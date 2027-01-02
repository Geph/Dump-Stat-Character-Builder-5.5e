import { requireMutationAuth } from "@/lib/api/require-mutation-auth"
import { hostedTransferStore } from "@/lib/db/transfer-store"
import { getDatabaseConfigError } from "@/lib/db/config"
import { buildPortableClassBundle, classExportTables } from "@/lib/import/portable-class"
import { runTransfer, STALE_PREVIEW } from "@/lib/import/transfer-plan"
import { buildWiringPack, wiringTables } from "@/lib/import/wiring-pack"
import { NextResponse } from "next/server"

export const runtime = "nodejs"

export async function POST(request: Request) {
  const denied = requireMutationAuth(request)
  if (denied) return denied
  const configError = getDatabaseConfigError()
  if (configError) return NextResponse.json({error: configError}, {status: 503})
  try {
    const body = await request.json()
    if (body.action === "export-wiring" && typeof body.classId === "string") {
      if (body.bookVersion != null && typeof body.bookVersion !== "string") {
        return NextResponse.json({error: "Invalid book version."}, {status: 400})
      }
      return NextResponse.json(buildWiringPack(body.classId, await hostedTransferStore.read([...wiringTables]), body.bookVersion))
    }
    if (body.action === "export" && typeof body.classId === "string") {
      const library = await hostedTransferStore.read([...classExportTables])
      return NextResponse.json(buildPortableClassBundle(body.classId, library))
    }
    if (!["preview", "apply"].includes(body.action) || !Array.isArray(body.documents) ||
        (body.action === "apply" && typeof body.token !== "string") ||
        (body.previousToken !== undefined && typeof body.previousToken !== "string")) {
      return NextResponse.json({error: "Invalid import request."}, {status: 400})
    }
    const choices = body.choices ?? {}
    if (typeof choices !== "object" || Array.isArray(choices) || !Object.values(choices).every(v => typeof v === "string")) {
      return NextResponse.json({error: "Invalid import selections."}, {status: 400})
    }
    const result = await runTransfer(body.documents, choices, hostedTransferStore,
      body.action === "apply" ? body.token : undefined, body.previousToken)
    return NextResponse.json(result)
  } catch (error) {
    if (error instanceof Error && ("query" in error || "code" in error)) {
      return NextResponse.json({error: "The database could not complete this transfer. Refresh the preview and retry."}, {status: 503})
    }
    const message = error instanceof Error ? error.message : "Import failed."
    return NextResponse.json({error: message}, {status: message === STALE_PREVIEW ? 409 : 400})
  }
}
