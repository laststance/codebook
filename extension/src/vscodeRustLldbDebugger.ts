import { realpath } from 'node:fs/promises'
import { basename } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'
import * as vscode from 'vscode'

import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  MILLISECONDS_PER_SECOND,
  RUST_LLDB_CONTINUE_ACK_TIMEOUT_MS,
  RUST_LLDB_DISARM_ACK_TIMEOUT_MS,
  RUST_LLDB_SESSION_NAME_PREFIX,
  RUST_LLDB_STACK_TRACE_LEVELS,
  RUST_LLDB_STOP_TREE_LISTING_BUDGET_DIVISOR,
  RUST_LLDB_STOP_TREE_LISTING_MAX_MS,
  RUST_TEST_LAUNCH_TIMEOUT_MS,
} from './constants'
import { StudyError } from './errors'
import type {
  ClaimedLldbLaunch,
  LldbDebugAdapterHost,
  RegisteredLldbLaunch,
} from './lldbDebugAdapter'
import { codebookStopLedger } from './runtimeSupport/codebookStopLedger'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import { awaitResponse } from './runtimeSupport/utils/awaitResponse'
import { WaitTimeoutError } from './runtimeSupport/utils/waitTimeoutError'
import type { RustTestCapture } from './rustTestRuntimeTypes'
import { assertConfiguredSourceDocuments } from './utils/assertConfiguredSourceDocuments'
import { causeRootsFor } from './utils/causeRootsFor'
import {
  findRemainingRustProcesses,
  mergeAdapterTrees,
  type NamedRustTestProcess,
  REAL_RUST_PROCESS_PROBE,
  recordAdapterTree,
  type RecordedAdapterTree,
  type RustCleanupJudgement,
  type RustLaunchEvidence,
  type RustProcessProbe,
  type RustSessionEvidence,
} from './utils/findRemainingRustProcesses'
import { inspectRustVariables } from './utils/inspectRustVariables'
import type { CheckedRustStop } from './utils/planRustTestExecution'
import { redactSecretText } from './utils/redactSecretText'
import { rustTestHarnessArguments } from './utils/rustTestHarnessArguments'
import { sanitizeCause } from './utils/sanitizeCause'
import { settledWithin } from './utils/settledWithin'
import { stopRunDebugSessions } from './utils/stopRunDebugSessions'

/** Input starting one owned `codebook-lldb` session for a compiled Rust test binary. */
export type RustLldbLaunchInput = {
  runId: string
  workspace: string
  /** The folder the test starts in: Cargo's, as {@link captureRustTestEnvironment} recorded it. */
  cwd: string
  /** The test process's complete environment: Cargo's, as {@link captureRustTestEnvironment} recorded it; sent only in the DAP `launch`. */
  environment: Readonly<Record<string, string>>
  /** `lldb-dap`'s own environment: the trusted allowlist of {@link buildRustEnvironment}. */
  adapterEnvironment: Readonly<Record<string, string>>
  lldbDapExecutable: string
  executable: string
  testName: string
  stops: readonly CheckedRustStop[]
  initCommands: readonly string[]
  citedSources: ConfiguredDescriptor['sources']
  /** The run's hider of the window's private folders, handed to {@link inspectRustVariables} so a captured value loses them before its control characters are escaped; without it a value keeps them. */
  hideRoots?: (text: string) => string
  onOutput(text: string, channel: 'stdout' | 'stderr'): void
  /** The test paused at a declared stop and its values were read. */
  onDeclaredStop(identity: PauseIdentity, capture: RustTestCapture): void
  /** The test paused for another reason (the learner's step or breakpoint, a signal); Codebook never resumes it. */
  onLearnerPause(identity: PauseIdentity, reason: string): void
  onResumed(): void
  onEnded(exitCode: number | null): void
  onFailed(error: StudyError): void
}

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
  /** Ends the session and `lldb-dap`'s process group within the deadline, then confirms by evidence that the test and the debug helper ended; `cleanupConfirmed` is true only when all are known to be gone. Callers that arrive while a stop runs share it; after a stop that left a process a later stop can observe again (`remainingProcesses`), or a failed stop, the next call tries again. */
  stop(deadlineMs: number): Promise<RustDebuggerStop>
}

/** How a debugger stop ended. */
export type RustDebuggerStop = {
  /** Whether every process of the session is known to be gone. */
  cleanupConfirmed: boolean
  /** One sentence per process that may still run and that a later stop can observe again, naming its program and pid; while one is listed the stop is unfinished. */
  remainingProcesses: string[]
  /** One sentence per process whose end no later stop can observe (it was never identified while `lldb-dap` lived, and `lldb-dap` is gone); it never makes the stop unfinished, and the run reports it with its end. Absent when there is none. */
  unconfirmableProcesses?: string[]
}

/** What {@link VscodeRustLldbDebugger} reads and acts through besides the editor; each is the real one unless a test names its own. */
export type RustLldbDebuggerDependencies = {
  /** Resolves a path to its canonical realpath, or `undefined`. */
  canonicalizePath?: (target: string) => Promise<string | undefined>
  /** Read-only probes of the test and helper processes ({@link findRemainingRustProcesses}); nothing here can signal them. */
  processProbe?: RustProcessProbe
  /** How long the launch may take until the test is released ({@link RUST_TEST_LAUNCH_TIMEOUT_MS}). */
  launchTimeoutMs?: number
  /** How long `lldb-dap` may take to acknowledge a `continue` ({@link RUST_LLDB_CONTINUE_ACK_TIMEOUT_MS}). */
  continueAckTimeoutMs?: number
}

/** Resolves a filesystem path to its canonical realpath without falling back to unverified input. */
async function strictRealpath(target: string): Promise<string | undefined> {
  try {
    return await realpath(target)
  } catch {
    return undefined
  }
}

/** Tracks one owned source breakpoint placed in VS Code for a declared Rust stop. */
type OwnedRustStopBinding = {
  readonly stop: CheckedRustStop
  readonly breakpoint: vscode.SourceBreakpoint
  adapterId?: number
  verifiedLine?: number
  consumed: boolean
  removed: boolean
}

/** A pause `lldb-dap` reported, kept by object identity from the moment its `stopped` event arrived: a newer `stopped` or a `continued` replaces it as the debugger's current pause. */
type ArrivedRustPause = { readonly threadId: number }

/** A pause at a declared stop: Codebook may resume it, and only while its {@link ArrivedRustPause} is the debugger's current pause. */
type DeclaredRustPause = {
  identity: PauseIdentity
  stopIndex: number
  arrived: ArrivedRustPause
}

/** A pause the learner holds (their step or breakpoint, a signal); Codebook never resumes it. */
type LearnerRustPause = { identity: PauseIdentity; stopIndex?: undefined }

