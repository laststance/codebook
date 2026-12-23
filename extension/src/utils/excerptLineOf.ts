import { WIKI_CONTEXT_LINE_MAX_CHARS } from '../constants'

/** How much of a cut line stands before the first word it is shown for, in characters. */
const LEAD_CHARS = 100
/** How many places of each word are compared to choose the shown part; more would only find the same words again. */
const PLACES_PER_TERM = 5
/** How many places are compared in all: a question can hold hundreds of short words, and each place is weighed against every one of them. */
const PLACES_PER_LINE = 64

/**
 * Shows one line of an excerpt, cut to {@link WIKI_CONTEXT_LINE_MAX_CHARS} characters around the part that holds most of the question's words.
 *
 * Why: a file written on one line must not fill the prompt, and a long Markdown paragraph often answers at its end, so the start alone would leave the answer out while the model may still cite the line.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for every excerpt line.
 *
 * @param line - The source's line.
 * @param terms - The question's words, in lower case.
 * @param identifiers - The names that chose the line, in lower case; one of them counts more than all words together, since the line may be shown for its name alone.
 * @param maxChars - The most characters shown; a prompt with many long lines asks for fewer ({@link fittingExcerpts}).
 * @returns The line itself when it is short enough, else the part with `…` at each cut end.
 * @example
 * excerptLineOf(`${'a'.repeat(2_000)} draft`, ['draft']).endsWith(' draft') // => true
 */
export function excerptLineOf(
  line: string,
  terms: readonly string[],
  identifiers: readonly string[] = [],
  maxChars: number = WIKI_CONTEXT_LINE_MAX_CHARS,
): string {
  if (line.length <= maxChars) return line
  const lowerLine = line.toLowerCase()
  let start = 0
  let best = 0
  const countIn = (part: string, words: readonly string[]): number =>
    words.filter((word) => part.includes(word)).length
  for (const place of termPlaces(lowerLine, [...identifiers, ...terms])) {
    const from = Math.max(0, place - Math.min(LEAD_CHARS, maxChars / 10))
    const part = lowerLine.slice(from, from + maxChars)
    const found =
      countIn(part, identifiers) * (terms.length + 1) + countIn(part, terms)
    // The first part with the most words wins.
    if (found > best) {
      best = found
      start = from
    }
  }
  // Near the end of the line, the part moves back so it stays full.
  start = Math.min(start, line.length - maxChars)
  const end = start + maxChars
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
  return places
    .slice(0, PLACES_PER_LINE)
    .sort((first, second) => first - second)
}
