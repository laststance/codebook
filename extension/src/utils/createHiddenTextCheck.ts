import { WIKI_HIDDEN_VALUE_MIN_CHARS } from '../constants'

import { escapeRegExp } from './escapeRegExp'
import { isSecretName } from './isSecretName'
import { knownSecretRangesOf } from './knownSecretRangesOf'
import { rangesByLine, type LineRange } from './rangesByLine'
import { splitNameIntoWords } from './splitNameIntoWords'
import { withoutOrdinaryWords } from './withoutOrdinaryWords'

/** What stands between the signs that separate or give values in any language: quotes, brackets, commas, `=`, `:`, `&` and `|`. */
const BETWEEN_SIGNS = /[^"'`()[\]{}<>,;=:&|]+/g
/** The same for the next one behind a place, which `lastIndex` gives. */
const NEXT_BETWEEN_SIGNS = new RegExp(BETWEEN_SIGNS)
/** The sign that gives a value, where nothing but the value follows it. */
const GIVING_SIGN = /^[=:]+/
/** The sign that ends a setting or a statement behind a value. */
const CLOSING_SIGN = /[,;]+$/
/** What ends a sentence, and can stand behind a value there. */
const SENTENCE_END = /[.!?…]+$/
/** A word of a language. */
const PLAIN_WORD = /^\p{L}+$/u
/** The word before a token in a request's header: it names the scheme, as {@link knownSecretRangesOf} shows it. */
const TOKEN_SCHEME = 'Bearer'

/** A place where a value can begin: from a sign of a run of characters without a blank, up to the first sign that makes it long enough. */
type ValueStart = { run: string; start: number; end: number; line: number }

/** Finds the end of the next part between signs behind a place of a run. Called by {@link valueStartsIn} and {@link createHiddenTextCheck}. @returns The place, or `undefined` at the run's end. @example nextEndIn('user=admin', 4) // => 10 */
function nextEndIn(run: string, from: number): number | undefined {
  NEXT_BETWEEN_SIGNS.lastIndex = from
  const found = NEXT_BETWEEN_SIGNS.exec(run)
  return found ? found.index + found[0].length : undefined
}

/**
 * Lists the places of a run where a value of at least {@link WIKI_HIDDEN_VALUE_MIN_CHARS} characters can begin: behind every sign.
 *
 * Why every sign and no pairing of quotes: a hidden part begins in the middle of a line, so its first quote mark can close a name, and a value can hold any sign itself. Words that repeat a value repeat the text from such a place to a later sign.
 * Called by {@link createHiddenTextCheck} for each run of each hidden line.
 * @example valueStartsIn('":"low-entropy"', 1) // => [{ run: '":"low-entropy"', start: 3, end: 14, line: 1 }]
 */
const valueStartsIn = (run: string, line: number): ValueStart[] =>
  Array.from(run.matchAll(BETWEEN_SIGNS)).flatMap(({ index: start }) => {
    let end = nextEndIn(run, start)
    while (end !== undefined && end - start < WIKI_HIDDEN_VALUE_MIN_CHARS)
      end = nextEndIn(run, end)
    return end === undefined ? [] : [{ run, start, end, line }]
  })

/** Lists the texts of a run that can be a value with the signs at its ends: what stands between two quote marks, and what follows a name up to the blank. Called by {@link createHiddenTextCheck}. @example wholeValuesIn("='{ab-1}';") // => ['{ab-1}'] */
const wholeValuesIn = (run: string): string[] =>
  run
    .split(/["'`]/)
    .flatMap((part) => [part, part.replace(GIVING_SIGN, '')])
    .flatMap((part) => [part, part.replace(CLOSING_SIGN, '')])
    .filter((part) => part.length >= WIKI_HIDDEN_VALUE_MIN_CHARS)

/** A value without the sign that ends a sentence behind it, as long as that is long enough. Called by {@link createHiddenTextCheck}. @example saidOf('low-entropy.') // => 'low-entropy' */
function saidOf(value: string): string {
  const said = value.replace(SENTENCE_END, '')
  return said.length < WIKI_HIDDEN_VALUE_MIN_CHARS ? value : said
}

/** Whether a text is only the common word for a secret (`password`, `token`), which names what is hidden and is no value; `myToken` is not. Called by {@link createHiddenTextCheck}. @example isWordForSecrets('Password') // => true */
const isWordForSecrets = (text: string): boolean =>
  PLAIN_WORD.test(text) &&
  splitNameIntoWords(text).length === 1 &&
  isSecretName(text)

/** Whether a text stands somewhere as a word of its own, in the same letters: `pine` does not in `pineapple`. Called by {@link createHiddenTextCheck}, so a hidden value is excused only by itself. @example isWordIn('const pineapple = 1', 'pine') // => false */
const isWordIn = (text: string, word: string): boolean =>
  new RegExp(
    `(?<![\\p{L}\\p{N}_$])${escapeRegExp(word)}(?![\\p{L}\\p{N}_$])`,
    'u',
  ).test(text)

/**
 * Makes the search for the hidden line of a source that a text written about it repeats.
 *
 * Why: a figure hides those lines where it shows the source, but its author reads the file itself and can write a value into a sentence, an id or a field's name.
 * How: every text without a blank between two signs of a hidden part counts as a value ({@link valueStartsIn}, {@link wholeValuesIn}), whatever stands around it, unless it is provably none: a plain word of a sentence or a public address ({@link withoutOrdinaryWords}), a text the source also shows as a word of its own, the common word for a secret, or `Bearer`. A harmless part excuses itself alone: `password` may be written, `password=1234` of the same line may not. So a password of several words, or one of plain letters inside a sentence, is not found here; the drawn lines hide it all the same.
 * Called by {@link readFigureSource} once for a source, before anything of a figure is drawn or refused.
 *
 * @param text - The source's lines joined by line feeds.
 * @param path - Its path, whose extension names the language.
 * @param hidden - What is hidden of it, line by line.
 * @param shown - The lines as they may be shown.
 * @returns The search: it takes a text and answers the number of the first line it repeats, or `undefined`.
 * @example
 * const hiddenLineOf = createHiddenTextCheck("const token = 'low-entropy'", 'src/a.ts', [{ start: 14, end: 27, line: 1 }], ['const token = [masked]'])
 * hiddenLineOf('It signs in with low-entropy.') // => 1
 * hiddenLineOf('It signs in with a token.')     // => undefined
 */
export function createHiddenTextCheck(
  text: string,
  path: string,
  hidden: readonly LineRange[],
  shown: readonly string[],
): (written: string) => number | undefined {
  // Most sources hide nothing.
  if (!hidden.length) return () => undefined
  const shownText = shown.join('\n')
  // By the shortest text from there on, so most places are passed over with one look.
  const starts = new Map<string, ValueStart[]>()
  const wholeValues = new Map<string, number>()
  const addValuesOf = (read: string, ranges: readonly LineRange[]): void => {
    for (const { start, end, line } of ranges) {
      const part = read.slice(start, end)
      // Both as it is written and without the signs that write a quote mark into a text.
      const runs = `${part} ${part.replace(/\\(.)/g, '$1')}`.split(/\s+/)
      for (const found of runs.flatMap((run) => valueStartsIn(run, line))) {
        const shortest = saidOf(found.run.slice(found.start, found.end))
        const places = starts.get(shortest)
        if (places) places.push(found)
        else starts.set(shortest, [found])
      }
      for (const value of runs.flatMap(wholeValuesIn))
        if (!wholeValues.has(value)) wholeValues.set(value, line)
    }
  }
  addValuesOf(withoutOrdinaryWords(text, path), hidden)
  // A key of a known shape is one wherever it stands, in a sentence too.
  addValuesOf(text, rangesByLine(text, knownSecretRangesOf(text)))
  const harmless = new Map<string, boolean>()
  const isNoSecret = (value: string): boolean => {
    const known = harmless.get(value)
    if (known !== undefined) return known
    const isKnownWord = value === TOKEN_SCHEME || isWordForSecrets(value)
    harmless.set(value, isKnownWord || isWordIn(shownText, value))
    return harmless.get(value)!
  }
  /** Whether a text repeats a value that is not excused. */
  const isRepeated = (written: string, value: string): boolean =>
    written.includes(value) && !isNoSecret(value)
  /** Whether a text repeats a value that begins at a place, however long the value is. */
  const isRepeatedFrom = (written: string, place: ValueStart): boolean => {
    let end: number | undefined = place.end
    while (end !== undefined) {
      const value = place.run.slice(place.start, end)
      if (isRepeated(written, saidOf(value)) || isRepeated(written, value))
        return true
      // What goes on from a text that is not repeated is not repeated either.
      if (!written.includes(value)) return false
      end = nextEndIn(place.run, end)
    }
    return false
  }
  const startEntries = [...starts]
  const wholeEntries = [...wholeValues]
  /** Finds the lines of the values the text repeats by the place they begin at. */
  const linesOfStartsIn = (written: string): number[] =>
    startEntries
      .filter(([shortest]) => written.includes(shortest))
      .flatMap(([, places]) => places)
      .filter((place) => isRepeatedFrom(written, place))
      .map(({ line }) => line)
  /** Finds the lines of the whole values the text repeats. */
  const linesOfWholesIn = (written: string): number[] =>
    wholeEntries
      .filter(([value]) => isRepeated(written, value))
      .map(([, line]) => line)
  // The first line of them all is the one the refusal names.
  return (written) =>
    [...linesOfStartsIn(written), ...linesOfWholesIn(written)].toSorted(
      (one, other) => one - other,
    )[0]
}
