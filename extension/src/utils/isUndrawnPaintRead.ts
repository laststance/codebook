import type { Protocol } from 'devtools-protocol'

/**
 * Says whether a read of the page's paint entries proves that the page had drawn nothing yet.
 * Why it exists: the read decides whether a server stop's timed-out image is owed (Cycle 0170, Task 11), so only an answered empty list counts; every other answer keeps the image failed. Called by {@link ConfiguredBrowserRun} with the answer to {@link PAGE_PAINT_ENTRIES_EXPRESSION}, and by its unit test with that expression run against a stand-in `performance`.
 * @param read - The `Runtime.evaluate` answer (by value), or `undefined` for a read that failed or got no answer in time; a debugger's proxy can answer with less than Chrome sends.
 * @returns
 * - `true` when the read answered an empty list
 * - `false` for no answer, an answer without a result, an expression that threw, a list that names a paint entry, or any other value
 * @example
 * isUndrawnPaintRead({ result: { type: 'object', value: [] } }) // => true
 * isUndrawnPaintRead({ result: { type: 'object', value: ['first-paint'] } }) // => false
 * isUndrawnPaintRead(undefined) // => false
 * isUndrawnPaintRead({}) // => false
 */
export function isUndrawnPaintRead(
  read: Partial<Protocol.Runtime.EvaluateResponse> | undefined,
): boolean {
  // A read that threw says nothing about the page, nor does an answer without its result.
  if (!read || read.exceptionDetails) return false
  const value: unknown = read.result?.value
  return Array.isArray(value) && value.length === 0
}
