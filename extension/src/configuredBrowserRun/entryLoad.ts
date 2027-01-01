import {
  ACTIVE_TIMEOUT_MS,
  ENTRY_LOAD_POLL_MS,
  ENTRY_SERVER_QUIET_MS,
  MILLISECONDS_PER_SECOND,
  SERVER_ANSWER_LIMIT_MS,
  SERVER_REQUEST_CEILING_MS,
} from '../constants'
import type { StopIndex } from '../domainTypes'
import type { PreparationWait } from '../runtime'
import type { Cdp } from '../runtimeSupport/cdp'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'
import { afterOperationOf } from '../utils/afterOperationOf'
import {
  asModuleStop,
  moduleStopsOf,
  requireModuleStop,
  type EntryLoadState,
  type ModuleStop,
  type PreparedStop,
} from '../utils/configuredBrowserRunHelpers'
import {
  entryBrowserStopNotReachedText,
  entryStopCauseWords,
  type EntryStopAhead,
} from '../utils/entryStopNotReachedWords'
import { formatRefusalFailure } from '../utils/formatRefusalFailure'
import {
  pagesNotReachedMessage,
  type EntryTimeStart,
} from '../utils/pagesNotReachedMessage'
import { redactNextEntryPath } from '../utils/redactNextEntryPath'
import { isEntryBrowserStop } from '../utils/stopTurnRules'
import { withoutRefusalCode } from '../utils/withoutRefusalCode'

import type { EntryLoadHost } from './entryLoadHost'
import type { UnreachedStop } from './missedStops'

/** How an entry-render stop was missed: `load-first` when the page finished loading before it was hit, `not-hit` when its time was over first, `hit-limit` when the resumed hits of a Pages stop reached {@link PAGES_STOP_RESUMED_HIT_LIMIT}. */
type EntryStopMiss = 'load-first' | 'not-hit' | 'hit-limit'

const isInServer = ({ participant }: EntryStopAhead): boolean =>
  participant === 'server'

/**
 * The entry-load phase of a version 3 run that declares stops of the entry load (`afterOperation: 0`, X14): arms them all, drives the entry navigation and ends once the entry page has loaded after the last of them was continued or given up.
 *
 * Why it exists: a server render stop pauses the response of the entry page, so the page cannot load before the learner continues; the phase is its own, not an operation 0. The pause pipeline publishes each pause as for a server action.
 * A stop that the load does not reach is told as after an operation (API 1.84): the run goes on without it, since a line that did not run is an answer to the learner's question. A page that does not load ends the run.
 * Created by {@link ConfiguredBrowserRun}, which keeps its own position among the stops and tells the phase of each continue.
 * @example if (this.entryLoad.stopsAhead().length) await this.entryLoad.run(cdp)
 */
export class EntryLoad {
  /** Set from the arming of the stops until the entry page loaded after the last continue. */
  private state?: EntryLoadState

  constructor(private readonly host: EntryLoadHost) {}

  /** Whether the phase is under way. */
  get isUnderWay(): boolean {
    return this.state !== undefined
  }

  /** Lists the stops of the entry load that did not pause yet, in declared order: the sealed ones, and those of a Turbopack run, which wait for their script. Called by {@link ConfiguredBrowserRun.loadEntryPage} and by everything that ends or words that load. @example entryLoad.stopsAhead().length // 1 for a run declaring one stop afterOperation 0 */
  stopsAhead(): EntryStopAhead[] {
    return [
      ...this.sealedStops().map((stop) => this.aheadOf(stop)),
      ...(this.host.pageStops?.entryStopsAhead() ?? []),
    ]
  }

  /** Gives a sealed stop as {@link stopsAhead} lists it. @example entryLoad.aheadOf(stop).place // 'lib/orders.ts:91' */
  aheadOf(stop: ModuleStop): EntryStopAhead {
    return {
      declaredIndex: stop.declaredIndex,
      participant: stop.participant,
      place: this.host.stopBinding.declaredAt(stop),
      isPagesStop: this.host.isPagesServerStop(stop),
      breakpoint: this.host.armedStops.has(stop) ? stop.breakpoint : undefined,
    }
  }

