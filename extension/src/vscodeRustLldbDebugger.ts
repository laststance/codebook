import { realpath } from 'node:fs/promises'
import { basename } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'
import * as vscode from 'vscode'

import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  MILLISECONDS_PER_SECOND,
  LLDB_BUSY_CONTINUE_ACK_TIMEOUT_MS,
  RUST_LLDB_CONTINUE_ACK_TIMEOUT_MS,
  RUST_LLDB_DISARM_ACK_TIMEOUT_MS,
  RUST_LLDB_INSPECTION_TIMEOUT_MS,
  RUST_LLDB_STACK_TRACE_LEVELS,
  RUST_REPLAY_DEBUG_MAX_FRAMES,
  RUST_TEST_LAUNCH_TIMEOUT_MS,
} from './constants'
import type {
  DebugFrameId,
  DebugThreadId,
  OneBasedLine,
  OutputChannel,
  RunId,
  StopIndex,
  RuntimeId,
} from './domainTypes'
import { StudyError } from './errors'
import type {
  ClaimedLldbLaunch,
  ExpectedLldbLaunch,
  LldbDebugAdapterHost,
  OwnDebugger,
  RegisteredLldbLaunch,
} from './lldbDebugAdapter'
import { ownedBreakpointLedger } from './ownedBreakpointLedger'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import { codebookStopLedger } from './runtimeSupport/codebookStopLedger'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import { awaitResponse } from './runtimeSupport/utils/awaitResponse'
import { WaitTimeoutError } from './runtimeSupport/utils/waitTimeoutError'
import type { RustTestCapture } from './rustTestRuntimeTypes'
import { assertConfiguredSourceDocuments } from './utils/assertConfiguredSourceDocuments'
import {
  buildRustStopSnapshot,
  type RustLocalsNotListed,
  type RustStopReads,
} from './utils/buildRustStopSnapshot'
import { causeRootsFor } from './utils/causeRootsFor'
import { inspectRustVariables } from './utils/inspectRustVariables'
import { isPlainBreakpoint } from './utils/isPlainBreakpoint'
import { isSameExistingFile } from './utils/isSameExistingFile'
import {
  type LldbRunFailureCode,
  type LldbRunProfile,
  lldbRunWordsOf,
} from './utils/lldbRunWords'
import {
  CODEBOOK_CONTINUE_ARGUMENT,
  CODEBOOK_SCOPE_FRAME_ARGUMENT,
  type CodebookContinueOutcome,
  type LldbGateNotice,
  type LldbGateStop,
  type LldbStopCause,
  type UnboundLldbStop,
} from './utils/lldbSessionGate'
import { maskInspections } from './utils/maskInspections'
import { maskedStateOf } from './utils/maskSavedDebugSnapshot'
import type { RustTargetEvidence } from './utils/nextRustTargetEvidence'
import { openReplayChildren } from './utils/openReplayChildren'
import type { CheckedRustStop } from './utils/planRustTestExecution'
import type { FileIdentity } from './utils/readFileIdentity'
import { redactSecretText } from './utils/redactSecretText'
import { rustTestHarnessArguments } from './utils/rustTestHarnessArguments'
import { sanitizeCause } from './utils/sanitizeCause'
import { stopRunDebugSessions } from './utils/stopRunDebugSessions'
import {
  rustBinCwdChangedError,
  type DirectoryIdentity,
} from './utils/verifyRustBinCwd'
import { whyStopsUnbound } from './utils/whyStopsUnbound'

/** Input starting one owned `codebook-lldb` session for a compiled Rust test or binary executable. */
export type RustLldbLaunchInput = {
  /** Which run profile owns this launch (`'rust-test'` by default). */
  runProfile?: LldbRunProfile
  runId: RunId | RuntimeId
  workspace: string
  /** The folder the target starts in: Cargo's (`rust-test`) or verified runtime `cwd` (`rust-bin`). */
  cwd: string
  /** Optional directory `{ dev, ino }` identity checked synchronously by the adapter right before forwarding DAP `launch`. */
  cwdIdentity?: DirectoryIdentity
  /** The process's complete environment: Cargo's recorded environment; sent only in the DAP `launch`. */
  environment: Readonly<Record<string, string>>
  /** `lldb-dap`'s own environment: the trusted allowlist of {@link buildRustEnvironment}. */
  adapterEnvironment: Readonly<Record<string, string>>
  lldbDapExecutable: string
  executable: string
  /** The identity of {@link RustLldbLaunchInput.executable} recorded where its hash was checked ({@link verifyRustBinaryForLaunch}); the target is released only while the path still names that file. Every run sets it; without it nothing is compared. */
  executableIdentity?: FileIdentity
  /** Explicit process arguments (`rust-bin`), or derived from `testName` via {@link rustTestHarnessArguments} (`rust-test`). */
  args?: readonly string[]
  testName?: string
  stops: readonly CheckedRustStop[]
  initCommands: readonly string[]
  citedSources: ConfiguredDescriptor['sources']
  /** The run's hider of the window's private folders, handed to {@link inspectRustVariables} so a captured value loses them before its control characters are escaped; without it a value keeps them. */
  hideRoots?: (text: string) => string
  /** Private-root hider alone (without CLI-argument masking) for verified repository-relative `.rs` source paths in snapshots so short arguments cannot corrupt or inflate recorded source paths. */
  hidePathRoots?: (text: string) => string
  /** Optional sanitizer applied to DAP `output` events forwarded to the editor's Debug Console (`rust-bin` masks sensitive CLI argument values and secrets here). */
  sanitizeEditorOutput?: (text: string) => string
  /** Whether a history records the run: then each declared stop's one `stackTrace` asks for {@link RUST_REPLAY_DEBUG_MAX_FRAMES} levels, its facts read lists the Locals scope also when the stop declares no value, and the capture carries a replay snapshot built from those answers ({@link buildRustStopSnapshot}); no request is added for the replay. Absent or `false`: every request is the live run's alone. */
  capturesReplay?: boolean
  /** The debugger Codebook brings itself for a language `lldb-dap` does not know. */
  ownDebugger?: OwnDebugger
  /** Reads a declared stop where the language's own debugger keeps it, in place of the DAP reads of a compiled frame. */
  readStop?(
    stop: CheckedRustStop,
    stack: Pick<RustStopReads, 'frames' | 'moreFrames'>,
  ): Promise<LldbStopReading>
  /** Whether a recorded stop also opens its locals' fields and first elements for the replay ({@link openReplayChildren}): a language whose value texts name no fields needs it. */
  opensLocalsForReplay?: boolean
  /** The library that holds the test and the code under it, for a runner that loads it only once it runs; the breakpoints are placed in it before that ({@link ExpectedLldbLaunch.testBundle}). */
  testBundle?: ExpectedLldbLaunch['testBundle']
  /** The first statement of the one test whose stops are shown, for a program that runs many tests ({@link LldbTestScope}); absent, every declared stop is armed from the start. */
  testEntry?: LldbTestStart
  /** Rewrites the debugger's text of a value for the editor, the chat and the replay alike. */
  readableValue?(value: string, type: string | undefined): string
  /** The program reached {@link RustLldbLaunchInput.testEntry}; `functionName` is the function that holds the test's body. */
  onTestEntered?(functionName: string): void
  /** A declared stop was hit on a thread without the test's body while the test ran, and the program went on. */
  onUnattributedHit?(stopIndex: StopIndex): void
  /** Whether a value's text says that the debugger could not read it; without it every text counts as the value. */
  isUnreadableValue?(value: string): boolean
  onOutput(text: string, channel: OutputChannel): void
  /** The test paused at a declared stop and its values were read. */
  onDeclaredStop(identity: PauseIdentity, capture: RustTestCapture): void
  /** The test paused for another reason (the learner's step or breakpoint, a signal); Codebook never resumes it. */
  onLearnerPause(identity: PauseIdentity, reason: string): void
  onResumed(): void
  onEnded(exitCode: number | null): void
  onFailed(error: StudyError): void
}

/** Where a test's body starts: the canonical file, the path the article cites, its hash and the line of the first statement. */
export type LldbTestStart = Pick<
  CheckedRustStop,
  'realPath' | 'citedPath' | 'declaredPath' | 'hash' | 'line'
> &
  Pick<LldbGateStop, 'lastLine'>

/** Editor API subset used by {@link VscodeRustLldbDebugger}, injectable for unit tests. */
export type RustLldbEditorApi = {
  workspace: Pick<
    typeof vscode.workspace,
    'getWorkspaceFolder' | 'textDocuments'
  >
  debug: Pick<
    typeof vscode.debug,
    | 'breakpoints'
    | 'addBreakpoints'
    | 'removeBreakpoints'
    | 'startDebugging'
    | 'stopDebugging'
    | 'onDidTerminateDebugSession'
  >
  Uri: Pick<typeof vscode.Uri, 'file'>
  Location: typeof vscode.Location
  Position: typeof vscode.Position
  SourceBreakpoint: typeof vscode.SourceBreakpoint
}

/** Debugger contract consumed by {@link OwnedRustTestRun} (no VS Code implementation details leaked). */
export interface RustTestDebugger {
  /** Starts the session and resolves once the test was released to run with every declared stop bound. A rejected launch leaves what it started to {@link RustTestDebugger.stop}. */
  launch(input: RustLldbLaunchInput, signal: AbortSignal): Promise<void>
  continuePause(input: PauseIdentity): Promise<void>
  /** Ends the session and `lldb-dap`'s process group within the deadline, then judges the test's end by what the session's DAP stream told ({@link ClaimedLldbLaunch.targetEvidence}); it reads no process Codebook did not spawn. Callers that arrive while a stop runs share it; after a stop that left `lldb-dap`'s group alive (`remainingProcesses`), or a failed stop, the next call tries again. No signal reaches the group after a stop's budget except from a later stop within its own budget, or from deactivation. */
  stop(deadlineMs: number): Promise<RustDebuggerStop>
}

/** How a debugger stop ended. */
export type RustDebuggerStop = {
  /** Whether the test ended (the debugger reported its exit, or no test was launched) and the `lldb-dap` Codebook started is gone. The debugger's own helper (`debugserver` on macOS) and processes the test started are not checked. */
  cleanupConfirmed: boolean
  /** `lldb-dap`'s group while it is not seen gone, named by its process group; while it is listed the stop is unfinished and a later stop signals the group again. */
  remainingProcesses: string[]
  /** Once `lldb-dap` is gone without a confirmed exit of the test: one sentence naming the test binary by file name and path. No later stop can learn more, so it never makes the stop unfinished, and the run reports it with its end. Absent otherwise. */
  unconfirmableProcesses?: string[]
}

/** What a language's own reader gives for a declared stop ({@link RustLldbLaunchInput.readStop}). */
export type LldbStopReading = Pick<
  RustTestCapture,
  'facts' | 'factsNotSet' | 'replaySnapshot' | 'unavailableReason' | 'dataSet'
> & {
  /** The required inspections that could not be read, as `<mode>:<path>`. */
  unavailable: string[]
}

/** What {@link VscodeRustLldbDebugger} reads and acts through besides the editor; each is the real one unless a test names its own. */
export type RustLldbDebuggerDependencies = {
  /** Resolves a path to its canonical realpath, or `undefined`. */
  canonicalizePath?: (target: string) => Promise<string | undefined>
  /** How long the launch may take until the test is released ({@link RUST_TEST_LAUNCH_TIMEOUT_MS}). */
  launchTimeoutMs?: number
  /** How long `lldb-dap` may take to acknowledge a `continue` ({@link RUST_LLDB_CONTINUE_ACK_TIMEOUT_MS}). */
  continueAckTimeoutMs?: number
  /** The same while a read of the stop is still unanswered ({@link LLDB_BUSY_CONTINUE_ACK_TIMEOUT_MS}). */
  busyContinueAckTimeoutMs?: number
  /** How long each read of a reached stop (`stackTrace`, `scopes`, `variables`) may take ({@link RUST_LLDB_INSPECTION_TIMEOUT_MS}). */
  inspectionTimeoutMs?: number
}

/** Resolves a filesystem path to its canonical realpath without falling back to unverified input. */
async function strictRealpath(target: string): Promise<string | undefined> {
  try {
    return await realpath(target)
  } catch {
    return undefined
  }
}

/** Tracks one owned source breakpoint placed in VS Code for a declared Rust stop; which `lldb-dap` breakpoint is its own is the adapter's record ({@link LldbSessionGate}). */
type OwnedRustStopBinding = {
  readonly stop: CheckedRustStop
  readonly breakpoint: vscode.SourceBreakpoint
  /** Whether it is the test's first statement, which the chat declared no stop on: it is never shown as a stop. */
  readonly isTestEntry: boolean
  consumed: boolean
  removed: boolean
}