/** Whose pause a debugger stop is: a declared stop reached for the first time, a captured stop's leftover breakpoint, or the learner's. */
type RustStopAttribution =
  | { kind: 'declared'; binding: OwnedRustStopBinding }
  | { kind: 'stale'; binding: OwnedRustStopBinding }
  | { kind: 'learner'; reason: string }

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
 * @returns `STALE_PAUSE`.
 * @example stalePauseError().code // => 'STALE_PAUSE'
 */
function stalePauseError(): StudyError {
  return new StudyError(
    'STALE_PAUSE',
    'That Rust pause ended before continuation began.',
  )
}

/**
 * Collects the source files a `setBreakpoints` answer is about: the requested file and every file the adapter named, so their disarm waiters can be resolved.
 * Called by {@link VscodeRustLldbDebugger.applySetBreakpointsResponse}.
 * @param breakpoints - The breakpoints of the answer.
 * @param pending - The request the answer belongs to, if Codebook saw it.
 * @returns The paths as the request and the adapter wrote them, not yet canonical.
 * @example sourcePathsOfAnswer([{ verified: true, source: { path: '/repo/src/lib.rs' } }], undefined) // => Set { '/repo/src/lib.rs' }
 */
function sourcePathsOfAnswer(
  breakpoints: readonly DebugProtocol.Breakpoint[],
  pending: { sourcePath: string; lines: number[] } | undefined,
): Set<string> {
  const targetPaths = new Set<string>()
  if (pending?.sourcePath) targetPaths.add(pending.sourcePath)
  for (const bp of breakpoints)
    if (bp.source?.path) targetPaths.add(bp.source.path)
  return targetPaths
}

/**
 * Builds the capture of a declared stop from its verified top frame and the facts read there; a column the adapter did not give reads 1.
 * Called by {@link VscodeRustLldbDebugger.inspectAndPublishDeclaredStop} once the pause is still current.
 * @param stop - The declared stop the pause reached.
 * @param top - The top stack frame, already matched to the stop's file and line.
 * @param inspected - The facts read and the required inspections that could not be read.
 * @returns The capture, its frame name redacted and its time now.
 * @example declaredStopCapture(stop, { id: 1, name: 'closest_match', line: 12, column: 0 }, { facts: [], unavailable: [] }).source.column // => 1
 */
function declaredStopCapture(
  stop: CheckedRustStop,
  top: DebugProtocol.StackFrame,
  inspected: Awaited<ReturnType<typeof inspectRustVariables>>,
): RustTestCapture {
  const column = top.column > 0 ? top.column : 1
  const sourceInfo = {
    path: stop.declaredPath,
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
    facts: inspected.facts,
    unavailableFacts: inspected.unavailable,
    capturedAtMs: Date.now(),
  }
}

/**
 * Turns what failed while a declared stop was inspected into the run's error: a {@link StudyError} as it is, anything else as `RUST_TEST_FAILED` with `reason: 'pause-failed'`.
 * Called by {@link VscodeRustLldbDebugger.inspectAndPublishDeclaredStop}.
 * @param error - What the inspection threw.
 * @returns The error the run fails with.
 * @example rustInspectionFailure(new Error('scopes refused')).message // => 'Failed to inspect Rust stop: scopes refused'
 */
