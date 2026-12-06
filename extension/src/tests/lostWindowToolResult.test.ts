import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'

import {
  lostWindowToolResult,
  type LostWindowWords,
} from '../utils/lostWindowToolResult'

const WORDS: LostWindowWords = {
  closed: 'the bridge has closed',
  notRun: 'the call did not run',
  outcomeUnknown: 'the outcome of the call is unknown',
}

/**
 * Makes the failure `fetch` throws for a network error: a `TypeError` whose cause is the system error with its `code`.
 * @param code - The system error's `code`.
 * @returns The error the SDK's HTTP client passes on.
 */
function networkFailure(code: string): TypeError {
  return new TypeError('fetch failed', {
    cause: Object.assign(new Error(`connect ${code}`), { code }),
  })
}

// Value: protects=the agent reading "did not run" for a tool call whose connection was refused, the one network failure that proves no byte of the request left; fails_when=a refused connection is answered as an unknown outcome or thrown; no_claim=a real refused connection (the chain test starts a real bridge and stops its server)
test('a refused connection answers an error result that says the call did not run', () => {
  // Arrange
  const refused = networkFailure('ECONNREFUSED')
  // Act
  const result = lostWindowToolResult(refused, WORDS)
  // Assert
  assert.deepEqual(result, {
    isError: true,
    content: [{ type: 'text', text: 'the call did not run' }],
  })
})

// Value: protects=the agent never reading "did not run" for a call whose connection was reset or closed after the request was sent: it may have run; fails_when=any network failure other than a refused connection is answered as "did not run", or thrown; no_claim=which system code each platform reports for a cut connection
test('a connection reset while the call runs answers an error result that says the outcome is unknown', () => {
  // Arrange
  const reset = networkFailure('ECONNRESET')
  // Act
  const result = lostWindowToolResult(reset, WORDS)
  // Assert
  assert.deepEqual(result, {
    isError: true,
    content: [{ type: 'text', text: 'the outcome of the call is unknown' }],
  })
})

// Value: protects=the agent never reading "did not run" for a call whose HTTP answer was cut off after its headers (undici reports `terminated` with its socket error as the cause); fails_when=a socket error without the code of a refusal is answered as "did not run"; no_claim=the wording of undici's message
test('an answer cut off in the middle answers an error result that says the outcome is unknown', () => {
  // Arrange
  const terminated = new TypeError('terminated', {
    cause: Object.assign(new Error('other side closed'), {
      code: 'UND_ERR_SOCKET',
    }),
  })
  // Act
  const result = lostWindowToolResult(terminated, WORDS)
  // Assert
  assert.deepEqual(result, {
    isError: true,
    content: [{ type: 'text', text: 'the outcome of the call is unknown' }],
  })
})

// Value: protects=a request refused because the bridge's own stop began being answered as "did not run" (nothing was sent for it); fails_when=the stop's error is thrown, or answered as an unknown outcome; no_claim=a stop that reaches a live client (stdin has ended by then)
test("a request refused after the bridge's own stop began answers an error result that says the call did not run", () => {
  // Arrange
  const refusedByStop = new Error('the bridge has closed')
  // Act
  const result = lostWindowToolResult(refusedByStop, WORDS)
  // Assert
  assert.deepEqual(result, {
    isError: true,
    content: [{ type: 'text', text: 'the call did not run' }],
  })
})

// Value: protects=a call that the bridge's stop interrupted in flight (the SDK client closes under it) being answered as an unknown outcome, not as "did not run"; fails_when=`Connection closed` is thrown or answered as "did not run"; no_claim=the SDK's own text for the error
test('a call interrupted by the closing of the bridge answers an error result that says the outcome is unknown', () => {
  // Arrange
  const interrupted = new McpError(
    ErrorCode.ConnectionClosed,
    'Connection closed',
  )
  // Act
  const result = lostWindowToolResult(interrupted, WORDS)
  // Assert
  assert.deepEqual(result, {
    isError: true,
    content: [{ type: 'text', text: 'the outcome of the call is unknown' }],
  })
})

// Value: protects=the bridge's refusal handling for an HTTP 403 (a removed setup or a rotated token): the answer of a window that is up stays a thrown error, never "the window is gone"; fails_when=a 401 or 403 becomes an error result; no_claim=the refusal check of the Devin Desktop bridge
test('an HTTP 403 of the window is thrown unchanged', () => {
  // Arrange
  const refusal = new StreamableHTTPError(403, 'Forbidden')
  // Act / Assert
  assert.throws(
    () => lostWindowToolResult(refusal, WORDS),
    (error) => error === refusal,
  )
})

// Value: protects=the one replay of the exact 404 `Unknown MCP session`, whose failure after the replay stays the server's own answer; fails_when=a 404 becomes an error result that tells the agent the window is gone; no_claim=the replay itself (the bridge tests cover it)
test('an HTTP 404 for an unknown session is thrown unchanged', () => {
  // Arrange
  const unknownSession = new StreamableHTTPError(404, 'Unknown MCP session')
  // Act / Assert
  assert.throws(
    () => lostWindowToolResult(unknownSession, WORDS),
    (error) => error === unknownSession,
  )
})

// Value: protects=a slow window that does not answer in time being no lost window: the request timeout stays a thrown error; fails_when=a request timeout is answered as a gone window; no_claim=the length of the timeout
test('a request timeout is thrown unchanged', () => {
  // Arrange
  const timeout = new McpError(ErrorCode.RequestTimeout, 'Request timed out')
  // Act / Assert
  assert.throws(
    () => lostWindowToolResult(timeout, WORDS),
    (error) => error === timeout,
  )
})

// Value: protects=a defect of the code (a `TypeError` that names no system error) staying visible as a thrown error instead of being worded as a lost window; fails_when=any TypeError becomes "the window is gone"; no_claim=every shape of defect
test('a TypeError that names no system error is thrown unchanged', () => {
  // Arrange
  const defect = new TypeError(
    "Cannot read properties of undefined (reading 'x')",
  )
  // Act / Assert
  assert.throws(
    () => lostWindowToolResult(defect, WORDS),
    (error) => error === defect,
  )
})
