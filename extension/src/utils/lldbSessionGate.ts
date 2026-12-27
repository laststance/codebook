import type { DebugProtocol } from '@vscode/debugprotocol'

import type {
  DebugFrameId,
  DebugThreadId,
  OneBasedLine,
  StopIndex,
} from '../domainTypes'

import { isSameExistingFile } from './isSameExistingFile'
import { isUnchangedFile } from './isUnchangedFile'
import { mayBindOnLine } from './mayBindOnLine'
import {
  NO_RUST_TARGET,
  nextRustTargetEvidence,
  type RustTargetEvidence,
} from './nextRustTargetEvidence'
import type { FileIdentity } from './readFileIdentity'

/** A stop Codebook declared, as the gate needs it: its index, the canonical file Codebook placed its breakpoint in, and its line. */
export type LldbGateStop = {
  readonly index: number
  readonly realPath: string
  readonly line: OneBasedLine
  /** The last line the breakpoint may stand on when `line` holds no code; only for the first statement of a test, which is waited for unseen. */
  readonly lastLine?: OneBasedLine | undefined
}

/** The argument of Codebook's own `continue` that names the pause it resumes; the adapter strips it before `lldb-dap` sees the request. */
export const CODEBOOK_CONTINUE_ARGUMENT = 'codebookContinue'

/** The argument of Codebook's own top-level scope `variables` read that names the pause and frame it expects; the adapter strips it before `lldb-dap` sees the request, or refuses the read when another frame's `scopes` ran since. */
export const CODEBOOK_SCOPE_FRAME_ARGUMENT = 'codebookScopeFrame'

/** What {@link CODEBOOK_CONTINUE_ARGUMENT} carries: the adapter's generation of the pause, and Codebook's id of this one request. */
type CodebookContinueArgument = {
  readonly generation: number
  readonly requestId: number
}

/** What {@link CODEBOOK_SCOPE_FRAME_ARGUMENT} carries: the adapter's pause generation, the frame id whose scopes Codebook expects `lldb-dap` to hold, and Codebook's id of this read. */
type CodebookScopeFrameArgument = {
  readonly generation: number
  readonly frameId: DebugFrameId
  readonly readId: number
}

/** How Codebook's `continue` ended: `lldb-dap` resumed the test, the adapter refused it (the pause was no longer Codebook's to resume), `lldb-dap` answered with an error, or the session ended first. */
export type CodebookContinueOutcome = 'resumed' | 'refused' | 'failed' | 'ended'

/** A declared stop that did not bind; `boundLine` only for a breakpoint verified in the stop's own file on another line. */
export type UnboundLldbStop = {
  readonly index: number
  readonly boundLine?: OneBasedLine
}

/**
 * What brought the program to a stop:
 * - `run`: its start, or a `continue` of Codebook
 * - `learners-continue`: the learner let it run
 * - `learners-step`: a step, a jump or a Debug Console command of the learner, whose own move ended here, whatever breakpoint stands there
 */
export type LldbStopCause = 'run' | 'learners-continue' | 'learners-step'

/** What the gate tells the adapter's owner, synchronously and in the order of the messages that caused it. */
export type LldbGateNotice =
  | {
      kind: 'paused'
      generation: number
      threadId: DebugThreadId | undefined
      reason: string | undefined
      /** Indexes of the declared stops whose breakpoints the stop names. */
      hitStops: number[]
      /** Whether the stop names a breakpoint that is no declared stop's. */
      hitsOtherBreakpoint: boolean
      /** Whether the stop is one more thread of a process stop already reported, or cannot be told from one: Codebook resumes none of it. */
      sharedStop: boolean
      reachedBy: LldbStopCause
    }
  | { kind: 'resumed' }
  | { kind: 'taken'; generation: number }
  | {
      kind: 'continue-settled'
      requestId: number
      outcome: CodebookContinueOutcome
    }
  | { kind: 'stop-withdrawn'; stopIndex: StopIndex }
  | { kind: 'released' }
  | { kind: 'unbound'; stops: UnboundLldbStop[] }
  /** The test binary at the launched path is no longer the file Codebook checked (another file, rewritten, or unreadable): the test is not released. */
  | { kind: 'binary-changed' }
  /** The approved working directory changed before DAP `launch` was forwarded: the binary was not started. */
  | { kind: 'cwd-changed' }

/** What the adapter does with one editor request. */
type LldbRequestAdmission =
  | { kind: 'forward'; request: DebugProtocol.Request }
  | { kind: 'refuse'; message: string }

/** Whether the held `configurationDone` may go on: wait for answers, refuse it because the session ends, or the gate's decision. */
type LldbLaunchVerdict =
  | { kind: 'pending' }
  | { kind: 'ended' }
  | Extract<LldbGateNotice, { kind: 'released' | 'unbound' | 'binary-changed' }>

/** The debuggee as the adapter saw it: running (also before the first stop), paused at one generation, or ended (the target exited, the session ends). */
type DebuggeeState =
  | { kind: 'running' }
  | { kind: 'ended' }
  | {
      kind: 'paused'
      generation: number
      threadId: DebugThreadId | undefined
      /** Seqs of forwarded requests that may move execution from this pause and are not answered yet. */
      movingBy: Set<number>
      /** Whether Codebook may still resume this pause: not a shared stop, and no Debug Console command ran at it. */
      codebookMayResume: boolean
      /** The `frameId` of the latest `scopes` request forwarded at this pause (`lldb-dap` overwrites its shared `VARREF_LOCALS` slot on every `scopes` request); `undefined` before any valid `scopes` or after one without an integer `frameId`. */
      activeScopesFrameId: number | undefined
      /** Ids of Codebook top-level scope `variables` reads refused at this pause because another frame's `scopes` ran before the read reached the adapter. */
      frameChangedScopeReads: Set<number>
    }

