import type { DebugProtocol } from '@vscode/debugprotocol'
import * as vscode from 'vscode'

import type {
  ExtensionStopContext,
  ResolvedExtensionStop,
} from './chromeExtensionContracts'
import {
  EXTENSION_STOP_COLUMN,
  EXTENSION_STOP_REPLACE_LIMIT,
} from './constants'
import type { DebugSessionId, StopNumber } from './domainTypes'
import { ownedBreakpointLedger } from './ownedBreakpointLedger'
import { OwnedRepositoryBreakpoint } from './ownedRepositoryBreakpoint'
import { isBreakpointPlaceTaken } from './utils/isBreakpointPlaceTaken'
import { isPlainBreakpoint } from './utils/isPlainBreakpoint'
import { RequestedBreakpointLines } from './utils/requestedBreakpointLines'

/** One declared stop and whether its single hit was already taken. */
export type LogicalExtensionStop = {
  stop: ResolvedExtensionStop
  physical: OwnedRepositoryBreakpoint
  retired: boolean
}

/** How one logical stop stands in the sessions of its context. */
type ExtensionBindingState = 'bound' | 'pending' | 'refused'

/** What a hit of a physical breakpoint means for the session's context. */
export type ExtensionHitVerdict =
  | { kind: 'declared'; logical: LogicalExtensionStop }
  | { kind: 'repeat'; logical: LogicalExtensionStop }
  | { kind: 'mismatch'; logical: LogicalExtensionStop }
  /** A place that a stop was moved to: nobody asked for a pause there. */
  | { kind: 'moved' }

/** Finds what the editor holds of an owned breakpoint, while it pauses as Codebook set it. @returns `undefined` once the learner removed, disabled or edited it. */
function standingBreakpointOf(
  physical: OwnedRepositoryBreakpoint,
): vscode.SourceBreakpoint | undefined {
  return vscode.debug.breakpoints.find(
    (breakpoint): breakpoint is vscode.SourceBreakpoint =>
      breakpoint.id === physical.breakpoint.id &&
      breakpoint.enabled !== false &&
      isPlainBreakpoint(breakpoint),
  )
}

/** The one-based line a breakpoint stands on in the editor. @example lineOf(breakpoint) // => 264 */
const lineOf = ({ location }: vscode.SourceBreakpoint): number =>
  location.range.start.line + 1

/** Whether the learner has a breakpoint of their own at the place of another one. */
const isLearnersPlace = (breakpoint: vscode.SourceBreakpoint): boolean =>
  isBreakpointPlaceTaken(
    breakpoint,
    vscode.debug.breakpoints.filter(
      (standing) => !ownedBreakpointLedger.holds(standing),
    ),
  )

/**
 * Holds the declared stops of a run as logical stops over physical editor breakpoints: one {@link OwnedRepositoryBreakpoint} per (path, line, column) carries one logical stop per context (ER21).
 * Created by the debugger when the stops are armed; fed every DAP request, response and event of the run's sessions; asked whether a stop is verified in its context and what a hit of a breakpoint means.
 *
 * @example
 * const registry = new ExtensionStopRegistry(run.stops)
 * registry.arm()
 * registry.bindingOf(registry.logical[0]!, [pageSession]) // => 'pending' until the adapter verified it
 */
export class ExtensionStopRegistry {
  readonly logical: LogicalExtensionStop[] = []
  private readonly physicals = new Map<string, OwnedRepositoryBreakpoint>()
  /** The last id each session's adapter acknowledged per physical breakpoint; kept while a replacement `setBreakpoints` of its file is unanswered, so a live stop's hit is not taken for a foreign one. */
  private readonly lastIds = new Map<
    OwnedRepositoryBreakpoint,
    Map<string, number>
  >()
  /** The breakpoints that a debugger once placed on their line; one that it reports elsewhere later was moved. */
  private readonly placed = new Set<OwnedRepositoryBreakpoint>()
  /** How often each place was set anew. */
  private readonly replacements = new Map<string, number>()
  private readonly requestedLines = new RequestedBreakpointLines()
  /** The ids, by session, of places that a stop was moved to and has left again; a hit there can still be on its way. */
  private readonly movedIds = new Map<DebugSessionId, Set<number>>()