  /**
   * Loads the entry page with its stops. They are armed and acknowledged before the navigation starts, the first load is the armed render, and `Page.navigate`'s answer, which a pause before the shell flush holds, is awaited under the run's deadlines (X17). A poll of the main frame's document ends the phase.
   * Called once, by {@link ConfiguredBrowserRun.loadEntryPage}.
   * @param cdp - The page's channel.
   * @throws The run's failure (via {@link ConfiguredBrowserRun.alive}) when a stop cannot be placed, or the page does not load.
   * @example await this.entryLoad.run(cdp)
   */
  async run(cdp: Cdp): Promise<void> {
    const { host } = this
    let resolveDone = (): void => undefined
    const entry: EntryLoadState = {
      done: {
        promise: new Promise<void>((resolve) => {
          resolveDone = resolve
        }),
        resolve: () => resolveDone(),
      },
      finishing: false,
      loaderId: undefined,
      startedAtMs: performance.now(),
      pausedStops: host
        .stopsPausedSoFar()
        .map((stop) => host.stopBinding.declaredAt(stop)),
    }
    this.state = entry
    await this.armStops()
    this.boundFirstStop()
    host.openCausalWindowOfStop(host.stops[host.stopIndex])
    this.openWindowsOfWaiting()
    await host.navigateToEntry(cdp, { answerMayBeHeld: true })
    entry.timer = setInterval(
      () => host.track(this.poll(entry)),
      ENTRY_LOAD_POLL_MS,
    )
    try {
      // A stop of the run ends the wait; the deadlines of the run bound it otherwise.
      await awaitResponse(
        entry.done.promise,
        'entry page load',
        host.abort.signal,
        SERVER_REQUEST_CEILING_MS,
      )
    } finally {
      clearInterval(entry.timer)
    }
    host.alive()
    // The document is complete, so its answer is there, whether or not the browser has said so yet.
    host.serverAnswer.end()
    this.state = undefined
  }

  /** Notes the document that the main frame committed: the load counts only that of this navigation (X17). @example entryLoad.noteDocument(frame.loaderId) */
  noteDocument(loaderId: string): void {
    if (this.state) this.state.loaderId = loaderId
  }

  /** Notes a stop that was continued, for the words of a later miss. @example entryLoad.noteContinued(stop) */
  noteContinued(stop: PreparedStop): void {
    if (!this.state) return
    this.state.pausedStops.push(this.host.stopBinding.declaredAt(stop))
    // What the page does next has its whole time again.
    this.state.loadedAtMs = undefined
    this.state.continuedAtMs = performance.now()
  }

  /** Leaves a time out of what counts since the page has loaded: the program stood in it, and the run waited to hear where. Called by {@link ConfiguredBrowserRun.leaveOut}. @example entryLoad.leaveOut(19_000) */
  leaveOut(milliseconds: number): void {
    const { state } = this
    if (!state) return
    // All of them, so that their order stays: a failure names the last one.
    for (const key of [
      'loadedAtMs',
      'completedAtMs',
      'continuedAtMs',
      'passedAtMs',
    ] as const)
      if (state[key] !== undefined) state[key] += milliseconds
  }

  /**
   * Goes on with the entry load of a Turbopack run after a stop of it was continued while others still wait for their script, as {@link ConfiguredBrowserRun.beginAfter} does with the next sealed stop.
   * Called by {@link ConfiguredBrowserRun.beginAfter}. A pause in Codebook's own request gives the run back to that request instead ({@link ConfiguredBrowserRun.finishPreparationPause}).
   * @param continuedStop - The stop just continued.
   * @returns `true` when others wait and the run goes on to them.
   * @example if (this.entryLoad.goesOnToWaitingStop(this.stops[0]!)) return
   */
  goesOnToWaitingStop(continuedStop: PreparedStop): boolean {
    const ahead =
      afterOperationOf(continuedStop) === 0 &&
      !asModuleStop(continuedStop)?.preparationRequest
        ? this.host.pageStops?.entryStopsAhead()
        : undefined
    if (!ahead?.length) return false
    this.host.moveBehindContinuedStop('acting')
    this.noteContinued(continuedStop)
    this.boundNextStop(ahead)
    this.openWindowsOfWaiting()
    return true
  }

