import type { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'

import { MAX_SESSIONS } from './constants'
import type { createProtocol } from './protocol'

/** One client's MCP session: its transport, its protocol server, when it was last asked and how many of its requests are under way. */
export interface McpSession {
  transport: StreamableHTTPServerTransport
  protocol: ReturnType<typeof createProtocol>
  lastSeen: number
  active: number
}

/**
 * The MCP sessions of one server, each from the reservation of its place to its end: reserved while its transport connects, admitted once its initialization goes to the transport, live once the transport gave it an id.
 * Created by {@link startServer}; every step is synchronous, so two initializations never take the same place and live and admitted sessions together never exceed {@link MAX_SESSIONS}.
 * @example new McpSessions().find('unknown') // => undefined
 */
export class McpSessions {
  private readonly live = new Map<string, McpSession>()
  private readonly reserved = new Set<McpSession>()
  private readonly admitted = new Set<McpSession>()

  /** Gives the live session that a request's header names, for its dispatch. @example sessions.find(request.headers['mcp-session-id']) */
  find(id: string | string[] | undefined): McpSession | undefined {
    return typeof id === 'string' ? this.live.get(id) : undefined
  }

  /** Keeps a new session until it is live or gone, so that a close of the server ends it too. @example sessions.reserve(session) */
  reserve(session: McpSession): void {
    this.reserved.add(session)
  }

  /** Tells whether a session still waits for its id, so the request at hand is its initialization. @example sessions.isReserved(session) // => true until its transport gave it an id */
  isReserved(session: McpSession): boolean {
    return this.reserved.has(session)
  }

  /**
   * Tells whether an initialization could take a place now, so that one that cannot builds no transport.
   * @returns `false` when every place is taken by a session with a request under way.
   * @example new McpSessions().hasPlace() // => true
   */
  hasPlace(): boolean {
    return (
      this.live.size + this.admitted.size < MAX_SESSIONS ||
      [...this.live.values()].some((candidate) => !candidate.active)
    )
  }

  /**
   * Gives a reserved session its place in one step: at the limit the least recently seen idle session leaves at once, so a request for it answers Unknown MCP session.
   * @param session - The reserved session whose initialization is dispatched next.
   * @returns `false` when every session has a request under way.
   * @example sessions.admit(session) // => true while a place is free
   */
  admit(session: McpSession): boolean {
    if (this.live.size + this.admitted.size < MAX_SESSIONS) {
      this.admitted.add(session)
      return true
    }
    const replaced = this.takeLeastRecentlySeen()
    if (!replaced) return false
    this.admitted.add(session)
    // Best effort close, not awaited: no client can reach it any more, its failed close must not refuse the new client, and an await here would let the final checks go stale before dispatch.
    void replaced.protocol.close().catch(() => undefined)
    return true
  }

  /** Makes a session live under the id its transport gave it. @example sessions.start(id, session) */
  start(id: string, session: McpSession): void {
    this.release(session)
    this.live.set(id, session)
  }

  /** Gives back the place of a session that never became live. @example sessions.release(session) */
  release(session: McpSession): void {
    this.reserved.delete(session)
    this.admitted.delete(session)
  }

  /** Forgets a live session whose client or transport ended it. @example sessions.end(id) */
  end(id: string): void {
    this.live.delete(id)
  }

  /** Lists the live sessions that nobody asked since a time and that have no request under way, for the expiry. @example sessions.idleSince(now() - SESSION_IDLE_TIMEOUT_MS) */
  idleSince(time: number): McpSession[] {
    return [...this.live.values()].filter(
      (session) => !session.active && session.lastSeen <= time,
    )
  }

  /** Lists every session, the ones without an id included, for the close of the server. @example sessions.all().length // => 0 before the first client */
  all(): McpSession[] {
    return [...this.live.values(), ...this.reserved]
  }

  /** Takes the idle session that was asked longest ago out of the live ones. Clients that end without DELETE leave idle sessions behind; only busy sessions refuse. @returns `undefined` when every session is busy. @example this.takeLeastRecentlySeen() */
  private takeLeastRecentlySeen(): McpSession | undefined {
    let oldest: [string, McpSession] | undefined
    for (const entry of this.live) {
      if (entry[1].active) continue
      if (!oldest || entry[1].lastSeen < oldest[1].lastSeen) oldest = entry
    }
    if (oldest) this.live.delete(oldest[0])
    return oldest?.[1]
  }
}
