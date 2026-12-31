import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import {
  BROWSER_STOP_REGISTRATION_ANSWER_MS,
  SERVER_RENDER_PAUSE_POLL_MS,
} from '../constants'
import type { Participant } from '../domainTypes'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type {
  ModuleStop,
  PageBreakpointStop,
  ServerStopPlace,
} from '../utils/configuredBrowserRunHelpers'
import { describeCdpPause, type CdpPausePlace } from '../utils/describeCdpPause'

import type { PagePausesHost } from './pagePausesHost'

/**
 * Decides whose a pause of the page is when the debugger names breakpoints for it: a stop of the page, or the page's hit of a server stop's breakpoint, which the editor sets in the page too.
 *
 * {@link ConfiguredBrowserRun} asks it for each `stopped` of the page, and lets the hits go on itself. It holds the events that it cannot judge yet, and writes no field of the run.
 *
 * @example
 * private readonly pagePauses = new PagePauses(createPagePausesHost(this))
 */
export class PagePauses {
  /** Each page `stopped` of which the run does not know enough yet, with the declared server stops it may be about and its judgment ({@link holdsBrowserStopForRegistration}); a retirement of one of those stops' breakpoints waits for that judgment ({@link judgeHeldBrowserStopsOf}). */
  private readonly heldBrowserStops = new Set<{
    awaiting: readonly PageBreakpointStop[]
    judged: Promise<void>
  }>()

  constructor(private readonly host: PagePausesHost) {}

  /** Whether a page `stopped` is held here. */
  get isHolding(): boolean {
    return this.heldBrowserStops.size > 0
  }

  /** Finds the server stop whose breakpoint a page pause hit, in the page's copy of a library file ({@link browserLibraryCopyOf}, which is journaled) or by the breakpoint's id ({@link serverStopOfBrowserPause}); asked by {@link ConfiguredBrowserRun.resumesServerStopHitInPage}. @example this.serverStopHitInPage(session, body)?.source.path // => 'app/actions.ts' */
  serverStopHitInPage(
    session: vscode.DebugSession,
    body: DebugProtocol.StoppedEvent['body'],
  ): ServerStopPlace | undefined {
    const libraryCopy = this.browserLibraryCopyOf(session, body)
    if (!libraryCopy) return this.serverStopOfBrowserPause(session, body)
    this.host.journalResumedHit({
      action: 'resume',
      event: 'breakpoint.library-copy',
      scriptUrl: libraryCopy.scriptUrl,
    })
    return libraryCopy.stop
  }

  /**
   * Holds a page pause of which the run does not know enough yet; {@link releaseHeldBrowserStop} judges it once the rest is there or {@link BROWSER_STOP_REGISTRATION_ANSWER_MS} passes. Two things can be missing: the answer of the browser's adapter to the registration of a declared server stop's breakpoint, while the pause names a breakpoint the run cannot place yet; and the page's own pause, while only its place can tell a page stop from the page's hit of a server stop's breakpoint ({@link serverStopsToTellApart}).
   * Why it exists: the editor sends each server stop's breakpoint to the browser session as well, and a page that gets source maps for server code pauses at it in React's copy of the module (`about://React/Server/…`) as soon as the adapter has set it, while the adapter's reply that names its id there can come later. Judged at once, that pause names an id no stop owns yet and ends the run as an unowned browser stop (Cycle 0135 run 22ed260d and Cycle 0136 E-F2: the last of four server stops' breakpoints, registered while the entry load ran). Called by {@link ConfiguredBrowserRun.onStopped}, before every rule that places a page pause by its ids.
   * @param session - The session that sent the `stopped` event.
   * @param name - The participant that paused.
   * @param event - The `stopped` event; once released it is marked settled, so it is judged and never held again.
   * @returns `true` when the event is held; `false` for a server pause, an event held once already, a pause that names no breakpoint, and a pause of which both are known, or of which neither can come any more.
   * @example if (this.holdsBrowserStopForRegistration(session, name, event)) return
   */
  holdsBrowserStopForRegistration(
    session: vscode.DebugSession,
    name: Participant,
    event: DebugProtocol.Event,
  ): boolean {
    if (name !== 'browser' || this.host.settledStops.has(event)) return false
    const body: DebugProtocol.StoppedEvent['body'] = event.body
    const hitIds = body.hitBreakpointIds ?? []
    const isPlaced = (id: number): boolean =>
      [...this.host.moduleStops, ...this.host.waitingServerStops()].some(
        (stop) => stop.breakpoint?.wasAnsweredWith(session, id) === true,
      )
    if (body.reason !== 'breakpoint') return false
    // Only a pause at a breakpoint the run cannot place yet may be waiting for an answer; a pause that names none never is.
    const unanswered = hitIds.every(isPlaced)
      ? []
      : this.awaitingBrowserRegistrations(session)
    const awaiting = unanswered.length
      ? unanswered
      : this.serverStopsToTellApart(session, hitIds)
    if (awaiting.length === 0) return false
    const held = {
      awaiting,
      judged: this.releaseHeldBrowserStop(
        session,
        event,
        awaiting,
        this.host.continuedCount(session),
      ),
    }
    this.heldBrowserStops.add(held)
    this.host.track(
      held.judged.finally(() => this.heldBrowserStops.delete(held)),
    )
    return true
  }

