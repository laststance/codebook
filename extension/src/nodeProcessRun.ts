import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'

import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  NODE_SERVER_EXIT_SETTLE_MS,
  NODE_SERVER_PAUSE_BEING_READ_TEXT,
  NODE_SERVER_RUN_WORDS,
  NODE_SERVER_REQUEST_CAPTURE_LIMIT,
  NODE_SERVER_STOP_DEADLINE_MS,
  NODE_TEST_ATTACH_TIMEOUT_MS,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
} from './constants'
import type { RunId, StopIndex, StopNumber } from './domainTypes'
import { StudyError } from './errors'
import type {
  NodeServerArmedStop,
  NodeServerDebugger,
  NodeServerDebuggerInput,
  NodeServerDebuggerPause,
  NodeServerStopCapture,
  NodeServerStopTarget,
  ServerRuntime,
} from './nodeServerDebugger'
import type {
  NodeServerCapture,
  NodeServerHeldPause,
  NodeServerStop,
  NodeServerStopCause,
} from './runtime'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import { ArrivalTurns } from './utils/arrivalTurns'
import type {
  KnownValueMask,
  ProcessOutputEvent,
} from './utils/captureProcessOutput'
import { causeRootsFor } from './utils/causeRootsFor'
import { declaredRequestNumberOf } from './utils/codebookRequestHeaderValue'
import {
  confirmLaunchedGroup,
  type LaunchedGroupVerdict,
} from './utils/confirmLaunchedGroup'
import {
  type NodeRunWords,
  sanitizeRunCause,
  serverExitedError,
  stepFailedError,
  stopFailedError,
} from './utils/describeNodeServerRunFailure'
import { isGroupCertainlyGone } from './utils/isGroupCertainlyGone'
import type { isProcessGone } from './utils/isProcessGone'
import type { isProcessGroupGone } from './utils/isProcessGroupGone'
import type { launchNodeServer, NodeServerExit } from './utils/launchNodeServer'
import { NodeServerResumeRefusedError } from './utils/nodeServerResumeRefusedError'
import {
  requestContextVerdict,
  type RequestContextVerdict,
} from './utils/requestContextVerdict'
import type { ResolvedNodeServerLaunch } from './utils/resolveNodeServerLaunch'
import type { RunClock } from './utils/runningTimeLimit'
import type { CauseRoots } from './utils/sanitizeCause'
import type { signalProcessGroup } from './utils/signalProcessGroup'
import { thrownMessage } from './utils/thrownMessage'
import { unboundBunStopText } from './utils/unboundBunStopText'
import { untilAborted } from './utils/untilAborted'

/** What the launcher returns ({@link launchNodeServer}). */
type LaunchedNodeProcess = Awaited<ReturnType<typeof launchNodeServer>>

/** The process the launcher started ({@link launchNodeServer}); its exit-event members are optional, so a launcher without them leaves the close fact as the only exit fact. */
export type OwnedNodeProcess = Omit<
  LaunchedNodeProcess,
  'exitedEvent' | 'whenExitEvent'
> &
  Partial<Pick<LaunchedNodeProcess, 'exitedEvent' | 'whenExitEvent'>>

/** What a run needs from outside to own a Node process under the debugger, injected so the whole state machine runs against fakes. */
export type NodeProcessRunDependencies = {
  clock: RunClock
  /** The external Node executable and its version. */
  node: { executable: string; version: string }
  createDebugger(input: NodeServerDebuggerInput): NodeServerDebugger
  launch(
    ...launchArguments: Parameters<typeof launchNodeServer>
  ): Promise<OwnedNodeProcess>
  signalGroup: typeof signalProcessGroup
  isGroupGone: typeof isProcessGroupGone
  /** Whether no process has an id (signal 0 to the pid), to tell the survivors of a leader that exited from a group that took its id ({@link confirmLaunchedGroup}). */
  isProcessGone: typeof isProcessGone
  readProcessStart(pid: number): Promise<string | undefined>
  /** Reads a process's working-folder realpath, to confirm a group is still the launched one before a retried stop signals it. */
  readProcessCwd(pid: number): Promise<string | undefined>
  /** The ports a process listens on, to tell a finished process (its inspector only) from a serving one. */
  readListeningPorts(pid: number): Promise<number[]>
  rememberProcess(record: {
    runId: RunId
    pid: number
    processGroup: number
    leaderStartedAt: string
    cwd: string
    inspectorPort: number
    declaredPort: number
  }): Promise<void>
  forgetProcess(runId: RunId): Promise<void>
}

/** The lifecycle of a run: it lives, its stop was admitted, its stop completed. */
type NodeProcessLifecycle = 'live' | 'stopping' | 'stopped'

/** What the owner of a run hooks into the core: the parts of the run that are not about the process itself. */
export type NodeProcessRunHooks = {
  /** Whether a native pause now is inside the window the owner treats as its capture window (the server's request window; a script run answers `true` once released). */
  inWindow(): boolean
  /** Whether the owner's sign-in request is out: a declared stop hit now is resumed without a capture (the session's cookie values are not known yet). A run without sign-in omits it. */
  inSignIn?(): boolean
  /** The numbers of the owner's requests that are out now, none between two of them. Given only by a run that declares several, whose hits then name their request; without it a hit inside the window is the one request's. */
  requestsOut?(): readonly number[]
  /** Whether a declared stop belongs to another request than the one that reached it, so its hit is continued without a capture. Read only beside {@link NodeProcessRunHooks.requestsOut}. */
  passesStop?(declaredStopIndex: StopIndex, cause: NodeServerStopCause): boolean
  /** The owner's running-time limits stop counting while a native pause is held. */
  holdLimits(): void
  /** The owner's running-time limits count again after the last native hold ended. */
  releaseLimits(): void
  /** A stop was admitted: the owner aborts what it started and cancels its own timers. */
  onStopAdmitted(): void
  /** The launcher's output, delivered at once, in arrival order. */
  onProcessOutput(event: ProcessOutputEvent): void | Promise<void>
  /** A declared stop was captured; queued in the same turn, ahead of the pause being published. */
  onStopCaptured?(
    elapsedMs: number,
    pause: NodeServerDebuggerPause,
    generation: number,
    read: NodeServerStopCapture,
    cause: NodeServerStopCause,
  ): void
  /** A captured stop holds the process no longer: it went on, was continued, or the run ends. Told once for each, behind {@link NodeProcessRunHooks.onStopCaptured}. */
  onStopHeld?(elapsedMs: number, stop: HeldStop): void
  /** Lets declared stops go on by themselves once they are recorded (`hold: "record"`); an owner whose stops always hold gives none. */
  recordingStops?: RecordingStopHooks
  /** The capture budget was spent at this hit. */
  onCaptureBudgetExhausted?(): void
  /** A release began: the owner's resources (a port claim) start to be given back. */
  onReleaseBegin?(): void
  /** The release finished: the owner gives its resources back for good. */
  onReleased?(): void
  /** The debug session ended while the process had not exited by the time its exit was awaited; returning `true` keeps the run alive (the owner bounds the wait itself), `false` or absent fails the run. */
  onDebuggerSessionEnded?(reason: string): boolean
  /** The stop completed; the owner may report what it finds apart (never delays or fails the stop). */
  onStopped?(): Promise<void>
}

/** What ended the hold of a captured stop: Codebook let it go on by itself, somebody continued it, or the run ended while the process stood there. */
type HoldEnd = 'went-on' | 'continued' | 'run-ended'

/** A captured stop whose hold is over. */
export type HeldStop = {
  capture: Readonly<NodeServerCapture>
  heldMs: number
  until: HoldEnd
}

/** What the owner decides about stops that go on by themselves. */
type RecordingStopHooks = {
  /** Whether a declared stop goes on by itself. */
  isDeclaredAt(declaredStopIndex: StopIndex): boolean
  /** Why a stop recorded now would be kept nowhere, so it has to hold; `undefined` while it is kept. */
  refusal(): string | undefined
  /** Such a stop holds all the same; `reason` completes "because". */
  onKept(capture: Readonly<NodeServerCapture>, reason: string): void
}

/** How a run's owner chooses between the stop paths the server run keeps and the ones a script run needs; every option is off by default, which is the server's behavior. */
export type NodeProcessRunOptions = {
  /** When the leader already exited by itself (its `exit` event fired), every signal, the first included, is sent only after the group is confirmed as the launched one; a gone, replaced or unverifiable group receives nothing and the outcome is reported ({@link NodeProcessRun.unsignalledGroup}). */
  confirmEverySignalAfterNaturalExit?: boolean
  /** A stop during or after a failed preparation, or of a run that was never released, kills the group first and never lets the debugger resume the paused process. */
  killFirstUnlessReleased?: boolean
  /** The debugger reports each declared stop with the request window as it stood when the stop arrived, and the run judges the stop by it ({@link NodeServerDebuggerInput.stopsJudgedByArrivalWindow}): the server's HTTP exchange. A script run leaves it off, so its stops are judged by its own lifecycle. */
  stopsJudgedByArrivalWindow?: boolean
  /** Bun `node-script` only: uses the temporary CDP `0:0` entry-gate preparation sequence instead of `node-server`'s post-listen deferred arming. */
  bunScriptEntryGate?: boolean
}

/** What a run's owner fixes when it creates the core. */
export type NodeProcessRunInput = {
  /** The opened repository's real root. */
  workspace: string
  /** The service's run id: named in the debug session and the orphan record. */
  runId: RunId
  /** Journals the run's `node-server.*` events. */
  record: (type: string, detail?: unknown) => unknown
  /** The article's text of every source the selected node cites. */
  citedSources: ConfiguredDescriptor['sources']
  /** The port recorded with the orphan record and named by a failed stop; `0` when the run declares none. */
  declaredPort: number
  /** The private roots hidden everywhere, frozen for the run; the workspace and the home directory when absent. */
  privateRoots?: CauseRoots
  dependencies: NodeProcessRunDependencies
  /** Tells the owner's listeners the view changed. */
  notify: () => void
  hooks: NodeProcessRunHooks
  options?: NodeProcessRunOptions
  /** The owner's known secret values, handed to the launcher to mask the process's output; absent when the owner holds none. */
  knownValues?: KnownValueMask
  /** Gives the process's output out in the order and with the times it arrived in ({@link ArrivalOrderedOutput}), so the owner can put its own reports in their place between it; only with `knownValues`. */
  keepsArrivalOrder?: boolean
  /** Masks the owner's known secret values in the text of a stop's capture (the debugger's snapshot and the facts); read at call time. Absent when the owner holds none. */
  maskKnownText?: (text: string) => string
  /** The nouns the run's error and refusal sentences use; the server's when absent. */
  words?: NodeRunWords
  /** Bun `node-script` only: 32-lowercase-hex per-run pre-entry hold token passed privately to {@link launchNodeServer} and the debugger gate. */
  bunScriptHoldToken?: string
  /** When `true`, filters inspector announcement banners from recorded output events while still allowing endpoint discovery. */
  dropInspectorLines?: boolean
}

/** What one preparation does that depends on what is run. */
export type NodeProcessPreparation = {
  /** Resolves the declared stops (checks that need no process). */
  resolveStops(): Promise<NodeServerStopTarget[]>
  /** Resolves the checked real paths to launch. */
  resolveLaunch(): Promise<ResolvedNodeServerLaunch>
  /** Runs after the launch input is resolved and before anything is spawned (the server's port check). */
  beforeLaunch?(signal: AbortSignal): Promise<void>
  /** Runs once the process exists (the server claims its port). */
  afterLaunch?(process: OwnedNodeProcess): void
  /** Bun `node-script` only: runs right before the pre-entry hold release is dispatched so the owner starts executable-time accounting and treats subsequent exits as post-release execution. */
  onHoldReleaseDispatched?(): void
  /** Bun `node-script` only: runs once `prepareBunScriptGate` pauses at the gate and before stop arming begins, so a concurrent exit during arming is never mistaken for a clean natural exit. */
  onGatePaused?(): void
  /** Bun `node-script` only: runs if the pre-entry hold release explicitly returned non-release (cwd drift or missing hold) so the owner clears post-release execution state. */
  onHoldReleaseNotExecuted?(): void
  /** Bun `node-script` only: revalidates disk source containment, hashes, and open editor documents before releasing the pre-entry hold and again before continuing or promoting the gate pause. */
  revalidateBeforeRelease?(signal: AbortSignal): Promise<void>
  /** Runs after every stop is armed and right before the entry release (the server starts its readiness clock). */
  beforeRelease?(): void
  /** Runs after the entry release, inside the same guarded preparation (the server's readiness and listener check). */
  afterRelease(): Promise<void>
}

/** What a run shows its owner: the state a view is derived from. */
export type NodeProcessSnapshot = {
  lifecycle: NodeProcessLifecycle
  prepared: boolean
  pid?: number
  stops: NodeServerStop[]
  stopsHitAtStart: number[]
  stopsHitDuringSignIn: number[]
  stopsHitByOtherRequests: number[]
  stopsReached: number[]
  pauseGeneration: number
  pause?: PauseIdentity & {
    declaredStopIndex: StopIndex
    stopNumber: StopNumber
    captureIndex: number
    heldBecause?: string
  }
  heldPause?: NodeServerHeldPause
  captures: NodeServerCapture[]
  captureBudgetExhausted: boolean
  runFailure?: StudyError
  failedStops: number
}

/** Which declared stops a run reached before its capture budget was spent, and whether it was spent. */
type NodeProcessCaptureAccounting = {
  /** Zero-based indices of the declared stops captured, in hit order. */
  stopsReached: number[]
  /** True once a hit beyond the capture limit retired the owned breakpoints. */
  captureBudgetExhausted: boolean
}

/** What a group id turned out to be when a signal after the leader's own exit was withheld ({@link NodeProcessRun.unsignalledGroup}). */
type UnsignalledGroupVerdict = Exclude<LaunchedGroupVerdict, 'launched'>

/** A stop's release that detaches the debugger before it signals (no kill-first), while its close is under way: whether it is a retry, and whether a late pause already asked to end the group. */
type DetachRelease = { isRetry: boolean; killed: boolean }

/** What a native pause is to the run ({@link NodeProcessRun.classify}); a hit captured as the declared request's carries how it was tied to the request. */
type PauseClassification =
  | { kind: 'learner' }
  | { kind: 'start-hit' }
  | { kind: 'sign-in-hit' }
  | { kind: 'unattributed' }
  | { kind: 'request-hit'; cause: NodeServerStopCause }
  | { kind: 'other-request-hit'; cause: NodeServerStopCause }

/** Short settle window while waiting for a stalled preparation to unwind after kill-first SIGKILL or hold release so Stop never blocks. */
const NODE_PROCESS_STOP_UNWIND_WAIT_MS = 25

/** A request hit the request window tied to the request, because the request's own context could not decide. */
const REQUEST_HIT_BY_TIMING: PauseClassification = {
  kind: 'request-hit',
  cause: { attribution: 'timing' },
}

