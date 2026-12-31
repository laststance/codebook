import type { DebugProtocol } from '@vscode/debugprotocol'
import * as vscode from 'vscode'

import type {
  ExtensionBrowserContext,
  ResolvedExtensionStop,
} from './chromeExtensionContracts'
import {
  EXTENSION_STOP_COLUMN,
  EXTENSION_STOP_REPLACE_LIMIT,
} from './constants'
import type { OneBasedLine, StopNumber } from './domainTypes'
import { OwnedRepositoryBreakpoint } from './ownedRepositoryBreakpoint'
import {
  createStatementLineRule,
  type StatementLineRule,
} from './utils/createStatementLineRule'
import { hasLearnerBreakpointOn } from './utils/hasLearnerBreakpointOn'
import { isPlainBreakpoint } from './utils/isPlainBreakpoint'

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

/** A line of a file. */
type SourceLine = { path: string; line: OneBasedLine }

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
  /** Each place's rule for the lines on which the debugger may put its stop: the declared one, or a later one of the same statement. */
  private readonly lineRules = new Map<string, StatementLineRule>()
  /** The last id each session's adapter acknowledged per physical breakpoint; kept while a replacement `setBreakpoints` of its file is unanswered, so a live stop's hit is not taken for a foreign one. */
  private readonly lastIds = new Map<
    OwnedRepositoryBreakpoint,
    Map<string, number>
  >()
  /** The breakpoints that a debugger once placed on their line; one that it reports elsewhere later was moved. */
  private readonly placed = new Set<OwnedRepositoryBreakpoint>()
  /** How often each place was set anew. */
  private readonly replacements = new Map<string, number>()
  /** The lines that a stop was moved to, also after it was set anew: a hit there can still be on its way. One on which the learner has or had a breakpoint of their own stays theirs. */
  private readonly movedTo: (SourceLine & { isLearners: boolean })[] = []

  /** The ids under which each session's debugger moved a stop: a hit that names one beside another stop is no breakpoint of the learner's. */
  private readonly movedIds = new Map<string, Set<number>>()

  constructor(private readonly stops: readonly ResolvedExtensionStop[]) {}

  /** Adds one editor breakpoint per distinct place and the logical stops that share it. */
  arm(): void {
    for (const stop of this.stops) {
      const key = `${stop.absolutePath}:${stop.line}:${EXTENSION_STOP_COLUMN}`
      let physical = this.physicals.get(key)
      if (!physical) {
        const rule = createStatementLineRule(stop, {
          line: stop.line,
          column: EXTENSION_STOP_COLUMN,
        })
        physical = new OwnedRepositoryBreakpoint(
          stop.absolutePath,
          stop.line,
          EXTENSION_STOP_COLUMN,
          rule.accepts,
        )
        this.physicals.set(key, physical)
        this.lineRules.set(key, rule)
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
    for (const physical of this.physicals.values())
      physical.onRequest(session, request)
  }

  /** Passes an adapter response to every physical breakpoint. */
  onResponse(
    session: vscode.DebugSession,
    response: DebugProtocol.Response,
  ): void {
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

  /** The id of a physical breakpoint in a session: the current acknowledgement, else the last one while a replacement is unanswered; none while the session's debugger has it on another line. */
  private idOf(
    physical: OwnedRepositoryBreakpoint,
    session: vscode.DebugSession,
  ): number | undefined {
    if (this.placed.has(physical) && physical.refusedPlace(session))
      return undefined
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
   * Sets each live stop anew that was moved out of its statement, at most {@link EXTENSION_STOP_REPLACE_LIMIT} times, and notes where it was moved to.
   *
   * Why it exists: an editor or its debugger can move a breakpoint while the file is opened or its other breakpoints change. The run would then pause at a line that nobody declared, and nobody could continue it.
   * Called by {@link VscodeChromeExtensionDebugger} after each answer and each news of an adapter.
   * @param session - The session whose adapter has just spoken.
   * @returns The numbers of the stops that were set anew.
   * @example registry.replaceMoved(pageSession) // => [3]
   */
  replaceMoved(session: vscode.DebugSession): StopNumber[] {
    // A breakpoint that the learner sets or removes brings an answer of the adapters as well.
    for (const place of this.movedTo)
      place.isLearners ||= hasLearnerBreakpointOn(
        vscode.debug.breakpoints,
        place,
      )
    return [...this.physicals].flatMap(([key, physical]) => {
      const live = this.logical.filter(
        (entry) => entry.physical === physical && !entry.retired,
      )
      const lines = live.length > 0 ? this.linesMovedTo(physical, session) : []
      if (lines.length === 0) return []
      this.noteMovedId(physical, session)
      for (const line of lines) this.noteMovedTo({ path: physical.path, line })
      const replaced = this.replacements.get(key) ?? 0
      if (replaced >= EXTENSION_STOP_REPLACE_LIMIT) return []
      this.replacements.set(key, replaced + 1)
      this.replace(key, physical)
      return live.map(({ stop }) => stop.index)
    })
  }

  /** Keeps the id under which a session's debugger moved a stop, before the stop is set anew under another one. */
  private noteMovedId(
    physical: OwnedRepositoryBreakpoint,
    { id: sessionId }: vscode.DebugSession,
  ): void {
    const id = this.lastIds.get(physical)?.get(sessionId)
    if (id === undefined || !physical.refusedPlace({ id: sessionId })) return
    const known = this.movedIds.get(sessionId) ?? new Set()
    this.movedIds.set(sessionId, known.add(id))
  }

  /** Keeps a line that a stop was moved to, once: a debugger can speak of it again and again. */
  private noteMovedTo({ path, line }: SourceLine): void {
    const isKnown = this.movedTo.some(
      (known) => known.path === path && known.line === line,
    )
    if (isKnown) return
    const isLearners = hasLearnerBreakpointOn(vscode.debug.breakpoints, {
      path,
      line,
    })
    this.movedTo.push({ path, line, isLearners })
  }

  /** Puts a fresh breakpoint on the line of a moved one. Where a session's debugger still had that one on its line, its id goes on naming the stop. */
  private replace(key: string, physical: OwnedRepositoryBreakpoint): void {
    const rightIds = [...(this.lastIds.get(physical) ?? [])].filter(
      ([id]) => physical.refusedPlace({ id }) === undefined,
    )
    physical.remove()
    this.lastIds.delete(physical)
    const fresh = new OwnedRepositoryBreakpoint(
      physical.path,
      physical.line,
      physical.column,
      this.lineRules.get(key)?.accepts,
    )
    this.physicals.set(key, fresh)
    this.lastIds.set(fresh, new Map(rightIds))
    for (const entry of this.logical)
      if (entry.physical === physical) entry.physical = fresh
  }

  /** The other lines on which a breakpoint stands: in the editor's own list, and, after it once stood right, by the word of a session's debugger. One that the learner disabled, edited or removed was not moved. */
  private linesMovedTo(
    physical: OwnedRepositoryBreakpoint,
    session: vscode.DebugSession,
  ): OneBasedLine[] {
    const standing = standingBreakpointOf(physical)
    if (!standing) return []
    const byDebugger = this.placed.has(physical)
      ? physical.refusedPlace(session)?.line
      : undefined
    return [lineOf(standing), byDebugger ?? physical.line].filter(
      (line) => line !== physical.line,
    )
  }

  /**
   * Tells where a pause is nobody's: the lines that a stop was moved to and on which the learner has no breakpoint.
   * Asked by {@link VscodeChromeExtensionDebugger} about a pause that no stop explains; empty in a run whose stops all stayed where they were set.
   * @example registry.linesOfMovedStops() // => [{ path: '/repo/popup.js', line: 140 }]
   */
  linesOfMovedStops(): SourceLine[] {
    return this.movedTo.filter(
      (place) =>
        !place.isLearners &&
        !hasLearnerBreakpointOn(vscode.debug.breakpoints, place),
    )
  }

  /**
   * Reads the verdict of a stop of one session.
   * @param session - The session that stopped.
   * @param context - The context of that session.
   * @param hitBreakpointIds - The adapter's ids named by the `stopped` event.
   * @returns `undefined` when no owned breakpoint of this session was hit; else whether the hit is the declared stop of this context, a repeat of a retired one or a hit in the other context.
   */
  verdictOf(
    session: vscode.DebugSession,
    context: ExtensionBrowserContext,
    hitBreakpointIds: readonly number[],
  ): ExtensionHitVerdict | undefined {
    const hit = this.logical.find((entry) => {
      const id = this.idOf(entry.physical, session)
      return id !== undefined && hitBreakpointIds.includes(id)
    })
    if (!hit) return undefined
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
    context: ExtensionBrowserContext,
  ): LogicalExtensionStop | undefined {
    return this.logical.find(
      (entry) =>
        !entry.retired &&
        entry.stop.context === context &&
        this.idOf(entry.physical, session) === breakpointId,
    )
  }

  /** Whether a hit names a breakpoint that is neither one of Codebook's nor the place that one was moved to: the learner's, also when they have just taken it away. */
  hasForeignId(
    session: vscode.DebugSession,
    hitBreakpointIds: readonly number[],
  ): boolean {
    const owned = this.logical.map(({ physical }) =>
      this.idOf(physical, session),
    )
    const moved = this.movedIds.get(session.id)
    return hitBreakpointIds.some(
      (id) => !owned.includes(id) && moved?.has(id) !== true,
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