  /**
   * Lists the server stops whose breakpoints a page pause names while only the page's own pause can say whether it is theirs or a page stop's: a page stop that can pause now lies in the same file. The debugger can put the breakpoints of both at one place of the page and then names only the one it set first; either of the two events can come first, so the run waits for the page's own.
   * Called by {@link holdsBrowserStopForRegistration} and {@link releaseHeldBrowserStop}.
   * @param session - The browser session that sent the event.
   * @param hitIds - The adapter's ids of the breakpoints the pause hit.
   * @returns The server stops; none once the page's own pause was read, and for a pause that names another breakpoint too.
   * @example this.serverStopsToTellApart(session, [12]).map((stop) => stop.declaredIndex) // [1] for the server stop src/slots.ts:2 while the page stop src/slots.ts:3 is watched
   */
  private serverStopsToTellApart(
    session: vscode.DebugSession,
    hitIds: readonly number[],
  ): PageBreakpointStop[] {
    // A pause that the run is letting go already is the one before.
    const held = this.host.announcedPagePause()
    if (
      this.host.browserHoldsOwnPause() ||
      this.standsAtPageStop() ||
      (held && !held.resumedByRun)
    )
      return []
    const named = this.serverStopsInPage().filter((stop) =>
      hitIds.some((id) => stop.breakpoint?.wasAnsweredWith(session, id)),
    )
    const isServersAlone = hitIds.every((id) =>
      named.some((stop) => stop.breakpoint?.wasAnsweredWith(session, id)),
    )
    const isFileShared = this.host
      .expectedStops('browser')
      .some((stop) =>
        named.some((other) => other.source.path === stop.source.path),
      )
    return isServersAlone && isFileShared ? named : []
  }

  /** Lists the server stops whose breakpoints the editor has set in the page too, those that wait in the Vite dev server's process among them. Called where a page pause names a breakpoint. @example this.serverStopsInPage()[0]?.source.path // 'app/actions.ts' */
  private serverStopsInPage(): PageBreakpointStop[] {
    return [...this.host.moduleStops, ...this.host.waitingServerStops()].filter(
      (stop) => stop.participant === 'server',
    )
  }

  /** Says whether the page's own pause told that it stands at the place of a page stop: one that was admitted and waits for the debugger's word, or one that waits for its turn. A pause that is being continued is the one before. Called by {@link serverStopOfBrowserPause} and {@link serverStopsToTellApart}. @example this.standsAtPageStop() // false while the page's word is still on its way */
  private standsAtPageStop(): boolean {
    const { stopped } = this.host.participants.browser
    return (
      (stopped !== undefined && stopped.generation === undefined) ||
      this.host.pendingCdpStops.has('browser')
    )
  }