/** Whether a stop still waits for its first pause. Called for the stops a pause names. */
function isAwaited({ consumed, removed }: OwnedRustStopBinding): boolean {
  return !consumed && !removed
}

/** A pause as the adapter numbered it: the only thing Codebook's `continue` names, so the adapter can refuse it once that pause is over. */
type ArrivedRustPause = {
  readonly threadId: DebugThreadId
  readonly generation: number
}

/** The adapter's notice of a pause. */
type PausedNotice = Extract<LldbGateNotice, { kind: 'paused' }>

/** What the refusal of an unbound stop adds for a package's test, whose own lines are mostly such macros: the code there is the macro's, with none of the test's variables. */
const MACRO_LINE_HINT =
  ' A line that begins with a macro, such as `#expect(…)`, holds no statement of its own: take the line before it, or a line of the code it calls.'

/** Why a pause on more than one thread at once is the learner's. */
const SHARED_STOP_REASON =
  "The test stopped on more than one thread at once; the pause is the learner's, and Codebook does not resume it."

/** Why a pause at a stop Codebook already captured is the learner's when they moved the program there themselves. */
const LEARNERS_MOVE_REASON =
  "The learner's own step or Debug Console command ended here; the pause is theirs, and Codebook does not resume it."

/** Why a declared stop's pause becomes the learner's after a Debug Console command ran at it. */
const DEBUG_CONSOLE_TAKES_PAUSE =
  "A command ran in the Debug Console at this pause and may have moved the test; the pause is the learner's now, and Codebook does not resume it."

/** A pause at a declared stop: Codebook may resume it, and only while its {@link ArrivedRustPause} is the debugger's current pause. */
type DeclaredRustPause = {
  identity: PauseIdentity
  stopIndex: StopIndex
  arrived: ArrivedRustPause
}

/** A pause the learner holds (their step or breakpoint, a signal); Codebook never resumes it. */
type LearnerRustPause = { identity: PauseIdentity; stopIndex?: undefined }

/** One pause as its handler follows it: the session, the run, the identity the run reads, the adapter's numbering of the pause, and the debugger's `pauseGeneration` the handler took. */
type RustPauseHandling = {
  readonly claimed: ClaimedLldbLaunch
  readonly input: RustLldbLaunchInput
  readonly identity: PauseIdentity
  readonly arrived: ArrivedRustPause
  readonly generation: number
}

/** Whose pause a debugger stop is: a declared stop reached for the first time, a captured stop's leftover breakpoint, or the learner's. */
type RustStopAttribution =
  | { kind: 'declared'; binding: OwnedRustStopBinding }
  | { kind: 'stale'; binding: OwnedRustStopBinding }
  | { kind: 'learner'; reason: string }

/**
 * Gives the breakpoint Codebook adds on the test's first statement, as a stop after the declared ones; it is never shown as one.
 * Called by {@link VscodeRustLldbDebugger.placeOwnedBreakpoints}.
 * @param input - The launch's stops and its test entry.
 * @returns The stop; `undefined` without a test entry, or when a declared stop already stands on that line.
 * @example hiddenTestEntryOf({ stops: [stop], testEntry })?.index // => 1
 */
function hiddenTestEntryOf({
  stops,
  testEntry,
}: Pick<RustLldbLaunchInput, 'stops' | 'testEntry'>):
  (CheckedRustStop & Pick<LldbGateStop, 'lastLine'>) | undefined {
  if (
    !testEntry ||
    stops.some(
      (stop) =>
        stop.realPath === testEntry.realPath && stop.line === testEntry.line,
    )
  )
    return undefined
  return { ...testEntry, index: stops.length, column: 1, inspections: [] }
}

/**
 * Tells whether a continuation names the current pause: same generation, session and thread.
 * Called by {@link VscodeRustLldbDebugger.continuablePause}.
 * @param current - The pause the debugger holds now.
 * @param requested - The pause identity the continuation names.
 * @returns `true` only when all three fields are equal.
 * @example isSamePause({ sessionId: 's', threadId: 1, generation: 2 }, { sessionId: 's', threadId: 1, generation: 1 }) // => false
 */
function isSamePause(
  current: PauseIdentity,
  requested: PauseIdentity,
): boolean {
  return (
    current.generation === requested.generation &&
    current.sessionId === requested.sessionId &&
    current.threadId === requested.threadId
  )
}

/**
 * The refusal of a continuation whose pause ended while it waited (a resume in the editor, a newer pause, the run's end).
 * Thrown by {@link VscodeRustLldbDebugger.continuePause} after the pause queue's wait and when its sender found the pause over.
 * @param profile - The run's profile, which names the language.
 * @returns `STALE_PAUSE`.
 * @example stalePauseError('rust-test').code // => 'STALE_PAUSE'
 */
function stalePauseError(profile: LldbRunProfile | undefined): StudyError {
  return new StudyError(
    'STALE_PAUSE',
    `That ${lldbRunWordsOf(profile).language} pause ended before continuation began.`,
  )
}

/** What a declared stop's reads gave: the facts, the required inspections not read, when the debugger did not answer a read in time why none of the stop's values were recorded, and, while a history records the run, the answers kept for its replay snapshot. */
type RustFrameFacts = Awaited<ReturnType<typeof inspectRustVariables>> &
  Pick<RustTestCapture, 'factsNotSet' | 'unavailableReason' | 'dataSet'> & {
    kept?: Pick<RustStopReads, 'locals' | 'opened' | 'cut'>
    /** The snapshot a language's own reader built, in place of {@link RustFrameFacts.kept}. */
    replaySnapshot?: ReplayDebugSnapshot
  }

/** A pause's top frame matched to a declared stop, with the stack the same `stackTrace` answered. */
type AttributedRustFrame = {
  top: DebugProtocol.StackFrame
  stack: Pick<RustStopReads, 'frames' | 'moreFrames'>
}

/** Which read of a declared stop's values ran out of time: the frame's `scopes` or its Locals list (`timeout`), or a declared value's read after the Locals list answered (`value-timeout`). */
type RustReadTimeout = Extract<RustLocalsNotListed, 'timeout' | 'value-timeout'>

/**
 * Finds the frame's Locals scope by its name, as `lldb-dap` names it (`Locals`).
 * Called by {@link keptLocalsReads} and {@link timedOutReadOf}.
 * @param scopes - The frame's scopes as the debugger answered them.
 * @returns The Locals scope, or `undefined` when the debugger listed none.
 * @example findLocalsScope([{ name: 'Locals', variablesReference: 1, expensive: false }])?.variablesReference // => 1
 */
function findLocalsScope(
  scopes: readonly DebugProtocol.Scope[],
): DebugProtocol.Scope | undefined {
  return scopes.find((scope) => scope.name.trim().toLowerCase() === 'locals')
}

/**
 * Says which read of a declared stop ran out of time, from what the reads answered before it: a Locals list that answered means the walk was reading a declared value, else the Locals were not listed.
 * Called by {@link VscodeRustLldbDebugger.readRustFrameFacts} for a {@link WaitTimeoutError} of its `scopes` read or of the declared paths' walk.
 * @param scopes - The frame's scopes; empty when the `scopes` read itself timed out.
 * @param answers - Every `variables` answer of the walk, by reference.
 * @returns `value-timeout` once the Locals list answered, else `timeout`.
 * @example timedOutReadOf([{ name: 'Locals', variablesReference: 1, expensive: false }], new Map([[1, locals]])) // => 'value-timeout'
 */
function timedOutReadOf(
  scopes: readonly DebugProtocol.Scope[],
  answers: ReadonlyMap<number, DebugProtocol.Variable[]>,
): RustReadTimeout {
  const locals = findLocalsScope(scopes)
  return locals !== undefined && answers.has(locals.variablesReference)
    ? 'value-timeout'
    : 'timeout'
}

/** Thrown by {@link createScopedVariablesReader} when the adapter gate refused a top-level scope `variables` read because another stack frame was selected before it reached `lldb-dap`. */
class ScopeFrameChangedError extends Error {
  constructor() {
    super('Another stack frame was selected while reading this stop.')
    this.name = 'ScopeFrameChangedError'
  }
}

/**
 * Lists the Locals scope for the replay alone, where the declared paths' walk did not list it (a stop that declares no value): whatever the list fails with stays in the snapshot as a fixed reason word, so this request never changes the live result.
 * Called by {@link keptLocalsReads}.
 * @param reference - The Locals scope's reference.
 * @param requestVariables - Lists one reference, under the reads' own bound and signal.
 * @returns The list, or `timeout` when it did not answer in time, `frame-changed` when another frame was selected first, and `refused` for any other failure (an error answer, the pause's end).
 * @example await replayLocalsOf(1, request) // => { listed: [...] }
 */
function replayLocalsOf(
  reference: number,
  requestVariables: (reference: number) => Promise<DebugProtocol.Variable[]>,
): Promise<RustStopReads['locals']> {
  return requestVariables(reference).then(
    (listed): RustStopReads['locals'] => ({ listed }),
    (error: unknown): RustStopReads['locals'] => ({
      notListed:
        error instanceof WaitTimeoutError
          ? 'timeout'
          : error instanceof ScopeFrameChangedError
            ? 'frame-changed'
            : 'refused',
    }),
  )
}

/**
 * Keeps the stack a declared stop's one `stackTrace` answered, for its replay snapshot: at most {@link RUST_REPLAY_DEBUG_MAX_FRAMES} frames, and whether the debugger reported more below them.
 * Called by {@link VscodeRustLldbDebugger.readMatchingTopFrame}.
 * @param body - The `stackTrace` answer.
 * @param levels - The levels the request asked for.
 * @returns The frames and whether more lie below; a full page without `totalFrames` counts as more.
 * @example keptStackOf({ stackFrames: [top, caller], totalFrames: 2 }, 16) // => { frames: [top, caller], moreFrames: false }
 */
function keptStackOf(
  body: DebugProtocol.StackTraceResponse['body'] | undefined,
  levels: number,
): AttributedRustFrame['stack'] {
  const listed = body?.stackFrames ?? []
  const frames = listed.slice(0, RUST_REPLAY_DEBUG_MAX_FRAMES)
  // `lldb-dap` counts the frames below a page in `totalFrames`; without it a full page may have more below.
  const total =
    body?.totalFrames ??
    (listed.length < levels ? listed.length : Number.POSITIVE_INFINITY)
  return { frames, moreFrames: total > frames.length }
}

/**
 * Keeps what a declared stop's facts read answered, for its replay snapshot: the Locals scope's list (asked for here only when the declared paths' walk did not list it, as at a stop that declares no value, through {@link replayLocalsOf}) and the children the walk opened.
 * Called by {@link VscodeRustLldbDebugger.readRustFrameFacts} while a history records the run, after the walk; nothing is asked twice.
 * @param scopes - The frame's scopes as the debugger answered them.
 * @param answers - Every `variables` answer of the walk, by reference.
 * @param requestVariables - Lists one reference, under the reads' own bound and signal.
 * @returns The Locals list, or why it is not listed (`no-locals-scope`, or the replay-only list's `timeout` or `refused`), and the opened children (a scope's own list is not among them). It never rejects: the replay-only list cannot change the live result.
 * @example await keptLocalsReads([{ name: 'Locals', variablesReference: 1, expensive: false }], answers, request) // => { locals: { listed: [...] }, opened: Map {} }
 */
async function keptLocalsReads(
  scopes: readonly DebugProtocol.Scope[],
  answers: ReadonlyMap<number, DebugProtocol.Variable[]>,
  requestVariables: (reference: number) => Promise<DebugProtocol.Variable[]>,
): Promise<Pick<RustStopReads, 'locals' | 'opened'>> {
  const scopeReferences = new Set(
    scopes.map((scope) => scope.variablesReference),
  )
  const opened = new Map(
    [...answers].filter(([reference]) => !scopeReferences.has(reference)),
  )
  const localsScope = findLocalsScope(scopes)
  if (!localsScope) return { locals: { notListed: 'no-locals-scope' }, opened }
  const reference = localsScope.variablesReference
  // The walk lists the Locals scope first at a stop with declared values; its answer is kept then, never asked for again.
  const walked = answers.get(reference)
  if (walked !== undefined) return { locals: { listed: walked }, opened }
  if (reference <= 0) return { locals: { listed: [] }, opened }
  return { locals: await replayLocalsOf(reference, requestVariables), opened }
}

