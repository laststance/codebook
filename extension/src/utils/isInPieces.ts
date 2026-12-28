import type { FoundValue } from './createValueSearch'
import type { HiddenValue } from './hiddenValuesOf'

/** What stands between the pieces of a text that is put together. */
const JOINING_SIGN = /["'`+]/

/**
 * Whether a text holds a hidden value only in pieces (`'low-' + 'entropy'`), so that only what is made of the text shows it whole.
 * Called by {@link createFigureGate} and {@link createHiddenTextCheck}, which leave such a text to the kind of figure that joins the pieces.
 * @param text - The text that was searched.
 * @param found - The place the search answered with ({@link createValueSearch}).
 * @returns Whether a sign that joins stands inside it, and none in the value.
 * @example isInPieces("'low-' + 'entropy'", { start: 1, end: 17, value: { written: 'low-entropy', line: 1, reach: 'everywhere' } }) // => true
 */
export const isInPieces = (
  text: string,
  { start, end, value }: FoundValue<HiddenValue>,
): boolean =>
  JOINING_SIGN.test(text.slice(start, end)) && !JOINING_SIGN.test(value.written)
