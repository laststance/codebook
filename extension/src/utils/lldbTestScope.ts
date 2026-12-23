import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  LLDB_TEST_SCOPE_FIRST_REQUEST_SEQ,
  LLDB_TEST_SCOPE_MAX_THREADS,
  LLDB_TEST_SCOPE_STACK_LEVELS,
  MILLISECONDS_PER_SECOND,
  RUST_LLDB_INSPECTION_TIMEOUT_MS,
} from '../constants'

import { type LldbGateStop, plainEntryPosition } from './lldbSessionGate'

/** The first statement of the test's body, among the stops of the launch. */
export type LldbTestEntry = {
  /** Its index in the launch's stops. */
  readonly stopIndex: number
  /** Whether it is there for the scope alone; `false` when the chat declared a stop on the same line, whose pause is shown. */
  readonly isHidden: boolean
}

/** What {@link LldbTestScope} acts through; {@link InlineLldbDebugAdapter} supplies it. */
type LldbTestScopePort = {
  readonly stops: readonly LldbGateStop[]
  readonly entry: LldbTestEntry
  /** Writes a request to `lldb-dap`. */
  send(request: DebugProtocol.Request): void
  /** Hands a message of `lldb-dap` to the gate, the owner and the editor. */
  deliver(message: DebugProtocol.ProtocolMessage): void
  /** The declared stops are withdrawn: the program may be let go. */
  onWithdrawn(): void
  /** The program reached the test's body; `functionName` is the body's name in the debugger. */
  onEntered(functionName: string): void
  /** Whether the learner has a breakpoint of their own on a stop's line: a pause there is theirs, and it is never withdrawn. */
  hasLearnerBreakpoint(stopIndex: number): boolean
  /** The session cannot be followed any more. */
  fail(reason: string): void
  /** How long `lldb-dap` may take to answer one of the scope's requests. */
  requestTimeoutMs?: number
}

/** The latest `setBreakpoints` of one stop's file, as the editor sent it, with the answer the editor got. */
type SentFile = {
  seq: number
  source: DebugProtocol.Source
  entries: readonly DebugProtocol.SourceBreakpoint[]
  answer: readonly DebugProtocol.Breakpoint[]
}

/** A `stopped` event as the scope reads it. */
type BreakpointStop = {
  threadId: number
  /** The ids the editor knows. */
  hitIds: readonly number[]
}

/** Thrown into a waiting request when the program or the session ended first. */
class SessionEndedError extends Error {
  constructor() {
    super('The session ended first.')
    this.name = 'SessionEndedError'
  }
}

/** Says whether a message is an event of one of these names. */
function isEvent(
  message: DebugProtocol.ProtocolMessage,
  ...names: readonly string[]
): message is DebugProtocol.Event {
  return (
    message.type === 'event' &&
    names.includes((message as DebugProtocol.Event).event)
  )
}

/** Gives an event another body. */
function withBody(
  event: DebugProtocol.Event,
  body: Record<string, unknown>,
): DebugProtocol.Event {
  return { ...event, body }
}

/** Reads a stop at breakpoints on a known thread; any other pause (a step, a signal, the learner's Pause) is not the scope's. */
function breakpointStopOf(
  message: DebugProtocol.ProtocolMessage,
): BreakpointStop | undefined {
  if (!isEvent(message, 'stopped')) return undefined
  const body = message.body as DebugProtocol.StoppedEvent['body'] | undefined
  if (
    body?.reason !== 'breakpoint' ||
    typeof body.threadId !== 'number' ||
    !Array.isArray(body.hitBreakpointIds)
  )
    return undefined
  return { threadId: body.threadId, hitIds: body.hitBreakpointIds }
}