  constructor(private readonly stops: readonly ResolvedExtensionStop[]) {}

  /** Adds one editor breakpoint per distinct place and the logical stops that share it. */
  arm(): void {
    for (const stop of this.stops) {
      const key = `${stop.absolutePath}:${stop.line}:${EXTENSION_STOP_COLUMN}`
      let physical = this.physicals.get(key)
      if (!physical) {
        physical = new OwnedRepositoryBreakpoint(
          stop.absolutePath,
          stop.line,
          EXTENSION_STOP_COLUMN,
        )
        this.physicals.set(key, physical)
      }
      this.logical.push({ stop, physical, retired: false })
    }
  }

  /** Whether the adapter of a session has answered for a stop, also when it could not place it yet: its script may not be loaded. @example registry.isKnownTo(registry.logical[0]!, pageSession) // => true once `setBreakpoints` was answered */
  isKnownTo(
    logical: LogicalExtensionStop,
    session: vscode.DebugSession,
  ): boolean {
    return this.idOf(logical.physical, session) !== undefined
  }

  /** Passes an editor request to every physical breakpoint. */
  onRequest(
    session: vscode.DebugSession,
    request: DebugProtocol.Request,
  ): void {
    this.requestedLines.onRequest(session.id, request)
    for (const physical of this.physicals.values())
      physical.onRequest(session, request)
  }

  /** Passes an adapter response to every physical breakpoint. */
  onResponse(
    session: vscode.DebugSession,
    response: DebugProtocol.Response,
  ): void {
    this.requestedLines.onResponse(session.id, response)
    for (const physical of this.physicals.values())
      physical.onResponse(session, response)
    this.rememberIds(session)
  }

  /** Passes an adapter `breakpoint` event to every physical breakpoint. */
  onEvent(session: vscode.DebugSession, event: DebugProtocol.Event): void {
    for (const physical of this.physicals.values())
      physical.onEvent(session, event)
    this.rememberIds(session)
  }

  /** Keeps the ids the session's adapter has acknowledged right now, called after each reply and event. */
  private rememberIds(session: vscode.DebugSession): void {
    for (const physical of this.physicals.values()) {
      if (this.bindingOf({ physical }, [session]) === 'bound')
        this.placed.add(physical)
      const id = physical.acknowledgedId(session)
      if (id === undefined) continue
      let ids = this.lastIds.get(physical)
      if (!ids) this.lastIds.set(physical, (ids = new Map()))
      ids.set(session.id, id)
    }
  }

  /** The id of a physical breakpoint in a session: the current acknowledgement, else the last one while a replacement is unanswered. */
  private idOf(
    physical: OwnedRepositoryBreakpoint,
    session: vscode.DebugSession,
  ): number | undefined {
    return (
      physical.acknowledgedId(session) ??
      this.lastIds.get(physical)?.get(session.id)
    )
  }

  /**
   * Tells how a stop stands across the sessions of its context.
   * @param logical - The declared stop.
   * @param sessions - The run's sessions of the stop's context.
   * @returns `bound` when any is verified, `refused` when the adapter refused or moved it everywhere it answered, else `pending`.
   */
  bindingOf(
    logical: Pick<LogicalExtensionStop, 'physical'>,
    sessions: readonly vscode.DebugSession[],
  ): ExtensionBindingState {
    let refused = false
    for (const session of sessions) {
      try {
        const status = logical.physical.registration(session)?.status
        if (status === 'bound') return 'bound'
      } catch {
        refused = true
      }
    }
    return refused ? 'refused' : 'pending'
  }

