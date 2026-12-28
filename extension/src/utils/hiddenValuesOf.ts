import { WIKI_HIDDEN_CODE_VALUE_MIN_CHARS } from '../constants'
import type { OneBasedLine } from '../domainTypes'

import { isWordIn } from './isWordIn'
import { lineStartsOf, type TextRange } from './maskedSource'
import { lineAt } from './sourcePlaces'

/**
 * Where no figure may show a hidden value:
 * - `everywhere`: in no line, no word and no refusal of a page
 * - `versions`: only where two versions of a file stand beside each other, because there a word as common as `test` tells what stands behind the mask
 */
type ValueReach = 'everywhere' | 'versions'

/** A value a source hides. */
export type HiddenValue = {
  /** As the source writes it, with its punctuation and without the quote marks around it. */
  written: string
  /** The number of the line it begins on. */
  line: OneBasedLine
  /** Where no figure may show it. */
  reach: ValueReach
}

/** The quote marks around a text, with the letters and signs of a raw one, or the label of a heredoc. */
const OPENING_QUOTES = /^(?:<<<[^\n]*\n|(?:[a-z]{1,2})?#*(?:"""|'''|["'`]))/i
const CLOSING_QUOTES = /(?:"""|'''|["'`])#*$/
/** A text that is a text in quotes again: `"'a'"`, as a template writes one into an attribute. */
const QUOTED_AGAIN = /^\s*(["'`])([^]*)\1\s*$/
/** What joins two texts in quotes to one: `'a' + 'b'`. */
const JOINING = /^\s*(?:[+.&~]|\.\.|\|\|)?\s*$/
/** One word of a language, and so few digits that they stand in every file. */
const PLAIN_WORD = /^\p{L}+$/u
const SMALL_NUMBER = /^\d{1,3}$/
/** The fewest letters of a word that says something by itself. */
const TELLING_WORD_CHARS = 6

/** A text without the quote marks around it. Called by {@link hiddenValuesOf} and by {@link givenSecretRangesOf}, so both read the same value. @example withoutQuoteMarks('r#"plum"#') // => 'plum' */
export function withoutQuoteMarks(written: string): string {
  // A quote mark in the middle of a bare value is a sign of it: `ab"cd"ef`.
  const isQuoted = written.startsWith('<<<') || CLOSING_QUOTES.test(written)
  const content = isQuoted
    ? written.replace(OPENING_QUOTES, '').replace(CLOSING_QUOTES, '')
    : written
  return QUOTED_AGAIN.exec(content)?.[2] ?? content
}

/** Lists the hidden parts with every row of them that the code joins: `'winter-' + 'lake'`. Called by {@link hiddenValuesOf}. */
function* joinedPartsOf(
  text: string,
  hidden: readonly TextRange[],
): Generator<{ start: number; written: string }> {
  let row = { start: 0, end: -1, written: '' }
  for (const { start, end } of hidden) {
    const written = withoutQuoteMarks(text.slice(start, end)).trim()
    yield { start, written }
    const isJoined = row.end !== -1 && JOINING.test(text.slice(row.end, start))
    row = isJoined
      ? { ...row, end, written: row.written + written }
      : { start, end, written }
    if (isJoined) yield row
  }
}

/** Decides where a hidden value must not be shown. One word that the source also shows openly is excused: `admin` is a role as well. Called by {@link hiddenValuesOf}. */
function reachOf(
  written: string,
  isShown: () => boolean,
): ValueReach | undefined {
  if (SMALL_NUMBER.test(written)) return 'versions'
  if (!PLAIN_WORD.test(written)) return 'everywhere'
  if (isShown()) return undefined
  return written.length < TELLING_WORD_CHARS ? 'versions' : 'everywhere'
}

/**
 * Lists the values a source hides, each as it is written, with where no figure may show it.
 *
 * Why: a figure shows many lines of many files, so it has to know what must not stand at any other place.
 * Called by {@link readFigureSource} once for a source.
 *
 * @param text - The source's lines joined by line feeds.
 * @param hidden - What is hidden of it ({@link secretRangesOf}).
 * @param shown - The lines as they may be shown; a word they show can be no secret.
 * @returns The values, each once.
 * @example
 * hiddenValuesOf("const password = '#1234'", [{ start: 17, end: 24 }], ['const password = [masked]'])
 * // => [{ written: '#1234', line: 1, reach: 'everywhere' }]
 */
export function hiddenValuesOf(
  text: string,
  hidden: readonly TextRange[],
  shown: readonly string[],
): HiddenValue[] {
  // Most sources hide nothing.
  if (!hidden.length) return []
  const shownText = shown.join('\n')
  const lineStarts = lineStartsOf(text)
  const values = new Map<string, HiddenValue>()
  for (const { start, written } of joinedPartsOf(text, hidden)) {
    if (written.length < WIKI_HIDDEN_CODE_VALUE_MIN_CHARS) continue
    const reach = reachOf(written, () => isWordIn(shownText, written))
    if (reach !== undefined && !values.has(written))
      values.set(written, {
        written,
        line: lineAt(lineStarts, start) + 1,
        reach,
      })
  }
  return [...values.values()]
}
