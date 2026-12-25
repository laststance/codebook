import { WIKI_HIDDEN_VALUE_MIN_CHARS } from '../constants'

import { escapeRegExp } from './escapeRegExp'
import { isSecretName } from './isSecretName'
import { knownSecretRangesOf } from './knownSecretRangesOf'
import type { TextRange } from './maskedSource'
import { splitNameIntoWords } from './splitNameIntoWords'

/** What stands around a value and is no part of it: blanks, quotes, brackets and the signs that give or separate values. */
const BEFORE_A_VALUE = /^[\s"'`([{<=:,;]+/
const AFTER_A_VALUE = /[\s"'`)\]}>,;]+$/
/** A text in quotes; one of the groups holds what stands between them. */
const QUOTED = /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|`((?:\\.|[^`\\])*)`/g
/** What separates the names and values of code or settings outside quotes. */
const BETWEEN_RUNS = /[\s"'`()[\]{}<>,;]+/
/** A word of a language. */
const PLAIN_WORD = /^\p{L}+$/u

/**
 * Lists the values in one hidden part of a line: every text in quotes, the part itself, and every run with a digit outside quotes, where a name is no value.
 * Called by {@link createHiddenTextCheck} for each line of each hidden part. A text of several words, such as an error message, is no value: the article may say it as well.
 * @param hidden - What the search for secrets hides of the line.
 * @returns The values of one token and at least {@link WIKI_HIDDEN_VALUE_MIN_CHARS} characters, without what only stands around them.
 * @example hiddenValuesOf("'low-entropy', 'Try it again', 987654)") // => ['low-entropy', '987654']
 */
function hiddenValuesOf(hidden: string): string[] {
  const quoted = Array.from(hidden.matchAll(QUOTED), ([, ...texts]) =>
    (texts.find((text) => text !== undefined) ?? '').replace(/\\(.)/g, '$1'),
  )
  const runs = hidden
    .replace(QUOTED, ' ')
    .split(BETWEEN_RUNS)
    .filter((run) => /\d/.test(run))
  return [hidden, ...quoted, ...runs]
    .map((text) => text.replace(BEFORE_A_VALUE, '').replace(AFTER_A_VALUE, ''))
    .filter(
      (value) =>
        value.length >= WIKI_HIDDEN_VALUE_MIN_CHARS && !/\s/.test(value),
    )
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
 * Makes the test whether words written about a source repeat a value the search for secrets hides of it.
 *
 * Why: a figure hides those values where it shows the source, but its author reads the file itself and can write one into a sentence, an id or a field's name.
 * How: a text is refused when it holds a hidden value of one token ({@link hiddenValuesOf}), or a key of a known shape, which can stand inside a longer hidden text. A value the search also shows as a word of its own in the same file, and the common word for a secret, are no secrets. A hidden text of several words may be said, so a password of several words is not found here; the drawn lines hide it all the same.
 * Called by {@link readFigureSource} once for a source, before anything of a figure is drawn or refused.
 *
 * @param text - The source's lines joined by line feeds.
 * @param ranges - What is hidden of it, in order ({@link secretRangesOf}).
 * @param shown - The lines as they may be shown.
 * @returns The test for one text of a figure.
 * @example
 * const repeats = createHiddenTextCheck("const token = 'low-entropy'", [{ start: 14, end: 27 }], ['const token = [masked]'])
 * repeats('It signs in with low-entropy.') // => true
 * repeats('It signs in with a token.')     // => false
 */
export function createHiddenTextCheck(
  text: string,
  ranges: readonly TextRange[],
  shown: readonly string[],
): (written: string) => boolean {
  // Most sources hide nothing.
  if (!ranges.length) return () => false
  const shownText = shown.join('\n')
  const hiddenValues = [
    ...new Set(
      [...ranges, ...knownSecretRangesOf(text)].flatMap(({ start, end }) =>
        text.slice(start, end).split('\n').flatMap(hiddenValuesOf),
      ),
    ),
  ].filter((value) => !isWordForSecrets(value) && !isWordIn(shownText, value))
  return (written) => hiddenValues.some((value) => written.includes(value))
}