  /**
   * Sets each live stop anew that was moved off its line, at most {@link EXTENSION_STOP_REPLACE_LIMIT} times.
   *
   * Why it exists: an editor or its debugger can move a breakpoint while the file is opened or its other breakpoints change. The run would then pause at a line that nobody declared, and nobody could continue it.
   * Called by {@link VscodeChromeExtensionDebugger} after each answer and each news of an adapter.
   * @param session - The session whose adapter has just spoken.
   * @returns The numbers of the stops that were set anew.
   * @example registry.replaceMoved(pageSession) // => [3]
   */
  replaceMoved(session: vscode.DebugSession): StopNumber[] {
    return [...this.physicals].flatMap(([key, physical]) => {
      const live = this.logical.filter(
        (entry) => entry.physical === physical && !entry.retired,
      )
      const replaced = this.replacements.get(key) ?? 0
      if (
        live.length === 0 ||
        replaced >= EXTENSION_STOP_REPLACE_LIMIT ||
        !this.isMoved(physical, session)
      )
        return []
      this.replacements.set(key, replaced + 1)
      this.replace(key, physical, session)
      return live.map(({ stop }) => stop.index)
    })
  }

  /** Puts a fresh breakpoint on the line of a moved one, and keeps what the ids of the moved one mean for hits on their way. */
  private replace(
    key: string,
    physical: OwnedRepositoryBreakpoint,
    session: vscode.DebugSession,
  ): void {
    this.rememberWhereMoved(physical, session.id)
    // Where a session's debugger still had it on its line, its id names the stop.
    const rightIds = [...(this.lastIds.get(physical) ?? [])].filter(
      ([sessionId, id]) => !this.movedIds.get(sessionId)?.has(id),
    )
    physical.remove()
    this.lastIds.delete(physical)
    const fresh = new OwnedRepositoryBreakpoint(
      physical.path,
      physical.line,
      physical.column,
    )
    this.physicals.set(key, fresh)
    this.lastIds.set(fresh, new Map(rightIds))
    for (const entry of this.logical)
      if (entry.physical === physical) entry.physical = fresh
  }

  /** Keeps the ids of the place that a breakpoint was moved to, in every session, before it is taken away. */
  private rememberWhereMoved(
    physical: OwnedRepositoryBreakpoint,
    spokenBy: DebugSessionId,
  ): void {
    const sessionIds = new Set([spokenBy, ...this.requestedLines.sessionIds()])
    for (const id of sessionIds)
      this.movedIds.set(
        id,
        new Set([
          ...(this.movedIds.get(id) ?? []),
          ...this.idsWhereMoved(physical, { id }),
        ]),
      )
  }

  /** Whether a breakpoint stands on another line than its stop: in the editor's own list, or, after it once stood right, by the word of a session's debugger. One that the learner disabled, edited or removed was not moved. */
  private isMoved(
    physical: OwnedRepositoryBreakpoint,
    session: Pick<vscode.DebugSession, 'id'>,
  ): boolean {
    const standing = standingBreakpointOf(physical)
    return (
      standing !== undefined &&
      (lineOf(standing) !== physical.line ||
        (this.placed.has(physical) &&
          physical.refusedPlace(session) !== undefined))
    )
  }

  /** The ids by which a session names the place that a breakpoint of Codebook's was moved to; none where the learner has a breakpoint of their own on that line. */
  private idsWhereMoved(
    physical: OwnedRepositoryBreakpoint,
    session: Pick<vscode.DebugSession, 'id'>,
  ): number[] {
    if (!this.isMoved(physical, session)) return []
    const ownId = this.lastIds.get(physical)?.get(session.id)
    // The debugger put it elsewhere under the id it had.
    const byDebugger =
      physical.refusedPlace(session) && ownId !== undefined ? [ownId] : []
    const standing = standingBreakpointOf(physical)
    if (!standing || lineOf(standing) === physical.line) return byDebugger
    // The editor asked for it elsewhere, under an id of its own.
    return isLearnersPlace(standing)
      ? byDebugger
      : [
          ...byDebugger,
          ...this.requestedLines.idsAt(
            session.id,
            physical.path,
            lineOf(standing),
          ),
        ]
  }