/**
 * Gives the facts of a declared stop whose `scopes` or `variables` read the debugger did not answer in time: no value at all (a fact read before the timeout is dropped too, so the capture never mixes values with a reason that none were read), every required inspection unavailable, the reason the chat reads, and the snapshot's Locals as not listed for that reason.
 * Called by {@link VscodeRustLldbDebugger.readRustFrameFacts} for a {@link WaitTimeoutError} of a read its declared values need; the run goes on at the stop.
 * @param inspections - The stop's declared inspections.
 * @param timeoutMs - The bound each read had.
 * @param timedOut - Which read ran out of time ({@link timedOutReadOf}): the Locals list, or a declared value's read after it.
 * @returns The facts with their reason.
 * @example
 * valuesNotReadInTime([{ path: 'typo', mode: 'value', required: true }], 20_000, 'timeout').unavailableReason // => 'The debugger did not answer a read of this stop's variables within 20 s, …'
 * valuesNotReadInTime([{ path: 'typo', mode: 'value', required: true }], 20_000, 'value-timeout').unavailableReason // => 'The debugger listed this stop's locals but did not answer the read of a declared value within 20 s, …'
 */
function valuesNotReadInTime(
  inspections: CheckedRustStop['inspections'],
  timeoutMs: number,
  timedOut: RustReadTimeout,
): RustFrameFacts {
  const seconds = timeoutMs / MILLISECONDS_PER_SECOND
  const unanswered =
    timedOut === 'timeout'
      ? `did not answer a read of this stop's variables within ${seconds} s`
      : `listed this stop's locals but did not answer the read of a declared value within ${seconds} s`
  return {
    facts: [],
    unavailable: inspections
      .filter((inspection) => inspection.required)
      .map((inspection) => `${inspection.mode}:${inspection.path}`),
    unavailableReason: `The debugger ${unanswered}, so Codebook recorded none of its values; the editor's Variables view may still show them once the debugger answers.`,
    kept: { locals: { notListed: timedOut }, opened: new Map() },
  }
}

/**
 * Gives the facts of a declared stop whose top-level scope read was skipped because another stack frame was selected before the read reached `lldb-dap`: no value at all (any earlier scope read is dropped too), every required inspection unavailable, the fixed reason the chat reads, and the snapshot's Locals as `frame-changed`.
 * Called by {@link VscodeRustLldbDebugger.readRustFrameFacts} on {@link ScopeFrameChangedError}; the run stays paused at the stop cleanly.
 * @param inspections - The stop's declared inspections.
 * @returns The facts with their fixed reason.
 * @example valuesNotFromStopFrame([{ path: 'typo', mode: 'value', required: true }]).unavailableReason // => "Another stack frame was selected while reading this stop's locals, so Codebook recorded none of its values."
 */
function valuesNotFromStopFrame(
  inspections: CheckedRustStop['inspections'],
): RustFrameFacts {
  return {
    facts: [],
    unavailable: inspections
      .filter((inspection) => inspection.required)
      .map((inspection) => `${inspection.mode}:${inspection.path}`),
    unavailableReason:
      "Another stack frame was selected while reading this stop's locals, so Codebook recorded none of its values.",
    kept: { locals: { notListed: 'frame-changed' }, opened: new Map() },
  }
}

/**
 * Builds the `variables` requester used during one declared stop's inspection: top-level scope references are tagged with {@link CODEBOOK_SCOPE_FRAME_ARGUMENT} so {@link LldbSessionGate} verifies the stopped frame still owns `lldb-dap`'s shared scope slots before forwarding, while child variable references pass untouched.
 * Called by {@link VscodeRustLldbDebugger.readRustFrameFacts}.
 * @param options - The owned session, pause generation, stopped frame id, scope references, read helper, answer cache, and read-id allocator.
 * @returns A `variables` requester (its `count` asks for a collection's first elements) that caches each verified answer and throws {@link ScopeFrameChangedError} when the gate refused a top-level scope read for a frame change.
 */
function createScopedVariablesReader(options: {
  claimed: ClaimedLldbLaunch
  generation: number
  frameId: DebugFrameId
  scopeReferences: ReadonlySet<number>
  allocateReadId: () => number
  read: (
    command: string,
    args: unknown,
    description: string,
  ) => Promise<unknown>
  answers: Map<number, DebugProtocol.Variable[]>
}): (
  variablesReference: number,
  count?: number,
) => Promise<DebugProtocol.Variable[]> {
  /** Tags the read of a scope with the frame it belongs to; a value's own reference needs no tag. */
  const argumentsOf = (
    variablesReference: number,
    readId: number | undefined,
    count: number | undefined,
  ): object => {
    if (readId !== undefined)
      return {
        variablesReference,
        [CODEBOOK_SCOPE_FRAME_ARGUMENT]: {
          generation: options.generation,
          frameId: options.frameId,
          readId,
        },
      }
    return {
      variablesReference,
      ...(count === undefined ? {} : { start: 0, count }),
    }
  }
  return async (variablesReference, count) => {
    const readId = options.scopeReferences.has(variablesReference)
      ? options.allocateReadId()
      : undefined
    try {
      const response = (await options.read(
        'variables',
        argumentsOf(variablesReference, readId, count),
        'Rust debugger variables',
      )) as DebugProtocol.VariablesResponse['body']
      const variables = Array.isArray(response?.variables)
        ? response.variables
        : []
      options.answers.set(variablesReference, variables)
      return variables
    } catch (error) {
      if (
        readId !== undefined &&
        options.claimed.wasScopeReadFrameChanged(options.generation, readId)
      )
        throw new ScopeFrameChangedError()
      throw error
    }
  }
}

/**
 * Builds the capture of a declared stop from its verified top frame and the facts read there; a column the adapter did not give reads 1.
 * Called by {@link VscodeRustLldbDebugger.publishInspectedStop} once the pause is still current.
 * @param stop - The declared stop the pause reached.
 * @param top - The top stack frame, already matched to the stop's file and line.
 * @param inspected - The facts read, the required inspections that could not be read, and why no value was read, if the debugger did not answer in time.
 * @param replaySnapshot - The stop's replay snapshot, while a history records the run and one could be built.
 * @returns The capture, its frame name redacted and its time now.
 * @example declaredStopCapture(stop, { id: 1, name: 'nearest_label', line: 12, column: 0 }, { facts: [], unavailable: [] }, undefined).source.column // => 1
 */
function declaredStopCapture(
  stop: CheckedRustStop,
  top: DebugProtocol.StackFrame,
  inspected: RustFrameFacts,
  replaySnapshot: ReplayDebugSnapshot | undefined,
): RustTestCapture {
  const column = top.column > 0 ? top.column : 1
  const sourceInfo = {
    // The cited spelling, which the history's header and source entries use too; the real path only attributed the frame.
    path: stop.citedPath,
    hash: stop.hash,
    line: top.line,
    column,
  }
  const frameInfo = {
    name: redactSecretText(top.name),
    line: top.line,
    column,
  }
  return {
    stopIndex: stop.index,
    source: sourceInfo,
    frame: frameInfo,
    // The replay's debugger state knows the neighbours of an inspected value, which can name it a secret; a run without a history keeps no such state.
    facts: replaySnapshot
      ? maskInspections(inspected.facts, maskedStateOf(replaySnapshot))
      : inspected.facts,
    unavailableFacts: inspected.unavailable,
    ...(inspected.factsNotSet ? { factsNotSet: inspected.factsNotSet } : {}),
    ...(inspected.unavailableReason === undefined
      ? {}
      : { unavailableReason: inspected.unavailableReason }),
    ...(inspected.dataSet === undefined ? {} : { dataSet: inspected.dataSet }),
    capturedAtMs: Date.now(),
    ...(replaySnapshot ? { replaySnapshot } : {}),
  }
}

/**
 * Turns what failed while a declared stop was inspected into the run's error: a {@link StudyError} as it is, anything else as `RUST_TEST_FAILED` with `reason: 'pause-failed'`.
 * Called by {@link VscodeRustLldbDebugger.inspectAndPublishDeclaredStop}.
 * @param error - What the inspection threw.
 * @param profile - The run's profile, which names the language and the error code.
 * @returns The error the run fails with.
 * @example rustInspectionFailure(new Error('scopes refused')).message // => 'Failed to inspect Rust stop: scopes refused'
 */
function rustInspectionFailure(
  error: unknown,
  profile?: LldbRunProfile,
): StudyError {
  const { failureCode, language } = lldbRunWordsOf(profile)
  return error instanceof StudyError
    ? error
    : new StudyError(
        failureCode,
        `Failed to inspect ${language} stop: ${error instanceof Error ? error.message : String(error)}`,
        undefined,
        undefined,
        error,
        { reason: 'pause-failed' },
      )
}

/**
 * The failure of a launch whose binary is no longer the file Codebook checked when the adapter would let it start: another build wrote it, or it cannot be read. Codebook withheld `configurationDone`, so it did not let it start; whether `lldb-dap` already created the process is not known, and the stop's evidence keeps it in doubt.
 * Called by {@link VscodeRustLldbDebugger.followGateNotice} for the gate's `binary-changed` notice.
 * @param profile - The run's profile; a Bash run built nothing before, and its debugger's process is the script itself, so nothing ran.
 * @returns The profile's failure, such as `RUST_TEST_FAILED`, with `reason: 'binary-changed'`.
 * @example binaryChangedError().details // => { reason: 'binary-changed' }
 */
function binaryChangedError(profile?: LldbRunProfile): StudyError {
  const { failureCode, program, subject, changeHint, isProgramItself } =
    lldbRunWordsOf(profile)
  return new StudyError(
    failureCode,
    `Codebook could not confirm that the ${program} is still the one it checked (${changeHint}), so it did not let the ${subject} start. Start the run again.`,
    undefined,
    undefined,
    undefined,
    {
      reason: 'binary-changed',
      ...(isProgramItself ? { sideEffects: 'none' } : {}),
    },
  )
}

/**
 * Gives the reason `lldb-dap` gave in an error answer: the message of the answer's error body, else its short message.
 * Called by {@link VscodeRustLldbDebugger.recordLaunchAnswer} for a refused `launch`.
 * @param response - The error answer.
 * @returns The reason as `lldb-dap` wrote it, private paths not yet hidden.
 * @example launchRefusalReason({ seq: 3, type: 'response', request_seq: 2, command: 'launch', success: false, message: 'error', body: { error: { id: 1, format: 'unable to find executable' } } }) // => 'unable to find executable'
 */
function launchRefusalReason(response: DebugProtocol.Response): string {
  const body = response.body as DebugProtocol.ErrorResponse['body'] | undefined
  // An empty text names nothing, so the next one is taken.
  return body?.error?.format || response.message || 'it gave no reason'
}

/**
 * Turns a `continue` that failed into the run's failure: a refusal says the debugger did not resume the test, an acknowledgement that never came says the test's state is unknown.
 * Called by {@link VscodeRustLldbDebugger.failContinue}.
 * @param error - What the request failed with; a {@link WaitTimeoutError} means nothing settled it within the bound, `undefined` that `lldb-dap` answered it with an error.
 * @param refusal - The sentence for a refusal.
 * @param ackTimeoutMs - The bound the acknowledgement had.
 * @returns `RUST_TEST_FAILED` with `reason: 'pause-failed'`.
 * @example continueFailure(new WaitTimeoutError('Timed out waiting for Rust debugger continue'), refusal, 10_000).message // => 'The debugger did not confirm within 10 s that it resumed the test, so whether the test is running is unknown. Codebook is ending what is left of the run; start the run again.'
 */
function continueFailure(
  error: unknown,
  refusal: string,
  ackTimeoutMs: number,
  profile?: LldbRunProfile,
): StudyError {
  const { failureCode, subject } = lldbRunWordsOf(profile)
  const message =
    error instanceof WaitTimeoutError
      ? `The debugger did not confirm within ${ackTimeoutMs / MILLISECONDS_PER_SECOND} s that it resumed the ${subject}, so whether the ${subject} is running is unknown. Codebook is ending what is left of the run; start the run again.`
      : refusal
  return new StudyError(failureCode, message, undefined, undefined, error, {
    reason: 'pause-failed',
  })
}

/** Waits for `promise` up to `timeoutMs` or `signal` abort, cleaning up timers and listeners cleanly. */
function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
  timeoutMessage: string,
  code: LldbRunFailureCode = 'RUST_TEST_FAILED',
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error('Aborted'))
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('Aborted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      reject(
        new StudyError(code, timeoutMessage, undefined, undefined, undefined, {
          reason: 'launch-timeout',
        }),
      )
    }, timeoutMs)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