  /** Ends the pauses of the phase once its last stop was continued: the run waits for the page to load, bounded by the active bound from this continue (X12), else it fails with `ENTRY_LOAD_TIMEOUT`. Called by {@link ConfiguredBrowserRun.finishEntryRenderStops}. @example entryLoad.finish(stop) */
  finish(continuedStop: PreparedStop): void {
    this.noteContinued(continuedStop)
    // The page finishes loading: the status item reads `Page load · finishing` for this state.
    this.host.moveBehindContinuedStop('resuming')
    if (this.state) this.state.finishing = true
    this.host.progressDeadline(ACTIVE_TIMEOUT_MS, () => this.timeoutText())
  }

  /**
   * Says what the run waits for once the page has loaded and a stop of the load is still ahead, and since when.
   * Called by {@link ConfiguredBrowserRun.preparationWaitView}: until then it says that the browser loads the page.
   * @returns The wait; `undefined` before the page has loaded, at a pause, and without such a stop.
   * @example entryLoad.waitAfterLoad()?.text // => 'The page has loaded. The run waits up to 20 s for declared stop app/orders/page.tsx:8.'
   */
  waitAfterLoad(): PreparationWait | undefined {
    const { completedAtMs, loadedAtMs, continuedAtMs } = this.state ?? {}
    const sinceMs = completedAtMs ?? loadedAtMs
    if (sinceMs === undefined || !this.host.isNothingPaused()) return undefined
    const [next] = this.stopsAhead()
    return (
      next && {
        text: `The page has loaded. The run waits up to ${ACTIVE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s for declared stop ${next.place}.`,
        startedAtMs: Math.round(
          performance.timeOrigin + Math.max(sinceMs, continuedAtMs ?? 0),
        ),
      }
    )
  }

  /**
   * Lists the stops of the load that the run can go on without, once their wait is over: those on the server, whose time ends once the page has loaded and asks it for nothing more ({@link isServerDone}), else those of the page, which have 20 s more.
   * Called by {@link ConfiguredBrowserRun.unreachedStops} for a deadline that expired, and by {@link noteCompleted}.
   * @returns The stops, each with the way to say why; none while anything is paused, and for a page that the server never answered or that never loaded, which ends the run.
   * @example entryLoad.stopsToGiveUp()[0]?.place // => 'app/shop/page.tsx:12'
   */
  stopsToGiveUp(): UnreachedStop[] {
    const { host, state } = this
    if (
      !state ||
      host.stopRelease ||
      host.serverAnswer.isOverdue ||
      !host.isNothingPaused()
    )
      return []
    const ahead = this.stopsAhead(),
      onServer = ahead.filter(isInServer)
    const isOfPageDue = !onServer.length && state.completedAtMs !== undefined
    const how = this.serverMiss
    return (isOfPageDue ? ahead : onServer).map((stop): UnreachedStop => {
      const { declaredIndex, participant, place, breakpoint } = stop
      return {
        declaredIndex,
        participant,
        place,
        breakpoint,
        waitsBehind: undefined,
        explain: (givenUp) =>
          host.withServerFacts(() =>
            isInServer(stop)
              ? withoutRefusalCode(this.notReachedText(how, stop, givenUp))
              : this.pageMissText(stop),
          ),
      }
    })
  }

  /** How the stops on the server were missed, once their wait is over: whether the page had loaded by then. */
  private get serverMiss(): Exclude<EntryStopMiss, 'hit-limit'> {
    return this.state?.loadedAtMs === undefined ? 'not-hit' : 'load-first'
  }

