import type { DebugProtocol } from '@vscode/debugprotocol'

import type { ApiRequestFact } from './configuredStudySchemas'
import { PHP_CONNECTION_LOSS_GRACE_MS, PHP_WEB_SERVER_SAPI } from './constants'
import type { DbgpConnection, DbgpInit } from './dbgpConnection'
import type { DebuggedProcessEnd } from './debuggedProcess'
import type { StopIndex } from './domainTypes'
import type {
  PausedPhpRequest,
  PhpPassedHits,
  PhpPassReason,
} from './laravelRunTypes'
import { isDeclaredHit, PhpBreakpoints, type PhpHit } from './phpBreakpoints'
import type {
  PhpRequestDebugTarget,
  PhpServerOutcome,
  PhpStopReader,
} from './phpDebugTypes'
import { PhpProcesses } from './phpProcesses'
import {
  connectedPhp,
  type ConnectedPhp,
  type PhpBreak,
  type PhpCommonOutcome,
  type PhpPause,
  PhpSessionServer,
} from './phpSessionServer'
import { type OpenedPhpRequest, openPhpRequest } from './utils/openPhpRequest'
import { secretsOfPhpRequest } from './utils/secretsOfPhpRequest'

/** One request that a worker of the server handles, with a connection of its own. */
type PhpRequest = ConnectedPhp & {
  /** What Codebook marked it with; empty until PHP told. */
  stamp: string
  /** Which request of the page it is, once a hit in it was judged to be a pause. */
  fact?: ApiRequestFact
}
/** A request that waits at a declared stop. */
type RequestPause = PhpPause<PhpRequest> & {
  /** The stop; absent at the end of a step of the learner's. */
  readonly stopIndex?: StopIndex
}
/** The ends of a server that nobody stopped. */
type ServerEnd = Extract<
  PhpServerOutcome,
  { kind: 'ended' | 'connection-lost' }
>

const NONE_OF_LEARNERS =
  "In a page's run PHP pauses at the declared stops only."

/**
 * Codebook's PHP debugger of a web server: it starts `php -S` with Xdebug and pauses a request of the page at a declared stop, and no other request.
 *
 * Why it exists: every request of the server connects, whoever sent it, and a worker connects anew for each. Only a request that carries a stamp of the run's own page is followed; its stamp is taken away before the application's first statement, and every other one runs on at once without a debugger. Which request a hit belongs to, and whether it counts, the page's run says ({@link PhpRequestJudge}); the stop is claimed in the step in which its answer is taken, so one stop gives one pause however many workers reach its line.
 * Created by the run of a `laravel-dev` page with a stop in PHP, for one launch; what it shares with the debugger of a test is {@link PhpSessionServer}.
 *
 * @example
 * const server = new PhpRequestDebugServer(target)
 * server.onStdout((frame) => adapter.read(frame))
 * server.retire(0) // from now on requests run over the first stop
 */
export class PhpRequestDebugServer extends PhpSessionServer<
  PhpRequest,
  RequestPause,
  ServerEnd
