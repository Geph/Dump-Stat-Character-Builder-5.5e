// These published titles (including the alternate print name) use the same
// conjunction as a prose list. Consume each complete title before separators.
const TITLES_OR_SEPARATORS =
  /\b(?:(?:detect|dispel|protection from) evil and good|detect good and evil|detect poison and disease|create food and water|guards and wards|purify food and drink|create or destroy water|locate animals or plants)\b|,|\s+(?:and|or)\s+/gi

type OrBehavior = "preserve" | "skip-choice" | "split"

function splitTitleGroup(list: string, orBehavior: OrBehavior): string[] {
  const titles: string[] = []
  let start = 0
  for (const match of list.matchAll(TITLES_OR_SEPARATORS)) {
    const token = match[0].trim().toLowerCase()
    if (token === "or") {
      if (orBehavior === "preserve") continue
      if (orBehavior === "skip-choice") return []
    } else if (token !== "," && token !== "and") continue
    titles.push(list.slice(start, match.index))
    start = match.index + match[0].length
  }
  titles.push(list.slice(start))
  return titles.map((title) => title.trim().replace(/^(?:and|or)\s+/i, "")).filter(Boolean)
}

/** Table cells can contain a custom title with “or”. Only inferred prose grants interpret it as a choice. */
export function splitSpellTitles(list: string, orBehavior: OrBehavior = "preserve"): string[] {
  return list.split(";").flatMap((group) => splitTitleGroup(group, orBehavior))
}