  /** Goes on with the load once the run has given stops of it up: to those of the page, which wait until it has loaded, else to the end of the load. A stop that was reached after all is the learner's, whose continue goes on with it. Called by {@link ConfiguredBrowserRun.releaseUnreachedStops}. @example entryLoad.goOnWithoutMissed() */
  goOnWithoutMissed(): void {
    const { host, state } = this
    if (!state || !host.isNothingPaused()) return
    state.passedAtMs = performance.now()
    if (this.stopsAhead().length > 0) {
      host.openCausalWindowOfStop(host.stops[host.stopIndex])
      this.openWindowsOfWaiting()
      this.waitForBrowserStop()
      return
    }
    host.noteStopsOfLoadPassed()
    state.finishing = true
    host.progressDeadline(ACTIVE_TIMEOUT_MS, () => this.timeoutText())
  }

  /**
   * Starts a 20 s wait for a browser stop of the entry load now, for {@link noteCompleted} (the page completed) and {@link ConfiguredBrowserRun.beginAfter} (an earlier entry stop was continued): D4 counts the wait from the later of the two, and the setup budget never bounds it, because it is not credited for the compile before the first pause.
   * At expiry a page that never completed fails with {@link timeoutText}, and on a completed page the stop is given up ({@link stopsToGiveUp}).
   * @example this.entryLoad.waitForBrowserStop()
   */
  waitForBrowserStop(): void {
    this.host.progressDeadline(ACTIVE_TIMEOUT_MS, () => {
      // The first stop that is still ahead as the wait ends: each pause begins a new one.
      const [stop] = this.stopsAhead()
      return this.state?.completedAtMs === undefined || !stop
        ? this.timeoutText()
        : this.pageMissText(stop)
    })
  }

  /** Words why a stop of the page was not reached; its time counts anew from each pause. Called for a stop that is given up and for a run that cannot go on without it. */
  private pageMissText(stop: EntryStopAhead): string {
    const { completedAtMs = 0, continuedAtMs = 0 } = this.state ?? {}
    return entryBrowserStopNotReachedText(stop, continuedAtMs > completedAtMs)
  }

  /**
   * Words why an entry-render stop was not reached: the page loaded without it, it was not hit within the active bound, or its resumed hits reached the limit.
   * Records the fields that the reason, or the failure where the run cannot go on, carries (`SERVER_STOP_NOT_REACHED`, phase `entry-render`; no input was sent, so no side effects).
   * @param how - How the stop was missed.
   * @param missed - The stop; without it the first one that did not pause yet.
   * @param givenUp - The stops that the run goes on without; every stop still ahead without it.
   * @returns The coded text.
   * @example entryLoad.notReachedText('load-first') // 'SERVER_STOP_NOT_REACHED: The page finished without reaching declared stop lib/orders.ts:91. …'
   */
  notReachedText(
    how: EntryStopMiss,
    missed?: EntryStopAhead,
    givenUp?: ReadonlySet<StopIndex>,
  ): string {
    const { host } = this
    const remaining = this.stopsAhead(),
      stop =
        missed ??
        remaining[0] ??
        this.aheadOf(requireModuleStop(host.stops[host.stopIndex])),
      { place, isPagesStop: isPages } = stop,
      time = this.time()
    host.noteOperationFailure({
      code: 'SERVER_STOP_NOT_REACHED',
      operationIndex: 0,
      sent: 'not-sent',
      sideEffects: this.sideEffects(),
      logId: host.logIdOfStart,
      serverRender: {
        phase: 'entry-render',
        stop: place,
        pausedStops: [...(this.state?.pausedStops ?? [])],
        notReachedStops: remaining
          .filter(({ declaredIndex }) => givenUp?.has(declaredIndex) ?? true)
          .map((other) => other.place),
        ...(isPages ? { pages: host.pagesFailureFacts(place) } : {}),
      },
    })
    // The endings but `not-hit` are not about time.
    const withServer = (text: string): string =>
      how === 'not-hit' ? `${text}${time.serverWords}` : text
    if (isPages)
      return formatRefusalFailure(
        'SERVER_STOP_NOT_REACHED',
        withServer(
          pagesNotReachedMessage({
            place,
            phase: 'entry-render',
            how,
            seconds: time.seconds,
            since: time.since,
            resumedHits: host.pagesLedger.resumedHitsOf(place),
          }),
        ),
      )
    const opening =
      how === 'load-first'
        ? `The page finished without reaching declared stop ${place}.`
        : withServer(
            `The page did not reach declared stop ${place} within ${time.seconds} s of ${time.since}.`,
          )
    // A stop the preparation window covered would have paused at its module's first evaluation, so module scope is no longer a cause of its own; the other candidates are named instead.
    const causes = entryStopCauseWords(
      stop,
      host.preparationCoveredStops.has(stop.declaredIndex),
    )
    return formatRefusalFailure(
      'SERVER_STOP_NOT_REACHED',
      `${opening} ${causes}`,
    )
  }