/** The latest `setBreakpoints` request the editor sent for one declared stop file, and its answer once it came. */
type SentBreakpoints = {
  seq: number
  entries: readonly DebugProtocol.SourceBreakpoint[]
  answer?: DebugProtocol.Breakpoint[]
}

/** Requests that resume or move execution from a pause; `stepInTargets`, `pause`, `evaluate` (outside the Debug Console) and `setVariable` do not. */
const MOVING_REQUESTS = new Set([
  'continue',
  'next',
  'stepIn',
  'stepOut',
  'stepBack',
  'reverseContinue',
  'goto',
  'restartFrame',
])

/**
 * Says whether a request resumes or moves the program from a pause.
 * Called by {@link LldbSessionGate} to reserve the pause, and by {@link LldbTestScope} to hold such a request back while a stop is judged.
 * @param command - The request's command.
 * @returns `true` for `continue`, every step and a jump.
 * @example movesProgram('stepIn') // => true
 */
export function movesProgram(command: string): boolean {
  return MOVING_REQUESTS.has(command)
}

/** The answer to a request that waited while a stop was judged and that belonged to another state of the program than the one it would now act on. */
const HELD_REQUEST_REFUSAL =
  'Codebook did not pass this request to the debugger: the program paused or went on after you made it, so it would act on another place than the one you saw. Make it again if you still want it.'

/** Requests that end the session: the debuggee is killed or detached, so nothing is resumed through it any more. */
const ENDING_REQUESTS = new Set(['disconnect', 'terminate'])

/** The adapter's answer to a Codebook `continue` whose pause is no longer Codebook's to resume. */
const CONTINUE_REFUSAL =
  'Codebook did not resume the test: the pause it named was over or no longer its own when the request reached the debugger.'

/** The adapter's answer to a Codebook top-level scope `variables` read after another frame's `scopes` ran at the same pause. */
const SCOPE_FRAME_CHANGED_REFUSAL =
  "Codebook did not read this stop's locals: another stack frame was selected before the read reached the debugger."

/** The adapter's answer to a Codebook top-level scope `variables` read whose pause had already ended. */
const SCOPE_PAUSE_ENDED_REFUSAL =
  "Codebook did not read this stop's locals: the pause it named was over when the request reached the debugger."

/** Says whether `value` is a safe integer number (`typeof` + `Number.isSafeInteger`). */
function isSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

/**
 * Reads Codebook's {@link CODEBOOK_SCOPE_FRAME_ARGUMENT} from a `variables` request.
 * @param request - An editor request.
 * @returns The argument, or `undefined` for any request without a well-formed one (the learner's own `variables` or a child expansion).
 * @example codebookScopeFrameOf({ seq: 8, type: 'request', command: 'variables', arguments: { variablesReference: 1, codebookScopeFrame: { generation: 1, frameId: 1, readId: 1 } } }) // => { generation: 1, frameId: 1, readId: 1 }
 */
function codebookScopeFrameOf(
  request: DebugProtocol.Request,
): CodebookScopeFrameArgument | undefined {
  if (request.command !== 'variables') return undefined
  const value: unknown = (
    request.arguments as Record<string, unknown> | undefined
  )?.[CODEBOOK_SCOPE_FRAME_ARGUMENT]
  if (typeof value !== 'object' || value === null) return undefined
  const { generation, frameId, readId } = value as Record<string, unknown>
  return isSafeInt(generation) && isSafeInt(frameId) && isSafeInt(readId)
    ? { generation, frameId, readId }
    : undefined
}

/**
 * Returns a copy of `request` with one Codebook-internal argument removed before forwarding to `lldb-dap`.
 * @param request - The editor request carrying an internal Codebook field.
 * @param key - The argument property name to strip.
 * @returns The request with clean DAP arguments.
 * @example withoutArgument({ seq: 1, type: 'request', command: 'variables', arguments: { variablesReference: 1, codebookScopeFrame: {} } }, 'codebookScopeFrame').arguments // => { variablesReference: 1 }
 */
function withoutArgument(
  request: DebugProtocol.Request,
  key: string,
): DebugProtocol.Request {
  const lldbArguments = Object.fromEntries(
    Object.entries(request.arguments as Record<string, unknown>).filter(
      ([name]) => name !== key,
    ),
  )
  return { ...request, arguments: lldbArguments }
}

/**
 * Reads Codebook's {@link CODEBOOK_CONTINUE_ARGUMENT} from a `continue` request.
 * @param request - An editor request.
 * @returns The argument, or `undefined` for any request without a well-formed one (the learner's own `continue`).
 * @example codebookContinueOf({ seq: 7, type: 'request', command: 'continue', arguments: { threadId: 1, codebookContinue: { generation: 2, requestId: 1 } } }) // => { generation: 2, requestId: 1 }
 */
