import { resolve } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'
import { z } from 'zod'

import type { DebugSessionId, OneBasedLine } from '../domainTypes'

import { isSameFileInAnyCase } from './isSameFileInAnyCase'

const requestSchema = z.object({
  source: z.object({ path: z.string() }),
  breakpoints: z.array(z.object({ line: z.number().int() })),
})
const answerSchema = z.object({
  breakpoints: z.array(z.object({ id: z.number().int().optional() })),
})

/** The lines of one `setBreakpoints` request; its answer names their ids in the same order. */
type Requested = { path: string; lines: OneBasedLine[] }

/**
 * Remembers at which line the editor asked for each breakpoint of a debug session, by the id that the adapter gave it.
 *
 * Why it exists: a pause names its breakpoint by that id alone, and an editor can ask for a breakpoint of Codebook's at another line than the one it was set at.
 * Fed by {@link ExtensionStopRegistry} with every message of the run's sessions.
 * @example
 * const lines = new RequestedBreakpointLines()
 * lines.onRequest('s', setBreakpoints) // popup.js, line 140
 * lines.onResponse('s', itsAnswer) // id 7
 * lines.idsAt('s', '/repo/popup.js', 140) // => [7]
 */
export class RequestedBreakpointLines {
  /** The requests without an answer, by session and sequence. */
  private readonly unanswered = new Map<string, Requested>()
  /** The file and line of each id a session's adapter has given. */
  private readonly places = new Map<
    DebugSessionId,
    Map<number, { path: string; line: OneBasedLine }>
  >()

  onRequest(sessionId: DebugSessionId, request: DebugProtocol.Request): void {
    if (request.command !== 'setBreakpoints') return
    const parsed = requestSchema.safeParse(request.arguments)
    if (!parsed.success) return
    this.unanswered.set(`${sessionId}:${request.seq}`, {
      path: resolve(parsed.data.source.path),
      lines: parsed.data.breakpoints.map(({ line }) => line),
    })
  }

  onResponse(
    sessionId: DebugSessionId,
    response: DebugProtocol.Response,
  ): void {
    const key = `${sessionId}:${response.request_seq}`
    const requested = this.unanswered.get(key)
    if (!requested) return
    this.unanswered.delete(key)
    const parsed = answerSchema.safeParse(response.body)
    if (!parsed.success) return
    const places = this.places.get(sessionId) ?? new Map()
    this.places.set(sessionId, places)
    for (const [index, line] of requested.lines.entries()) {
      const id = parsed.data.breakpoints[index]?.id
      if (id !== undefined) places.set(id, { path: requested.path, line })
    }
  }

  /** The ids that a session's adapter gave to breakpoints the editor asked for at a line. */
  idsAt(sessionId: DebugSessionId, path: string, line: OneBasedLine): number[] {
    return [...(this.places.get(sessionId) ?? [])]
      .filter(
        ([, place]) =>
          place.line === line && isSameFileInAnyCase(place.path, resolve(path)),
      )
      .map(([id]) => id)
  }

  /** The sessions whose adapter has given an id. */
  sessionIds(): DebugSessionId[] {
    return [...this.places.keys()]
  }
}