  /** Arms and acknowledges every stop of the entry load before the page is asked to load (X14). */
  private async armStops(): Promise<void> {
    const { host } = this
    for (const stop of this.sealedStops()) {
      if (isEntryBrowserStop(stop))
        await host.stopBinding.armBrowserEntryStop(stop)
      else await host.stopBinding.armStop(stop)
      host.armedStops.add(stop)
      host.alive()
    }
    await this.host.entryStarts.arm(
      this.sealedStops()
        .filter(isEntryBrowserStop)
        .map((stop) => ({
          index: stop.declaredIndex,
          modulePath: host.nextModulePathOf(stop),
          breakpoint: stop.breakpoint,
        })),
    )
    await host.pageStops?.arm(0)
  }

  /**
   * Lists the sealed stops of the entry load: the ones a version 3 configuration declares with `afterOperation: 0`, in declared order. They come first, because `afterOperation` never decreases along the declared order.
   * @returns The stops that did not pause; none for versions 1 and 2.
   */
  private sealedStops(): ModuleStop[] {
    // A stop that paused in the preparation window is behind the run already.
    return moduleStopsOf(this.host.stops.slice(this.host.stopIndex)).filter(
      (stop) => afterOperationOf(stop) === 0,
    )
  }

  /** Ends the setup budget: the 20 s bound of the first entry-render pause starts (task 2). */
  private boundFirstStop(): void {
    const isOfPageAlone = this.stopsAhead().every(
      ({ participant }) => participant === 'browser',
    )
    // A run with only browser stops at the entry load keeps the setup budget as the bound of the page load: its stop runs after the page's own code loads, and its 20 s wait starts once the page finished loading.
    if (isOfPageAlone) this.host.armSetupDeadline()
    // A render the warmed page started by itself can reach a stop while the stops are armed: that stop is paused and held already, and the bound of a stop not yet reached would end the run while the learner reads it (Cycle 0136 native check).
    else if (!this.isPauseAcceptedOrHeld()) this.boundServerStop()
  }

  /** Bounds the wait for the next stop of the entry load, from the continue of the one before: one of the page alone waits for the page to load first. @example this.boundNextStop(ahead) */
  private boundNextStop(ahead: readonly EntryStopAhead[]): void {
    const isOfPageAlone = ahead.every(
      ({ participant }) => participant === 'browser',
    )
    if (this.state && isOfPageAlone) this.waitForBrowserStop()
    else this.boundServerStop()
  }

  /** Gives the stops on the server 20 s from now: from the navigation, from the continue of a stop, and from the end of the page's load. */
  private boundServerStop(): void {
    this.host.progressDeadline(ACTIVE_TIMEOUT_MS, () =>
      this.notReachedText(this.serverMiss),
    )
  }

  /** Takes the next pause of each runtime with a stop that waits for its script in the entry load for the run's. */
  private openWindowsOfWaiting(): void {
    for (const { participant } of this.host.pageStops?.entryStopsAhead() ?? [])
      this.host.openCausalWindow(participant)
  }