/** What each verdict of the request's own context makes of a declared stop inside a window of the run (Issue 388, O1). */
const CLASSIFICATION_OF_CONTEXT: Record<
  RequestContextVerdict,
  PauseClassification
> = {
  declared: { kind: 'request-hit', cause: { attribution: 'request' } },
  'sign-in': { kind: 'sign-in-hit' },
  outside: { kind: 'unattributed' },
}

/** Whether the debugger bound a stop on its declared line, or on a later line of the same statement. Called for the stops a Bun run arms late. @example isBoundAsDeclared({ declaredStopIndex: 0, boundLine: 178, movedTo: { line: 178 } }, { line: 177 }) // => true */
const isBoundAsDeclared = (
  armed: NodeServerArmedStop,
  stop: Pick<NodeServerStopTarget, 'line'>,
): boolean =>
  armed.boundLine === stop.line ||
  (armed.boundLine !== undefined && armed.movedTo !== undefined)

/** A pause of the debugger that the run reports as the current declared-stop pause. */
type OwnedPause = {
  identity: PauseIdentity
  token: number
  native: NodeServerDebuggerPause
  declaredStopIndex: StopIndex
  captureIndex: number
}

/** One native pause that holds the process now. */
type NativeHold = Pick<NodeServerDebuggerPause, 'sessionId' | 'threadId'> & {
  /** When the native stop arrived. */
  sinceMs: number
  /** Ends the bound of the hold. */
  cancelBound(): void
  /** What was captured there, once the run took it. */
  capture?: NodeServerCapture
}

/**
 * Builds the captured view of an owned pause from what the debugger read.
 * @param read - What the debugger captured.
 * @param pause - The pause and its run-wide generation.
 * @param capturedAtMs - Milliseconds since the launch.
 * @param cause - Which declared request the hit belongs to and how it was tied to it: by its own context, or by the request window's timing.
 * @returns The capture kept in memory for the run's lifetime.
 * @example toCapture(read, { index: 0, generation: 1 }, 812, { attribution: 'request' }).stopNumber // => 1
 */
function toCapture(
  read: NodeServerStopCapture,
  pause: { index: number; generation: number },
  capturedAtMs: number,
  cause: NodeServerStopCause,
): NodeServerCapture {
  return {
    declaredStopIndex: pause.index,
    stopNumber: pause.index + 1,
    pauseGeneration: pause.generation,
    path: read.path,
    line: read.line,
    sourceHash: read.sourceHash,
    // Keyed by mode and path (`value:user.id`, `type:user.id`), as the other profiles' captures are, so both kinds of one path stay.
    facts: Object.fromEntries(
      read.facts.map((fact) => [`${fact.mode}:${fact.path}`, fact.display]),
    ),
    unavailable: read.unavailable.map((required) => ({
      path: required,
      reason: 'The debugger could not read this required value at the stop.',
    })),
    snapshot: read.snapshot,
    capturedAtMs,
    ...cause,
  }
}

/**
 * The composition core of a run that owns one Node process under the editor's debugger: it prepares (checks, launch, attach, ownership, arming, orphan record, release), classifies and holds pauses, captures declared stops within the capture budget, continues them and stops the whole process group.
 * Why: the server run and a script run share the hard-won pause and stop logic; the owner keeps what is about its own kind of run (the server's port, readiness and request) behind {@link NodeProcessRunHooks} and {@link NodeProcessPreparation}.
 * Created by {@link OwnedNodeServerRun}; a script run constructs it the same way with its own hooks.
 * @example
 * const core = new NodeProcessRun({ workspace, runId, record, citedSources, declaredPort: 0, dependencies, notify, hooks })
 * await core.prepare({ resolveStops, resolveLaunch, afterRelease })
 * await core.stop()
 */
export class NodeProcessRun {
  private readonly abort = new AbortController()
  private readonly clock: RunClock
  private preparation?: Promise<void>
  /** Active preparation promise while running, cleared as soon as preparation settles so post-prepare stops never pre-kill or race an unwind timer. */
  private preparationInFlight?: Promise<void>
  private server?: OwnedNodeProcess
  private debug?: NodeServerDebugger
  private currentInspectorPort?: number
  private stopViews: NodeServerStop[] = []
  /** A Bun launch's declared stops, held from the attach until {@link armDeferredStops} arms them once the server listens. */
  private deferredStops?: NodeServerStopTarget[]
  /** The stops a Bun launch armed after the server listened; {@link requestRefusalNow} re-reads their bindings before every request. */
  private lateArmedStops?: NodeServerStopTarget[]
  private prepared = false
  /** True while {@link armDeferredStops} runs: a server exit then fails the start at once, as it does after the run is prepared. */
  private armingDeferredStops = false
  private currentLifecycle: NodeProcessLifecycle = 'live'
  private stopAttempt?: Promise<void>
  private failedStops = 0
  private currentRunFailure?: StudyError
  private holdExpired = false
  /** D14 v3, decided when the stop was admitted: the process group is killed before its debugger lets go. */
  private killFirst = false
  /** The clock's time when the current stop was admitted, which its detach, grace and group wait are counted from. */
  private stopAdmittedAtMs = 0
  /** The time since launch when the run's end was first known (a stop admitted, or a failure that ends it); `elapsedSinceLaunchMs` answers it from then on, so a seal delayed or retried after the end still carries the end's own time. */
  private frozenElapsedMs?: number
  /** How many releases the run has begun; a later one is a retry that must confirm the group before it signals. */
  private releaseAttempts = 0
  /** The launched leader's start as read after the spawn (read again before the attach when that failed), kept for the identity check of a retried stop. */
  private launchedStartedAt?: string
  /** The release that detaches the debugger before it signals (no kill-first), while its close is under way; a pause reported meanwhile ends the group at once. */
  private detachRelease?: DetachRelease
  private frozenPrivateRoots?: CauseRoots
  /** Set once the entry release returned: from then on the process may run on. */
  private released = false
  /** Bun `node-script` only: set when the pre-entry hold release was dispatched, tracked separately from {@link released} and {@link prepared}. */
  private holdReleased = false
  /** In-flight `rememberProcess` write, awaited before `forgetProcess` so concurrent stop cannot let a late write resurrect an orphan record. */
  private rememberingProcess?: Promise<void>
  /** Monotonic flag set immediately before any `signalGroup` call so subsequent stops or `server.close` confirm group identity before signalling again. */
  private groupSignalled = false
  /** Ensures at most one late-preparation cleanup listener is attached when a stop stops waiting for preparation unwind. */
  private lateSweepScheduled = false
  /** Set once `releaseOwned()` finishes teardown so a late-settling stalled preparation re-sweeps debugger/orphan cleanup. */
  private teardownCompleted = false
  /** Preserves explicit Bun post-hold arming/gate/hold-verification `RUNTIME_FAILED` errors instead of overwriting them with `SERVER_EXITED`. */
  private preserveBunPreparationError = false
  /** Set when a preparation failed: whatever it started is ended without letting the process run. */
  private preparationFailed = false
  /** Why the last signal after the leader's own exit was withheld, if one was. */
  private withheldGroup?: UnsignalledGroupVerdict
  // Pauses.
  private generation = 0
  private pause?: OwnedPause
  /** Every stop of Codebook's own that waits for a Continue, by token; {@link pause} is the newest, and the next one takes its place once it is continued. */
  private readonly standingPauses = new Map<number, OwnedPause>()
  private reservedGeneration?: number
  private readonly heldPauses = new Map<number, NodeServerHeldPause>()
  private readonly nativeHolds = new Map<number, NativeHold>()
  /** The native stops the debugger announced as arrived ({@link onDebuggerArrival}) that the run has not heard reported or ended yet, each with the time it arrived; the running-time limits stay held for each. */
  private readonly arrivingStops = new Map<number, number>()
  /** The owner's requests that were out when each announced stop arrived ({@link NodeProcessRunHooks.requestsOut}), kept until the stop is classified: a response that was already on its way may end one meanwhile. */
  private readonly requestsOutAtArrival = new Map<number, readonly number[]>()
  private readonly ownResumes = new Set<number>()
  /** The recorded stops whose Continue Codebook sends by itself, by token, until their hold ends. */
  private readonly goingOn = new Set<number>()
  private readonly ownedHits = new Map<number, number>()
  /** The Continues Codebook sent by itself that have no answer yet; a stop of the run waits for them. */
  private readonly continuesOut = new Set<Promise<void>>()
  /** The captures of declared hits that are being read, so the history can wait for the ones that arrived before the request's end ({@link whenArrivedStopsAreRecorded}). */
  private readonly captureWork = new Set<Promise<void>>()
  /** Captures overlap when a stop is reached while the one before is read; they are taken in the order of the hits. */
  private readonly captureTurns = new ArrivalTurns()
  /** How many places of the capture budget are taken: by captures, and by hits that are being read. */
  private takenPlaces = 0
  private readonly stopsHitAtStart: number[] = []
  private readonly stopsHitDuringSignIn: number[] = []
  private readonly stopsHitByOtherRequests: number[] = []
  private readonly stopsReached: number[] = []
  private readonly captures: NodeServerCapture[] = []
  private captureBudgetExhausted = false

  constructor(private readonly input: NodeProcessRunInput) {
    this.clock = input.dependencies.clock
  }

  private get dependencies(): NodeProcessRunDependencies {
    return this.input.dependencies
  }

  /** The nouns this run's sentences use (the server's unless its owner passed others). */
  private get words(): NodeRunWords {
    return this.input.words ?? NODE_SERVER_RUN_WORDS
  }

  /** Masks the owner's known secrets in a failure cause before {@link sanitizeRunCause} slices it to its character bound. */
  private maskCauseBeforeCut(cause: unknown): unknown {
    const mask = this.input.maskKnownText
    if (!mask) return cause
    return mask(thrownMessage(cause))
  }

  /** The `RUNTIME_FAILED` of a failed step, worded for this run's kind ({@link stepFailedError}). */
  private stepFailed(step: string, cause: unknown): StudyError {
    return stepFailedError(
      step,
      this.maskCauseBeforeCut(cause),
      this.input.workspace,
      this.words,
    )
  }

  private get hooks(): NodeProcessRunHooks {
    return this.input.hooks
  }

  /** Journals one event of the run. */
  private record(type: string, detail?: unknown): void {
    this.input.record(type, detail)
  }

  private notify(): void {
    this.input.notify()
  }

  /** Aborts when a stop is admitted or a failure ends a preparation; the owner's own waits listen to it. */
  get signal(): AbortSignal {
    return this.abort.signal
  }

  /** The launched process, once the launch returned. */
  get launched(): OwnedNodeProcess | undefined {
    return this.server
  }

  /** The inspector's port, once the endpoint was announced. */
  get inspectorPort(): number | undefined {
    return this.currentInspectorPort
  }

  get lifecycle(): NodeProcessLifecycle {
    return this.currentLifecycle
  }

  /** The failure that ended the run, if any. */
  get runFailure(): StudyError | undefined {
    return this.currentRunFailure
  }

  /** The debugger once the stops are resolved; the owner reads it for its window and its breakpoint retirement. */
  get debuggerSession(): NodeServerDebugger | undefined {
    return this.debug
  }

  /**
   * Declares the run prepared: pauses after it are classified by the owner's window, a process exit is the run's failure, and a failure stops the run instead of aborting a preparation.
   * Called by the owner when its own readiness is complete (the server after its listener check; a script run at its release).
   */
  markPrepared(): void {
    this.prepared = true
  }

  /**
   * Which declared stops were captured before the capture budget was spent, and whether it was.
   * Why: the owner reports a stop first reached after the budget as not observed, never as never reached. Called by the owner's end report.
   * @returns The captured stops in hit order and the budget flag.
   * @example core.captureAccounting() // => { stopsReached: [0, 0, 1], captureBudgetExhausted: false }
   */
  captureAccounting(): NodeProcessCaptureAccounting {
    return {
      stopsReached: [...this.stopsReached],
      captureBudgetExhausted: this.captureBudgetExhausted,
    }
  }

  /**
   * Why a signal after the leader's own exit was withheld: the group was `gone`, `replaced` by another process's id, or `unverifiable`.
   * Why: the owner's end report says the group was left alone and why. Called by the owner after a stop.
   * @returns The reason of the last withheld signal, or `undefined` when none was withheld.
   * @example core.unsignalledGroup() // => 'replaced'
   */
  unsignalledGroup(): UnsignalledGroupVerdict | undefined {
    return this.withheldGroup
  }

  /** The run's state as the owner derives its view from. */
  snapshot(): NodeProcessSnapshot {
    const pause = this.pause
    const heldBecause = pause && this.captures[pause.captureIndex]?.heldBecause
    return {
      lifecycle: this.currentLifecycle,
      prepared: this.prepared,
      pid: this.server?.pid,
      stops: this.stopViews.map((stop) => ({ ...stop })),
      stopsHitAtStart: [...this.stopsHitAtStart],
      stopsHitDuringSignIn: [...this.stopsHitDuringSignIn],
      stopsHitByOtherRequests: [...this.stopsHitByOtherRequests],
      stopsReached: [...this.stopsReached],
      pauseGeneration: this.generation,
      pause: pause && {
        ...pause.identity,
        declaredStopIndex: pause.declaredStopIndex,
        stopNumber: pause.declaredStopIndex + 1,
        captureIndex: pause.captureIndex,
        ...(heldBecause ? { heldBecause } : {}),
      },
      heldPause: this.heldPauses.values().next().value,
      captures: [...this.captures],
      captureBudgetExhausted: this.captureBudgetExhausted,
      runFailure: this.currentRunFailure,
      failedStops: this.failedStops,
    }
  }

  // ---------------------------------------------------------------- preparation

  /**
   * Prepares the run once: later calls share the first.
   * @param preparation - What the owner does around the shared steps ({@link NodeProcessPreparation}).
   * @returns Resolves when the owner's `afterRelease` did; rejects with the typed failure of the first failing step, after what the start began was closed.
   */
  prepare(preparation: NodeProcessPreparation): Promise<void> {
    if (!this.preparation) {
      const run = this.prepareOwned(preparation).catch(
        async (error: unknown) => {
          throw await this.endPreparationWith(error)
        },
      )
      const clearInFlight = (): void => {
        if (this.preparationInFlight === run)
          this.preparationInFlight = undefined
      }
      this.preparationInFlight = run
      // Two-arg `.then` avoids creating an unhandled rejection chain when `run` rejects.
      void run.then(clearInFlight, clearInFlight)
      this.preparation = run
    }
    return this.preparation
  }