/**
 * Builds a debugger stop's answer from its two facts: whether `lldb-dap`'s own group is gone, and what the DAP stream told about the test process.
 * Called by {@link VscodeRustLldbDebugger.performStop} after the graceful disconnect and the signals to `lldb-dap`'s group.
 * @param adapterPid - The `lldb-dap` Codebook spawned; its id names its process group.
 * @param isAdapterGone - Whether `lldb-dap`'s group is known to be gone.
 * @param target - What the stream told about the test process.
 * @param testBinary - The test binary's path, named when the test's end is not confirmed.
 * @returns
 * - `lldb-dap`'s group not gone: unconfirmed, the group named in `remainingProcesses` (a later stop signals it again)
 * - the group gone and no test launched, or its exit reported with nothing in doubt: confirmed
 * - the group gone otherwise: unconfirmed, the test binary named in `unconfirmableProcesses`
 * @example debuggerStopOf(4100, true, { target: 'exited', isInDoubt: false }, '/repo/target/debug/deps/t') // => { cleanupConfirmed: true, remainingProcesses: [] }
 */
function debuggerStopOf(
  adapterPid: number | undefined,
  isAdapterGone: boolean,
  target: RustTargetEvidence,
  targetBinary: string,
  profile?: LldbRunProfile,
): RustDebuggerStop {
  const { program, subject, debuggerProcess, isProgramItself } =
    lldbRunWordsOf(profile)
  if (!isAdapterGone)
    return {
      cleanupConfirmed: false,
      remainingProcesses: [
        `${debuggerProcess} (process group ${adapterPid ?? 'unknown'}) may still be running`,
      ],
    }
  // No target was launched, or its exit was reported, and nothing in the stream puts that in doubt.
  const hasTargetEnded =
    isProgramItself || (target.target !== 'launched' && !target.isInDoubt)
  if (hasTargetEnded) return { cleanupConfirmed: true, remainingProcesses: [] }
  return {
    cleanupConfirmed: false,
    remainingProcesses: [],
    unconfirmableProcesses: [
      `the ${program} ${basename(targetBinary)} may still be running: the debugger did not confirm the ${subject}'s exit; look for ${targetBinary}`,
    ],
  }
}

/**
 * Drives Codebook's built-in `codebook-lldb` debug session for one `rust-test` run with explicit pause ownership, macro multi-location stop disarming, and bounded process-group teardown.
 *
 * Why it exists: Rust binaries carry canonical DWARF paths and macro multi-location breakpoints (`1.1`, `1.2`) that double-stop unless the reached owned breakpoint is removed and acknowledged before `continue`, while learner breakpoints on the same line must never be hijacked or removed.
 * Called by {@link OwnedRustTestRun}.
 *
 * @example
 * ```ts
 * const dbg = new VscodeRustLldbDebugger(adapterHost, vscode)
 * await dbg.launch(launchInput, signal)
 * ```
 */
export class VscodeRustLldbDebugger implements RustTestDebugger {
  private registration?: RegisteredLldbLaunch
  private claimed?: ClaimedLldbLaunch
  private launchInput?: RustLldbLaunchInput
  private bindings: OwnedRustStopBinding[] = []
  private readonly ownedBreakpointSet = new Set<vscode.Breakpoint>()
  private terminateListener?: vscode.Disposable
  private readonly disposables: vscode.Disposable[] = []
  /** Disarms waiting, per stop index, for the adapter's word that the stop's breakpoint is gone from `lldb-dap`. */
  private readonly disarmWaiters = new Map<number, Array<() => void>>()
  /** Codebook's `continue` requests still waited for, by request id; the adapter refuses one that is not here any more. */
  private readonly continueSettlements = new Map<
    number,
    (outcome: CodebookContinueOutcome) => void
  >()
  private continueRequestCount = 0
  private scopeReadCount = 0
  private pauseGeneration = 0
  /** The current pause the run reads: at a declared stop, or the learner's. */
  private activePause?: DeclaredRustPause | LearnerRustPause
  /** Settles when the test was released to run (every stop bound) or the launch failed before that. */
  private release?: {
    readonly promise: Promise<void>
    resolve(): void
    reject(error: unknown): void
  }
  private activeCaptureAbort?: AbortController
  private pauseQueue: Promise<void> = Promise.resolve()
  private terminal = false
  /** Whether the test was released to run (every stop bound, `configurationDone` let through). */
  private released = false
  /** The stop under way, or the one whose result no later stop can change; callers share it. */
  private stopping?: Promise<RustDebuggerStop>
  /** The earliest end of a stop's budget on the monotonic clock (`performance.now()`). Once it passed, the editor's disposal of the adapter sends no signal for the rest of the session ({@link ExpectedLldbLaunch.isStopBudgetSpent}): that disposal follows a stop's `disconnect` and names no stop, so a later stop's budget never frees it; each stop signals within its own budget. */
  private earliestStopDeadline = Number.POSITIVE_INFINITY
  private readonly canonicalizePath: (
    target: string,
  ) => Promise<string | undefined>
  private readonly launchTimeoutMs: number
  private readonly continueAckTimeoutMs: number
  private readonly busyContinueAckTimeoutMs: number
  /** How many reads of a stop `lldb-dap` has not answered yet; a `continue` waits behind them ({@link continueBoundMs}). */
  private unansweredReads = 0
  private readonly inspectionTimeoutMs: number

  constructor(
    private readonly adapterHost: LldbDebugAdapterHost,
    private readonly editor: RustLldbEditorApi = vscode,
    dependencies: RustLldbDebuggerDependencies = {},
  ) {
    this.canonicalizePath = dependencies.canonicalizePath ?? strictRealpath
    this.launchTimeoutMs =
      dependencies.launchTimeoutMs ?? RUST_TEST_LAUNCH_TIMEOUT_MS
    this.continueAckTimeoutMs =
      dependencies.continueAckTimeoutMs ?? RUST_LLDB_CONTINUE_ACK_TIMEOUT_MS
    this.busyContinueAckTimeoutMs =
      dependencies.busyContinueAckTimeoutMs ?? LLDB_BUSY_CONTINUE_ACK_TIMEOUT_MS
    this.inspectionTimeoutMs =
      dependencies.inspectionTimeoutMs ?? RUST_LLDB_INSPECTION_TIMEOUT_MS
  }

  /** Registers the sealed `codebook-lldb` launch of one profile's run. */
  private registerSealedLaunch(
    input: RustLldbLaunchInput,
    profile: LldbRunProfile,
  ): RegisteredLldbLaunch {
    const { failureCode, subject, sessionNamePrefix } = lldbRunWordsOf(profile)
    const testScope = this.testScopeOf(input)
    const launchArgs =
      input.args ??
      (input.testName ? rustTestHarnessArguments(input.testName) : [])
    return this.adapterHost.registerLaunch({
      runProfile: profile,
      workspace: input.workspace,
      sessionName: `${sessionNamePrefix}${input.runId}`,
      lldbDapExecutable: input.lldbDapExecutable,
      ...(input.ownDebugger ? { ownDebugger: input.ownDebugger } : {}),
      program: input.executable,
      ...(input.executableIdentity
        ? { programIdentity: input.executableIdentity }
        : {}),
      args: launchArgs,
      cwd: input.cwd,
      ...(input.cwdIdentity ? { cwdIdentity: input.cwdIdentity } : {}),
      env: { ...input.environment },
      adapterEnv: { ...input.adapterEnvironment },
      initCommands: [...input.initCommands],
      declaredStops: this.bindings.map((binding) => binding.stop),
      ...(testScope ? { testScope } : {}),
      ...(input.testBundle ? { testBundle: input.testBundle } : {}),
      ...(input.readableValue ? { readableValue: input.readableValue } : {}),
      onGateNotice: (notice) => this.handleGateNotice(notice),
      isCodebookContinueLive: (requestId) =>
        !this.terminal && this.continueSettlements.has(requestId),
      isStopAdmitted: () => this.terminal,
      isStopBudgetSpent: () => performance.now() >= this.earliestStopDeadline,
      onDapEvent: (event) => this.handleDapEvent(event),
      onDapResponse: (response) => this.handleDapResponse(response),
      ...(input.sanitizeEditorOutput
        ? { sanitizeEditorOutput: input.sanitizeEditorOutput }
        : {}),
      onAdapterExit: () => this.finishIfUnfinished(),
      onProtocolFailure: (reason) =>
        this.failTerminally(
          new StudyError(
            failureCode,
            `The debugger's message stream broke (${reason}), so Codebook can no longer follow the ${subject}. Start the run again.`,
            undefined,
            undefined,
            undefined,
            { reason: 'pause-failed' },
          ),
        ),
    })
  }

  /**
   * Gives the adapter the launch's one test, when it names one: which of the placed breakpoints is its first statement, and whether the learner has a breakpoint of their own on a stop's line.
   * Called by {@link VscodeRustLldbDebugger.registerSealedLaunch} once the breakpoints are placed.
   * @param input - The launch.
   * @returns The scope, or `undefined` for a launch without a test entry.
   */
  private testScopeOf(
    input: RustLldbLaunchInput,
  ): ExpectedLldbLaunch['testScope'] {
    const { testEntry } = input
    const entry =
      testEntry &&
      this.bindings.find(
        ({ stop }) =>
          stop.realPath === testEntry.realPath && stop.line === testEntry.line,
      )
    if (!entry) return undefined
    return {
      entry: { stopIndex: entry.stop.index, isHidden: entry.isTestEntry },
      onEntered: (functionName): void => {
        input.onTestEntered?.(functionName)
        // Its work is done: the editor shows the declared stops alone.
        if (entry.isTestEntry && !entry.removed) this.takeBack(entry)
      },
      onUnattributedHit: (stopIndex) => input.onUnattributedHit?.(stopIndex),
      hasLearnerBreakpoint: (stopIndex) => {
        const stop = this.bindings.find(
          (binding) => binding.stop.index === stopIndex,
        )?.stop
        return stop !== undefined && this.hasLearnerBreakpointOn(stop)
      },
    }
  }

  /** Removes one owned breakpoint from the editor. */
  private takeBack(binding: OwnedRustStopBinding): void {
    binding.removed = true
    this.editor.debug.removeBreakpoints([binding.breakpoint])
    ownedBreakpointLedger.forget([binding.breakpoint])
    this.ownedBreakpointSet.delete(binding.breakpoint)
  }

  async launch(input: RustLldbLaunchInput, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    this.launchInput = input
    const profile = input.runProfile ?? 'rust-test'
    const { failureCode, subject, debuggerName, launchHint } =
      lldbRunWordsOf(profile)
    this.placeOwnedBreakpoints(input)
    const registration = this.registerSealedLaunch(input, profile)
    this.registration = registration
    this.terminateListener = this.editor.debug.onDidTerminateDebugSession(
      (session) => {
        const active = this.claimed ?? this.registration?.getClaimed()
        if (active && session.id === active.sessionId) this.finishIfUnfinished()
      },
    )
    this.disposables.push(this.terminateListener)
    const folder = this.editor.workspace.getWorkspaceFolder(
      this.editor.Uri.file(input.workspace),
    )
    const release = this.openRelease()
    const notStarted = new StudyError(
      failureCode,
      `${debuggerName} did not start an owned debug session.`,
      undefined,
      undefined,
      undefined,
      { reason: 'launch-failed' },
    )
    try {
      // The launch is over once the target was released to run. A refused stop rejects the release, also while the editor still waits for the session to start.
      await raceWithTimeout(
        Promise.race([
          Promise.resolve(
            this.editor.debug.startDebugging(
              folder,
              {
                ...registration.configuration,
                internalConsoleOptions: 'neverOpen',
              },
              // Without this the editor saves every modified editor of the learner as the session starts; a learner's document is saved by the learner alone.
              { suppressSaveBeforeStart: true },
            ),
          ).then((didStart) =>
            didStart ? release.promise : Promise.reject(notStarted),
          ),
          release.promise,
        ]),
        this.launchTimeoutMs,
        signal,
        `${debuggerName} did not start the ${subject} within ${this.launchTimeoutMs / MILLISECONDS_PER_SECOND} s${launchHint}.`,
        failureCode,
      )
      const claimed = registration.getClaimed()
      if (!claimed) throw notStarted
      this.claimed = claimed
    } catch (error) {
      registration.revoke()
      // The session, the adapter and the process are ended by `stop()`, which the owner calls after a failed launch.
      this.markTerminal()
      if (error instanceof StudyError) throw error
      throw new StudyError(
        failureCode,
        `${debuggerName} failed to start: ${error instanceof Error ? error.message : String(error)}`,
        undefined,
        undefined,
        error,
        { reason: 'launch-failed' },
      )
    }
  }

