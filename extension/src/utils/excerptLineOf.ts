import { WIKI_CONTEXT_LINE_MAX_CHARS } from '../constants'

import {
  matchesRouteIdentifier,
  routeIdentifierPlace,
} from './matchesRouteIdentifier'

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
  // An identifier counts as a whole name, as it did when it chose the line; a word counts inside longer words too.
  const places = [
    ...identifiers.flatMap((identifier) =>
      firstPlaces((from) => routeIdentifierPlace(lowerLine, identifier, from)),
    ),
    ...terms.flatMap((term) =>
      firstPlaces((from) => lowerLine.indexOf(term, from)),
    ),
  ]
    .slice(0, PLACES_PER_LINE)
    .sort((first, second) => first - second)
  for (const place of places) {
    const from = Math.max(0, place - Math.min(LEAD_CHARS, maxChars / 10))
    const part = lowerLine.slice(from, from + maxChars)
    const found =
      identifiers.filter((name) => matchesRouteIdentifier(part, name)).length *
        (terms.length + 1) +
      terms.filter((term) => part.includes(term)).length
    // The first part with the most words wins.
    if (found > best) {
      best = found
      start = from
    }
  }
  // Near the end of the line, the part moves back so it stays full.
  start = Math.min(placeInLine(line, start), line.length - maxChars)
  const end = start + maxChars
  return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`
}

/**
 * Turns a place in a line's lower-case form into the place in the line itself.
 * Why: `İ` (U+0130) is one character and its lower-case form two, the only one that changes a text's length, so every `İ` before a place moves it by one.
 * Called by {@link excerptLineOf}, which searches the lower-case form and cuts the line.
 * @param line - The source's line.
 * @param lowerPlace - A place in `line.toLowerCase()`.
 * @returns The place in the line; that of the `İ` itself for a place inside its lower-case form.
 * @example
 * placeInLine('İİ target', 5) // => 3
 */
function placeInLine(line: string, lowerPlace: number): number {
  let place = lowerPlace
  for (
    let at = line.indexOf('İ');
    at >= 0 && at < place;
    at = line.indexOf('İ', at + 1)
  )
    place -= 1
  return place
}

/** Lists the first {@link PLACES_PER_TERM} places a search finds, each after the one before. Called by {@link excerptLineOf}. @example firstPlaces((from) => 'a b a'.indexOf('a', from)) // => [0, 4] */
function firstPlaces(next: (from: number) => number): number[] {
  const places: number[] = []
  for (
    let at = next(0);
    at >= 0 && places.length < PLACES_PER_TERM;
    at = next(at + 1)
  )
    places.push(at)
  return places
}
