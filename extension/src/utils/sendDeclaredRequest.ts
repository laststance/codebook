import { request as httpRequest, type IncomingMessage } from 'node:http'
import type { Socket } from 'node:net'

import {
  NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS,
  NODE_SERVER_RESPONSE_READ_LIMIT_BYTES,
} from '../constants'
import type { RunId } from '../domainTypes'
import { StudyError } from '../errors'
import type { NodeServerRequestDeclaration } from '../nodeServerRequestSchemas'
import type { NodeServerResponse } from '../runtime'

import type { LoopbackHost } from './acceptsLoopbackConnection'
import type { AnswerEnd } from './carriedValues'
import {
  codebookRequestHeaderValue,
  type CodebookRequestRole,
} from './codebookRequestHeaderValue'
import { describeRedirectLocation } from './describeRedirectLocation'
import { redactSecretText } from './redactSecretText'
import { settledPartOf } from './settledPartOf'
import { shapeOpenBody } from './shapeOpenBody'
import { shapeResponseBody } from './shapeResponseBody'
import { shownResponseHeadersOf } from './shownResponseHeadersOf'

/** What {@link sendDeclaredRequest} sends and checks; the node-server run's `sendRequest` dependency takes the same input, with the request's role required. */
export type DeclaredRequestInput = {
  /** The loopback address that accepted at readiness. */
  host: LoopbackHost
  port: number
  request: NodeServerRequestDeclaration
  /** Sent as `x-codebook-run`, so the server's code can tell the request is the run's. */
  runId: RunId
  /** Which of the run's requests this is, sent as `x-codebook-request: <runId>/<requestRole>` ({@link codebookRequestHeaderValue}), so the server's request context tells the sign-in's work from the declared request's; every request of a node-server run names it, and without it no such header is sent. */
  requestRole?: CodebookRequestRole
  /** Called once the socket is connected and before any byte is written; it throws to refuse (the socket is then destroyed with zero bytes sent). */
  verifyPeer: (connection: {
    localPort: number
    remotePort: number
  }) => Promise<void>
  /**
   * Called synchronously after `verifyPeer` accepted the peer and immediately before the first request byte is handed to the socket; it throws to refuse (the socket is then destroyed with zero bytes sent). The run rechecks its declared stops here, because the peer check awaits a process lookup during which a stop may be withdrawn.
   */
  beforeWrite?: () => void
  /** Aborts the request: the socket is destroyed and `response` rejects with the signal's reason. */
  signal: AbortSignal
  /** Hides the run's private roots in the response body; applied before the body is cut for display ({@link shapeResponseBody}). */
  sanitize?: (text: string) => string
  /** A clock in milliseconds for `elapsedMs`; `performance.now` unless a test names its own. */
  now?: () => number
  /** Sent as the `Cookie` header when present (the sign-in session); no `Cookie` header otherwise. */
  cookie?: string
  /** The headers of the tokens the request carries, by name: values of earlier answers, held in memory only. */
  tokenHeaders?: Readonly<Record<string, string>>
  /** Called once with the body before any of it is shaped for display, so the run masks a token it holds and takes the values a later request needs; `end` says its status and whether it was longer than the read limit, so that `body` is only its beginning. May return a Promise to await a registration. */
  onBody?: (body: Buffer, end: AnswerEnd) => unknown
  /** Called once when the response headers arrive, before the body is read, with the raw `Set-Cookie` values (empty when none); may return a Promise to await exclusive secret registration before reading the body. */
  onSetCookie?: (values: readonly string[]) => unknown
  /** Called once when the response's status and headers are known and its body is about to be read, so the run can report a stream before it ends; from then on `responseSoFar` answers. */
  onHead?: (head: ResponseHead) => void
  /** Gives the part of an unfinished body that may be shown, up to the last point at which no secret can be cut in two ({@link settledPartOf}, which hides by shape alone when the caller names nothing). */
  settledPart?: (text: string) => string
  /** A number that changes whenever `settledPart` may give another part of the same text (a new value to mask, the end of a hold). */
  settledRevision?: () => number
}

/** What is known of a response before its body: its status and the headers the run shows. */
export type ResponseHead = Pick<
  NodeServerResponse,
  'status' | 'contentType' | 'headers' | 'location'
>

/** What {@link sendDeclaredRequest} gives its caller. */
export type SentDeclaredRequest = {
  written: Promise<void>
  response: Promise<NodeServerResponse>
  /** The response as far as it has arrived, `stillOpen`, once its headers are known; `undefined` before them and once it ended or failed. */
  responseSoFar: () => NodeServerResponse | undefined
}

