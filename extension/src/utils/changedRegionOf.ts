/** A stretch of a text by offsets: from `start` up to, not including, `end`; empty when they are equal. */
export interface TextRegion {
  start: number
  end: number
}

/**
 * Finds where a rewritten text differs from the text it was rewritten from: the stretch between their common start and their common end, as offsets in the text that was shown.
 *
 * Why it exists: a mask is read as an oracle, a text in and a text out, so where it hid a value is told by where its answer differs, whatever spelling or rule made it hide it. Called by {@link keptRequestPathOf}, which hides every request path segment the region overlaps.
 * @param shown - The text the rewrite was given.
 * @param answer - What the rewrite gave back.
 * @returns
 * - `undefined` when the answer is the text shown
 * - the region of `shown` the answer replaced, never overlapping the common start and end; empty (`start === end`) when the answer only inserted text there
 * @example
 * changedRegionOf('/api/v1/invoices', '[masked]/invoices') // => { start: 0, end: 7 }
 * changedRegionOf('/users/hunter2/edit', '/users/[masked]/edit') // => { start: 7, end: 14 }
 * changedRegionOf('/users', '/users') // => undefined
 */
export function changedRegionOf(
  shown: string,
  answer: string,
): TextRegion | undefined {
  if (answer === shown) return undefined
  const shorterLength = Math.min(shown.length, answer.length)
  let start = 0
  while (
    start < shorterLength &&
    shown.charCodeAt(start) === answer.charCodeAt(start)
  )
    start++
  let commonEndLength = 0
  // The common end stops where the common start ends, so the two never count one character twice.
  while (
    commonEndLength < shorterLength - start &&
    shown.charCodeAt(shown.length - 1 - commonEndLength) ===
      answer.charCodeAt(answer.length - 1 - commonEndLength)
  )
    commonEndLength++
  return { start, end: shown.length - commonEndLength }
}
