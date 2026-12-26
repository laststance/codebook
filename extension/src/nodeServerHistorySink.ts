import {
  NODE_SERVER_HISTORY_CODE_LIMIT_CHARS,
  NODE_SERVER_HISTORY_CONTENT_TYPE_LIMIT_CHARS,
  NODE_SERVER_HISTORY_HELD_OUTPUT_LIMIT_CHARS,
  NODE_SERVER_HISTORY_LOCATION_LIMIT_CHARS,
  NODE_SERVER_HISTORY_MESSAGE_LIMIT_CHARS,
  NODE_SERVER_REQUEST_HEADER_VALUE_LIMIT_CHARS,
} from './constants'
import {
  NodeRunHistorySinkBase,
  type NodeRunHistorySinkInput,
} from './nodeRunHistorySink'
import type {
  NodeServerDebuggerPause,
  NodeServerStopCapture as NodeServerDebuggerCapture,
} from './nodeServerDebugger'
import type { NodeServerHistoryWriter } from './nodeServerHistoryWriter'
import type { NodeServerResponse, NodeServerStopCause } from './runtime'
import type { CarriedKind } from './utils/carriedValues'
import { cutTextToLength } from './utils/cutTextToLength'
import {
  canBecome,
  type RequestAttemptState,
} from './utils/requestAttemptState'
import type { ResponseHead } from './utils/sendDeclaredRequest'

/**
 * What a live node-server run tells its history, in the run's own words and on the run's own clock (milliseconds since the launch). The run calls it synchronously at the moment each thing happens and never waits for it; a sink that fails marks its history failed and never reaches the run.
 * Implemented by {@link NodeServerHistorySinkImpl}; the run ({@link createOwnedNodeServerRun}) holds the interface only.
 * Each report about a request names it by its number in the declaration (1 when left out); a history that names no requests, as one of a single plain request, ignores it.
 */
export interface NodeServerHistorySink {
  /** The sign-in exchange settled (before the declared request opens); it holds no body, header or value. */
  signIn(
    elapsedMs: number,
    input: {
      path: string
      status: number | null
      outcome: 'signed-in' | 'failed'
      code?: string
      durationMs: number
    },
  ): void
  /** The request window opened: Codebook is about to send the declared request (one attempt). */
  openRequest(elapsedMs: number, request: OpenedRequest): void
  /** The open attempt was refused before its bytes left, so the run may try again. */
  withdrawRequest(elapsedMs: number, code: string, requestNumber?: number): void
  /** The open attempt's bytes were handed to the socket. */
  markRequestSent(elapsedMs: number, requestNumber?: number): void
  /** The server printed a chunk, already through the run's output redactor. */
  output(elapsedMs: number, channel: 'stdout' | 'stderr', text: string): void
  /** The run captured one hit of a declared stop inside the request window. */
  stop(
    elapsedMs: number,
    pause: Pick<NodeServerDebuggerPause, 'declaredStopIndex'>,
    generation: number,
    read: NodeServerDebuggerCapture,
    cause?: NodeServerStopCause,
  ): void
  /** The status and headers of a request's response arrived; `after` holds the entry back like {@link NodeServerHistorySink.response}'s. A history that names no requests keeps only the whole response. */
  startResponse(
    elapsedMs: number,
    head: ResponseHead,
    after?: Promise<void>,
    requestNumber?: number,
  ): void
  /**
   * The response arrived, or the run ended while it was still open. `after` holds the entry back until the stops that arrived before the response are recorded (a capture that finishes after the response still belongs before it); a flush writes it at once.
   */
  response(
    elapsedMs: number,
    response: NodeServerResponse,
    after?: Promise<void>,
    requestNumber?: number,
  ): void
  /**
   * The request failed; the run, the server and the debugger go on. `after` holds the entry back like {@link NodeServerHistorySink.response}'s.
   */
  failRequest(
    elapsedMs: number,
    code: string,
    message: string,
    after?: Promise<void>,
    requestNumber?: number,
  ): void
  /** The run refused a hit beyond its capture budget. */
  markCaptureBudgetExhausted(): void
}

/** The declared request a window opened for. */
type OpenedRequest = {
  method: string
  path: string
  bodyBytes: number
  requestNumber?: number
  /** What it takes from earlier answers, in words. */
  carried?: readonly CarriedKind[]
}