function codebookContinueOf(
  request: DebugProtocol.Request,
): CodebookContinueArgument | undefined {
  if (request.command !== 'continue') return undefined
  const value: unknown = (
    request.arguments as Record<string, unknown> | undefined
  )?.[CODEBOOK_CONTINUE_ARGUMENT]
  if (typeof value !== 'object' || value === null) return undefined
  const { generation, requestId } = value as Record<string, unknown>
  return typeof generation === 'number' && typeof requestId === 'number'
    ? { generation, requestId }
    : undefined
}

/**
 * Gives the position of Codebook's own breakpoint for a line in a `setBreakpoints` request: the first entry on the line with no column, condition, hit condition or log message (Codebook places a plain line breakpoint; a learner's inline, conditional or log point on the line is not it).
 * Called by {@link LldbSessionGate} for its answers and by {@link LldbTestScope} for the requests it repeats.
 * @param entries - The request's breakpoints, in order.
 * @param line - The stop's line.
 * @returns The position, or -1 when the request carries no plain breakpoint on the line.
 * @example plainEntryPosition([{ line: 18, condition: 'x > 1' }, { line: 18 }], 18) // => 1
 */
export function plainEntryPosition(
  entries: readonly DebugProtocol.SourceBreakpoint[],
  line: OneBasedLine,
): number {
  return entries.findIndex(
    (entry) =>
      entry.line === line &&
      entry.column === undefined &&
      !entry.condition &&
      !entry.hitCondition &&
      !entry.logMessage,
  )
}

/**
 * Gives a breakpoint's report after a `changed` event: the event's breakpoint as it came, keeping the file the earlier report named when the event names none. `lldb-dap` of LLVM 20.1.4 leaves `source` out of `changed` events on purpose, so a missing file says nothing new about where the breakpoint is: without this, a stop bound in another file would lose that file and pass for its own on its line number.
 * Called by {@link LldbSessionGate.applyBreakpointChange} for the breakpoint the event names.
 * @param known - The breakpoint as the latest answer or event reported it.
 * @param changed - The breakpoint the event reports.
 * @returns The new report.
 * @example changedBreakpointOf({ id: 1, verified: true, line: 18, source: { path: '/repo/b/lib.rs' } }, { id: 1, verified: true, line: 18 }) // => { id: 1, verified: true, line: 18, source: { path: '/repo/b/lib.rs' } }
 */
function changedBreakpointOf(
  known: DebugProtocol.Breakpoint,
  changed: DebugProtocol.Breakpoint,
): DebugProtocol.Breakpoint {
  return changed.source === undefined && known.source !== undefined
    ? { ...changed, source: known.source }
    : changed
}

/**
 * The one record of a `codebook-lldb` session's state that every DAP message passes, in order: whether Codebook may resume a pause, which breakpoint ids are Codebook's stops, whether the test may be released, and what the stream told about the test process ({@link LldbSessionGate.targetEvidence}: the stop's evidence of the test's end).
 *
 * Why it exists: those decisions were taken on a copy kept from `lldb-dap`'s events, which lags the debugger (the learner's own Continue is a request, seen only if `lldb-dap` sends `continued`; Codebook's request crosses the editor before it reaches `lldb-dap`). Here they are taken where each message passes, synchronously, before it goes on.
 * Created by {@link InlineLldbDebugAdapter} for one session and fed by it: {@link LldbSessionGate.admitRequest} for each editor request, {@link LldbSessionGate.forwardLaunch} for the sealed `launch`, {@link LldbSessionGate.observe} for each `lldb-dap` message, {@link LldbSessionGate.launchVerdict} for the held `configurationDone`. It performs no I/O besides reading file identities.
 *
 * @example
 * const gate = new LldbSessionGate([{ index: 0, realPath: '/repo/src/lib.rs', line: 18 }], () => true)
 * gate.admitRequest({ seq: 3, type: 'request', command: 'setBreakpoints', arguments: { source: { path: '/repo/src/lib.rs' }, breakpoints: [{ line: 18 }] } })
 */
export class LldbSessionGate {
  private debuggee: DebuggeeState = { kind: 'running' }
  /** What the stream told about the test process, apart from the debuggee's state: the debuggee also ends at `terminated` or `disconnect`, the test only at its own reported exit. Changed only by {@link LldbSessionGate.followTarget}. */
  private target: RustTargetEvidence = NO_RUST_TARGET
  private generation = 0
  private pendingCodebookContinue?: {
    seq: number
    requestId: number
    threadId: DebugThreadId | undefined
  }
  private readonly unansweredSetBreakpoints = new Set<number>()
  private readonly sentByPath = new Map<string, SentBreakpoints>()
  /** Breakpoint id -> the declared stop it is Codebook's breakpoint for; an id is taken only from Codebook's own entry, and only until the stop was withdrawn. */
  private readonly stopOfBreakpointId = new Map<number, number>()
  /** Stops whose breakpoint an answered request no longer carried: they take no new id. */
  private readonly withdrawnStops = new Set<number>()
  /** The learner's requests that moved the program since the last stop the editor heard of, by seq; one that `lldb-dap` refused is not among them. */
  private readonly learnersMoves = new Map<
    number,
    Exclude<LldbStopCause, 'run'>
  >()

