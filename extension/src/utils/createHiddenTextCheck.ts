import { WIKI_HIDDEN_VALUE_MIN_CHARS } from '../constants'

import { escapeRegExp } from './escapeRegExp'
import { isSecretName } from './isSecretName'
import { knownSecretRangesOf } from './knownSecretRangesOf'
import { rangesByLine, type LineRange } from './rangesByLine'
import { splitNameIntoWords } from './splitNameIntoWords'
import { withoutOrdinaryWords } from './withoutOrdinaryWords'

/** What stands between the signs that separate or give values in any language: quotes, brackets, commas, `=`, `:`, `&` and `|`. */
const BETWEEN_SIGNS = /[^"'`()[\]{}<>,;=:&|]+/g
/** The sign that gives a value, where nothing but the value follows it. */
const GIVING_SIGN = /^[=:]+/
/** What ends a sentence, and can stand behind a value there. */
const SENTENCE_END = /[.!?…]+$/
/** A word of a language. */
const PLAIN_WORD = /^\p{L}+$/u
/** The word before a token in a request's header: it names the scheme, as {@link knownSecretRangesOf} shows it. */
const TOKEN_SCHEME = 'Bearer'

/**
 * Lists what can be a value in a run of characters without a blank: from every sign on the shortest part of at least {@link WIKI_HIDDEN_VALUE_MIN_CHARS} characters that ends at a sign.
 *
 * Why every sign and no pairing of quotes: a hidden part begins in the middle of a line, so its first quote mark can close a name, and a value can hold any sign itself. Words that repeat a value repeat such a part of it.
 * Called by {@link createHiddenTextCheck} for each run of each hidden line.
 * @example valuesInRun('":"low-entropy","user":"admin"}') // => ['low-entropy', 'user":"admin']
 */
function valuesInRun(run: string): string[] {
  const parts = Array.from(run.matchAll(BETWEEN_SIGNS))
  const values = parts.flatMap(({ index }, first) => {
    for (let at = first; at < parts.length; at++) {
      const last = parts[at]!
      const value = run.slice(index, last.index + last[0].length)
      if (value.length < WIKI_HIDDEN_VALUE_MIN_CHARS) continue
      const said = value.replace(SENTENCE_END, '')
      return said.length < WIKI_HIDDEN_VALUE_MIN_CHARS ? value : said
    }
    return []
  })
  if (values.length) return values
  // A short value in brackets of its own: `(ab-1)`.
  return run
    .split(/["'`]/)
    .map((part) => part.replace(GIVING_SIGN, ''))
    .filter((part) => part.length >= WIKI_HIDDEN_VALUE_MIN_CHARS)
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
 * How: every run of characters without a blank in a hidden part counts as a value ({@link valuesInRun}), whatever stands around it, unless it is provably none: a plain word of a sentence or a public address ({@link withoutOrdinaryWords}), a text the source also shows as a word of its own, the common word for a secret, or `Bearer`. So a password of several words, or one of plain letters inside a sentence, is not found here; the drawn lines hide it all the same.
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
  const lineOfValue = new Map<string, number>()
  const addValuesOf = (read: string, ranges: readonly LineRange[]): void => {
    for (const { start, end, line } of ranges) {
      const part = read.slice(start, end)
      // Both as it is written and without the signs that write a quote mark into a text.
      const runs = `${part} ${part.replace(/\\(.)/g, '$1')}`.split(/\s+/)
      for (const value of runs.flatMap(valuesInRun))
        if (!lineOfValue.has(value)) lineOfValue.set(value, line)
    }
  }
  addValuesOf(withoutOrdinaryWords(text, path), hidden)
  // A key of a known shape is one wherever it stands, in a sentence too.
  addValuesOf(text, rangesByLine(text, knownSecretRangesOf(text)))
  const isNoSecret = (value: string): boolean =>
    value === TOKEN_SCHEME ||
    isWordForSecrets(value) ||
    isWordIn(shownText, value)
  return (written) => {
    for (const [value, line] of lineOfValue)
      if (written.includes(value) && !isNoSecret(value)) return line
    return undefined
  }
}