  /**
   * Reads, while no server-render pause is held, whether the main frame's committed document finished loading.
   * The load counts only for the document the main frame committed after the navigation: an old document's `complete` (the blank page before the commit) and a child frame's load do not, because the read asks the main frame for its own `document.readyState` and waits for the commit event of its loader first (X17).
   */
  private async poll(entry: EntryLoadState): Promise<void> {
    const { host } = this
    // A read still pending (the page's JS is paused) is not stacked with another one.
    if (!this.mayLook(entry) || entry.readInFlight) return
    const readLoaderId = entry.loaderId
    entry.readInFlight = true
    const read = await host
      .requireCdp()
      .requestQuietly('Runtime.evaluate', {
        expression: 'document.readyState',
        returnByValue: true,
      })
      // A failed read (context gone in a commit, request timeout) is "not loaded yet"; the entry-load deadline and the failure codes still bound the phase.
      .catch(() => undefined)
      .finally(() => {
        entry.readInFlight = false
      })
    // A document committed while the read was in flight is another loader's: this read says nothing about it.
    if (
      read?.result.value === 'complete' &&
      entry.loaderId === readLoaderId &&
      this.mayLook(entry)
    )
      this.noteCompleted(entry)
  }

  /** Whether the page can be asked, and its answer counts: the phase is under way, its document was committed, and nothing stands at a pause. */
  private mayLook(entry: EntryLoadState): boolean {
    const { cleaning, status } = this.host
    return (
      !cleaning &&
      this.state === entry &&
      entry.loaderId !== undefined &&
      status !== 'failed' &&
      !this.host.stopRelease &&
      !status.startsWith('paused-') &&
      !this.isPauseAcceptedOrHeld()
    )
  }

  /** Decides what a page that finished loading means for the stops still ahead. Called by {@link poll} at each look that finds the page loaded. */
  private noteCompleted(entry: EntryLoadState): void {
    const { host } = this
    // A hit of a stop that waits for its script is judged before it takes the run's place.
    if (host.pageStops && host.isJudgingPause()) return
    const remaining = this.stopsAhead()
    // The page loaded while a server entry-render stop was never hit.
    if (remaining.some(isInServer)) {
      this.waitForServerStop(entry)
      return
    }
    entry.loadedAtMs ??= performance.now()
    // A browser stop at the entry load may still run: the page's code that fetches on mount runs after the document completes. Its 20 s count from the later of this moment and the last continue of an earlier stop; a pause's own time is never counted, since the hold deadline replaces it.
    if (remaining.length) {
      if (entry.completedAtMs !== undefined) return
      entry.completedAtMs = performance.now()
      this.waitForBrowserStop()
      return
    }
    if (entry.finishing) entry.done.resolve()
  }

  /** Gives a stop on the server the time in which the page that has loaded can still call it, and gives it up once the server is done. Called by {@link noteCompleted} at each look. */
  private waitForServerStop(entry: EntryLoadState): void {
    // What the page does once it is there has its whole time, however long the load took.
    const isFirstLook = entry.loadedAtMs === undefined
    entry.loadedAtMs ??= performance.now()
    if (isFirstLook) this.boundServerStop()
    if (!this.isServerDone(entry.loadedAtMs)) return
    const missed = this.stopsToGiveUp()
    // While anything still stands for a moment, the next look decides.
    if (missed.length > 0)
      this.host.endExpiredWait(this.notReachedText('load-first'), missed)
  }

  /** Tells whether the server has nothing more to do for the page that has loaded, as far as its requests tell: code that runs once the page is there can still call it. A page that never falls quiet has the time of {@link boundServerStop}. Called by {@link noteCompleted} at each look. */
  private isServerDone(loadedAtMs: number): boolean {
    return (
      Math.min(
        performance.now() - loadedAtMs,
        this.host.openRequests.quietMs(),
      ) >= ENTRY_SERVER_QUIET_MS
    )
  }