  /**
   * @param stops - The declared stops.
   * @param isCodebookContinueLive - Whether Codebook still waits for its `continue` of this id; one it gave up (its bound passed, the run ended) is refused.
   * @param program - The launched test binary's path with the identity recorded where its hash was checked; the test is released only while the path still names that file. None: not compared.
   */
  constructor(
    private readonly stops: readonly LldbGateStop[],
    private readonly isCodebookContinueLive: (requestId: number) => boolean,
    private readonly program?: {
      readonly path: string
      readonly identity: FileIdentity
    },
  ) {}

  /**
   * Takes one editor request before it is forwarded: Codebook's `continue` is let through only for the pause it names, a request that may move execution reserves the pause until it is answered, an ending request ends it, a Debug Console command gives the pause to the learner, and a `setBreakpoints` of a declared stop's file is kept.
   * The learner's requests are never refused here; one that waited while a stop was judged can be, before it comes ({@link LldbSessionGate.refusalOfHeld}).
   * @param request - The editor's request.
   * @returns What to forward (Codebook's argument stripped) or refuse, and the notices for the owner.
   */
  admitRequest(request: DebugProtocol.Request): {
    admission: LldbRequestAdmission
    notices: LldbGateNotice[]
  } {
    const codebookContinue = codebookContinueOf(request)
    if (codebookContinue)
      return this.admitCodebookContinue(request, codebookContinue)
    const codebookScopeFrame = codebookScopeFrameOf(request)
    if (codebookScopeFrame)
      return this.admitCodebookScopeRead(request, codebookScopeFrame)
    const notices: LldbGateNotice[] = []
    this.followLearnersMove(request)
    if (movesProgram(request.command)) this.reserveFor(request.seq)
    else if (ENDING_REQUESTS.has(request.command)) this.endDebuggee(notices)
    else if (request.command === 'evaluate')
      notices.push(...this.takeAt(request))
    else if (request.command === 'setBreakpoints') this.keepSent(request)
    else if (request.command === 'scopes') this.observeScopesRequest(request)
    this.followTarget(request)
    return { admission: { kind: 'forward', request }, notices }
  }

  /**
   * Takes the sealed `launch` the adapter forwards to `lldb-dap` (it passes no other check of the gate): a test process may exist from now on.
   * Called by {@link InlineLldbDebugAdapter} right before it writes the `launch`.
   * @param launch - The sealed `launch` request.
   * @example gate.forwardLaunch({ seq: 2, type: 'request', command: 'launch' }) // targetEvidence().target => 'launched'
   */
  forwardLaunch(launch: DebugProtocol.Request): void {
    this.followTarget(launch)
  }

  /**
   * Gives what the stream told about the test process so far: whether a `launch` reached `lldb-dap`, whether the test reported its exit and with which code, and whether anything puts that exit in doubt. The stop's only evidence of the test's end, and the session end's evidence of the test's own end.
   * Called through {@link ClaimedLldbLaunch.targetEvidence} by {@link VscodeRustLldbDebugger}, and by {@link InlineLldbDebugAdapter} to refuse a second `launch`.
   * @returns The evidence.
   * @example gate.targetEvidence() // => { target: 'exited', isInDoubt: false, exitCode: 0 }
   */
  targetEvidence(): RustTargetEvidence {
    return this.target
  }

  /**
   * Says whether the debuggee is still paused at the pause of one generation: since its `stopped`, no request that moved the test was answered, no `continued` covered its thread, no newer `stopped` came and the session did not end.
   * Called through {@link ClaimedLldbLaunch.isCurrentPause} by {@link VscodeRustLldbDebugger} before it inspects a pause and before it publishes one, so a pause the learner resumed while it waited in the queue is dropped.
   * @param generation - The generation of the pause's `paused` notice.
   * @returns `true` while that pause is the debuggee's current one.
   * @example gate.isCurrentPause(1) // => false once lldb-dap answered the learner's `continue` of pause 1
   */
  isCurrentPause(generation: number): boolean {
    return (
      this.debuggee.kind === 'paused' && this.debuggee.generation === generation
    )
  }

  /**
   * Says whether a stop nobody was told of may be passed: no pause the editor knows stands, whoever it belongs to, and no move of the learner is under way that may have ended there.
   * Called through {@link InlineLldbDebugAdapter} by {@link LldbTestScope} right before it lets the program go on.
   * @returns `false` from a `stopped` that passed the gate until something resumed the program, and from the learner's step until a stop shows its end.
   * @example gate.mayPassUnseenStop() // => false while the learner's `next` runs
   */
  mayPassUnseenStop(): boolean {
    return (
      this.debuggee.kind !== 'paused' && this.stopCause() !== 'learners-step'
    )
  }

  /**
   * Gives the pause the editor knows now, for a request that has to wait before the gate takes it ({@link LldbSessionGate.refusalOfHeld}).
   * Called through {@link InlineLldbDebugAdapter} by {@link LldbTestScope} when it holds a request back.
   * @returns The pause's generation, or `undefined` while the program runs or is over.
   * @example gate.currentPause() // => 2 at the second pause
   */
  currentPause(): number | undefined {
    return this.debuggee.kind === 'paused'
      ? this.debuggee.generation
      : undefined
  }