  /**
   * Waits for what {@link holdsBrowserStopForRegistration} found missing, the browser adapter's answers to the registrations or the page's own pause, journals `breakpoint.browser-stop-held` (the pause's ids, the declared stops it waited for, whether every answer came and whether the page resumed meanwhile) and hands the `stopped` event back to {@link ConfiguredBrowserRun.onEvent}, which judges it by the ordinary rules: a pause whose ids now all name server stops' breakpoints is resumed as their copy, any other still ends the run. An event whose pause the page resumed meanwhile is dropped.
   * @param session - The browser session that sent the event.
   * @param event - The held `stopped` event.
   * @param awaiting - The declared server stops whose registration in this session awaited its answer, or whose breakpoints the pause names.
   * @param continuedAtHold - The session's count of `continued` events when the event was held ({@link ConfiguredBrowserRun.continuedCount}). js-debug sends a `continued` for every resume of its thread, on the channel and in the order of its `stopped` events, so one counted since then ended the pause the event announced (or announced a refresh of it, whose new `stopped` is judged on its own), and the event is journaled and dropped, never judged. The resume of a pause before the held one, the debugger's own pauses included, was announced before the held `stopped` and is not counted, however late the page's own events arrive (natively they come after the adapter's, Cycle 0046; Cycle 0136 review).
   * @example this.host.track(this.releaseHeldBrowserStop(session, event, awaiting, this.host.continuedCount(session)))
   */
  private async releaseHeldBrowserStop(
    session: vscode.DebugSession,
    event: DebugProtocol.Event,
    awaiting: readonly PageBreakpointStop[],
    continuedAtHold: number,
  ): Promise<void> {
    const body: DebugProtocol.StoppedEvent['body'] = event.body
    const isEveryAnswerIn = (): boolean =>
      awaiting.every((stop) => !stop.breakpoint?.awaitsAnswer(session))
    try {
      await waitUntil(
        () =>
          isEveryAnswerIn() &&
          !this.serverStopsToTellApart(session, body.hitBreakpointIds ?? [])
            .length,
        'the browser adapter’s answer to a server stop’s breakpoint registration, or the page’s own pause',
        BROWSER_STOP_REGISTRATION_ANSWER_MS,
        this.host.abort.signal,
        SERVER_RENDER_PAUSE_POLL_MS,
      )
    } catch (error) {
      if (this.host.abort.signal.aborted) return
      if (!(error instanceof WaitTimeoutError)) throw error
      // Past the bound the pause is judged as it is: an id still unplaced keeps the failure.
    }
    if (this.host.cleaning) return
    const isResumedMeanwhile =
      this.host.continuedCount(session) !== continuedAtHold
    this.host.evidence.record('breakpoint.browser-stop-held', {
      sessionId: session.id,
      hitBreakpointIds: body.hitBreakpointIds,
      awaitedStops: awaiting.map((stop) => stop.declaredIndex),
      answered: isEveryAnswerIn(),
      resumedMeanwhile: isResumedMeanwhile,
    })
    // The page ran on while the event was held: its pause is over, and judging it now would resume or fail on a pause that no longer exists.
    if (isResumedMeanwhile) return
    this.host.settledStops.add(event)
    this.host.onEvent(session, event)
  }

