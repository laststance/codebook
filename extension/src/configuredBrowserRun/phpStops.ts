import { REPOSITORY_BROWSER_ACTION, VITE_SERVER_ANY_ROUTE } from '../constants'
import type { StopIndex } from '../domainTypes'
import type {
  LaravelPlan,
  LaravelServer,
  PhpHitVerdict,
  PhpPassReason,
  PhpRequestJudge,
  PhpRequestPause,
} from '../laravelRunTypes'
import type { ConfiguredRuntimeSnapshot } from '../runtime'
import type { PauseIdentity } from '../runtimeSupport/pauseGate'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'
import { afterOperationOf } from '../utils/afterOperationOf'
import type {
  Continuation,
  EventReceipt,
  PhpRequestStop,
  PhpStop,
  StopMark,
} from '../utils/configuredBrowserRunHelpers'
import { declaredPhpStopsOf } from '../utils/declaredPhpStopsOf'
import { maskLearnerSecretText } from '../utils/maskLearnerSecretText'
import { pageValuesOfPhpStop } from '../utils/pageValuesOfPhpStop'
import { recordedStateOfPhpStop } from '../utils/recordedStateOfPhpStop'
import type { TrackedRouteHandlerRequest } from '../utils/routeHandlerRequests'
import { servedRequestFactOf } from '../utils/servedRequestFactOf'
import { servedRequestVerdictOf } from '../utils/servedRequestVerdictOf'
import { documentAtPauseOf } from '../utils/stopTurnRules'

import type { PhpStopsHost } from './phpStopsHost'

/** A hit that was judged the learner's: PHP stands at the stop, and its values are read before it is shown. */
type ClaimedHit = {
  stopIndex: StopIndex
  /** The hit's own moment, which is the pause's. */
  receipt: EventReceipt
}

/** Lets a hit run on, and says why. @example passed('after-retired') // => { action: 'pass', reason: 'after-retired' } */
const passed = (reason: PhpPassReason): PhpHitVerdict => ({
  action: 'pass',
  reason,
})

/**
 * Makes the mark of a PHP stop's breakpoint: once the run retires it, PHP runs over the line.
 * @param retire - Tells PHP's debugger.
 * @returns The mark; a second retirement tells nobody anything.
 * @example stopMark(() => server.retire(0)).retired // => false
 */
function stopMark(retire: () => void): StopMark {
  let isRetired = false
  return {
    get retired() {
      return isRetired
    },
    retire(): void {
      if (isRetired) return
      isRetired = true
      retire()
    },
  }
}

/**
 * Refuses a pause that stands somewhere else than the stop it names; called by {@link PhpStops} before the pause becomes one of the run.
 * @throws When the paused file or line is another one: the run would show and save this pause under the words of a stop where PHP never stood.
 * @example assertPauseAtStop({ ...pause, capture: { ...capture, source: { ...source, line: 35 } } }, entryOfLine33) // throws
 */
function assertPauseAtStop(
  { capture: { source: paused } }: PhpRequestPause,
  { index, stop: { source: declared } }: PhpRequestStop,
): void {
  if (
    paused.path === declared.path &&
    paused.hash === declared.hash &&
    paused.line === declared.line
  )
    return
  throw new Error(
    `PHP stood at ${paused.path}:${paused.line} for stop ${index}, which is declared at ${declared.path}:${declared.line}`,
  )
}

/**
 * Takes the pauses of the PHP that serves a Laravel page into the run of that page: whose request a hit belongs to, the pause's place among the run's stops with its picture, its values and its snapshot, and its continuation.
 *
 * Why it exists: such a pause has no module, no script and no session of js-debug, so nothing of the way a JavaScript stop goes can read it; what the two share, the order of the stops, the wait for a stop, the end of an operation and the giving up of a stop, stays the run's own and is reached through the host. PHP's debugger answers for the breakpoints: it asks {@link judgeHit} while a request stands at a declared line and sends {@link onPause} once it read the values.
 * Created by {@link LaravelRun} for a run with a stop in PHP.
 * @example
 * const phpStops = new PhpStops(createPhpStopsHost(run), () => server, () => server.isJudgingBreak)
 * run.routeHandlerStops = phpStops.collect(plan)
 */