/**
 * Keeps the declared stops of a `codebook-lldb` session to one test of a program that runs many: the stops are armed only once the program reached the test's first statement, and a stop is shown only while the test's body is on a stack.
 *
 * Why it exists: a Swift program that holds its own tests has no common way to choose one, so every test runs and another one can reach a declared line first, or later. A pause there would be explained as the declared test's.
 * It stands between `lldb-dap` and the session's gate ({@link LldbSessionGate}). The gate first sees every stop bound; the scope then withdraws the declared ones, lets the program run, reads the name of the function it pauses in at the test's first statement, arms the stops and continues. The editor sees none of this: the scope's own requests and answers stay here, and breakpoint ids that changed are given back as the editor knows them.
 * Created by {@link InlineLldbDebugAdapter} for a launch with a test entry; a launch without one has no scope.
 *
 * @example
 * const scope = new LldbTestScope({ stops, entry: { stopIndex: 2, isHidden: true }, … })
 * scope.withdrawStops() // once the gate saw every stop bound
 */
export class LldbTestScope {
  /**
   * - `binding`: the editor sends its breakpoints, and each request goes on
   * - `withdrawing`: the declared stops are being taken back
   * - `waiting`: the program runs, and only the test's first statement can pause it
   * - `inside`: the test's body was reached, and the declared stops are armed
   */
  private phase: 'binding' | 'withdrawing' | 'waiting' | 'inside' = 'binding'
  private bodyName?: string
  private readonly sentByPath = new Map<string, SentFile>()
  /** The id `lldb-dap` gave a breakpoint when it was armed again, and the id the editor knows it by. */
  private readonly knownIds = new Map<number, number>()
  /** Which stop a breakpoint is, by the id the editor knows. */
  private readonly stopOfId = new Map<number, number>()
  /** Stops whose breakpoint the editor took back: a later one on the line is the learner's. */
  private readonly releasedStops = new Set<number>()
  /** Whether a stop is being judged; what arrives meanwhile waits in {@link LldbTestScope.waitingMessages}. */
  private isJudging = false
  private waitingMessages: DebugProtocol.ProtocolMessage[] = []
  /** `setBreakpoints` requests of the stops' files that arrived while their stops were withdrawn. */
  private waitingRequests: DebugProtocol.Request[] = []
  private nextSeq = LLDB_TEST_SCOPE_FIRST_REQUEST_SEQ
  private readonly unanswered = new Map<
    number,
    {
      resolve(response: DebugProtocol.Response): void
      reject(error: Error): void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  constructor(private readonly port: LldbTestScopePort) {}

  /**
   * Takes one request the gate let through: a `setBreakpoints` of a stop's file is kept, and waits while the file's stops are withdrawn, because it would arm them.
   * Called by {@link InlineLldbDebugAdapter} before it writes the request.
   * @param request - The editor's request.
   * @returns Whether the request goes to `lldb-dap` now.
   */
  admitRequest(request: DebugProtocol.Request): boolean {
    if (request.command !== 'setBreakpoints') return true
    const args = request.arguments as
      DebugProtocol.SetBreakpointsArguments | undefined
    const path = args?.source?.path
    if (!path || !this.port.stops.some((stop) => stop.realPath === path))
      return true
    if (this.phase === 'withdrawing' || this.phase === 'waiting') {
      this.waitingRequests.push(request)
      return false
    }
    this.sentByPath.set(path, {
      seq: request.seq,
      source: args.source,
      entries: args.breakpoints ?? [],
      answer: [],
    })
    return true
  }

  /**
   * Takes the declared stops back once each was seen bound, so the program's other tests run past them; {@link LldbTestScopePort.onWithdrawn} says when the program may be let go.
   * Called by {@link InlineLldbDebugAdapter} when the gate would release the program; a second call while it works changes nothing.
   */
  withdrawStops(): void {
    if (this.phase !== 'binding') return
    this.phase = 'withdrawing'
    this.setStops('withdrawn').then(
      () => this.finishWithdrawal(),
      (error: unknown) => this.report(error),
    )
  }

  /** Whether the declared stops are withdrawn, so the program may be let go. */
  isReadyToRun(): boolean {
    return this.phase === 'waiting'
  }

  /**
   * Takes one message of `lldb-dap`: an answer to the scope's own request stays here, everything else goes on in order, once a stop under way is judged.
   * Called by {@link InlineLldbDebugAdapter} for each parsed message.
   * @param message - The message as `lldb-dap` sent it.
   */
  receive(message: DebugProtocol.ProtocolMessage): void {
    if (this.settleOwnRequest(message)) return
    // The program is gone: no answer the scope waits for will come.
    if (isEvent(message, 'exited', 'terminated')) this.rejectUnanswered()
    if (this.isJudging) {
      this.waitingMessages.push(message)
      return
    }
    const known = this.withKnownIds(message)
    const stop = this.stopToJudge(known)
    if (stop) void this.judge(known, stop)
    else this.port.deliver(known)
  }

  /** Forgets every waiting request; called when the adapter is closed. */
  dispose(): void {
    this.rejectUnanswered()
  }

  private finishWithdrawal(): void {
    // The learner changed a breakpoint meanwhile: that request goes first and the stops are withdrawn again after its answer.
    if (this.waitingRequests.length > 0) {
      this.phase = 'binding'
      this.sendWaitingRequests()
      return
    }
    this.phase = 'waiting'
    this.port.onWithdrawn()
  }

  /** Sends the editor's requests that waited, as if they arrived now. */
  private sendWaitingRequests(): void {
    for (const request of this.waitingRequests.splice(0))
      if (this.admitRequest(request)) this.port.send(request)
  }

  /** The stop the scope must judge before anyone sees it: one at a declared stop or at the test's first statement. */
  private stopToJudge(
    message: DebugProtocol.ProtocolMessage,
  ): BreakpointStop | undefined {
    const stop = breakpointStopOf(message)
    if (!stop || this.phase === 'binding') return undefined
    return stop.hitIds.some((id) => this.stopOfId.has(id)) ? stop : undefined
  }

  /** Judges one stop, then shows it or lets the program go on, and hands on what waited. */
  private async judge(
    message: DebugProtocol.ProtocolMessage,
    stop: BreakpointStop,
  ): Promise<void> {
    this.isJudging = true
    try {
      const isShown = await this.isShown(stop)
      // Another thread that stopped with this one is the learner's to see, and one `continue` would resume both.
      const isShared = this.waitingMessages.some((waiting) =>
        isEvent(waiting, 'stopped'),
      )
      if (isShown || isShared) this.port.deliver(message)
      else await this.request('continue', { threadId: stop.threadId })
    } catch (error) {
      this.report(error)
    }
    this.isJudging = false
    for (const waiting of this.waitingMessages.splice(0)) this.receive(waiting)
  }

  /** Says whether a stop at one of the launch's lines is shown: it is the declared test's, or the learner has a breakpoint of their own there. Arms the stops when it is the test's start and withdraws them when the test is over. */
  private async isShown(stop: BreakpointStop): Promise<boolean> {
    const { entry } = this.port
    const stops = stop.hitIds.map((id) => this.stopOfId.get(id))
    const isLearners = stops.some(
      (index) => index === undefined || this.port.hasLearnerBreakpoint(index),
    )
    const isAtEntry = stops.includes(entry.stopIndex)
    if (this.phase === 'waiting' && isAtEntry) {
      await this.enter(stop.threadId)
      return isLearners || !entry.isHidden
    }
    if (isLearners) return true
    // The test's first line was reached again, before the editor took its breakpoint back.
    if (entry.isHidden && stops.every((index) => index === entry.stopIndex))
      return false
    if (await this.isBodyRunning(stop.threadId)) return true
    await this.setStops('withdrawn')
    return false
  }

  /** The program is at the test's first statement: its function is the test's body, and the declared stops are armed. */
  private async enter(threadId: number): Promise<void> {
    const [top] = await this.stackOf(threadId, 1)
    if (!top) throw new Error('lldb-dap gave no frame at the test')
    this.bodyName = top.name
    await this.setStops('armed')
    this.phase = 'inside'
    this.port.onEntered(top.name)
    this.sendWaitingRequests()
  }

  /** Says whether the test's body is on the stopped thread's stack, or on another's while it waits for work it started. */
  private async isBodyRunning(stoppedThreadId: number): Promise<boolean> {
    if (await this.isBodyOn(stoppedThreadId)) return true
    const { body } = await this.request('threads', {})
    const threads =
      (body as DebugProtocol.ThreadsResponse['body'] | undefined)?.threads ?? []
    for (const { id } of threads.slice(0, LLDB_TEST_SCOPE_MAX_THREADS))
      if (id !== stoppedThreadId && (await this.isBodyOn(id))) return true
    return false
  }

  private async isBodyOn(threadId: number): Promise<boolean> {
    const frames = await this.stackOf(threadId, LLDB_TEST_SCOPE_STACK_LEVELS)
    return frames.some((frame) => frame.name === this.bodyName)
  }

  private async stackOf(
    threadId: number,
    levels: number,
  ): Promise<DebugProtocol.StackFrame[]> {
    const { body } = await this.request('stackTrace', {
      threadId,
      startFrame: 0,
      levels,
    })
    return (
      (body as DebugProtocol.StackTraceResponse['body'] | undefined)
        ?.stackFrames ?? []
    )
  }

  /**
   * Arms or withdraws the declared stops in every file at once, leaving the learner's breakpoints as they are. The test's first statement stays armed until it was reached; a hidden one goes then.
   * @param state - What the declared stops shall be.
   * @throws When `lldb-dap` refuses, or an armed stop is not bound on its line again.
   */
  private async setStops(state: 'armed' | 'withdrawn'): Promise<void> {
    await Promise.all(
      [...this.sentByPath].map(([path, sent]) =>
        this.setStopsOfFile(state, path, sent),
      ),
    )
  }

  private async setStopsOfFile(
    state: 'armed' | 'withdrawn',
    path: string,
    sent: SentFile,
  ): Promise<void> {
    const own = this.ownEntries(path, sent.entries)
    const leftOut = new Set(
      own
        .filter(({ stop }) => this.isLeftOut(stop.index, state))
        .map(({ position }) => position),
    )
    const kept = sent.entries
      .map((_entry, position) => position)
      .filter((position) => !leftOut.has(position))
    const { body } = await this.request('setBreakpoints', {
      source: sent.source,
      breakpoints: kept.map((position) => sent.entries[position]),
      sourceModified: false,
    })
    const reported =
      (body as DebugProtocol.SetBreakpointsResponse['body'] | undefined)
        ?.breakpoints ?? []
    this.keepIds(sent, kept, reported)
    for (const { stop, position } of own) {
      const report = reported[kept.indexOf(position)]
      const isBound = report?.verified && report.line === stop.line
      if (!leftOut.has(position) && !isBound)
        throw new Error(
          `a stop on line ${stop.line} did not bind a second time`,
        )
    }
  }

  /** Whether a stop's breakpoint is taken back in a state; one that is also the learner's never is. */
  private isLeftOut(stopIndex: number, state: 'armed' | 'withdrawn'): boolean {
    if (this.port.hasLearnerBreakpoint(stopIndex)) return false
    const { entry } = this.port
    return stopIndex === entry.stopIndex
      ? entry.isHidden && this.bodyName !== undefined
      : state === 'withdrawn'
  }

  /** The launch's stops of one file with the positions of their breakpoints in a request; a stop the editor took back has none. */
  private ownEntries(
    path: string,
    entries: readonly DebugProtocol.SourceBreakpoint[],
  ): Array<{ stop: LldbGateStop; position: number }> {
    return this.port.stops
      .filter(
        (stop) => stop.realPath === path && !this.releasedStops.has(stop.index),
      )
      .map((stop) => ({
        stop,
        position: plainEntryPosition(entries, stop.line),
      }))
      .filter(({ position }) => position !== -1)
  }

  /** Remembers under which id the editor knows each breakpoint `lldb-dap` just named. */
  private keepIds(
    sent: SentFile,
    kept: readonly number[],
    reported: readonly DebugProtocol.Breakpoint[],
  ): void {
    kept.forEach((position, index) => {
      const id = reported[index]?.id
      const known = sent.answer[position]?.id
      if (id !== undefined && known !== undefined && id !== known)
        this.knownIds.set(id, known)
    })
  }

  /** Gives a message its breakpoint ids as the editor knows them, and keeps the answer to a stop file's request. */
  private withKnownIds(
    message: DebugProtocol.ProtocolMessage,
  ): DebugProtocol.ProtocolMessage {
    if (isEvent(message, 'stopped')) {
      const body = message.body as
        DebugProtocol.StoppedEvent['body'] | undefined
      if (!body?.hitBreakpointIds) return message
      const hitBreakpointIds = body.hitBreakpointIds.map((id) =>
        this.knownIdOf(id),
      )
      return withBody(message, { ...body, hitBreakpointIds })
    }
    if (isEvent(message, 'breakpoint')) {
      const body = message.body as
        DebugProtocol.BreakpointEvent['body'] | undefined
      if (body?.breakpoint?.id === undefined) return message
      const id = this.knownIdOf(body.breakpoint.id)
      return withBody(message, {
        ...body,
        breakpoint: { ...body.breakpoint, id },
      })
    }
    return message.type === 'response'
      ? this.withKnownAnswer(message as DebugProtocol.Response)
      : message
  }

  private knownIdOf(id: number): number {
    return this.knownIds.get(id) ?? id
  }

  /** Keeps the answer to the latest request of a stop's file: which breakpoint is which stop, and which stops the editor took back. */
  private withKnownAnswer(
    response: DebugProtocol.Response,
  ): DebugProtocol.Response {
    const [path, sent] =
      [...this.sentByPath].find(
        ([, candidate]) => candidate.seq === response.request_seq,
      ) ?? []
    if (path === undefined || !sent || !response.success) return response
    const body = response.body as DebugProtocol.SetBreakpointsResponse['body']
    const breakpoints = body.breakpoints.map((breakpoint) =>
      breakpoint.id === undefined
        ? breakpoint
        : { ...breakpoint, id: this.knownIdOf(breakpoint.id) },
    )
    sent.answer = breakpoints
    const own = this.ownEntries(path, sent.entries)
    for (const { stop, position } of own) {
      const id = breakpoints[position]?.id
      if (id !== undefined) this.stopOfId.set(id, stop.index)
    }
    for (const stop of this.port.stops)
      if (
        stop.realPath === path &&
        !own.some((entry) => entry.stop.index === stop.index)
      )
        this.releasedStops.add(stop.index)
    return { ...response, body: { ...body, breakpoints } }
  }

  /** Sends one request of the scope's own and waits for its answer. */
  private request(
    command: string,
    args: Record<string, unknown>,
  ): Promise<DebugProtocol.Response> {
    const seq = (this.nextSeq += 1)
    const timeoutMs =
      this.port.requestTimeoutMs ?? RUST_LLDB_INSPECTION_TIMEOUT_MS
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.unanswered.delete(seq)
        reject(
          new Error(
            `lldb-dap did not answer Codebook's ${command} within ${timeoutMs / MILLISECONDS_PER_SECOND} s`,
          ),
        )
      }, timeoutMs)
      this.unanswered.set(seq, { resolve, reject, timer })
      this.port.send({ seq, type: 'request', command, arguments: args })
    })
  }

  /** Settles the scope's own request an answer belongs to. */
  private settleOwnRequest(message: DebugProtocol.ProtocolMessage): boolean {
    if (message.type !== 'response') return false
    const response = message as DebugProtocol.Response
    // The editor's numbers stay far below the scope's own.
    if (response.request_seq <= LLDB_TEST_SCOPE_FIRST_REQUEST_SEQ) return false
    const waiting = this.unanswered.get(response.request_seq)
    this.unanswered.delete(response.request_seq)
    clearTimeout(waiting?.timer)
    if (response.success) waiting?.resolve(response)
    else
      waiting?.reject(
        new Error(`lldb-dap refused Codebook's ${response.command}`),
      )
    return true
  }

  private rejectUnanswered(): void {
    for (const waiting of this.unanswered.values()) {
      clearTimeout(waiting.timer)
      waiting.reject(new SessionEndedError())
    }
    this.unanswered.clear()
  }

  /** Reports what a request failed with, unless the session ended, which its own messages say. */
  private report(error: unknown): void {
    if (error instanceof SessionEndedError) return
    this.port.fail(error instanceof Error ? error.message : String(error))
  }
}
