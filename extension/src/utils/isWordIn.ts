/** A letter, a digit or a sign a name can hold. */
const NAME_CHARACTER = /[\p{L}\p{N}_$]/u

/** Whether a letter, a digit, `_` or `$` stands directly before or behind a part of a text. Called by {@link isWordIn}. @example isInsideWord('pineapple', 0, 4) // => true */
const isInsideWord = (text: string, start: number, end: number): boolean =>
  NAME_CHARACTER.test(
    Array.from(text.slice(Math.max(0, start - 2), start)).at(-1) ?? '',
  ) || NAME_CHARACTER.test(Array.from(text.slice(end, end + 2))[0] ?? '')

/**
 * Whether a text stands somewhere as a word of its own, in the same letters.
 * It looks for the text itself and builds no pattern from it: a hidden part can be longer than a pattern may be.
 * Called by {@link createHiddenTextCheck} and {@link hiddenValuesOf}, so a hidden value is excused only by itself, and by {@link createShownWords}.
 * @param text - The text that is searched.
 * @param word - What is looked for; it can hold signs and blanks.
 * @returns Whether no letter, digit, `_` or `$` stands directly beside it at one place.
 * @example isWordIn('const pineapple = 1', 'pine') // => false
 */
export function isWordIn(text: string, word: string): boolean {
  if (word === '') return true
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1))
    if (!isInsideWord(text, at, at + word.length)) return true
  return false
}
