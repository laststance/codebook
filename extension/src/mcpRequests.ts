import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js'

import {
  HTTP_BODY_LIMIT_BYTES,
  HTTP_READ_TIMEOUT_MS,
  MAX_IN_FLIGHT_REQUESTS,
} from './constants'
import { DEVIN_BRIDGE_NOT_SET_UP_SENTENCE } from './devinWindowSentences'
import type { McpSession, McpSessions } from './mcpSessions'
import { createProtocol } from './protocol'
import type { StudyService } from './service'
import { isDevinBridgeRequestRefused } from './utils/isDevinBridgeRequestRefused'

/** A request that is answered before it reaches the MCP boundary: its HTTP status and the reason the client reads. */
interface HttpRefusal {
  status: number
  reason: string
  /** The methods a 405 names. */
  allow?: string
}

// The refusals that more than one check answers with.
const UNAUTHORIZED: HttpRefusal = {
  status: 401,
  reason:
    'Unauthorized. Copy the current connection from the editor after restart.',
}
const STOPPING: HttpRefusal = { status: 503, reason: 'Server stopping' }
const DEVIN_NOT_SET_UP: HttpRefusal = {
  status: 403,
  reason: DEVIN_BRIDGE_NOT_SET_UP_SENTENCE,
}
const SESSION_LIMIT: HttpRefusal = {
  status: 429,
  reason:
    'MCP session limit exceeded; every session has a request in flight. Retry after one completes.',
}

/** Answers a fixed HTTP failure without echoing credentials; does nothing once an answer was begun. @example rejectHttp(response, { status: 404, reason: 'Unknown endpoint' }) */
function rejectHttp(response: ServerResponse, refusal: HttpRefusal): void {
  if (response.headersSent || response.destroyed) return
  if (refusal.allow) response.setHeader('allow', refusal.allow)
  response.writeHead(refusal.status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    connection: 'close',
  })
  response.end(JSON.stringify({ error: refusal.reason }))
}

/**
 * Enforces an absolute bounded body read; called only after authorization.
 * @param request - The authorized request.
 * @param response - Receives the 4xx failure of a bad body.
 * @param onChunk - Test seam: called with each received chunk, so a test can wait until the server has the start of a body.
 * @example await readBody(request, response, onBodyChunk)
 */
async function readBody(
  request: IncomingMessage,
  response: ServerResponse,
  onChunk?: () => void,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0,
      settled = false
    const finish = (error?: Error, value?: unknown): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      request.removeListener('data', onData)
      request.removeListener('end', onEnd)
      request.removeListener('error', onError)
      request.removeListener('aborted', onAbort)
      if (error) reject(error)
      else resolve(value)
    }
    const onError = (error: Error): void => finish(error)
    const onAbort = (): void => finish(new Error('Request aborted'))
    const onData = (chunk: Buffer): void => {
      onChunk?.()
      size += chunk.length
      if (size > HTTP_BODY_LIMIT_BYTES) {
        rejectHttp(response, { status: 413, reason: 'Request body too large' })
        request.resume()
        finish(new Error('Body limit'))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = (): void => {
      try {
        finish(undefined, JSON.parse(Buffer.concat(chunks).toString()))
      } catch {
        rejectHttp(response, { status: 400, reason: 'Invalid JSON' })
        finish(new Error('Invalid JSON'))
      }
    }
    const timer = setTimeout(() => {
      rejectHttp(response, {
        status: 408,
        reason: 'Request body deadline exceeded',
      })
      finish(new Error('Body timeout'))
      request.destroy()
    }, HTTP_READ_TIMEOUT_MS)
    request.on('data', onData)
    request.once('end', onEnd)
    request.once('error', onError)
    request.once('aborted', onAbort)
  })
}

/** What {@link McpRequests} asks of the server it answers for. */
interface McpRequestsServer {
  /** The study service the sessions talk to. */
  service: StudyService
  /** The sessions of the server. */
  sessions: McpSessions
  /** Compares a header with the token that is current now: a rotation committed while a body was read changes the answer. */
  hasCurrentToken: (authorization: string | undefined) => boolean
  /** The clock; tests replace it. */
  now: () => number
  /** Tells whether this window's Devin AI chat mark is on; without it no request is refused for its header (Cursor's window, tests). */
  isDevinChatEnabled?: () => boolean
  /** Test seam: called whenever a request body chunk arrives. */
  onBodyChunk?: () => void
}

