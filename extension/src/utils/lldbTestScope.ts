import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  LLDB_TEST_SCOPE_FIRST_REQUEST_SEQ,
  LLDB_TEST_SCOPE_MAX_THREADS,
  LLDB_TEST_SCOPE_MAX_UNATTRIBUTED_HITS,
  LLDB_TEST_SCOPE_STACK_LEVELS,
  MILLISECONDS_PER_SECOND,
  RUST_LLDB_INSPECTION_TIMEOUT_MS,
} from '../constants'
import type { DebugThreadId, StopIndex } from '../domainTypes'

import {
  LldbBreakpointTables,
  type LldbTestEntry,
} from './lldbBreakpointTables'
import { type LldbGateStop, movesProgram } from './lldbSessionGate'

/** A request of the editor that waits while a stop is judged, with the pause it was made at: the program can stand elsewhere once it is taken. */
export type HeldLldbRequest = {
  readonly request: DebugProtocol.Request
  /** What {@link LldbSessionGate.currentPause} gave when the request came. */
  readonly madeAt: number | undefined
}

/** What {@link LldbTestScope} acts through; {@link InlineLldbDebugAdapter} supplies it. */
type LldbTestScopePort = {
  readonly stops: readonly LldbGateStop[]
  readonly entry: LldbTestEntry
  /** Writes a request to `lldb-dap`. */
  send(request: DebugProtocol.Request): void
  /** Hands a message of `lldb-dap` to the gate, the owner and the editor. */
  deliver(message: DebugProtocol.ProtocolMessage): void
  /** Takes a request of the editor that was held back, or refuses it when it was made for a pause that is over. */
  takeHeldRequest(held: HeldLldbRequest): void
  /** The pause the editor knows now ({@link LldbSessionGate.currentPause}). */
  currentPause(): number | undefined
  /** Whether the program is Codebook's to resume from a stop nobody asked for ({@link LldbSessionGate.mayPassUnseenStop}). */
  mayPassUnseenStop(): boolean
  /** The declared stops are withdrawn: the program may be let go. */
  onWithdrawn(): void
  /** The program reached the test's body; `functionName` is the body's name in the debugger. */
  onEntered(functionName: string): void
  /** A declared stop was hit on a thread that does not hold the test's body, while another thread does. */
  onUnattributedHit(stopIndex: StopIndex): void
  /** Whether the learner has a breakpoint of their own on a stop's line: a pause there is theirs, and it is never withdrawn. */
  hasLearnerBreakpoint(stopIndex: StopIndex): boolean
  /** The session cannot be followed any more. */
  fail(reason: string): void
  /** How long `lldb-dap` may take to answer one of the scope's requests. */
  requestTimeoutMs?: number
}

/** A `stopped` event as the scope reads it. */
type BreakpointStop = {
  threadId: DebugThreadId
  /** The launch's stop of each breakpoint hit; `undefined` for one that is no stop. */
  stops: ReadonlyArray<number | undefined>
}

/** The function that holds the test's body, as the debugger names it, with its file: two files can hold functions of one name. */
type TestBody = { name: string; path: string | undefined }

/** Requests that wait while a stop is judged, beside those that move the program: a pause asked of a stopped program is lost, and a Debug Console command can resume it. */
const HELD_REQUESTS: ReadonlySet<string> = new Set(['pause', 'evaluate'])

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

/** Gives a stop that Codebook would have passed as a pause of nobody's breakpoint, so no one takes it for a declared stop of the test. */
function withoutHits(event: DebugProtocol.Event): DebugProtocol.Event {
  return {
    ...event,
    body: {
      ...(event.body as DebugProtocol.StoppedEvent['body']),
      hitBreakpointIds: [],
    },
  }
}