/** Where one declared request stands in the journal. */
type RequestProgress = {
  /** Its latest attempt and that attempt's state; absent before its first window. */
  latest?: { attempt: number; state: RequestAttemptState }
  /** Whether its response or failure is recorded: nothing more is written about it. */
  hasOutcome: boolean
}

/** An entry about an answer that waits for the captures of the stops that arrived before it. */
type PendingAnswer = {
  write: () => Promise<void> | void
  isReady: boolean
}

/** What {@link NodeServerHistorySinkImpl} needs from outside. */
export type NodeServerHistorySinkInput =
  NodeRunHistorySinkInput<NodeServerHistoryWriter>

/**
 * Turns what a node-server run reports into the entries of its history: request attempts and their marks, coalesced and redacted output, hash-checked captures, the response exactly as the live run shows it and the request's duration, all on one monotonic clock, in the order the journal's rules accept.
 * Every text is hidden of private roots and masked before it is queued, so nothing the live run would not show reaches a file. A fault of the sink, or an entry the rules would refuse, marks the writer failed and goes no further: the live run is never touched, and the seal reads partial with the cause.
 * Created by {@link StudyService} for each node-server run whose history started, and handed to the run through {@link StudyEnvironment.createNodeServerRun}; sealing goes through the seal coordinator, which calls {@link NodeServerHistorySinkImpl.flush} first.
 * @example
 * const sink = new NodeServerHistorySinkImpl({ writer, sanitize })
 * sink.openRequest(40, { method: 'GET', path: '/api/healthz', bodyBytes: 0 })
 */
