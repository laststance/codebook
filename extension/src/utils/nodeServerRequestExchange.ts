import {
  NODE_SERVER_REQUEST_TIMEOUT_MS,
  NODE_SERVER_REQUEST_WALL_LIMIT_MS,
  NODE_SERVER_RESPONSE_SETTLE_MS,
} from '../constants'
import type {
  NodeServerResponse,
  NodeServerSentRequest,
  NodeServerView,
} from '../runtime'

import type { AnswerProgress } from './carriedValues'
import { HeldTime } from './heldTime'
import {
  canBecome,
  isAttemptOver,
  type RequestAttemptState,
} from './requestAttemptState'
import { RunningTimeLimit, type RunClock } from './runningTimeLimit'

/** What an exchange tells the run that owns it. */
type ExchangeListeners = {
  /** The exchange ran past a limit: `running-time` for the 30 s of running time (paused time excluded), `wall-time` for the 15-minute backstop (paused time included). */
  onTimeOut: (limit: 'running-time' | 'wall-time') => void
  /** The response's headers arrived {@link NODE_SERVER_RESPONSE_SETTLE_MS} of running time ago and it has not ended: it is a stream, or a slow body. */
  onStillOpen: () => void
}

/**
 * One attempt to send a declared request of a node-server run, from its window to its outcome: its state ({@link RequestAttemptState}), what was sent, its time limits, and its response as far as it has arrived.
 *
 * Why it exists: a run may have a second request out while the first is still open, so everything that belongs to one request stands here and nothing of it in the run. Created by the node-server run ({@link createOwnedNodeServerRun}) when it opens a request's window; with `signIn` the one exchange covers the sign-in and the declared request.
 * @example
 * const exchange = new RequestExchange(1, sent, clock, { onTimeOut, onStillOpen })
 * exchange.start()
 */
export class RequestExchange {
  /** Aborts the request: its socket is destroyed. */
  readonly abort = new AbortController()
  /** Where the attempt stands: the sign-in's until that is answered, then the declared request's. */
  state: RequestAttemptState = 'prepared'
  /** The response the run reports as the request's outcome: an ended one, or, once the run ends, what had arrived of one that was still open. */
  response?: NodeServerResponse
  /** Why a broken attempt failed, once the run knows that the server did not exit with it. */
  failure?: NodeServerView['requestFailure']
  /** The response's status, from the moment its headers arrived. */
  status?: number
  /** Whether a time limit passed while the response was still open: the run waits for no further stop of it. */
  isOvertime = false
  /** Whether the run reports the response although it has not ended. */
  isShownOpen = false
  /** How many characters of its unfinished answer arrived while nothing else was awaited: they were shown then, so a hold for another answer takes none of them back. */
  shownChars = 0
  /** Whether the declared request itself was opened; not before the answer of the sign-in the attempt may begin with. */
  isDeclaredOpen: boolean
  private readonly requestLimit: RunningTimeLimit
  private readonly settleLimit: RunningTimeLimit
  /** How long pauses held the server since the declared request's first byte left; what held a sign-in is not told. */
  private readonly held: HeldTime
  private cancelWall?: () => void
  private readSoFar?: () => NodeServerResponse | undefined

  constructor(
    /** The request's place in the declaration, from 1. */
    readonly number: number,
    readonly sent: NodeServerSentRequest,
    private readonly clock: RunClock,
    private readonly listeners: ExchangeListeners,
    /** What is under way: the run's sign-in, with which the attempt of the first request begins, or the declared request. */
    public phase: 'sign-in' | 'request' = 'request',
  ) {
    this.isDeclaredOpen = phase === 'request'
    this.held = new HeldTime(clock)
    this.requestLimit = new RunningTimeLimit(
      NODE_SERVER_REQUEST_TIMEOUT_MS,
      clock,
      () => listeners.onTimeOut('running-time'),
    )
    this.settleLimit = new RunningTimeLimit(
      NODE_SERVER_RESPONSE_SETTLE_MS,
      clock,
      () => listeners.onStillOpen(),
    )
  }

