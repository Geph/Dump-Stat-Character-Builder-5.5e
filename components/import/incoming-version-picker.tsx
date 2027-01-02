import type { ExtractVersionReview } from "@/lib/import/incoming-extract-versions"

export function IncomingVersionPicker({review, choices, onChoose, onContinue, onBack}: {
  review: ExtractVersionReview
  choices: Record<string, string>
  onChoose: (key: string, value: string) => void
  onContinue: () => void
  onBack: () => void
}) {
  const ready = review.conflicts.every(group => Boolean(choices[group.key]))
  return (
    <>
      <h2 className="text-xl font-semibold">Choose incoming versions</h2>
      <p className="text-muted-foreground">These files supply different settings for the same entry. Choose which version to bring into review. Compatible chapter fragments are included.</p>
      {review.conflicts.map(group => (
        <fieldset key={group.key} className="min-w-0 rounded-xl border border-border px-4 pb-3">
          <legend className="px-1 font-semibold">{group.name}</legend>
          <p className="text-sm text-muted-foreground">{group.section.replaceAll("_", " ")} · Different fields include {group.fields.join(", ")}</p>
          {group.versions.map((version, i) => (
            <div key={version.id}>
              <label className="flex min-h-11 cursor-pointer items-center gap-2">
                <input type="radio" name={group.key} checked={choices[group.key] === version.id} onChange={() => onChoose(group.key, version.id)} />
                <span className="break-all">{version.file}{group.versions.some((v, j) => i !== j && v.file === version.file) ? ` · version ${i + 1}` : ""}</span>
              </label>
              <details className="ml-5 text-sm">
                <summary className="cursor-pointer py-2">Compare fields from {version.file}</summary>
                <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded bg-muted p-3">{JSON.stringify(
                  Object.fromEntries(group.fields.map(field => [field, version.row[field] ?? null])), null, 2,
                )}</pre>
              </details>
            </div>
          ))}
        </fieldset>
      ))}
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={!ready} onClick={onContinue} className="min-h-11 rounded-xl bg-primary px-5 font-semibold text-primary-foreground disabled:opacity-50">Continue to import review</button>
        <button type="button" onClick={onBack} className="min-h-11 rounded-xl border border-border px-4">Change input</button>
      </div>
    </>
  )
}
