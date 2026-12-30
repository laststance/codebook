import type { ConfiguredDescriptor } from './configuredStudySchemas'
import type {
  DebugSessionId,
  DebugThreadId,
  OneBasedColumn,
  OneBasedLine,
  RunId,
  StopIndex,
} from './domainTypes'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import type { RepositoryInspection } from './repositoryConfigSchemas'
import type { NodeTestFact } from './utils/inspectNodeTestVariables'

/**
 * The program that runs a server or a script; the debugger reads the source maps and scopes of each in its own way.
 * Made from the `loader` that the run's configuration declares.
 * @example 'bun' // `loader: "bun"`
 */
export type ServerRuntime = 'node' | 'bun'

/** One declared stop of a node-server run as the debugger arms it: index 0 is the configuration's `source`, then its `additionalStops` in order. */
export type NodeServerStopTarget = {
  declaredStopIndex: StopIndex
  /** The declared repository path, as the article and the run's view name it. */
  path: string
  /** The stop's file by real path inside the repository, where the debugger sets the breakpoint. */
  file: string
  line: OneBasedLine
  column: OneBasedColumn
  /** SHA-256 of the cited source; a hit captures only while the file still has it. */
  hash: string
  inspections: RepositoryInspection[]
}

/** Why no run starts with a stop: the debugger put it on another statement than the declared one. Thrown while the stops are set. */
export class StopBoundElsewhereError extends Error {}

/** What arming a stop gave: the adapter's breakpoint id and the line it bound the stop to, once verified. */
export type NodeServerArmedStop = {
  declaredStopIndex: StopIndex
  breakpointId?: number
  boundLine?: OneBasedLine
  /** Present when the debugger moved the stop to a later line of its own statement ({@link createStatementLineRule}): it is the declared stop there. */
  movedTo?: { line: OneBasedLine; column?: OneBasedColumn }
  /** Present when the debugger put the stop elsewhere: why a hit there holds and is not recorded ({@link misplacedStopReason}). */
  heldBecause?: string
}

/**
 * What the request-context read on a declared stop's paused top frame answered ({@link NODE_SERVER_REQUEST_CONTEXT_EXPRESSION}): the server process holds no Codebook request context, or it holds one, with the `x-codebook-request` value the stopped work runs in and every value the process has met.
 * The preload of a node or tsx server and the bootstrap of a Bun server keep it; the run decides by it before the request window ({@link requestContextVerdict}).
 */
export type NodeServerRequestContext =
  | { kind: 'no-store' }
  | {
      kind: 'read'
      /** The `x-codebook-request` value of the request whose handling started the stopped work; `null` when no Codebook request started it. */
      context: string | null
      /** The `x-codebook-request` values the server process has met so far, in the order it met them. */
      seen: string[]
    }

/** One native pause the debugger reports to the run, with the verdict whether it is the hit of an armed declared stop (its breakpoint id in `hitBreakpointIds` and the verified location at the top frame). */
export type NodeServerDebuggerPause = {
  /** Identifies this native pause until it is resumed. */
  token: number
  sessionId: DebugSessionId
  threadId: DebugThreadId
  /** The debug adapter's stopped reason, such as `breakpoint`, `exception` or `pause`. */
  reason: string
  /** Set for an owned hit: the declared stop the pause is. */
  declaredStopIndex?: StopIndex
  /** Set for an owned hit at a place that is not the declared one ({@link NodeServerArmedStop.heldBecause}): the run holds it and records nothing of it. */
  heldBecause?: string
  /** The top frame, repository-relative when backed by a workspace file, else the file name alone (`synthetic: true` for external or synthetic `sourceURL` frames). */
  location?: { path: string; line: OneBasedLine; synthetic?: boolean }
  /**
   * Whether the request-attribution window was open when the adapter's `stopped` arrived. The run takes it as the pause's attribution and never re-derives it from the request state at classification time, so a pause that arrived before the request's bytes (the learner's Pause) is never read as a hit the request caused, on every runtime. Absent when the debugger reports no arrival evidence (a run that does not set {@link NodeServerDebuggerInput.stopsJudgedByArrivalWindow}).
   */
  inRequestWindowAtStop?: boolean
  /**
   * Whether the open request window belonged to the sign-in request when the adapter's `stopped` arrived. The run takes it with {@link inRequestWindowAtStop} and never re-derives the sign-in phase at classification time, so a stop the sign-in caused (code that runs after its response was written) is no hit of the declared request that follows. Absent when the debugger reports no arrival evidence.
   */
  inSignInAtStop?: boolean
  /**
   * Whether the learner asked for this pause: it is the first stop after an accepted Pause request of the editor, or a stop that arrived while such a request was unanswered. The run holds it as the learner's before any other rule (start-hit, sign-in, request), whatever its reason or line, and never resumes it. Absent for every other pause.
   */
  learnerRequested?: boolean
  /**
   * What the request-context read on the paused top frame answered, for a declared stop that arrived inside the request window. Absent when nothing was read (another kind of pause, a stop that arrived outside the window, a run that does not judge by the arrival window) or the runtime gave no usable answer in time; the run then judges the stop by the request window alone.
   */
  requestContext?: NodeServerRequestContext
  /** What {@link NodeServerDebuggerInput.expressionAtStop} answered on the paused top frame of a declared stop; absent when none was given, or when the runtime gave no answer in time. */
  answerAtStop?: string
}