  /** Opens the promise that settles when the test is released to run, or the launch fails before that; a rejection nobody awaits any more is not an unhandled one. */
  private openRelease(): NonNullable<VscodeRustLldbDebugger['release']> {
    let resolve = (): void => undefined
    let reject = (_error: unknown): void => undefined
    const promise = new Promise<void>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    })
    promise.catch(() => undefined)
    this.release = { promise, resolve, reject }
    return this.release
  }

  async continuePause(input: PauseIdentity): Promise<void> {
    const { pause, claimed } = this.continuablePause(input)
    // Serialize continuation behind any in-flight pause processing.
    await this.pauseQueue
    this.assertPauseStillActive(pause)
    const bindingToDisarm = this.bindings.find(
      (item) => item.stop.index === pause.stopIndex,
    )
    if (bindingToDisarm && !bindingToDisarm.removed)
      await this.disarmOwnedStop(bindingToDisarm)
    // The learner may have resumed in the editor while the disarm waited, and the test may hold a newer pause now: the adapter then refuses the request.
    const sent = await this.sendContinue(
      claimed,
      pause.arrived,
      'The debugger did not resume the test from its declared stop. Start the run again.',
    )
    if (!sent) throw stalePauseError(this.launchInput?.runProfile)
  }

  /**
   * Refuses a continuation whose pause ended while it waited for the pause queue (a resume in the editor, a newer pause, the run's end), so it never disarms a stop for a pause that is over; the wait for the disarm is checked again by {@link VscodeRustLldbDebugger.sendContinue}.
   * Called by {@link VscodeRustLldbDebugger.continuePause}.
   * @param pause - The pause the continuation began with.
   * @throws `STALE_PAUSE` when that pause is no longer the current one or the run ended.
   * @example this.assertPauseStillActive(pause) // throws after a `continued` event cleared the pause
   */
  private assertPauseStillActive(pause: DeclaredRustPause): void {
    if (this.activePause !== pause || this.terminal)
      throw stalePauseError(this.launchInput?.runProfile)
  }

  /**
   * Sends the DAP `continue` that resumes one pause: the only place Codebook resumes the test. The request names the adapter's pause, and the adapter, which sees every message in order, forwards it to `lldb-dap` only while that pause is current and Codebook's to resume ({@link LldbSessionGate}); the pause is cleared, and the run told it resumed, only once the adapter saw the test move.
   * Called by {@link VscodeRustLldbDebugger.continuePause} for a declared stop and by {@link VscodeRustLldbDebugger.passStaleStop} for a captured stop's leftover, each after its own waits.
   * @param claimed - The owned debug session.
   * @param arrived - The pause to resume, as the adapter numbered it.
   * @param refusal - What the run's failure says when the debugger refuses the request.
   * @returns `true` once the test resumed (or the session ended under the request, whose end the run reports itself); `false` when the adapter refused it because the pause was over or no longer Codebook's.
   * @throws `RUST_TEST_FAILED` (`reason: 'pause-failed'`) when the debugger refused the request, or neither answered it nor showed the test moving or ending within {@link RUST_LLDB_CONTINUE_ACK_TIMEOUT_MS}; the run has failed by then, since the test sits paused with no pause Codebook can resume, or its state is unknown.
   * @example await this.sendContinue(claimed, pause.arrived, 'The debugger did not resume the test from its declared stop. Start the run again.') // => true
   */
  private async sendContinue(
    claimed: ClaimedLldbLaunch,
    arrived: ArrivedRustPause,
    refusal: string,
  ): Promise<boolean> {
    if (this.terminal) return false
    const boundMs = this.continueBoundMs()
    let outcome: CodebookContinueOutcome
    try {
      outcome = await this.requestContinue(claimed, arrived, boundMs)
    } catch (error) {
      return this.failContinue(error, refusal, boundMs)
    }
    if (outcome === 'failed')
      return this.failContinue(undefined, refusal, boundMs)
    return outcome !== 'refused'
  }

  /** How long this `continue` may take: longer while the debugger still works on a read of the stop, which it finishes first. Called by {@link VscodeRustLldbDebugger.sendContinue}. @example this.continueBoundMs() // => 10_000 once every read was answered */
  private continueBoundMs(): number {
    return this.unansweredReads > 0
      ? this.busyContinueAckTimeoutMs
      : this.continueAckTimeoutMs
  }

  /**
   * Sends Codebook's `continue` of one pause through the editor and waits for how the adapter settled it: by `lldb-dap`'s answer, by the test moving or ending, or by its own refusal. The editor's own promise decides only for a request the adapter never saw (the session was gone); otherwise the adapter's notice comes first.
   * Called by {@link VscodeRustLldbDebugger.sendContinue}.
   * @param claimed - The owned debug session.
   * @param arrived - The pause to resume, as the adapter numbered it.
   * @param boundMs - How long it may take ({@link VscodeRustLldbDebugger.continueBoundMs}).
   * @returns The outcome.
   * @throws {@link WaitTimeoutError} when nothing settled it within `boundMs`; the request is given up then, so the adapter refuses it should it arrive later.
   * @example await this.requestContinue(claimed, { threadId: 1, generation: 3 }, 10_000) // => 'resumed'
   */
  private async requestContinue(
    claimed: ClaimedLldbLaunch,
    arrived: ArrivedRustPause,
    boundMs: number,
  ): Promise<CodebookContinueOutcome> {
    const requestId = (this.continueRequestCount += 1)
    const settled = new Promise<CodebookContinueOutcome>((resolve) => {
      this.continueSettlements.set(requestId, resolve)
    })
    const delivered = Promise.resolve(
      claimed.session.customRequest('continue', {
        threadId: arrived.threadId,
        [CODEBOOK_CONTINUE_ARGUMENT]: {
          generation: arrived.generation,
          requestId,
        },
      }),
    ).then(
      (): CodebookContinueOutcome => 'resumed',
      (): CodebookContinueOutcome => 'failed',
    )
    try {
      return await awaitResponse(
        Promise.race([settled, delivered]),
        'Rust debugger continue',
        undefined,
        boundMs,
      )
    } finally {
      this.continueSettlements.delete(requestId)
    }
  }

  /** Fails the run because Codebook's `continue` did not resume the test (refused, or unsettled within its bound), and throws that failure. */
  private failContinue(
    error: unknown,
    refusal: string,
    boundMs: number,
  ): never {
    const failure = continueFailure(
      error,
      refusal,
      boundMs,
      this.launchInput?.runProfile,
    )
    this.failTerminally(failure)
    throw failure
  }

  /**
   * Gives the declared-stop pause a continuation names, before anything is awaited; called by {@link VscodeRustLldbDebugger.continuePause}.
   * @param input - The pause identity the continuation names.
   * @returns The current pause and the owned session that holds it.
   * @throws `LEARNER_PAUSED` for a pause the learner holds; `STALE_PAUSE` once the run ended, with no pause or session, or for another pause.
   * @example this.continuablePause({ sessionId, threadId: 1, generation: 2 }).pause.stopIndex // => 0
   */
  private continuablePause(input: PauseIdentity): {
    pause: DeclaredRustPause
    claimed: ClaimedLldbLaunch
  } {
    const pause = this.activePause
    const claimed = this.claimed
    const { language } = lldbRunWordsOf(this.launchInput?.runProfile)
    if (pause && pause.stopIndex === undefined)
      throw new StudyError(
        'LEARNER_PAUSED',
        `The ${language} test is paused by the learner in the native debugger, which Codebook never resumes. Ask the learner to continue it there, then read the run.`,
      )
    if (
      this.terminal ||
      !pause ||
      !claimed ||
      !isSamePause(pause.identity, input)
    )
      throw new StudyError(
        'STALE_PAUSE',
        `That ${language} pause is no longer active; read the run resource for the current state.`,
      )
    return { pause, claimed }
  }

  async stop(deadlineMs: number): Promise<RustDebuggerStop> {
    // One cleanup at a time: a caller that arrives while it runs shares its absolute deadline, never a fresh one.
    const attempt = (this.stopping ??= this.performStop(
      performance.now() + Math.max(0, deadlineMs),
    ))
    try {
      const result = await attempt
      // A result is kept once no later stop can change it; one that left `lldb-dap`'s group alive is tried again by the next call.
      if (result.remainingProcesses.length > 0 && this.stopping === attempt)
        this.stopping = undefined
      return result
    } catch (error) {
      if (this.stopping === attempt) this.stopping = undefined
      throw error
    }
  }

  /**
   * The one cleanup of the session, shared by a failed launch, a cancellation and an explicit stop: the editor's session is asked to end gracefully (also before the test was released), then `lldb-dap`'s own process group gets SIGTERM and SIGKILL, then the test's end is judged by what the session's DAP stream told ({@link ClaimedLldbLaunch.targetEvidence}). No process Codebook did not spawn is ever signalled or read.
   * A stop that left `lldb-dap`'s group alive is unfinished and the next call signals it again; once the group is gone the DAP stream is over, so a test whose exit it did not confirm is reported in `unconfirmableProcesses` and never makes the stop unfinished.
   * The deadline is the one clock of the stop: the graceful wait, the budget `lldb-dap`'s group is signalled within, and the hold on the editor's disposal ({@link VscodeRustLldbDebugger.earliestStopDeadline}) all read it, so no signal goes out after it however the wall clock moves.
   * @param endAt - The absolute deadline (`performance.now()` time); with no budget left nothing is waited for or signalled, and the result reads unconfirmed unless `lldb-dap`'s group is already known to be gone.
   * @returns Whether cleanup is confirmed, whether `lldb-dap` may still run, and the test binary when its end is not confirmed.
   */
  private async performStop(endAt: number): Promise<RustDebuggerStop> {
    // Before the `disconnect` goes out: the editor disposes the adapter after it, possibly once the budget is spent.
    this.earliestStopDeadline = Math.min(this.earliestStopDeadline, endAt)
    this.registration?.revoke()
    this.markTerminal()
    // A launch that failed after the editor claimed its session never set `claimed`; the registration still holds the claim.
    const claimed = this.claimed ?? this.registration?.getClaimed()
    if (!claimed) {
      this.disposeListeners()
      return { cleanupConfirmed: true, remainingProcesses: [] }
    }
    await this.endSessionGracefully(claimed, endAt)
    const isAdapterGone = await claimed.terminateOwnedTree(
      Math.max(0, endAt - performance.now()),
      endAt,
    )
    this.disposeListeners()
    return debuggerStopOf(
      claimed.adapterPid,
      isAdapterGone,
      claimed.targetEvidence(),
      this.launchInput?.executable ?? 'the test binary',
      this.launchInput?.runProfile,
    )
  }

  /** Asks the editor to end the session (DAP `disconnect`, which ended the adapter, the helper and the test in every measured run) and waits for it at most half of the budget left. */
  private async endSessionGracefully(
    claimed: ClaimedLldbLaunch,
    endAt: number,
  ): Promise<void> {
    const ending = stopRunDebugSessions([claimed.session], (session) =>
      this.editor.debug.stopDebugging(session),
    ).catch(() => undefined)
    const gracefulMs = Math.floor(Math.max(0, endAt - performance.now()) / 2)
    // With no budget left the request goes out and nothing is waited for.
    if (gracefulMs === 0) return
    let gracefulTimer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      ending,
      new Promise((resolve) => {
        gracefulTimer = setTimeout(resolve, gracefulMs)
      }),
    ])
    clearTimeout(gracefulTimer)
  }

  /** Marks the run over for this debugger: no pause, no disarm waiting, no owned breakpoint left in the editor. */
  private markTerminal(): void {
    this.terminal = true
    this.clearActivePause()
    this.resolveAllDisarmWaiters()
    this.removeAllOwnedBreakpoints()
  }

  private disposeListeners(): void {
    for (const listener of this.disposables.splice(0)) listener.dispose()
    // The session is over: its stop verdicts must not outlive it in the shared ledger.
    const claimed = this.claimed ?? this.registration?.getClaimed()
    if (claimed) codebookStopLedger.forget(claimed.sessionId)
  }

  private placeOwnedBreakpoints(
    input: Pick<RustLldbLaunchInput, 'stops' | 'testEntry'>,
  ): void {
    const created: vscode.SourceBreakpoint[] = []
    const hiddenEntry = hiddenTestEntryOf(input)
    const stops = hiddenEntry ? [...input.stops, hiddenEntry] : input.stops
    this.bindings = stops.map((stop) => {
      const uri = this.editor.Uri.file(stop.realPath)
      // Bound by line: `lldb-dap` takes a column as an exact column of the line table, and a statement's first instruction seldom sits on the column a citation names (E1, Cycle 0176: `let d = f(x)` cited at column 9 has its code at column 29 and stayed unverified).
      const location = new this.editor.Location(
        uri,
        new this.editor.Position(stop.line - 1, 0),
      )
      const breakpoint = new this.editor.SourceBreakpoint(location, true)
      this.ownedBreakpointSet.add(breakpoint)
      created.push(breakpoint)
      return {
        stop,
        breakpoint,
        isTestEntry: stop === hiddenEntry,
        consumed: false,
        removed: false,
      }
    })
    if (created.length === 0) return
    ownedBreakpointLedger.remember(created)
    this.editor.debug.addBreakpoints(created)
  }

  /** The adapter let `configurationDone` through with every declared stop bound: the test runs, and the launch is over. */
  private releaseTest(): void {
    this.released = true
    this.release?.resolve()
  }

  /**
   * Fails the run because the adapter refused to start the test: a declared stop was not bound in its own file on its own line when the editor had sent every breakpoint and every answer was in. A line the binary holds no code for (no debug information, a comment, code compiled out), or one that a breakpoint of the learner's holds, would let the test run to its end with no pause.
   * Called for the adapter's `unbound` notice; the adapter answered the editor's `configurationDone` with an error, so the test never ran.
   * @param unbound - The stops that did not bind, each with the line it bound on in its own file, if any.
   * @example this.refuseUnboundStops([{ index: 0 }]) // the run fails breakpoint-unbound naming stop 0
   */
  private refuseUnboundStops(unbound: readonly UnboundLldbStop[]): void {
    const stops = unbound.flatMap(({ index, boundLine }) => {
      const binding = this.bindings.find(
        (candidate) => candidate.stop.index === index,
      )
      return binding ? [{ ...binding, boundLine }] : []
    })
    const described = stops
      .map(({ stop, isTestEntry, boundLine }) => {
        const name = isTestEntry ? 'testLine' : `stop ${stop.index}`
        const place = `${name} (${stop.citedPath}:${stop.line})`
        return boundLine === undefined
          ? `${place} did not bind`
          : `${place} bound on line ${boundLine} instead`
      })
      .join('; ')
    const words = lldbRunWordsOf(this.launchInput?.runProfile)
    const { failureCode, subject, unboundSideEffects } = words
    const takenPlaces = stops
      .filter(({ stop }) => this.isLineHeldByLearner(stop))
      .map(({ stop }) => `${stop.citedPath}:${stop.line}`)
    this.failTerminally(
      new StudyError(
        failureCode,
        `A declared stop did not bind before the ${subject} started: ${described}. ${whyStopsUnbound(words, takenPlaces)}${this.launchInput?.testBundle ? MACRO_LINE_HINT : ''}`,
        undefined,
        undefined,
        undefined,
        {
          reason: 'breakpoint-unbound',
          sideEffects: unboundSideEffects,
          stops: stops.map(({ stop, isTestEntry, boundLine }) => ({
            ...(isTestEntry ? { testLine: true } : { index: stop.index }),
            path: stop.citedPath,
            line: stop.line,
            ...(boundLine === undefined ? {} : { boundLine }),
          })),
        },
      ),
    )
  }

  private removeAllOwnedBreakpoints(): void {
    const active = this.bindings
      .filter((item) => !item.removed)
      .map((item) => {
        item.removed = true
        return item.breakpoint
      })
    if (active.length > 0) this.editor.debug.removeBreakpoints(active)
    ownedBreakpointLedger.forget(active)
    this.ownedBreakpointSet.clear()
  }

  /** Removes only one reached owned breakpoint and awaits the adapter's word that `lldb-dap` acknowledged its removal (a successful `setBreakpoints` answer without it), so Rust macro expansions never double-stop. */
  private async disarmOwnedStop(binding: OwnedRustStopBinding): Promise<void> {
    // The learner's own breakpoint is to pause there from now on, or Codebook's is gone already: no answer would ever tell of a removal.
    if (this.keepsStopLines && !this.isAloneOnLine(binding)) {
      this.takeBack(binding)
      return
    }
    const key = binding.stop.index
    let resolveAck = (): void => undefined
    const acked = new Promise<void>((resolve) => {
      resolveAck = resolve
      const list = this.disarmWaiters.get(key) ?? []
      list.push(resolve)
      this.disarmWaiters.set(key, list)
    })
    this.takeBack(binding)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        acked,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, RUST_LLDB_DISARM_ACK_TIMEOUT_MS)
        }),
      ])
    } finally {
      clearTimeout(timer)
      const list = this.disarmWaiters.get(key)
      if (list) {
        const idx = list.indexOf(resolveAck)
        if (idx >= 0) list.splice(idx, 1)
        if (list.length === 0) this.disarmWaiters.delete(key)
      }
    }
  }

  /** Whether a declared stop keeps the first pause of its line in this run ({@link OwnDebugger}). */
  private get keepsStopLines(): boolean {
    return this.launchInput?.ownDebugger?.keepsStopLines ?? false
  }

  /** Whether taking a stop's breakpoint back leaves its line without one. VS Code keeps one breakpoint for a line, shows the first one, and goes on naming both. */
  private isAloneOnLine({ stop, breakpoint }: OwnedRustStopBinding): boolean {
    return (
      this.editor.debug.breakpoints.includes(breakpoint) &&
      !this.learnerBreakpointsOn(stop.line).includes(stop.realPath)
    )
  }

  private resolveAllDisarmWaiters(): void {
    for (const waiters of this.disarmWaiters.values())
      for (const resolve of waiters) resolve()
    this.disarmWaiters.clear()
  }

  private clearActivePause(): void {
    this.pauseGeneration += 1
    this.activeCaptureAbort?.abort()
    this.activeCaptureAbort = undefined
    this.activePause = undefined
  }

  private handleDapResponse(response: DebugProtocol.Response): void {
    if (response.command === 'launch') this.recordLaunchAnswer(response)
  }

  /**
   * Follows what the adapter's gate decided, in the order of the messages: a continue's outcome reaches its sender also after the run ended; nothing else does.
   * Called synchronously by the adapter ({@link ExpectedLldbLaunch.onGateNotice}) before each message goes on.
   * @param notice - The gate's notice.
   * @example this.handleGateNotice({ kind: 'resumed' }) // the run reads running
   */
  private handleGateNotice(notice: LldbGateNotice): void {
    if (notice.kind === 'continue-settled') {
      this.continueSettlements.get(notice.requestId)?.(notice.outcome)
      return
    }
    if (!this.terminal) this.followGateNotice(notice)
  }

  /** Acts on one gate notice of a run that goes on: a pause, its end, a Debug Console command at it, a withdrawn stop, the launch verdict. */
  private followGateNotice(
    notice: Exclude<LldbGateNotice, { kind: 'continue-settled' }>,
  ): void {
    switch (notice.kind) {
      case 'paused':
        this.recordStopCause(notice)
        this.queuePause(notice)
        return
      case 'resumed':
        this.endPauseOnResume()
        return
      case 'taken':
        this.queueTakenPause(notice.generation)
        return
      case 'stop-withdrawn':
        this.resolveDisarmWaitersOf(notice.stopIndex)
        return
      case 'released':
        this.releaseTest()
        return
      case 'unbound':
        this.refuseUnboundStops(notice.stops)
        return
      case 'binary-changed':
      case 'cwd-changed':
        this.failChangedLaunch(notice.kind)
    }
  }

  /** Fails the run because the checked program, or the folder it was to start in, was exchanged before the start. */
  private failChangedLaunch(changed: 'binary-changed' | 'cwd-changed'): void {
    const profile = this.launchInput?.runProfile
    this.failTerminally(
      changed === 'binary-changed'
        ? binaryChangedError(profile)
        : rustBinCwdChangedError(profile),
    )
  }

  /**
   * Fails the run with the debugger's reason when `lldb-dap` refused the `launch`. The refusal does not show that no process exists (LLDB can fail a launch after it created the process), so the stop's evidence keeps the target in doubt ({@link ClaimedLldbLaunch.targetEvidence}).
   * Called by {@link VscodeRustLldbDebugger.handleDapResponse}; a launch `lldb-dap` accepted changes nothing.
   * @param response - The answer to the `launch` request.
   * @example this.recordLaunchAnswer({ seq: 3, type: 'response', request_seq: 2, command: 'launch', success: false, message: 'no such file' }) // the run fails as launch-failed
   */
  private recordLaunchAnswer(response: DebugProtocol.Response): void {
    if (response.success) return
    const { failureCode, subject } = lldbRunWordsOf(
      this.launchInput?.runProfile,
    )
    const reason = sanitizeCause(
      launchRefusalReason(response),
      causeRootsFor([], this.launchInput?.workspace),
    )
    this.failTerminally(
      new StudyError(
        failureCode,
        `The debugger refused to start the ${subject} (${reason}). Fix what the debugger names, then start the run again.`,
        undefined,
        undefined,
        undefined,
        { reason: 'launch-failed' },
      ),
    )
  }

  /**
   * Resolves the disarm waiters of one stop once the adapter saw `lldb-dap` acknowledge that its breakpoint is gone.
   * Called for the gate's `stop-withdrawn` notice.
   * @param stopIndex - The stop whose breakpoint a successful `setBreakpoints` answer no longer carried.
   * @example this.resolveDisarmWaitersOf(0) // stop 0's disarm goes on to its continue
   */
  private resolveDisarmWaitersOf(stopIndex: StopIndex): void {
    const waiters = this.disarmWaiters.get(stopIndex)
    this.disarmWaiters.delete(stopIndex)
    for (const resolve of waiters ?? []) resolve()
  }

  /** Follows one event `lldb-dap` sent: the test's output and the session's end; pauses and resumes come as the gate's notices, and the test's exit is the session's evidence ({@link ClaimedLldbLaunch.targetEvidence}). */
  private handleDapEvent(event: DebugProtocol.Event): void {
    // What a program prints while it is stopped, as a script's EXIT trap does, still goes to the run, which knows whether it is over.
    if (event.event === 'output') this.forwardOutput(event.body)
    else if (event.event === 'terminated' && !this.terminal)
      this.finishIfUnfinished()
  }

  /**
   * Ends the current pause when the adapter saw the test move again (a request that moved it was answered, or `lldb-dap` reported it continued): a resume in Run and Debug invalidates any in-flight capture immediately.
   * Called for the gate's `resumed` notice; nothing happens without a pause or a capture under way. A pause still queued, or waiting for its attribution, is dropped by its own handler, which asks the adapter whether it is still current ({@link VscodeRustLldbDebugger.processPause}).
   * @example this.endPauseOnResume() // the run reads `running` again
   */
  private endPauseOnResume(): void {
    if (this.activePause || this.activeCaptureAbort) {
      this.clearActivePause()
      this.launchInput?.onResumed()
    }
  }

  /** Hands the test's own output (stdout and stderr, never the debugger's console) to the run. */
  private forwardOutput(
    body: DebugProtocol.OutputEvent['body'] | undefined,
  ): void {
    if (
      body &&
      typeof body.output === 'string' &&
      (body.category === 'stdout' || body.category === 'stderr')
    )
      this.launchInput?.onOutput(body.output, body.category)
  }

  /**
   * Writes into the shared ledger whose stop the editor is about to hear of, before it does: the editor opens the paused file while the stop's values are still read, and asks then who gets the keyboard. A declared stop is Codebook's when the start of the run or a continue of Codebook reached it, first or later; one the learner continued or stepped to is theirs. A captured stop that is hit again and passed at once is Codebook's leftover, so it moves no keyboard.
   * Called for each `paused` notice, in the same turn as the message. A pause that turns out to be the learner's is corrected where it is published ({@link VscodeRustLldbDebugger.publishLearnerPause}); nothing later makes a stop Codebook's.
   * @param pause - The gate's notice.
   */
  private recordStopCause(pause: PausedNotice): void {
    const claimed = this.claimed ?? this.registration?.getClaimed()
    if (!claimed) return
    const hits = this.hitBindingsOf(pause)
    const isRunsStop =
      pause.reason === 'breakpoint' &&
      !pause.sharedStop &&
      hits.length > 0 &&
      !this.isOnLearnersLine(pause, hits)
    // A leftover is Codebook's to pass, whoever let the program run into it.
    const codebooksCauses: readonly LldbStopCause[] = hits.every(
      ({ consumed }) => consumed,
    )
      ? ['run', 'learners-continue']
      : ['run']
    codebookStopLedger.recordStop(
      claimed.sessionId,
      isRunsStop && codebooksCauses.includes(pause.reachedBy),
    )
  }

  /** Whether a breakpoint of the learner takes a pause at these stops: it stands there, too, and none of the stops keeps the line for its first pause. */
  private isOnLearnersLine(
    { hitsOtherBreakpoint }: PausedNotice,
    hits: readonly OwnedRustStopBinding[],
  ): boolean {
    if (hits.some((binding) => this.keepsItsLine(binding))) return false
    return (
      hitsOtherBreakpoint ||
      hits.some(({ stop }) => this.hasLearnerBreakpointOn(stop))
    )
  }

  /** The run's stops a pause names; the hidden first statement of a test is none. */
  private hitBindingsOf(pause: PausedNotice): OwnedRustStopBinding[] {
    return this.bindings.filter(
      (item) => !item.isTestEntry && pause.hitStops.includes(item.stop.index),
    )
  }

  /** Whether the learner has an enabled breakpoint of their own on a stop's line, by the file system's own identity of its file. */
  private hasLearnerBreakpointOn({ line, realPath }: CheckedRustStop): boolean {
    return this.learnerBreakpointsOn(line).some((path) =>
      isSameExistingFile(path, realPath),
    )
  }

  /** Queues a pause the adapter reported behind the one being handled, so pauses are attributed in order; a stop without a thread names no pause Codebook could follow or resume. */
  private queuePause(pause: PausedNotice): void {
    const threadId = pause.threadId
    if (threadId === undefined) return
    const arrived = { threadId, generation: pause.generation }
    this.pauseQueue = this.pauseQueue
      .then(() => this.processPause(pause, arrived))
      .catch(() => undefined)
  }

  /** Queues the hand-over of a pause at which a Debug Console command ran, behind the pause's own handling: a declared stop published before the command is handed over here, and one whose values were still read publishes itself as the learner's pause ({@link VscodeRustLldbDebugger.publishInspectedStop}). */
  private queueTakenPause(generation: number): void {
    this.pauseQueue = this.pauseQueue
      .then(() => this.giveUpPause(generation))
      .catch(() => undefined)
  }

  /**
   * Makes a published declared pause the learner's once a Debug Console command ran at it: the command may have moved the test, so the adapter no longer lets Codebook resume it, and the run says whose pause it is.
   * Called through {@link VscodeRustLldbDebugger.queueTakenPause}; a pause that is over, or already the learner's, is left as it is.
   * @param generation - The adapter's generation of the pause the command ran at.
   * @example this.giveUpPause(3) // the run reads learner-paused with the Debug Console reason
   */
  private giveUpPause(generation: number): void {
    const pause = this.activePause
    const input = this.launchInput
    if (this.terminal || !input || pause?.stopIndex === undefined) return
    if (pause.arrived.generation !== generation) return
    this.activePause = { identity: pause.identity }
    codebookStopLedger.recordStop(pause.identity.sessionId, false)
    input.onLearnerPause(pause.identity, DEBUG_CONSOLE_TAKES_PAUSE)
  }

  /** Checks whether the learner has an enabled breakpoint of their own on the exact same canonical file and line. */
  private async hasCompetingLearnerBreakpoint(
    realPath: string,
    line: OneBasedLine,
  ): Promise<boolean> {
    for (const path of this.learnerBreakpointsOn(line))
      if ((await this.canonicalizePath(path)) === realPath) return true
    return false
  }

  /** Whether the learner has a breakpoint on a stop's line that is not one that always pauses: switched off, with a condition, a hit count or a log message. The editor keeps theirs and drops the stop's. */
  private isLineHeldByLearner({
    realPath,
    line,
  }: Pick<LldbGateStop, 'realPath' | 'line'>): boolean {
    return this.breakpointsOfLearnerOn(line).some(
      (breakpoint) =>
        breakpoint.location.uri.fsPath === realPath &&
        !(breakpoint.enabled && isPlainBreakpoint(breakpoint)),
    )
  }

  /** The files in which the learner has an enabled breakpoint of their own on this line. */
  private learnerBreakpointsOn(line: OneBasedLine): string[] {
    return this.breakpointsOfLearnerOn(line)
      .filter(({ enabled }) => enabled)
      .map(({ location }) => location.uri.fsPath)
  }

  /** Every breakpoint on this line of any file that is not Codebook's own. */
  private breakpointsOfLearnerOn(
    line: OneBasedLine,
  ): vscode.SourceBreakpoint[] {
    return this.editor.debug.breakpoints.filter(
      (breakpoint): breakpoint is vscode.SourceBreakpoint =>
        !this.ownedBreakpointSet.has(breakpoint) &&
        breakpoint instanceof this.editor.SourceBreakpoint &&
        breakpoint.location.range.start.line + 1 === line,
    )
  }

  /** Serialized pause handler implementing Codex P1 #6's explicit pause-ownership rule, on the adapter's attribution of the stop's breakpoints. */
  private async processPause(
    pause: PausedNotice,
    arrived: ArrivedRustPause,
  ): Promise<void> {
    const claimed = this.claimed ?? this.registration?.getClaimed()
    const input = this.launchInput
    if (this.terminal || !claimed || !input) return
    this.claimed = claimed
    const attribution = await this.resolveOwnedStopBinding(pause)
    // A pause the learner resumed or stepped from (or a newer stop replaced) while it waited in the queue or for its attribution is over: nothing of it is read, published, failed or resumed.
    if (!claimed.isCurrentPause(arrived.generation)) return
    if (attribution.kind === 'stale') {
      await this.passStaleStop(claimed, attribution.binding, arrived)
      return
    }
    const generation = ++this.pauseGeneration
    this.activeCaptureAbort?.abort()
    const captureAbort = new AbortController()
    this.activeCaptureAbort = captureAbort
    const identity: PauseIdentity = {
      sessionId: claimed.sessionId,
      threadId: arrived.threadId,
      generation,
    }
    const handling = { claimed, input, identity, arrived, generation }
    if (attribution.kind === 'learner') {
      this.publishLearnerPause(handling, attribution.reason)
      return
    }
    await this.inspectAndPublishDeclaredStop({
      ...handling,
      binding: attribution.binding,
      signal: captureAbort.signal,
    })
  }

  /**
   * Says whether a pause's handler may still act for it: the run goes on, no later pause or resume took the debugger's `pauseGeneration`, and the adapter still holds the test at that pause ({@link ClaimedLldbLaunch.isCurrentPause}; the learner's resume or step, or a newer stop, ends it there even when no capture was under way).
   * Called by {@link VscodeRustLldbDebugger.publishLearnerPause} and {@link VscodeRustLldbDebugger.inspectAndPublishDeclaredStop} right before a publication, and after an inspection request failed.
   * @param handling - The pause as its handler follows it.
   * @returns `true` while the pause is the current one.
   * @example this.isHandledPauseCurrent(handling) // => false once the learner's continue of that pause was answered
   */
  private isHandledPauseCurrent(handling: RustPauseHandling): boolean {
    return (
      !this.terminal &&
      this.pauseGeneration === handling.generation &&
      handling.claimed.isCurrentPause(handling.arrived.generation)
    )
  }

  /**
   * Lets the test go on from a stop Codebook already captured.
   * Each declared stop pauses once. Its breakpoint is still armed only when the learner resumed that pause themselves (Codebook disarms it in its own continue), and then the line is reached again in a loop: the hit is Codebook's own leftover, never the learner's pause, so Codebook removes the breakpoint and resumes.
   * The learner may resume in the editor while the removal waits for its acknowledgement and the test may then reach a newer pause: the request ({@link VscodeRustLldbDebugger.sendContinue}) names the pause this hit made, so the adapter refuses it then.
   * @param claimed - The owned debug session.
   * @param binding - The captured stop whose breakpoint was hit again.
   * @param arrived - The pause this hit made, as the adapter numbered it.
   */
  private async passStaleStop(
    claimed: ClaimedLldbLaunch,
    binding: OwnedRustStopBinding,
    arrived: ArrivedRustPause,
  ): Promise<void> {
    if (!binding.removed) await this.disarmOwnedStop(binding)
    // A refused or unanswered resume has failed the run already.
    await this.sendContinue(
      claimed,
      arrived,
      'The debugger did not resume the test after a stop that was already captured.',
    ).catch(() => undefined)
  }

  /** Publishes a learner-owned pause (no `continueArguments`; Codebook never resumes it), only while it is still the current pause. */
  private publishLearnerPause(
    handling: RustPauseHandling,
    reason: string,
  ): void {
    if (!this.isHandledPauseCurrent(handling)) return
    const { identity, input } = handling
    // A stop the learner caused (a step, their own breakpoint) is not Codebook's.
    codebookStopLedger.recordStop(identity.sessionId, false)
    this.activePause = { identity }
    input.onLearnerPause(identity, reason)
  }

  /** Attributes a pause the adapter reported either to an unconsumed owned binding or to a learner-pause reason string; the adapter says which stops' breakpoints the stop names. */
  private async resolveOwnedStopBinding(
    pause: PausedNotice,
  ): Promise<RustStopAttribution> {
    if (pause.sharedStop) return { kind: 'learner', reason: SHARED_STOP_REASON }
    if (pause.reason !== 'breakpoint')
      return { kind: 'learner', reason: `Paused for ${pause.reason}.` }
    const hits = this.hitBindingsOf(pause)
    const binding =
      hits.find(isAwaited) ?? hits.find(({ consumed }) => consumed)
    if (!binding)
      return {
        kind: 'learner',
        reason: 'Paused at a breakpoint that is not a stop of this run.',
      }
    if (await this.isTakenByLearner(pause, binding))
      return {
        kind: 'learner',
        reason:
          'Paused on a line that also holds a breakpoint of the learner; the pause is theirs.',
      }
    if (isAwaited(binding)) return { kind: 'declared', binding }
    // Only a stop the program ran into may be passed: the learner stepped to this one, or their command moved the program here.
    return pause.reachedBy === 'learners-step'
      ? { kind: 'learner', reason: LEARNERS_MOVE_REASON }
      : { kind: 'stale', binding }
  }

  /** Whether a pause at a stop is the learner's: a breakpoint of theirs stands on the line, on the same line of the editor or as one no stop owns that the adapter named with it. */
  private async isTakenByLearner(
    { hitsOtherBreakpoint }: PausedNotice,
    binding: OwnedRustStopBinding,
  ): Promise<boolean> {
    if (this.keepsItsLine(binding)) return false
    const { realPath, line } = binding.stop
    return (
      hitsOtherBreakpoint ||
      (await this.hasCompetingLearnerBreakpoint(realPath, line))
    )
  }

  /** Whether a pause at a stop is the stop's whoever else marked its line: its first one, in a run where stops keep their lines. */
  private keepsItsLine(binding: OwnedRustStopBinding): boolean {
    return this.keepsStopLines && isAwaited(binding)
  }

  /** Inspects the top stack frame and allowlisted Rust locals for an owned stop and publishes the pause and capture ({@link VscodeRustLldbDebugger.publishInspectedStop}); a request that failed while the pause was no longer current fails nothing. */
  private async inspectAndPublishDeclaredStop(
    context: RustPauseHandling & {
      binding: OwnedRustStopBinding
      signal: AbortSignal
    },
  ): Promise<void> {
    const { claimed, input, binding, identity, signal } = context
    try {
      const attributed = await this.readMatchingTopFrame(
        claimed,
        binding,
        identity.threadId,
        signal,
      )
      if (!attributed) {
        this.publishLearnerPause(
          context,
          `Paused frame did not match the declared ${lldbRunWordsOf(this.launchInput?.runProfile).language} stop source and line.`,
        )
        return
      }
      assertConfiguredSourceDocuments(
        input.workspace,
        input.citedSources,
        this.editor.workspace.textDocuments,
      )
      this.publishInspectedStop(
        context,
        attributed,
        await this.readStopFacts(context, attributed),
      )
    } catch (error) {
      // Decided after the request: a debugger that refused to read a pause the test already left (a resume, a newer stop) shows no failure of the run.
      if (signal.aborted || !this.isHandledPauseCurrent(context)) return
      this.failTerminally(
        rustInspectionFailure(error, this.launchInput?.runProfile),
      )
    }
  }

  /**
   * Reads what a declared stop shows: where the language's own debugger keeps it, or from the frame of a compiled program.
   * Called by {@link VscodeRustLldbDebugger.inspectAndPublishDeclaredStop} once the paused frame matched the stop.
   * @param context - The pause as its handler follows it, with the stop's binding and the signal that ends the reads.
   * @param attributed - The verified top frame and the stack its `stackTrace` answered.
   * @returns The facts, as {@link VscodeRustLldbDebugger.publishInspectedStop} takes them.
   * @throws What the reads failed with.
   * @example await this.readStopFacts(context, { top, stack }) // => { facts: [{ path: 'value:total', … }], unavailable: [] }
   */
  private readStopFacts(
    {
      input,
      claimed,
      arrived,
      binding: { stop },
      signal,
    }: RustPauseHandling & {
      binding: OwnedRustStopBinding
      signal: AbortSignal
    },
    { top, stack }: AttributedRustFrame,
  ): Promise<RustFrameFacts> {
    if (input.readStop) return input.readStop(stop, stack)
    return this.readRustFrameFacts(
      claimed,
      arrived.generation,
      top.id,
      {
        inspections: stop.inspections,
        line: stop.line,
        // As the debugger names the file: two bindings of one name are told apart beside it, and the article may cite the file through a link.
        path: top.source?.path ?? stop.realPath,
      },
      signal,
    )
  }

  /**
   * Publishes a declared stop once its values were read, only while its pause is still the current one: a pause that is over publishes nothing; a pause a Debug Console command ran at while the values were read is no evidence of the stop and becomes the learner's (the adapter's gate says whether Codebook may still resume it); a cited source the editor now holds with other text refuses the stop; else the stop is recorded as reached with its capture, which carries its replay snapshot while a history records the run.
   * Called by {@link VscodeRustLldbDebugger.inspectAndPublishDeclaredStop} after the reads, also when the reads ran out of time.
   * @throws `SOURCE_CHANGED` when a cited source was edited in the editor while the values were read; the caller fails the run with it.
   * @param context - The pause as its handler follows it, with the stop's binding.
   * @param attributed - The verified top frame and the stack its `stackTrace` answered.
   * @param inspected - What the reads gave.
   * @example this.publishInspectedStop(context, { top, stack }, { facts: [], unavailable: [] }) // the run reads paused at the stop
   */
  private publishInspectedStop(
    context: RustPauseHandling & { binding: OwnedRustStopBinding },
    attributed: AttributedRustFrame,
    inspected: RustFrameFacts,
  ): void {
    if (!this.isHandledPauseCurrent(context)) return
    const { claimed, input, binding, identity, arrived } = context
    // The command may have moved the test while the values were read: they are not the stop's, and the stop stays unreached.
    if (!claimed.mayCodebookResume(arrived.generation)) {
      this.publishLearnerPause(context, DEBUG_CONSOLE_TAKES_PAUSE)
      return
    }
    // A cited source edited while the values were read refuses the stop (SOURCE_CHANGED), as one edited before the reads does.
    assertConfiguredSourceDocuments(
      input.workspace,
      input.citedSources,
      this.editor.workspace.textDocuments,
    )
    const replaySnapshot =
      inspected.replaySnapshot ??
      this.replaySnapshotOf(binding.stop, attributed.stack, inspected)
    binding.consumed = true
    const capture = declaredStopCapture(
      binding.stop,
      attributed.top,
      inspected,
      replaySnapshot,
    )
    this.activePause = { identity, stopIndex: binding.stop.index, arrived }
    input.onDeclaredStop(identity, capture)
  }

  /**
   * Builds a declared stop's replay snapshot from what its reads already answered, sending nothing ({@link buildRustStopSnapshot}); only while a history records the run.
   * Called by {@link VscodeRustLldbDebugger.publishInspectedStop} once the pause is still current, right before the stop is recorded as reached.
   * @param stop - The declared stop.
   * @param stack - The stack the attribution's `stackTrace` answered.
   * @param inspected - What the facts read gave, with the answers it kept.
   * @returns The snapshot; `undefined` without a history, or when the stop's cited text does not verify.
   * @example this.replaySnapshotOf(stop, { frames: [top], moreFrames: false }, inspected)?.frames.length // => 1
   */
  private replaySnapshotOf(
    stop: CheckedRustStop,
    stack: AttributedRustFrame['stack'],
    inspected: RustFrameFacts,
  ): ReplayDebugSnapshot | undefined {
    const input = this.launchInput
    if (!input?.capturesReplay || !inspected.kept) return undefined
    return buildRustStopSnapshot({
      reads: { ...stack, ...inspected.kept },
      stop,
      citedSources: input.citedSources,
      workspaceRoot: input.workspace,
      hideRoots: input.hideRoots ?? ((text) => text),
      ...(input.hidePathRoots ? { hidePathRoots: input.hidePathRoots } : {}),
      unavailableFacts: inspected.unavailable,
    })
  }

  /** Reads the top DAP stack frame and verifies its canonical path and line match `binding`; while a history records the run the same request asks for the replay's frames, and the stack it answered is kept. */
  private async readMatchingTopFrame(
    claimed: ClaimedLldbLaunch,
    binding: OwnedRustStopBinding,
    threadId: DebugThreadId,
    signal: AbortSignal,
  ): Promise<AttributedRustFrame | undefined> {
    const levels = this.launchInput?.capturesReplay
      ? RUST_REPLAY_DEBUG_MAX_FRAMES
      : RUST_LLDB_STACK_TRACE_LEVELS
    // A stack the debugger does not give in time attributes nothing: the run fails (pause-failed).
    const stack = (await awaitResponse(
      Promise.resolve(
        claimed.session.customRequest('stackTrace', {
          threadId,
          startFrame: 0,
          levels,
        }),
      ),
      'Rust debugger stackTrace',
      signal,
      this.inspectionTimeoutMs,
    )) as DebugProtocol.StackTraceResponse['body']
    const top = stack?.stackFrames?.[0]
    if (!top?.source?.path) return undefined
    const frameRealPath = await this.canonicalizePath(top.source.path)
    // The adapter released the test only with each stop bound on its own line.
    if (
      frameRealPath !== binding.stop.realPath ||
      top.line !== binding.stop.line
    )
      return undefined
    return { top, stack: keptStackOf(stack, levels) }
  }

  /**
   * Reads the scopes and the declared variable paths of one paused Rust frame, each read bounded by {@link RUST_LLDB_INSPECTION_TIMEOUT_MS}. While a history records the run it keeps every answer for the stop's replay snapshot and lists the Locals scope once if the walk did not ({@link keptLocalsReads}); nothing is asked twice, and without a history every request is the live run's alone.
   * Called by {@link VscodeRustLldbDebugger.inspectAndPublishDeclaredStop} once the frame matched the stop.
   * @param claimed - The owned debug session.
   * @param generation - The adapter's generation of this pause, sent on top-level scope reads so {@link LldbSessionGate} verifies the stopped frame still owns `lldb-dap`'s shared scope slots.
   * @param frameId - The verified top frame.
   * @param stop - The stop: its declared inspections, and its line and file as the debugger names them, which decide between two bindings of one name.
   * @param signal - Ends the reads when the pause ends.
   * @returns The facts, with the kept answers while a history records the run (a replay-only Locals list that failed is kept as not listed and changes no fact); when another stack frame was selected before a top-level scope read reached `lldb-dap`, none, every required inspection unavailable, and `frame-changed` ({@link valuesNotFromStopFrame}); when the debugger did not answer in time, {@link valuesNotReadInTime}.
   * @throws What the `scopes` read or the walk failed with otherwise: the debugger's refusal, or the cancellation of a pause that ended.
   * @example await this.readRustFrameFacts(claimed, 1, 1, stop, signal) // => { facts: [{ path: 'typo', … }], unavailable: [] }
   */
  private async readRustFrameFacts(
    claimed: ClaimedLldbLaunch,
    generation: number,
    frameId: DebugFrameId,
    stop: Pick<CheckedRustStop, 'inspections' | 'line'> & { path: string },
    signal: AbortSignal,
  ): Promise<RustFrameFacts> {
    const { inspections, line, path } = stop
    const read = (command: string, args: unknown, description: string) => {
      const answer = Promise.resolve(
        claimed.session.customRequest(command, args),
      )
      this.unansweredReads += 1
      const markAnswered = (): void => {
        this.unansweredReads -= 1
      }
      // Counted until the debugger answers, however long Codebook itself waits for it.
      void answer.then(markAnswered, markAnswered)
      return awaitResponse(
        answer,
        description,
        signal,
        this.inspectionTimeoutMs,
      )
    }
    const answers = new Map<number, DebugProtocol.Variable[]>()
    const scopeReferences = new Set<number>()
    const requestVariables = createScopedVariablesReader({
      claimed,
      generation,
      frameId,
      scopeReferences,
      allocateReadId: () => (this.scopeReadCount += 1),
      read,
      answers,
    })
    let scopes: readonly DebugProtocol.Scope[] = []
    let inspected: Awaited<ReturnType<typeof inspectRustVariables>>
    try {
      const scopesBody = (await read(
        'scopes',
        { frameId },
        'Rust debugger scopes',
      )) as DebugProtocol.ScopesResponse['body']
      scopes = scopesBody?.scopes ?? []
      for (const scope of scopes)
        if (scope.variablesReference > 0)
          scopeReferences.add(scope.variablesReference)
      // Awaited here, so a `variables` read that times out or hits a frame change inside the walk is caught below too.
      inspected = await inspectRustVariables(
        requestVariables,
        scopes,
        inspections,
        signal,
        this.launchInput?.hideRoots,
        this.launchInput?.isUnreadableValue,
        { line, path },
      )
    } catch (error) {
      if (error instanceof ScopeFrameChangedError)
        return valuesNotFromStopFrame(inspections)
      // Only the bound passing keeps the run: the stop is published with its values unavailable.
      if (!(error instanceof WaitTimeoutError)) throw error
      return valuesNotReadInTime(
        inspections,
        this.inspectionTimeoutMs,
        timedOutReadOf(scopes, answers),
      )
    }
    if (!this.launchInput?.capturesReplay) return inspected
    // Outside the catch: the replay-only Locals list keeps its own failure as a reason word and never reaches the live facts.
    const kept = await keptLocalsReads(scopes, answers, requestVariables)
    return {
      ...inspected,
      kept: this.launchInput.opensLocalsForReplay
        ? { ...kept, ...(await openReplayChildren(kept, requestVariables)) }
        : kept,
    }
  }

  /** The session ended (`terminated`, the adapter's exit, the editor's end of the session): the test's end when the target reported `exited` first, the launch's failure before the test was released, else a failure (`debugger-exited`). */
  private finishIfUnfinished(): void {
    if (this.terminal) return
    const { failureCode, subject } = lldbRunWordsOf(
      this.launchInput?.runProfile,
    )
    // A session that ended before the target was released never ran it: the launch failed, the run did not end.
    if (!this.released) {
      this.failTerminally(
        new StudyError(
          failureCode,
          `The debug session ended before the ${subject} started. Start the run again.`,
          undefined,
          undefined,
          undefined,
          { reason: 'launch-failed' },
        ),
      )
      return
    }
    // Only an uncompromised `exited` event with a nonnegative integer exit code before the session's end is the target's end; in-doubt sessions (e.g. Debug Console commands or launch failure), missing codes, LLDB's `-1` connection-loss sentinel, and `terminated` without `exited` fail as `debugger-exited`.
    const target = (
      this.claimed ?? this.registration?.getClaimed()
    )?.targetEvidence()
    if (
      target?.target !== 'exited' ||
      target.exitCode === undefined ||
      target.isInDoubt
    ) {
      this.failTerminally(
        new StudyError(
          failureCode,
          `The debugger ended before the ${subject} reported its exit, so the result of the ${subject} is unknown. Codebook is ending what is left of the run; start the run again.`,
          undefined,
          undefined,
          undefined,
          { reason: 'debugger-exited' },
        ),
      )
      return
    }
    this.markTerminal()
    this.disposeListeners()
    this.launchInput?.onEnded(target.exitCode)
  }

  /** Ends the run as failed: the launch, if still waiting, rejects with the same error the run reports. */
  private failTerminally(error: StudyError): void {
    if (this.terminal) return
    this.markTerminal()
    this.disposeListeners()
    this.release?.reject(error)
    this.launchInput?.onFailed(error)
  }
}