  /**
   * Says why a request of the editor that waited may not go on: it was made for one state of the program, and would act on another.
   * A request that moves the program goes on only at the very pause it was made at, while nothing else moves it from there. A command of the Debug Console or a value read goes on while the program is where it was when it was made. A `pause` asks for any stop, so it always goes on; Codebook's own `continue` names its pause, which {@link LldbSessionGate.admitRequest} checks.
   * Called by {@link InlineLldbDebugAdapter} for each request {@link LldbTestScope} held back, before anything else sees it.
   * @param request - The request.
   * @param madeAt - What {@link LldbSessionGate.currentPause} gave when it came.
   * @returns The sentence the editor shows, or `undefined` for a request that goes on.
   * @example gate.refusalOfHeld({ seq: 9, type: 'request', command: 'continue' }, undefined) // => 'Codebook did not pass this request …': there was no pause to continue
   */
  refusalOfHeld(
    request: DebugProtocol.Request,
    madeAt: number | undefined,
  ): string | undefined {
    if (request.command === 'pause' || codebookContinueOf(request))
      return undefined
    const pause = this.debuggee
    const isWhereItWas =
      pause.kind === 'paused'
        ? pause.generation === madeAt && pause.movingBy.size === 0
        : madeAt === undefined && !movesProgram(request.command)
    return isWhereItWas ? undefined : HELD_REQUEST_REFUSAL
  }

  /**
   * Says whether the debuggee is still paused at the pause of one generation and Codebook may still resume it: no Debug Console command ran at it and it is no shared stop of several threads.
   * Called through {@link ClaimedLldbLaunch.mayCodebookResume} by {@link VscodeRustLldbDebugger} right before it records a declared stop, so values read while the learner's command ran at the pause are never published as the stop's.
   * @param generation - The generation of the pause's `paused` notice.
   * @returns `true` while that pause is current and still Codebook's to resume.
   * @example gate.mayCodebookResume(1) // => false once a Debug Console `evaluate` ran at pause 1
   */
  mayCodebookResume(generation: number): boolean {
    return (
      this.debuggee.kind === 'paused' &&
      this.debuggee.generation === generation &&
      this.debuggee.codebookMayResume
    )
  }

  /**
   * Says whether one of Codebook's top-level scope `variables` reads at `generation` was refused by the gate because another stack frame's `scopes` ran before the read reached `lldb-dap`.
   * Called through {@link ClaimedLldbLaunch.wasScopeReadFrameChanged} by {@link VscodeRustLldbDebugger} when a tagged scope read rejects, so a frame-selection race omits unverified locals cleanly instead of failing the run as a debugger error.
   * @param generation - The generation of the pause's `paused` notice.
   * @param readId - The read id Codebook sent in {@link CODEBOOK_SCOPE_FRAME_ARGUMENT}.
   * @returns `true` only while that pause is still current and `readId` was refused for a frame change.
   * @example gate.wasScopeReadFrameChanged(1, 1) // => true after learner sent scopes(2) before Codebook's variables(1)
   */
  wasScopeReadFrameChanged(generation: number, readId: number): boolean {
    return (
      this.debuggee.kind === 'paused' &&
      this.debuggee.generation === generation &&
      this.debuggee.frameChangedScopeReads.has(readId)
    )
  }

  /** Applies one forwarded request or one message of `lldb-dap` to the evidence of the test process, in stream order ({@link nextRustTargetEvidence}). */
  private followTarget(message: DebugProtocol.ProtocolMessage): void {
    this.target = nextRustTargetEvidence(this.target, message)
  }

  /**
   * Takes one message `lldb-dap` sent before the editor gets it.
   * @param message - A response or an event.
   * @returns The notices for the owner, in order.
   */
  observe(message: DebugProtocol.ProtocolMessage): LldbGateNotice[] {
    this.followTarget(message)
    if (message.type === 'response')
      return this.observeResponse(message as DebugProtocol.Response)
    if (message.type !== 'event') return []
    const event = message as DebugProtocol.Event
    switch (event.event) {
      case 'stopped':
        return this.observeStopped(
          event.body as DebugProtocol.StoppedEvent['body'],
        )
      case 'continued':
        return this.observeContinued(
          event.body as DebugProtocol.ContinuedEvent['body'],
        )
      case 'exited':
      case 'terminated': {
        const notices: LldbGateNotice[] = []
        this.endDebuggee(notices)
        return notices
      }
      case 'breakpoint':
        this.applyBreakpointChange(
          event.body as DebugProtocol.BreakpointEvent['body'],
        )
    }
    return []
  }

  /**
   * Decides the held `configurationDone`: refuse it once the session ends; refuse it as `binary-changed` once the launched path no longer names the binary Codebook checked (read on every call, so a change is reported while answers are still awaited, and once more when everything else would release); wait while any `setBreakpoints` is unanswered; else release only when every declared stop is bound in its own file on its own line by the latest answered request for that file.
   * Best-effort: it reads the path's identity now, so it cannot see a write between this read and `lldb-dap`'s own open of the file.
   * @returns The verdict.
   */
  launchVerdict(): LldbLaunchVerdict {
    if (this.debuggee.kind === 'ended') return { kind: 'ended' }
    // Stops bound against another binary are a consequence, not the cause: the binary is judged first.
    if (
      this.program &&
      !isUnchangedFile(this.program.path, this.program.identity)
    )
      return { kind: 'binary-changed' }
    if (this.unansweredSetBreakpoints.size > 0) return { kind: 'pending' }
    const unbound = this.stops.flatMap((stop) => this.unboundOf(stop))
    return unbound.length === 0
      ? { kind: 'released' }
      : { kind: 'unbound', stops: unbound }
  }

