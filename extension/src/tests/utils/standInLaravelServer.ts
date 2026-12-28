import type { StopIndex } from '../../domainTypes'
import type {
  LaravelEntryAnswer,
  LaravelPlan,
  LaravelServer,
  LaravelServerEnd,
  LaravelServerEvents,
  PhpPassReason,
  PhpPassedHits,
  PhpRequestPause,
} from '../../laravelRunTypes'
import type { LldbRunCapture } from '../../lldbRunTypes'
import type { PauseIdentity } from '../../runtimeSupport/pauseGate'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'

/** What became of a request that ran a declared line: PHP ran past it, or stood there until the run let it go on or PHP was ended. */
export type HitEnd = 'ran past' | 'continued' | 'ended at the stop'

/** A request that stands at a stop. */
type StandingRequest = { pause: PhpRequestPause; end: (how: HitEnd) => void }

/** How {@link StandInLaravelServer.hit} plays a request beside what it reads. */
type HitOptions = Partial<LldbRunCapture> & {
  /** The browser gives the request up while the run judges it, so its connection is gone before the verdict comes. */
  isGoneMeanwhile?: true
}

/** What a stop reads, unless a test says something else. */
const TITLE_FACTS: LldbRunCapture['facts'] = [
  {
    path: "$data['title']",
    mode: 'value',
    display: "'お茶の時間'",
    type: 'string',
  },
]

/**
 * Stands in for Laravel's web server under PHP's debugger, with the behavior of {@link PhpRequestDebugServer}: a request without a stamp of the page is never stopped nor counted, a stop pauses once, its place is claimed in the step in which the verdict arrives, of several requests that stand one is shown at a time, and giving a stop up lets the request go that waits there behind the shown one.
 * Used by {@link laravelRunHarness}; a test plays each request that reaches a declared line with {@link hit}.
 * @example
 * const server = new StandInLaravelServer('http://localhost:52011', plan.stops, events, (step) => steps.push(step))
 * void server.hit(1, stamp) // pauses, or runs past
 */
export class StandInLaravelServer implements LaravelServer {
  /** What the entry page answers. */
  answer: LaravelEntryAnswer = { status: 200 }
  /** Holds what a stop read back from the run until the test lets it go, as a slow reading does. */
  readingHeld?: Promise<void>
  /** Holds each hit that was judged to pause until the test lets it go, before its stop is taken, as the hiding of what the program's objects keep does. */
  hidingHeld?: Promise<void>
  /** How many hits are held so. */
  hidingCount = 0
  /** Whether the values of a claimed stop are being read now. */
  isReading = false
  /** Makes the end of PHP's process group unconfirmed for this many stops. */
  unconfirmedEnds = 0
  output = ''
  private readonly retired = new Set<number>()
  private readonly passed = new Map<number, PhpPassedHits>()
  private readonly standing: StandingRequest[] = []
  private generation = 0
  /** A test sets it while PHP stands at a line and has not told its calls yet. */
  isJudgingBreak = false
  private hasEnded = false
  private tellEnd: (end: LaravelServerEnd) => void = () => undefined
  private tellLoss: (error: Error) => void = () => undefined
  private readonly ended = new Promise<LaravelServerEnd>((resolve, reject) => {
    this.tellEnd = resolve
    this.tellLoss = reject
  })

  /**
   * @param origin - Where the page is served.
   * @param stops - The plan's stops; a number that is none of theirs is refused, whoever says it.
   * @param events - The run.
   * @param step - Notes what happens to the server.
   */
  constructor(
    readonly origin: string,
    private readonly stops: LaravelPlan['stops'],
    private readonly events: LaravelServerEvents,
    private readonly step: (name: string) => void,
  ) {}

  async start(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    this.step('php started')
  }

  async answerOf(entryPath: string): Promise<LaravelEntryAnswer> {
    this.step(`php asked ${entryPath}`)
    return this.answer
  }

  async continuePause({ generation }: PauseIdentity): Promise<void> {
    const [shown] = this.standing
    if (shown?.pause.identity.generation !== generation)
      throw new Error('PHP stands at another pause')
    this.standing.shift()
    shown.end('continued')
    this.show()
  }

  retire(stopIndex: StopIndex): void {
    this.retired.add(this.stopAt(stopIndex).index)
    // The first one is shown and stays.
    const place = this.standing.findIndex(
      ({ pause }, index) => index > 0 && pause.stopIndex === stopIndex,
    )
    if (place === -1) return
    const [waiting] = this.standing.splice(place, 1)
    waiting?.end(this.pass(stopIndex, 'after-retired'))
  }

  passedHits(stopIndex: StopIndex): PhpPassedHits {
    return this.passed.get(this.stopAt(stopIndex).index) ?? {}
  }

  /** Finds a stop by its place among all declared stops, as PHP's debugger does. @throws For a page's stop, or a place counted among the PHP stops alone. */
  private stopAt(stopIndex: StopIndex): LaravelPlan['stops'][number] {
    const stop = this.stops.find(({ index }) => index === stopIndex)
    if (stop) return stop
    throw new Error(
      `No stop in PHP has the declared place ${stopIndex}; the plan has ${this.stops.map(({ index }) => index).join(', ')}`,
    )
  }

