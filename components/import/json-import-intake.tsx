"use client"

import { useRef, useState } from "react"
import { Upload } from "lucide-react"
import { applyTransfers, previewTransfers, type TransferPreview } from "@/lib/import/transfer-client"
import { invalidateBuilderCompendiumCache } from "@/lib/data/builder-compendium-cache"
import { readJsonBatch } from "./read-json-batch"
import { resolveExtractVersions, type ExtractVersionReview } from "@/lib/import/incoming-extract-versions"
import { STALE_PREVIEW } from "@/lib/import/transfer-plan"
import { IncomingVersionPicker } from "./incoming-version-picker"

type TransferBatch = { documents: unknown[]; preview: TransferPreview }
export type PreparedTransfer = (TransferBatch | {review: ExtractVersionReview}) & { label: string }

const statusLabels: Record<TransferPreview["entries"][number]["status"], string> = {
  add: "Ready to add",
  unchanged: "Already present",
  kept: "Keep existing",
  replace: "Update",
  conflict: "Choose how to import",
  unresolved: "Needs attention",
}

function ReviewRows({
  entries, choices, onChoose,
}: {
  entries: TransferPreview["entries"]
  choices: Record<string, string>
  onChoose: (key: string, value: string) => void
}) {
  return (
    <ul className="divide-y divide-border">
      {entries.map((entry) => (
        <li key={entry.key} className="py-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4">
            <span className="break-words font-semibold">{entry.name}</span>
            <span className="text-sm text-muted-foreground">{statusLabels[entry.status]}</span>
          </div>
          <p className="text-sm text-muted-foreground">{entry.table.replaceAll("_", " ")}{entry.message && ` · ${entry.message}`}</p>
          {Boolean(entry.details?.length) && (
            <details className="my-1">
              <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold">Compare wiring settings</summary>
              <dl className="space-y-2 rounded-lg bg-muted p-3 text-sm">
                {entry.details?.map(detail => <div key={detail.field}>
                  <dt className="font-semibold">{detail.field}</dt>
                  <dd className="break-words">In your library · {detail.existing}</dd>
                  <dd className="break-words">In this pack · {detail.incoming}</dd>
                </div>)}
              </dl>
            </details>
          )}
          {Boolean(entry.options?.length) && (
            <select
              aria-label={`Import choice for ${entry.name}`}
              value={choices[entry.key] ?? ""}
              onChange={(event) => onChoose(entry.key, event.target.value)}
              className="mt-2 min-h-11 max-w-full rounded-lg border border-border bg-background px-3"
            >
              <option value="">Select a choice</option>
              {entry.options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          )}
        </li>
      ))}
    </ul>
  )
}

export function JsonImportIntake({
  initialBatch, onReviewExtract, onBusyChange, onStart,
}: {
  initialBatch: PreparedTransfer | null
  onReviewExtract: (text: string) => Promise<void>
  onBusyChange: (busy: boolean) => void
  onStart: () => void
}) {
  const [files, setFiles] = useState<File[]>([])
  const [paste, setPaste] = useState("")
  const [batch, setBatch] = useState<TransferBatch | null>(initialBatch && "documents" in initialBatch ? initialBatch : null)
  const [versions, setVersions] = useState<ExtractVersionReview | null>(initialBatch && "review" in initialBatch ? initialBatch.review : null)
  const [batchLabel, setBatchLabel] = useState(initialBatch?.label ?? "")
  const [choices, setChoices] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const processing = useRef(false)
  const [error, setError] = useState("")
  const [result, setResult] = useState("")
  const fileInput = useRef<HTMLInputElement>(null)

  const run = async (task: () => Promise<void>) => {
    if (processing.current) return
    processing.current = true
    setBusy(true)
    onBusyChange(true)
    setError("")
    setResult("")
    try {
      await task()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The import could not be completed.")
    } finally {
      processing.current = false
      setBusy(false)
      onBusyChange(false)
    }
  }

  const addFiles = (incoming: File[]) => {
    if (processing.current || !incoming.length) return
    setResult("")
    setError("")
    setFiles((current) => [...current, ...incoming])
  }

  const previewInputs = () => run(async () => {
    onStart()
    const sources = await Promise.all(files.map(async (file) => ({ name: file.name, text: await file.text() })))
    if (paste.trim()) sources.push({ name: "Pasted JSON", text: paste })
    const parsed = readJsonBatch(sources)
    if (parsed.kind === "versions") {
      setChoices({})
      setVersions(parsed.review)
      return
    }
    if (parsed.kind === "extract") {
      await onReviewExtract(parsed.text)
      return
    }
    const preview = await previewTransfers(parsed.documents)
    setChoices({})
    setBatch({ documents: parsed.documents, preview })
    setBatchLabel(sources.map((source) => source.name).join(", "))
  })

  const refresh = async (documents: unknown[]) => {
    setChoices({})
    setBatch(null)
    const preview = await previewTransfers(documents, {})
    setBatch({documents, preview})
  }

  const choose = (key: string, value: string) => run(async () => {
    if (!batch) return
    const next = { ...choices }
    if (value) next[key] = value
    else delete next[key]
    try {
      const preview = await previewTransfers(batch.documents, next, batch.preview.token)
      setChoices(next)
      setBatch({ documents: batch.documents, preview })
    } catch (reason) {
      if (reason instanceof Error && reason.message === STALE_PREVIEW) await refresh(batch.documents)
      throw reason
    }
  })

  const apply = () => run(async () => {
    if (!batch?.preview.canApply) return
    try {
      const { count } = await applyTransfers(batch.documents, choices, batch.preview.token)
      invalidateBuilderCompendiumCache()
      setFiles([])
      setPaste("")
      setChoices({})
      setBatch(null)
      setResult(count ? `Applied ${count} ${count === 1 ? "change" : "changes"} to your compendium.` : "Your compendium is already up to date.")
    } catch (reason) {
      // Refresh even after a lost response. A successful earlier commit must preview as a no-op.
      await refresh(batch.documents)
      throw reason
    }
  })

  const attention = batch?.preview.entries.filter((entry) => entry.status === "unresolved" || entry.status === "conflict" || entry.options?.length) ?? []
  const automatic = batch?.preview.entries.filter((entry) => entry.status !== "unresolved" && entry.status !== "conflict" && !entry.options?.length) ?? []
  const summary = batch ? Object.entries(statusLabels).flatMap(([status, label]) => {
    const count = batch.preview.entries.filter((entry) => entry.status === status).length
    return count ? [`${count} ${label.toLowerCase()}`] : []
  }).join(" · ") : ""

  return (
    <fieldset disabled={busy} aria-busy={busy} className="min-w-0 space-y-4">
      {versions ? (
        <IncomingVersionPicker
          review={versions} choices={choices}
          onChoose={(key, value) => setChoices(current => ({...current, [key]: value}))}
          onContinue={() => run(async () => {
            await onReviewExtract(resolveExtractVersions(versions, choices))
            setVersions(null)
            setChoices({})
          })}
          onBack={() => { setVersions(null); setChoices({}); setError("") }}
        />
      ) : batch ? (
        <>
          <div>
            <h2 className="text-xl font-semibold">Review import</h2>
            <p className="break-words text-sm text-muted-foreground">{batchLabel}</p>
          </div>
          <p role="status" className="font-medium">{summary}</p>
          <ReviewRows entries={attention} choices={choices} onChoose={choose} />
          {automatic.length > 0 && (
            <details>
              <summary className="cursor-pointer py-2 font-semibold">View {automatic.length} matched or ready {automatic.length === 1 ? "entry" : "entries"}</summary>
              <ReviewRows entries={automatic} choices={choices} onChoose={choose} />
            </details>
          )}
          <div className="flex flex-wrap gap-3">
            <button type="button" disabled={!batch.preview.canApply} onClick={apply} className="min-h-11 rounded-xl bg-primary px-5 font-semibold text-primary-foreground disabled:opacity-50">Apply import</button>
            <button type="button" onClick={() => { setBatch(null); setChoices({}); setError("") }} className="min-h-11 rounded-xl border border-border px-4">Change input</button>
          </div>
        </>
      ) : (
        <>
          <h2 className="text-xl font-semibold">Drop files or paste JSON</h2>
          <p className="text-muted-foreground">Import a class with its supporting files, a wiring pack, or a Foundry export. Preview the changes before adding them to your compendium.</p>
          <input ref={fileInput} type="file" multiple accept=".json,.db,application/json" hidden onChange={(event) => { addFiles(Array.from(event.target.files ?? [])); event.target.value = "" }} />
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => { event.preventDefault(); addFiles(Array.from(event.dataTransfer.files)) }}
            className="flex min-h-20 w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-primary/55 bg-primary/5 px-4 font-semibold hover:bg-primary/10"
          >
            <Upload aria-hidden className="h-5 w-5" /> Choose files or drop them here
          </button>
          {files.length > 0 && (
            <ul className="divide-y divide-border">
              {files.map((file, i) => (
                <li key={`${file.name}-${i}`} className="flex items-center justify-between gap-3">
                  <span className="min-w-0 break-all">{file.name}</span>
                  <button type="button" aria-label={`Remove ${file.name}`} onClick={() => setFiles((current) => current.filter((_, index) => index !== i))} className="min-h-11 px-2 text-sm font-semibold text-primary">Remove</button>
                </li>
              ))}
            </ul>
          )}
          <label className="block font-semibold">
            Paste JSON
            <textarea value={paste} onChange={(event) => { setPaste(event.target.value); setResult(""); setError("") }} rows={4} className="mt-2 block w-full rounded-xl border border-border bg-background p-3 font-mono text-sm font-normal" />
          </label>
          <button type="button" disabled={!files.length && !paste.trim()} onClick={previewInputs} className="min-h-11 rounded-xl bg-primary px-5 font-semibold text-primary-foreground disabled:opacity-50">Preview import</button>
        </>
      )}
      {busy && <p role="status" className="text-sm text-muted-foreground">Processing import…</p>}
      {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
      {result && <p role="status" className="font-medium">{result}</p>}
    </fieldset>
  )
}