  /** Lets Codebook's `continue` through, its argument stripped, only while the pause it names may be resumed by Codebook; otherwise refuses it and settles it as refused. */
  private admitCodebookContinue(
    request: DebugProtocol.Request,
    codebookContinue: CodebookContinueArgument,
  ): { admission: LldbRequestAdmission; notices: LldbGateNotice[] } {
    const { requestId } = codebookContinue
    const pause = this.resumablePause(request, codebookContinue)
    if (!pause)
      return {
        admission: { kind: 'refuse', message: CONTINUE_REFUSAL },
        notices: [{ kind: 'continue-settled', requestId, outcome: 'refused' }],
      }
    pause.movingBy.add(request.seq)
    this.pendingCodebookContinue = {
      seq: request.seq,
      requestId,
      threadId: pause.threadId,
    }
    return {
      admission: {
        kind: 'forward',
        request: withoutArgument(request, CODEBOOK_CONTINUE_ARGUMENT),
      },
      notices: [],
    }
  }

  /**
   * Lets Codebook's top-level scope `variables` read through, its internal argument stripped, only while the named pause is current and its latest forwarded `scopes` request was for `scopeRead.frameId`.
   * Otherwise refuses it without writing to `lldb-dap`, recording `scopeRead.readId` on a frame-change refusal at the same pause so the debugger omits unverified locals without failing the run.
   */
  private admitCodebookScopeRead(
    request: DebugProtocol.Request,
    scopeRead: CodebookScopeFrameArgument,
  ): { admission: LldbRequestAdmission; notices: LldbGateNotice[] } {
    const pause = this.debuggee
    if (pause.kind !== 'paused' || pause.generation !== scopeRead.generation)
      return {
        admission: { kind: 'refuse', message: SCOPE_PAUSE_ENDED_REFUSAL },
        notices: [],
      }
    if (pause.activeScopesFrameId !== scopeRead.frameId) {
      pause.frameChangedScopeReads.add(scopeRead.readId)
      return {
        admission: { kind: 'refuse', message: SCOPE_FRAME_CHANGED_REFUSAL },
        notices: [],
      }
    }
    const forwarded = withoutArgument(request, CODEBOOK_SCOPE_FRAME_ARGUMENT)
    this.followTarget(forwarded)
    return { admission: { kind: 'forward', request: forwarded }, notices: [] }
  }

  /** Records the `frameId` of a forwarded `scopes` request on the current pause; a missing or non-integer `frameId` clears the active frame fail-closed. */
  private observeScopesRequest(request: DebugProtocol.Request): void {
    if (this.debuggee.kind !== 'paused') return
    const frameId = (
      request.arguments as DebugProtocol.ScopesArguments | undefined
    )?.frameId
    this.debuggee.activeScopesFrameId = isSafeInt(frameId) ? frameId : undefined
  }

  /**
   * Gives the pause Codebook's `continue` may resume: Codebook still waits for the request, and the debuggee is paused at the generation and on the thread it names, with no other request moving it and no reason the pause is not Codebook's.
   * @param request - Codebook's `continue`.
   * @param codebookContinue - Its {@link CODEBOOK_CONTINUE_ARGUMENT}.
   * @returns The current pause, or `undefined` when the request must be refused.
   */
  private resumablePause(
    request: DebugProtocol.Request,
    { generation, requestId }: CodebookContinueArgument,
  ): Extract<DebuggeeState, { kind: 'paused' }> | undefined {
    const pause = this.debuggee
    if (pause.kind !== 'paused' || !this.isCodebookContinueLive(requestId))
      return undefined
    const threadId = (request.arguments as { threadId?: unknown }).threadId
    const isNamedPause =
      pause.generation === generation && pause.threadId === threadId
    return isNamedPause && pause.movingBy.size === 0 && pause.codebookMayResume
      ? pause
      : undefined
  }

  /** Follows what the learner does to the program: they let it run, or they step or jump, which a Debug Console command can do too. */
  private followLearnersMove(request: DebugProtocol.Request): void {
    const isConsoleCommand =
      request.command === 'evaluate' &&
      (request.arguments as DebugProtocol.EvaluateArguments | undefined)
        ?.context === 'repl'
    if (request.command === 'continue')
      this.learnersMoves.set(request.seq, 'learners-continue')
    else if (isConsoleCommand || movesProgram(request.command))
      this.learnersMoves.set(request.seq, 'learners-step')
  }

  /** What the next stop, or the one reported now, is reached by: the learner's last move, since a `continue` ends what was asked before it. */
  private stopCause(): LldbStopCause {
    return [...this.learnersMoves.values()].at(-1) ?? 'run'
  }

  /** A request that may move execution reserves the current pause until it is answered: Codebook resumes nothing meanwhile, and the pause stays current if `lldb-dap` refuses the request. */
  private reserveFor(seq: number): void {
    if (this.debuggee.kind === 'paused') this.debuggee.movingBy.add(seq)
  }

  /** The target exited, the session ends, or the editor asked it to end: a pending Codebook `continue` is settled as ended, and nothing can be resumed any more. */
  private endDebuggee(notices: LldbGateNotice[]): void {
    notices.push(...this.settleCodebookContinue('ended'))
    this.debuggee = { kind: 'ended' }
  }

