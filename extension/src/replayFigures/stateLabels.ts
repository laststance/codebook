import { cutToSavedTextLimit } from '../utils/cutToSavedTextLimit'

import { startOfText } from './startOfText'

/** The most characters a label of a state has: what two lines of a box hold in a narrow summary. */
const LABEL_CHARS = 40
/** What stands for a text without characters, which would leave its box empty. */
export const EMPTY_TEXT = '(empty text)'
/** How much of its start a label keeps that goes on where the value differs from another one. */
const KEPT_START_CHARS = 12
/** How far before the difference such a label looks for the beginning of a word. */
const WORD_REACH_CHARS = 16

/** Counts the characters two texts have in common from their start. Called by {@link labelWithDifference}. @example commonStartOf('open', 'over') // => 1 */
function commonStartOf(one: string, other: string): number {
  let length = 0
  while (length < one.length && one[length] === other[length]) length++
  return length
}
/** Labels a long value with its start and the words from where it leaves the others that begin alike. Called by {@link stateLabelsOf}. @param alike - The other values with the same start. @example labelWithDifference(value, [other]) // => "'The order…the customer is missing in…" */
function labelWithDifference(value: string, alike: readonly string[]): string {
  const differsAt = Math.max(
    ...alike.map((other) => commonStartOf(value, other)),
  )
  // The word before the difference is kept, where one begins near it.
  const word = value.lastIndexOf(' ', differsAt - 2) + 1
  const reach = differsAt - word > WORD_REACH_CHARS ? differsAt - 6 : word
  if (reach <= KEPT_START_CHARS) return startOfText(value, LABEL_CHARS)
  // Both cuts leave a character of two halves, as an emoji is, whole.
  const from = cutToSavedTextLimit(value, reach, '').length
  return startOfText(
    `${cutToSavedTextLimit(value, KEPT_START_CHARS, '')}…${value.slice(from)}`,
    LABEL_CHARS,
  )
}
/**
 * Gives each state of a figure a label that fits its box and that a reader can tell from the others. The states are compared by their whole values before: a label only names one.
 * Called by {@link viewOfStateMachineReplay}.
 * @param values - The whole recorded values, each another state.
 * @returns For each value in order
 * - the value itself when it fits, and {@link EMPTY_TEXT} for an empty one
 * - else its start with an ellipsis, or its start and the words from where it differs, when another one begins alike
 * - with a number behind it when two values still read the same, such as the number 1 and the text "1" that an inspection writes without quotation marks
 * @example stateLabelsOf(['', "'The order needs a customer and a date first.'"]) // => ['(empty text)', "'The order needs a customer and a date …"]
 */
export function stateLabelsOf(values: readonly string[]): string[] {
  const starts = values.map((value) =>
    startOfText(value === '' ? EMPTY_TEXT : value, LABEL_CHARS),
  )
  const labels = starts.map((start, place) => {
    const value = values[place] ?? ''
    const alike = values.filter(
      (_, index) => index !== place && starts[index] === start,
    )
    return alike.length > 0 && value.length > LABEL_CHARS
      ? labelWithDifference(value, alike)
      : start
  })
  return labels.map((label, place) => {
    const earlier = labels.slice(0, place).filter((other) => other === label)
    return earlier.length > 0 ? `${label} (${earlier.length + 1})` : label
  })
}