/**
 * Answers the HTTP requests of one server: refuses what may not reach the MCP boundary, opens a session for an initialization and hands every other request to its own.
 * Created by {@link startServer}, which gives it the address once the server listens.
 * @example const requests = new McpRequests({ service, sessions, hasCurrentToken, now }); requests.origin = 'http://127.0.0.1:4100'
 */
export class McpRequests {
  /** The server's own address, the only host and origin a request may name. */
  origin = ''
  /** `true` once the server closes: every later request is refused. */
  stopping = false
  private inFlight = 0

  constructor(private readonly server: McpRequestsServer) {}

  /**
   * Answers one request.
   * @param request - The request.
   * @param response - Receives the MCP answer, or the refusal; a failure inside answers 500.
   * @example await requests.answer(request, response)
   */
  async answer(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    try {
      const refusal =
        this.refusalOnArrival(request) ?? (await this.serve(request, response))
      if (refusal) rejectHttp(response, refusal)
    } catch {
      rejectHttp(response, {
        status: 500,
        reason: 'MCP request failed; reconnect and inspect existing run state.',
      })
    }
  }

  /**
   * Names why a request may not even send its body; asked by {@link answer} first.
   * @param request - The request, of which only the head was read.
   * @returns The refusal, authorization before anything else; `undefined` for a request that is read further.
   * @example this.refusalOnArrival(requestWithoutBearer)?.status // => 401
   */
  private refusalOnArrival(request: IncomingMessage): HttpRefusal | undefined {
    const { authorization, host, origin = this.origin } = request.headers
    if (!this.server.hasCurrentToken(authorization)) return UNAUTHORIZED
    if (host !== new URL(this.origin).host || origin !== this.origin)
      return { status: 403, reason: 'Host or Origin is not allowed' }
    if (request.url !== '/mcp')
      return { status: 404, reason: 'Unknown endpoint' }
    if (this.stopping) return STOPPING
    if (request.method !== 'POST' && request.method !== 'DELETE')
      return {
        status: 405,
        reason: 'No standalone notification stream',
        allow: 'POST, DELETE',
      }
    if (this.inFlight >= MAX_IN_FLIGHT_REQUESTS)
      return { status: 429, reason: 'Concurrent request limit exceeded' }
    return undefined
  }

