import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import type { Protocol } from 'devtools-protocol'

import { PAGE_PAINT_ENTRIES_EXPRESSION } from '../constants'
import { isUndrawnPaintRead } from '../utils/isUndrawnPaintRead'

/** What a stand-in page's `performance.getEntriesByType` gives for one entry type. */
type EntriesByType = (type: string) => { name: string; entryType: string }[]

/**
 * Runs the real paint read against a stand-in `performance` and answers as `Runtime.evaluate` with `returnByValue` does: the value copied as JSON, or `exceptionDetails` when the expression throws.
 * @param getEntriesByType - The stand-in page's entries by type.
 * @returns The answer the run's judgment reads.
 * @example evaluatePaintRead(() => []).result.value // => []
 */
function evaluatePaintRead(
  getEntriesByType: EntriesByType,
): Protocol.Runtime.EvaluateResponse {
  try {
    const value: unknown = JSON.parse(
      JSON.stringify(
        runInNewContext(PAGE_PAINT_ENTRIES_EXPRESSION, {
          performance: { getEntriesByType },
        }),
      ),
    )
    return { result: { type: 'object', value } }
  } catch (error) {
    return {
      result: { type: 'object', subtype: 'error' },
      exceptionDetails: {
        exceptionId: 1,
        text: String(error),
        lineNumber: 0,
        columnNumber: 0,
      },
    }
  }
}

/**
 * A stand-in page whose paint entries are named `paints`; every other entry type holds a navigation entry, so a read that asked for another type would see a list that is not empty.
 * @param paints - The names of the page's paint entries.
 * @returns The page's `getEntriesByType`.
 * @example pageWithPaints(['first-paint'])('paint') // => [{ name: 'first-paint', entryType: 'paint' }]
 */
function pageWithPaints(paints: string[]): EntriesByType {
  return (type) =>
    type === 'paint'
      ? paints.map((name) => ({ name, entryType: 'paint' }))
      : [{ name: 'entry-document', entryType: type }]
}

// Value: protects=Cycle 0170 /gstack-ship pass 1 (Codex structured P2: the harness compared the expression with the same constant and returned a canned answer, so a production expression that always answers [] stayed green): the real paint read run against a page with no paint entries reads as undrawn, so a server stop's timed-out image may be absent; fails_when=the expression asks for another entry type or does not list the entries, or the judgment does not take an empty list as undrawn; no_claim=Chrome's own paint timing
test('the paint read of a page that has drawn nothing yet reads as undrawn', () => {
  // Arrange
  const page = pageWithPaints([])
  // Act
  const read = evaluatePaintRead(page)
  // Assert
  assert.deepEqual(read.result.value, [])
  assert.equal(isUndrawnPaintRead(read), true)
})

// Value: protects=Cycle 0170 /gstack-ship pass 1 (Codex structured P2): the real paint read run against a page that drew its first paint reads as drawn, so a server stop's timed-out image stays failed and the run partial; fails_when=the expression answers [] whatever the page drew, or the judgment takes a named entry as undrawn; no_claim=Chrome's own paint timing
test('the paint read of a page that drew its first paint reads as drawn', () => {
  // Arrange
  const page = pageWithPaints(['first-paint'])
  // Act
  const read = evaluatePaintRead(page)
  // Assert
  assert.deepEqual(read.result.value, ['first-paint'])
  assert.equal(isUndrawnPaintRead(read), false)
})

// Value: protects=Cycle 0170 /gstack-ship pass 1 (Codex structured P2): a page whose performance.getEntriesByType throws (page code replaced it, or the API is missing) gives no answer that proves anything, so the read does not read as undrawn and the image stays failed; fails_when=a thrown read counts as undrawn; no_claim=what Chrome reports for the exception beyond exceptionDetails
test('a paint read whose getEntriesByType throws does not read as undrawn', () => {
  // Arrange
  const page: EntriesByType = () => {
    throw new TypeError('getEntriesByType is not a function')
  }
  // Act
  const read = evaluatePaintRead(page)
  // Assert
  assert.ok(read.exceptionDetails)
  assert.equal(isUndrawnPaintRead(read), false)
})

// Value: protects=Cycle 0170 Task 11: a read that failed or got no answer in time (the run hands undefined) does not read as undrawn; fails_when=a missing answer counts as undrawn; no_claim=the run's bound (stopImageUnavailable.test.ts covers it)
test('a paint read without an answer does not read as undrawn', () => {
  // Arrange
  const read = undefined
  // Act
  const undrawn = isUndrawnPaintRead(read)
  // Assert
  assert.equal(undrawn, false)
})

// Value: protects=Cycle 0170 /gstack-ship pass 3 (Codex structured P2): a debugger's proxy that answers the paint read with {} (no result) gives no answer that proves anything, so the read does not read as undrawn and the timed-out image stays failed and the run partial; fails_when=reading the missing result throws, which failed the capture and ended the run; no_claim=which proxies answer this way
test('a paint read answered without its result does not read as undrawn', () => {
  // Arrange
  const read = {}
  // Act
  const undrawn = isUndrawnPaintRead(read)
  // Assert
  assert.equal(undrawn, false)
})
