import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
  ErrorCode,
  McpError,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js'

/**
 * The three sentences an editor's agent reads when the Codebook window behind an established stdio connection has gone away; {@link lostWindowToolResult} picks one, and the bridge ({@link runCursorMcpBridge}) throws `closed` for requests that are not tool calls and `notRun` for a request it held back because the window's instance is gone.
 * Each one says what failed, whether the call ran, and the fix.
 */
export interface LostWindowWords {
  /** The error of a request refused because the bridge's stop began; replaces the Cursor bridge's sentence for every request, and answers a tool call that was never sent. */
  closed: string
  /** The answer to a request that did not run: the window's server refused the connection or refused it while it stopped, or the bridge saw that the window's instance is gone and sent nothing. The bridge throws it as the error of a request that is no tool call, and a tool call is answered with it as an error result. */
  notRun: string
  /** The answer to a tool call whose connection was cut while it was in flight: the window may or may not have run it. */
  outcomeUnknown: string
}

/** The code of a refused connection, the one failure that proves no byte of the request was sent. */
const CONNECTION_REFUSED_CODE = 'ECONNREFUSED'

/** The end of the SDK's error for Codebook's own HTTP 503: the body {@link startServer} answers every request with once its stop began, before it dispatches anything. */
const CODEBOOK_STOPPING_BODY = JSON.stringify({ error: 'Server stopping' })

/**
 * Says whether a failed request is Codebook's own refusal of a server whose stop began (HTTP 503 `Server stopping`), which the server answers before it dispatches anything, so the request did not run; called by {@link lostWindowSentence}.
 * @param error - What the forwarded request threw.
 * @returns `true` for a 503 whose body is exactly Codebook's `{"error":"Server stopping"}`; `false` for any other 503 (another program on the port says nothing about the call) and for every other failure.
 * @example
 * isCodebookStopping(new StreamableHTTPError(503, 'Error POSTing to endpoint: {"error":"Server stopping"}')) // => true
 */
function isCodebookStopping(error: Error): boolean {
  return (
    error instanceof StreamableHTTPError &&
    error.code === 503 &&
    error.message.endsWith(CODEBOOK_STOPPING_BODY)
  )
}

/**
 * The codes of a connection cut after the request may have been written, the failures of the window's server going away under a call: a connection reset or a broken pipe (system errors), and the closed socket of undici (the HTTP client behind `fetch`).
 * Any other code names a failure that says nothing about the window, so it is not listed: a descriptor shortage while connecting ({@link isFileDescriptorExhaustion}: `EMFILE` and `ENFILE`, which the Devin Desktop bridge also treats as a local failure), an invalid url.
 */
const CONNECTION_CUT_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
])

/**
 * Reads the system code that Node's `fetch` names as the cause of a network failure, which it reports as `TypeError: fetch failed` with the system error (and its `code`) in `cause`.
 * @param error - What the request threw.
 * @returns The `code` string of `error`'s cause; `undefined` when there is no cause, it is no object, or its code is no string.
 * @example
 * networkFailureCode(new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) })) // => 'ECONNREFUSED'
 */
function networkFailureCode(error: Error): string | undefined {
  const { cause } = error
  if (typeof cause !== 'object' || cause === null || !('code' in cause))
    return undefined
  return typeof cause.code === 'string' ? cause.code : undefined
}

/**
 * Chooses the sentence for a request that failed because its window is gone, or `undefined` for any other failure.
 * @param error - What the forwarded request threw.
 * @param words - The sentences of the editor the bridge serves.
 * @returns
 * - `words.notRun` for the bridge's own stop (nothing was sent), for a request the bridge held back because the window's instance is gone (its error carries `words.notRun` itself), for Codebook's own HTTP 503 of a server whose stop began ({@link isCodebookStopping}) and for a refused connection
 * - `words.outcomeUnknown` for a connection cut while the request was in flight (a network failure whose cause is a code of {@link CONNECTION_CUT_CODES}, or the stop closing the client under it)
 * - `undefined` for everything else: an HTTP refusal (401, 403), a server answer, a timeout, a cancelled call, a network failure with any other cause (a descriptor shortage, an invalid url), a `TypeError` without a cause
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
  if (
    error.message === words.closed ||
    error.message === words.notRun ||
    isCodebookStopping(error)
  )
    return words.notRun
  // The SDK passes the network failure of `fetch` on as it is: a `TypeError` that names its system error as the cause. A `TypeError` without a cause is a defect of the code, and one whose cause is no cut connection is a failure of this machine, not of the window.
  if (!(error instanceof TypeError)) return undefined
  const code = networkFailureCode(error)
  if (code === CONNECTION_REFUSED_CODE) return words.notRun
  if (code !== undefined && CONNECTION_CUT_CODES.has(code))
    return words.outcomeUnknown
  return undefined
}

/**
 * Turns the failure of a forwarded `tools/call` into an MCP error result when the Codebook window behind the connection is gone, so the agent reads what failed, whether the call ran and the fix instead of a transport message; called by {@link runCursorMcpBridge} for the editors that pass {@link LostWindowWords}.
 * A call the bridge held back, because the window's instance is gone or a session it tried to reopen for the call found none, arrives here as the error that carries `words.notRun`, and is answered with that sentence.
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