export class PhpStops implements PhpRequestJudge {
  /** The PHP stops by the one name a stop has: its place among all declared stops of the run ({@link declaredPhpStopsOf}), the page's among them. */
  private entries: ReadonlyMap<StopIndex, PhpRequestStop> = new Map()
  /** How many hits are being judged. */
  private openVerdicts = 0
  /** The hits whose pause has not come yet, by the stamp of the request that stands: two workers can stand at one stop, and a request stands at one stop at a time. */
  private readonly claimed = new Map<string, ClaimedHit>()
  /** The requests that paused so far, by their stamps. The run keeps the page's latest requests only ({@link RouteHandlerRequests}), and a page that polls sends more while the learner reads a pause; the request that stands there still has its later stops to reach. */
  private readonly pausedRequests = new Map<
    string,
    TrackedRouteHandlerRequest
  >()
  /** When the pause that is shown now was taken, for the journal. */
  private pausedAtMs?: number

  /**
   * @param host - The run.
   * @param server - Gives the run's web server; it exists once a stop can be hit.
   * @param isPhpAtBreak - Whether PHP stands at a line nobody judged yet; also before there is a server.
   */
  constructor(
    private readonly host: PhpStopsHost,
    private readonly server: () => LaravelServer,
    private readonly isPhpAtBreak: () => boolean,
  ) {}

  /**
   * Makes a waiting stop of each PHP stop, armed from the start: a hit before its operation is judged, so nothing has to be set at the operation.
   * @param plan - The plan, whose `stops` name each PHP stop by its declared place.
   * @returns The stops, for the run's list of those that wait for a request.
   * @throws When the plan holds another list of PHP stops than the declaration, or a stop's file is not among the cited ones: a pause would be shown as that of another stop.
   * @example phpStops.collect(plan)[0]?.operationIndex // => 3
   */
  collect(plan: LaravelPlan): PhpRequestStop[] {
    const { configuration, descriptor } = this.host.definition
    const declared = declaredPhpStopsOf(configuration)
    if (plan.stops.length !== declared.length)
      throw new Error(
        `The plan of the Laravel run holds ${plan.stops.length} PHP stops, and ${declared.length} are declared`,
      )
    const entries = declared.map(({ declaredIndex, ...stop }) => {
      const checked = plan.stops.find(({ index }) => index === declaredIndex)
      const cited = descriptor.sources.find(
        ({ path }) => path === stop.source.path,
      )
      if (
        !cited ||
        checked?.citedPath !== stop.source.path ||
        checked.line !== stop.source.line
      )
        throw new Error(
          `The plan of the Laravel run holds another stop ${declaredIndex} than ${stop.source.path}:${stop.source.line}`,
        )
      return {
        kind: 'php-request' as const,
        stop,
        index: declaredIndex,
        // Every request of the page may reach the line; which one did is told by its stamp.
        route: VITE_SERVER_ANY_ROUTE,
        operationIndex: afterOperationOf(stop) ?? 0,
        sourcePath: checked.realPath,
        sourceText: cited.text,
        packageRelative: stop.source.path,
        requestedLine: stop.source.line,
        breakpoint: stopMark(() => {
          // PHP's debugger lets a request go that waits here behind the shown pause, and tells nobody.
          for (const [stamp, { stopIndex }] of this.claimed)
            if (stopIndex === declaredIndex) this.claimed.delete(stamp)
          this.server().retire(declaredIndex)
        }),
      }
    })
    this.entries = new Map(entries.map((entry) => [entry.index, entry]))
    return entries
  }

  /**
   * Whether PHP stands at a hit that is being judged, or whose pause the learner sees once its values are read.
   *
   * Why it has no time of its own: PHP stands there however long that takes. A hit is over when its pause is shown, its stop is given up or its request is gone ({@link onHitDropped}), and what never comes ends the run at the operation's own deadline.
   * Asked before each key of a text that is typed key by key, since a key that goes out now would change the page beside the request that is shown, or make it cancel that request; and by an expired deadline, which waits a moment for the hit's end ({@link ConfiguredBrowserRun.isServerHitUnderWay}).
   */
  get isHitUnderWay(): boolean {
    return (
      this.openVerdicts > 0 ||
      this.claimed.size > 0 ||
      // PHP is asked where it stands first, and only then whose request it is.
      this.isPhpAtBreak()
    )
  }

  isOfPage(stamp: string): boolean {
    return (
      this.pausedRequests.has(stamp) ||
      this.host.pageRequestStamps?.requestOf(stamp) !== undefined
    )
  }

