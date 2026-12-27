import { REDACTION_MASK, WIKI_HIDDEN_VALUE_MIN_CHARS } from '../constants'

import type { FigureGate } from './createFigureGate'
import { isWordForSecrets } from './createHiddenTextCheck'
import { isWordIn } from './isWordIn'
import { knownSecretRangesOf } from './knownSecretRangesOf'
import type { TextRange } from './maskedSource'

/**
 * What a word of a source is, so it can be told whether it can be a secret:
 * - `name`: a name or a word of the language, which holds no value
 * - `key`: a text that names a field, as in `Omit<Row, 'id'>`
 * - `value`: any other text and a number
 */
type WordRole = 'name' | 'key' | 'value'
/** Answers the word at a place of a source as it may be shown. */
export type ShownWords = (start: number, end: number, role: WordRole) => string

/** A text without the quote marks around it. Called by {@link createShownWords}. @example nameOf("'id'") // => 'id' */
const nameOf = (word: string): string => word.replace(/^(['"`])([^]*)\1$/, '$2')
/** Whether a range meets another one. Called by {@link createShownWords}. @example isMet({ start: 2, end: 4 }, 3, 9) // => true */
const isMet = (range: TextRange, start: number, end: number): boolean =>
  range.start < end && range.end > start

/**
 * Makes the reading of single words of a source as they may be shown.
 *
 * Why by the word: the search for secrets hides the rest of a line behind a name such as “token”, and with it the brackets and the ends of comments. A figure that reads the structure of a source needs those, so it reads the source as it is and hides afterwards. Only a text or a number can be a secret there; a name is one when it has the shape of a known key, and a text that names a field is none when the source shows it as a name, too.
 * Called by {@link readFigureSource} for the types of a source.
 *
 * @param text - The source's lines joined by line feeds.
 * @param hidden - What the search hides of it.
 * @param shown - The lines as they may be shown.
 * @param repeatsHidden - Whether a text repeats something hidden.
 * @param gate - The gate of the page, for a text that another source hides; none by itself.
 * @returns The reading.
 * @example
 * const shownWord = createShownWords("type A = { pin: '1234' }", [{ start: 16, end: 24 }], ['type A = { pin: [masked]'], () => true)
 * shownWord(16, 22, 'value') // => '[masked]'
 * shownWord(23, 24, 'name')  // => '}'
 */
export function createShownWords(
  text: string,
  hidden: readonly TextRange[],
  shown: readonly string[],
  repeatsHidden: (written: string) => boolean,
  gate?: FigureGate,
): ShownWords {
  const known = hidden.length ? knownSecretRangesOf(text) : []
  const shownText = shown.join('\n')
  /** Whether a hidden text is only the name of a field: one the source shows elsewhere, or the common word for a secret. */
  const isFieldName = (word: string): boolean => {
    const name = nameOf(word)
    if (isWordForSecrets(name) || isWordIn(shownText, name)) return true
    return name.length >= WIKI_HIDDEN_VALUE_MIN_CHARS && !repeatsHidden(name)
  }
  /** Whether the search found a secret at a word. A name is one only by its shape. */
  const isHidden: (...place: Parameters<ShownWords>) => boolean = (
    start,
    end,
    role,
  ) =>
    (role === 'name' ? known : hidden).some((range) => isMet(range, start, end))
  /** Whether a word is hidden at another place of the page. One the source shows as a name, too, names a field. */
  const isHiddenElsewhere = (word: string, role: WordRole): boolean => {
    if (role === 'name') return gate?.repeatIn(word) !== undefined
    if (role === 'key' && isWordIn(shownText, nameOf(word))) return false
    return gate?.hidesWord(word) === true
  }
  /** Whether nothing at a word's own place hides it: no secret stands there, or only the name of a field. */
  const isOpenAt: (...place: Parameters<ShownWords>) => boolean = (
    start,
    end,
    role,
  ) =>
    !isHidden(start, end, role) ||
    (role === 'key' && isFieldName(text.slice(start, end)))
  return (start, end, role) => {
    const word = text.slice(start, end)
    return isOpenAt(start, end, role) && !isHiddenElsewhere(word, role)
      ? word
      : REDACTION_MASK
  }
}