  /**
   * Waits until every page `stopped` held for the page's answer to a declared stop's registration is judged ({@link heldBrowserStops}), before the run retires that stop's breakpoint.
   * Why it exists: retiring forgets the breakpoint's registrations and every id its answers gave (D19), and a retired registration awaits no answer, so a page pause that paused at this stop's breakpoint before the page answered, and is still held when the stop commits or is requested again, would be judged at once without its id and end the run as an unowned page stop (Cycle 0136 review, local CodeRabbit CLI on PR 343's final range). The hold has its own bound ({@link BROWSER_STOP_REGISTRATION_ANSWER_MS}), so this wait is bounded too.
   * Called by {@link ConfiguredBrowserRun.inspect} and {@link StopBinding.retireForNewRequest} just before they retire a declared stop's breakpoint.
   * @param stop - The declared stop whose breakpoint is about to be retired.
   * @example await this.judgeHeldBrowserStopsOf(stop) // returns once a page pause held for this stop's page answer was resumed as its copy, judged unowned or dropped
   */
  async judgeHeldBrowserStopsOf(stop: ModuleStop): Promise<void> {
    const judgments = [...this.heldBrowserStops]
      // A stop that waited in the Vite dev server's process is another object once it paused; its breakpoint stays the same.
      .filter((held) =>
        held.awaiting.some(({ breakpoint }) => breakpoint === stop.breakpoint),
      )
      .map((held) => held.judged)
    // A judgment that fails ends the run through track; the retirement only waits for it.
    await Promise.allSettled(judgments)
  }

  /**
   * Lists the declared server stops whose breakpoint registration a session's adapter has yet to answer, for {@link holdsBrowserStopForRegistration} and the journal of an unowned page pause ({@link journalUnownedBrowserStop}).
   * @param session - The session the editor sent the registrations to.
   * @returns The server stops whose owned breakpoint awaits that session's answer, in the run's stop order; empty when none does.
   * @example this.awaitingBrowserRegistrations(browserSession).map((stop) => stop.declaredIndex) // [3]
   */
  private awaitingBrowserRegistrations(
    session: vscode.DebugSession,
  ): PageBreakpointStop[] {
    return this.serverStopsInPage().filter(
      (stop) => stop.breakpoint?.awaitsAnswer(session) === true,
    )
  }

  /**
   * Finds the declared server stop whose owned breakpoint a browser `stopped` event names, for {@link serverStopHitInPage} before the event is judged as a stop of the page.
   * The editor sends every breakpoint to every debug session, so a server stop's breakpoint is set in the browser session as well. The page holds a stub of a `"use server"` module (the client's reference to each exported action), and when the stub's source map maps the stop's line, the debugger pauses the page there when the stub is evaluated and reports a `stopped` whose breakpoint ids name that breakpoint. A pause that names no id, or also a breakpoint that is not a server stop's, is left to the run's own rules.
   * @param session - The browser session that sent the event.
   * @param body - The event's body: its thread and the adapter's ids of the breakpoints it hit.
   * @returns The server stop whose breakpoint every hit id names, while the browser holds no pause, queued stop or unacknowledged continuation of its own; `undefined` otherwise, also for a pause at the place of a page stop, where the debugger may have put both breakpoints. The page's own pause was read by then, whichever of the two events came first ({@link holdsBrowserStopForRegistration}).
   * @example
   * ```ts
   * this.serverStopOfBrowserPause(session, { reason: 'breakpoint', threadId: 1, hitBreakpointIds: [12] }) // the server stop declared at app/actions.ts:27 whose breakpoint the browser adapter calls 12
   * ```
   */
  private serverStopOfBrowserPause(
    session: vscode.DebugSession,
    body: DebugProtocol.StoppedEvent['body'],
  ): ServerStopPlace | undefined {
    // A pause of the browser's own, or one whose thread or breakpoints are unknown, is never resumed by the run.
    if (
      !Number.isInteger(body.threadId) ||
      this.host.browserHoldsOwnPause() ||
      this.standsAtPageStop()
    )
      return undefined
    return this.serverStopOfEveryBreakpoint(
      session,
      body.hitBreakpointIds ?? [],
    )
  }

