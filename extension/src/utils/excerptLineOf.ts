import { WIKI_CONTEXT_LINE_MAX_CHARS } from '../constants'

/** How much of a cut line stands before the first word it is shown for, in characters. */
const LEAD_CHARS = 100
/** How many places of each word are compared to choose the shown part; more would only find the same words again. */
const PLACES_PER_TERM = 5

/**
 * Shows one line of an excerpt, cut to {@link WIKI_CONTEXT_LINE_MAX_CHARS} characters around the part that holds most of the question's words.
 *
 * Why: a file written on one line must not fill the prompt, and a long Markdown paragraph often answers at its end, so the start alone would leave the answer out while the model may still cite the line.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for every excerpt line.
 *
 * @param line - The source's line.
 * @param terms - The question's words, in lower case.
 * @returns The line itself when it is short enough, else the part with `…` at each cut end.
 * @example
 * excerptLineOf(`${'a'.repeat(2_000)} draft`, ['draft']).endsWith(' draft') // => true
 */
export function excerptLineOf(line: string, terms: readonly string[]): string {
  if (line.length <= WIKI_CONTEXT_LINE_MAX_CHARS) return line
  const lowerLine = line.toLowerCase()
  let start = 0
  let best = 0
  for (const place of termPlaces(lowerLine, terms)) {
    const from = Math.max(0, place - LEAD_CHARS)
    const part = lowerLine.slice(from, from + WIKI_CONTEXT_LINE_MAX_CHARS)
    const found = terms.filter((term) => part.includes(term)).length
    // The first part with the most words wins.
    if (found > best) {
      best = found
      start = from
    }
  }
  // Near the end of the line, the part moves back so it stays full.
  start = Math.min(start, line.length - WIKI_CONTEXT_LINE_MAX_CHARS)
  const end = start + WIKI_CONTEXT_LINE_MAX_CHARS
  return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`
}

/** Lists the first places of each term in a line, in the line's order. Called by {@link excerptLineOf}. @example termPlaces('a b a', ['a']) // => [0, 4] */
function termPlaces(lowerLine: string, terms: readonly string[]): number[] {
  const places: number[] = []
  for (const term of terms) {
    let at = lowerLine.indexOf(term)
    for (let count = 0; at >= 0 && count < PLACES_PER_TERM; count++) {
      places.push(at)
      at = lowerLine.indexOf(term, at + term.length)
    }
  }
  return places.sort((first, second) => first - second)
}