  /**
   * Whose a hit is: the page's request that PHP serves has to have been sent after the stop's operation.
   * @param hit - The stop, and the stamp the debugger read of the request.
   * @returns The verdict. While the run ends there is none: an answer would let the request go on, and it has to stand until PHP is ended.
   * @example await phpStops.judgeHit({ stopIndex: 0, stamp }) // => { action: 'pause', request: { method: 'POST', … } }
   */
  async judgeHit(hit: {
    stopIndex: StopIndex
    stamp: string
  }): Promise<PhpHitVerdict> {
    // The pause's own time is this moment: the page's requests its fact lists were sent no later.
    const receipt = this.host.firstReceiptOf(hit)
    this.openVerdicts += 1
    try {
      const verdict = await this.verdictOf(hit)
      // A stop that was shown or given up in this moment gets no pause of this request any more.
      if (verdict.action === 'pause' && this.waitingAt(hit.stopIndex))
        this.claimed.set(hit.stamp, {
          stopIndex: hit.stopIndex,
          receipt,
        })
      return this.host.isOverForServer()
        ? await new Promise<never>(() => undefined)
        : verdict
    } finally {
      this.openVerdicts -= 1
    }
  }

  /**
   * Forgets a hit whose request ended before PHP stood at the stop for it, so nobody waits for its values. Another request that stands there keeps its own hit.
   * @param hit - The stamp of the request.
   * @example phpStops.onHitDropped({ stamp }) // passedHitsOf(entry).isClaimed is false again
   */
  onHitDropped({ stamp }: { stamp: string }): void {
    this.claimed.delete(stamp)
  }

  /** Judges a hit by the browser's record of its request. Called by {@link judgeHit}. */
  private async verdictOf({
    stopIndex,
    stamp,
  }: {
    stopIndex: StopIndex
    stamp: string
  }): Promise<PhpHitVerdict> {
    // An aborted run ends the wait for the record by an error; the hit then stands like any other of that moment.
    const request =
      this.pausedRequests.get(stamp) ??
      (await this.host.pageRequestOfStamp(stamp).catch(() => undefined))
    // Asked after the wait: the stop can have been shown or given up meanwhile.
    const entry = this.waitingAt(stopIndex)
    if (!entry) return passed('after-retired')
    if (!request) return passed('unknown-request')
    const verdict = servedRequestVerdictOf({
      request,
      operationIndex: entry.operationIndex,
      operationsDispatched: this.host.operationsDispatched,
    })
    if (verdict.action === 'resume') return passed(verdict.reason)
    this.pausedRequests.set(stamp, request)
    // PHP's values are read once this answer is there, with everything hidden that its request can bring.
    await this.host.sentBackHidden
    return {
      action: 'pause',
      request: servedRequestFactOf(request, {
        ...this.host.requestFactContextOf(entry.operationIndex),
        server: 'php',
        requestNumber: request.requestNumber,
        placeAmongAlike:
          this.host.routeHandlerRequests?.placeAmongAlike(request),
      }),
    }
  }

  /** Gives a stop that was neither shown nor given up. */
  private waitingAt(stopIndex: StopIndex): PhpRequestStop | undefined {
    const entry = this.entries.get(stopIndex)
    return entry && !entry.breakpoint.retired ? entry : undefined
  }

  /**
   * Takes a pause that PHP's debugger shows.
   * @param pause - The pause, read and hidden.
   * @example phpStops.onPause(pause) // the run's view reads paused-server once the picture is taken
   */
  onPause(pause: PhpRequestPause): void {
    this.host.track(this.take(pause))
  }

  /** Gives a pause its place in the run's order of stops and commits its observation. Called by {@link onPause}. */
  private async take(pause: PhpRequestPause): Promise<void> {
    const { stopIndex, stamp, identity } = pause
    const receipt =
      this.claimed.get(stamp)?.receipt ?? this.host.firstReceiptOf(pause)
    // The page can stand at a stop of its own: the pause observed first is shown first.
    const heldMs = await this.host.waitBehindHeldStop()
    this.host.alive()
    const entry = this.waitingAt(stopIndex)
    if (!entry) {
      // The run went on without this stop: its request goes on too.
      this.host.evidence.record('php.late-pause-continued', { stopIndex })
      await this.server().continuePause(identity)
      return
    }
    assertPauseAtStop(pause, entry)
    const stop: PhpStop = {
      ...entry.stop,
      declaredIndex: entry.index,
      apiRequest: pause.request,
      language: 'php',
      sourceText: entry.sourceText,
      breakpoint: entry.breakpoint,
    }
    entry.breakpoint.retire()
    this.host.adoptRouteHandlerPause(entry, stop)
    this.pausedAtMs = this.host.evidence.elapsedMs()
    this.host.acceptPhpPause(identity)
    this.host.evidence.record('php.stopped', {
      participant: 'server',
      ...identity,
      declaredIndex: entry.index,
      operationIndex: entry.operationIndex,
      heldMs,
    })
    await this.observe(stop, pause, receipt)
  }