function rustInspectionFailure(error: unknown): StudyError {
  return error instanceof StudyError
    ? error
    : new StudyError(
        'RUST_TEST_FAILED',
        `Failed to inspect Rust stop: ${error instanceof Error ? error.message : String(error)}`,
        undefined,
        undefined,
        error,
        { reason: 'pause-failed' },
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
 * Called by {@link VscodeRustLldbDebugger.sendContinue}.
 * @param error - What the request rejected with; a {@link WaitTimeoutError} means no answer within the bound.
 * @param refusal - The sentence for a refusal.
 * @param ackTimeoutMs - The bound the acknowledgement had.
 * @returns `RUST_TEST_FAILED` with `reason: 'pause-failed'`.
 * @example continueFailure(new WaitTimeoutError('Timed out waiting for Rust debugger continue'), refusal, 10_000).message // => 'The debugger did not confirm within 10 s that it resumed the test, so whether the test is running is unknown. Codebook is ending what is left of the run; start the run again.'
 */
function continueFailure(
  error: unknown,
  refusal: string,
  ackTimeoutMs: number,
): StudyError {
  const message =
    error instanceof WaitTimeoutError
      ? `The debugger did not confirm within ${ackTimeoutMs / MILLISECONDS_PER_SECOND} s that it resumed the test, so whether the test is running is unknown. Codebook is ending what is left of the run; start the run again.`
      : refusal
  return new StudyError(
    'RUST_TEST_FAILED',
    message,
    undefined,
    undefined,
    error,
    { reason: 'pause-failed' },
  )
}

/** Waits for `promise` up to `timeoutMs` or `signal` abort, cleaning up timers and listeners cleanly. */
function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
  timeoutMessage: string,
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
        new StudyError(
          'RUST_TEST_FAILED',
          timeoutMessage,
          undefined,
          undefined,
          undefined,
          {
            reason: 'launch-timeout',
          },
        ),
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
 * Says how long a stop waits for its listing of `lldb-dap`'s tree before it ends the session: a share of the budget left, at most {@link RUST_LLDB_STOP_TREE_LISTING_MAX_MS}, so the graceful disconnect and the kill keep the rest.
 * Called by {@link VscodeRustLldbDebugger.performStop}.
 * @param endAt - The stop's absolute deadline (`Date.now()` time).
 * @returns The wait in milliseconds; 0 with no budget left.
 * @example treeListingWaitMs(Date.now() + 10_000) // => 2_000
 */
function treeListingWaitMs(endAt: number): number {
  return Math.min(
    RUST_LLDB_STOP_TREE_LISTING_MAX_MS,
    Math.floor(
      Math.max(0, endAt - Date.now()) /
        RUST_LLDB_STOP_TREE_LISTING_BUDGET_DIVISOR,
    ),
  )
}

/**
 * Builds a debugger stop's answer from the adapter group's end and the judgement of what it left.
 * Called by {@link VscodeRustLldbDebugger.performStop}.
 * @param adapterPid - The `lldb-dap` Codebook spawned, named while its group is not gone.
 * @param isAdapterGone - Whether `lldb-dap`'s group is known to be gone.
 * @param judged - What {@link findRemainingRustProcesses} found.
 * @returns `cleanupConfirmed` only when nothing may still run; `unconfirmableProcesses` only when there is one.
 * @example debuggerStopOf(4100, true, { remaining: [], unconfirmable: [] }) // => { cleanupConfirmed: true, remainingProcesses: [] }
 */
function debuggerStopOf(
  adapterPid: number | undefined,
  isAdapterGone: boolean,
  judged: RustCleanupJudgement,
): RustDebuggerStop {
  const remainingProcesses = [
    ...(isAdapterGone
      ? []
      : [`lldb-dap (pid ${adapterPid ?? 'unknown'}) is still running`]),
    ...judged.remaining,
  ]
  const hasUnconfirmable = judged.unconfirmable.length > 0
  return {
    cleanupConfirmed: remainingProcesses.length === 0 && !hasUnconfirmable,
    remainingProcesses,
    ...(hasUnconfirmable
      ? { unconfirmableProcesses: judged.unconfirmable }
      : {}),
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
  private readonly disarmWaiters = new Map<string, Array<() => void>>()
  private readonly pendingSetBreakpoints = new Map<
    number,
    { sourcePath: string; lines: number[] }
  >()
  private breakpointUpdateQueue: Promise<void> = Promise.resolve()
  private pauseGeneration = 0
  /** The current pause the run reads: at a declared stop, or the learner's. */
  private activePause?: DeclaredRustPause | LearnerRustPause
  /** The pause `lldb-dap` reported last and no `continued` or Codebook's own `continue` followed; set the moment a `stopped` event arrives, before the pause is attributed. */
  private arrivedPause?: ArrivedRustPause
  /** Settles when the test was released to run (every stop bound) or the launch failed before that. */
  private release?: {
    readonly promise: Promise<void>
    resolve(): void
    reject(error: unknown): void
  }
  private activeCaptureAbort?: AbortController
  private pauseQueue: Promise<void> = Promise.resolve()
  private reportedExitCode: number | null = null
  private terminal = false
  /** Whether the test was released to run (every stop bound, `configurationDone` let through). */
  private released = false
  /** How far the launch reached `lldb-dap`: a target may exist only once a `launch` was forwarded and not refused. */
  private launchState: RustLaunchEvidence = 'not-sent'
  /** Whether `lldb-dap` answered the `launch`: a listing begun after it saw every helper of the launch. */
  private launchAnswered = false
  /** Whether the adapter reported the target's end (DAP `exited`). */
  private exitedSeen = false
  /** The test process the DAP `process` event named, with its start read begun right then. */
  private testProcess?: NamedRustTestProcess
  /** What the listings of `lldb-dap`'s tree recorded while `lldb-dap` was in them; absent while none saw it. */
  private adapterTree?: RecordedAdapterTree
  /** The listing of `lldb-dap`'s tree under way; listings run one after another and never reject. */
  private treeListing?: Promise<void>
  /** Latched once a stop saw `lldb-dap`'s group gone: no listing can show `lldb-dap` again, so none is started. */
  private adapterGone = false
  /** The stop under way, or the one that confirmed cleanup; callers share it. */
  private stopping?: Promise<RustDebuggerStop>
  private readonly canonicalizePath: (
    target: string,
  ) => Promise<string | undefined>
  private readonly processProbe: RustProcessProbe
  private readonly launchTimeoutMs: number
  private readonly continueAckTimeoutMs: number

  constructor(
    private readonly adapterHost: LldbDebugAdapterHost,
    private readonly editor: RustLldbEditorApi = vscode,
    dependencies: RustLldbDebuggerDependencies = {},
  ) {
    this.canonicalizePath = dependencies.canonicalizePath ?? strictRealpath
    this.processProbe = dependencies.processProbe ?? REAL_RUST_PROCESS_PROBE
    this.launchTimeoutMs =
      dependencies.launchTimeoutMs ?? RUST_TEST_LAUNCH_TIMEOUT_MS
    this.continueAckTimeoutMs =
      dependencies.continueAckTimeoutMs ?? RUST_LLDB_CONTINUE_ACK_TIMEOUT_MS
  }

  async launch(input: RustLldbLaunchInput, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    this.launchInput = input
    const sessionName = `${RUST_LLDB_SESSION_NAME_PREFIX}${input.runId}`
    this.placeOwnedBreakpoints(input.stops)
    const registration = this.adapterHost.registerLaunch({
      workspace: input.workspace,
      sessionName,
      lldbDapExecutable: input.lldbDapExecutable,
      program: input.executable,
      args: rustTestHarnessArguments(input.testName),
      cwd: input.cwd,
      env: { ...input.environment },
      adapterEnv: { ...input.adapterEnvironment },
      initCommands: [...input.initCommands],
      onDapRequest: (request) => this.handleDapRequest(request),
      beforeRun: () => this.assertStopsBound(),
      isStopAdmitted: () => this.terminal,
      onDapEvent: (event) => this.handleDapEvent(event),
      onDapResponse: (response) => this.handleDapResponse(response),
      onAdapterExit: () => this.finishIfUnfinished(),
      onProtocolFailure: (reason) =>
        this.failTerminally(
          new StudyError(
            'RUST_TEST_FAILED',
            `The debugger's message stream broke (${reason}), so Codebook can no longer follow the test. Start the run again.`,
            undefined,
            undefined,
            undefined,
            { reason: 'pause-failed' },
          ),
        ),
    })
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
      'RUST_TEST_FAILED',
      'codebook-lldb did not start an owned debug session.',
      undefined,
      undefined,
      undefined,
      { reason: 'launch-failed' },
    )
    try {
      // The launch is over once the test was released to run. A refused stop rejects the release, also while the editor still waits for the session to start.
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
        `codebook-lldb did not start the test within ${this.launchTimeoutMs / MILLISECONDS_PER_SECOND} s (on macOS, check Developer Mode authorization).`,
      )
      const claimed = registration.getClaimed()
      if (!claimed) throw notStarted
      this.claimed = claimed
    } catch (error) {
      registration.revoke()
      // The session, the adapter and the test process are ended by `stop()`, which the owner calls after a failed launch.
      this.markTerminal()
      if (error instanceof StudyError) throw error
      throw new StudyError(
        'RUST_TEST_FAILED',
        `codebook-lldb failed to start: ${error instanceof Error ? error.message : String(error)}`,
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
    // The learner may have resumed in the editor while the disarm waited, and the test may hold a newer pause now: the sender then sends nothing.
    const sent = await this.sendContinue(
      claimed,
      pause.arrived,
      'The debugger did not resume the test from its declared stop. Start the run again.',
      () => {
        this.clearActivePause()
        this.launchInput?.onResumed()
      },
    )
    if (!sent) throw stalePauseError()
  }

  /**
   * Refuses a continuation whose pause ended while it waited for the pause queue (a resume in the editor, a newer pause, the run's end), so it never disarms a stop for a pause that is over; the wait for the disarm is checked again by {@link VscodeRustLldbDebugger.sendContinue}.
   * Called by {@link VscodeRustLldbDebugger.continuePause}.
   * @param pause - The pause the continuation began with.
   * @throws `STALE_PAUSE` when that pause is no longer the current one or the run ended.
   * @example this.assertPauseStillActive(pause) // throws after a `continued` event cleared the pause
   */
  private assertPauseStillActive(pause: DeclaredRustPause): void {
    if (this.activePause !== pause || this.terminal) throw stalePauseError()
  }

  /**
   * Sends the DAP `continue` that resumes one pause: the only place Codebook resumes the test.
   * Called by {@link VscodeRustLldbDebugger.continuePause} for a declared stop and by {@link VscodeRustLldbDebugger.passStaleStop} for a captured stop's leftover, each after its own waits. The pause is read again right before the request goes out: once a newer `stopped` or a `continued` arrived, or the run ended, it is no longer the pause asked for, and nothing is sent.
   * @param claimed - The owned debug session.
   * @param arrived - The pause to resume, as its `stopped` event arrived.
   * @param refusal - What the run's failure says when the debugger refuses the request.
   * @param beforeSend - Runs once the pause is confirmed current, right before the request goes out.
   * @returns `true` once the debugger acknowledged the resume; `false` when the pause had ended and nothing was sent.
   * @throws `RUST_TEST_FAILED` (`reason: 'pause-failed'`) when the debugger refused or did not answer within {@link RUST_LLDB_CONTINUE_ACK_TIMEOUT_MS}; the run has failed by then, since the test sits paused with no pause published, or its state is unknown.
   * @example await this.sendContinue(claimed, pause.arrived, 'The debugger did not resume the test from its declared stop. Start the run again.') // => true
   */
  private async sendContinue(
    claimed: ClaimedLldbLaunch,
    arrived: ArrivedRustPause,
    refusal: string,
    beforeSend?: () => void,
  ): Promise<boolean> {
    if (this.terminal || this.arrivedPause !== arrived) return false
    // Codebook resumes this pause now: a `stopped` after it is a new pause.
    this.arrivedPause = undefined
    beforeSend?.()
    try {
      await awaitResponse(
        Promise.resolve(
          claimed.session.customRequest('continue', {
            threadId: arrived.threadId,
          }),
        ),
        'Rust debugger continue',
        undefined,
        this.continueAckTimeoutMs,
      )
      return true
    } catch (error) {
      const failure = continueFailure(error, refusal, this.continueAckTimeoutMs)
      this.failTerminally(failure)
      throw failure
    }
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
    if (pause && pause.stopIndex === undefined)
      throw new StudyError(
        'LEARNER_PAUSED',
        'The Rust test is paused by the learner in the native debugger, which Codebook never resumes. Ask the learner to continue it there, then read the run.',
      )
    if (
      this.terminal ||
      !pause ||
      !claimed ||
      !isSamePause(pause.identity, input)
    )
      throw new StudyError(
        'STALE_PAUSE',
        'That Rust pause is no longer active; read the run resource for the current state.',
      )
    return { pause, claimed }
  }

  async stop(deadlineMs: number): Promise<RustDebuggerStop> {
    // One cleanup at a time: a caller that arrives while it runs shares its absolute deadline, never a fresh one.
    const attempt = (this.stopping ??= this.performStop(
      Date.now() + Math.max(0, deadlineMs),
    ))
    try {
      const result = await attempt
      // A result is kept once no later stop can change it; one that left something to observe again is tried again by the next call.
      if (result.remainingProcesses.length > 0 && this.stopping === attempt)
        this.stopping = undefined
      return result
    } catch (error) {
      if (this.stopping === attempt) this.stopping = undefined
      throw error
    }
  }

  /**
   * The one cleanup of the session, shared by a failed launch, a cancellation and an explicit stop: `lldb-dap`'s tree is listed once more while it may live, the editor's session is asked to end gracefully (also before the test was released), then `lldb-dap`'s own process group gets SIGTERM and SIGKILL, then the test and the debug helper are confirmed gone by evidence ({@link findRemainingRustProcesses}). No process Codebook did not spawn is ever signalled.
   * Every call observes again what can still be observed; what no later call can observe (never identified while `lldb-dap` lived) is reported in `unconfirmableProcesses` and never makes the stop unfinished, so the run is not held by evidence no retry can change.
   * @param endAt - The absolute deadline (`Date.now()` time); with no budget left nothing is waited for and the result reads unconfirmed unless everything is already known to be gone.
   * @returns Whether cleanup is confirmed, what may still run, and what can never be checked.
   */
  private async performStop(endAt: number): Promise<RustDebuggerStop> {
    this.registration?.revoke()
    this.markTerminal()
    // A launch that failed after the editor claimed its session never set `claimed`; the registration still holds the claim.
    const claimed = this.claimed ?? this.registration?.getClaimed()
    if (!claimed) {
      this.disposeListeners()
      return { cleanupConfirmed: true, remainingProcesses: [] }
    }
    // The helper and a test no `process` event named are listed now, while `lldb-dap` may still live; the wait leaves most of the budget to the disconnect and the kill.
    await settledWithin(this.listAdapterTree(), treeListingWaitMs(endAt))
    await this.endSessionGracefully(claimed, endAt)
    const isAdapterGone = await claimed.terminateOwnedTree(
      Math.max(0, endAt - Date.now()),
    )
    // Latched: a listing begun from now on could not show `lldb-dap`.
    if (isAdapterGone) this.adapterGone = true
    // A listing begun while `lldb-dap` may have lived can still record what it saw.
    await settledWithin(this.treeListing, Math.max(0, endAt - Date.now()))
    const judged = await findRemainingRustProcesses(
      this.sessionEvidence(),
      this.processProbe,
      endAt,
    )
    this.disposeListeners()
    return debuggerStopOf(claimed.adapterPid, isAdapterGone, judged)
  }

  /** What the session showed about the processes it may have left, for {@link findRemainingRustProcesses}. */
  private sessionEvidence(): RustSessionEvidence {
    return {
      launch: this.launchState,
      exitedSeen: this.exitedSeen,
      testProcess: this.testProcess,
      adapterTree: this.adapterTree,
      // Once `lldb-dap` is gone and no listing is under way, nothing unidentified can be identified any more.
      canStillRecord: !this.adapterGone || this.treeListing !== undefined,
      testBinary: this.launchInput?.executable ?? 'the test binary',
    }
  }

  /** Asks the editor to end the session (DAP `disconnect`, which ended the adapter, the helper and the test in every measured run) and waits for it at most half of the budget left. */
  private async endSessionGracefully(
    claimed: ClaimedLldbLaunch,
    endAt: number,
  ): Promise<void> {
    const ending = stopRunDebugSessions([claimed.session], (session) =>
      this.editor.debug.stopDebugging(session),
    ).catch(() => undefined)
    const gracefulMs = Math.floor(Math.max(0, endAt - Date.now()) / 2)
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

  private placeOwnedBreakpoints(stops: readonly CheckedRustStop[]): void {
    const created: vscode.SourceBreakpoint[] = []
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
      return { stop, breakpoint, consumed: false, removed: false }
    })
    if (created.length > 0) this.editor.debug.addBreakpoints(created)
  }

  /**
   * Refuses to run the test unless the debugger bound every declared stop on its own line.
   * Called through the adapter's `beforeRun` when the editor has sent every breakpoint: a line the binary holds no code for (no debug information, a comment, code compiled out) would let the test run to its end with no pause.
   * @throws `RUST_TEST_FAILED` (`reason: 'breakpoint-unbound'`) naming each stop and the line the debugger bound, if any; the run has failed terminally by then.
   */
  private async assertStopsBound(): Promise<void> {
    // The answers to `setBreakpoints` are applied in order; wait for the last one before judging.
    await this.breakpointUpdateQueue
    // A run that ended meanwhile (a stop, a broken stream) never lets the test start.
    if (this.terminal)
      throw new Error('The Rust test run ended before the test started.')
    const unbound = this.bindings.filter(
      (binding) => binding.verifiedLine !== binding.stop.line,
    )
    if (unbound.length === 0) {
      this.released = true
      this.release?.resolve()
      return
    }
    const described = unbound
      .map((binding) =>
        binding.verifiedLine === undefined
          ? `stop ${binding.stop.index} (${binding.stop.declaredPath}:${binding.stop.line}) did not bind`
          : `stop ${binding.stop.index} (${binding.stop.declaredPath}:${binding.stop.line}) bound on line ${binding.verifiedLine} instead`,
      )
      .join('; ')
    const error = new StudyError(
      'RUST_TEST_FAILED',
      `A declared stop did not bind before the test started: ${described}. Either the compiled test binary holds no code on that line, or the stop's breakpoint was removed. The test did not run. Declare each stop on a line that holds a statement the test executes.`,
      undefined,
      undefined,
      undefined,
      {
        reason: 'breakpoint-unbound',
        sideEffects: 'none',
        stops: unbound.map((binding) => ({
          index: binding.stop.index,
          path: binding.stop.declaredPath,
          line: binding.stop.line,
          ...(binding.verifiedLine === undefined
            ? {}
            : { boundLine: binding.verifiedLine }),
        })),
      },
    )
    this.failTerminally(error)
    throw error
  }

  private removeAllOwnedBreakpoints(): void {
    const active = this.bindings
      .filter((item) => !item.removed)
      .map((item) => {
        item.removed = true
        return item.breakpoint
      })
    if (active.length > 0) this.editor.debug.removeBreakpoints(active)
    this.ownedBreakpointSet.clear()
  }

  /** Removes only one reached owned breakpoint and awaits `lldb-dap`'s `setBreakpoints` acknowledgement so Rust macro expansions never double-stop. */
  private async disarmOwnedStop(binding: OwnedRustStopBinding): Promise<void> {
    binding.removed = true
    const key = binding.stop.realPath
    let resolveAck = (): void => undefined
    const acked = new Promise<void>((resolve) => {
      resolveAck = resolve
      const list = this.disarmWaiters.get(key) ?? []
      list.push(resolve)
      this.disarmWaiters.set(key, list)
    })
    this.editor.debug.removeBreakpoints([binding.breakpoint])
    this.ownedBreakpointSet.delete(binding.breakpoint)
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

  private handleDapRequest(request: DebugProtocol.Request): void {
    // Evidence for the cleanup, kept also after the run ended: without a `launch` no target exists.
    if (request.command === 'launch') this.launchState = 'sent'
    if (this.terminal || request.command !== 'setBreakpoints') return
    const args = request.arguments as
      DebugProtocol.SetBreakpointsArguments | undefined
    const sourcePath = args?.source?.path
    if (!sourcePath) return
    const lines = (args.breakpoints ?? []).map((item) => item.line)
    this.pendingSetBreakpoints.set(request.seq, { sourcePath, lines })
  }

  private handleDapResponse(response: DebugProtocol.Response): void {
    // The launch's answer is the cleanup's evidence, kept also after the run ended.
    if (response.command === 'launch') {
      this.recordLaunchAnswer(response)
      // `lldb-dap` has now started its helper and the test stopped at entry (or failed to): list them while it lives.
      void this.listAdapterTree()
      return
    }
    if (this.terminal) return
    if (response.command !== 'setBreakpoints') return
    const pending = this.pendingSetBreakpoints.get(response.request_seq)
    this.pendingSetBreakpoints.delete(response.request_seq)
    if (!response.success) return
    const body = response.body as
      DebugProtocol.SetBreakpointsResponse['body'] | undefined
    const breakpoints = body?.breakpoints ?? []
    this.breakpointUpdateQueue = this.breakpointUpdateQueue
      .then(() => this.applySetBreakpointsResponse(breakpoints, pending))
      .catch(() => undefined)
  }

  /**
   * Keeps `lldb-dap`'s answer to the `launch`: a refused launch created no target, so the cleanup waits for no test process, and the run fails with the debugger's reason.
   * Called by {@link VscodeRustLldbDebugger.handleDapResponse}; a launch `lldb-dap` accepted changes nothing.
   * @param response - The answer to the `launch` request.
   * @example this.recordLaunchAnswer({ seq: 3, type: 'response', request_seq: 2, command: 'launch', success: false, message: 'no such file' }) // the run fails as launch-failed
   */
  private recordLaunchAnswer(response: DebugProtocol.Response): void {
    this.launchAnswered = true
    if (response.success) return
    this.launchState = 'refused'
    const reason = sanitizeCause(
      launchRefusalReason(response),
      causeRootsFor([], this.launchInput?.workspace),
    )
    this.failTerminally(
      new StudyError(
        'RUST_TEST_FAILED',
        `The debugger refused to start the test (${reason}). The test did not run; fix what the debugger names, then start the run again.`,
        undefined,
        undefined,
        undefined,
        { reason: 'launch-failed' },
      ),
    )
  }

  private async applySetBreakpointsResponse(
    breakpoints: readonly DebugProtocol.Breakpoint[],
    pending: { sourcePath: string; lines: number[] } | undefined,
  ): Promise<void> {
    // Without the request its answer cannot be told apart by position, so it binds nothing.
    if (pending) await this.bindOwnedAnswers(breakpoints, pending)
    const targetPaths = sourcePathsOfAnswer(breakpoints, pending)
    if (targetPaths.size === 0 && breakpoints.length === 0) {
      this.resolveAllDisarmWaiters()
      return
    }
    await this.resolveDisarmWaitersOf(targetPaths)
  }

  /**
   * Resolves the disarm waiters of each file a `setBreakpoints` answer is about, by canonical path, in the order the answer named the files.
   * Called by {@link VscodeRustLldbDebugger.applySetBreakpointsResponse} once the answer's breakpoints are recorded.
   * @param targetPaths - The files the answer is about, as written.
   * @example await this.resolveDisarmWaitersOf(new Set(['/repo/src/lib.rs']))
   */
  private async resolveDisarmWaitersOf(
    targetPaths: Iterable<string>,
  ): Promise<void> {
    for (const target of targetPaths) {
      const canonical = await this.canonicalizePath(target)
      if (!canonical) continue
      const waiters = this.disarmWaiters.get(canonical)
      if (!waiters) continue
      this.disarmWaiters.delete(canonical)
      for (const resolve of waiters) resolve()
    }
  }

  /** Follows one event `lldb-dap` sent: the test's output, breakpoint changes, resumes, the test process, its exit and the session's end, and pauses. */
  private handleDapEvent(event: DebugProtocol.Event): void {
    this.recordEvidenceOf(event)
    if (this.terminal) return
    switch (event.event) {
      case 'output':
        this.forwardOutput(event.body)
        return
      case 'breakpoint':
        this.queueBreakpointChange(event.body)
        return
      case 'continued':
        this.endPauseOnResume()
        return
      case 'terminated':
        this.finishIfUnfinished()
        return
      case 'stopped':
        this.queueStoppedEvent(event.body)
    }
  }

  /**
   * Ends the current pause when the adapter reports the test running again: a resume in Run and Debug invalidates any in-flight capture immediately.
   * Called by {@link VscodeRustLldbDebugger.handleDapEvent} for a `continued` event; nothing happens without a pause or a capture under way.
   * @example this.endPauseOnResume() // the run reads `running` again
   */
  private endPauseOnResume(): void {
    // The test runs: no `continue` of Codebook's may reach the pause that ended, also one Codebook never published.
    this.arrivedPause = undefined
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

  /** Applies a breakpoint the adapter changed (verified later, moved, removed) in order with the `setBreakpoints` answers. */
  private queueBreakpointChange(
    body: DebugProtocol.BreakpointEvent['body'] | undefined,
  ): void {
    if (!body?.breakpoint) return
    const { breakpoint, reason } = body
    this.breakpointUpdateQueue = this.breakpointUpdateQueue
      .then(() => this.followOwnedBreakpointChange(breakpoint, reason))
      .catch(() => undefined)
  }

  /**
   * Applies the adapter's change of one breakpoint to the armed stop whose binding carries its id; a breakpoint no stop carries, also one on a declared line, is not Codebook's and changes nothing.
   * Called by {@link VscodeRustLldbDebugger.queueBreakpointChange} for a `breakpoint` event, in order with the `setBreakpoints` answers.
   * @param breakpoint - The breakpoint as the event reports it.
   * @param reason - The event's reason; `removed` leaves the stop unbound.
   * @example this.followOwnedBreakpointChange({ id: 1, verified: false }, 'changed') // the stop bound to id 1 reads unbound
   */
  private followOwnedBreakpointChange(
    breakpoint: DebugProtocol.Breakpoint,
    reason: DebugProtocol.BreakpointEvent['body']['reason'],
  ): void {
    if (typeof breakpoint.id !== 'number') return
    for (const binding of this.bindings)
      if (!binding.removed && binding.adapterId === breakpoint.id)
        this.bindAdapterBreakpoint(
          binding,
          reason === 'removed' ? undefined : breakpoint,
        )
  }

  /**
   * Keeps what an event tells about the processes the session may leave, also after a stop was admitted: the test's identity (`process`), its end (`exited`), and at a pause, while no listing covered the launch yet, another listing of `lldb-dap`'s tree.
   * Called by {@link VscodeRustLldbDebugger.handleDapEvent} for every event.
   * @param event - The event `lldb-dap` sent.
   * @example this.recordEvidenceOf({ seq: 9, type: 'event', event: 'exited', body: { exitCode: 0 } }) // the stop no longer waits for the test
   */
  private recordEvidenceOf(event: DebugProtocol.Event): void {
    if (event.event === 'process') this.recordTestProcess(event.body)
    if (event.event === 'exited') this.recordExit(event.body)
    // A listing that failed or saw no `lldb-dap` is tried again at the next pause.
    if (event.event === 'stopped' && !this.adapterTree?.coversLaunch)
      void this.listAdapterTree()
  }

  /** Records the test process the adapter started, with its start read now while its id certainly names the test, and lists the adapter's tree, as the cleanup's evidence ({@link findRemainingRustProcesses}). */
  private recordTestProcess(
    body: DebugProtocol.ProcessEvent['body'] | undefined,
  ): void {
    const pid = body?.systemProcessId
    // Ids 0 and 1 name no test process.
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1)
      return
    const program = basename(body?.name ?? '') || 'the test process'
    // The id and program are kept at once: a stop that comes while the start is still being read still names the test.
    this.testProcess = {
      pid,
      program,
      start: this.processProbe.readStart(pid).catch(() => undefined),
    }
    void this.listAdapterTree()
  }

  /**
   * Lists `lldb-dap`'s tree as the cleanup's evidence ({@link recordAdapterTree}): its children (the debug helper, `debugserver` on macOS) and their children that run the test binary, each with its start. A listing that did not show `lldb-dap` records nothing, so a listing taken after `lldb-dap` died never reads as "no helper"; a listing that failed is not kept, and the next opportunity lists again.
   * Called at the answer to the `launch`, at the `process` event, at a pause while no listing covered the launch, and by every {@link VscodeRustLldbDebugger.performStop} before it ends the session. Nothing is listed before the adapter's pid is known, before a `launch` reached `lldb-dap`, or once a stop saw `lldb-dap`'s group gone; after a refused launch the tree is still listed, since a helper may outlive the refusal.
   * @returns The listing, queued behind one under way; it never rejects.
   * @example await this.listAdapterTree() // this.adapterTree.helpers => [{ pid: 4101, start, program: 'debugserver' }]
   */
  private listAdapterTree(): Promise<void> {
    const adapterPid = this.listableAdapterPid()
    const earlier = this.treeListing ?? Promise.resolve()
    if (adapterPid === undefined) return earlier
    // A listing begun after `lldb-dap` answered the launch saw every helper the launch started.
    const coversLaunch = this.launchAnswered
    const testProgram = basename(this.launchInput?.executable ?? '')
    const listing = earlier
      .then(() => recordAdapterTree(adapterPid, testProgram, this.processProbe))
      .then((observed) => {
        if (observed)
          this.adapterTree = mergeAdapterTrees(
            this.adapterTree,
            observed,
            coversLaunch,
          )
      })
    this.treeListing = listing
    void listing.then(() => {
      if (this.treeListing === listing) this.treeListing = undefined
    })
    return listing
  }

  /**
   * Gives the `lldb-dap` whose tree may be listed now: its pid is known, a `launch` reached it, and no stop saw its group gone.
   * Called by {@link VscodeRustLldbDebugger.listAdapterTree}.
   * @returns The pid, or `undefined` when nothing is to be listed.
   * @example this.listableAdapterPid() // => 4100
   */
  private listableAdapterPid(): number | undefined {
    if (this.launchState === 'not-sent' || this.adapterGone) return undefined
    return (this.claimed ?? this.registration?.getClaimed())?.adapterPid
  }

  /** Keeps the adapter's report of the target's end and its exit code. */
  private recordExit(
    body: DebugProtocol.ExitedEvent['body'] | undefined,
  ): void {
    this.exitedSeen = true
    if (typeof body?.exitCode === 'number')
      this.reportedExitCode = body.exitCode
  }

  /** Records the pause as the debugger's current one the moment its `stopped` event arrives, then queues it behind the one being handled, so pauses are attributed in order. */
  private queueStoppedEvent(
    body: DebugProtocol.StoppedEvent['body'] | undefined,
  ): void {
    const threadId = body?.threadId
    // Every `stopped` ends the pause before it, also one Codebook does not follow.
    const arrived = typeof threadId === 'number' ? { threadId } : undefined
    this.arrivedPause = arrived
    if (!body || !arrived) return
    this.pauseQueue = this.pauseQueue
      .then(() => this.processStoppedEvent(body, arrived))
      .catch(() => undefined)
  }

  /**
   * Binds each armed stop of one file to the adapter's answer for Codebook's own breakpoint of it: the answer at the position where the `setBreakpoints` request carried the stop's line (answers come in the request's order). A learner's breakpoint the adapter bound on a declared line answers at its own position and binds nothing; a request that no longer carried the stop's line (the learner removed or disabled it) leaves the stop unbound.
   * Called by {@link VscodeRustLldbDebugger.applySetBreakpointsResponse}; each answer is complete for its file, so the latest one decides.
   * @param breakpoints - The answer's breakpoints, in the request's order.
   * @param pending - The request: its file and the line of each breakpoint, in order.
   * @example await this.bindOwnedAnswers([{ id: 1, verified: true, line: 18 }], { sourcePath: '/repo/src/lib.rs', lines: [18] }) // the stop on line 18 reads adapterId 1, verifiedLine 18
   */
  private async bindOwnedAnswers(
    breakpoints: readonly DebugProtocol.Breakpoint[],
    pending: { sourcePath: string; lines: number[] },
  ): Promise<void> {
    const canonical = await this.canonicalizePath(pending.sourcePath)
    if (!canonical) return
    for (const binding of this.bindings) {
      if (binding.removed || binding.stop.realPath !== canonical) continue
      const position = pending.lines.indexOf(binding.stop.line)
      this.bindAdapterBreakpoint(
        binding,
        position === -1 ? undefined : breakpoints[position],
      )
    }
  }

  /**
   * Sets one armed stop's binding from the adapter's report of Codebook's own breakpoint for it: its id, and the line it bound while verified. No report (the breakpoint is gone), a removal or an unverified report leaves the line unbound, so the run never starts on a binding the adapter withdrew.
   * Called by {@link VscodeRustLldbDebugger.bindOwnedAnswers} for a `setBreakpoints` answer and by {@link VscodeRustLldbDebugger.followOwnedBreakpointChange} for a `breakpoint` event.
   * @param binding - The armed stop.
   * @param reported - The adapter's report of the stop's own breakpoint, or `undefined` when it has none.
   * @example this.bindAdapterBreakpoint(binding, { id: 4, verified: true, line: 12 }) // the stop reads adapterId 4, verifiedLine 12
   */
  private bindAdapterBreakpoint(
    binding: OwnedRustStopBinding,
    reported: DebugProtocol.Breakpoint | undefined,
  ): void {
    binding.adapterId =
      typeof reported?.id === 'number' ? reported.id : undefined
    binding.verifiedLine =
      reported?.verified && typeof reported.line === 'number'
        ? reported.line
        : undefined
  }

  /** Checks whether the learner has an enabled breakpoint of their own on the exact same canonical file and line. */
  private async hasCompetingLearnerBreakpoint(
    realPath: string,
    line: number,
  ): Promise<boolean> {
    for (const bp of this.editor.debug.breakpoints) {
      if (this.ownedBreakpointSet.has(bp) || !bp.enabled) continue
      if (!(bp instanceof this.editor.SourceBreakpoint)) continue
      if (bp.location.range.start.line + 1 !== line) continue
      const canonical = await this.canonicalizePath(bp.location.uri.fsPath)
      if (canonical === realPath) return true
    }
    return false
  }

  /** Serialized pause handler implementing Codex P1 #6's explicit pause-ownership rule. */
  private async processStoppedEvent(
    body: DebugProtocol.StoppedEvent['body'],
    arrived: ArrivedRustPause,
  ): Promise<void> {
    const claimed = this.claimed ?? this.registration?.getClaimed()
    const input = this.launchInput
    if (
      this.terminal ||
      !claimed ||
      !input ||
      typeof body.threadId !== 'number'
    )
      return
    this.claimed = claimed
    // Ensure pending `setBreakpoints` responses have bound their canonical adapter IDs before attributing this pause.
    await this.breakpointUpdateQueue
    const attribution = await this.resolveOwnedStopBinding(body)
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
      threadId: body.threadId,
      generation,
    }
    if (attribution.kind === 'learner') {
      this.publishLearnerPause(input, identity, generation, attribution.reason)
      return
    }
    await this.inspectAndPublishDeclaredStop({
      claimed,
      input,
      binding: attribution.binding,
      identity,
      arrived,
      generation,
      signal: captureAbort.signal,
    })
  }

  /**
   * Lets the test go on from a stop Codebook already captured.
   * Each declared stop pauses once. Its breakpoint is still armed only when the learner resumed that pause themselves (Codebook disarms it in its own continue), and then the line is reached again in a loop: the hit is Codebook's own leftover, never the learner's pause, so Codebook removes the breakpoint and resumes.
   * The learner may resume in the editor while the removal waits for its acknowledgement and the test may then reach a newer pause: the sender ({@link VscodeRustLldbDebugger.sendContinue}) resumes only the pause that arrived with this stop, so it sends nothing then.
   * @param claimed - The owned debug session.
   * @param binding - The captured stop whose breakpoint was hit again.
   * @param arrived - The pause this hit made, as its `stopped` event arrived.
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

  /** Publishes a learner-owned pause (no `continueArguments`; Codebook never resumes it). */
  private publishLearnerPause(
    input: RustLldbLaunchInput,
    identity: PauseIdentity,
    generation: number,
    reason: string,
  ): void {
    if (this.terminal || this.pauseGeneration !== generation) return
    // A stop the learner caused (a step, their own breakpoint) is not Codebook's.
    codebookStopLedger.recordStop(identity.sessionId, false)
    this.activePause = { identity }
    input.onLearnerPause(identity, reason)
  }

  /** Attributes a DAP `stopped` event either to an unconsumed owned binding or to a learner-pause reason string. */
  private async resolveOwnedStopBinding(
    body: DebugProtocol.StoppedEvent['body'],
  ): Promise<RustStopAttribution> {
    if (body.reason !== 'breakpoint')
      return { kind: 'learner', reason: `Paused for ${body.reason}.` }
    const hitIds = Array.isArray(body.hitBreakpointIds)
      ? body.hitBreakpointIds
      : []
    const hitBindings = this.bindings.filter(
      (item) => item.adapterId !== undefined && hitIds.includes(item.adapterId),
    )
    const declared = hitBindings.find((item) => !item.removed && !item.consumed)
    const stale = hitBindings.find((item) => item.consumed)
    const matched = declared ?? stale
    if (!matched)
      return {
        kind: 'learner',
        reason: 'Paused at a breakpoint that is not a stop of this run.',
      }
    // A hit that also names a breakpoint no stop owns (a learner's the adapter bound on this line) shares the line with the learner, as one on the same editor line does.
    const competing =
      hitIds.some((id) => !hitBindings.some((item) => item.adapterId === id)) ||
      (await this.hasCompetingLearnerBreakpoint(
        matched.stop.realPath,
        matched.stop.line,
      ))
    if (competing)
      return {
        kind: 'learner',
        reason:
          'Paused on a line that also holds a breakpoint of the learner; the pause is theirs.',
      }
    return declared
      ? { kind: 'declared', binding: declared }
      : { kind: 'stale', binding: matched }
  }

  /** Inspects the top stack frame and allowlisted Rust locals for an owned stop and publishes the pause and capture. */
  private async inspectAndPublishDeclaredStop(context: {
    claimed: ClaimedLldbLaunch
    input: RustLldbLaunchInput
    binding: OwnedRustStopBinding
    identity: PauseIdentity
    arrived: ArrivedRustPause
    generation: number
    signal: AbortSignal
  }): Promise<void> {
    const { claimed, input, binding, identity, generation, signal } = context
    try {
      const top = await this.readMatchingTopFrame(
        claimed,
        binding,
        identity.threadId,
        signal,
      )
      if (!top) {
        this.publishLearnerPause(
          input,
          identity,
          generation,
          'Paused frame did not match the declared Rust stop source and line.',
        )
        return
      }
      assertConfiguredSourceDocuments(
        input.workspace,
        input.citedSources,
        this.editor.workspace.textDocuments,
      )
      const inspected = await this.readRustFrameFacts(
        claimed,
        top.id,
        binding.stop.inspections,
        signal,
      )
      if (this.terminal || this.pauseGeneration !== generation) return
      binding.consumed = true
      // A declared stop is Codebook's own: the reader gives it the keyboard as it does for the other owned runs.
      codebookStopLedger.recordStop(claimed.sessionId, true)
      const capture = declaredStopCapture(binding.stop, top, inspected)
      this.activePause = {
        identity,
        stopIndex: binding.stop.index,
        arrived: context.arrived,
      }
      input.onDeclaredStop(identity, capture)
    } catch (error) {
      if (
        this.terminal ||
        this.pauseGeneration !== generation ||
        signal.aborted
      )
        return
      this.failTerminally(rustInspectionFailure(error))
    }
  }

  /** Reads the top DAP stack frame and verifies its canonical path and line match `binding`. */
  private async readMatchingTopFrame(
    claimed: ClaimedLldbLaunch,
    binding: OwnedRustStopBinding,
    threadId: number,
    signal: AbortSignal,
  ): Promise<DebugProtocol.StackFrame | undefined> {
    const stack = (await awaitResponse(
      Promise.resolve(
        claimed.session.customRequest('stackTrace', {
          threadId,
          startFrame: 0,
          levels: RUST_LLDB_STACK_TRACE_LEVELS,
        }),
      ),
      'Rust debugger stackTrace',
      signal,
    )) as DebugProtocol.StackTraceResponse['body']
    const top = stack?.stackFrames?.[0]
    if (!top?.source?.path) return undefined
    const frameRealPath = await this.canonicalizePath(top.source.path)
    const expectedLine = binding.verifiedLine ?? binding.stop.line
    if (frameRealPath !== binding.stop.realPath || top.line !== expectedLine)
      return undefined
    return top
  }

  /** Reads scopes and declared variable paths for one paused Rust frame. */
  private async readRustFrameFacts(
    claimed: ClaimedLldbLaunch,
    frameId: number,
    inspections: CheckedRustStop['inspections'],
    signal: AbortSignal,
  ) {
    const scopesBody = (await awaitResponse(
      Promise.resolve(claimed.session.customRequest('scopes', { frameId })),
      'Rust debugger scopes',
      signal,
    )) as DebugProtocol.ScopesResponse['body']
    return inspectRustVariables(
      async (variablesReference) => {
        const response = (await awaitResponse(
          Promise.resolve(
            claimed.session.customRequest('variables', { variablesReference }),
          ),
          'Rust debugger variables',
          signal,
        )) as DebugProtocol.VariablesResponse['body']
        return Array.isArray(response?.variables) ? response.variables : []
      },
      scopesBody?.scopes ?? [],
      inspections,
      signal,
      this.launchInput?.hideRoots,
    )
  }

  /** The session ended (`terminated`, the adapter's exit, the editor's end of the session): the test's end when the target reported `exited` first, the launch's failure before the test was released, else a failure (`debugger-exited`). */
  private finishIfUnfinished(): void {
    if (this.terminal) return
    // A session that ended before the test was released never ran it: the launch failed, the run did not end.
    if (!this.released) {
      this.failTerminally(
        new StudyError(
          'RUST_TEST_FAILED',
          'The debug session ended before the test started. Start the run again.',
          undefined,
          undefined,
          undefined,
          { reason: 'launch-failed' },
        ),
      )
      return
    }
    // Only the target's own `exited` before the session's end is the test's end; otherwise the debugger died under it.
    if (!this.exitedSeen) {
      this.failTerminally(
        new StudyError(
          'RUST_TEST_FAILED',
          'The debugger ended before the test reported its exit, so the result of the test is unknown. Codebook is ending what is left of the run; start the run again.',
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
    this.launchInput?.onEnded(this.reportedExitCode)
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
