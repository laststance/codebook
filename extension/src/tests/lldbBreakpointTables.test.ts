import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { LldbBreakpointTables } from '../utils/lldbBreakpointTables'

const PRICE = '/repo/Sources/Price.swift'
const TESTS = '/repo/Tests/main.swift'

/** What `lldb-dap` says to one `setBreakpoints`: one breakpoint of this id on this line. */
function answerTo(
  seq: number,
  breakpoint: { id: number; line: number },
): DebugProtocol.Response {
  return {
    seq: 100 + seq,
    type: 'response',
    request_seq: seq,
    success: true,
    command: 'setBreakpoints',
    body: { breakpoints: [{ ...breakpoint, verified: true }] },
  }
}

/** A later word of `lldb-dap` about one breakpoint. */
function changeOf(
  breakpoint: DebugProtocol.Breakpoint,
): DebugProtocol.BreakpointEvent {
  return {
    seq: 200,
    type: 'event',
    event: 'breakpoint',
    body: { reason: 'changed', breakpoint },
  }
}

// Protects from: a stop that the editor shows as another breakpoint, or as bound although the debugger took it back, once it was armed again under a new id.
test('a later word about a stop that was armed again reaches the editor under the id it knows, and counts for the binding', () => {
  // Arrange
  const tables = new LldbBreakpointTables(
    [
      { index: 0, realPath: PRICE, line: 8 },
      { index: 1, realPath: TESTS, line: 13 },
    ],
    { stopIndex: 1, isHidden: true },
    () => false,
  )
  tables.take({
    seq: 1,
    type: 'request',
    command: 'setBreakpoints',
    arguments: { source: { path: PRICE }, breakpoints: [{ line: 8 }] },
  })
  tables.translate(answerTo(1, { id: 5, line: 8 }))
  tables.rewrite(PRICE, 2)
  tables.translate(answerTo(2, { id: 9, line: 8 }))
  const boundLine = tables.unboundLine()

  // Act
  const shown = tables.translate(
    changeOf({ id: 9, verified: false, line: 8 }),
  ) as DebugProtocol.BreakpointEvent
  const withoutId = changeOf({ verified: true })

  // Assert
  assert.equal(boundLine, undefined)
  assert.equal(shown.body.breakpoint.id, 5)
  assert.equal(tables.stopOf(5), 0)
  assert.equal(tables.unboundLine(), 8)
  assert.equal(tables.translate(withoutId), withoutId)
})