  /** A command in the Debug Console (an `evaluate` in the REPL context) can move the test by any LLDB command, alias or script: the current pause becomes the learner's, without reading as resumed. */
  private takeAt(request: DebugProtocol.Request): LldbGateNotice[] {
    const pause = this.debuggee
    const context = (
      request.arguments as DebugProtocol.EvaluateArguments | undefined
    )?.context
    if (
      context !== 'repl' ||
      pause.kind !== 'paused' ||
      !pause.codebookMayResume
    )
      return []
    pause.codebookMayResume = false
    return [{ kind: 'taken', generation: pause.generation }]
  }

  /** Keeps the latest `setBreakpoints` of a declared stop's file, under the exact canonical path Codebook placed the stop at; another spelling, or a source by reference, is the learner's. */
  private keepSent(request: DebugProtocol.Request): void {
    this.unansweredSetBreakpoints.add(request.seq)
    const args = request.arguments as
      DebugProtocol.SetBreakpointsArguments | undefined
    const path = args?.source?.path
    const hasReference = (args?.source?.sourceReference ?? 0) > 0
    if (!path || hasReference) return
    if (!this.stops.some((stop) => stop.realPath === path)) return
    this.sentByPath.set(path, {
      seq: request.seq,
      entries: args?.breakpoints ?? [],
    })
  }

  /** Settles what an answer settles: a `setBreakpoints` of a declared file, a request that moved the pause, Codebook's pending `continue`. */
  private observeResponse(response: DebugProtocol.Response): LldbGateNotice[] {
    const notices: LldbGateNotice[] = []
    if (this.unansweredSetBreakpoints.delete(response.request_seq))
      notices.push(...this.keepAnswer(response))
    if (!response.success) this.learnersMoves.delete(response.request_seq)
    notices.push(...this.settleMove(response))
    if (this.pendingCodebookContinue?.seq === response.request_seq)
      notices.push(
        ...this.settleCodebookContinue(response.success ? 'resumed' : 'failed'),
      )
    return notices
  }

  /** An answer to a request that reserved the current pause: success means the test moved (the pause is over); an error leaves the pause as it was, Codebook's again once nothing else reserves it. */
  private settleMove(response: DebugProtocol.Response): LldbGateNotice[] {
    const pause = this.debuggee
    if (pause.kind !== 'paused' || !pause.movingBy.delete(response.request_seq))
      return []
    if (!response.success) return []
    this.debuggee = { kind: 'running' }
    return [{ kind: 'resumed' }]
  }

  /** Settles Codebook's pending `continue` once, with what decided it. */
  private settleCodebookContinue(
    outcome: CodebookContinueOutcome,
  ): LldbGateNotice[] {
    const pending = this.pendingCodebookContinue
    if (!pending) return []
    this.pendingCodebookContinue = undefined
    return [{ kind: 'continue-settled', requestId: pending.requestId, outcome }]
  }

  /**
   * A new pause: a stop on the thread Codebook resumed settles its pending `continue` (the thread ran and stopped again); a stop on another thread decides nothing about it.
   * A stop on another thread while the process is paused may be one more thread of the same process stop: Codebook resumes none of it ({@link LldbSessionGate.isSharedStop}).
   */
  private observeStopped(
    body: DebugProtocol.StoppedEvent['body'] | undefined,
  ): LldbGateNotice[] {
    if (this.debuggee.kind === 'ended') return []
    const threadId =
      typeof body?.threadId === 'number' ? body.threadId : undefined
    // Only the thread Codebook resumed proves its `continue` ran by stopping again.
    const notices =
      this.pendingCodebookContinue?.threadId === threadId
        ? this.settleCodebookContinue('resumed')
        : []
    const sharedStop = this.isSharedStop(threadId)
    const reachedBy = this.stopCause()
    this.learnersMoves.clear()
    this.generation += 1
    this.debuggee = {
      kind: 'paused',
      generation: this.generation,
      threadId,
      movingBy: new Set(),
      codebookMayResume: !sharedStop && threadId !== undefined,
      activeScopesFrameId: undefined,
      frameChangedScopeReads: new Set(),
    }
    notices.push({
      ...this.hitsOf(body),
      kind: 'paused',
      generation: this.generation,
      threadId,
      reason: body?.reason,
      sharedStop,
      reachedBy,
    })
    return notices
  }

  /**
   * Says whether a stop belongs to a process stop already reported, or cannot be told from one: it arrives while the process is paused on another thread (`lldb-dap` reports each thread of one process stop in its own `stopped` event, and one `continue` resumes every thread). A new stop of the paused thread itself means that thread ran again.
   * @param threadId - The new stop's thread.
   * @returns `true` when Codebook must resume none of the new pause.
   */
  private isSharedStop(threadId: DebugThreadId | undefined): boolean {
    const previous = this.debuggee
    return previous.kind === 'paused' && previous.threadId !== threadId
  }

  /** What a stop's breakpoints are: which declared stops', and whether one is no stop's. */
  private hitsOf(body: DebugProtocol.StoppedEvent['body'] | undefined): {
    hitStops: number[]
    hitsOtherBreakpoint: boolean
  } {
    const hitIds = Array.isArray(body?.hitBreakpointIds)
      ? body.hitBreakpointIds
      : []
    const hitStops = hitIds.flatMap((id) => {
      const stopIndex = this.stopOfBreakpointId.get(id)
      return stopIndex === undefined ? [] : [stopIndex]
    })
    return {
      hitStops: [...new Set(hitStops)],
      hitsOtherBreakpoint: hitIds.some(
        (id) => !this.stopOfBreakpointId.has(id),
      ),
    }
  }