  outputTail(): string {
    return this.output
  }

  whenEnded(): Promise<LaravelServerEnd> {
    return this.ended
  }

  async stop(): Promise<{ left?: number }> {
    this.step('php ended')
    this.hasEnded = true
    for (const { end } of this.standing.splice(0)) end('ended at the stop')
    if (this.unconfirmedEnds > 0) {
      this.unconfirmedEnds -= 1
      return { left: 4242 }
    }
    return {}
  }

  /** PHP's web server ends by itself. @example server.crash({ exitCode: 255, outputTail: 'Segmentation fault' }) */
  crash(end: LaravelServerEnd): void {
    this.tellEnd(end)
  }

  /** PHP runs on, but its debugger can no longer follow it. @example server.lose(new StudyError('LARAVEL_SERVER_FAILED', '…', undefined, undefined, undefined, { reason: 'pause-failed' })) */
  lose(error: Error): void {
    this.tellLoss(error)
  }

  /** A request of the page tells what it brought as secrets, before its first statement. @example server.tellSecrets(['made-up-token']) */
  tellSecrets(secrets: readonly string[]): void {
    this.events.onSecrets(secrets)
  }

  /** The learner presses Continue or Step in the editor's own toolbar. */
  moveByEditor(): void {
    this.events.onForeignMove()
  }

  /**
   * Plays one request that reaches a declared line.
   * @param stopIndex - The place of the stop among all declared stops; the first one lies in the page, so the first stop in PHP is mostly 1.
   * @param stamp - What the request's header held; `undefined` for a request that the page's browser did not send.
   * @param options - What the stop reads, and whether the request is gone before it is judged.
   * @returns What became of the request, once it went on or PHP was ended.
   * @example await server.hit(1, undefined) // => 'ran past'
   */
  async hit(
    stopIndex: StopIndex,
    stamp: string | undefined,
    { isGoneMeanwhile, ...facts }: HitOptions = {},
  ): Promise<HitEnd> {
    const stop = this.stopAt(stopIndex)
    if (stamp === undefined || !this.events.isOfPage(stamp)) return 'ran past'
    if (this.retired.has(stopIndex))
      return this.pass(stopIndex, 'after-retired')
    const verdict = await this.events.judgeHit({ stopIndex, stamp })
    if (this.hasEnded) return 'ended at the stop'
    if (verdict.action === 'pause' && this.hidingHeld) {
      this.hidingCount += 1
      await this.hidingHeld
      this.hidingCount -= 1
    }
    // A request that is gone takes no stop from one that comes after it, and is counted nowhere.
    if (isGoneMeanwhile) {
      if (verdict.action === 'pause')
        this.events.onHitDropped({ stopIndex, stamp })
      return 'ran past'
    }
    if (verdict.action === 'pass') return this.pass(stopIndex, verdict.reason)
    // Another worker can have claimed the stop while this one was judged.
    if (this.retired.has(stopIndex))
      return this.pass(stopIndex, 'after-retired')
    this.retired.add(stopIndex)
    this.isReading = true
    await this.readingHeld
    this.isReading = false
    const pause: PhpRequestPause = {
      identity: {
        sessionId: 'php-session',
        threadId: 1,
        generation: (this.generation += 1),
      },
      stopIndex,
      stamp,
      request: verdict.request,
      capture: captureOf(stop, facts),
    }
    return new Promise((end) => {
      this.standing.push({ pause, end })
      if (this.standing.length === 1) this.show()
    })
  }

  /** How many requests stand at a stop now. */
  get standingCount(): number {
    return this.standing.length
  }

  private show(): void {
    const [next] = this.standing
    if (next) this.events.onPause(next.pause)
  }

  private pass(stopIndex: StopIndex, reason: PhpPassReason): HitEnd {
    const counts = this.passedHits(stopIndex)
    this.passed.set(stopIndex, {
      ...counts,
      [reason]: (counts[reason] ?? 0) + 1,
    })
    return 'ran past'
  }
}

/** What PHP's debugger read at a stop: the values and the paused function. */
function captureOf(
  { index, citedPath, hash, line }: LaravelPlan['stops'][number],
  facts: Partial<LldbRunCapture>,
): LldbRunCapture {
  return {
    stopIndex: index,
    source: { path: citedPath, hash, line, column: 1 },
    frame: { name: 'OrderController->store', line, column: 1 },
    facts: TITLE_FACTS,
    unavailableFacts: [],
    capturedAtMs: 0,
    ...facts,
  }
}

/** Waits until a number of requests stand at a stop. @example await requestsStand(server, 2) */
export function requestsStand(
  server: StandInLaravelServer,
  count: number,
): Promise<unknown> {
  return waitUntil(
    () => server.standingCount === count,
    `${count} requests at a stop`,
  )
}