  /**
   * Journals `browser.unowned-stop` for a browser `stopped` no rule owns, so the failure that follows names what paused: the emitting session, whether the run owns it, the paused script's address, the place, the adapter's hit breakpoint ids and the declared server stops whose registration in that session still awaited the adapter's answer; then `browser.unowned-stop-registrations`, every owned breakpoint's registration in every session (state and id) and the retired provisional ids, so the journal says whose id the pause named.
   * Called by {@link ConfiguredBrowserRun.onStopped} right before it ends the run with the unowned browser DAP stop failure, and by {@link ConfiguredBrowserRun.rejectStop} for a page pause that paused out of turn.
   * @param session - The browser session that sent the `stopped` event.
   * @param body - The event's body; its hit breakpoint ids are journaled.
   * @example this.journalUnownedBrowserStop(session, { reason: 'breakpoint', threadId: 1, hitBreakpointIds: [7] }) // journals url, line, column, ids and awaitedStops
   */
  journalUnownedBrowserStop(
    session: vscode.DebugSession,
    body: DebugProtocol.StoppedEvent['body'],
  ): void {
    this.host.evidence.record('browser.unowned-stop', {
      sessionId: session.id,
      ownsSession: this.host.participantName(session) === 'browser',
      ...this.openBrowserPausePlace(),
      hitBreakpointIds: body.hitBreakpointIds,
      awaitedStops: this.awaitingBrowserRegistrations(session).map(
        (stop) => stop.declaredIndex,
      ),
    })
    // Which breakpoint each session knows under which id at this moment, so a journal tells a late answer from an id of another session or of a retired breakpoint (E-F2).
    this.host.evidence.record('browser.unowned-stop-registrations', {
      stops: [
        ...this.host.moduleStops,
        ...this.host.waitingServerStops(),
      ].flatMap((stop) =>
        stop.breakpoint
          ? [
              {
                declaredIndex: stop.declaredIndex,
                sessions: stop.breakpoint.registrationStates(),
              },
            ]
          : [],
      ),
      provisional: (this.host.preparationWindow?.provisional ?? []).map(
        (entry) => ({
          declaredIndex: entry.index,
          sessions: entry.breakpoint.registrationStates(),
        }),
      ),
      retiredProvisionalIds: Object.fromEntries(
        [...this.host.retiredProvisionalIds].map(([sessionId, ids]) => [
          sessionId,
          [...ids],
        ]),
      ),
    })
  }

  /** Gives the journal's description of the page's open pause (bounded URL, 1-based generated line and column, hit breakpoints): the pause the run holds, else the latest page pause until its runtime resumed; `undefined` while the runtime has reported none since its last resume. Called by {@link ConfiguredBrowserRun.journalReactCopyResume} and {@link journalUnownedBrowserStop}. @example this.openBrowserPausePlace()?.url // 'about://React/Server/webpack-internal:///(rsc)/./app/components/order-table.tsx?107' */
  openBrowserPausePlace(): CdpPausePlace | undefined {
    const event = this.host.openPagePause()?.event ?? this.host.lastBrowserPause
    return event
      ? describeCdpPause(event, this.host.participants.browser.scriptUrls)
      : undefined
  }