  /**
   * Reads an admitted request's body and hands the request to its session, a new one for an initialization; called by {@link answer}.
   * @param request - The request.
   * @param response - Receives the session's answer.
   * @returns The refusal when the request reached no session; `undefined` once a session answered.
   * @example await this.serve(request, response)
   */
  private async serve(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<HttpRefusal | undefined> {
    this.inFlight += 1
    try {
      const body =
        request.method === 'POST'
          ? await readBody(request, response, this.server.onBodyChunk)
          : undefined
      if (this.stopping) return STOPPING
      // A token committed during the body read (a rolled-back setup) refuses this request before any session is reserved.
      if (!this.server.hasCurrentToken(request.headers.authorization))
        return UNAUTHORIZED
      const sessionId = request.headers['mcp-session-id']
      const isInitialization =
        sessionId === undefined &&
        request.method === 'POST' &&
        isInitializeRequest(body)
      const refusal = isInitialization
        ? this.refusalOfInitialization(request)
        : undefined
      if (refusal) return refusal
      const session = isInitialization
        ? await this.openSession()
        : this.server.sessions.find(sessionId)
      if (!session)
        return {
          status: 404,
          reason:
            'Unknown MCP session. Initialize a new transport, then read codebook_status.',
        }
      return await this.dispatch(session, request, response, body)
    } finally {
      this.inFlight -= 1
    }
  }

  /**
   * Names why an initialization gets no session; asked by {@link serve} before one is reserved or an idle one is replaced: a refused Devin initialization must not push another client's idle session out.
   * The limit is an early refusal only, so that a request without a place builds no transport; the place itself is taken at the dispatch.
   * @param request - The initialization.
   * @returns The refusal, or `undefined`.
   * @example this.refusalOfInitialization(devinRequest)?.status // => 403 while the AI chat mark is off
   */
  private refusalOfInitialization(
    request: IncomingMessage,
  ): HttpRefusal | undefined {
    const { isDevinChatEnabled, sessions } = this.server
    if (isDevinBridgeRequestRefused(request.headers, isDevinChatEnabled))
      return DEVIN_NOT_SET_UP
    return sessions.hasPlace() ? undefined : SESSION_LIMIT
  }

  /**
   * Reserves a session and connects its transport; called by {@link serve} for an initialization.
   * @returns The connected session, which has no id until its transport answered the initialization.
   * @throws What the connection throws, after the reserved place was given back.
   * @example const session = await this.openSession()
   */
  private async openSession(): Promise<McpSession> {
    const { sessions, service, now } = this.server
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      enableJsonResponse: true,
      onsessioninitialized: (id) => sessions.start(id, session),
      onsessionclosed: (id) => sessions.end(id),
      allowedHosts: [new URL(this.origin).host],
      allowedOrigins: [this.origin],
      enableDnsRebindingProtection: true,
    })
    const session: McpSession = {
      transport,
      protocol: createProtocol(service),
      lastSeen: now(),
      active: 0,
    }
    sessions.reserve(session)
    try {
      await session.protocol.connect(transport)
    } catch (error) {
      // One scope from the reserved slot to the connected session: whatever fails in between gives the slot back.
      sessions.release(session)
      await session.protocol.close()
      throw error
    }
    const priorClose = transport.onclose
    transport.onclose = (): void => {
      priorClose?.()
      sessions.release(session)
      if (transport.sessionId) sessions.end(transport.sessionId)
    }
    return session
  }

  /**
   * Checks a request once more and hands it to its session, with no wait between the two; called by {@link serve}.
   * @param session - The session the request belongs to.
   * @param request - The request.
   * @param response - Receives the session's answer.
   * @param body - The parsed body; `undefined` for a `DELETE`.
   * @returns The refusal when something changed while the body was read or the transport connected; `undefined` once the session answered.
   * @example await this.dispatch(session, request, response, body)
   */
  private async dispatch(
    session: McpSession,
    request: IncomingMessage,
    response: ServerResponse,
    body: unknown,
  ): Promise<HttpRefusal | undefined> {
    const { sessions, now } = this.server
    if (this.stopping) {
      await session.protocol.close()
      return STOPPING
    }
    const isInitialization = sessions.isReserved(session)
    const refusal =
      this.refusalAtDispatch(request) ??
      (isInitialization && !sessions.admit(session) ? SESSION_LIMIT : undefined)
    if (refusal) {
      // An initialization reserved the session (it has no id yet): give the slot back.
      if (isInitialization) {
        sessions.release(session)
        // Best effort: a failed close of the reserved session must not turn the refusal into a 500.
        await session.protocol.close().catch(() => undefined)
      }
      return refusal
    }
    session.lastSeen = now()
    session.active += 1
    try {
      await session.transport.handleRequest(request, response, body)
    } finally {
      session.active -= 1
      session.lastSeen = now()
      if (!session.transport.sessionId) {
        sessions.release(session)
        await session.protocol.close()
      }
    }
    return undefined
  }

  /**
   * Names what changed for a request since it was admitted: a rotation committed while the transport connected must not let the old token through, and a Devin bridge request is refused once this window's AI chat mark is off, also one whose body was held open across the unmark.
   * Asked by {@link dispatch}, with no wait up to the hand-over.
   * @param request - The request.
   * @returns The refusal, or `undefined`.
   * @example this.refusalAtDispatch(requestWithOldToken)?.status // => 401
   */
  private refusalAtDispatch(request: IncomingMessage): HttpRefusal | undefined {
    const { hasCurrentToken, isDevinChatEnabled } = this.server
    if (!hasCurrentToken(request.headers.authorization)) return UNAUTHORIZED
    return isDevinBridgeRequestRefused(
      request.headers,
      isDevinChatEnabled,
      request.method,
    )
      ? DEVIN_NOT_SET_UP
      : undefined
  }
}