/** What a captured owned pause reads, already redacted. */
export type NodeServerStopCapture = {
  /** The declared path of the stop. */
  path: string
  /** The line of the paused top frame. */
  line: OneBasedLine
  /** SHA-256 of the file the stop executed. */
  sourceHash: string
  /** The column of the paused top frame; a debugger that does not report it leaves the history to read the snapshot's. */
  column?: OneBasedColumn
  /** The function name of the paused top frame. */
  frameName?: string
  facts: NodeTestFact[]
  /** Required inspections the debugger could not read, as `<mode>:<path>`. */
  unavailable: string[]
  snapshot: ReplayDebugSnapshot
}

/** What the run listens to. */
export type NodeServerDebuggerHandlers = {
  /**
   * A stop of the bound session arrived and the debugger began to read it (its stack, then for a declared hit inside the request window its request context) before it reports it with {@link onPause}: the server is paused from here, so the run's running-time limits stop counting. A stop that runs on, is replaced by a newer stop of its thread or loses its session before it is reported ends with {@link onResume}. A debugger that reports its stops without reading them first omits it.
   */
  onArrival?(token: number): void
  /** A pause after the entry pause: a hit of an armed stop or any other pause. */
  onPause(pause: NodeServerDebuggerPause): void
  /** The adapter's news changed where the armed stops stand, as when the module of a stop is loaded: the places known now, before any hit. */
  onStopsPlaced?(stops: NodeServerArmedStop[]): void
  /** The paused thread ran on, by Codebook's resume or by the learner's own Continue or step; also a stop announced by {@link onArrival} that ended before it was reported. */
  onResume(token: number): void
  /** The debug session ended while the run was live. */
  onEnd(reason: string): void
}

/** What preparing a Bun `node-script` temporary CDP entry gate observed after dispatching the pre-entry hold release. */
export type BunScriptGateOutcome = { outcome: 'paused' } | { outcome: 'ended' }

/**
 * The debugger of a node-server run, behind a seam: the product binds the editor's `pwa-node` session ({@link createVscodeNodeServerDebugger}), real-process tests drive a direct inspector connection.
 * The run ({@link createOwnedNodeServerRun}) calls it in a fixed order: attach, subscribe, arm every stop, release the entry pause, then capture and resume pauses, retire the stops when the request ends, release at the stop. A Bun server launch has no paused entry, so it attaches, subscribes and releases at once, and arms its stops once the server listens, before any request. A Bun script launch pauses at a temporary CDP `0:0` entry gate, removes every gate with acknowledgement, arms declared stops on the parsed modules, then promotes, holds, or continues the gate pause.
 */