  /** The test runs again: the pause ends when the event covers its thread (all threads, or that one), and a pending Codebook `continue` of a covered thread is settled. */
  private observeContinued(
    body: DebugProtocol.ContinuedEvent['body'] | undefined,
  ): LldbGateNotice[] {
    const covers = (threadId: DebugThreadId | undefined): boolean =>
      body?.allThreadsContinued !== false || body.threadId === threadId
    const notices: LldbGateNotice[] = []
    if (this.debuggee.kind === 'paused' && covers(this.debuggee.threadId)) {
      this.debuggee = { kind: 'running' }
      notices.push({ kind: 'resumed' })
    }
    if (
      this.pendingCodebookContinue !== undefined &&
      covers(this.pendingCodebookContinue.threadId)
    )
      notices.push(...this.settleCodebookContinue('resumed'))
    return notices
  }

  /**
   * Keeps the answer to the latest `setBreakpoints` of a declared file (an error answer keeps no breakpoint), takes each stop's id from Codebook's own entry while the stop was not withdrawn, and withdraws a stop whose entry a successful answer no longer carries.
   * @returns A `stop-withdrawn` notice for each stop withdrawn now.
   */
  private keepAnswer(response: DebugProtocol.Response): LldbGateNotice[] {
    const sent = [...this.sentByPath.values()].find(
      (candidate) => candidate.seq === response.request_seq,
    )
    if (!sent) return []
    const body = response.body as
      DebugProtocol.SetBreakpointsResponse['body'] | undefined
    sent.answer = response.success ? [...(body?.breakpoints ?? [])] : []
    const notices: LldbGateNotice[] = []
    for (const stop of this.stopsAnsweredBy(sent)) {
      const position = plainEntryPosition(sent.entries, stop.line)
      if (position !== -1) this.takeStopId(stop, sent.answer[position])
      else if (response.success && !this.withdrawnStops.has(stop.index)) {
        this.withdrawnStops.add(stop.index)
        notices.push({ kind: 'stop-withdrawn', stopIndex: stop.index })
      }
    }
    return notices
  }

  /** The declared stops in the file a kept request is about. */
  private stopsAnsweredBy(sent: SentBreakpoints): LldbGateStop[] {
    return this.stops.filter(
      (stop) => this.sentByPath.get(stop.realPath) === sent,
    )
  }

  /** Records the id `lldb-dap` gave Codebook's breakpoint of a stop, unless the stop was withdrawn (a later breakpoint on its line is the learner's). */
  private takeStopId(
    stop: LldbGateStop,
    reported: DebugProtocol.Breakpoint | undefined,
  ): void {
    if (this.withdrawnStops.has(stop.index) || typeof reported?.id !== 'number')
      return
    this.stopOfBreakpointId.set(reported.id, stop.index)
  }

  /** Applies `lldb-dap`'s later report of one breakpoint (verified later, moved, removed) to the kept answers, so the launch verdict reads it; a removed one reads unverified, and one that names no file keeps the file known ({@link changedBreakpointOf}). */
  private applyBreakpointChange(
    body: DebugProtocol.BreakpointEvent['body'] | undefined,
  ): void {
    const changed = body?.breakpoint
    if (typeof changed?.id !== 'number') return
    const replacement =
      body?.reason === 'removed' ? { ...changed, verified: false } : changed
    for (const sent of this.sentByPath.values())
      sent.answer = sent.answer?.map((breakpoint) =>
        breakpoint.id === changed.id
          ? changedBreakpointOf(breakpoint, replacement)
          : breakpoint,
      )
  }

  /**
   * Says why a declared stop is not bound, if it is not: the latest answered request of its file carries Codebook's breakpoint on its line, the answer there is verified, in the stop's own file, on a line it may stand on ({@link mayBindOnLine}).
   * @returns The stop as unbound (with the line it bound on, in its own file), or nothing when it is bound.
   */
  private unboundOf(stop: LldbGateStop): UnboundLldbStop[] {
    const reported = this.reportedBreakpointOf(stop)
    if (!reported?.verified || typeof reported.line !== 'number')
      return [{ index: stop.index }]
    const reportedPath = reported.source?.path
    // A breakpoint `lldb-dap` names in another file is not the stop's, whatever its line.
    if (
      reportedPath !== undefined &&
      !isSameExistingFile(reportedPath, stop.realPath)
    )
      return [{ index: stop.index }]
    return mayBindOnLine(stop, reported.line, this.stops)
      ? []
      : [{ index: stop.index, boundLine: reported.line }]
  }

  /**
   * Gives `lldb-dap`'s report of Codebook's own breakpoint of a stop: the answer at the position of Codebook's plain entry on the stop's line in the latest request of the stop's file.
   * @returns The report, or `undefined` when no request of the file was answered or it no longer carries Codebook's breakpoint.
   */
  private reportedBreakpointOf(
    stop: LldbGateStop,
  ): DebugProtocol.Breakpoint | undefined {
    const sent = this.sentByPath.get(stop.realPath)
    if (!sent?.answer) return undefined
    const position = plainEntryPosition(sent.entries, stop.line)
    return position === -1 ? undefined : sent.answer[position]
  }
}