/**
 * Reads a response body up to the read limit, destroying the socket there.
 * @param response - The incoming response.
 * @param onDone - Called with the bytes and whether the read was cut.
 * @param onClosedEarly - Called when the connection closes before the response is complete.
 * @returns How much has arrived so far, and those bytes.
 * @example const arrived = readBody(response, finish, fail); arrived.size() // => 0 before the first chunk
 */
function readBody(
  response: IncomingMessage,
  onDone: (bytes: Buffer, readCut: boolean) => void,
  onClosedEarly: () => void,
): { size: () => number; bytes: () => Buffer } {
  const chunks: Buffer[] = []
  let total = 0
  let finished = false
  response.on('data', (chunk: Buffer) => {
    if (finished) return
    chunks.push(chunk)
    total += chunk.length
    // Past the limit the read stops and the connection ends; a body of exactly the limit is complete, not cut.
    if (total > NODE_SERVER_RESPONSE_READ_LIMIT_BYTES) {
      finished = true
      onDone(
        Buffer.concat(chunks).subarray(
          0,
          NODE_SERVER_RESPONSE_READ_LIMIT_BYTES,
        ),
        true,
      )
      response.destroy()
    }
  })
  response.on('end', () => {
    if (finished) return
    finished = true
    onDone(Buffer.concat(chunks), false)
  })
  response.on('close', () => {
    if (!finished) onClosedEarly()
  })
  return { size: () => total, bytes: () => Buffer.concat(chunks) }
}

/**
 * Builds the headers of one request: Codebook's own, the run's identity, and the plain headers the request declares, which replace Codebook's `User-Agent` when they name one.
 * Called by {@link sendDeclaredRequest}. A request that declares no headers is sent with exactly the headers every version sent.
 * @param input - The sender's input.
 * @param body - The encoded body, if any.
 * @returns The headers in the order they are written.
 * @example requestHeadersOf({ port: 4100, runId: 'r1', request: { method: 'GET', path: '/', headers: { 'accept-language': 'xx' } } }, undefined)['accept-language'] // => 'xx'
 */
function requestHeadersOf(
  input: Pick<
    DeclaredRequestInput,
    'port' | 'request' | 'runId' | 'requestRole' | 'cookie' | 'tokenHeaders'
  >,
  body: Buffer | undefined,
): Record<string, string> {
  const declared = Object.entries(input.request.headers ?? {})
  const own: Array<[string, string | undefined]> = [
    ['Host', `localhost:${input.port}`],
    ['Accept-Encoding', 'identity'],
    ['Connection', 'close'],
    ['User-Agent', 'codebook'],
    ['x-codebook-run', input.runId],
    // Each request of the run names its own role, so the server's request context keeps the requests apart.
    [
      'x-codebook-request',
      input.requestRole === undefined
        ? undefined
        : codebookRequestHeaderValue(input.runId, input.requestRole),
    ],
    ['Cookie', input.cookie],
    ...Object.entries(input.tokenHeaders ?? {}),
    ['Content-Type', body && input.request.contentType],
    ['Content-Length', body && String(body.length)],
  ]
  const declaredNames = new Set(declared.map(([name]) => name.toLowerCase()))
  return Object.fromEntries([
    ...own.filter(
      (header): header is [string, string] =>
        header[1] !== undefined && !declaredNames.has(header[0].toLowerCase()),
    ),
    ...declared,
  ])
}

/**
 * Sends one declared request of the run to the server over a single new loopback connection and observes its response.
 * Why: the answer is only evidence if the bytes went to the launched server: after the socket connects and before any byte is written, `verifyPeer` must accept the peer, else the socket is destroyed with nothing sent. No retry, no reconnect, no proxy, no redirect; the 1 MiB read limit and the shaped, redacted body keep the response bounded and safe to relay.
 * Called by the node-server run for `codebook_action` `http-request`.
 * @param input - The address, port, declared request, run id, peer check, abort signal, clock, optional `Cookie` header value and optional `Set-Cookie` observer ({@link DeclaredRequestInput}).
 * @returns
 * - `written`: resolves when the request is written, or when an abort comes after it was handed to the socket (its bytes may be on the wire); rejects with the `verifyPeer` error (zero bytes sent), a `REQUEST_FAILED` error when the connection fails first, or the abort reason of an abort before any byte was handed over
 * - `response`: resolves with the observed response (4xx, 5xx and 3xx included); rejects with `StudyError('REQUEST_FAILED')` on a reset or close before a complete response, with the `verifyPeer` error when refused, or with the signal's reason on abort
 * - `responseSoFar`: the response as far as it has arrived, for one the server keeps open
 * @example
 * const { written, response } = sendDeclaredRequest({ host: '127.0.0.1', port: 4100, request: { method: 'GET', path: '/health' }, runId: 'r1', verifyPeer, signal })
 * await written
 * (await response).status // => 200
 */