  /**
   * Tells whether a stop was accepted or its pause hold runs: the run's status stays `preparing` or `acting` until {@link ConfiguredBrowserRun.inspect} commits the observation, and Chrome answers a `document.readyState` read while the page is paused, so a poll in that window must neither act nor replace the hold deadline; a stop that paused while the entry-render stops were armed keeps its hold the same way.
   */
  private isPauseAcceptedOrHeld(): boolean {
    return this.host.acceptedStop || this.host.holdingPause
  }

  /** What the run may have changed before any input: in a Pages or Vite custom-HTML run Codebook's own readiness request already ran project server or middleware code once, so it is not known; an App Router run keeps its text. */
  private sideEffects(): 'unknown' | 'none' {
    return this.host.pagesRun || this.host.viteCustomEntryRan
      ? 'unknown'
      : 'none'
  }

  /**
   * Tells what time a stop of the entry render had, and what it counted from: the limit of a server that has not answered the page, else the page's own time, which begins anew with a late answer.
   * @returns The seconds, their start, and the sentences about the server, empty unless its limit has passed.
   */
  private time(): {
    seconds: number
    since: EntryTimeStart
    serverWords: string
  } {
    const { serverAnswer } = this.host
    if (serverAnswer.isOverdue)
      return {
        seconds: SERVER_ANSWER_LIMIT_MS / MILLISECONDS_PER_SECOND,
        since: 'the entry navigation',
        serverWords: ` ${this.host.unansweredServerWords()}`,
      }
    const ownStart =
      this.state?.continuedAtMs === undefined
        ? 'the entry navigation'
        : 'the end of the last pause'
    return {
      seconds: ACTIVE_TIMEOUT_MS / MILLISECONDS_PER_SECOND,
      since: serverAnswer.wasAnsweredFor(ACTIVE_TIMEOUT_MS)
        ? "the server's answer"
        : ownStart,
      serverWords: '',
    }
  }

  /**
   * Words and records `ENTRY_LOAD_TIMEOUT`: the entry page did not load within the active bound after the last entry-render stop was continued or given up, or after the server's answer when that came later.
   * @returns The coded failure text, such as 'ENTRY_LOAD_TIMEOUT: The entry page did not finish loading within 20 s after its last entry-load pause. …'.
   */
  private timeoutText(): string {
    const { host, state } = this
    const lastPausedStop = state?.pausedStops.at(-1)
    host.noteOperationFailure({
      code: 'ENTRY_LOAD_TIMEOUT',
      operationIndex: 0,
      sent: 'not-sent',
      sideEffects: this.sideEffects(),
      logId: host.logIdOfStart,
      entryLoad: {
        ...(host.pagesRun ? { router: 'pages' as const } : {}),
        // The route passes the URL query redaction and the run's secret masking before any sink holds it (D15).
        entryRoute: host.maskRunText(
          redactNextEntryPath(host.definition.configuration.entryPath ?? '/'),
        ),
        ...(lastPausedStop === undefined ? {} : { lastPausedStop }),
        elapsedMs: Math.round(performance.now() - (state?.startedAtMs ?? 0)),
      },
    })
    return formatRefusalFailure('ENTRY_LOAD_TIMEOUT', this.timeoutWords())
  }

  /** Says since when the page did not load: a server that still works on it is told as such, and one that answered late from its answer on. Called by {@link timeoutText}. */
  private timeoutWords(): string {
    const { host } = this
    const { passedAtMs = 0, continuedAtMs = 0 } = this.state ?? {}
    const since =
      passedAtMs > continuedAtMs
        ? 'after Codebook went on without a stop that was not reached'
        : 'after its last entry-load pause'
    if (host.serverAnswer.isOverdue)
      return `The entry page did not finish loading ${since}. ${host.unansweredServerWords()}`
    const from = host.serverAnswer.wasAnsweredFor(ACTIVE_TIMEOUT_MS)
      ? "of the server's answer"
      : since
    return `The entry page did not finish loading within ${ACTIVE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s ${from}. Start a new run; if it repeats, check the app's own output.`
  }
}