  /**
   * Finds the server library stop whose breakpoint a browser pause hit, when that pause is the page's copy of a library file that holds stops of both participants (D19).
   * Why it exists: such a file is mapped in the browser launch, so a server stop's breakpoint (an editor breakpoint bound in every session) binds the page's copy too. A browser pause in that file is the stop only at the place of a browser stop of the file (judged from the pause the page already reported, whether held, transient, admitted as the browser's stop or queued; the declared lines only while no pause is known); a pause that hit only server stops' breakpoints (live ones, or ones the run retired) is nobody's stop and is resumed. Called by {@link serverStopHitInPage}.
   * @param session - The browser session that sent the event.
   * @param body - The event's body.
   * @returns The server stop to resume for and the pause's script address (empty when the page's runtime has not announced the pause yet); `undefined` when the pause is anything else, including a pause that also hit a breakpoint that is no server stop's.
   * @example this.browserLibraryCopyOf(session, { reason: 'breakpoint', threadId: 1, hitBreakpointIds: [1] }) // { stop, scriptUrl: 'webpack-internal:///packages/lib/…' }
   */
  private browserLibraryCopyOf(
    session: vscode.DebugSession,
    body: DebugProtocol.StoppedEvent['body'],
  ): { stop: ModuleStop; scriptUrl: string } | undefined {
    const hitIds = body.hitBreakpointIds ?? []
    if (
      !Number.isInteger(body.threadId) ||
      body.reason !== 'breakpoint' ||
      hitIds.length === 0 ||
      this.host.browserHoldsOwnPause()
    )
      return undefined
    // Only a file that holds stops of both participants is mapped in the browser and in the server.
    const serverStops = this.host.moduleStops.filter(
      (stop) =>
        this.host.isAppLibraryServerStop(stop) &&
        this.host.moduleStops.some(
          (other) =>
            other.participant === 'browser' &&
            other.source.path === stop.source.path,
        ),
    )
    const isServerId = (id: number): boolean =>
      Boolean(this.host.retiredServerCopyIds.get(session.id)?.has(id)) ||
      serverStops.some(
        (stop) => stop.breakpoint?.wasAnsweredWith(session, id) === true,
      )
    if (serverStops.length === 0 || !hitIds.every(isServerId)) return undefined
    // The pause's event: one the intake already admitted as the browser's stop or queued behind a continuation counts too, because the DAP `stopped` can arrive after the CDP pause was judged.
    const queuedEvent = this.host.pendingCdpStops.get('browser'),
      queuedPause = queuedEvent && { event: queuedEvent }
    const held =
      this.host.participants.browser.unannouncedPause ??
      this.host.transientBrowserPause ??
      this.host.participants.browser.stopped ??
      queuedPause
    // An id says which breakpoint was hit, not which participant's stop the pause is: a retired id maps to no stop at all. The pause's place decides; a pause at the place of a browser stop of the file is that stop's. While the page's runtime has not reported the place, a server stop that shares its line with a browser stop of the file cannot be told apart by id, so the pause is observed, never resumed.
    const isAtBrowserStopPlace =
      held === undefined
        ? serverStops.some((stop) =>
            this.host.moduleStops.some(
              (other) =>
                other.participant === 'browser' &&
                other.source.path === stop.source.path &&
                other.source.line === stop.source.line,
            ),
          )
        : this.host.moduleStops.some(
            (other) =>
              other.participant === 'browser' &&
              serverStops.some(
                (stop) => stop.source.path === other.source.path,
              ) &&
              this.host.isPauseOfStop(held.event, other),
          )
    if (isAtBrowserStopPlace) return undefined
    const url = held ? this.host.pageScriptUrlOf(held.event) : undefined
    return {
      stop: serverStops[0]!,
      scriptUrl: url === undefined ? '' : this.host.journalScriptUrlOf(url),
    }
  }

  /**
   * Finds the server stop a browser pause names with every breakpoint it hit, for {@link serverStopOfBrowserPause} once the pause is known to be none of the browser's own.
   * @param session - The browser session that sent the `stopped` event.
   * @param hitIds - The adapter's ids of the breakpoints the pause hit; empty when the event named none.
   * @returns The server stop whose owned breakpoint the first id names, when every id is one this session's adapter gave a server stop's breakpoint ({@link OwnedRepositoryBreakpoint.wasAnsweredWith}, also where the page bound it at a place the stop refuses); `undefined` when one of them is not, and for a pause that names no breakpoint.
   * @example
   * ```ts
   * this.serverStopOfEveryBreakpoint(session, [12]) // the server stop whose breakpoint the browser adapter calls 12
   * ```
   */
  private serverStopOfEveryBreakpoint(
    session: vscode.DebugSession,
    hitIds: readonly number[],
  ): ServerStopPlace | undefined {
    // An id the page's adapter gave a server stop's breakpoint names it also where the page bound it at a place the stop refuses (F2).
    const serverStopOf = (id: number): ServerStopPlace | undefined =>
      this.serverStopsInPage().find(
        (stop) => stop.breakpoint?.wasAnsweredWith(session, id) === true,
      )
    // Every breakpoint the pause hit must be a server stop's, so a breakpoint of the page's own is never resumed past.
    return hitIds.length > 0 && hitIds.every((id) => serverStopOf(id))
      ? serverStopOf(hitIds[0]!)
      : undefined
  }
}