> {
  protected readonly subject = 'application'
  /** A worker goes on serving the port when the server's first process has ended, so all of them end with it. */
  protected override readonly endsWithLeader = true
  private readonly processes: PhpProcesses
  /** The requests that ran over each stop. */
  private readonly passed = new Map<number, PhpPassedHits>()
  /** The pause the editor was told of last. */
  private told?: RequestPause

  constructor(protected override readonly target: PhpRequestDebugTarget) {
    super(target, new PhpBreakpoints(target, NONE_OF_LEARNERS))
    this.processes = new PhpProcesses(target.connectionToken)
  }

  /** The request of the shown pause; absent while nothing stands. */
  get pausedRequest(): PausedPhpRequest | undefined {
    const { stamp, fact } = this.paused?.php ?? {}
    return stamp === undefined || !fact ? undefined : { stamp, fact }
  }

  /**
   * Lets every request run over a declared stop from now on. The shown pause stays; a request that waits behind it at this stop runs on, because nobody will show it.
   * Called when the page's run gave the stop up; a stop that was shown is retired already.
   */
  retire(stopIndex: StopIndex): void {
    this.breakpoints.retire(stopIndex)
    const place = this.waiting.findIndex(
      (pause) => pause.stopIndex === stopIndex && pause !== this.told,
    )
    const [pause] = place === -1 ? [] : this.waiting.splice(place, 1)
    if (!pause) return
    this.countPassed(stopIndex, 'after-retired')
    this.follow(pause.php, () => this.goOn(pause.php, 'run'))
  }

  /** How many requests ran over a declared stop, by reason, each counted once however often it ran the line. A request that Codebook did not mark is not followed, so it is not among them. */
  passedHits(stopIndex: StopIndex): PhpPassedHits {
    return { ...this.passed.get(stopIndex) }
  }

  protected override onProgramStarted(processId: number): void {
    this.sendEvent('process', {
      name: this.target.shownName,
      systemProcessId: processId,
    })
    this.target.onStarted(processId)
  }

  protected async connect(
    init: DbgpInit,
    connection: DbgpConnection,
  ): Promise<PhpRequest | undefined> {
    const { pid } = this
    const isOfRun =
      pid !== undefined && (await this.processes.isOfRun(init, pid))
    return isOfRun
      ? { ...connectedPhp(connection, init), stamp: '' }
      : undefined
  }

  /** Reads and takes away the stamp, and lets go what is no request of the page: another program, an asset, a command that the application started. */
  protected async open(php: PhpRequest): Promise<boolean> {
    const connection: DbgpConnection = php.connection
    await connection.setFeatures()
    const opened = await openPhpRequest(connection)
    // They are secrets from the program's first statement on.
    this.target.onSecrets(secretsOfPhpRequest(opened))
    // Once the end was asked for nothing goes on, with or without a debugger.
    if (this.isEnding) return false
    if (this.takeRequest(php, opened)) return true
    php.isLost = true
    await connection.detach()
    return false
  }

  /** Notes the stamp of a request that the web server got. @returns Whether it is one of the page's. */
  private takeRequest(
    php: PhpRequest,
    { stamp, sapi }: OpenedPhpRequest,
  ): boolean {
    if (stamp === undefined || sapi !== PHP_WEB_SERVER_SAPI) return false
    php.stamp = stamp
    this.target.onFollowed(stamp)
    return this.target.isOfPage(stamp)
  }

  /** A pause at a declared stop that the page's run waits for, and at the end of a step of the learner's, which that run ends at. */
  protected async judgeBreak(
    at: PhpBreak<PhpRequest>,
  ): Promise<RequestPause | undefined> {
    if (at.php.isStepping) return this.endStep(at)
    const { hits } = at
    const hit = [...this.breakpoints.stopsMarkedAgain(hits), ...hits].find(
      isDeclaredHit,
    )
    // Without one the program called `xdebug_break()` itself.
    return hit && this.judgeStop(at, hit)
  }

  /** Makes the pause at the end of a step, which can have started the session. */
  private async endStep(
    at: PhpBreak<PhpRequest>,
  ): Promise<RequestPause | undefined> {
    const reader = this.readerOf(at)
    await this.hideWhatIsKept(at.php, reader)
    return this.isRequestOver(at.php) ? undefined : this.pauseAt(at, reader, [])
  }

  private async judgeStop(
    at: PhpBreak<PhpRequest>,
    hit: Required<PhpHit>,
  ): Promise<RequestPause | undefined> {
    const { php } = at
    const { declaredStopIndex: stopIndex } = hit
    const reader = this.readerOf(at)
    const claim = await this.claim(php, stopIndex, reader)
    if (claim === 'claimed')
      return { ...this.pauseAt(at, reader, [hit]), stopIndex }
    if (claim === 'over') return undefined
    this.countPassed(stopIndex, claim)
    // The line can stand in a loop, or hold several statements: this request pauses there no more.
    this.breakpoints.pass(php.connection, stopIndex)
    return undefined
  }

  /**
   * Asks the page's run about a hit and takes the stop for this request; nobody else gets it from then on.
   * @returns `claimed`, why the request runs on, or `over` when it ended meanwhile or the run is ending.
   */
  private async claim(
    php: PhpRequest,
    stopIndex: StopIndex,
    reader: PhpStopReader,
  ): Promise<'claimed' | 'over' | PhpPassReason> {
    if (this.breakpoints.isRetired(stopIndex)) return 'after-retired'
    const verdict = await this.target.judgeHit({ stopIndex, stamp: php.stamp })
    if (verdict.action === 'pass')
      return this.isRequestOver(php) ? 'over' : verdict.reason
    // Before the stop is taken: from then on nothing waits until the pause stands in the list.
    await this.hideWhatIsKept(php, reader)
    return this.take(php, stopIndex, verdict.request)
  }

  /** Has the run hide what the program's objects keep as secrets by now. A request that ends meanwhile tells nothing any more, and {@link PhpRequestDebugServer.take} sees that it ended. */
  private async hideWhatIsKept(
    php: PhpRequest,
    reader: PhpStopReader,
  ): Promise<void> {
    // Nothing is asked of a PHP that is about to be ended.
    if (this.isRequestOver(php)) return
    const kept = await reader.keptSecrets().catch(() => [])
    if (kept.length > 0) this.target.onSecrets(kept)
  }

  /** Whether a request is gone, which takes no stop from one that comes after it, or the whole run ends. */
  private isRequestOver({ connection }: PhpRequest): boolean {
    return this.isEnding || connection.isClosed
  }

  /** Takes the stop for a request, in one step: another request can have taken it while the run looked, or the run gave it up. */
  private take(
    php: PhpRequest,
    stopIndex: StopIndex,
    request: ApiRequestFact,
  ): 'claimed' | 'over' | 'after-retired' {
    if (this.breakpoints.isRetired(stopIndex)) return 'after-retired'
    if (this.isRequestOver(php)) {
      // The run waits for the values of this pause.
      this.target.onHitDropped({ stopIndex, stamp: php.stamp })
      return 'over'
    }
    this.breakpoints.retire(stopIndex)
    php.fact = request
    return 'claimed'
  }

  private countPassed(stopIndex: StopIndex, reason: PhpPassReason): void {
    const hits = this.passedHits(stopIndex)
    this.passed.set(stopIndex, { ...hits, [reason]: (hits[reason] ?? 0) + 1 })
  }

  protected override publishPause(): void {
    this.told = this.paused
    super.publishPause()
  }

  /**
   * A request that ran on matters to nobody any more: PHP ended it, or answers it without a debugger. One that stood at a stop leaves the run without what it was to show, so the run ends, unless it was the whole server that ended, which is told as such.
   * Its pause stays until then: to the editor it would else look as if somebody had let PHP go on.
   */
  protected onLost(php: PhpRequest): void {
    if (!this.waiting.some((pause) => pause.php === php)) {
      php.connection.close()
      return
    }
    this.later(PHP_CONNECTION_LOSS_GRACE_MS, () =>
      this.settle('connection-lost'),
    )
  }

  /** The editor sees one thread, whichever worker stands. */
  protected thread(): DebugProtocol.Thread {
    const { shownName, mask } = this.target
    const request = this.pausedRequest?.fact
    return {
      id: 1,
      name:
        request?.state === 'attributed'
          ? `${shownName} ${request.method} ${mask.hide(request.path)}`
          : shownName,
    }
  }

  protected tellOutcome(
    outcome: PhpCommonOutcome | ServerEnd,
    leftGroup: number | undefined,
  ): void {
    this.target.onOutcome(outcome, leftGroup)
  }

  protected endOf({ exitCode }: DebuggedProcessEnd): ServerEnd {
    return this.cause === 'connection-lost'
      ? { kind: 'connection-lost' }
      : { kind: 'ended', exitCode }
  }
}
