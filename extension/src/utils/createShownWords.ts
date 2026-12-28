import { REDACTION_MASK } from '../constants'

import type { FigureGate } from './createFigureGate'
import { isWordIn } from './isWordIn'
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
 * Why by the word: a figure of types reads the structure of a source, which a mask inside it would break, so it reads the source as it is and hides afterwards. A text that names a field is no repeated secret when the source shows it as a name, too.
 * Called by {@link readFigureSource} for the types of a source.
 *
 * @param text - The source's lines joined by line feeds.
 * @param hidden - What the search hides of it.
 * @param shown - The lines as they may be shown.
 * @param gate - The gate of the page, for a text that another source hides; none by itself.
 * @returns The reading.
 * @example
 * const shownWord = createShownWords("type A = { pin: '1234' }", [{ start: 16, end: 24 }], ['type A = { pin: [masked]'])
 * shownWord(16, 22, 'value') // => '[masked]'
 * shownWord(23, 24, 'name')  // => '}'
 */
export function createShownWords(
  text: string,
  hidden: readonly TextRange[],
  shown: readonly string[],
  gate?: FigureGate,
): ShownWords {
  const shownText = shown.join('\n')
  /** Whether a name is hidden at another place of the page. */
  const isNameHidden = (word: string): boolean =>
    gate?.repeatIn(word) !== undefined
  /** The same for a text. One that names a field is none when the source shows it as a name, too. */
  const isTextHidden = (word: string, role: WordRole): boolean =>
    !(role === 'key' && isWordIn(shownText, nameOf(word))) &&
    gate?.hidesWord(word) === true
  return (start, end, role) => {
    const word = text.slice(start, end)
    const isRepeated =
      role === 'name' ? isNameHidden(word) : isTextHidden(word, role)
    const isHidden = hidden.some((range) => isMet(range, start, end))
    return isHidden || isRepeated ? REDACTION_MASK : word
  }
}