  /** Whether an id names a place that a stop was moved to, now or before it was set anew. */
  private isWhereMoved(session: vscode.DebugSession, id: number): boolean {
    return (
      this.movedIds.get(session.id)?.has(id) === true ||
      this.logical.some(
        ({ physical, retired }) =>
          !retired && this.idsWhereMoved(physical, session).includes(id),
      )
    )
  }

  /**
   * Reads the verdict of a stop of one session.
   * @param session - The session that stopped.
   * @param context - The context of that session.
   * @param hitBreakpointIds - The adapter's ids named by the `stopped` event.
   * @returns `undefined` when no owned breakpoint of this session was hit; else whether the hit is the declared stop of this context, a repeat of a retired one, a hit in the other context or one where a stop was moved to.
   */
  verdictOf(
    session: vscode.DebugSession,
    context: ExtensionStopContext,
    hitBreakpointIds: readonly number[],
  ): ExtensionHitVerdict | undefined {
    const rightIds = hitBreakpointIds.filter(
      (id) => !this.isWhereMoved(session, id),
    )
    const hit = this.logical.find((entry) => {
      const id = this.idOf(entry.physical, session)
      return id !== undefined && rightIds.includes(id)
    })
    if (!hit)
      return rightIds.length < hitBreakpointIds.length
        ? { kind: 'moved' }
        : undefined
    // Every logical stop on the hit place; the one of this context decides.
    const sharing = this.logical.filter(
      (entry) => entry.physical === hit.physical,
    )
    const mine = sharing.find((entry) => entry.stop.context === context)
    if (!mine) return { kind: 'mismatch', logical: hit }
    return { kind: mine.retired ? 'repeat' : 'declared', logical: mine }
  }

  /**
   * Finds the declared stop an adapter breakpoint id belongs to in one session, for the adapter's own news about it.
   * @param session - The session that sent the `breakpoint` event.
   * @param breakpointId - The id the event names.
   * @param context - The context of the notifying session; a page stop and a worker stop on one line share a physical breakpoint, so only this context's logical stop is the one the news is about.
   * @returns The unretired logical stop of that context whose physical breakpoint has that id in the session; `undefined` otherwise.
   */
  stopOfBreakpointId(
    session: vscode.DebugSession,
    breakpointId: number,
    context: ExtensionStopContext,
  ): LogicalExtensionStop | undefined {
    return this.logical.find(
      (entry) =>
        !entry.retired &&
        entry.stop.context === context &&
        this.idOf(entry.physical, session) === breakpointId,
    )
  }

  /** Whether the ids name any breakpoint that is not an owned one of this session (a learner breakpoint on the same stop). */
  hasForeignId(
    session: vscode.DebugSession,
    hitBreakpointIds: readonly number[],
  ): boolean {
    const owned = new Set(
      this.logical.flatMap((entry) => {
        const id = this.idOf(entry.physical, session)
        return id === undefined ? [] : [id]
      }),
    )
    return hitBreakpointIds.some(
      (id) => !owned.has(id) && !this.isWhereMoved(session, id),
    )
  }

  /** Retires a logical stop; its physical breakpoint is removed once every logical stop on it is retired. */
  retire(logical: LogicalExtensionStop): void {
    logical.retired = true
    const stillNeeded = this.logical.some(
      (entry) => entry.physical === logical.physical && !entry.retired,
    )
    if (!stillNeeded) {
      logical.physical.remove()
      // A removed breakpoint has no live id any more.
      this.lastIds.delete(logical.physical)
    }
  }

  /** 1-based indexes of stops not yet retired. */
  unretiredIndexes(): StopNumber[] {
    return this.logical
      .filter((entry) => !entry.retired)
      .map((entry) => entry.stop.index)
  }

  /** Removes every owned breakpoint from the editor. */
  removeAll(): void {
    for (const physical of this.physicals.values()) physical.remove()
  }
}
