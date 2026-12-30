import type {
  ExtensionHitOutside,
  CapturedExtensionStop,
  ExtensionPhaseReporter,
  ExtensionStopContext,
  ResolvedExtensionRun,
  WorkerStart,
} from './chromeExtensionContracts'
import type {
  DebugSessionId,
  DebugThreadId,
  OneBasedLine,
  RunId,
  StopNumber,
} from './domainTypes'
import type { StudyError } from './errors'
import type { CdpTargetInfo } from './runtimeSupport/utils/cdpFieldReaders'
import type { ExtensionRequestsFact } from './utils/extensionRequestsFact'
import type { CauseRoots } from './utils/sanitizeCause'
import type { ServedRequestFact } from './utils/servedRequestFact'

/** The arguments the chat copies from the run resource to continue one extension pause; a pause of a replaced worker or an earlier hold never matches again. */
export type ExtensionContinueArguments = {
  participant: 'extension'
  sessionId: DebugSessionId
  threadId: DebugThreadId
  generation: number
}

/** Where the capture of a pause stands; a learner pause is never captured. */
export type ExtensionPauseStatus =
  'capturing' | 'captured' | 'capture-failed' | 'not-captured'

/** One open pause as the run resource lists it. */
export type ExtensionPauseView = {
  /** Identifies this pause until it ends; also the `generation` of its continue arguments. */
  generation: number
  sessionId: DebugSessionId
  threadId: DebugThreadId
  context: ExtensionStopContext
  /** The adapter's stopped reason, such as `breakpoint`, `pause` or `exception`. */
  reason: string
  /** `declared` for the hit of a declared stop Codebook captures; `learner` for a pause that stays the learner's. */
  kind: 'declared' | 'learner'
  /** 1-based index of the declared stop; only for a declared pause. */
  stopIndex?: StopNumber
  status: ExtensionPauseStatus
  captured?: CapturedExtensionStop
  /** What the extension had sent in this operation up to the pause; read a moment after the values, and absent for a content script's page and a learner's pause. */
  requests?: ExtensionRequestsFact
  /** Which request of the extension the server was answering; only at a stop in the extension's own server. */
  servesRequest?: ServedRequestFact
  /** Why the capture failed. */
  captureFailure?: string
  /** Only a declared pause can be continued by Codebook. */
  continueArguments?: ExtensionContinueArguments
  pausedAtMs: number
}

/**
 * What the action executor asks the debugger while a click runs.
 * Implemented by the debugger over its pause set; injected into the action executor so the executor holds no global.
 */
export interface ExtensionPauseState {
  /** Whether any kept pause (declared or the learner's) is open, so a request cannot be answered. */
  isPaused(): boolean
  /** Whether nothing is open and a stop is only being read, which may let its thread run on in a moment; left out where every stop that is told is a pause. */
  isOnlyArriving?(): boolean
  /** Whether a part of the extension itself is paused, and not only its own server; left out where no server can be. */
  isExtensionPaused?(): boolean
  /** Whether a declared stop of the run is paused. */
  hasDeclaredPause(): boolean
  /** Hears every change of the pause set; returns the function that stops listening. */
  onChange(listener: () => void): () => void
}

/** What the run listens to. */
export type ExtensionDebuggerHandlers = {
  /** A pause opened, finished its capture or ended. */
  onChange(): void
  /** The run must end: a worker lost or restarted, a changed source, an expired hold. */
  onFailure(error: StudyError): void
}

/** Ends an action's watch over the worker generation. */
export type ExtensionActionGuard = {
  /** @throws a {@link StudyError} `SERVICE_WORKER_RESTARTED` once the worker restarted since the action began. */
  assertCurrent(): void
  end(): void
}

/** One Codebook intervention in the extension's lifecycle, listed in the run resource. */
export type ExtensionIntervention = { kind: string; time: string }

/**
 * The debugger of a chrome-extension run, behind a seam: the product binds the editor's js-debug attach session ({@link createVscodeChromeExtensionDebugger}), tests drive fake sessions.
 * The run calls it in a fixed order: subscribe, attach, wait for the worker, arm every stop, mark ready, then per click ensure the worker, begin an action, observe pauses and resume them; release at every ending.
 */