export interface NodeServerDebugger {
  /** Refuses (`SOURCE_CHANGED`) while the editor holds other text for a cited source than the article cites. */
  assertSourcesUnchanged(): void
  /**
   * Attaches to the announced inspector endpoint and verifies that the inspector belongs to the launched process (pid, group, working folder).
   * `runtime` is `bun` for a `loader: "bun"` launch: its scripts carry source maps whose paths start at the package root (`/src/index.ts`), and its function scopes arrive as closures, so the debugger maps the one and reads the other accordingly.
   * `bunScriptMode` is `true` only for a `node-script` `loader: "bun"` launch, adding the workspace source-map override and `bunScriptBootstrap.mjs` to `skipFiles` while leaving `node-server` attach options unchanged.
   */
  attach(input: {
    endpoint: string
    packageRoot: string
    pid: number
    processGroup: number
    signal: AbortSignal
    runtime?: ServerRuntime
    bunScriptMode?: boolean
  }): Promise<void>
  /** Starts the run's listening; called once after {@link attach}. */
  subscribe(handlers: NodeServerDebuggerHandlers): { dispose(): void }
  /** Arms every declared stop at once and waits for each acknowledgement; refuses a stop bound elsewhere. */
  armStops(
    stops: NodeServerStopTarget[],
    signal: AbortSignal,
  ): Promise<NodeServerArmedStop[]>
  /**
   * Re-reads where every armed stop stands now; a stop whose binding was withdrawn after arming has no `boundLine`. Implemented by the editor's debugger, which the run asks right before it marks a Bun launch prepared.
   */
  currentlyBoundStops?(): NodeServerArmedStop[]
  /**
   * Continues the entry pause exactly once; an owned hit that comes first is no entry pause and is reported as a pause instead.
   * With `{ entryPause: false }` (a Bun server launch, which has no paused entry) nothing is continued: the debugger only starts reporting stops.
   */
  releaseEntry(
    signal: AbortSignal,
    options?: { entryPause: boolean },
  ): Promise<void>
  /**
   * Bun `node-script` entry gate (phase 1): waits for the pre-entry hold global, validates working folder, subscribes to CDP `Debugger.paused`/`Debugger.resumed`, installs temporary `0:0` gate breakpoints, runs `beforeHoldRelease` immediately before releasing the hold, atomically releases the hold (`onHoldReleaseDispatched` fires right before dispatching), awaits the first pause or session end, invokes `onGatePaused` immediately upon pause capture, removes every gate breakpoint with acknowledgement, and positively verifies gate ownership.
   */
  prepareBunScriptGate?(input: {
    holdToken: string
    entryFile: string
    stopFiles: string[]
    signal: AbortSignal
    beforeHoldRelease?: (signal: AbortSignal) => Promise<void>
    onHoldReleaseDispatched: () => void
    onHoldReleaseNotExecuted?: () => void
    onGatePaused?: () => void
  }): Promise<BunScriptGateOutcome>
  /**
   * Bun `node-script` entry gate (phase 2): runs after `armStops()` verified every declared stop at the gate. Rechecks cancellation, session liveness (`!boundSessionEnded()`), source documents, and `isGatePauseStillCurrent`, invokes `onBeforeRelease` (which re-verifies stop bindings and opens the run window) right before continuing/promoting, then holds non-gate/ambiguous pauses, promotes a unique declared-stop match through normal stop accounting and capture, or continues a pure owned gate pause safely.
   */
  releaseBunScriptGate?(
    signal: AbortSignal,
    options?: { onBeforeRelease?: () => void },
  ): Promise<void>
  /**
   * Opens or closes the causal window of the declared request, so the editor tells a stop of the request from the learner's.
   * `signIn` marks a window that opens for the sign-in request: a stop that arrives in it is reported as arrived during the sign-in ({@link NodeServerDebuggerPause.inSignInAtStop}).
   * `betweenRequests` marks one that stays open while no request is out, in a run that has another one to send: late work of an earlier request still reads as that request's by its context, and nothing counts by timing.
   */
  setRequestWindow(
    open: boolean,
    options?: { signIn: boolean; betweenRequests?: boolean },
  ): void
  /** Reads an owned pause's declared inspections, its source hash and the redacted snapshot; refuses a pause that was resumed meanwhile. */
  capture(
    pause: NodeServerDebuggerPause,
    signal: AbortSignal,
  ): Promise<NodeServerStopCapture>
  /**
   * Resumes the paused thread (the run reserved the pause before).
   * With `alone` nobody asked for it, so it lets nothing else go: with any other thread stopped, also at one of Codebook's own stops, it names its thread alone, and it refuses ({@link NodeServerResumeRefusedError}) where the adapter cannot do that, while the learner holds or asked for a pause, at the first stop after a step of the learner, and while a Continue or a step for the stop is already on its way.
   */
  resume(
    pause: NodeServerDebuggerPause,
    signal: AbortSignal,
    options?: { alone?: boolean },
  ): Promise<void>
  /** Retires the breakpoint of one declared stop while its thread still stands, so the line pauses no more; the others stay. A debugger that cannot omits it. */
  retireStop?(declaredStopIndex: StopIndex, signal: AbortSignal): Promise<void>
  /** Retires every owned breakpoint, one after the other, confirmed by the adapter; the stops that already arrived are classified first, so a stop that hit while the request was out is still known as an owned hit. */
  retireStops(signal: AbortSignal): Promise<void>
  /** Removes the owned breakpoints, ends the session (detach, which resumes the target) and stops listening; safe to call again after a failure. */
  release(): Promise<void>
  /**
   * Whether the learner holds a pause of the bound session: a Pause request still waiting for its answer or its stop, or a pause stop of the learner that has not run on. The run refuses to write a request while it is true (Codebook never writes while the learner holds a pause), and the debugger keeps the request window closed meanwhile. A debugger without the editor's Pause (a direct inspector connection) omits it.
   */
  learnerPausePending?(): boolean
  /**
   * Whether the learner's pending pause is only a Pause request that has produced no stop yet (the learner holds no stop to continue). The run words its refusal differently then: there is nothing to continue until the server stops.
   */
  learnerPauseAwaitsStop?(): boolean
  /**
   * Whether the bound debug session is over for the run (the editor terminated it, or the release began), true from the turn the editor reports it. The run refuses to write a request then, and the debugger never opens the request window of that session again. A debugger without an editor session omits it.
   */
  boundSessionEnded?(): boolean
  /** Whether the target is paused at a stop the run has not been told about yet (its stack is still being read): the stop kills such a server first, since the pause may be inside the request (D14). */
  hasUnreportedPause(): boolean
  /**
   * Settles once every stop that has arrived so far had its stack read and was reported to the run (or ran on); it never rejects. The run asks it when the response ends the request, so the history keeps the stops that arrived inside the request before it writes the response. A debugger that reads no stacks in a queue omits it.
   */
  arrivedStopsReported?(): Promise<void>
}