export function sendDeclaredRequest(
  input: DeclaredRequestInput,
): SentDeclaredRequest {
  const now = input.now ?? (() => performance.now())
  const startedMs = now()
  const { request: declared } = input
  const body =
    declared.body === undefined ? undefined : Buffer.from(declared.body, 'utf8')
  let settled = false
  // Set once the request is handed to the socket: from then on its bytes may be on the wire.
  let handedToSocket = false
  let outgoing: ReturnType<typeof httpRequest> | undefined
  let resolveWritten!: () => void
  let rejectWritten!: (error: unknown) => void
  let resolveResponse!: (response: NodeServerResponse) => void
  let rejectResponse!: (error: unknown) => void
  const written = new Promise<void>((resolve, reject) => {
    resolveWritten = resolve
    rejectWritten = reject
  })
  const response = new Promise<NodeServerResponse>((resolve, reject) => {
    resolveResponse = resolve
    rejectResponse = reject
  })
  // A caller that awaits only one of the promises must not see an unhandled rejection of the other.
  written.catch(() => undefined)
  response.catch(() => undefined)

  /** Ends the request with one failure for both promises; later events are ignored. */
  const fail = (error: unknown): void => {
    if (settled) return
    settled = true
    input.signal.removeEventListener('abort', abort)
    rejectWritten(error)
    rejectResponse(error)
    outgoing?.destroy()
  }

  // Answers from the moment the response's headers are known until the response ended or failed.
  let readResponseSoFar: (() => NodeServerResponse) | undefined
  const responseSoFar = (): NodeServerResponse | undefined => {
    if (settled) return undefined
    try {
      return readResponseSoFar?.()
    } catch {
      // A body that cannot be prepared for display is reported once the response ends, as for any other.
      return undefined
    }
  }

  try {
    outgoing = httpRequest({
      host: input.host,
      port: input.port,
      method: declared.method,
      path: declared.path,
      agent: false,
      setHost: false,
      headers: requestHeadersOf(input, body),
    })
  } catch {
    fail(
      new StudyError(
        'REQUEST_FAILED',
        'The declared request could not be built; no byte was sent.',
      ),
    )
    return { written, response, responseSoFar }
  }

  function abort(): void {
    // A request already handed to the socket counts as written; the abort abandons only its response.
    if (handedToSocket) resolveWritten()
    fail(input.signal.reason)
  }
  if (input.signal.aborted) abort()
  else input.signal.addEventListener('abort', abort, { once: true })

  outgoing.once('error', (error: NodeJS.ErrnoException) =>
    fail(
      new StudyError(
        'REQUEST_FAILED',
        `The connection to the server failed before a response arrived (${error.code ?? 'error'}).`,
      ),
    ),
  )
  outgoing.once('socket', (socket: Socket) => {
    const verifyAndWrite = (): void => {
      void checkPeerThenWrite(socket)
    }
    if (socket.connecting) socket.once('connect', verifyAndWrite)
    else verifyAndWrite()
  })
  outgoing.once('response', (incoming: IncomingMessage) => {
    const contentType = incoming.headers['content-type']
    const { location } = incoming.headers
    const { sanitize = (text: string): string => text } = input
    /** The status and headers as the run shows them. */
    const describeHead = (): ResponseHead => {
      const shown = shownResponseHeadersOf(incoming.headers, sanitize)
      return {
        status: incoming.statusCode ?? 0,
        ...(contentType === undefined
          ? {}
          : {
              contentType: sanitize(redactSecretText(contentType)).slice(
                0,
                NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS,
              ),
            }),
        ...(shown ? { headers: shown } : {}),
        ...(location === undefined
          ? {}
          : {
              // An address often names what a cookie of the same answer holds (`/cart/<id>`).
              location: sanitize(
                describeRedirectLocation(location, input.port),
              ),
            }),
      }
    }
    const startReadingBody = (): void => {
      if (settled) return
      const headersMs = Math.round(now() - startedMs)
      /** Ends the exchange with the whole answer; a late call after an abort changes nothing. */
      const finish = (bytes: Buffer, readCut: boolean): void => {
        if (settled) return
        // Shape the body first: a throwing shaper or sanitizer must reject `response`, not leave it pending. The message says the server answered (a POST reached it) and never quotes the thrown error.
        let answer: NodeServerResponse
        try {
          answer = {
            ...describeHead(),
            body: shapeResponseBody(
              bytes,
              contentType,
              readCut,
              input.sanitize,
            ),
            bodyBytes: bytes.length,
            readCut,
            elapsedMs: Math.round(now() - startedMs),
          }
        } catch {
          fail(
            new StudyError(
              'REQUEST_FAILED',
              `The server answered with HTTP ${incoming.statusCode}, but Codebook could not prepare the response body for display.`,
            ),
          )
          return
        }
        settled = true
        input.signal.removeEventListener('abort', abort)
        resolveResponse(answer)
      }
      const arrived = readBody(
        incoming,
        (bytes, readCut) => {
          const { onBody } = input
          if (!onBody) {
            finish(bytes, readCut)
            return
          }
          // A token in the body is masked before the body is shaped, so its reader settles first.
          const status = incoming.statusCode ?? 0
          void (async () => onBody(bytes, { isCut: readCut, status }))().then(
            () => finish(bytes, readCut),
            () =>
              fail(
                new StudyError(
                  'REQUEST_FAILED',
                  `The server answered with HTTP ${incoming.statusCode}, but Codebook could not read what a later request takes out of its body.`,
                ),
              ),
          )
        },
        () =>
          fail(
            new StudyError(
              'REQUEST_FAILED',
              'The server closed the connection before a complete response arrived.',
            ),
          ),
      )
      let last: { answer: NodeServerResponse; revision: number } | undefined
      readResponseSoFar = () => {
        const revision = input.settledRevision?.() ?? 0
        // Shaping reads the whole body, so an answer is built again only when more has arrived or another part of it may be shown.
        if (
          last?.answer.bodyBytes !== arrived.size() ||
          last.revision !== revision
        )
          last = {
            revision,
            answer: {
              ...describeHead(),
              body: shapeOpenBody(
                arrived.bytes(),
                contentType,
                input.settledPart ?? ((text) => settledPartOf(text, {})),
              ),
              bodyBytes: arrived.size(),
              readCut: true,
              stillOpen: true,
              elapsedMs: headersMs,
            },
          }
        return last.answer
      }
      let head: ResponseHead
      try {
        head = describeHead()
      } catch {
        // Headers that cannot be prepared for display are reported once the response ends, as a body that cannot.
        return
      }
      input.onHead?.(head)
    }
    const failCookieHook = (): void => {
      fail(
        new StudyError(
          'REQUEST_FAILED',
          `The server answered with HTTP ${incoming.statusCode}, but Codebook could not process its session cookies.`,
        ),
      )
    }
    // Hand over the cookies before the body is read, so the sign-in session is known as soon as the headers arrive.
    // A throwing or rejecting cookie hook must reject `response`, not escape as an uncaught exception that leaves it pending; the message never quotes the thrown error.
    let cookieResult: unknown
    try {
      cookieResult = input.onSetCookie?.(incoming.headers['set-cookie'] ?? [])
    } catch {
      failCookieHook()
      return
    }
    if (
      cookieResult !== null &&
      typeof cookieResult === 'object' &&
      'then' in cookieResult &&
      typeof cookieResult.then === 'function'
    ) {
      const onEarlyClose = (): void => {
        if (!incoming.complete)
          fail(
            new StudyError(
              'REQUEST_FAILED',
              'The server closed the connection before a complete response arrived.',
            ),
          )
      }
      incoming.once('close', onEarlyClose)
      incoming.pause()
      void Promise.resolve(cookieResult).then(
        () => {
          incoming.off('close', onEarlyClose)
          if (settled) return
          if (incoming.aborted || (incoming.destroyed && !incoming.complete)) {
            fail(
              new StudyError(
                'REQUEST_FAILED',
                'The server closed the connection before a complete response arrived.',
              ),
            )
            return
          }
          // Attach body/end/close listeners BEFORE resuming so buffered chunks or synchronous end cannot be missed.
          startReadingBody()
          incoming.resume()
        },
        () => {
          incoming.off('close', onEarlyClose)
          failCookieHook()
        },
      )
      return
    }
    startReadingBody()
  })

  /**
   * Verifies the connected peer, then writes the request; a refused peer means zero bytes sent.
   * @param socket - The connected socket.
   */
  async function checkPeerThenWrite(socket: Socket): Promise<void> {
    const { localPort, remotePort } = socket
    try {
      if (localPort === undefined || remotePort === undefined)
        throw new StudyError(
          'REQUEST_FAILED',
          'The connection closed before the request was written.',
        )
      await input.verifyPeer({ localPort, remotePort })
    } catch (error) {
      // Nothing was written: end the socket and report the refusal.
      fail(error)
      return
    }
    if (settled || !outgoing) return
    // Nothing awaits between this check and the write: a refusal here sends zero bytes.
    try {
      input.beforeWrite?.()
    } catch (error) {
      fail(error)
      return
    }
    handedToSocket = true
    outgoing.end(body, resolveWritten)
  }

  return { written, response, responseSoFar }
}