export interface ChromeExtensionDebugger {
  subscribe(handlers: ExtensionDebuggerHandlers): { dispose(): void }
  /** Starts the attach session and waits for the surface's child session. @throws `SURFACE_NOT_ATTACHED`. */
  attach(signal: AbortSignal): Promise<void>
  /** Waits for the extension's worker child session. @throws `SERVICE_WORKER_NOT_ATTACHED`. */
  waitForWorker(signal: AbortSignal): Promise<void>
  /** Adds every declared stop, and waits until the surface's session knows those of its own scripts; none of them is loaded yet. @throws `STOP_NOT_BOUND`. */
  registerStops(signal: AbortSignal): Promise<void>
  /** Waits until each stop that was not taken is verified in a session of its context; adds the stops first when {@link ChromeExtensionDebugger.registerStops} did not. @throws `STOP_NOT_BOUND`. */
  armStops(signal: AbortSignal): Promise<void>
  /** From now on a hit of a stop without `afterClick` is offered to the chat, and no longer one with `afterClick: 0`, which belongs to the opening before. */
  markReady(): void
  /** Tells that an operation begins, right before its first input: from now on the stops that name it are due, and those of the one before no longer. */
  noteOperation(clickIndex: number): void
  /** Before each click: the worker thread exists and its stops are verified, else the worker is started again. @throws `SERVICE_WORKER_NOT_ATTACHED`, `STOP_NOT_BOUND`. */
  ensureWorkerReady(signal: AbortSignal): Promise<void>
  /** Starts watching the worker generation for one action. */
  beginAction(): ExtensionActionGuard
  readonly pauseState: ExtensionPauseState
  /** Every open pause, in the order they began. */
  pauses(): ExtensionPauseView[]
  /** Continues one declared pause. @throws `STALE_PAUSE`, `LEARNER_PAUSED`, `SOURCE_CHANGED`. */
  resume(args: ExtensionContinueArguments, signal: AbortSignal): Promise<void>
  /** 1-based indexes of declared stops not yet reached. */
  stopsNotReached(): StopNumber[]
  /** On which side of its operation the line of a stop ran, when it ran outside it; `undefined` for a stop whose line was not seen to run. */
  hitOutsideOf(stopIndex: StopNumber): ExtensionHitOutside | undefined
  workerGeneration(): number
  interventions(): readonly ExtensionIntervention[]
  /** Journals an intervention the run itself makes (`stop-all-workers`). */
  recordIntervention(kind: string): void
  /**
   * Tells the debugger the owned browser is about to close, so the sessions that end with it (a worker paused at a stop) are no failure.
   * The run calls it after `release` began and before `OwnedExtensionBrowser.close`.
   */
  browserClosing(): void
  /**
   * Removes the owned breakpoints and ends the sessions; safe to call again after a failure.
   * The run releases the debugger before it closes the browser, so no editor session outlives the browser it is attached to.
   */
  release(): Promise<void>
}

/** The pieces a debugger factory is given. */
export type ExtensionDebuggerInput = {
  runId: RunId
  /** The opened repository's folder, the workspace folder of the attach. */
  workspace: string
  run: Pick<
    ResolvedExtensionRun,
    | 'root'
    | 'extensionId'
    | 'surfaceUrl'
    | 'surface'
    | 'stops'
    | 'workerPath'
    | 'sourceMapPathOverrides'
    | 'build'
  >
  /** The local port to attach to; see {@link OwnedExtensionBrowser.port}. */
  port: number
  /** Target id of the open surface; the page child is adopted only while this is the single page target matching the surface URL (js-debug's child sessions carry their own session ids, so the session cannot name its target). */
  surfaceTargetId: string
  /** The address the surface's tab shows while the debugger attaches, when that is not the surface's own; see `OwnedExtensionBrowser.waitingSurfaceUrl`. */
  waitingSurfaceUrl?: string
  /** Optional target id of the hidden extension-origin `manifest.json` helper tab used to auto-attach the service worker on a `content-script` surface. */
  workerHostTargetId?: string
  /** Reads the owned browser's targets over Codebook's own connection (`Target.getTargets`), to tie js-debug's child sessions to the surface and the extension's worker. */
  readTargets(timeoutMs?: number): Promise<readonly CdpTargetInfo[]>
  /** Starts the extension's service worker and waits for its target until `deadlineAt` (`performance.now()` reading); same contract as the owned browser's startWorker. */
  startWorker(deadlineAt: number, signal?: AbortSignal): Promise<WorkerStart>
  /** Refuses (`SOURCE_CHANGED`) while the disk or an open editor document differs from the pinned bytes. */
  assertSourcesUnchanged(): void | Promise<void>
  /** The declared stops of the extension's own server: in a file that both sides load they pause here too, and nobody asked for that. */
  serverStops?: readonly {
    absolutePath: string
    line: OneBasedLine
    text: string
  }[]
  /** Hides the values that the learner typed, before a value of a snapshot is cut. */
  maskKnownText?: (text: string) => string
  /** Private roots hidden from journaled output. */
  roots: CauseRoots
  record: (type: string, detail?: unknown) => unknown
  /** Reads what the extension had sent in its operation up to a time; the debugger asks it beside the values of a declared pause. Answers nothing for a content script's page. */
  readRequests?(pausedAtMs: number): Promise<ExtensionRequestsFact | undefined>
  /** Clock for timestamps; defaults to `Date.now`. */
  now?: () => number
  /** Told when `attaching`, `waking` (only with a service-worker stop) and `arming` start, with the monotonic milliseconds since `phaseStartedAtMs`; a throwing callback is ignored. */
  onPhase?: ExtensionPhaseReporter
  /** The `performance.now()` reading of the run's launch start, so launch and debugger phases share one elapsed clock; the debugger's creation when omitted. */
  phaseStartedAtMs?: number
}
