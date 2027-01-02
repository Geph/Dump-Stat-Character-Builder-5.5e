import { isTransferDocument } from "@/lib/import/transfer-client"
import { parseFoundryInput } from "@/lib/import/parse-foundry-dnd5e"
import { parseImportContentJsonDetailed } from "@/lib/import/parse-import-content-json"
import { repairLlmJsonText, stripLlmJsonText } from "@/lib/import/strip-llm-json"
import { reviewExtractVersions, resolveExtractVersions, type ExtractVersionReview } from "@/lib/import/incoming-extract-versions"

export type JsonSource = { name: string; text: string }

/** Keep Foundry documents together so their UUID references resolve across files. */
export function readJsonBatch(sources: JsonSource[]):
  | { kind: "transfer"; documents: unknown[] }
  | { kind: "versions"; review: ExtractVersionReview }
  | { kind: "extract"; text: string } {
  const documents: unknown[] = []
  const extracts: ExtractVersionReview["files"] = []
  const formats = new Set<"transfer" | "foundry" | "extract">()

  for (const source of sources) {
    let parsed: unknown
    try {
      const text = stripLlmJsonText(source.text)
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = JSON.parse(repairLlmJsonText(text))
      }
    } catch {
      // NeDB packs contain one JSON document per line. Validate every line before combining files.
      try {
        const lines = source.text.trim().split(/\r?\n/).filter((line) => line.trim() && line.trim() !== "{}")
        if (lines.length < 2 && !source.name.toLowerCase().endsWith(".db")) throw new Error()
        parsed = lines.map((line) => JSON.parse(line))
      } catch {
        throw new Error(`${source.name} contains invalid JSON. Check the file or paste the complete JSON.`)
      }
    }
    const entries = Array.isArray(parsed) ? parsed : [parsed]
    if (!entries.length) throw new Error(`${source.name} is empty.`)
    for (const [index, entry] of entries.entries()) {
      if (isTransferDocument(entry)) {
        formats.add("transfer")
      } else {
        const raw = JSON.stringify(entry)
        const foundry = parseFoundryInput(raw)
        if (foundry.kind === "manifest") {
          if (sources.length === 1 && entries.length === 1) return { kind: "extract", text: raw }
          throw new Error(`${source.name} is a Foundry manifest. Choose its exported documents instead.`)
        }
        if (foundry.kind !== "not_foundry") {
          formats.add("foundry")
        } else {
          const result = parseImportContentJsonDetailed(raw)
          if (!result.ok) throw new Error(`${source.name}: ${result.error}`)
          const filename = entries.length > 1 ? `${source.name} (entry ${index + 1})` : source.name
          extracts.push({filename, document: entry})
          formats.add("extract")
        }
      }
      documents.push(entry)
    }
  }
  if (!documents.length) throw new Error("Choose a JSON file or paste JSON first.")
  if (formats.size > 1) {
    throw new Error("Review each format separately. Dump Stat exports and wiring packs can go together. Submit Foundry documents or extracted JSON in their own batch.")
  }
  if (formats.has("transfer")) return { kind: "transfer", documents }
  if (formats.has("extract")) {
    const review = reviewExtractVersions(extracts)
    if (review.conflicts.length) return {kind: "versions", review}
    if (review.groups.length) return {kind: "extract", text: resolveExtractVersions(review, {})}
  }
  return { kind: "extract", text: JSON.stringify(documents.length === 1 ? documents[0] : documents) }
}