/** The pieces a debugger factory is given. */
export type NodeServerDebuggerInput = {
  runId: RunId
  workspace: string
  /** The article's text of every source the selected node cites. */
  citedSources: ConfiguredDescriptor['sources']
  stops: NodeServerStopTarget[]
  record: (type: string, detail?: unknown) => unknown
  /**
   * Whether the run judges a declared stop by the request window as it stood when the adapter's `stopped` arrived ({@link NodeServerDebuggerPause.inRequestWindowAtStop}). A node-server run does: its request window is the HTTP exchange, which opens at the first byte. A script run does not: its capture eligibility is its own lifecycle (a stop on the entry's first statement and every later declared stop are captured), so the debugger reports no arrival evidence for it and the stop ledger judges at classification time.
   */
  stopsJudgedByArrivalWindow?: boolean
  /** A constant, read-only expression that is read on the paused top frame of each declared stop before it is reported ({@link NodeServerDebuggerPause.answerAtStop}); the server of a Chrome extension run asks there which request its code works for. */
  expressionAtStop?: string
  /** Whether a stop saves every local before it opens any value: for a run that declares no inspections, whose large objects (a request, a response) would else take the room of the locals behind them. */
  savesLocalsFirst?: true
  /** Masks the run's known secret values (the sign-in secret and session cookies) in every string a stop saves, before it is cut; read at call time, so values learned after the debugger was made still apply. Absent: nothing is masked. */
  maskKnownText?: (text: string) => string
}
