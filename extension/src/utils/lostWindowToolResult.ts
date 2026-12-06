import {
  ErrorCode,
  McpError,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js'

/**
 * The three sentences an editor's agent reads when the Codebook window behind an established stdio connection has gone away; {@link lostWindowToolResult} picks one, and the bridge ({@link runCursorMcpBridge}) throws `closed` for requests that are not tool calls.
 * Each one says what failed, whether the call ran, and the fix.
 */
export interface LostWindowWords {
  /** The error of a request refused because the bridge's stop began; replaces the Cursor bridge's sentence for every request, and answers a tool call that was never sent. */
  closed: string
  /** The answer to a tool call the window's server refused before any byte of it was sent: it did not run. */
  notRun: string
  /** The answer to a tool call whose connection was cut while it was in flight: the window may or may not have run it. */
  outcomeUnknown: string
}

/**
 * Says whether a network failure of the SDK's HTTP client is a refused connection, the one failure that proves no byte of the request was sent.
 * Node's `fetch` reports every network failure as `TypeError: fetch failed` and puts the system error (with its `code`) in `cause`.
 * @param error - What the request threw.
 * @returns `true` when `error`'s cause carries the code `ECONNREFUSED`.
 * @example
 * isConnectionRefused(new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) })) // => true
 */
function isConnectionRefused(error: Error): boolean {
  const { cause } = error
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'code' in cause &&
    cause.code === 'ECONNREFUSED'
  )
}

/**
 * Chooses the sentence for a request that failed because its window is gone, or `undefined` for any other failure.
 * @param error - What the forwarded request threw.
 * @param words - The sentences of the editor the bridge serves.
 * @returns
 * - `words.notRun` for the bridge's own stop (nothing was sent) and for a refused connection
 * - `words.outcomeUnknown` for a connection cut while the request was in flight (a network failure with another cause, or the stop closing the client under it)
 * - `undefined` for everything else: an HTTP refusal (401, 403), a server answer, a timeout, a cancelled call
 */
function lostWindowSentence(
  error: unknown,
  words: LostWindowWords,
): string | undefined {
  if (error instanceof McpError)
    return error.code === ErrorCode.ConnectionClosed
      ? words.outcomeUnknown
      : undefined
  if (!(error instanceof Error)) return undefined
  if (error.message === words.closed) return words.notRun
  // The SDK passes the network failure of `fetch` on as it is: a `TypeError` that names its system error as the cause. A `TypeError` without one is a defect of the code, not of the window.
  if (error instanceof TypeError && error.cause !== undefined)
    return isConnectionRefused(error) ? words.notRun : words.outcomeUnknown
  return undefined
}

/**
 * Turns the failure of a forwarded `tools/call` into an MCP error result when the Codebook window behind the connection is gone, so the agent reads what failed, whether the call ran and the fix instead of a transport message; called by {@link runCursorMcpBridge} for the editors that pass {@link LostWindowWords}.
 * @param error - What the forwarded call threw.
 * @param words - The sentences of the editor the bridge serves.
 * @returns The error result (`isError: true`, one text content) for a window that is gone.
 * @throws `error` itself for every other failure, so an HTTP refusal, a timeout or a cancelled call fails the request as before.
 * @example
 * lostWindowToolResult(new TypeError('fetch failed', { cause: refusedConnection }), words) // => { isError: true, content: [{ type: 'text', text: words.notRun }] }
 */
export function lostWindowToolResult(
  error: unknown,
  words: LostWindowWords,
): CallToolResult {
  const text = lostWindowSentence(error, words)
  if (text === undefined) throw error
  return { isError: true, content: [{ type: 'text', text }] }
}
