import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'

import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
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

// Value: protects=the agent never reading "the window is gone" for a call that never ran because this process ran out of file descriptors while the bridge connected (the window is alive and only a later call can succeed): the failure stays a thrown error; fails_when=EMFILE is answered as an unknown outcome or as "did not run"; no_claim=that Node reports EMFILE the same way on every platform
test('a connection this process could not open for lack of file descriptors is thrown unchanged', () => {
  // Arrange
  const outOfDescriptors = networkFailure('EMFILE')
  // Act / Assert
  assert.throws(
    () => lostWindowToolResult(outOfDescriptors, WORDS),
    (error) => error === outOfDescriptors,
  )
})

// Value: protects=the same for the system-wide limit: ENFILE at connect time says nothing about the window; fails_when=ENFILE is answered as an unknown outcome or as "did not run"; no_claim=that Node reports ENFILE the same way on every platform
test('a connection the system could not open for lack of file descriptors is thrown unchanged', () => {
  // Arrange
  const systemOutOfDescriptors = networkFailure('ENFILE')
  // Act / Assert
  assert.throws(
    () => lostWindowToolResult(systemOutOfDescriptors, WORDS),
    (error) => error === systemOutOfDescriptors,
  )
})

// Value: protects=a `TypeError` of an invalid endpoint url (`fetch` names it with the cause code ERR_INVALID_URL) staying visible as a defect of the setup, never worded as a lost window; fails_when=any code the allowlist does not name is answered as an unknown outcome; no_claim=every code Node's URL parser can report
test('an invalid url failure of the HTTP client is thrown unchanged', () => {
  // Arrange
  const invalidUrl = new TypeError('Failed to parse URL from not a url', {
    cause: Object.assign(new TypeError('Invalid URL'), {
      code: 'ERR_INVALID_URL',
    }),
  })
  // Act / Assert
  assert.throws(
    () => lostWindowToolResult(invalidUrl, WORDS),
    (error) => error === invalidUrl,
  )
})

// Value: protects=a `TypeError` whose cause is no error object (a bare string here) staying a thrown error: only a cause that names a system code of a cut connection says the window is gone; fails_when=any TypeError that has a cause becomes "the outcome is unknown"; no_claim=every shape a cause can take
test('a TypeError whose cause is not an error object is thrown unchanged', () => {
  // Arrange
  const unexplained = new TypeError('fetch failed', { cause: 'socket hang up' })
  // Act / Assert
  assert.throws(
    () => lostWindowToolResult(unexplained, WORDS),
    (error) => error === unexplained,
  )
})

// Value: protects=the agent reading "the outcome is unknown" for a call whose connection broke on write (the request may have been read first); fails_when=EPIPE is thrown or answered as "did not run"; no_claim=which platform reports EPIPE rather than ECONNRESET
test('a broken pipe while the call runs answers an error result that says the outcome is unknown', () => {
  // Arrange
  const brokenPipe = networkFailure('EPIPE')
  // Act
  const result = lostWindowToolResult(brokenPipe, WORDS)
  // Assert
  assert.deepEqual(result, {
    isError: true,
    content: [{ type: 'text', text: 'the outcome of the call is unknown' }],
  })
})

// Value: protects=the agent reading "the outcome is unknown" for a call whose connection undici had already closed under it; fails_when=UND_ERR_CLOSED is thrown or answered as "did not run"; no_claim=the wording of undici's message
test('a connection undici closed under the call answers an error result that says the outcome is unknown', () => {
  // Arrange
  const closedByClient = networkFailure('UND_ERR_CLOSED')
  // Act
  const result = lostWindowToolResult(closedByClient, WORDS)
  // Assert
  assert.deepEqual(result, {
    isError: true,
    content: [{ type: 'text', text: 'the outcome of the call is unknown' }],
  })
})

// Value: protects=the agent reading "did not run" for a call the bridge held back because the window's descriptor no longer names the instance it connected to (the bridge throws the did-not-run sentence itself, and no network failure is involved); fails_when=the held-back call is thrown, answered as a success, as an unknown outcome, or without the isError flag; no_claim=when the bridge holds a call back (the bridge chain tests cover that)
test('a call held back before it was sent answers an error result that says the call did not run', () => {
  // Arrange
  const words: LostWindowWords = {
    closed: 'the bridge has closed',
    notRun: 'the call did not run',
    outcomeUnknown: 'the outcome of the call is unknown',
  }
  // Act
  const result = lostWindowToolResult(new Error(words.notRun), words)
  // Assert
  assert.deepEqual(result, {
    isError: true,
    content: [{ type: 'text', text: 'the call did not run' }],
  })
})

/**
 * Sends one `tools/call` through the SDK's HTTP client to a loopback server that answers every request with the given status and body, and returns what the send threw, so a test reads the exact error the bridge's forwarding receives.
 * @param context - The test context; its cleanup closes the server.
 * @param status - The HTTP status the server answers.
 * @param body - The body the server answers with, as JSON.
 * @returns What the client transport's send rejected with.
 */
async function failureOfAnswer(
  context: { after: (callback: () => Promise<void>) => void },
  status: number,
  body: unknown,
): Promise<unknown> {
  const listener = createServer((incoming, outgoing) => {
    incoming.resume()
    incoming.on('end', () => {
      outgoing.writeHead(status, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        connection: 'close',
      })
      outgoing.end(JSON.stringify(body))
    })
  })
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
  context.after(
    () => new Promise<void>((resolve) => listener.close(() => resolve())),
  )
  const { port } = listener.address() as AddressInfo
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${port}/mcp`),
  )
  await transport.start()
  try {
    await transport.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'codebook_status', arguments: {} },
    })
    return undefined
  } catch (error) {
    return error
  } finally {
    await transport.close()
  }
}

// Value: protects=an Antigravity agent whose call reached a window whose Codebook server was stopping: the server refuses every request with HTTP 503 `Server stopping` before it dispatches anything, so the call did not run and the agent reads the did-not-run result with its fix; fails_when=Codebook's own 503 is thrown as a bare HTTP error, or answered as an unknown outcome; no_claim=the moment the server begins to stop (its own tests cover when it answers 503)
test("Codebook's own HTTP 503 of a stopping server answers an error result that says the call did not run", async (context) => {
  // Arrange
  const stopping = await failureOfAnswer(context, 503, {
    error: 'Server stopping',
  })
  // Act
  const result = lostWindowToolResult(stopping, WORDS)
  // Assert
  assert.deepEqual(result, {
    isError: true,
    content: [{ type: 'text', text: 'the call did not run' }],
  })
})

// Value: protects=the did-not-run answer staying exact to Codebook's own refusal: a 503 with any other body (a proxy or another program that answers on the port) says nothing about whether the call ran, so it stays a thrown error; fails_when=every 503 becomes "did not run"; no_claim=what other programs answer
test('an HTTP 503 with another body is thrown unchanged', async (context) => {
  // Arrange
  const unavailable = await failureOfAnswer(context, 503, {
    error: 'Service Unavailable',
  })
  // Act / Assert
  assert.throws(
    () => lostWindowToolResult(unavailable, WORDS),
    (error) => error === unavailable,
  )
})