  /**
   * Closes everything a failed preparation started and names its failure; a stop requested meanwhile ends it without a run failure.
   * @param error - What the preparation threw.
   * @returns The typed error `prepare()` rejects with.
   * @example await this.endPreparationWith(new Error('refused')) // => RUNTIME_FAILED 'The node-server run failed while preparing: refused.'
   */
  private async endPreparationWith(error: unknown): Promise<StudyError> {
    if (this.currentLifecycle !== 'live')
      return new StudyError(
        'RUNTIME_FAILED',
        'The run was stopped while it was preparing.',
      )
    this.preparationFailed = true
    const failure = await this.explainPreparationFailure(error)
    if (
      !this.currentRunFailure ||
      (this.preserveBunPreparationError &&
        this.currentRunFailure.code === 'SERVER_EXITED')
    )
      this.currentRunFailure = failure
    this.record('node-server.failure', {
      code: failure.code,
      cause: failure.causeDetail,
    })
    // Whatever the start began is closed before the failure is reported.
    await this.beginStop(false).catch(() => undefined)
    return failure
  }

  /** Whether a preserved Bun post-hold preparation error should override an absent or `SERVER_EXITED` run failure. */
  private shouldPreserveBunPreparationError(): boolean {
    if (!this.preserveBunPreparationError) return false
    return (
      !this.currentRunFailure || this.currentRunFailure.code === 'SERVER_EXITED'
    )
  }

  /** Converts a raw preparation error into a typed `StudyError` unless it already is one. */
  private asPreparationError(error: unknown): StudyError {
    return error instanceof StudyError
      ? error
      : this.stepFailed('preparing', error)
  }

  /**
   * Chooses the typed error of a failed preparation: the run's own failure, a typed refusal as it is, a server that exited (whatever the step reported), else the step's failure.
   * @param error - What the preparation threw.
   * @returns The typed error.
   * @example await this.explainPreparationFailure(new Error('ws closed')) // => SERVER_EXITED when the server exited meanwhile
   */
  private async explainPreparationFailure(error: unknown): Promise<StudyError> {
    // Keep explicit Bun post-hold arming, gate-release, or hold/cwd verification failures instead of hiding them behind a concurrent SERVER_EXITED.
    if (this.shouldPreserveBunPreparationError())
      return this.asPreparationError(error)
    if (this.currentRunFailure) return this.currentRunFailure
    if (error instanceof StudyError && error.code !== 'RUNTIME_FAILED')
      return error
    const server = this.server
    const exit = server && (server.exited() ?? (await this.settledExit()))
    if (server && exit)
      return serverExitedError(exit, server.output(), this.input.workspace)
    return this.asPreparationError(error)
  }

  /**
   * Waits briefly for the process's exit, for a failure whose cause may be that exit.
   * @returns How the process ended, or `undefined` while it runs.
   */
  settledExit(): Promise<NodeServerExit | undefined> {
    return (
      this.server?.waitForExit(NODE_SERVER_EXIT_SETTLE_MS) ??
      Promise.resolve(undefined)
    )
  }

  /** Runs one preparation step; a failure that is not typed already becomes the step's `RUNTIME_FAILED`. */
  private async step<Value>(
    name: string,
    work: () => Promise<Value>,
  ): Promise<Value> {
    try {
      return await work()
    } catch (error) {
      if (error instanceof StudyError) throw error
      throw this.stepFailed(name, error)
    }
  }