/**
 * Keeps the declared stops of a `codebook-lldb` session to one test of a program that runs many: the stops are armed only once the program reached the test's first statement, and a stop is the test's only when the function that holds the test's body is on the stopped thread's own stack.
 *
 * Why it exists: a Swift program that holds its own tests has no common way to choose one, so every test runs and another one can reach a declared line first, later or at the same time. A pause there would be explained as the declared test's.
 * It stands between `lldb-dap` and the session's gate ({@link LldbSessionGate}). The gate first sees every stop bound; the scope then withdraws the declared ones, lets the program run, reads which function it pauses in at the test's first statement, arms the stops and continues.
 *
 * Three things here have more than one owner, and each has one place that decides:
 * - **Who may resume the program.** `lldb-dap` reports one stop of the process with one event for each thread, and one `continue` resumes them all. So the threads of a stop are judged together ({@link LldbTestScope.judge}), in whatever order they were reported, and Codebook resumes only a stop of which nothing is anyone else's: no thread's stop is shown, and the gate, which follows the learner's pauses and steps for the whole session, lets it. Else the program stays stopped and the editor shows it.
 * - **Which pause a request of the editor belongs to.** One that waits while a stop is judged keeps the pause it was made at ({@link HeldLldbRequest}); the gate refuses it when the program stands elsewhere by then.
 * - **What a file's breakpoint table holds.** {@link LldbBreakpointTables} is its one writer.
 *
 * Created by {@link InlineLldbDebugAdapter} for a launch with a test entry; a launch without one has no scope.
 *
 * @example
 * const scope = new LldbTestScope({ stops, entry: { stopIndex: 2, isHidden: true }, … })
 * scope.withdrawStops() // once the gate saw every stop bound
 */