export class NodeServerHistorySinkImpl
  extends NodeRunHistorySinkBase<NodeServerHistoryWriter>
  implements NodeServerHistorySink
{
  private attempts = 0
  /** Where each declared request stands, by its number; a history that names no requests keeps its one request under 1. */
  private readonly requests = new Map<number, RequestProgress>()
  /** The entries about an answer (its headers, the response or a failure) that wait for the stops that arrived before them, in the order they came; written by {@link writePendingAnswers}. */
  private readonly pendingAnswers: PendingAnswer[] = []
  /** The output that arrived while {@link pendingAnswers} waited; written behind them. */
  private readonly outputBehindTerminal: Array<{
    elapsedMs: number
    channel: 'stdout' | 'stderr'
    text: string
  }> = []
  /** The characters held in {@link outputBehindTerminal}. */
  private outputBehindTerminalChars = 0

  /** The server writer, typed concretely so its request methods are traced to this sink. */
  private get serverWriter(): NodeServerHistoryWriter {
    return this.input.writer
  }

  /** Where a request stands, made at its first report. */
  private progressOf(requestNumber = 1): RequestProgress {
    const number = this.serverWriter.namesRequests ? requestNumber : 1
    const known = this.requests.get(number)
    if (known) return known
    const progress: RequestProgress = { hasOutcome: false }
    this.requests.set(number, progress)
    return progress
  }

  /** The request's number as an entry carries it: only in a journal that names requests. */
  private numberField(requestNumber = 1): { requestNumber?: number } {
    return this.serverWriter.namesRequests ? { requestNumber } : {}
  }

  signIn(
    elapsedMs: number,
    input: {
      path: string
      status: number | null
      outcome: 'signed-in' | 'failed'
      code?: string
      durationMs: number
    },
  ): void {
    this.guard(() => {
      const progress = this.progressOf()
      // A failed sign-in closes the request for good, as the journal's rules do; a late report after any terminal entry is dropped, never a fault.
      if (progress.hasOutcome || this.attempts > 0) return
      const at = this.structural(elapsedMs)
      if (input.outcome === 'failed') progress.hasOutcome = true
      return this.serverWriter.appendSignIn({
        elapsedMs: at,
        path: cutTextToLength(
          this.hide(input.path),
          NODE_SERVER_HISTORY_LOCATION_LIMIT_CHARS,
        ),
        status: input.status,
        outcome: input.outcome,
        ...(input.outcome === 'failed'
          ? {
              code:
                cutTextToLength(
                  this.hide(input.code ?? ''),
                  NODE_SERVER_HISTORY_CODE_LIMIT_CHARS,
                ) || 'SIGN_IN_FAILED',
            }
          : {}),
        durationMs: input.durationMs,
      })
    })
  }

  openRequest(elapsedMs: number, request: OpenedRequest): void {
    // An answer of an earlier request that still waits belongs before the next request.
    this.writePendingAnswers()
    this.guard(() => {
      const progress = this.progressOf(request.requestNumber)
      const at = this.structural(elapsedMs)
      // A second window of a request while one is open, or after its terminal entry, would break the rules: the run opens each once, so this only guards a fault.
      this.attempts++
      progress.latest = { attempt: this.attempts, state: 'prepared' }
      return this.serverWriter.appendRequest({
        elapsedMs: at,
        attempt: this.attempts,
        ...this.numberField(request.requestNumber),
        ...(request.carried && this.serverWriter.namesRequests
          ? { carried: [...request.carried] }
          : {}),
        method: request.method as 'GET',
        path: cutTextToLength(
          this.hide(request.path),
          NODE_SERVER_HISTORY_LOCATION_LIMIT_CHARS,
        ),
        bodyBytes: request.bodyBytes,
      })
    })
  }

  withdrawRequest(
    elapsedMs: number,
    code: string,
    requestNumber?: number,
  ): void {
    this.guard(() => {
      const progress = this.progressOf(requestNumber)
      // Mirrors the journal's rules: nothing is withdrawn once the request is terminal or its bytes were sent; such a late report is dropped, not a fault.
      const { latest } = progress
      if (progress.hasOutcome || latest?.state !== 'prepared') return
      const at = this.structural(elapsedMs)
      latest.state = 'withdrawn'
      return this.serverWriter.appendRequestWithdrawn({
        elapsedMs: at,
        attempt: latest.attempt,
        code:
          cutTextToLength(
            this.hide(code),
            NODE_SERVER_HISTORY_CODE_LIMIT_CHARS,
          ) || 'REQUEST_WITHDRAWN',
      })
    })
  }

  markRequestSent(elapsedMs: number, requestNumber?: number): void {
    this.guard(() => {
      const progress = this.progressOf(requestNumber)
      // A mark after the terminal entry is a late report, not a fault.
      if (progress.hasOutcome) return
      const at = this.structural(elapsedMs)
      return this.sendMark(at, progress)
    })
  }

  stop(
    elapsedMs: number,
    pause: Pick<NodeServerDebuggerPause, 'declaredStopIndex'>,
    generation: number,
    read: NodeServerDebuggerCapture,
    cause?: NodeServerStopCause,
  ): void {
    if (this.serverWriter.namesRequests) {
      this.namedStop(elapsedMs, pause, generation, read, cause)
      return
    }
    this.guard(() => {
      const progress = this.progressOf()
      // A capture that finishes after the answer (or the failure) was recorded is a late hit, not a fault: it is not written and the history stays whole; a declared stop with no recorded hit keeps its own reason at the seal.
      if (progress.hasOutcome) return
      const at = this.structural(elapsedMs)
      // After a withdrawal the run may still report a capture of that window: a late hit, dropped like one after the answer.
      if (progress.latest?.state === 'withdrawn') return
      // A stop the journal's rules cannot place (no request at all) is no entry: the writer is marked failed, so the seal says where the history ended.
      if (!progress.latest)
        throw new Error('A stop was captured outside an open request.')
      return this.captureStop(at, pause, generation, read)
    })
  }

  /**
   * Records a hit in a journal that names requests: it carries its request, or those that were out, so it may also follow the answer of the request whose late work reached it.
   * Called by {@link stop}.
   * @param elapsedMs - Milliseconds since the launch.
   * @param pause - The pause the capture belongs to.
   * @param generation - The debug generation of the hit.
   * @param read - The run's capture.
   * @param cause - Which request the hit belongs to; a run with one request names none, so it is the first.
   */
  private namedStop(
    elapsedMs: number,
    pause: Pick<NodeServerDebuggerPause, 'declaredStopIndex'>,
    generation: number,
    read: NodeServerDebuggerCapture,
    cause: NodeServerStopCause = { attribution: 'timing' },
  ): void {
    this.guard(() => {
      const at = this.structural(elapsedMs)
      if (this.attempts === 0)
        throw new Error('A stop was captured outside an open request.')
      return this.captureStop(at, pause, generation, read, {
        ...(cause.openRequests === undefined ? { requestNumber: 1 } : {}),
        ...cause,
      })
    })
  }

  startResponse(
    elapsedMs: number,
    head: ResponseHead,
    after?: Promise<void>,
    requestNumber = 1,
  ): void {
    if (!this.serverWriter.namesRequests) return
    this.holdAnswer(after, () => {
      const progress = this.progressOf(requestNumber)
      if (progress.hasOutcome) return
      const at = this.structural(elapsedMs)
      const mark = this.sendMark(at, progress)
      if (!this.advance(progress, 'headers')) return mark
      const started = this.serverWriter.appendResponseStarted({
        elapsedMs: at,
        requestNumber,
        ...this.headFields(head),
      })
      return mark ? Promise.all([mark, started]).then(() => undefined) : started
    })
  }

  /** Moves a request's latest attempt to a state its present one allows; `false` changes nothing. */
  private advance(
    progress: RequestProgress,
    state: RequestAttemptState,
  ): boolean {
    const { latest } = progress
    if (!latest || !canBecome(latest.state, state)) return false
    latest.state = state
    return true
  }

  response(
    elapsedMs: number,
    response: NodeServerResponse,
    after?: Promise<void>,
    requestNumber?: number,
  ): void {
    this.holdAnswer(after, () =>
      this.appendResponse(elapsedMs, response, requestNumber),
    )
  }

  /**
   * Writes the response entry: the mark of the send first, then the answer, which ends the request.
   * @param elapsedMs - Milliseconds since the launch when the response arrived.
   * @param response - The response as the run shows it.
   * @param requestNumber - The request it answers.
   * @returns Settles when the entry is durable; `undefined` for a late report that is dropped.
   */
  private appendResponse(
    elapsedMs: number,
    response: NodeServerResponse,
    requestNumber?: number,
  ): Promise<void> | undefined {
    {
      const progress = this.progressOf(requestNumber)
      // A second answer, or one after a failure, is a late report: dropped, never a fault.
      if (progress.hasOutcome) return
      const at = this.structural(elapsedMs)
      // The mark comes first when the bytes were handed over a moment before the report of it reached the sink.
      const mark = this.sendMark(at, progress)
      progress.hasOutcome = true
      const answer = this.serverWriter.appendResponse({
        elapsedMs: at,
        ...this.numberField(requestNumber),
        ...this.headFields(response),
        ...(response.stillOpen && this.serverWriter.namesRequests
          ? { stillOpen: true as const }
          : {}),
        body: this.hide(response.body),
        bodyBytes: response.bodyBytes,
        readCut: response.readCut,
        location:
          response.location === undefined
            ? null
            : cutTextToLength(
                this.hide(response.location),
                NODE_SERVER_HISTORY_LOCATION_LIMIT_CHARS,
              ),
        requestDurationMs: response.elapsedMs,
      })
      return mark ? Promise.all([mark, answer]).then(() => undefined) : answer
    }
  }

  /** The beginning of an answer as an entry keeps it: its headers (only in a journal that names requests), its status and its type. */
  private headFields(head: ResponseHead): {
    headers?: ResponseHead['headers']
    status: number
    contentType: string | null
  } {
    return {
      ...this.headersField(head.headers),
      status: head.status,
      contentType:
        head.contentType === undefined
          ? null
          : cutTextToLength(
              this.hide(head.contentType),
              NODE_SERVER_HISTORY_CONTENT_TYPE_LIMIT_CHARS,
            ),
    }
  }

  /** The response headers as an entry keeps them: hidden and masked, only in a journal that names requests. */
  private headersField(headers: NodeServerResponse['headers']): {
    headers?: Record<string, string>
  } {
    if (!headers || !this.serverWriter.namesRequests) return {}
    return {
      headers: Object.fromEntries(
        Object.entries(headers).map(([name, value]) => [
          name,
          cutTextToLength(
            this.hide(value),
            NODE_SERVER_REQUEST_HEADER_VALUE_LIMIT_CHARS,
          ),
        ]),
      ),
    }
  }

  failRequest(
    elapsedMs: number,
    code: string,
    message: string,
    after?: Promise<void>,
    requestNumber?: number,
  ): void {
    this.holdAnswer(after, () =>
      this.appendRequestFailure(elapsedMs, code, message, requestNumber),
    )
  }

  /**
   * Writes the failure entry that closes the open attempt.
   * @param elapsedMs - Milliseconds since the launch when the request failed.
   * @param code - The failure's code.
   * @param message - The failure's sentence.
   * @param requestNumber - The request that failed.
   * @returns Settles when the entry is durable; `undefined` for a late report that is dropped.
   */
  private appendRequestFailure(
    elapsedMs: number,
    code: string,
    message: string,
    requestNumber?: number,
  ): Promise<void> | undefined {
    {
      const progress = this.progressOf(requestNumber)
      // A second failure, or one after the answer, is a late report: dropped, never a fault.
      if (progress.hasOutcome) return
      // A failure with no request ever opened (the run ended before the declared request opened) has nothing to close: dropped, so the seal keeps the real cause instead of an append failure.
      if (this.attempts === 0) return
      const at = this.structural(elapsedMs)
      progress.hasOutcome = true
      // The failure closes the open attempt, as the journal's rules do.
      this.advance(progress, 'broken')
      return this.serverWriter.appendRequestFailed({
        elapsedMs: at,
        ...this.numberField(requestNumber),
        code:
          cutTextToLength(
            this.hide(code),
            NODE_SERVER_HISTORY_CODE_LIMIT_CHARS,
          ) || 'REQUEST_FAILED',
        message: cutTextToLength(
          this.hide(message),
          NODE_SERVER_HISTORY_MESSAGE_LIMIT_CHARS,
        ),
      })
    }
  }

  /**
   * Writes an entry about an answer now, or once `after` settles when stops that arrived before it are still being recorded.
   * Why it exists: a stop that arrived before the answer but was captured after it still belongs in front of it, and the journal of a plain request accepts no stop after its response; holding the entry keeps the capture in the saved replay.
   * Called by {@link startResponse}, {@link response} and {@link failRequest}; {@link flush} writes a held entry at once, so a seal never loses it.
   * @param after - What the entry waits for; absent writes it now.
   * @param write - Writes the entry.
   */
  private holdAnswer(
    after: Promise<void> | undefined,
    write: () => Promise<void> | void,
  ): void {
    // Behind an entry that waits, another keeps its place; a second report of one request finds its outcome then and is dropped.
    if (!after && this.pendingAnswers.length === 0) {
      this.guard(write)
      return
    }
    const pending: PendingAnswer = { write, isReady: !after }
    this.pendingAnswers.push(pending)
    // Whatever happens to the wait, each entry is written once, and none before the ones it follows.
    const release = (): void => {
      pending.isReady = true
      this.writePendingAnswers('ready')
    }
    after?.then(release, release)
  }

  /**
   * Takes server output; while an entry about an answer waits for earlier captures the output is kept behind it, so it is written after the response or failure it followed and keeps its own time.
   * Why it exists: without it the output would be queued ahead of the held entry, moving the response behind output that the server printed after it and (the clock never moving back) stamping the response with that later time.
   * Called by the run for every chunk the server prints.
   * @param elapsedMs - Milliseconds since the launch.
   * @param channel - The stream the chunk came from.
   * @param text - The chunk.
   * @example sink.output(30, 'stdout', 'late line\n') // written after a response that arrived at 20 ms and still waits for a capture
   */
  override output(
    elapsedMs: number,
    channel: 'stdout' | 'stderr',
    text: string,
  ): void {
    if (this.pendingAnswers.length === 0) {
      super.output(elapsedMs, channel, text)
      return
    }
    this.outputBehindTerminal.push({ elapsedMs, channel, text })
    this.outputBehindTerminalChars += text.length
    // The held output is bounded: past the limit the entry is written now, as a seal would write it.
    if (
      this.outputBehindTerminalChars >
      NODE_SERVER_HISTORY_HELD_OUTPUT_LIMIT_CHARS
    )
      this.writePendingAnswers()
  }

  /** Writes the held entries about an answer in their order, all of them or those at the front whose wait is over, then, once none waits, the output that arrived behind them. */
  private writePendingAnswers(which: 'all' | 'ready' = 'all'): void {
    while (
      this.pendingAnswers[0] &&
      (which === 'all' || this.pendingAnswers[0].isReady)
    )
      this.guard(this.pendingAnswers.shift()!.write)
    if (this.pendingAnswers.length > 0) return
    const behind = this.outputBehindTerminal.splice(0)
    this.outputBehindTerminalChars = 0
    for (const chunk of behind)
      super.output(chunk.elapsedMs, chunk.channel, chunk.text)
  }

  override flush(): void {
    // A seal never goes ahead of an entry the sink holds.
    this.writePendingAnswers()
    super.flush()
  }

  /** Queues the mark that a request's open attempt's bytes left, once; `undefined` when there is none to write. */
  private sendMark(
    at: number,
    progress: RequestProgress,
  ): Promise<void> | undefined {
    if (!progress.latest || !this.advance(progress, 'written')) return undefined
    return this.serverWriter.appendRequestSent({
      elapsedMs: at,
      attempt: progress.latest.attempt,
    })
  }
}