  /**
   * The preparation in the order of decision D5: the checks that spawn nothing, then launch, attach, ownership, arming, the orphan record, release, and the owner's own steps after it.
   * @param preparation - What the owner does around the shared steps.
   * @throws The typed error of the first failing step.
   */
  private async prepareOwned(
    preparation: NodeProcessPreparation,
  ): Promise<void> {
    const signal = this.abort.signal
    const stops = await this.checkBeforeSpawning(preparation, signal)
    const launched = await preparation.resolveLaunch()
    signal.throwIfAborted()
    await preparation.beforeLaunch?.(signal)
    signal.throwIfAborted()
    const server = await this.launchServer(launched, preparation)
    const attachSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(NODE_TEST_ATTACH_TIMEOUT_MS),
    ])
    const debug = this.requireDebugger()
    const runtime = launched.loader.kind === 'bun' ? 'bun' : 'node'
    if (runtime === 'bun' && this.input.options?.bunScriptEntryGate) {
      await this.prepareBunScript(
        server,
        launched,
        stops,
        attachSignal,
        signal,
        preparation,
      )
      return
    }
    await this.attachAndArm(
      server,
      launched.packageRoot,
      stops,
      attachSignal,
      runtime,
    )
    preparation.beforeRelease?.()
    // Bun offers no paused entry: the debugger's attach already let the server run, so nothing is continued.
    await this.step(`releasing the ${this.words.noun}`, () =>
      debug.releaseEntry(signal, { entryPause: runtime === 'node' }),
    )
    this.released = true
    await preparation.afterRelease()
  }

  /**
   * Bun `node-script` preparation sequence: attaches in Bun script mode, revalidates sources, runs the temporary CDP `0:0` entry gate, arms and verifies every declared stop on the parsed modules while paused at the gate, revalidates sources again, opens the run window, and releases/promotes the gate.
   * Natural process exit after hold release (empty script, syntax error, earlier import calling `process.exit`) returns cleanly so the owner records the observed exit and preserves durable history.
   */
  private async prepareBunScript(
    server: OwnedNodeProcess,
    launched: ResolvedNodeServerLaunch,
    stops: NodeServerStopTarget[],
    attachSignal: AbortSignal,
    signal: AbortSignal,
    preparation: NodeProcessPreparation,
  ): Promise<void> {
    const { debug, holdToken } = this.requireBunScriptGateSupport()
    await this.attachInspectorAndSubscribe(
      server,
      launched.packageRoot,
      attachSignal,
      'bun',
      true,
    )
    try {
      await preparation.revalidateBeforeRelease?.(signal)
    } catch (error) {
      this.markBunPreparationErrorIfLive()
      throw error
    }
    signal.throwIfAborted()
    const gateOutcome = await this.runBunScriptGatePhase(
      debug,
      holdToken,
      server,
      launched,
      stops,
      attachSignal,
      preparation,
    )
    if (gateOutcome.outcome === 'ended') {
      await this.finishBunScriptNaturalExitAfterHold(
        server,
        preparation,
        signal,
      )
      return
    }
    signal.throwIfAborted()
    await this.armStopsAtBunScriptGate(server, stops, attachSignal)
    try {
      await preparation.revalidateBeforeRelease?.(signal)
    } catch (error) {
      this.markBunPreparationErrorIfLive()
      throw error
    }
    signal.throwIfAborted()
    await this.releaseVerifiedBunScriptGate(debug, stops, signal, preparation)
    this.released = true
    await preparation.afterRelease()
  }

  /** Asserts that both the launch token and debugger entry-gate methods exist before entering Bun script preparation. */
  private requireBunScriptGateSupport(): {
    debug: NodeServerDebugger
    holdToken: string
  } {
    const debug = this.requireDebugger()
    const holdToken = this.input.bunScriptHoldToken
    if (
      !holdToken ||
      !debug.prepareBunScriptGate ||
      !debug.releaseBunScriptGate
    )
      throw new Error(
        'The debugger or launch lacks Bun script entry-gate support.',
      )
    return { debug, holdToken }
  }

  /** Executes phase 1 of the Bun entry gate, ensuring `onGatePaused` runs once captured and preserving post-capture gate failures over concurrent exits. */
  private async runBunScriptGatePhase(
    debug: NodeServerDebugger,
    holdToken: string,
    server: OwnedNodeProcess,
    launched: ResolvedNodeServerLaunch,
    stops: NodeServerStopTarget[],
    attachSignal: AbortSignal,
    preparation: NodeProcessPreparation,
  ) {
    let gateCaptured = false
    const notifyGatePaused = (): void => {
      if (gateCaptured) return
      gateCaptured = true
      preparation.onGatePaused?.()
    }
    try {
      const outcome = await this.step(
        'preparing the Bun script entry gate',
        () =>
          debug.prepareBunScriptGate!({
            holdToken,
            entryFile: launched.entry,
            stopFiles: stops.map((stop) => stop.file),
            signal: attachSignal,
            beforeHoldRelease: async (gateSignal) => {
              await preparation.revalidateBeforeRelease?.(gateSignal)
              gateSignal.throwIfAborted()
              await this.verifyOsProcessWorkingFolder(
                server.pid,
                launched.packageRoot,
              )
              gateSignal.throwIfAborted()
            },
            onHoldReleaseDispatched: () => {
              this.assertBunScriptRuns(
                server,
                'before its pre-entry hold was released',
              )
              this.holdReleased = true
              preparation.onHoldReleaseDispatched?.()
            },
            onHoldReleaseNotExecuted: () => {
              this.holdReleased = false
              this.markBunPreparationErrorIfLive()
              preparation.onHoldReleaseNotExecuted?.()
            },
            onGatePaused: notifyGatePaused,
          }),
      )
      if (outcome.outcome === 'paused') notifyGatePaused()
      return outcome
    } catch (error) {
      if (gateCaptured) this.markBunPreparationErrorIfLive()
      throw error
    }
  }

  /** Executes phase 2 of the Bun entry gate, re-verifying all declared stop bindings right before opening the run window and continuing/promoting the gate pause. */
  private async releaseVerifiedBunScriptGate(
    debug: NodeServerDebugger,
    stops: NodeServerStopTarget[],
    signal: AbortSignal,
    preparation: NodeProcessPreparation,
  ): Promise<void> {
    let beforeReleaseInvoked = false
    const invokeBeforeRelease = (): void => {
      if (beforeReleaseInvoked) return
      beforeReleaseInvoked = true
      this.assertStopsStillBound(debug, stops, 'script')
      preparation.beforeRelease?.()
    }
    try {
      await this.step(`releasing the ${this.words.noun}`, () =>
        debug.releaseBunScriptGate!(signal, {
          onBeforeRelease: invokeBeforeRelease,
        }),
      )
      invokeBeforeRelease()
    } catch (error) {
      this.markBunPreparationErrorIfLive()
      throw error
    }
  }

  /** Marks a Bun preparation failure to be preserved over a concurrent exit only while the run is live and not externally stopped or failed by another non-exit failure. */
  private markBunPreparationErrorIfLive(): void {
    if (
      this.currentLifecycle === 'live' &&
      (!this.abort.signal.aborted ||
        this.currentRunFailure?.code === 'SERVER_EXITED')
    )
      this.preserveBunPreparationError = true
  }

  /** Cross-checks the launched Bun process's OS-level working directory via `readProcessCwd` against `expectedPackageRoot` so JS `process.cwd()` tampering cannot spoof cwd verification. */
  private async verifyOsProcessWorkingFolder(
    pid: number | undefined,
    expectedPackageRoot: string,
  ): Promise<void> {
    if (pid === undefined) return
    const observedCwd = await this.dependencies
      .readProcessCwd(pid)
      .catch(() => undefined)
    if (observedCwd === undefined) return
    const [canonicalObserved, canonicalExpected] = await Promise.all([
      realpath(observedCwd).catch(() => resolve(observedCwd)),
      realpath(expectedPackageRoot).catch(() => resolve(expectedPackageRoot)),
    ])
    if (canonicalObserved !== canonicalExpected) {
      this.markBunPreparationErrorIfLive()
      throw new Error(
        'The Bun script working folder moved from the expected package root before its pre-entry hold was released.',
      )
    }
  }

  /** Confirms a Bun script actually exited naturally after its pre-entry hold released; fails preparation if aborted, if sources drifted/escaped, or if the debug session ended while the process is still running. */
  private async finishBunScriptNaturalExitAfterHold(
    server: OwnedNodeProcess,
    preparation: NodeProcessPreparation,
    signal: AbortSignal,
  ): Promise<void> {
    const naturalExit = await this.confirmNaturalExitAfterHold(server, signal)
    signal.throwIfAborted()
    if (this.currentLifecycle !== 'live')
      throw new Error(
        'The run was stopped while waiting for the Bun script exit.',
      )
    if (!naturalExit) {
      this.markBunPreparationErrorIfLive()
      throw this.stepFailed(
        'waiting for the Bun script entry gate',
        new Error(
          'The debug session ended before the Bun script reached its entry gate.',
        ),
      )
    }
    try {
      await this.revalidateBunNaturalExitWithinDeadline(preparation, signal)
    } catch (error) {
      this.markBunPreparationErrorIfLive()
      throw error
    }
    signal.throwIfAborted()
    this.released = true
    this.prepared = true
    await preparation.afterRelease()
  }

  /** Bounds post-exit Bun source revalidation on the run's clock with an abortable signal so a stalled filesystem check never hangs preparation or leaves history unclosed. */
  private async revalidateBunNaturalExitWithinDeadline(
    preparation: NodeProcessPreparation,
    signal: AbortSignal,
  ): Promise<void> {
    const revalidate = preparation.revalidateBeforeRelease
    if (!revalidate) return
    const revalidationAbort = new AbortController()
    const abortFromParent = (): void => revalidationAbort.abort(signal.reason)
    if (signal.aborted) revalidationAbort.abort(signal.reason)
    else signal.addEventListener('abort', abortFromParent, { once: true })
    let cancelTimer = (): void => undefined
    const timeout = new Promise<never>((_, reject) => {
      cancelTimer = this.clock.set(() => {
        const error = this.stepFailed(
          'revalidating script sources after the Bun script exited',
          new Error(
            `Revalidating the Bun script's sources did not finish within ${NODE_SERVER_STOP_DEADLINE_MS / 1000} s after the script exited.`,
          ),
        )
        revalidationAbort.abort(error)
        reject(error)
      }, NODE_SERVER_STOP_DEADLINE_MS)
    })
    const work = revalidate(revalidationAbort.signal)
    // Prevent an unhandled rejection if stalled revalidation settles after the deadline already lost the race.
    work.catch(() => undefined)
    try {
      await Promise.race([work, timeout])
    } finally {
      cancelTimer()
      signal.removeEventListener('abort', abortFromParent)
    }
  }

  /** Reads an already-observed exit event or waits up to {@link NODE_SERVER_EXIT_SETTLE_MS} on the run's clock (aborted promptly on `signal`) for the process exit event after hold release. */
  private async confirmNaturalExitAfterHold(
    server: OwnedNodeProcess,
    signal: AbortSignal,
  ): Promise<NodeServerExit | undefined> {
    signal.throwIfAborted()
    const immediate = server.exitedEvent?.() ?? server.exited()
    if (immediate) return immediate
    const exitPromise = server.whenExitEvent?.() ?? server.whenExited()
    let cancelTimer = (): void => undefined
    let onAbort = (): void => undefined
    const timeoutOrAbort = new Promise<undefined>((resolve) => {
      const done = (): void => resolve(undefined)
      cancelTimer = this.clock.set(done, NODE_SERVER_EXIT_SETTLE_MS)
      onAbort = done
      signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      return await Promise.race([exitPromise, timeoutOrAbort])
    } finally {
      cancelTimer()
      signal.removeEventListener('abort', onAbort)
    }
  }

  /**
   * Refuses a Bun script that has ended, before its hold is released and around the arming of its stops; an exit event that was observed counts before the process reads as exited.
   * @param server - The script's process.
   * @param moment - When it ended, as the refusal says it.
   * @throws The refusal once the script has ended.
   * @example this.assertBunScriptRuns(server, 'before its pre-entry hold was released')
   */
  private assertBunScriptRuns(server: OwnedNodeProcess, moment: string): void {
    if (server.exitedEvent?.() ?? server.exited())
      throw new Error(`The Bun script exited ${moment}.`)
  }

  /**
   * Refuses a server that has ended, before and after {@link armDeferredStops} arms its stops.
   * @param server - The run's process, if it has one.
   * @throws The server's exit with its last output ({@link serverExitedError}).
   * @example this.assertServerRuns(this.server)
   */
  private assertServerRuns(server: OwnedNodeProcess | undefined): void {
    const exit = server?.exited()
    if (server && exit)
      throw serverExitedError(exit, server.output(), this.input.workspace)
  }

  /** Arms and verifies every declared stop while Bun is paused at its entry gate, re-reading current bindings before returning. */
  private async armStopsAtBunScriptGate(
    server: OwnedNodeProcess,
    stops: NodeServerStopTarget[],
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted()
    const debug = this.requireDebugger()
    try {
      const armed = await this.step('arming the declared stops', async () => {
        const whileArming = 'while Codebook was arming declared stops'
        signal.throwIfAborted()
        this.assertBunScriptRuns(server, whileArming)
        const answered = await debug.armStops(stops, signal)
        this.assertEveryStopBound(stops, answered, 'script')
        this.assertStopsStillBound(debug, stops, 'script')
        this.assertBunScriptRuns(server, whileArming)
        return answered
      })
      this.applyBoundLines(armed)
    } catch (error) {
      this.markBunPreparationErrorIfLive()
      throw error
    }
  }

  /**
   * Arms the stops a Bun launch deferred, once the owner knows the server is up (its port listens) and before any request is sent.
   *
   * Why it exists: Bun has no paused entry, and js-debug's first breakpoint of a not yet loaded TypeScript file is a guess at the source line that it replaces once the file's source map is known; Bun removes the replacement with the guess when both bind the same place, so a stop armed before the load could silently never pause (Cycle 0152 probe E1-M2). Once the files are loaded, each stop is set once, at its mapped place.
   * When it runs: called by the node-server run when its readiness check passed, before the run is marked prepared; a node launch armed its stops at the entry pause already, so the call does nothing.
   * @throws The typed error of the arming step: a stop that binds elsewhere or not at all.
   * @example await core.armDeferredStops()
   */
  async armDeferredStops(): Promise<void> {
    const stops = this.deferredStops
    if (!stops) return
    this.deferredStops = undefined
    const signal = AbortSignal.any([
      this.abort.signal,
      AbortSignal.timeout(NODE_TEST_ATTACH_TIMEOUT_MS),
    ])
    // An exit of the server from here on fails the start promptly instead of waiting for the arming deadline.
    this.armingDeferredStops = true
    const armed = await this.step('arming the declared stops', async () => {
      const server = this.server
      this.assertServerRuns(server)
      const debug = this.requireDebugger()
      const answered = await debug.armStops(stops, signal)
      // The server already runs its code, so a stop the debugger left unverified now never binds: the run ends before its request.
      this.assertEveryStopBound(stops, answered)
      // A stop the adapter withdrew after it verified it is read again right before the run is marked prepared.
      this.assertStopsStillBound(debug, stops)
      // A server that exited meanwhile must not be published as ready.
      this.assertServerRuns(server)
      return answered
    }).finally(() => {
      this.armingDeferredStops = false
    })
    this.lateArmedStops = stops
    this.applyBoundLines(armed)
    this.record('node-server.stops-armed-after-listen', {
      stops: armed.length,
    })
  }

  /**
   * Tells whether the run may not write its request right now: the bound debug session ended, a pause the run has not heard of yet (any runtime), or, for a Bun run, a declared stop the debugger withdrew since the run was prepared.
   *
   * Why it exists: a pause that arrived before the request must be classified before the request opens its window, on a node server as on Bun: the adapter already knows execution stopped while the run still reads the stack, so the learner's pause would otherwise be followed by a state-changing write. A Bun run also re-reads its late-armed bindings, because it arms after the server runs and the request is sent later (after a confirmation, or after the sign-in); a request that runs with an unbound stop changes data without the promised observation.
   * When it runs: called by the node-server run right before it writes the declared request's bytes, the one after the sign-in included.
   * @returns The sentence to refuse the request with ({@link unboundBunStopText} for the first unbound Bun stop), or `undefined` when the request may go.
   * @example this.requestRefusalNow() // => 'Declared stop 1 at src/routes/users.ts:14 did not bind on Bun: …'
   */
  requestRefusalNow(): string | undefined {
    const debug = this.requireDebugger()
    // The editor ends the debug session before the run learns whether the server exited: nothing observes a request written now.
    if (debug.boundSessionEnded?.())
      return 'The debug session of the server ended, so the request was not sent.'
    // The unbound-stop check belongs to a Bun launch, which arms after the server runs; a node launch armed before its release.
    const stops = this.lateArmedStops
    if (stops) {
      const current = debug.currentlyBoundStops?.() ?? []
      const unbound = stops.find(
        (stop) =>
          !current.some(
            (arm) =>
              arm.declaredStopIndex === stop.declaredStopIndex &&
              isBoundAsDeclared(arm, stop),
          ),
      )
      if (unbound) return unboundBunStopText(unbound)
    }
    // A pause the run has not heard of yet may be older than the request: the request waits for its classification.
    if (debug.hasUnreportedPause()) return NODE_SERVER_PAUSE_BEING_READ_TEXT
    return undefined
  }

  /**
   * Refuses missing, duplicate, unexpected, unbound, or moved answers for late-armed Bun stops; called by {@link armDeferredStops} and {@link armStopsAtBunScriptGate} for both the arming answer and the binding re-read.
   * @param stops - The declared stops.
   * @param answered - The debugger's answer per stop.
   * @param runKind - Whether wording names a server or script run.
   * @throws The unbound-stop sentence ({@link unboundBunStopText}) or an arming mismatch error.
   * @example this.assertEveryStopBound(stops, [{ declaredStopIndex: 0, boundLine: 14 }])
   */
  private assertEveryStopBound(
    stops: NodeServerStopTarget[],
    answered: NodeServerArmedStop[],
    runKind: 'server' | 'script' = 'server',
  ): void {
    const expectedIndices = new Set(stops.map((stop) => stop.declaredStopIndex))
    const byIndex = new Map<number, NodeServerArmedStop>()
    for (const answer of answered) {
      if (!expectedIndices.has(answer.declaredStopIndex))
        throw new Error(
          `The debugger reported an unexpected stop index (${answer.declaredStopIndex}) while arming declared stops.`,
        )
      if (byIndex.has(answer.declaredStopIndex))
        throw new Error(
          `The debugger reported duplicate arming answers for declared stop ${answer.declaredStopIndex + 1}.`,
        )
      byIndex.set(answer.declaredStopIndex, answer)
    }
    for (const stop of stops) {
      const answer = byIndex.get(stop.declaredStopIndex)
      if (!answer || answer.boundLine === undefined)
        throw new Error(unboundBunStopText(stop, runKind))
      if (!isBoundAsDeclared(answer, stop))
        throw new Error(
          `Declared stop ${stop.declaredStopIndex + 1} at ${stop.path}:${stop.line} bound to line ${answer.boundLine} instead of its declared line.`,
        )
    }
  }

  /**
   * Reads the stops' bindings once more and refuses one the adapter withdrew after it answered the arming; called by {@link armDeferredStops}, {@link armStopsAtBunScriptGate} and right before the gate's release. A debugger that cannot re-read them passes.
   * @param debug - The run's debugger.
   * @param stops - The declared stops.
   * @param runKind - Whether wording names a server or script run.
   * @throws What {@link assertEveryStopBound} throws for the bindings that stand now.
   * @example this.assertStopsStillBound(debug, stops, 'script')
   */
  private assertStopsStillBound(
    debug: NodeServerDebugger,
    stops: NodeServerStopTarget[],
    runKind?: 'server' | 'script',
  ): void {
    const current = debug.currentlyBoundStops?.()
    if (current) this.assertEveryStopBound(stops, current, runKind)
  }

  /**
   * The debugger, which exists once the stops are resolved.
   * @returns The run's debugger.
   * @throws When the stops are not resolved yet.
   */
  requireDebugger(): NodeServerDebugger {
    if (!this.debug) throw new Error('The run has no debugger yet.')
    return this.debug
  }

  /**
   * Checks everything that needs no process: the cited sources on disk and in the editor (D12), and creates the run's debugger.
   * @returns The declared stops as the debugger arms them.
   */
  private async checkBeforeSpawning(
    preparation: NodeProcessPreparation,
    signal: AbortSignal,
  ): Promise<NodeServerStopTarget[]> {
    const { workspace, runId } = this.input
    const stops = await preparation.resolveStops()
    signal.throwIfAborted()
    this.stopViews = stops.map((stop) => ({
      declaredStopIndex: stop.declaredStopIndex,
      path: stop.path,
      declaredLine: stop.line,
    }))
    this.debug = this.dependencies.createDebugger({
      runId,
      workspace,
      citedSources: this.input.citedSources,
      stops,
      record: (type, detail) => this.record(type, detail),
      ...(this.input.options?.stopsJudgedByArrivalWindow
        ? { stopsJudgedByArrivalWindow: true }
        : {}),
      ...(this.input.maskKnownText
        ? { maskKnownText: this.input.maskKnownText }
        : {}),
    })
    // An editor document that differs from the article's cited source refuses the start before anything is spawned.
    this.debug.assertSourcesUnchanged()
    return stops
  }

  /**
   * The roots hidden in the process's output and the owner's text: the service's full set, else the workspace and the home directory. Computed once and frozen for the run, so the output stage, the response sanitizer and the history all hide one set (a folder added mid-run is hidden from the next run on).
   * @returns The frozen roots.
   */
  privateRoots(): CauseRoots {
    this.frozenPrivateRoots ??=
      this.input.privateRoots ?? causeRootsFor([], this.input.workspace)
    return this.frozenPrivateRoots
  }

  /** Starts the process and the watch on its exit; the owner's claim on its resources starts from here. */
  private async launchServer(
    launched: ResolvedNodeServerLaunch,
    preparation: NodeProcessPreparation,
  ): Promise<OwnedNodeProcess> {
    const server = await this.dependencies.launch(
      {
        ...launched,
        workspace: this.input.workspace,
        node: this.dependencies.node,
        // The workspace and the home directory are hidden in the server's output even where a chunk boundary cuts one.
        privateRoots: this.privateRoots(),
        // The owner's secret values (a run with sign-in) are masked statefully in the output as well.
        ...(this.input.knownValues
          ? { knownValues: this.input.knownValues }
          : {}),
        ...(this.input.keepsArrivalOrder ? { keepsArrivalOrder: true } : {}),
        ...(this.input.bunScriptHoldToken
          ? { bunScriptHoldToken: this.input.bunScriptHoldToken }
          : {}),
        ...(this.input.dropInspectorLines ? { dropInspectorLines: true } : {}),
      },
      (type, detail) => this.record(type, detail),
      (event) => this.hooks.onProcessOutput(event),
    )
    this.server = server
    preparation.afterLaunch?.(server)
    void server.whenExited().then((exit) => this.onServerExit(exit))
    // The leader's start identifies the group for a retried stop; it is read while the server still waits paused for the debugger, and read again before the attach when this read fails.
    this.launchedStartedAt =
      server.pid === undefined
        ? undefined
        : await this.dependencies
            .readProcessStart(server.pid)
            .catch(() => undefined)
    return server
  }

  /**
   * The launched process's pid and process group.
   * @param server - The launched process.
   * @returns Its pid and process group.
   * @throws `RUNTIME_FAILED` when the process never started and has none.
   */
  identityOf(server: OwnedNodeProcess): {
    pid: number
    processGroup: number
  } {
    const { pid, processGroup } = server
    if (pid === undefined || processGroup === undefined)
      throw new StudyError(
        'RUNTIME_FAILED',
        `The ${this.words.profile} run failed while starting the ${this.words.noun}: the process has no pid.`,
      )
    return { pid, processGroup }
  }

  /**
   * Lets the debugger go of a process that printed Node's notice, when it is really finished: it listens on nothing but its inspector. A lookup that cannot answer lets nothing go.
   * Called by the owner when its output stage saw the notice.
   */
  async releaseFinishedServer(): Promise<void> {
    const pid = this.server?.pid
    if (pid === undefined) return
    const ports = await this.dependencies
      .readListeningPorts(pid)
      .catch(() => undefined)
    if (!ports || ports.some((port) => port !== this.currentInspectorPort))
      return
    await this.debug?.release().catch(() => undefined)
  }

  /** Waits for the inspector endpoint, records the orphan entry, attaches the debugger, and subscribes run handlers. */
  private async attachInspectorAndSubscribe(
    server: OwnedNodeProcess,
    packageRoot: string,
    signal: AbortSignal,
    runtime: ServerRuntime,
    bunScriptMode: boolean,
  ): Promise<void> {
    const debug = this.requireDebugger()
    const { pid, processGroup } = this.identityOf(server)
    // Reject immediately if the run already aborted before awaiting the inspector endpoint.
    signal.throwIfAborted()
    const endpoint = await this.step('waiting for the inspector endpoint', () =>
      server.inspectorEndpoint(signal),
    )
    this.currentInspectorPort = Number(new URL(endpoint).port)
    // The record is written before the attach, while the server waits paused: a window that dies now leaves a record the next activation reaps.
    await this.rememberLaunchedProcess(server, packageRoot)
    await this.step('attaching the debugger', () =>
      debug.attach({
        endpoint,
        packageRoot,
        pid,
        processGroup,
        signal,
        runtime,
        ...(bunScriptMode ? { bunScriptMode: true } : {}),
      }),
    )
    this.record('node-server.attached', { pid })
    debug.subscribe({
      onArrival: (token) => this.onDebuggerArrival(token),
      onPause: (pause) => this.onDebuggerPause(pause),
      onResume: (token) => this.onDebuggerResume(token),
      onStopsPlaced: (stops) => this.onStopsPlaced(stops),
      onEnd: (reason) => void this.onDebuggerEnd(reason),
    })
  }

  /** Attaches the debugger, verifies the inspector, listens to its pauses and arms every declared stop; a Bun server launch defers the arming to {@link armDeferredStops}. */
  private async attachAndArm(
    server: OwnedNodeProcess,
    packageRoot: string,
    stops: NodeServerStopTarget[],
    signal: AbortSignal,
    runtime: ServerRuntime,
  ): Promise<void> {
    const debug = this.requireDebugger()
    await this.attachInspectorAndSubscribe(
      server,
      packageRoot,
      signal,
      runtime,
      false,
    )
    // A Bun launch arms its stops once the server listens, before any request (no entry pause holds it).
    if (runtime === 'bun') {
      this.deferredStops = stops
      return
    }
    // Every declared stop is armed before the server is released (D7).
    signal.throwIfAborted()
    const armed = await this.step('arming the declared stops', () =>
      debug.armStops(stops, signal),
    )
    this.applyBoundLines(armed)
  }

  /** Copies the lines the debugger bound the stops to into the view, with why a stop it put elsewhere holds. A stop that is bound nowhere now, as at the end of the run, keeps what was known. */
  private applyBoundLines(armed: NodeServerArmedStop[]): void {
    for (const { declaredStopIndex, boundLine, heldBecause } of armed) {
      const view = this.stopViews[declaredStopIndex]
      if (!view || boundLine === undefined) continue
      view.boundLine = boundLine
      if (heldBecause === undefined) delete view.heldBecause
      else view.heldBecause = heldBecause
    }
  }

  /** The debugger's news of where the stops stand (its `onStopsPlaced`): a module that loads late binds its stops only then. */
  private onStopsPlaced(stops: NodeServerArmedStop[]): void {
    this.applyBoundLines(stops)
    this.notify()
  }

  /** Records the launched process for the orphan sweep of the next activation; a start time that cannot be read leaves no record, which the sweep could not match. */
  private async rememberLaunchedProcess(
    server: OwnedNodeProcess,
    packageRoot: string,
  ): Promise<void> {
    const { pid, processGroup } = this.identityOf(server)
    const leaderStartedAt =
      this.launchedStartedAt ?? (await this.dependencies.readProcessStart(pid))
    this.launchedStartedAt = leaderStartedAt
    if (leaderStartedAt === undefined) return
    // Do not write an orphan record after a stop has already aborted preparation and cleared the store.
    this.abort.signal.throwIfAborted()
    const write = this.step('recording the launched process', () =>
      this.dependencies.rememberProcess({
        runId: this.input.runId,
        pid,
        processGroup,
        leaderStartedAt,
        cwd: packageRoot,
        inspectorPort: this.currentInspectorPort ?? 0,
        declaredPort: this.input.declaredPort,
      }),
    )
    this.rememberingProcess = write
    try {
      await write
    } finally {
      if (this.rememberingProcess === write) this.rememberingProcess = undefined
    }
  }

  // ---------------------------------------------------------------- failures

  /**
   * The process exited by itself (or its debug session ended): before readiness the preparation reports it, afterwards it is the run's failure.
   * @param exit - How the process ended.
   */
  onServerExit(exit: NodeServerExit): void {
    // A Bun launch's late arming counts as prepared for an exit: the start fails at once.
    if (
      this.currentLifecycle !== 'live' ||
      !(this.prepared || this.armingDeferredStops) ||
      !this.server
    )
      return
    this.failRun(
      serverExitedError(exit, this.server.output(), this.input.workspace),
    )
  }

  /** The debug session ended while the run lived: an exit of the server explains it, else the session was ended from outside. */
  private async onDebuggerEnd(reason: string): Promise<void> {
    if (this.currentLifecycle !== 'live') return
    const exit = await this.settledExit()
    if (exit && this.server) {
      this.onServerExit(exit)
      return
    }
    // The owner may keep a session that ended while its process lives as its own matter (a script run bounds it by a deadline).
    if (this.hooks.onDebuggerSessionEnded?.(reason)) return
    this.failRun(
      this.stepFailed(
        'watching the debug session',
        new Error(`The debug session ended: ${reason}`),
      ),
    )
  }

  /**
   * Records a failure that ends the run; the first one stands. After readiness the run closes itself (the service stops it too); before, the preparation reports it.
   * @param error - The typed failure.
   * @example this.failRun(new StudyError('PAUSE_HOLD_EXPIRED', '…'))
   */
  failRun(error: StudyError): void {
    if (this.currentRunFailure || this.currentLifecycle !== 'live') return
    this.currentRunFailure = error
    this.freezeElapsed()
    this.record('node-server.failure', {
      code: error.code,
      cause: error.causeDetail,
    })
    this.notify()
    if (this.prepared) void this.stop().catch(() => undefined)
    else this.abort.abort(error)
  }

  /** Milliseconds since the launch, the one clock every entry of the history carries; the seal reads it for the end entry's time. It stops moving once the run's end is known (a stop admitted, or the failure that ends the run). */
  elapsedSinceLaunchMs(): number {
    return this.frozenElapsedMs ?? this.server?.elapsedMs() ?? 0
  }

  /** Freezes the run's clock at the first moment its end is known; later calls keep the first time. */
  private freezeElapsed(): void {
    this.frozenElapsedMs ??= this.server?.elapsedMs() ?? 0
  }

  // ---------------------------------------------------------------- pauses

  /**
   * Starts holding for a native pause: the running-time limits stop counting and the pause-hold bound runs. The hold counts from the arrival of the native stop, when the debugger reported one.
   * @param pause - The native pause.
   */
  private beginHold(pause: NodeServerDebuggerPause): void {
    this.hooks.holdLimits()
    this.nativeHolds.set(pause.token, {
      sessionId: pause.sessionId,
      threadId: pause.threadId,
      sinceMs: this.arrivingStops.get(pause.token) ?? this.clock.now(),
      cancelBound: this.clock.set(
        () => this.expireHold(),
        REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
      ),
    })
  }

  /**
   * Ends the hold of a native pause, once: a confirmed resume, a newer stop of its thread and the run's end all come here.
   * @param token - The native pause.
   * @returns `false` when it held nothing any more.
   */
  private endHold(token: number): boolean {
    const hold = this.nativeHolds.get(token)
    if (!hold) return false
    hold.cancelBound()
    this.nativeHolds.delete(token)
    this.tellHold(hold, this.goingOn.delete(token) ? 'went-on' : 'continued')
    this.hooks.releaseLimits()
    return true
  }

  /** Tells the owner how long a captured stop held the process; a pause without a capture is nobody's evidence. */
  private tellHold({ capture, sinceMs }: NativeHold, until: HoldEnd): void {
    if (!capture) return
    const heldMs = Math.round(this.clock.now() - sinceMs)
    capture.heldMs = heldMs
    this.hooks.onStopHeld?.(this.elapsedSinceLaunchMs(), {
      capture,
      heldMs,
      until,
    })
  }

  /**
   * A native stop arrived and the debugger began to read it (the debugger's `onArrival`): the running-time limits stop counting until the run hears the stop classified ({@link onDebuggerPause}) or ended before that ({@link onDebuggerResume}).
   * Why it exists: the hold of a pause begins only once its classification reaches the run ({@link beginHold}), and the server is paused from the arrival on while the debugger reads the stop's stack and request context (up to {@link NODE_SERVER_REQUEST_CONTEXT_TIMEOUT_MS} for the context alone); counted, that time failed a request near its budget with `REQUEST_TIMEOUT` while the server stood at the right line.
   * @param token - The native stop.
   * @example this.onDebuggerArrival(3) // the request's running time stops counting until stop 3 is reported, runs on or is replaced
   */
  private onDebuggerArrival(token: number): void {
    if (this.currentLifecycle !== 'live' || this.arrivingStops.has(token))
      return
    this.arrivingStops.set(token, this.clock.now())
    const requestsOut = this.hooks.requestsOut?.()
    if (requestsOut) this.requestsOutAtArrival.set(token, requestsOut)
    this.hooks.holdLimits()
  }

  /** Ends the hold a stop's arrival began ({@link onDebuggerArrival}); a stop without one changes nothing. */
  private endArrivalHold(token: number): void {
    this.requestsOutAtArrival.delete(token)
    if (this.arrivingStops.delete(token)) this.hooks.releaseLimits()
  }

  /** A pause lasted past the hold bound: the run ends and, per D14, the paused code is killed, never resumed. */
  private expireHold(): void {
    this.holdExpired = true
    this.failRun(
      new StudyError(
        'PAUSE_HOLD_EXPIRED',
        `The ${this.words.noun} stayed paused for more than ${REPOSITORY_PAUSE_HOLD_TIMEOUT_MS / 1_000} s, so Codebook ended the run without resuming the paused code.`,
      ),
    )
  }

  /**
   * Tells which kind of pause a native pause is.
   * Inside a window of the run, the request in whose async context a declared stop ran decides first ({@link requestContextVerdictOf}); the window's timing decides only when that context cannot tell.
   * @param pause - The debugger's report.
   * @returns
   * - `learner` for a pause that is no hit of a declared stop, or one the learner asked for (the Pause button) whatever line it landed on
   * - `start-hit` for a declared stop hit before the run was prepared
   * - `sign-in-hit` for one hit whose work the sign-in request's own context started, or, when the context cannot tell, one hit while the owner's sign-in request is out
   * - `other-request-hit` for a hit of a stop that belongs to another request than the one whose work reached it (a run with several requests)
   * - `request-hit` with `attribution: 'request'` for one hit whose work the declared request's own context started, once the sign-in is over; with `attribution: 'timing'`, when the context cannot tell, for one hit inside the owner's window, or one that arrived inside it whatever the window says by the time its stack was read
   * - `unattributed` for one hit outside the window, one that arrived before the request's first byte was written (the attribution of the arrival moment, never re-derived from the later request state), one inside the window whose work no request of the run started, or one whose context reads as the declared request's while the sign-in is out (Codebook has not sent it then)
   */
  private classify(pause: NodeServerDebuggerPause): PauseClassification {
    if (pause.declaredStopIndex === undefined) return { kind: 'learner' }
    // A stop the learner asked for (the Pause button) is the learner's on any line, before the start, sign-in or request rules: Codebook never resumes it.
    if (pause.learnerRequested) return { kind: 'learner' }
    if (!this.prepared) return { kind: 'start-hit' }
    // The debugger judged the window when the stop arrived: a stop outside it is not the request's, however long the classification took.
    if (pause.inRequestWindowAtStop === false) return { kind: 'unattributed' }
    // The sign-in phase of the arrival moment decides, as the window does; a debugger that reports none leaves it to the run's state now.
    const inSignInAtStop = pause.inSignInAtStop ?? this.hooks.inSignIn?.()
    // The request whose handling started the stopped work decides before any timing: a timer of the sign-in or a background job is no work of the declared request, and while the sign-in is out no work is.
    const verdict = this.requestContextVerdictOf(pause, inSignInAtStop)
    if (verdict) return this.classifyByContext(pause, verdict)
    if (inSignInAtStop) return { kind: 'sign-in-hit' }
    // A hit that arrived inside the request's window is the request's, even when the response settled before the stack read finished: the arrival evidence is positive, and the request's later end says nothing against it.
    if (pause.inRequestWindowAtStop === true || this.hooks.inWindow())
      return this.classifyByTiming(pause)
    return { kind: 'unattributed' }
  }

  /**
   * Turns what the request's own context says about a stop into its classification, naming the request in a run with several.
   * Called by {@link classify}.
   * @param pause - The debugger's report, with the context it read.
   * @param verdict - What the context says ({@link requestContextVerdictOf}).
   * @returns The classification; in a run with one request the hit carries no number, as in every version before.
   * @example this.classifyByContext(pause, 'declared') // => { kind: 'request-hit', cause: { attribution: 'request', requestNumber: 2 } }
   */
  private classifyByContext(
    pause: NodeServerDebuggerPause,
    verdict: RequestContextVerdict,
  ): PauseClassification {
    const context = pause.requestContext
    if (
      verdict !== 'declared' ||
      !this.hooks.requestsOut ||
      context?.kind !== 'read'
    )
      return CLASSIFICATION_OF_CONTEXT[verdict]
    const requestNumber = declaredRequestNumberOf(
      context.context,
      this.input.runId,
    )
    return this.hitOf(pause, {
      attribution: 'request',
      ...(requestNumber === undefined ? {} : { requestNumber }),
    })
  }

  /**
   * Classifies a stop inside the window whose context cannot tell whose work it is, by the requests that were out when it arrived.
   * Called by {@link classify}. One request out is the likely origin; with several out nobody can tell, so the hit names them all and none as its own.
   * @param pause - The debugger's report.
   * @returns A hit by timing; `unattributed` when no request was out (between two requests of a run with several).
   * @example this.classifyByTiming(pause) // => { kind: 'request-hit', cause: { attribution: 'timing', openRequests: [1, 2] } }
   */
  private classifyByTiming(
    pause: NodeServerDebuggerPause,
  ): PauseClassification {
    const requestsOut =
      this.requestsOutAtArrival.get(pause.token) ?? this.hooks.requestsOut?.()
    if (!requestsOut) return REQUEST_HIT_BY_TIMING
    const [requestNumber, ...others] = requestsOut
    if (requestNumber === undefined) return { kind: 'unattributed' }
    return this.hitOf(pause, {
      attribution: 'timing',
      ...(others.length === 0
        ? { requestNumber }
        : { openRequests: [...requestsOut] }),
    })
  }

  /** A hit of a declared stop by a known cause: captured, or passed when the stop belongs to another request. @example this.hitOf(pause, { attribution: 'request', requestNumber: 1 }).kind // => 'other-request-hit' for a stop with afterRequest 2 */
  private hitOf(
    pause: NodeServerDebuggerPause,
    cause: NodeServerStopCause,
  ): PauseClassification {
    const isPassed =
      pause.declaredStopIndex !== undefined &&
      this.hooks.passesStop?.(pause.declaredStopIndex, cause) === true
    return { kind: isPassed ? 'other-request-hit' : 'request-hit', cause }
  }

  /**
   * Reads what the request's own context says about a declared stop inside a window of the run.
   * Why it exists: the debugger reads the context on the paused frame (Issue 388, O1), and a stop the run judges without arrival evidence counts only while its window is open now, as a hit by timing must; a stop outside every window stays outside whatever its context says, so no capture follows the request's end.
   * Called by {@link classify} after the window-closed rule.
   * @param pause - The debugger's report, with the request-context answer it read.
   * @param inSignInAtStop - Whether the owner's sign-in request was out when the stop arrived: a declared request's context then reads as outside the request ({@link requestContextVerdict}).
   * @returns The verdict ({@link requestContextVerdict}); `undefined` when the context cannot tell or the window is closed now for a stop without arrival evidence.
   * @example this.requestContextVerdictOf({ ...pause, inRequestWindowAtStop: true, requestContext: { kind: 'read', context: 'run-1/sign-in', seen: ['run-1/sign-in'] } }, true) // => 'sign-in'
   */
  private requestContextVerdictOf(
    pause: NodeServerDebuggerPause,
    inSignInAtStop: boolean | undefined,
  ): RequestContextVerdict | undefined {
    // Without arrival evidence the window as it stands now must be open, as for a hit tied by timing.
    if (pause.inRequestWindowAtStop === undefined && !this.hooks.inWindow())
      return undefined
    return requestContextVerdict(pause.requestContext, this.input.runId, {
      inSignInAtStop,
    })
  }

  /** A native pause after the entry pause (the debugger's `onPause`); the hold its arrival began ends once it is classified, after its own hold, if it has one, began. */
  private onDebuggerPause(pause: NodeServerDebuggerPause): void {
    // D14 v3 for a pause that arrives after the stop was admitted: whatever it is (a declared stop, the learner's, inside the request or not), the detach would resume it, so the group is killed first.
    if (this.currentLifecycle === 'stopping') {
      this.killFirst = true
      // A detach already under way would resume this pause: the group is ended now.
      this.killDuringDetach()
    }
    try {
      if (this.currentLifecycle !== 'live') return
      this.dropStopsReplacedBy(pause)
      this.generation += 1
      const classification = this.classify(pause)
      if (classification.kind === 'start-hit') {
        this.continueStartHit(pause)
        return
      }
      if (classification.kind === 'sign-in-hit') {
        this.continueSignInHit(pause)
        return
      }
      if (classification.kind === 'other-request-hit') {
        this.continueOtherRequestHit(pause)
        return
      }
      this.beginHold(pause)
      if (pause.declaredStopIndex !== undefined)
        this.ownedHits.set(pause.token, pause.declaredStopIndex)
      if (classification.kind === 'request-hit')
        this.trackCapture(
          this.captureHit(pause, this.generation, classification.cause),
        )
      else this.holdPause(classification.kind, pause)
    } finally {
      // Released last, so no moment of the paused server counts between the arrival's hold and the pause's own.
      this.endArrivalHold(pause.token)
    }
  }

  /**
   * Ends every stop of Codebook's own that a newer stop of the same thread replaces, even while its Continue is reserved or on its way.
   * Why it exists: the debugger's resume notice for the replaced pause is suppressed during the reservation, and a Continue the adapter rejects afterwards cannot make the older stop live again; without this the rejected Continue would leave the replaced pause published, with a hold that expires and kills the run while the learner's newer stop is the only real pause.
   * A stop the learner holds stays theirs until a resume is confirmed.
   * Called by {@link onDebuggerPause} for every pause of a live run.
   * @param pause - The newer stop the debugger reports.
   * @example this.dropStopsReplacedBy({ token: 7, sessionId: 's1', threadId: 1 }) // the stops of thread 1 with a lower token are dropped
   */
  private dropStopsReplacedBy(pause: NodeServerDebuggerPause): void {
    for (const token of [...this.ownedHits.keys()]) {
      const hold = this.nativeHolds.get(token)
      if (
        hold?.sessionId !== pause.sessionId ||
        hold.threadId !== pause.threadId ||
        token >= pause.token ||
        this.heldPauses.has(token)
      )
        continue
      this.withdrawPause(token)
      this.endHold(token)
      this.ownedHits.delete(token)
    }
  }

  /** A declared stop hit before readiness is recorded and continued: the AI can say the request may not reach that line. */
  private continueStartHit(pause: NodeServerDebuggerPause): void {
    const index = pause.declaredStopIndex!
    if (!this.stopsHitAtStart.includes(index)) this.stopsHitAtStart.push(index)
    this.record('node-server.stop-hit-at-start', { declaredStopIndex: index })
    this.resumeWithoutCapture(pause, 'continuing a stop hit before readiness')
  }

  /** A declared stop hit by the sign-in request is recorded and continued without a capture: the session's cookie values are unknown there, and the same stop still pauses during the declared request. */
  private continueSignInHit(pause: NodeServerDebuggerPause): void {
    const index = pause.declaredStopIndex!
    if (!this.stopsHitDuringSignIn.includes(index))
      this.stopsHitDuringSignIn.push(index)
    this.record('node-server.stop-hit-during-sign-in', {
      declaredStopIndex: index,
    })
    this.resumeWithoutCapture(pause, 'continuing a stop hit during the sign-in')
  }

  /** A declared stop reached by work of another request than its own is recorded and continued without a capture. */
  private continueOtherRequestHit(pause: NodeServerDebuggerPause): void {
    const index = pause.declaredStopIndex!
    if (!this.stopsHitByOtherRequests.includes(index))
      this.stopsHitByOtherRequests.push(index)
    this.record('node-server.stop-hit-by-other-request', {
      declaredStopIndex: index,
    })
    this.resumeWithoutCapture(pause, "continuing another request's stop")
  }

  /**
   * Lets an owned hit run on as Codebook's own resume, capturing nothing; at a stop that goes on by itself the learner comes first here too.
   * @param pause - The hit.
   * @param step - The step named when the resume fails the run.
   */
  private resumeWithoutCapture(
    pause: NodeServerDebuggerPause,
    step: string,
  ): void {
    this.ownResumes.add(pause.token)
    this.requireDebugger()
      .resume(pause, this.abort.signal, {
        alone: this.goesOnByItself(pause.declaredStopIndex),
      })
      .catch((error: unknown) => this.onOwnResumeRefused(pause, error, step))
    this.notify()
  }

  /**
   * Handles a Codebook resume that the debugger did not send or that failed: a pause that a later stop replaced ended by itself; a stop that cannot be continued without releasing the learner's pause on another thread stays held for the learner (Codebook never resumes it) and the journal says why; any other failure fails the run.
   * @param pause - The pause Codebook tried to resume.
   * @param error - What the resume threw.
   * @param step - The step named when the resume fails the run.
   */
  private onOwnResumeRefused(
    pause: NodeServerDebuggerPause,
    error: unknown,
    step: string,
  ): void {
    this.ownResumes.delete(pause.token)
    if (!(error instanceof NodeServerResumeRefusedError)) {
      this.failRun(this.stepFailed(step, error))
      return
    }
    if (error.reason === 'superseded' || this.currentLifecycle !== 'live')
      return
    this.holdPauseCodebookCannotResume(pause, error.message)
  }

  /**
   * Holds a stop that Codebook meant to continue but could not without releasing the learner's pause: it is the learner's to continue, so the run reads `learner-paused` and no request is written.
   * @param pause - The stop that stays paused.
   * @param why - The debugger's sentence for the refusal, journaled.
   */
  private holdPauseCodebookCannotResume(
    pause: NodeServerDebuggerPause,
    why: string,
  ): void {
    this.record('node-server.resume-refused', {
      declaredStopIndex: pause.declaredStopIndex,
      cause: why,
    })
    // A start or sign-in hit begins no hold of its own, so the hold bound starts here.
    if (!this.nativeHolds.has(pause.token)) this.beginHold(pause)
    this.holdPause('learner', pause)
  }

  /** A pause that is the learner's, or an owned hit outside the request: held, never resumed. Synthetic/external `sourceURL` paths are masked before storage and journaling, while workspace-backed repository paths stay verbatim. */
  private holdPause(
    kind: 'learner' | 'unattributed',
    pause: NodeServerDebuggerPause,
  ): void {
    const rawPath = pause.location?.path
    const safePath =
      rawPath !== undefined && pause.location?.synthetic
        ? (this.input.maskKnownText?.(rawPath) ?? rawPath)
        : rawPath
    this.heldPauses.set(pause.token, {
      kind,
      reason: pause.reason,
      sessionId: pause.sessionId,
      threadId: pause.threadId,
      path: safePath,
      line: pause.location?.line,
    })
    this.record('node-server.learner-paused', {
      kind,
      reason: pause.reason,
      path: safePath,
      line: pause.location?.line,
      declaredStopIndex: pause.declaredStopIndex,
    })
    this.notify()
  }

  /**
   * Remembers a capture that is being read until it settles.
   * @param work - The capture ({@link captureHit} never rejects).
   */
  private trackCapture(work: Promise<void>): void {
    const tracked = work.finally(() => this.captureWork.delete(tracked))
    this.captureWork.add(tracked)
  }

  /**
   * Tells the history what to wait for before it writes the end of the request: every stop that already arrived is classified and every capture it started has settled, so a hit that arrived inside the request is recorded before the request's response or failure.
   * Why it exists: a stop that arrived before the response but whose stack read finishes after it is still captured live; the history's terminal entry would otherwise be written first and the capture dropped from the saved replay.
   * Called by the node-server run when the response or a failure ends the request.
   * @returns `undefined` when nothing is being read or captured (the entry may be written at once); else a promise that settles when it is safe to write it.
   * @example const after = this.whenArrivedStopsAreRecorded() // history.response(elapsedMs, response, after)
   */
  whenArrivedStopsAreRecorded(): Promise<void> | undefined {
    const debug = this.debug
    if (!debug?.hasUnreportedPause() && this.captureWork.size === 0)
      return undefined
    return (async (): Promise<void> => {
      await debug?.arrivedStopsReported?.()
      // The stops just reported started their captures in this turn.
      while (this.captureWork.size > 0)
        await Promise.allSettled([...this.captureWork])
    })()
  }

  /**
   * Captures a declared stop hit inside the window, up to the capture limit; the hit beyond it retires the owned breakpoints and goes on uncaptured.
   * @param pause - The native pause.
   * @param generation - Its run-wide pause generation.
   * @param cause - Which declared request the hit belongs to and how that is known ({@link classify}).
   */
  private async captureHit(
    pause: NodeServerDebuggerPause,
    generation: number,
    cause: NodeServerStopCause,
  ): Promise<void> {
    try {
      // Decided in the turn the hit arrives: the hits before it that are still being read have their places.
      if (this.takenPlaces >= NODE_SERVER_REQUEST_CAPTURE_LIMIT) {
        await this.continueUncaptured(pause)
        return
      }
      await this.captureInTurn(pause, generation, cause)
    } catch (error) {
      this.onHitFailed(pause, error)
    }
  }

  /**
   * Handles a hit that could not be read, or that Codebook could not let go on: one that a later stop replaced, or that the learner continued, ended by itself; one that the learner has to continue stays held and the journal says why; anything else ends the run.
   * Called by {@link captureHit}, and by {@link startContinue} for a fault of its own.
   * @param pause - The native pause.
   * @param error - What was thrown.
   */
  private onHitFailed(pause: NodeServerDebuggerPause, error: unknown): void {
    if (this.currentLifecycle !== 'live' || !this.nativeHolds.has(pause.token))
      return
    if (error instanceof NodeServerResumeRefusedError) {
      this.ownResumes.delete(pause.token)
      if (error.reason !== 'superseded')
        this.holdPauseCodebookCannotResume(pause, error.message)
      return
    }
    this.failRun(
      error instanceof StudyError
        ? error
        : this.stepFailed('capturing a declared stop', error),
    )
  }

  /**
   * Reads a hit, keeps what was read in the order the hits arrived, and says what becomes of the stop: it waits for a Continue, or goes on by itself.
   * An answer waits for the stops that arrived before it, so this ends once the stop is kept: a Continue of Codebook's own is followed apart from it ({@link startContinue}).
   * Called by {@link captureHit}.
   * @param pause - The native pause; its place in the capture budget is taken now, and given back when nothing is kept.
   * @param generation - Its run-wide pause generation.
   * @param cause - How the hit was tied to its request.
   * @returns Settles once the stop is kept or given up, as the hits behind it wait for it.
   * @throws What the debugger's capture throws.
   */
  private async captureInTurn(
    pause: NodeServerDebuggerPause,
    generation: number,
    cause: NodeServerStopCause,
  ): Promise<void> {
    this.takenPlaces += 1
    const turn = this.captureTurns.take()
    let isKept = false
    try {
      const read = await this.requireDebugger().capture(
        pause,
        this.abort.signal,
      )
      if (turn.earlier) await turn.earlier
      // A pause that somebody resumed while it was captured is no pause any more.
      const hold = this.nativeHolds.get(pause.token)
      if (hold) {
        isKept = true
        // In the same turn: whatever was true of the pause when it was kept is true of what becomes of it.
        this.settleStop(this.keepCapture(hold, pause, generation, read, cause))
      }
    } finally {
      if (!isKept) this.takenPlaces -= 1
      turn.end()
    }
  }

  /** Publishes a kept stop, or lets one that is declared so go on by itself; one that the debugger put elsewhere holds and says why. */
  private settleStop(stop: OwnedPause): void {
    const { heldBecause } = stop.native
    if (heldBecause !== undefined) this.keepStanding(stop, heldBecause)
    else if (this.goesOnByItself(stop.declaredStopIndex))
      this.startContinue(stop)
    else this.publishPause(stop)
  }

  /** Whether a declared stop goes on by itself once it is recorded. */
  private goesOnByItself(declaredStopIndex: StopIndex | undefined): boolean {
    return (
      declaredStopIndex !== undefined &&
      this.hooks.recordingStops?.isDeclaredAt(declaredStopIndex) === true
    )
  }

  /**
   * Starts to let a recorded stop go on and follows it until it did, or stands after all.
   * Why it exists: the debugger may confirm the Continue only after the server answered. The answer keeps its own time and does not wait for it; the end of the run does ({@link stopWithinDeadline}).
   * Called by {@link settleStop} in the turn the stop was kept.
   * @param stop - The stop, which the history has already.
   */
  private startContinue(stop: OwnedPause): void {
    const continued = this.letGoOn(stop)
      .catch((error: unknown) => this.onHitFailed(stop.native, error))
      .finally(() => this.continuesOut.delete(continued))
    this.continuesOut.add(continued)
  }

  /** Keeps a captured hit in the run and hands it to the history, with how it was tied to the declared request. */
  private keepCapture(
    hold: NativeHold,
    pause: NodeServerDebuggerPause,
    generation: number,
    unmaskedRead: NodeServerStopCapture,
    cause: NodeServerStopCause,
  ): OwnedPause {
    const index = pause.declaredStopIndex!
    // The facts carry the run's values as the debugger read them; the owner's known secret values are masked before the capture is kept or handed to the history.
    const read = this.maskedCapture(unmaskedRead)
    const capture = toCapture(
      read,
      { index, generation },
      this.server?.elapsedMs() ?? 0,
      cause,
    )
    hold.capture = capture
    this.captures.push(capture)
    // A stop that the debugger put elsewhere did not reach its declared place, and the history claims nothing of it.
    if (pause.heldBecause === undefined) {
      const declaredLine = this.stopViews[index]?.declaredLine
      if (declaredLine !== undefined && declaredLine !== read.line)
        capture.declaredLine = declaredLine
      // Queued in this turn, ahead of the pause being published or continued: the history never delays the live run.
      this.hooks.onStopCaptured?.(
        this.elapsedSinceLaunchMs(),
        pause,
        generation,
        read,
        cause,
      )
      this.stopsReached.push(index)
    }
    return {
      identity: {
        sessionId: pause.sessionId,
        threadId: pause.threadId,
        generation,
      },
      token: pause.token,
      native: pause,
      declaredStopIndex: index,
      captureIndex: this.captures.length - 1,
    }
  }

  /** Publishes a captured stop as one that waits for a Continue; the newest of those that stand is the run's current pause. */
  private publishPause(stop: OwnedPause): void {
    this.standingPauses.set(stop.token, stop)
    this.pause = this.newestStandingPause()
    this.record('node-server.pause', {
      declaredStopIndex: stop.declaredStopIndex,
      stopNumber: stop.declaredStopIndex + 1,
      pauseGeneration: stop.identity.generation,
    })
    this.notify()
  }

  /** Takes a stop that ended out of the ones that stand; another one that is still there becomes the current pause. A stop that never was published changes nothing. */
  private withdrawPause(token: number): void {
    if (this.standingPauses.delete(token))
      this.pause = this.newestStandingPause()
  }

  /** The stop reached last of those that wait for a Continue. */
  private newestStandingPause(): OwnedPause | undefined {
    return this.standingPauses.get(Math.max(...this.standingPauses.keys()))
  }

  /**
   * Lets a recorded stop go on by itself, or keeps it for somebody to continue and says why.
   *
   * Why it exists: the application's own limits go on while a stop holds the server, so a request can fail only because its stops held it. The learner comes first: what they paused or asked to pause, and every other stop, stays as it is.
   * Called by {@link startContinue} in the turn the stop was kept. Nothing is awaited between the last check and the Continue, here and in the debugger; the run's own {@link continue} needs a published pause and is not used.
   * @param stop - The stop, which the history has already.
   */
  private async letGoOn(stop: OwnedPause): Promise<void> {
    const refusal = this.hooks.recordingStops?.refusal()
    if (refusal) {
      this.keepStanding(stop, refusal)
      return
    }
    const capture = this.captures[stop.captureIndex]
    if (capture) capture.goesOn = true
    // Written before the Continue is sent: its answer may come behind the next stop.
    this.ownResumes.add(stop.token)
    this.goingOn.add(stop.token)
    try {
      const debug = this.requireDebugger()
      debug.assertSourcesUnchanged()
      const { signal } = this.abort
      await untilAborted(
        debug.resume(stop.native, signal, { alone: true }),
        signal,
      )
      this.onDebuggerResume(stop.token)
    } catch (error) {
      this.ownResumes.delete(stop.token)
      this.goingOn.delete(stop.token)
      this.keepStanding(
        stop,
        sanitizeRunCause(this.maskCauseBeforeCut(error), this.input.workspace),
      )
    }
  }

  /**
   * Publishes a stop that holds for a reason of its own, so the chat or the learner continues it like any other: one that does not go on by itself after all, or one the debugger put elsewhere.
   * Called by {@link letGoOn} and {@link settleStop}. A stop that ended meanwhile, and one of a run that is ending, is left alone.
   * @param stop - The stop.
   * @param why - Why, as the end of a sentence with "because"; the sentence brings its own full stop.
   */
  private keepStanding(stop: OwnedPause, why: string): void {
    const capture = this.nativeHolds.get(stop.token)?.capture
    if (this.currentLifecycle !== 'live' || !capture) return
    const reason = why.replace(/\.$/, '')
    delete capture.goesOn
    capture.heldBecause = reason
    this.record('node-server.recorded-stop-kept', {
      declaredStopIndex: stop.declaredStopIndex,
      cause: reason,
    })
    this.hooks.recordingStops?.onKept(capture, reason)
    this.publishPause(stop)
  }

  /**
   * Masks the owner's known secret values in the facts and the frame name of a stop's capture (the snapshot is masked by the debugger itself).
   * @param read - The capture as the debugger read it.
   * @returns The capture itself when the owner holds no secret; else a copy with masked texts.
   */
  private maskedCapture(read: NodeServerStopCapture): NodeServerStopCapture {
    const mask = this.input.maskKnownText
    if (!mask) return read
    return {
      ...read,
      facts: read.facts.map((fact) => ({
        ...fact,
        display: mask(fact.display),
      })),
      ...(read.frameName === undefined
        ? {}
        : { frameName: mask(read.frameName) }),
    }
  }

  /** The hit beyond the capture limit: every owned breakpoint is retired and the server continues uncaptured; at a stop that goes on by itself the learner comes first here too. */
  private async continueUncaptured(
    pause: NodeServerDebuggerPause,
  ): Promise<void> {
    this.captureBudgetExhausted = true
    this.hooks.onCaptureBudgetExhausted?.()
    this.record('node-server.capture-budget-exhausted', {
      limit: NODE_SERVER_REQUEST_CAPTURE_LIMIT,
    })
    const debug = this.requireDebugger()
    await debug.retireStops(this.abort.signal)
    this.ownResumes.add(pause.token)
    await debug.resume(pause, this.abort.signal, {
      alone: this.goesOnByItself(pause.declaredStopIndex),
    })
    this.endHold(pause.token)
    this.ownedHits.delete(pause.token)
    this.notify()
  }

  /** The paused thread ran on (the debugger's `onResume`): Codebook's own resume is its own business, a learner's Continue is journaled and the state returns to what it was. */
  private onDebuggerResume(token: number): void {
    // A stop that ran on, or was replaced, before it was reported gives back the running time its arrival held.
    this.endArrivalHold(token)
    // Codebook's own resume under way: continue() settles the pause when the adapter answers, or restores it when the adapter fails.
    if (
      this.reservedGeneration !== undefined &&
      this.pause?.token === token &&
      this.ownResumes.has(token)
    )
      return
    const ownResume = this.ownResumes.delete(token)
    const wasHeld = this.endHold(token)
    const declaredStopIndex = this.ownedHits.get(token)
    this.ownedHits.delete(token)
    this.heldPauses.delete(token)
    this.withdrawPause(token)
    if (!wasHeld) return
    if (!ownResume && declaredStopIndex !== undefined)
      this.record('node-server.learner-resumed', { declaredStopIndex })
    this.notify()
  }

  /**
   * Refuses while the learner holds a pause: Codebook never resumes it.
   * @throws `LEARNER_PAUSED` naming who paused.
   */
  assertNoHeldPause(): void {
    if (this.heldPauses.size === 0) return
    const held = this.heldPauses.values().next().value
    throw new StudyError(
      'LEARNER_PAUSED',
      held?.kind === 'unattributed'
        ? `The ${this.words.noun} stopped at a declared line outside the request; Codebook never resumes it. Ask the learner to continue it in the debugger.`
        : this.learnerPausedSentence(),
    )
  }

  /**
   * Refuses a request while the learner holds a pause, whether the run heard of it yet or not: a pause the run holds, or a Pause request of the editor that is unanswered or has not met its stop (the debugger knows it before the run does).
   * Why it exists: a pause request the adapter accepted stops the server at its next line, so a request written meanwhile would run while the learner asked for the stop. Called by the node-server run before it admits a request and right before it writes one.
   * @throws `LEARNER_PAUSED` naming who paused, with the sentence the held-pause refusal uses.
   * @example this.assertNoLearnerPause() // throws StudyError('LEARNER_PAUSED', 'The learner paused the server; …') between the editor's Pause and its stop
   */
  assertNoLearnerPause(): void {
    this.assertNoHeldPause()
    if (!this.debug?.learnerPausePending?.()) return
    throw new StudyError(
      'LEARNER_PAUSED',
      // A Pause that has produced no stop yet has nothing to continue: the sentence says to wait for the stop.
      this.debug.learnerPauseAwaitsStop?.()
        ? this.pauseAwaitingStopSentence()
        : this.learnerPausedSentence(),
    )
  }

  /**
   * Refuses a request while the process stands at a declared stop, whether the chat was told about it or its values are still being read.
   * Why it exists: a request written into a server that stands still would run on nobody's word once the stop is continued, and a run with several requests may reach a stop while the connection of the next one is checked. Called by the node-server run before it admits a request and right before it writes one.
   * @throws `RUN_NOT_READY` naming the stop as the reason.
   * @example this.assertNoDeclaredPause() // throws StudyError('RUN_NOT_READY', 'The server stands at a declared stop …') between a hit and its Continue
   */
  assertNoDeclaredPause(): void {
    if (this.nativeHolds.size === 0) return
    throw new StudyError(
      'RUN_NOT_READY',
      this.isOnlyRecording()
        ? `Codebook is recording a stop of the ${this.words.noun}, which goes on by itself in a moment. Nothing was sent; send the request again with the same key.`
        : `The ${this.words.noun} stands at a declared stop and cannot take the next request. Nothing was sent; continue the stop first.`,
    )
  }

  /** Whether every stop that holds the process is one Codebook records and lets go on, so nobody has to continue anything. */
  private isOnlyRecording(): boolean {
    return [...this.nativeHolds.keys()].every((token) =>
      this.isBeingRecorded(token),
    )
  }

  /** Whether a pause is a stop that goes on by itself and that nobody has to continue all the same. */
  private isBeingRecorded(token: number): boolean {
    return (
      this.goesOnByItself(this.ownedHits.get(token)) &&
      !this.standingPauses.has(token) &&
      !this.heldPauses.has(token)
    )
  }

  /**
   * The sentence of a refusal while the learner's Pause has produced no stop yet.
   * Why it is public: the node-server run recognises it by its text when the declared request after a sign-in is refused, so its own sentence keeps the pending-versus-held reason.
   * @returns The sentence {@link assertNoLearnerPause} throws for a Pause that no stop has met.
   * @example this.pauseAwaitingStopSentence() // => 'The learner pressed Pause and the server has not stopped yet, so the request was not sent. …'
   */
  pauseAwaitingStopSentence(): string {
    return `The learner pressed Pause and the ${this.words.noun} has not stopped yet, so the request was not sent. Codebook never writes a request while a pause of the learner is pending; ask the learner to continue the ${this.words.noun} in the debugger once it stops.`
  }

  /** The sentence of a refusal for the learner's own pause. */
  private learnerPausedSentence(): string {
    return `The learner paused the ${this.words.noun}; Codebook never resumes it. Ask the learner to continue it in the debugger.`
  }

  /**
   * Continues the current declared-stop pause: reserves its generation atomically, then resumes.
   * @param identity - The pause the caller read.
   * @throws `STALE_PAUSE`, `NO_PAUSE`, `LEARNER_PAUSED`, or the debugger's failure typed as a step failure.
   */
  async continue(identity: PauseIdentity): Promise<void> {
    // A run that is ending or ended has only historical pauses, even a held one (the state × call table).
    if (this.currentLifecycle !== 'live')
      throw new StudyError(
        'STALE_PAUSE',
        'The run is stopping or stopped, so this pause is historical.',
      )
    // A held pause is the learner's: before every other refusal of a live run.
    this.assertNoHeldPause()
    const pause = this.pause
    if (!pause)
      throw new StudyError(
        'NO_PAUSE',
        `The ${this.words.noun} is not paused at a declared stop.`,
      )
    if (
      this.reservedGeneration !== undefined ||
      pause.identity.sessionId !== identity.sessionId ||
      pause.identity.threadId !== identity.threadId ||
      pause.identity.generation !== identity.generation
    )
      throw new StudyError(
        'STALE_PAUSE',
        'This pause is no longer the current one; read the run for the current pause.',
      )
    // The pause is claimed before any await, so a second continue of it is stale.
    this.reservedGeneration = pause.identity.generation
    try {
      this.requireDebugger().assertSourcesUnchanged()
      this.ownResumes.add(pause.token)
      await this.requireDebugger().resume(pause.native, this.abort.signal)
    } catch (error) {
      this.ownResumes.delete(pause.token)
      this.reservedGeneration = undefined
      throw error instanceof StudyError
        ? error
        : this.stepFailed(`continuing the ${this.words.noun}`, error)
    }
    this.reservedGeneration = undefined
    this.withdrawPause(pause.token)
    this.endHold(pause.token)
    this.ownedHits.delete(pause.token)
    this.notify()
  }

  // ---------------------------------------------------------------- stop

  /**
   * Stops the run: the first call starts it, concurrent and later calls share it.
   * @returns Resolves when the process group, the debug session and the orphan record are released.
   * @throws The retryable `RUNTIME_FAILED` naming the owned pid or port that remains.
   */
  stop(): Promise<void> {
    return this.beginStop(true)
  }

  /**
   * Admits a stop: the first call starts it, concurrent and later calls share it, and a failed one is dropped so the next call retries.
   * @param afterPreparation - Whether the stop waits for a preparation that is still under way to unwind first (a stop asked from outside does; a preparation closing itself does not).
   */
  private beginStop(afterPreparation: boolean): Promise<void> {
    if (this.stopAttempt) return this.stopAttempt
    // D14 is decided at admission, before the holds are cleared.
    this.killFirst ||= this.mustKillFirst()
    this.stopAdmittedAtMs = this.clock.now()
    this.freezeElapsed()
    this.currentLifecycle = 'stopping'
    this.abort.abort()
    // A stop the server still stands at is told before the owner ends its requests: their outcomes come behind it.
    for (const [token, hold] of this.nativeHolds) {
      hold.cancelBound()
      // A Continue is out and its answer never comes: whether the server ran on is unknown, so no end of the hold is told.
      if (!this.ownResumes.has(token)) this.tellHold(hold, 'run-ended')
    }
    this.hooks.onStopAdmitted()
    this.nativeHolds.clear()
    this.notify()
    const attempt = this.stopWithinDeadline(afterPreparation).catch(
      (error: unknown) => {
        // A failed stop is retryable: the next call runs again.
        if (this.stopAttempt === attempt) this.stopAttempt = undefined
        throw error
      },
    )
    this.stopAttempt = attempt
    return attempt
  }

  /**
   * Runs the release against the stop's one monotonic deadline; at the deadline the stop fails with what remains and the run reads `stopping`.
   * @throws The retryable `RUNTIME_FAILED` naming the owned pid or port that remains.
   */
  private async stopWithinDeadline(afterPreparation: boolean): Promise<void> {
    let expired = false
    const isExpired = (): boolean => expired
    let cancelDeadline = (): void => undefined
    const deadline = new Promise<never>((_, reject) => {
      cancelDeadline = this.clock.set(() => {
        expired = true
        reject(this.remainingError())
      }, NODE_SERVER_STOP_DEADLINE_MS)
    })
    const work = this.releaseAfterPreparation(afterPreparation, isExpired)
    // The release goes on after a lost race; its later outcome is the next attempt's business, and `isExpired` prevents any expired attempt from sending a late signal.
    work.catch(() => undefined)
    try {
      await Promise.race([work, deadline])
    } catch (error) {
      expired = true
      this.failedStops += 1
      this.notify()
      throw error instanceof StudyError
        ? error
        : this.stepFailed(`stopping the ${this.words.noun}`, error)
    } finally {
      expired = true
      cancelDeadline()
    }
    // The abort ended each Continue that was still out, so nothing of one is told after the run reads stopped.
    if (this.continuesOut.size > 0)
      await Promise.allSettled([...this.continuesOut])
    this.currentLifecycle = 'stopped'
    this.standingPauses.clear()
    this.pause = undefined
    this.heldPauses.clear()
    this.record('node-server.stopped', { pid: this.server?.pid })
    this.notify()
    // Reported apart: a slow lookup never delays or fails a complete stop.
    void this.hooks.onStopped?.().catch(() => undefined)
  }

  /** Sends kill-first SIGKILL immediately when preparation is still in flight, waits briefly for preparation to unwind on the run's clock, releases owned resources, and re-sweeps if a stalled preparation settles later. */
  private async releaseAfterPreparation(
    afterPreparation: boolean,
    isExpired: () => boolean,
  ): Promise<void> {
    let preKill = { countedAttempt: false, isRetry: false, preKilled: false }
    const inFlight = afterPreparation ? this.preparationInFlight : undefined
    if (inFlight) {
      preKill = await this.preKillBeforeUnwind(isExpired)
      await this.waitForPreparationUnwind(inFlight, preKill.preKilled)
    } else if (afterPreparation && this.preparation) {
      // Preparation already settled: await the resolved promise to preserve the one-microtask turn boundary before reading late pause state in releaseOwned().
      await this.preparation.catch(() => undefined)
    }
    await this.releaseOwned(preKill, isExpired)
  }

  /** Sends kill-first `SIGKILL` ahead of preparation unwind, counting the release attempt beforehand so any failed kill or timeout marks the next stop a retry. */
  private async preKillBeforeUnwind(isExpired: () => boolean): Promise<{
    countedAttempt: boolean
    isRetry: boolean
    preKilled: boolean
  }> {
    if (!this.killFirst || this.server?.processGroup === undefined)
      return { countedAttempt: false, isRetry: false, preKilled: false }
    const isRetry = this.releaseAttempts++ > 0 || this.groupSignalled
    if (!(await this.maySignalWithinAttempt(this.server, isRetry, isExpired)))
      return { countedAttempt: true, isRetry, preKilled: false }
    this.groupSignalled = true
    this.dependencies.signalGroup(this.server.processGroup, 'SIGKILL')
    return { countedAttempt: true, isRetry, preKilled: true }
  }

  /** Waits for an in-flight preparation to unwind, bounding the wait on the run's clock when already pre-killed or after Bun hold release so a stalled gate never blocks Stop. */
  private async waitForPreparationUnwind(
    inFlight: Promise<void>,
    preKilled: boolean,
  ): Promise<void> {
    if (!(preKilled || this.holdReleased)) {
      await inFlight.catch(() => undefined)
      return
    }
    await this.racePreparationUnwind(inFlight)
    if (this.lateSweepScheduled) return
    this.lateSweepScheduled = true
    // Two-arg `.then` (never `.finally`) prevents an unhandled rejection chain when a stalled preparation rejects later.
    void inFlight.then(
      () => this.sweepLatePreparation(),
      () => this.sweepLatePreparation(),
    )
  }

  /** Races an in-flight preparation unwind against a short cancelled clock timer so a stalled gate or attach never stalls Stop. */
  private async racePreparationUnwind(inFlight: Promise<void>): Promise<void> {
    let cancelTimer = (): void => undefined
    const settled = inFlight.catch(() => undefined)
    const timeout = new Promise<void>((resolve) => {
      cancelTimer = this.clock.set(resolve, NODE_PROCESS_STOP_UNWIND_WAIT_MS)
    })
    try {
      await Promise.race([settled, timeout])
    } finally {
      cancelTimer()
    }
  }

  /** Re-runs idempotent debugger release and orphan cleanup if a stalled preparation finishes after `releaseOwned()` already returned. */
  private sweepLatePreparation(): void {
    if (!this.teardownCompleted) return
    void this.debug?.release().catch(() => undefined)
    void this.dependencies
      .forgetProcess(this.input.runId)
      .catch(() => undefined)
  }

  /** The error of a stop that ran out of time: it names the owned pid that remains, or the port when only the debug session does. */
  private remainingError(): StudyError {
    const pid = this.server?.processGroup
    const alive =
      pid !== undefined && !this.safeGroupGone(pid)
        ? this.server?.pid
        : undefined
    return stopFailedError(
      { pid: alive, port: this.input.declaredPort },
      this.failedStops + 1,
      this.words.noun,
    )
  }

  /** Whether the group has no member left; an unreadable group counts as still there ({@link isGroupCertainlyGone}). */
  private safeGroupGone(processGroup: number): boolean {
    return isGroupCertainlyGone(this.dependencies.isGroupGone, processGroup)
  }

  /**
   * Releases everything the run owns: the process group (killed first while its request is under way or it is paused in the debugger, D14 v3; otherwise the debugger detaches, SIGTERM, SIGKILL by 5 s), the debug session, the orphan record and the owner's resources. A foreign listener on the port never keeps the run from stopping; the owner reports it apart.
   */
  private async releaseOwned(
    options: {
      countedAttempt: boolean
      isRetry: boolean
      preKilled: boolean
    },
    isExpired: () => boolean,
  ): Promise<void> {
    const server = this.server
    const wasSignalledBeforeThisRelease = this.groupSignalled
    const isRetry = options.countedAttempt
      ? options.isRetry
      : this.releaseAttempts++ > 0
    this.hooks.onReleaseBegin?.()
    if (server?.processGroup !== undefined)
      await this.closeOwnedServerGroup(
        server,
        isRetry,
        options.preKilled,
        wasSignalledBeforeThisRelease,
        isExpired,
      )
    await this.debug?.release()
    await this.rememberingProcess?.catch(() => undefined)
    await this.dependencies
      .forgetProcess(this.input.runId)
      .catch((error: unknown) =>
        this.record('node-server.orphan-record-kept', {
          cause: sanitizeRunCause(
            this.maskCauseBeforeCut(error),
            this.input.workspace,
          ),
        }),
      )
    this.teardownCompleted = true
    this.hooks.onReleased?.()
  }

  /** Checks whether this stop attempt may signal the process group, withholding `SIGKILL` if an identity check resolves after the attempt's deadline expired. */
  private async maySignalWithinAttempt(
    server: OwnedNodeProcess,
    checkRetry: boolean,
    isExpired: () => boolean,
  ): Promise<boolean> {
    const needsIdentityCheck = checkRetry || this.exitedByItself(server)
    if (needsIdentityCheck && isExpired()) return false
    if (!(await this.maySignal(server, checkRetry))) return false
    return !(needsIdentityCheck && isExpired())
  }

  /** Kills the owned process group ahead of debugger detach when kill-first is active and the group was not already pre-killed during unwind. */
  private async killGroupBeforeDetach(
    server: OwnedNodeProcess,
    isRetry: boolean,
    preKilled: boolean,
    wasSignalledBeforeThisRelease: boolean,
    isExpired: () => boolean,
  ): Promise<void> {
    if (this.debug?.hasUnreportedPause()) this.killFirst = true
    if (!this.killFirst || preKilled) return
    const checkRetry = isRetry || wasSignalledBeforeThisRelease
    if (!(await this.maySignalWithinAttempt(server, checkRetry, isExpired)))
      return
    this.groupSignalled = true
    this.dependencies.signalGroup(server.processGroup!, 'SIGKILL')
  }

  /** Kills or detaches and closes the owned process group while guarding PID-reuse confirmation across retries, pre-kills, and natural exits. */
  private async closeOwnedServerGroup(
    server: OwnedNodeProcess,
    isRetry: boolean,
    preKilled: boolean,
    wasSignalledBeforeThisRelease: boolean,
    isExpired: () => boolean,
  ): Promise<void> {
    await this.killGroupBeforeDetach(
      server,
      isRetry,
      preKilled,
      wasSignalledBeforeThisRelease,
      isExpired,
    )
    const confirmFirst =
      isRetry ||
      preKilled ||
      wasSignalledBeforeThisRelease ||
      this.exitedByItself(server)
    // The detach is under way from here until the close returns: a pause reported meanwhile is killed.
    if (!this.killFirst)
      this.detachRelease = { isRetry: confirmFirst, killed: false }
    try {
      await server.close(
        this.killFirst
          ? undefined
          : (): Promise<void> => this.debug?.release() ?? Promise.resolve(),
        {
          sinceAdmissionMs: () => this.clock.now() - this.stopAdmittedAtMs,
          confirmGroup: () => this.confirmForClose(server),
          // An earlier stop or pre-kill may have signalled the group before this close ran, and the group of a leader that exited by itself may be gone or reused, so the close checks it from its first signal.
          retried: confirmFirst,
        },
      )
    } finally {
      this.detachRelease = undefined
    }
  }

  /**
   * The identity check the launcher's close makes before each signal. After the leader's own exit (option on) an unverifiable group is withheld and reported, so the close signals nothing instead of failing.
   * @param server - The launched process.
   * @returns The verdict the close acts on; `gone` stands for every group that must not be signalled.
   */
  private async confirmForClose(
    server: OwnedNodeProcess,
  ): Promise<LaunchedGroupVerdict> {
    const verdict = await this.confirmLaunchedGroup(server)
    if (!this.exitedByItself(server)) return verdict
    return this.confirmedAfterNaturalExit(verdict) ? 'launched' : 'gone'
  }

  /**
   * Reads whether the group is still the launched one: the leader's start and folder against the launch's ({@link confirmLaunchedGroup}).
   * @param server - The launched server.
   * @returns The verdict; `unverifiable` when the launch start was never read (a folder alone identifies nothing) or the server has no pid.
   */
  private async confirmLaunchedGroup(
    server: OwnedNodeProcess,
  ): Promise<LaunchedGroupVerdict> {
    if (server.pid === undefined) return 'unverifiable'
    return confirmLaunchedGroup({
      pid: server.pid,
      startedAt: this.launchedStartedAt,
      leaderExited: this.leaderExited(server),
      readProcessStart: this.dependencies.readProcessStart,
      readProcessCwd: this.dependencies.readProcessCwd,
      isGroupGone: this.dependencies.isGroupGone,
      isProcessGone: this.dependencies.isProcessGone,
    })
  }

  /**
   * Whether the leader is known to have exited: by its `exit` event when the option names the exit-event fact (a descendant holding the output pipes open hides the close), else by the launcher's close.
   * @param server - The launched process.
   * @returns `true` once the leader exited.
   */
  private leaderExited(server: OwnedNodeProcess): boolean {
    const closeFact = server.exited()
    if (!this.input.options?.confirmEverySignalAfterNaturalExit)
      return closeFact !== undefined
    return (server.exitedEvent?.() ?? closeFact) !== undefined
  }

  /**
   * Decides whether the run's own SIGKILL may be sent: the first release always, a retried one only while the group is still the launched one, so a reused group id never receives it.
   * @param server - The launched server.
   * @param isRetry - Whether an earlier release of this run already began.
   * @returns `true` to signal, `false` when the group has no member left or its id belongs to another process now (nothing is signalled; the launcher's close finds the same).
   * @throws When a retry cannot tell whose group it is: the stop fails retryably and names the pid. After the leader's own exit, with the option on, an unverifiable group is withheld and reported instead ({@link NodeProcessRun.unsignalledGroup}).
   */
  private async maySignal(
    server: OwnedNodeProcess,
    isRetry: boolean,
  ): Promise<boolean> {
    const afterNaturalExit = this.exitedByItself(server)
    if (!isRetry && !afterNaturalExit) return true
    const verdict = await this.confirmLaunchedGroup(server)
    if (afterNaturalExit) return this.confirmedAfterNaturalExit(verdict)
    if (verdict === 'unverifiable')
      throw new Error(
        `The ${this.words.noun} process group could not be confirmed as the one Codebook started, so it was not signalled again.`,
      )
    return verdict === 'launched'
  }

  /** Whether the option is on and the leader exited by itself: every signal then needs the group confirmed first. */
  private exitedByItself(server: OwnedNodeProcess): boolean {
    return (
      this.input.options?.confirmEverySignalAfterNaturalExit === true &&
      this.leaderExited(server)
    )
  }

  /**
   * Turns a verdict read after the leader's own exit into the answer to "may the group be signalled", and keeps why a signal was withheld.
   * @param verdict - What {@link confirmLaunchedGroup} found.
   * @returns `true` only for the launched group; a gone, replaced or unverifiable group is journaled and left alone.
   */
  private confirmedAfterNaturalExit(verdict: LaunchedGroupVerdict): boolean {
    if (verdict === 'launched') return true
    this.withheldGroup = verdict
    this.record('node-server.group-not-signalled', { reason: verdict })
    return false
  }

  /**
   * Ends the group at once when a pause is reported while a stop's detach (no kill-first) is under way: the detach would resume the paused code and let it run until SIGTERM.
   * A first release signals at once; a retry signals as soon as the identity check answers `launched` (an unverifiable group receives nothing; the release's own failure path then applies). The close goes on with its own SIGTERM sequence meanwhile.
   * Called by {@link NodeProcessRun.onDebuggerPause} once per release.
   */
  private killDuringDetach(): void {
    const release = this.detachRelease
    const server = this.server
    if (!release || release.killed || server?.processGroup === undefined) return
    const { pid, processGroup } = server
    release.killed = true
    if (!release.isRetry) {
      this.sendLateKill(release, pid, processGroup)
      return
    }
    // A retry confirms the group first; a check that fails or cannot tell sends nothing.
    void this.maySignal(server, true).then(
      (confirmed) => confirmed && this.sendLateKill(release, pid, processGroup),
      () => undefined,
    )
  }

  /**
   * Sends SIGKILL to the group for a pause reported during the detach and journals it, only while that release's close is still under way and the group still has members.
   * Why: once the close returned, or the group ended, nothing of the run is left to end and the group id may be another group's; a signal the system refuses is left to the close's own sequence. Called by {@link NodeProcessRun.killDuringDetach}, at once on a first release and after the identity check on a retry.
   * @param release - The release the pause was reported during; another or none under way now means its close already returned.
   * @param pid - The leader's pid, journaled with the event.
   * @param processGroup - The group to end.
   * @example this.sendLateKill(release, 4242, 4242) // SIGKILL to group 4242 and `node-server.late-pause-killed` { pid: 4242 }
   */
  private sendLateKill(
    release: DetachRelease,
    pid: number | undefined,
    processGroup: number,
  ): void {
    // The close returned meanwhile, or the group ended: the id may be another group's now.
    if (this.detachRelease !== release || this.safeGroupGone(processGroup))
      return
    try {
      this.groupSignalled = true
      this.dependencies.signalGroup(processGroup, 'SIGKILL')
      this.record('node-server.late-pause-killed', { pid })
    } catch {
      // The close still signals the group with SIGTERM and SIGKILL on its own.
    }
  }

  /** Whether a kill-first-unless-released run still requires killing the process group before detaching (failed preparation, or not yet released and not naturally exited after a Bun pre-entry hold release). */
  private mustKillBeforeRelease(): boolean {
    if (!this.input.options?.killFirstUnlessReleased) return false
    if (this.preparationFailed) return true
    if (this.released) return false
    return !(
      this.holdReleased &&
      this.server !== undefined &&
      this.leaderExited(this.server)
    )
  }

  /** D14 v3: a server paused in the debugger (a declared stop, the learner's own pause, or a stop the run has not classified yet), whose request is under way (paused or not: a stop it reaches during the detach would be resumed by it) or whose pause hold expired, is killed before its debugger lets go; a server that is not paused takes Stop v2. */
  private mustKillFirst(): boolean {
    if (this.holdExpired || this.mustKillBeforeRelease()) return true
    if (this.hooks.inWindow() || this.debug?.hasUnreportedPause()) return true
    // Every native pause the run holds (declared, learner's, unattributed) is code the detach would resume.
    return this.nativeHolds.size > 0 || this.heldPauses.size > 0
  }
}