  /**
   * Takes the picture of the page at a PHP pause, builds its observation and commits it.
   * @throws When the pause ended meanwhile, or its picture or evidence failed; the run then ends with that reason.
   */
  private async observe(
    stop: PhpStop,
    { identity, capture }: PhpRequestPause,
    receipt: EventReceipt,
  ): Promise<void> {
    const current = (): void => {
      this.host.alive()
      if (!this.host.participants.server.gate.matches(identity))
        throw new Error('Pause changed during inspection')
    }
    await this.host.verifySources()
    current()
    const pageRequests = await this.host.pageRequestsAt(receipt.wallMs)
    const typed = await this.host.typedCharactersAt(stop)
    current()
    const failure = await this.pictureFailure(identity, receipt, current)
    const id = `${identity.sessionId}:${identity.generation}`
    const committed = this.host.evidence.record('snapshot.committed', {
      snapshotId: id,
    })
    const secrets = this.host.windowLearnerSecrets()
    const snapshot: ConfiguredRuntimeSnapshot = {
      id,
      itemId: this.host.definition.descriptor.itemId,
      actionId: REPOSITORY_BROWSER_ACTION,
      capturePhase: 'paused-server',
      participant: 'server',
      execution: 'server-action',
      declaredIndex: stop.declaredIndex,
      executionIndex: this.host.snapshots.length,
      apiRequest: stop.apiRequest,
      ...pageRequests,
      ...typed,
      ...this.host.undrawnPageFact('paused-server'),
      pause: { ...identity },
      capturedAt: committed.wallTime,
      elapsedMs: committed.elapsedMs,
      debugger: recordedStateOfPhpStop(capture, {
        path: stop.source.path,
        hash: stop.source.hash,
        text: stop.sourceText,
      }),
      source: {
        text: stop.sourceText,
        hash: stop.source.hash,
        line: capture.source.line,
        // PHP pauses at a line and names no column.
        column: 1,
        language: 'php',
      },
      ...pageValuesOfPhpStop(capture, stop.inspections, (text) =>
        maskLearnerSecretText(text, secrets),
      ),
    }
    await this.host.commitObservation({ stop, snapshot, current, failure })
  }

  /** Takes the page's picture at a pause. @returns What went wrong with it, which ends the run once the pause's values are kept. */
  private async pictureFailure(
    identity: PauseIdentity,
    receipt: EventReceipt,
    current: () => void,
  ): Promise<Error | undefined> {
    try {
      await this.host.capture(
        'paused-server',
        current,
        identity,
        documentAtPauseOf(receipt),
      )
      current()
      return undefined
    } catch (error) {
      current()
      const failure = error instanceof Error ? error : new Error(String(error))
      this.host.failPendingImage('paused-server', failure)
      return failure
    }
  }

  /**
   * Lets PHP go on from the pause that is shown.
   * Called by {@link ConfiguredBrowserRun.continue} once the pause is reserved, the sources are confirmed and the next stop is armed.
   * @param continuation - The continuation under way.
   * @throws When PHP's debugger refuses or does not answer.
   * @example await phpStops.resume(continuation)
   */
  async resume(continuation: Continuation): Promise<void> {
    await awaitResponse(
      this.server().continuePause(continuation.pause),
      "PHP's continue",
      this.host.abort.signal,
    )
    this.host.alive()
    this.host.evidence.record('php.resumed', {
      participant: 'server',
      generation: continuation.pause.generation,
      pausedForMs:
        this.pausedAtMs === undefined
          ? undefined
          : this.host.evidence.elapsedMs() - this.pausedAtMs,
    })
    this.host.participants.server.gate.invalidate()
    // PHP's debugger is one party: its answer is the receipt a JavaScript runtime gives on three ways.
    continuation.response = true
    continuation.dap = true
    continuation.cdp = true
    this.host.beginAfter(continuation)
  }

  /**
   * Says why PHP ran past a stop so far, by reason, for the sentence about a stop that was not reached.
   * @param entry - The waiting stop.
   * @returns The counts, and whether a request of its operation stands at the line now without having been shown.
   * @example phpStops.passedHitsOf(entry) // => { hits: { 'before-operation': 2 }, isClaimed: false }
   */
  passedHitsOf(entry: PhpRequestStop): {
    hits: ReturnType<LaravelServer['passedHits']>
    isClaimed: boolean
  } {
    return {
      hits: this.server().passedHits(entry.index),
      isClaimed: [...this.claimed.values()].some(
        ({ stopIndex }) => stopIndex === entry.index,
      ),
    }
  }
}
