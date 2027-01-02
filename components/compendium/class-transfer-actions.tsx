"use client"

import { useState } from "react"
import { downloadJsonFile } from "@/lib/character/character-export-format"
import { exportClassContent, exportClassWiring } from "@/lib/import/transfer-client"

const button = "min-h-11 rounded-lg border border-white/30 px-3 py-2 font-semibold text-white hover:bg-white/10 disabled:opacity-60"

export function ClassTransferActions({classId, name}: {classId: string; name: string}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [version, setVersion] = useState("")
  const [review, setReview] = useState<Awaited<ReturnType<typeof exportClassWiring>> | null>(null)
  const fileName = name.replace(/[^\p{L}\p{N}-]+/gu, "-").toLowerCase()
  async function prepare(kind: "content" | "wiring") {
    setBusy(true)
    setError("")
    try {
      if (kind === "wiring") {
        setReview(await exportClassWiring(classId, version))
      } else {
        downloadJsonFile(await exportClassContent(classId), `${fileName}-class.json`)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not export this class.")
    } finally {
      setBusy(false)
    }
  }
  return <div className="mb-4 space-y-2">
    <button type="button" disabled={busy} onClick={() => void prepare("content")} className={button}>
      Export class with dependencies
    </button>
    <p className="text-sm text-white/75">Includes the class text and its linked compendium entries.</p>
    <details className="rounded-lg border border-white/20 px-3">
      <summary className="min-h-11 cursor-pointer py-2.5 font-semibold">Export wiring pack</summary>
      <div className="space-y-3 pb-3">
        <p>Share this class’s mechanics with someone who has the same source in their compendium.</p>
        <label className="block">Book version (optional)
          <input value={version} maxLength={32} disabled={busy} onChange={event => {setVersion(event.target.value); setReview(null)}}
            className="mt-1 block min-h-11 w-full rounded-lg border border-white/30 bg-transparent px-3" />
        </label>
        {review ? <>
          <p role="status">{review.pack.targets.length} entries with shareable wiring.</p>
          {review.omissions.length > 0 && <details><summary className="min-h-11 cursor-pointer py-2">
            Omitted settings ({review.omissions.length})
          </summary><ul className="max-h-44 list-disc overflow-y-auto pl-5">
            {review.omissions.map((field, index) => <li key={index}>{field}</li>)}
          </ul></details>}
          <button type="button" className={button} onClick={() => downloadJsonFile(review.pack, `${fileName}-wiring.json`)}>
            Download wiring pack
          </button>
        </> : <button type="button" disabled={busy} className={button} onClick={() => void prepare("wiring")}>
          Preview wiring export
        </button>}
      </div>
    </details>
    {error && <p role="alert">{error}</p>}
  </div>
}