export class LldbTestScope {
  /**
   * - `binding`: the editor sends its breakpoints, and the program does not run
   * - `withdrawing`: the declared stops are being taken back
   * - `waiting`: the program runs, and of the launch's stops only the test's first statement can pause it
   * - `inside`: the test's body was reached
   */
  private phase: 'binding' | 'withdrawing' | 'waiting' | 'inside' = 'binding'
  private body?: TestBody
  private readonly tables: LldbBreakpointTables
  private unattributedHits = 0
  /** Whether a stop is being judged; what `lldb-dap` sends meanwhile waits in {@link LldbTestScope.waitingMessages}. */
  private isJudging = false
  private waitingMessages: DebugProtocol.ProtocolMessage[] = []
  private heldRequests: HeldLldbRequest[] = []
  private nextSeq = LLDB_TEST_SCOPE_FIRST_REQUEST_SEQ
  private readonly unanswered = new Map<
    number,
    {
      resolve(response: DebugProtocol.Response): void
      reject(error: Error): void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  constructor(private readonly port: LldbTestScopePort) {
    this.tables = new LldbBreakpointTables(port.stops, port.entry, (index) =>
      port.hasLearnerBreakpoint(index),
    )
  }

  /**
   * Holds back a request that would move the program while a stop is judged, so nothing resumes it under the judgement; it is taken, or refused, right after.
   * Called by {@link InlineLldbDebugAdapter} before anything else sees the request.
   * @param request - The editor's request.
   * @returns Whether the request was held back.
   */
  holdsBack(request: DebugProtocol.Request): boolean {
    const { command } = request
    if (
      !this.isJudging ||
      !(movesProgram(command) || HELD_REQUESTS.has(command))
    )
      return false
    this.heldRequests.push({ request, madeAt: this.port.currentPause() })
    return true
  }

  /**
   * Takes one request the gate let through.
   * Called by {@link InlineLldbDebugAdapter} before it writes the request.
   * @param request - The editor's request.
   * @returns The request to write; a `setBreakpoints` of a stop's file without the stops that are withdrawn.
   */
  admitRequest(request: DebugProtocol.Request): DebugProtocol.Request {
    return this.tables.take(request)
  }

  /**
   * Takes the declared stops back once each was seen bound, so the program's other tests run past them; {@link LldbTestScopePort.onWithdrawn} says when the program may be let go.
   * Called by {@link InlineLldbDebugAdapter} when the gate would release the program; a second call while it works changes nothing.
   */
  withdrawStops(): void {
    if (this.phase !== 'binding') return
    this.phase = 'withdrawing'
    this.armStops(false).then(
      () => {
        this.phase = 'waiting'
        this.port.onWithdrawn()
      },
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
    const known = this.tables.translate(message)
    if (this.settleOwnRequest(known)) return
    // The program is gone: no answer the scope waits for will come.
    if (isEvent(known, 'exited', 'terminated')) this.rejectUnanswered()
    if (this.isJudging) this.waitingMessages.push(known)
    else this.pass(known)
  }

  /** Forgets every waiting request; called when the adapter is closed. */
  dispose(): void {
    this.heldRequests = []
    this.rejectUnanswered()
  }

  /** Hands a message on, or begins to judge the stop it reports. */
  private pass(message: DebugProtocol.ProtocolMessage): void {
    if (this.phase !== 'binding' && isEvent(message, 'stopped'))
      void this.judge(message)
    else this.port.deliver(message)
  }

  /**
   * Judges one stop of the process, whichever of its threads was reported first, then shows it or lets the program go on.
   * Called by {@link LldbTestScope.pass} for the first `stopped` event of a stop.
   */
  private async judge(first: DebugProtocol.Event): Promise<void> {
    this.isJudging = true
    try {
      // The answer comes after the stops of the other threads, and after the answer to whatever resumed the program before.
      const threadIds = await this.threadIds()
      const passed = new Set<DebugProtocol.ProtocolMessage>()
      const judged = new Set<DebugProtocol.ProtocolMessage>()
      const nextStop = (): DebugProtocol.Event | undefined =>
        [first, ...this.waitingMessages].find(
          (message): message is DebugProtocol.Event =>
            isEvent(message, 'stopped') && !judged.has(message),
        )
      for (let stop = nextStop(); stop; stop = nextStop()) {
        judged.add(stop)
        if (!(await this.isShown(stop, threadIds))) passed.add(stop)
      }
      await this.settleStop(first, passed, judged.size)
    } catch (error) {
      this.report(error)
    }
    this.isJudging = false
    this.releaseWaiting()
  }

  /**
   * Shows the stops that are someone's, and resumes the program only when there is none. The one place where Codebook lets a program go on past a stop; nothing is awaited between the decision and the request.
   * @param first - The event that reported the stop first.
   * @param passed - The stops nobody asked for.
   * @param count - How many threads stopped.
   */
  private async settleStop(
    first: DebugProtocol.Event,
    passed: ReadonlySet<DebugProtocol.ProtocolMessage>,
    count: number,
  ): Promise<void> {
    // In order, so the gate knows of a resume before it hears of the stop after it.
    for (const message of [first, ...this.waitingMessages.splice(0)])
      if (!passed.has(message)) this.port.deliver(message)
    if (passed.size < count) return
    // A pause stands in the editor, or the learner's step ended here: the program is not Codebook's to resume.
    if (!this.port.mayPassUnseenStop()) {
      this.port.deliver(withoutHits(first))
      return
    }
    const { threadId } = first.body as DebugProtocol.StoppedEvent['body']
    await this.request('continue', () => ({ threadId }))
  }

  /** Hands on what waited for the judgement: messages first, then the editor's requests, unless a message began another one. */
  private releaseWaiting(): void {
    for (const message of this.waitingMessages.splice(0))
      if (this.isJudging) this.waitingMessages.push(message)
      else this.pass(message)
    // A request can be answered at once and begin the next judgement; the ones after it go on waiting, each with the pause it was made at.
    while (!this.isJudging) {
      const held = this.heldRequests.shift()
      if (!held) return
      this.port.takeHeldRequest(held)
    }
  }

  /** Reads a stop at the launch's breakpoints; `undefined` for any other pause (a step, a signal, the learner's Pause or breakpoint). */
  private launchStopOf(event: DebugProtocol.Event): BreakpointStop | undefined {
    const body = event.body as DebugProtocol.StoppedEvent['body'] | undefined
    if (body?.reason !== 'breakpoint' || typeof body.threadId !== 'number')
      return undefined
    const stops = (body.hitBreakpointIds ?? []).map((id) =>
      this.tables.stopOf(id),
    )
    return stops.some((index) => index !== undefined)
      ? { threadId: body.threadId, stops }
      : undefined
  }

  /** Says whether one thread's stop is shown: it is the declared test's, or the learner's. Arms the stops when it is the test's start and withdraws them when the test is over. */
  private async isShown(
    event: DebugProtocol.Event,
    threadIds: readonly number[],
  ): Promise<boolean> {
    const stop = this.launchStopOf(event)
    if (!stop) return true
    const { entry } = this.port
    const isLearners = stop.stops.some(
      (index) => index === undefined || this.port.hasLearnerBreakpoint(index),
    )
    if (this.phase === 'waiting' && stop.stops.includes(entry.stopIndex)) {
      await this.enter(stop.threadId)
      return isLearners || !entry.isHidden
    }
    if (isLearners) return true
    // The test's first line was reached again, before the editor took its breakpoint back.
    if (
      entry.isHidden &&
      stop.stops.every((index) => index === entry.stopIndex)
    )
      return false
    return this.isTheTests(stop, threadIds)
  }

  /** The program is at the test's first statement: its function is the test's body, and the declared stops are armed. */
  private async enter(threadId: DebugThreadId): Promise<void> {
    const [top] = await this.stackOf(threadId, 1)
    if (!top) throw new Error('lldb-dap gave no frame at the test')
    this.body = { name: top.name, path: top.source?.path }
    this.tables.isEntryAwaited = false
    await this.armStops(true)
    this.phase = 'inside'
    this.port.onEntered(top.name)
  }

  /** Says whether a stop is the test's: only its own stack proves that. The body on another thread's stack proves that both run, not which test the stopped thread works for, so that hit is counted and passed. */
  private async isTheTests(
    { threadId, stops }: BreakpointStop,
    threadIds: readonly number[],
  ): Promise<boolean> {
    if (await this.isBodyOn(threadId)) return true
    if (await this.isBodyOnOneOf(threadIds.filter((id) => id !== threadId))) {
      this.unattributedHits += 1
      for (const index of stops)
        if (index !== undefined) this.port.onUnattributedHit(index)
      if (this.unattributedHits < LLDB_TEST_SCOPE_MAX_UNATTRIBUTED_HITS)
        return false
    }
    await this.armStops(false)
    return false
  }

  private async isBodyOnOneOf(threadIds: readonly number[]): Promise<boolean> {
    for (const id of threadIds.slice(0, LLDB_TEST_SCOPE_MAX_THREADS))
      if (await this.isBodyOn(id)) return true
    return false
  }

  private async isBodyOn(threadId: DebugThreadId): Promise<boolean> {
    const frames = await this.stackOf(threadId, LLDB_TEST_SCOPE_STACK_LEVELS)
    return frames.some(
      ({ name, source }) =>
        name === this.body?.name && source?.path === this.body.path,
    )
  }

  private async stackOf(
    threadId: DebugThreadId,
    levels: number,
  ): Promise<DebugProtocol.StackFrame[]> {
    const { body } = await this.request('stackTrace', () => ({
      threadId,
      startFrame: 0,
      levels,
    }))
    return (
      (body as DebugProtocol.StackTraceResponse['body'] | undefined)
        ?.stackFrames ?? []
    )
  }

  private async threadIds(): Promise<number[]> {
    const { body } = await this.request('threads', () => ({}))
    return (
      (body as DebugProtocol.ThreadsResponse['body'] | undefined)?.threads ?? []
    ).map(({ id }) => id)
  }

  /**
   * Arms or withdraws the declared stops in every file at once.
   * @throws When `lldb-dap` refuses, or an armed stop is not bound on its line again.
   */
  private async armStops(areStopsArmed: boolean): Promise<void> {
    this.tables.areStopsArmed = areStopsArmed
    await Promise.all(
      this.tables
        .paths()
        .map((path) =>
          this.request('setBreakpoints', (seq) =>
            this.tables.rewrite(path, seq),
          ),
        ),
    )
    const line = this.tables.unboundLine()
    if (line !== undefined)
      throw new Error(`a stop on line ${line} did not bind a second time`)
  }

  /** Sends one request of the scope's own and waits for its answer. */
  private request(
    command: string,
    argumentsFor: (seq: number) => unknown,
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
      this.port.send({
        seq,
        type: 'request',
        command,
        arguments: argumentsFor(seq),
      })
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