  /**
   * Moves the attempt to a state, if its present one allows it.
   * @param state - The state a report asks for.
   * @returns `false` for a late or repeated report, which changes nothing.
   * @example exchange.become('written') // => true once, right before the first byte
   */
  become(state: RequestAttemptState): boolean {
    if (!canBecome(this.state, state)) return false
    this.state = state
    // What held the server before the request reached it held another one, or the sign-in. A declared request that never leaves was held by nothing.
    if (state === 'written' && this.phase === 'request') this.held.start()
    return true
  }

  /** The sign-in of the exchange was answered: its declared request has still to be connected and written. @example exchange.prepareDeclared() */
  prepareDeclared(): void {
    this.phase = 'request'
    this.state = 'prepared'
  }

  /** Whether the first byte of the declared request has still to leave, also while its sign-in is out. @example exchange.isBeforeDeclaredByte // => true while the connection is checked */
  get isBeforeDeclaredByte(): boolean {
    return this.phase === 'sign-in'
      ? !isAttemptOver(this.state)
      : this.state === 'prepared'
  }

  /** Says how far the answer is, for a later request that needs something of it. @example exchange.answerProgress() // => { hasHeaders: true, isOut: false } */
  answerProgress(): AnswerProgress {
    return {
      // An answer whose headers could not be shown is known by its end.
      hasHeaders: this.status !== undefined || this.state === 'ended',
      isOut: !isAttemptOver(this.state) && !this.isOvertime,
    }
  }

  /** Starts the time limits, when the request's window opens. @example exchange.start() */
  start(): void {
    this.requestLimit.start()
    this.cancelWall = this.clock.set(
      () => this.listeners.onTimeOut('wall-time'),
      NODE_SERVER_REQUEST_WALL_LIMIT_MS,
    )
  }

  /** A pause of the server begins: running time stops counting. @example exchange.hold() */
  hold(): void {
    this.held.hold()
    this.requestLimit.hold()
    this.settleLimit.hold()
  }

  /** A pause of the server ended. @example exchange.release() */
  release(): void {
    this.held.release()
    this.requestLimit.release()
    this.settleLimit.release()
  }

  /** How long pauses held the server while the request was out, until now; read when its outcome is known. @example exchange.heldMs // => 14900 */
  get heldMs(): number {
    return this.held.totalMs
  }

  /** Ends every time limit, when the attempt reached its outcome or the run ends. @example exchange.stopLimits() */
  stopLimits(): void {
    this.requestLimit.stop()
    this.settleLimit.stop()
    this.cancelWall?.()
  }

  /**
   * Gives the exchange the sender's reader of what has arrived so far.
   * @param readSoFar - The sender's `responseSoFar`; a sender without one never reports an open response.
   * @example exchange.follow(handle.responseSoFar)
   */
  follow(readSoFar: (() => NodeServerResponse | undefined) | undefined): void {
    this.readSoFar = readSoFar
  }

  /** The response's headers arrived: from now on it may be reported as still open. @example exchange.noteHeaders(200) */
  noteHeaders(status: number): void {
    if (!this.become('headers')) return
    this.status = status
    this.settleLimit.start()
  }

  /** The response as far as it has arrived, only while its headers are known and it is not over. @example exchange.openResponse()?.stillOpen // => true */
  openResponse(): NodeServerResponse | undefined {
    return this.state === 'headers' ? this.readSoFar?.() : undefined
  }

  /** The answer the run shows for this request; one that is still open says how long the pauses held it that are over. @example exchange.answer()?.status // => 503 */
  answer(): NodeServerResponse | undefined {
    if (this.response) return this.response
    const open = this.isShownOpen ? this.openResponse() : undefined
    const heldMs = this.held.settledMs
    return open && heldMs > 0 ? { ...open, heldMs } : open
  }
}
