import type { BashScriptRuntime } from './bashScriptRuntimeTypes'
import type {
  ExtensionClickOutcome,
  ExtensionSideEffect,
} from './chromeExtensionActionExecutor'
import type { ChromeExtensionConfiguration } from './chromeExtensionConfigSchemas'
import type {
  CapturedExtensionStop,
  ExtensionBuildFacts,
  ExtensionServerView,
  ExtensionObservation,
  ExtensionMissedStop,
  ExtensionPreparationPhase,
  ExtensionBrowserContext,
  ExtensionSurfaceKind,
} from './chromeExtensionContracts'
import type {
  ExtensionContinueArguments,
  ExtensionIntervention,
  ExtensionPauseView,
} from './chromeExtensionDebugger'
import type {
  ChromeExtensionHistorySink,
  ExtensionHistoryIdentity,
} from './chromeExtensionHistorySink'
import type {
  ConfiguredDefinition,
  ConfiguredDescriptor,
  ConfiguredObservation,
  ConfiguredStudy,
} from './configuredStudySchemas'
import type {
  CHROME_EXTENSION_PROFILE,
  NODE_SCRIPT_PROFILE,
  NODE_SERVER_PROFILE,
  NODE_TEST_PROFILE,
  REPOSITORY_BROWSER_ACTION,
  REPOSITORY_BROWSER_PROFILE,
  REPOSITORY_OPERATION_ACTION,
  OperationKind,
  PressRefusalReason,
  REVERSE_PROXY_STATES,
  RUST_BIN_PROFILE,
  RUST_TEST_PROFILE,
  SWIFT_TEST_PROFILE,
  BASH_SCRIPT_PROFILE,
  PHP_TEST_PROFILE,
} from './constants'
import type { DevelopmentServerAdapterName } from './developmentServerAdapter'
import type {
  DebugSessionId,
  DebugThreadId,
  OneBasedLine,
  OperationNumber,
  OperationSideEffects,
  Participant,
  RunId,
  RuntimeId,
  StopIndex,
  StopNumber,
} from './domainTypes'
import type { ErrorCode, StudyError } from './errors'
import type { NodeScriptConfiguration } from './nodeScriptConfigSchemas'
import type { NodeScriptHistorySink } from './nodeScriptHistorySink'
import type {
  LibraryRunView,
  NodeScriptRuntime,
} from './nodeScriptRuntimeTypes'
import type { NodeServerConfiguration } from './nodeServerConfigSchemas'
import type { NodeServerHistorySink } from './nodeServerHistorySink'
import type { NodeTestConfiguration } from './nodeTestConfigSchemas'
import type {
  OperationConfirmationFact,
  OperationsConfirmationNotice,
  OperationsConfirmationSetting,
  OperationsConfirmationState,
  SavedSessionOperationsQuestion,
} from './operationsConfirmationTypes'
import type { OwnedBashScriptRunDependencies } from './ownedBashScriptRun'
import type {
  NodeTestSourceStop,
  NodeTestStopNotReached,
} from './ownedNodeTestRun'
import type { OwnedRustBinRunDependencies } from './ownedRustBinRun'
import type { OwnedRustTestRunDependencies } from './ownedRustTestRun'
import type { OwnedSwiftTestRunDependencies } from './ownedSwiftTestRun'
import type { PhpTestRunInput, PhpTestRuntime } from './phpTestRuntimeTypes'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import type { ReverseProxyDeclaration } from './reverseProxyDeclarationSchema'
import type { Evidence, RecordedEvent } from './runtimeSupport/evidence'
import type {
  HostConfiguration,
  ProfileLeft,
} from './runtimeSupport/hostBrowser'
import type { PauseIdentity, PauseGate } from './runtimeSupport/pauseGate'
import type {
  SavedSessionServer,
  SavedSessionStatus,
  SignInRequiredReason,
} from './runtimeSupport/savedSessionTypes'
import type { SecretFrameWithholdReason } from './runtimeSupport/secretFrameGate'
import type { RustBinHistorySink, RustBinRuntime } from './rustBinRuntimeTypes'
import type { RustTestHistorySink } from './rustTestHistorySink'
import type {
  RustTestRuntime,
  RustToolchainStatus,
} from './rustTestRuntimeTypes'
import type {
  SwiftTestRuntime,
  SwiftToolchainStatus,
} from './swiftTestRuntimeTypes'
import type { LoopbackHost } from './utils/acceptsLoopbackConnection'
import type { StateChangingRequestQuestion } from './utils/askToSendStateChangingRequest'
import type { CarriedKind } from './utils/carriedValues'
import type { BunTestReadiness } from './utils/createBunTestReadinessCheck'
import type { DeclaredRequestSummary } from './utils/describeDeclaredRequest'
import type { RepositoryPackageManagerStatus } from './utils/describeRepositoryPackageManager'
import type { NextBundler } from './utils/devScriptBundlerOf'
import type { WxtProjectReport } from './utils/discoverWxtProjects'
import type { ExtensionRequestsFact } from './utils/extensionRequestsFact'
import type { CarriedValue } from './utils/fillCarriedValues'
import type { NextRouterName } from './utils/findNextRouteFolder'
import type {
  RetryRunnerListingRelease,
  RunnerListingReleaseFailure,
} from './utils/listWithTestRunner'
import type { NodeTestResultFacts } from './utils/nodeTestResultKind'
import type { PagesDataFunctionName } from './utils/pagesDataFunctionHitVerdictOf'
import type {
  PagesAttributionSummary,
  PagesResumedHitCount,
} from './utils/pagesHitLedger'
import type { NodeTestRunPlan } from './utils/planNodeTestExecution'
import type { ApiProcessState } from './utils/readApiProcessState'
import type { ReadinessEntryRequest } from './utils/readinessEntryRecord'
import type { RepositoryAdapterReadiness } from './utils/readRepositoryAdapterReadiness'
import type { PreparedTextState } from './utils/redactPreparedTexts'
import type { RequestAttemptState } from './utils/requestAttemptState'
import type { CauseRoots } from './utils/sanitizeCause'
import type { RepositoryTestRunners } from './utils/searchRepositoryTestRunners'
import type { NodeTestVitestSearch } from './utils/searchRepositoryVitest'

export interface NodeTestRuntime {
  readonly id: RuntimeId
  /** The sentence the run's test report refused the cited test with, once a result check at the run's end could not confirm that exactly the cited test ran, or, before a Bun run's report is read, once a declared stop paused after Bun had entered a second test, or, whatever the report says, once a Bun run's declared stop paused with its test window unread; {@link StudyService.sealNodeHistory} attributes a Bun test history's stops to no test with it (F3). Absent while nothing refused the run. */
  readonly reportRefusal?: string
  prepare(): Promise<NodeTestSourceStop>
  /** The declared stops the debugger could not place, which the test ran on without, in declared order (API 1.68). */
  readonly stopsNotReached?: readonly NodeTestStopNotReached[]
  hasNextStop(): boolean
  /** Continues to the next declared stop the debugger can place; `undefined` when it could place none of those left: the test then still stands at its last stop, and {@link complete} runs it to its end. */
  advance(): Promise<NodeTestSourceStop | undefined>
  complete(): Promise<{
    exitCode: number | null
    signal: NodeJS.Signals | null
    output: string
    elapsedMs: number
    /** Why the test runner's report (Vitest's, or Bun's for a `bun-test` run) could not confirm the cited test, for a run whose non-zero exit or signal already says it did not pass; the run's error names it beside the recorded result. */
    reportFailure?: string
    /** `failed` for a `bun-test` run whose report showed the cited test failed although Bun exited with code 0: the result reads failed with that exit code ({@link nodeTestResultKind}), and the history's result entry keeps both facts. */
    reportStatus?: NodeTestResultFacts['reportStatus']
    /** The declared stops after the last captured one, which the test ran on without; the history's result entry keeps them. */
    stopsNotReached?: readonly NodeTestStopNotReached[]
  }>
  stop(): Promise<void>
}

/** Where a node-server run stands (Issue #139 task 10's state table); `stopping` also covers a failed stop that awaits its retry (D9). */
export type NodeServerState =
  | 'preparing'
  | 'ready'
  | 'request-in-flight'
  | 'paused'
  | 'learner-paused'
  | 'unattributed'
  | 'responded'
  | 'request-failed'
  | 'stopping'
  | 'stopped'

/** One declared stop of a node-server run as armed: index 0 is the configuration's `source`, then its `additionalStops` in order. */
export type NodeServerStop = {
  declaredStopIndex: StopIndex
  path: string
  declaredLine: OneBasedLine
  /** The line the debugger bound the stop to, once it verified the breakpoint; another one than declared is a later line of the same statement, unless `heldBecause` says otherwise. */
  boundLine?: OneBasedLine
  /** Why a hit there holds and is not recorded: the debugger put the stop in another statement than the declared one. */
  heldBecause?: string
}

/** What one hit of a declared stop inside the request window captured, already redacted; kept in memory for the run's lifetime in a shape the next cycle's durable server journal can serialize. */
export type NodeServerCapture = {
  declaredStopIndex: StopIndex
  /** One-based: `declaredStopIndex + 1`. */
  stopNumber: StopNumber
  pauseGeneration: number
  path: string
  /** The line the stop stood on. */
  line: OneBasedLine
  /** The line it was declared on, present only when the debugger moved it to a later line of the same statement. */
  declaredLine?: OneBasedLine
  /** SHA-256 of the executed source file's text at the hit. */
  sourceHash: string
  /** The declared inspections' values by `<mode>:<path>` (`value:user.id`, `type:user.id`), redacted ({@link redactInspectedValue}). */
  facts: Record<string, unknown>
  /** Declared inspections the debugger could not read, each as `<mode>:<path>` with its reason. */
  unavailable: Array<{ path: string; reason: string }>
  /** The redacted debugger snapshot (frames, scopes, variables) of the hit. */
  snapshot?: ReplayDebugSnapshot
  /** Milliseconds since the run's launch. */
  capturedAtMs: number
  /**
   * How the hit was tied to the declared request, a live field of the capture that only the saved formats of a run with declared headers, variables or several requests hold:
   * - `request`: the stopped work runs in a declared request's own async context, which its `x-codebook-request` header gives the server's preload or bootstrap
   * - `timing`: the context could not decide (no context in the server process, no request of the run met yet, or no answer from the runtime), so the stop counts as the request's because it arrived while the request was out
   */
  attribution: 'request' | 'timing'
  /** The declared request the hit belongs to, from 1; present only for a run with several requests, and absent there when nobody can tell ({@link NodeServerCapture.openRequests}). */
  requestNumber?: number
  /** The requests that were out when a hit arrived whose context could not decide between them; present only then. */
  openRequests?: number[]
  /** How long the stop held the process, from the native stop to its end; present once that is over. */
  heldMs?: number
  /** Present while Codebook lets the stop go on by itself (`hold: "record"`), and after it did; a stop that was kept for somebody to continue has none. */
  goesOn?: true
  /** Why a stop that goes on by itself was kept for somebody to continue all the same, or why a stop the debugger put elsewhere holds without values. */
  heldBecause?: string
}

/** A stop with `hold: "record"` that is over, as the run resource lists it: what was captured, without the debugger's snapshot, and with `heldBecause` when somebody had to continue it. */
export type NodeServerRecordedStop = Omit<
  NodeServerCapture,
  'snapshot' | 'goesOn'
>

/** Which request a captured hit belongs to, and how that is known: the part of a {@link NodeServerCapture} the run decides before the values are read. */
export type NodeServerStopCause = Pick<
  NodeServerCapture,
  'attribution' | 'requestNumber' | 'openRequests'
>

/** The current pause at a declared stop inside the request window, with the identity a continuation copies; `generation` is the run-wide pause generation. */
export type NodeServerPause = PauseIdentity & {
  declaredStopIndex: StopIndex
  stopNumber: StopNumber
  /** Index into {@link NodeServerView.captures} of this pause's capture. */
  captureIndex: number
  /** Why a stop that goes on by itself (`hold: "record"`) stands here all the same, or why nothing is recorded of a stop the debugger put elsewhere. */
  heldBecause?: string
}

/** A pause Codebook neither owns nor resumes: the learner's own (a learner breakpoint, `debugger;`, an exception, the pause button) or a declared stop hit outside the request window. */
export type NodeServerHeldPause = {
  kind: 'learner' | 'unattributed'
  /** The debug adapter's stopped reason, such as `breakpoint`, `exception` or `pause`. */
  reason: string
  sessionId: DebugSessionId
  threadId: DebugThreadId
  path?: string
  line?: OneBasedLine
}

/** The declared request as it was sent. */
export type NodeServerSentRequest = {
  key: string
  method: string
  /** The path it went to, the values of earlier answers in it; as declared for a request that could not go out for want of one. */
  path: string
  bodyBytes: number
  /** The declared headers; absent when the request declares none. */
  headers?: Record<string, string>
  /** The cookies or the token it took from earlier answers, in words and never with a value; absent when it took none. */
  carried?: CarriedKind[]
  /** The plain values it took from earlier answers (`carries.values`), each with the request and the property it came from; absent when it took none. */
  carriedValues?: CarriedValue[]
  /** The loopback address the bytes went to, as `127.0.0.1:<port>` or `[::1]:<port>`. */
  address: string
  /** Milliseconds since the run's launch. */
  sentAtMs: number
}

/** The response observed for the declared request; HTTP 4xx and 5xx are observed responses too. */
export type NodeServerResponse = {
  status: number
  contentType?: string
  /** The response headers that answer a question by themselves (`content-language`, `etag`, `retry-after`), a closed list ({@link SHOWN_RESPONSE_HEADERS}), masked; absent when the server sent none of them. Never a cookie, and none of an application's own `x-…`. */
  headers?: Record<string, string>
  /** The shown body, redacted: up to its first 8,192 bytes as UTF-8 text (cut at a code point with `… <n> more bytes`; invalid UTF-8 as U+FFFD with `(not valid UTF-8)`), or `(binary, <n> bytes)`. */
  body: string
  bodyBytes: number
  /** True when the read did not reach the body's end: it stopped at 1 MiB and the socket was destroyed (`(cut at 1 MiB)`), or the response is {@link NodeServerResponse.stillOpen}. */
  readCut: boolean
  /** Present while the server has not ended the response (a stream): `body` and `bodyBytes` are what has arrived so far. */
  stillOpen?: true
  /** A redirect's `Location` as a same-origin path, or `(another origin)`; redirects are never followed. */
  location?: string
  /** Milliseconds from the request to the end of its response; for one that is still open, to its headers. */
  elapsedMs: number
  /** How long of that stops held the server, overlapping ones once; absent when none did. */
  heldMs?: number
  /** What a long hold means for an answer of 500 or more ({@link describeLongHold}); absent for every other one. */
  heldNotice?: string
}

/** A failure that ended the declared request, not the server (D1): the run reads `request-failed`. */
export type NodeServerRequestFailure = {
  code: Extract<
    ErrorCode,
    | 'REQUEST_FAILED'
    | 'REQUEST_TIMEOUT'
    | 'NODE_SERVER_SIGN_IN_FAILED'
    | 'REQUEST_VALUE_MISSING'
    | 'LISTENER_NOT_OWNED'
    | 'PORT_OWNER_UNKNOWN'
  >
  message: string
  /** How long stops held the server while the request was out; absent when none did. */
  heldMs?: number
  /** Structured fields of the failure, present only for a run with `signIn`: `{ phase }` for a failure after the sign-in was written, `{ status, reason }` for a refused sign-in. */
  details?: Readonly<Record<string, unknown>>
}

/** Where a run's optional sign-in stands: `none` before the learner is asked, `awaiting-learner` while the editor asks, `signing-in` while the sign-in request is out, then `signed-in` or `failed`. */
export type NodeServerSignInView = {
  state: 'none' | 'awaiting-learner' | 'signing-in' | 'signed-in' | 'failed'
  /** The HTTP status of the sign-in response, once it arrived. */
  status?: number
}

/** One declared request of a run with several, as the run resource lists it. */
export type NodeServerRequestView = {
  /** Its place in the declaration, from 1: `request`, then `additionalRequests`. */
  number: number
  method: string
  path: string
  /** `not-sent`, or where its attempt stands: `prepared` (its connection is checked, no byte left), `written` (no answer yet), `headers` (its response is open), `ended` or `broken` ({@link RequestAttemptState}). */
  state: 'not-sent' | RequestAttemptState
  sentAtMs?: number
  /** What it took from earlier answers ({@link NodeServerSentRequest.carried}). */
  carried?: CarriedKind[]
  /** The plain values it took ({@link NodeServerSentRequest.carriedValues}). */
  carriedValues?: CarriedValue[]
  /** Its answer; absent for the request sent last, whose answer is {@link NodeServerView.response}. */
  response?: NodeServerResponse
  failure?: NodeServerRequestFailure
}

/** What a node-server run shows the service: its state, stops, current or held pause, request, response or failure, and captures. */
export type NodeServerView = {
  state: NodeServerState
  /** The launched server's pid (also its process group). */
  pid?: number
  /** The loopback endpoint readiness selected (`127.0.0.1` when both accept). */
  address?: { host: LoopbackHost; port: number }
  stops: NodeServerStop[]
  /** Zero-based indices of declared stops hit during preparation, before readiness: the request may not reach those lines. */
  stopsHitAtStart: number[]
  /** Zero-based indices of declared stops the sign-in request reached; Codebook resumed them without capturing. Present only for a run with `signIn`. */
  stopsHitDuringSignIn?: number[]
  /** Zero-based indices of declared stops that work of another request than their `afterRequest` reached; Codebook continued them without capturing. Present only for a run with several requests. */
  stopsHitByOtherRequests?: number[]
  /** The sign-in's progress; present only for a run with `signIn`. */
  signIn?: NodeServerSignInView
  /** Zero-based indices of declared stops hit during the request, in hit order. */
  stopsReached: number[]
  /** The run-wide pause generation; it grows with every pause. */
  pauseGeneration: number
  pause?: NodeServerPause
  heldPause?: NodeServerHeldPause
  /** The request sent last, with its response or failure below; {@link NodeServerView.requests} lists every one of a run with several. */
  request?: NodeServerSentRequest
  response?: NodeServerResponse
  requestFailure?: NodeServerRequestFailure
  /** Every declared request of a run with `additionalRequests`, in the order of the declaration. */
  requests?: NodeServerRequestView[]
  /** What the next `http-request` sends, for the learner to hear before it goes out; present only while a run with declared headers, variables or several requests has one left. */
  nextRequest?: DeclaredRequestSummary & {
    number: number
    of: number
    /** The earlier request it waits for: its first byte has not left, or its answer holds what this one carries. `http-request` is no next action meanwhile. */
    waitsForRequest?: number
  }
  captures: NodeServerCapture[]
  /** The stops with `hold: "record"` that Codebook let go on by itself, and those that somebody continued, in the order the server reached them, each once its request is answered or over; present only for a run that declares `hold: "record"`. */
  recordedStops?: NodeServerRecordedStop[]
  /** True once a request hit more than 16 captures: the owned breakpoints were retired and the request went on uncaptured. */
  captureBudgetExhausted: boolean
  /** A failure that ends the run (SERVER_EXITED, PAUSE_HOLD_EXPIRED, RUNTIME_FAILED, or a preparation refusal): the service sets it as the run's error and stops the run. */
  runFailure?: StudyError
  /** How many stops failed so far; the second failure's message names the pid (D9). */
  failedStops: number
}

/**
 * The node-server run the service drives (Issue #139 tasks 9–10): it launches the repository's server under the debugger, arms the declared stops, sends the declared request once, captures the hits and stops the server.
 * Created by {@link StudyEnvironment.createNodeServerRun}; the service reads {@link NodeServerRuntime.view} for state and answers, and owns receipts, keys and the confirmation of a state-changing request.
 */
export interface NodeServerRuntime {
  readonly id: RunId
  /** Launches, attaches, arms every declared stop, releases, waits for readiness and verifies the listener; resolves when the run is `ready`, rejects with the run's typed {@link StudyError}. */
  prepare(): Promise<void>
  view(): NodeServerView
  /** Milliseconds since the server launched, the clock every history entry carries; `0` before a launch. Read by the seal for the end entry's time. */
  elapsedSinceLaunchMs(): number
  /** Calls the listener after every change of {@link NodeServerRuntime.view}. */
  onDidChange(listener: () => void): { dispose(): void }
  /** Sends the next declared request once; resolves once its bytes went to the owned listener (the response arrives in the view). Throws `RUN_NOT_READY`, `REQUEST_ALREADY_SENT` (none is left), `LEARNER_PAUSED`, or `LISTENER_NOT_OWNED` with zero bytes sent. With `signIn` the learner's typed `secret` is required and the first bytes are the sign-in request; the declared request follows by itself. */
  sendRequest(key: string, options?: { secret?: string }): Promise<void>
  /** The secrets the learner typed for this run's sign-in and the session cookie forms it learned, in memory only; every sink that stores or serves run data masks them. Present only on a run with `signIn`. */
  readonly learnerSecrets?: ReadonlySet<string>
  /** Tells the run that the service is (or no longer is) asking the learner for the sign-in secret, so the view reads `awaiting-learner`. Present only on a run with `signIn`. */
  setSignInAwaiting?(awaiting: boolean): void
  /** Continues the current pause: reserves its generation atomically, then resumes; resolves once the debugger resumed. Throws `STALE_PAUSE`, `NO_PAUSE` or `LEARNER_PAUSED`. */
  continue(pause: PauseIdentity): Promise<void>
  /** Stops the server within one 10 s deadline (D14 v3: a server paused in the debugger, or with its request under way, is ended before its debugger detaches, so the paused code never runs on; otherwise detach, SIGTERM, SIGKILL after 5 s); idempotent, retryable after a failure. */
  stop(): Promise<void>
}

/** The phase of a chrome-extension run (SR17): `starting`, the preparation phases the launch and the debugger report, then `opened` while the surface's own code starts, `ready`, `paused`, `observing` and the two endings. Before `ready` only a stop with `afterClick: 0` is a learning stop. */
export type ChromeExtensionPhase =
  | 'starting'
  | 'building'
  /** The extension's own server starts, before the test browser. */
  | 'starting-server'
  | ExtensionPreparationPhase
  /** The extension's own code runs at its opening, under the debugger; the first operation waits for its end. */
  | 'opened'
  | 'ready'
  | 'paused'
  | 'observing'
  | 'completed'
  | 'failed'

/**
 * One read of the run's declared observation as the run resource reports it (CR9, ER23): a value (masked, root-hidden, cut at 4,096 characters with `truncated`), a missing element or key, or a failed read with its cause.
 * A real `null` is a value; `missing` and `unavailable` are distinct from it.
 */
export type ChromeExtensionObservedRead =
  | { value: unknown; truncated?: true }
  | { missing: true }
  | { unavailable: true; cause: string }

/** The observation report of a chrome-extension run (CR9, DXR7): the baseline read at `ready` and the read after the last click. */
export type ChromeExtensionObserved = {
  kind: ExtensionObservation['kind']
  before: ChromeExtensionObservedRead
  after: ChromeExtensionObservedRead
  /** Compared on the unmasked canonical values; absent when either read is unavailable. */
  changed?: boolean
  /** Milliseconds since the run's launch when the after read agreed. */
  observedAtMs: number
}

/** What one `extension-click` call answers (SR2, DXR4); the progress is read when the call returned. */
export type ChromeExtensionClickAnswer = {
  /** 1-based index of the declared click this call performed (DXR8). */
  clickIndex: number
  outcome: ExtensionClickOutcome
  inputsApplied: number
  clickDispatched: boolean
  inputEffects: ExtensionSideEffect[]
  clickEffect: ExtensionSideEffect
  /** One sentence for each text or choice that its control did not simply keep; left out when there is none. */
  valueNotes?: string[]
}

/** One console line of the extension (C3), masked, root-hidden and cut at the event limit. */
export type ChromeExtensionOutputLine = {
  context: ExtensionBrowserContext
  text: string
  /** Milliseconds since the run's launch. */
  atMs: number
}

/** What a chrome-extension run shows the service: the run resource's `chromeExtension` block and `claimable` come from it (SR17, CR5, CR9, CR10, ER16, DXR7). */
export type ChromeExtensionView = {
  phase: ChromeExtensionPhase
  /** What builds the extension while the phase is `building`: `WXT 0.21.4` or `script build`. */
  buildingWith?: string
  /** Whether the run waits for a value that the learner types in the editor's box (`seed.secrets`). */
  asksForValue?: true
  /** What built the extension (the project's WXT with its version, or its own script and the folder) and how long it took; absent before the build ended and for an unpacked run. */
  build?: ExtensionBuildFacts
  /** How far each click's prepared input texts were resolved (`secret` or `plain` once typed), by click then input; the texts are never in the view. */
  inputStates?: PreparedTextState[][]
  /** Set once `starting` resolved the configuration; absent while the run is still resolving it or when it refused before. */
  extension?: {
    id: string
    surface: { kind: ExtensionSurfaceKind; path: string; url: string }
    /** The page that the popup opened over: its address on this computer, and its file below the repository or the title Codebook gave it. */
    tab?: { url: string; path?: string; title?: string }
    /** The manifest's `name`, `permissions` and `host_permissions` (CR5). */
    manifest: {
      name: string
      permissions: readonly string[]
      hostPermissions: readonly string[]
    }
  }
  /** Clicks performed of declared (CR9's `procedure`), each counted once its own work has ended, so one that a stop holds or that was cut off is not among them; `clickInFlight` is the 1-based index of a click whose call has not settled; `clickWorkPending` says the latest click's work still goes on after its call answered `paused` or `running`. */
  procedure: {
    clicksDeclared: number
    clicksPerformed: number
    clickInFlight?: number
    clickWorkPending?: boolean
  }
  /** One sentence for each text or choice of the run that its control did not simply keep: the app changed it, or its limits do not allow it. */
  valueNotes?: readonly string[]
  /** The answer of the latest click call, updated while its steps go on. */
  lastClick?: ChromeExtensionClickAnswer
  /** Every open pause with its own continue arguments (ER16). */
  pauses: ExtensionPauseView[]
  /** Every captured declared stop, in capture order. */
  captures: CapturedExtensionStop[]
  stopsDeclared: number
  /** 1-based indexes of declared stops not reached (DXR8). */
  stopsNotReached: StopNumber[]
  /** Why each of {@link ChromeExtensionView.stopsNotReached} was not reached; absent while the run can still reach them, and when none is left. */
  stopsMissed?: ExtensionMissedStop[]
  /** The extension's own server, for a run that declares one. */
  apiServer?: ExtensionServerView
  /** What each operation of the popup or page run sent, the opening (operation 0) included and one that sent nothing left out: read when the opening, each operation and the run ended. Absent before, and for a content script's page. */
  requests?: readonly ExtensionRequestsFact[]
  /** `complete` or `partial` (any stop not reached) once the run is `completed` or was stopped after `ready` (SR17, SR22). */
  result?: 'complete' | 'partial'
  /** The observation once read; `null` when the run was stopped before its last click (SR22); absent before. */
  observed?: ChromeExtensionObserved | null
  /** `true` only when the run completed and the observation was read (changed, unchanged or missing) (DXR7). */
  claimable: boolean
  interventions: readonly ExtensionIntervention[]
  outputs: readonly ChromeExtensionOutputLine[]
  /** Output lines dropped after the run's output limit, {@link EXTENSION_OUTPUT_EVENT_LIMIT}. */
  outputsDropped: number
  /** Why the run shows no Application view (the editor refused to place it), masked and root-hidden; absent while the view opened (DR6). */
  viewUnavailable?: string
  /** The failure that ended the run (`failed`), or `OBSERVATION_UNAVAILABLE` beside a `completed` run. */
  runFailure?: StudyError
  /** What the cleanup could not confirm (ER18); absent until the cleanup ran. */
  cleanup?: {
    profileLeft: boolean
    exitConfirmed: boolean
    /** The process of the extension's server that could not be confirmed gone. */
    serverLeft?: number
  }
}

/**
 * A chrome-extension run the service drives (Cycle 0061 pt2): resolves and checks the declaration, launches the owned Chrome with the unpacked extension, attaches the editor's debugger, arms the stops, performs one declared click per call, observes the result and cleans up through one path.
 * Created by {@link StudyEnvironment.createChromeExtensionRun}; the service owns keys, receipts (DXR3), the run resource and the save/explain refusal (SR13).
 */
export interface ChromeExtensionRuntime {
  readonly id: RunId
  /** Runs `starting` through `ready` and reads the observation baseline; resolves at `ready`, rejects with the run's typed {@link StudyError} after its cleanup. */
  prepare(): Promise<void>
  view(): ChromeExtensionView
  /** Calls the listener after every change of {@link ChromeExtensionRuntime.view}. */
  onDidChange(listener: () => void): { dispose(): void }
  /**
   * Performs the next declared click and answers once a declared stop pauses, the work settles or the return bound passes (SR2).
   * @throws `RUN_NOT_READY`, `RUN_PAUSED`, `ACTION_IN_PROGRESS`, `NO_MORE_ACTIONS`, `SELECTOR_NOT_FOUND` or `SERVICE_WORKER_NOT_ATTACHED` with nothing consumed; `INPUT_PARTIAL`, `CLICK_OUTCOME_UNKNOWN`, `DIALOG_UNDECLARED`, `SOURCE_CHANGED`, `SERVICE_WORKER_RESTARTED` after the run failed and was cleaned up.
   */
  click(): Promise<ChromeExtensionClickAnswer>
  /** Continues one declared pause with the arguments the run resource listed (DXR5). @throws `STALE_PAUSE`, `NO_PAUSE`, `LEARNER_PAUSED`, `SOURCE_CHANGED`. */
  continue(args: ExtensionContinueArguments): Promise<void>
  /** Ends the run through its one cleanup path (CR14); idempotent; a stop before the last click leaves `result: 'partial'` and `observed: null` (SR22). */
  stop(): Promise<void>
}

/** What {@link StudyEnvironment.createChromeExtensionRun} is given. */
export type ChromeExtensionRunInput = {
  /** The service's run id, named in the debug session and the journal. */
  runId: RunId
  /** The strictly parsed declaration. */
  configuration: ChromeExtensionConfiguration
  /** `codebook_start`'s `acknowledgedPermissions`, matched exactly against the manifest's permissions that reach outside the test profile (ER5). */
  acknowledgedPermissions: readonly string[]
  /** Journals the run's whitelisted `chrome-extension.*` events (SR32). */
  record: (type: string, detail?: unknown) => unknown
  /** The service's private roots, hidden in journaled text and causes. */
  privateRoots?: CauseRoots
  /**
   * Starts the run's history once its declaration resolved (the header names the extension, so the run cannot ask earlier). The run tells the sink each pause, capture, continue, the surface ending and the result, and the Application view gives it the surface's frames.
   * Resolves to `undefined` when no history could start, and the run goes on unrecorded; it never rejects. Absent → the run does not record.
   */
  beginHistory?: (
    identity: ExtensionHistoryIdentity,
  ) => Promise<ChromeExtensionHistorySink | undefined>
  /** Why no history started, once `beginHistory` resolved to `undefined`; the Application view's header words it as `Not recorded · <reason>`. */
  historyUnavailable?: () => string | undefined
  /**
   * Asks the learner for values of the extension's storage (`seed.secrets`), one box each; the service hides each value everywhere before the run gets it.
   * @returns The values by key; `undefined` when a box was closed or not answered in time.
   */
  askStoredValues?: (
    keys: readonly string[],
  ) => Promise<ReadonlyMap<string, string> | undefined>
  /** Told `true` when the Application view starts to wait for the editor window to come to the front, and `false` when that wait is over; the run resource says so meanwhile. */
  onWindowAwaited?: (isAwaited: boolean) => void
}

/** A pause as the run's snapshot carries it: the saved observation's fields (`pageRequests` and `page` included, with their types from the study schema) plus the live-only `preparationRequest`. */
export type ConfiguredRuntimeSnapshot = Omit<
  ConfiguredObservation,
  'snapshotUri' | 'interpretations'
> & {
  /** What ran at this pause (`proxy`: the project's proxy or middleware, before the page of its request, API 1.77): the page, a server action, a server render (the paused script's layer decides between those two) or an App Router route handler, which is observed after an operation. */
  execution?:
    | 'browser'
    | 'server-action'
    | 'server-render'
    | 'route-handler'
    | 'api-route'
    | 'proxy'
  /** Route-handler pauses only: the HTTP method of the matched browser request, the route pattern from the file path (`/api/boards/[id]`) and the request's pathname (`/api/boards/42`). */
  routeHandler?: { method: string; route: string; path: string }
  /** Set only when `execution` is `api-route`: the Pages API route handler's request method, its route pattern from the file path and the request's masked pathname. */
  apiRoute?: { method: string; route: string; path: string }
  /** The position of the stop in the declared stop list. */
  declaredIndex?: StopIndex
  /** The order in which the run paused its stops (0-based). */
  executionIndex?: number
  /** Server-render pauses only: why the pause is attributed to the entry route's render; `preparation` is a pause in a request Codebook itself made while preparing the run (its readiness request or a saved-session warm load), see {@link ConfiguredRuntimeSnapshot.preparationRequest}. */
  attribution?: 'entry-load' | 'after-operation' | 'unconfirmed' | 'preparation'
  /** Present (`module`) only on a server-render pause made while a module was being evaluated: the paused stack holds that module's own top-level frame. */
  scope?: 'module'
  /** With `preparation`: which of Codebook's own requests evaluated the module; a live field only, never saved in a study. */
  preparationRequest?: 'readiness' | 'warm-load'
  /** With `after-operation`: the operation (k >= 1) after which the render was observed. */
  operationIndex?: OperationNumber
}
export type RuntimeSnapshot = ConfiguredRuntimeSnapshot
export type RuntimeAction =
  typeof REPOSITORY_BROWSER_ACTION | typeof REPOSITORY_OPERATION_ACTION
/**
 * The progress of one declared operation of a version 3 run, as the run resource lists it in `operations` (ENG-2): it moves forward only.
 * `ack` and `valueCheck` stay `pending` while a stop inside the control's `input` or `change` handler is paused; `effect` becomes `after-verified` once the operation's own `after` conditions held (for the last operation, the run's).
 */
export type OperationRecord = {
  /** 1-based, as in `afterOperation` and every receipt. */
  index: number
  kind: OperationKind
  title: string
  state: 'not-run' | 'sending' | 'paused' | 'done' | 'failed'
  ack: 'pending' | 'yes'
  valueCheck: 'pending' | 'passed' | 'failed' | 'n/a'
  effect: 'pending' | 'dispatched' | 'after-verified'
  /** Set when a non-last operation was sent and acknowledged but its own `after` did not hold in time (API 1.68): what did not hold. The run stays `ready` for the next operation, and `effect` stays `dispatched`. */
  afterNotMet?: string
  /** The selector the operation was sent to in place of its declared one, after the run had refused the declared one unsent ({@link OperationRefused}, API 1.68). Its kind, title, text, option and key stay as declared. */
  correctedSelector?: string
  /** Only for a `text` operation with `typing` (API 1.69): how many characters of its text the page has received so far. */
  typedCharacters?: number
  /** Only in a run that names pages (API 1.76): the path the browser showed when the input was sent. */
  page?: string
  /** Only in a run that names pages (API 1.77): each answer that sent the visit of this operation on to another address, as the browser reported it. An end that lies on another site is left out. */
  redirects?: { status: number; from?: string; to?: string }[]
}
/** The operation a version 3 run refused before anything reached the page and can still take (API 1.68): the run stays `ready` for it, so a wrong selector costs no new run. */
export type OperationRefused = {
  operationIndex: OperationNumber
  code: string
  reason?: string
  /** The configuration path that was refused, such as `operations[1].selector`. */
  path: string
  message: string
  sent: 'not-sent'
  /** What the chat can do now without a new run. */
  next: string
}
/** A declared stop of a version 3 run that its operation (API 1.68), or the load of the entry page (API 1.84), did not reach in time: the page went on without pausing there, which says nothing about later runs of the line. */
export type StopNotReached = {
  /** The stop's position in the declared stop list. */
  declaredIndex: StopIndex
  /** The operation (1-based) the stop was declared after; 0 for a stop of the entry load. */
  afterOperation: number
  /** `<path>:<line>` as declared. */
  stop: string
  /** How long Codebook waited and what it knows about the breakpoint. */
  reason: string
  /** A server render, route handler or API stop only: the facts a failure of the same stop carries (its route, the hits the run resumed, what the API process was doing). A live field, never saved in a study. */
  serverRender?: OperationFailure['serverRender']
}
/** The first failure of an operation of a version 3 run, with the fields that decide a retry (DX-5); the service adds the run's address. */
export type OperationFailure = {
  code: string
  operationIndex: OperationNumber
  /** The configuration path the fix is made at, such as `operations[2].selector`. */
  path?: string
  sent: 'not-sent' | 'sent'
  sideEffects: OperationSideEffects
  /** `<runId>#<operationIndex>`: the id of the structured Output > Codebook line that records the failure. */
  logId: string
  /** Set only for `SIGN_IN_REQUIRED`: why the page asked for sign-in. */
  reason?: SignInRequiredReason | PressRefusalReason
  /** Set only for `SERVER_STOP_NOT_REACHED`: which server-render stop was not reached and which stops did pause. */
  serverRender?: ServerRenderFailure
  /** Set only for `ENTRY_LOAD_TIMEOUT`: the entry route, the last stop that paused and the time since the entry navigation started. */
  entryLoad?: EntryLoadFailure
}
/** The fields `SERVER_STOP_NOT_REACHED` carries beyond the operation fields; `operationIndex` of the failure is 0 for the entry render. */
type ServerRenderFailure = {
  phase: 'entry-render' | 'after-operation'
  /** `<path>:<line>` of the stop that was not reached. */
  stop: string
  pausedStops: string[]
  notReachedStops: string[]
  /** Set only for a route-handler stop that no request reached: its route pattern, the method of the page's request in the window when one was seen, and the hits the run resumed by reason. */
  routeHandler?: {
    route: string
    method?: string
    resumedHits: { reason: string; count: number }[]
  }
  /** Set only for an API-route stop (Cycle 0088) that no request reached: its route pattern and the hits the run resumed by reason. */
  apiRoute?: {
    route: string
    resumedHits: { reason: string; count: number }[]
  }
  /** Set only for a stop in the Vite dev server's own process (API 1.67) that no request of the page reached: the hits the run resumed by reason. */
  viteServer?: { resumedHits: { reason: string; count: number }[] }
  /** Set only for a stop in the PHP that serves a `laravel-dev` page: the hits PHP ran past, by reason ({@link PhpPassReason}). */
  php?: { resumedHits: { reason: string; count: number }[] }
  /** Set only for an API server stop (API 1.44): what the run measured of the API process when the deadline ran out (`details.apiProcess`). */
  apiProcess?: ApiProcessState
  /** Set only for a Pages run: what the failure adds there (`details.router`, `resumedHits`, `attributionMode`, `nextVersion`). */
  pages?: PagesNotReachedFacts
}
/** The fields a Pages run adds to `SERVER_STOP_NOT_REACHED`. */
export type PagesNotReachedFacts = {
  /** The hits of the unreached stop the run resumed, by reason (and route). */
  resumedHits: PagesResumedHitCount[]
  /** How a hit was attributed to the entry page's data function: by reading the async chain of the paused event. */
  attributionMode: 'async-chain'
  /** The `next` package version, when readable. */
  nextVersion?: string
}
/** The fields `ENTRY_LOAD_TIMEOUT` carries. */
type EntryLoadFailure = {
  entryRoute: string
  /** The stop of the load that paused last; absent when none did. */
  lastPausedStop?: string
  elapsedMs: number
  /** Set only for a Pages run. */
  router?: 'pages'
}
export type RuntimeDefinition = ConfiguredDefinition
/**
 * How serious a line in Output > Codebook is.
 * Made by whoever writes the line: `error` for a failure or a refused run, `info` for everything else, an operation that was refused before it was sent included.
 * @example 'info' // an operation was sent
 */
export type RunLogLevel = 'info' | 'error'
export type RuntimeControl = Readonly<{
  signal: AbortSignal
  deadlineAt: number
  preparationDeadlineAt: number
  /** Moves the service's own end of the run by the time in which the project's server works on what the run asked of it ({@link ServerAnswerWait}); negative to move it back. */
  moveDeadline?: (milliseconds: number) => void
  /** The service's id of the run, which an operation's log id (`<runId>#<operationIndex>`) and Output > Codebook lines name; the run's own id when absent. */
  runId?: RunId
  /** Receives one plain Output > Codebook line per operation event of a version 3 run (dispatch, receipt, effect, refusal); the lines never hold a secret. */
  outputLog?: (line: { level: RunLogLevel; text: string }) => void
  /** Reads, read-only, the secrets the learner typed in any run of the service as they stand at each read (the service's {@link StudyService.learnerSecretsOfRuns}), so the run's request facts cut a kept path at a secret of an earlier run too; absent for a run no service started, which then knows only its own. */
  learnerSecretsOfRuns?: () => ReadonlySet<string>
  /** The service's private folders, which the run of a Laravel page hides in PHP's values and output; absent for a run no service started. */
  privateRoots?: CauseRoots
  /** Awaits exclusive secret registration on {@link StudyService}'s {@link SecretWriteGate} before a secret enters the page or response output. */
  registerLearnerSecrets?: (values: Iterable<string>) => Promise<number>
  /** Writes the private files of the run's explanations again with every secret known by now hidden: one can cite a value that a later request told as a secret. Absent for a run no service started. */
  saveExplanationsAgain?: () => Promise<void>
  /** Snapshots active window-wide learner secrets paired with the current monotonic secret epoch. */
  snapshotLearnerSecrets?: () => {
    readonly epoch: number
    readonly secrets: ReadonlySet<string>
  }
  /** Runs a disk evidence write under a shared {@link SecretWriteGate} permit for `snapshot.epoch`, refusing with {@link StaleSecretSnapshotError} if a secret entered meanwhile. */
  withSecretWritePermit?: <Value>(
    snapshot: { readonly epoch: number; readonly secrets: ReadonlySet<string> },
    work: () => Promise<Value>,
  ) => Promise<Value>
}>
export type RuntimeSource = {
  source: string
  javascript: string
  sourceMap: string
  /** True when `javascript` and `sourceMap` are the masked copy (env-file values replaced by the mask): their text no longer hashes to the seal's hashes, which name the executed bytes. */
  redacted?: boolean
  /** With `redacted`, and for the one module of a script that holds many: the SHA-256 of the executed JavaScript and map bytes the run still holds, so a resource read can check them against the seal although the served text is another. */
  executedHashes?: { javascript: string; sourceMap: string }
}
export type { Participant } from './domainTypes'
export type RuntimeParticipant = {
  sessionId?: DebugSessionId
  pause: PauseIdentity | undefined
  phase: PauseGate['phase']
  snapshot: ConfiguredRuntimeSnapshot | undefined
  continued?: PauseIdentity
  conflict: boolean
}
/** How a `laravel-dev` run shows its application ({@link ConfiguredRuntimeView}). */
export type LaravelRunView = {
  /** `planning` reads the project and `confirming` waits for the learner, both before anything of the project ran; `starting` starts Vite and PHP. */
  state: 'planning' | 'confirming' | 'starting' | 'serving' | 'ended' | 'failed'
  laravelVersion?: string
  phpVersion?: string
  /** Absent for a run with page stops only, which needs no Xdebug. */
  xdebugVersion?: string
  /** Where the page is opened; PHP serves it. */
  origin?: string
  /** Where the page's modules come from. */
  viteOrigin?: string
  /** What `phpServer.env` adds to PHP's environment. */
  environment?: Record<string, string>
  outputTail?: string
  /** PHP's process group when its end could not be confirmed; its record and its private folder stay with it. */
  leftGroup?: number
}
/**
 * Which profile a page's run started its browser with: the learner's `saved` sign-in, or a `fresh` one that knows nobody.
 * Made by {@link ConfiguredBrowserRun} when it plans the run, from what the learner saved and what the configuration asks for.
 * @example 'saved' // the app opens signed in
 */
export type BrowserSessionStart = 'fresh' | 'saved'
/** What the learner waits for while a run is on its way to its entry page ({@link describePreparationStep}), and the moment its seconds count from (epoch milliseconds). */
export type PreparationWait = { text: string; startedAtMs: number }
export type ConfiguredRuntimeView = {
  runId: RuntimeId
  /** The origin the owned app listens on (the project's own port), once it is ready. */
  applicationOrigin?: string
  /** Where the app's port was declared (D67): the `dev` script's own `-p`/`--port`, a `PORT=` that the script assigns (also in a script it delegates to), or Next's default 3000; the text also says when 3000 was taken because the script has a form Codebook does not read. `.env*` files are not read. */
  applicationPortSource?: string
  /** A `next-dev-webpack` run that declared `reverseProxy` (API 1.40): the declaration, how far its check went (`state` stays the last state the check reached when the run ended for another reason, so a `resolving` or `proving` block on a failed run means the check did not finish), and (once resolved and proved) the address Codebook trusts and the proof's duration. */
  reverseProxy?: {
    origin: string
    upstreamPort: number
    state: (typeof REVERSE_PROXY_STATES)[number]
    address?: string
    proofMs?: number
  }
  /** How a `vite-dev` or `react-scripts-dev` start differs from the project's own start script (API 1.63): skipped preparation, a declared command, declared variables by name. Absent when it does not. */
  startNotes?: string[]
  /** One sentence per declared condition that Codebook compared with what a form field holds now, not with its HTML attribute (`[value="…"]`, `[checked]`, `[selected]` in its selector; API 1.63), or whose `visible` held on a control with `opacity: 0` (API 1.68). Absent while no condition was. */
  conditionNotes?: string[]
  /** The Vite version a `vite-dev` run started, read from the resolved `vite/package.json`. */
  viteVersion?: string
  /** The Expo SDK version an `expo-web-dev` run started, read from the resolved `expo/package.json`. */
  expoVersion?: string
  /** A `vite-dev` run that declared `library`: the library facts in the node-script vocabulary (API 1.34), with the observation `pending` until the run ends. */
  library?: LibraryRunView
  /** Set while a library run waits for the learner (`confirming`) or builds (`building`); absent once the server starts. */
  libraryPhase?: 'confirming' | 'building'
  /** Set while the run waits for its editor window to come to the front, because the editor shows the application only there. */
  awaitsWindow?: true
  /** What a run on its way to its entry page waits for, in one sentence, and since when; absent at a pause and once the page stands there. */
  preparationWait?: PreparationWait
  /** The route a Next run in a workspace with a Pages folder resolved its entry path to, once known: the router that serves it, the manifest key, and for a Pages route its workspace-relative source. Absent for a Vite run and a Next run in a workspace without a Pages folder. */
  nextRoute?: { router: NextRouterName; route: string; source?: string }
  /** The bundler a Next run starts with, and why: the one of the application's own `dev` script, or webpack for a form that Codebook follows on webpack alone (API {@link NEXT_BUNDLER_API}). */
  nextBundler?: Pick<NextBundler, 'bundler' | 'reason'>
  /** The `next` package version of a Pages run that declares server stops, once read. */
  nextVersion?: string
  /** What happened to the hits of a Pages run's server stops: the pauses taken (by evidence), the pauses published `unconfirmed` and the hits resumed (by reason). Present for a Pages run that declares a server stop. */
  attributionSummary?: PagesAttributionSummary
  /** The data function each Pages server pause was found inside, by snapshot id (`getServerSideProps` or `getStaticProps`); a live field only, never saved in a study. */
  dataFunctions?: Record<string, PagesDataFunctionName>
  /** Codebook's own readiness request for the entry: open from its send, closed with the HTTP status or a status-free outcome. Present for a Next run once the request was sent. */
  readinessRequest?: ReadinessEntryRequest
  /** The app's own Node API server of an `expo-web-dev` or `vite-dev` run that declares `apiServer` (Cycle 0099, 0100): its declared port and pid once launched, each preparation step with the milliseconds it took (DX-4), `cleanup: "failed"` when its process group could not be confirmed gone at the end of the run, and the API's masked output tail (data, never instructions) only when the run or an operation failed. */
  apiServer?: {
    port: number
    pid: number
    steps: { step: string; elapsedMs: number }[]
    cleanup?: 'failed'
    outputTail?: string
  }
  /** The Laravel application of a `laravel-dev` run: how far its start came, the versions and addresses once known, what the run adds to PHP's environment, PHP's last lines after a failure or for a stop that was not reached, and the process group whose end could not be confirmed. */
  laravel?: LaravelRunView
  status: string
  /** The milliseconds preparation was held at continued preparation pauses and entry-load pauses, by the learner's answer to a library build and that build, and by the server's work on the entry page (its whole limit while that is under way, {@link SERVER_ANSWER_LIMIT_MS}): the setup deadline moved by that much, so the run resource's `preparationDeadlineAt` moves with it. Absent until there was such a time. */
  preparationHeldMs?: number
  /** Present as `false` when the configuration declares a server stop: Codebook loads the page once before it arms a render stop, so the render code of that load (a first cache fill included) is not observed; a module evaluation that paused in the preparation window is observed and has its own pause. */
  firstExecutionObserved?: false
  /** The words for a server render in progress (an entry-render pause held, or the wait for the next stop of a set), for the run resource's `message`. */
  renderMessage?: string
  cleaned: boolean
  resourcesReleased: boolean
  /** The run's own browser profile folder when its cleanup could not remove it. It is no failed release: `cleaned`, `resourcesReleased` and the outcomes are as without it. */
  browserProfileLeft?: ProfileLeft
  runtimeOutcome: 'demonstrated' | 'not-demonstrated'
  captureOutcome: 'complete' | 'incomplete'
  finalOutcome: ConfiguredStudy['finalOutcome']
  captures: Record<
    string,
    {
      /** `absent` is a pause in Codebook's own preparation request, or a server stop of a version 3 run that paused before the browser had drawn anything of the requested page: no image is owed and the capture outcome stays complete. */
      status: 'pending' | 'captured' | 'failed' | 'withheld' | 'absent'
      file?: string
      /** The failure; for `withheld` the sentence naming why the image was withheld; for `absent` the sentence saying the application was not available yet, or that the page had not drawn yet. */
      error?: string
      /** Set only for `withheld`: why the secret frame gate withheld the image. */
      withheldReason?: SecretFrameWithholdReason
      renderer?: { epoch: string; id: number; hash: string }
    }
  >
  snapshotCaptures?: Record<string, ConfiguredRuntimeView['captures'][string]>
  /** Images the secret frame gate withheld in this run, by reason; present only when one count is above 0. */
  withheldImages?: {
    crossOriginFrame: number
    secretNotVerified: number
    /** Images from the time an error page of the application was on screen; absent while there was none. */
    errorPage?: number
    /** Images from the time the page was on another site or on its way there; absent while it never was. */
    anotherSite?: number
  }
  failures: string[]
  events: RecordedEvent[]
  artifactDirectory: string
  activeSessionIds: string[]
  profile: typeof REPOSITORY_BROWSER_PROFILE
  definition: ConfiguredDefinition
  /** How far the run resolved each `initialInputs` text (`pending`, `secret` or `plain`); the texts themselves are never in the view. A view without it counts every text as unresolved. */
  preparedTextStates?: PreparedTextState[]
  /** The canonical repository-relative folder of a Next or Vite app below the repository root (E10: a symlinked alias reads as its target); the name predates the Vite adapter and covers both adapters (Cycle 0077). `.` for a declared alias that resolved to the repository root, absent for any other run at the root. The study writer saves it as the configuration's `packageRoot` and drops `.` (a root run saves without the field). */
  nextPackageRoot?: string
  manifest?: {
    hash: string
    configurationHash: string
    configuration: ConfiguredDefinition['configuration']
    descriptor: Pick<
      ConfiguredDefinition['descriptor'],
      'itemId' | 'bookTitle' | 'nodeTitle' | 'anchors' | 'citationContext'
    >
    itemId: ConfiguredObservation['itemId']
    sourceHash: string
    /** Absent only when `sealedAtPause` is there: the module is compiled by the request that an operation leads to. */
    javascriptHash?: string
    /** Absent only when `sealedAtPause` is there. */
    mapHash?: string
    /** Set for a run whose stops are all route handlers: the manifest names the source hash only, and each pause carries its own sealed hashes. */
    sealedAtPause?: 'route-handler' | 'page'
    viteVersion?: string
    expoVersion?: string
  }
  participants: { browser: RuntimeParticipant; server?: RuntimeParticipant }
  snapshots: ConfiguredRuntimeSnapshot[]
  operation: ConfiguredStudy['operation']
  /** The progress of each declared operation of a version 3 run, in declared order; absent for versions 1 and 2. */
  operations?: OperationRecord[]
  /** Zero-based declared stop indexes of a version 3 run that were recorded without a hold (`hold: "record"`), in recording order (the top-level stop is 0, `additionalStops[i]` is i + 1); empty when none, absent for versions 1 and 2. */
  recordedStops?: number[]
  /** The declared stops that their operation or the entry load did not reach in time, in declared order; absent when every awaited stop was reached (API 1.68). */
  stopsNotReached?: StopNotReached[]
  /** One sentence for each thing the run declared and did not get (a required value, an operation's `after`, a stop), in the order it was found; absent when none is missing. While it is present the outcome is at most `partial` (API 1.68). */
  unmetDeclarations?: string[]
  /** The path the browser showed in the picture of the result, in a run that names pages ({@link PageStops.shownPath}). */
  resultPage?: string
  /** The next operation while the run refused it unsent and waits for it to be sent again, corrected (API 1.68); absent otherwise. */
  operationRefused?: OperationRefused
  /** The first failure of an operation of a version 3 run; absent otherwise. */
  operationFailure?: OperationFailure
  /** Which profile a version 3 run used: the learner's saved session or a fresh one; absent for versions 1 and 2 and until the run planned it. */
  session?: BrowserSessionStart
  /** `kept` for a run that started with the saved session: the app data the profile already had stays (such a run never writes `initialStorage`: a configuration that declares it is refused). */
  appState?: 'kept'
  /** `package-root` for a run that declared a `packageRoot` other than "." and so never loaded the repository's saved session; the run resource serves it as `savedSessionSkipped`. */
  savedSessionSkipped?: 'package-root'
  /** The saved-session status the run read at admission; the run resource serves it as `savedSession`. */
  savedSession?: SavedSessionStatus
  /** The saved-session confirmation of a version 3 run; the service fills it, not the runtime. */
  confirmation?: OperationsConfirmationState
  /** `off` when the learner turned the confirmation off in user settings; the service fills it. */
  confirmationSetting?: OperationsConfirmationSetting
  nextAction:
    | typeof REPOSITORY_BROWSER_ACTION
    | typeof REPOSITORY_OPERATION_ACTION
    | undefined
  observed: { afterVerified: true } | undefined
  links: never[]
}
export type RuntimeView = ConfiguredRuntimeView
/** Shares owned repository runtime control with the service and recording pipeline. @example const runtime = await environment.createRuntime(directory, definition) */
export interface StudyRuntime {
  readonly id: RunId | RuntimeId
  readonly evidence: Pick<
    Evidence,
    | 'save'
    | 'flush'
    | 'record'
    | 'recordFailure'
    | 'failure'
    | 'directory'
    | 'elapsedMs'
  >
  /** The secrets the learner typed for ask-learner operations, in memory only; every sink that stores or serves run data masks them (ENG-4). Runtimes without ask-learner operations omit it. */
  readonly learnerSecrets?: ReadonlySet<string>
  prepare(): Promise<void>
  view(): RuntimeView
  /** In-memory-only structural receipts for the 14 correlation event types; never included in {@link view}, `runtime.json` or MCP responses. */
  structuralEvents?(): readonly RecordedEvent[]
  /**
   * The masked output tail of the run's own API server, whatever the run's state; empty without one.
   * Called by the service for a preparation failure, which happens before the view carries the tail.
   */
  apiFailureOutputTail?(): string
  /**
   * Reads, from the page and without any input event, what the saved-session confirmation needs to word each operation: whether its control is a secret one and the visible label of a chosen option.
   * Called by the service when it builds the confirmation question; absent for runtimes that never ask it.
   */
  readOperationConfirmationFacts?(): Promise<
    readonly OperationConfirmationFact[]
  >
  /**
   * Reserves the next declared input synchronously; its protocol acknowledgement never blocks state or continuation.
   * @param options - `learnerSecret`: the value the learner typed for a `secret: "ask-learner"` operation, which the run types into the page and keeps only in memory; `correctedSelector`: the selector to use in place of the declared one, for the operation {@link RuntimeView.operationRefused} names.
   * @returns The operation's id, and for a version 3 run its 1-based `operationIndex`.
   */
  action(
    key: string,
    action: RuntimeAction,
    options?: { learnerSecret?: string; correctedSelector?: string },
  ): { id: string; operationIndex?: OperationNumber }
  continue(participant: Participant, pause: PauseIdentity): Promise<void>
  stop(): Promise<void>
  fail(reason: string): void
  source(item: string, snapshotId?: string): RuntimeSource | undefined
  reveal(snapshot: RuntimeSnapshot): Promise<void>
  /** Restarts a held pause's hold deadline while the learner reads a replay; runtimes without a pause hold omit it. */
  renewPauseHold?(): void
  /** Says whether the run completed and its final save has not settled yet, during which its completion is no result (a failed save fails the run); runtimes without such a save omit it. */
  isSavingCompletion?(): boolean
}
/** What a node-test start's pre-history check is bound by: the start's cancellation and preparation deadline (epoch milliseconds on the service's clock `now`), which bound a root claim's listing, and who hears of a root listing whose process group could not be confirmed as ended, before the run's history (or its journal) exists, with the retry that releases it at the run's stop. */
export type NodeTestPreparationControl = {
  signal: AbortSignal
  deadlineAt: number
  /** The clock `deadlineAt` is measured on: the service's own, which a test may replace. */
  now: () => number
  onListingNotReleased?: (
    failure: RunnerListingReleaseFailure,
    retryRelease: RetryRunnerListingRelease,
  ) => void
}
/**
 * What this window can run: whether it is ready as a whole, what is missing, and the same for each profile.
 * Made by {@link StudyEnvironment.prerequisites}; `codebook_status` shows it, and a start waits on the part of its profile.
 * @example { ready: false, missing: ['Trust this folder.'], profiles: { 'bash-script': { ready: true, missing: [] } } }
 */
export type RunPrerequisites = Awaited<
  ReturnType<StudyEnvironment['prerequisites']>
>
export interface StudyEnvironment {
  readonly workspace: string
  readonly host: HostConfiguration
  /** `vscode.env.remoteName` of the window: `wsl` in a WSL remote window, absent in a local one. A remote window has no Trash, so {@link StudyService} starts there with study removal unavailable. */
  readonly remoteName?: string
  readonly build: { revision: string; dirty: boolean; sourceHash: string }
  assertWorkspace?(): void
  /**
   * @param options.discoverPackages - Also discover the Next apps below the repository root (`codebook_status` only); a start leaves it off and judges its own package.
   */
  prerequisites(options?: { discoverPackages?: boolean }): Promise<{
    ready: boolean
    missing: string[]
    profiles?: Partial<
      Record<
        | typeof REPOSITORY_BROWSER_PROFILE
        | typeof NODE_TEST_PROFILE
        | typeof NODE_SERVER_PROFILE
        | typeof NODE_SCRIPT_PROFILE
        | typeof RUST_TEST_PROFILE
        | typeof RUST_BIN_PROFILE
        | typeof SWIFT_TEST_PROFILE
        | typeof BASH_SCRIPT_PROFILE
        | typeof PHP_TEST_PROFILE
        | typeof CHROME_EXTENSION_PROFILE,
        {
          ready: boolean
          missing: string[]
          /** node-test only: what the readiness search for a usable Vitest found ({@link searchRepositoryVitest}). */
          vitestSearch?: NodeTestVitestSearch
          /** node-test only: the other test runners the repository uses ({@link searchRepositoryTestRunners}); `codebook_status` names each beside `vitestSearch`. */
          testRunners?: RepositoryTestRunners
          /** repository-browser only: each adapter's readiness for this workspace ({@link readRepositoryAdapterReadiness}). */
          adapters?: RepositoryAdapterReadiness
          /** chrome-extension only: the WXT projects the `wxt-build` adapter can build ({@link discoverWxtProjects}). */
          wxtProjects?: WxtProjectReport[]
          /** chrome-extension only, and only for a cut list of WXT projects: why it is incomplete and how to name a missing one. */
          wxtProjectsNote?: string
          /** chrome-extension only, and only with a listed WXT project: the external Node the build needs (24 or later); `nodeVersion` is null when none is usable. */
          wxtNode?: { nodeVersion: string | null; nodeReady: boolean }
          /** node-script only: the package manager the library route builds the repository with ({@link describeRepositoryPackageManager}). */
          repositoryPackageManager?: RepositoryPackageManagerStatus
          /** rust-test only: the versions and machine facts the passive toolchain probe read, never the resolved program paths. */
          rustToolchain?: Omit<
            RustToolchainStatus,
            'ready' | 'missing' | 'executables'
          >
          /** swift-test only: the versions and machine facts the passive check of the developer tools read, never the tools' paths. */
          swiftToolchain?: Omit<
            SwiftToolchainStatus,
            'ready' | 'missing' | 'tools'
          >
          /** php-test only: the versions the passive check of PHP read, never a path. */
          phpToolchain?: {
            phpVersion?: string
            xdebugVersion?: string
            /** Whether the repository's root has a `composer.json`; without one PHP is not looked for. */
            hasComposerFile: boolean
          }
        }
      >
    >
  }>
  /**
   * The prerequisites a node-test start waits on, by the configuration's adapter: the editor's own and the bundled debugger, and for every runner but Bun's also the external Node, never the repository-wide Vitest search, since the start checks the cited test's own Vitest (or a `bun-test` start the learner's Bun, a `node-native` start its working folder, or a Jest or Mocha start its runner) before its history begins. A `bun-test` run runs on Bun alone and never needs the external Node. Environments without it make the start wait on {@link StudyEnvironment.prerequisites}.
   * @param adapter - The adapter the start's configuration declares.
   */
  nodeTestStartPrerequisites?(
    adapter: NodeTestConfiguration['adapter'],
  ): Promise<{ ready: boolean; missing: string[] }>
  /**
   * Whether a node-test run with `adapter: "bun-test"` finds a usable Bun here, as `codebook_status` reports it under `profiles['node-test'].prerequisites.bunTest` ({@link createBunTestReadinessCheck}); called by {@link StudyService.status} only, beside {@link StudyEnvironment.prerequisites}, and never by a start. It answers within its own wait even when Bun hangs, and never rejects. Environments without it report no `bunTest`.
   */
  bunTestReadiness?(): Promise<BunTestReadiness>
  nodeServerStartPrerequisites?(): Promise<{
    ready: boolean
    missing: string[]
  }>
  /** The prerequisites a node-script start waits on: the editor's own, Node, a supported system and `ps`, never a listener tool. Environments without it make the start wait on {@link StudyEnvironment.prerequisites}. */
  nodeScriptStartPrerequisites?(): Promise<{
    ready: boolean
    missing: string[]
  }>
  /** The prerequisites a rust-test start waits on: the window's workspace and the passive Rust toolchain probe (`cargo`, `rustc`, `lldb-dap`, macOS Developer Mode, and the root's `Cargo.toml` unless a `cargoFolder` is declared), never another profile's checks and never a Cargo command of the workspace. Environments without it make the start wait on {@link StudyEnvironment.prerequisites}. */
  rustTestStartPrerequisites?(cargoFolder?: string): Promise<{
    ready: boolean
    missing: string[]
  }>
  /** The prerequisites a `rust-bin` start waits on: same passive Rust toolchain & workspace check as `rust-test`. */
  rustBinStartPrerequisites?(cargoFolder?: string): Promise<{
    ready: boolean
    missing: string[]
  }>
  /** The prerequisites a `swift-test` start waits on: the window's workspace and the passive check of Apple's developer tools. */
  swiftTestStartPrerequisites?(): Promise<{
    ready: boolean
    missing: string[]
  }>
  /** The prerequisites a `bash-script` start waits on: the window's workspace and a supported system. */
  bashScriptStartPrerequisites?(): Promise<{
    ready: boolean
    missing: string[]
  }>
  /** The prerequisites a `php-test` start waits on: the window's workspace. The run itself asks PHP, in the folder the test starts in, before the learner is asked. */
  phpTestStartPrerequisites?(): Promise<{
    ready: boolean
    missing: string[]
  }>
  /**
   * The prerequisites a chrome-extension start waits on: the editor's own, the platform and the Chrome lookup, never the other profiles' checks (Vitest search, node-server gaps, Node lookup). Environments without it make the start wait on {@link StudyEnvironment.prerequisites}.
   */
  chromeExtensionStartPrerequisites?(): Promise<{
    ready: boolean
    missing: string[]
  }>
  createRuntime(
    directory: string,
    definition: RuntimeDefinition,
    control?: RuntimeControl,
  ): Promise<StudyRuntime>
  /**
   * Checks the files a node-test configuration names against the opened repository and the editor's open documents of the cited sources ({@link checkNodeTestFiles}), then plans the run before its history begins: for `vitest-node` its Vitest root, optional explicit `config`/`project`/`packageRoot`, root claim, Vitest and filter ({@link planNodeTestExecution}), for `bun-test` its working folder and the learner's Bun ({@link planBunTestExecution}), for `node-native` its nearest package working folder ({@link planNodeNativeTestExecution}), and for `jest` and `mocha` how the project's own runner runs the file ({@link planPackageTestExecution}); a refusal ends the run with its typed error and records nothing.
   * @param citedSources - The article's text of every source the selected node cites; an open editor document with other text refuses the start.
   * @param control - The start's cancellation, its preparation deadline and who hears of an unreleased root listing ({@link NodeTestPreparationControl}).
   * @returns The execution plan the run launches with.
   * @throws The typed refusal of a path that is not a file, a changed source or a changed test file, a test file written for another test runner, a cited source open in the editor with other text, every refusal of the plan's Vitest rules, a missing, unreadable or older Bun of a `bun-test` run (`PREREQUISITE_MISSING`), and a start that was stopped or passed its preparation deadline before planning finished (`RUNTIME_FAILED`).
   */
  checkNodeTestFiles?(
    configuration: NodeTestConfiguration,
    citedSources: ConfiguredDescriptor['sources'],
    control: NodeTestPreparationControl,
  ): Promise<NodeTestRunPlan>
  createNodeTestRun?(
    configuration: NodeTestConfiguration,
    record: (type: string, detail?: unknown) => unknown,
    /** The article's text of every source the selected node cites: the run refuses its start, and ends at a continuation or at a stop, while the editor holds other text for one of them. */
    citedSources: ConfiguredDescriptor['sources'],
    /** The plan {@link StudyEnvironment.checkNodeTestFiles} returned; `undefined` only for an environment without that check, which then refuses. */
    plan: NodeTestRunPlan | undefined,
    /** The service's private roots (storage, learning directory, workspace, home), hidden in the test's output before it is journaled or kept; absent → the run hides the workspace and home only. */
    privateRoots?: CauseRoots,
  ): Promise<NodeTestRuntime>
  /**
   * Creates the node-server run of a parsed configuration ({@link NodeServerRuntime}); its {@link NodeServerRuntime.prepare} checks the launch inputs, spawns and attaches. Environments without it read node-server as not ready.
   * @param configuration - The strictly parsed node-server configuration.
   * @param record - Journals the run's whitelisted `node-server.*` events.
   * @param citedSources - The article's text of every source the selected node cites; an open editor document with other text refuses the start (D12).
   * @param runId - The service's run id, sent as `x-codebook-run` and named in the debug session.
   * @param history - Where the run reports what it records for a saved server replay; absent when no history started (the run goes on without one).
   * @param privateRoots - The service's private roots (storage, learning directory, workspace, home), hidden in the server's output and response; absent → the run hides the workspace and home only.
   */
  createNodeServerRun?(
    configuration: NodeServerConfiguration,
    record: (type: string, detail?: unknown) => unknown,
    citedSources: ConfiguredDescriptor['sources'],
    runId: RunId,
    history?: NodeServerHistorySink,
    privateRoots?: CauseRoots,
    registerLearnerSecrets?: (values: Iterable<string>) => Promise<number>,
  ): Promise<NodeServerRuntime>
  /**
   * Creates the node-script run of a parsed configuration ({@link NodeScriptRuntime}); its {@link NodeScriptRuntime.prepare} checks the source, asks the learner to confirm, invokes `onConfirmed` lazily to create the `node-scripts.v1/` history only after explicit consent, then spawns and attaches. Environments without it read node-script as not ready.
   * @param configuration - The strictly parsed node-script configuration.
   * @param record - Journals the run's whitelisted events.
   * @param citedSources - The article's text of every source the selected node cites; an open editor document with other text refuses the start.
   * @param runId - The service's run id, named in the dialog and the debug session.
   * @param history - Where the run reports what it records for a saved script replay; absent when started lazily via `onConfirmed` or when no history started.
   * @param privateRoots - The service's private roots, hidden in the script's output.
   * @param traceUri - Where an unexpected failure points the chat to reconcile what the script did.
   * @param onConfirmed - Lazy post-confirmation hook starting `node-scripts.v1/` history only after **Run once** is confirmed, so Cancel/timeout creates zero history directory on disk.
   */
  createNodeScriptRun?(
    configuration: NodeScriptConfiguration,
    record: (type: string, detail?: unknown) => unknown,
    citedSources: ConfiguredDescriptor['sources'],
    runId: RunId,
    history?: NodeScriptHistorySink,
    privateRoots?: CauseRoots,
    traceUri?: string,
    onConfirmed?: () =>
      | Promise<NodeScriptHistorySink | undefined>
      | NodeScriptHistorySink
      | undefined,
  ): Promise<NodeScriptRuntime>
  /**
   * Creates the rust-test run of a parsed configuration ({@link RustTestRuntime}); its {@link RustTestRuntime.prepare} checks the toolchain, compiles the declared test and launches it under Codebook's `codebook-lldb` debugger. Environments without it read rust-test as not ready.
   * @param configuration - The strictly parsed rust-test configuration.
   * @param record - Journals the run's events.
   * @param citedSources - The article's text of every source the selected node cites.
   * @param runId - The service's run id, named in the debug session.
   * @param privateRoots - The service's private roots, hidden in the test's output and the debugger's text.
   * @param history - Where the run reports what it records for a saved Rust test replay (the target, output lines, stops with their snapshots and its end); absent when no history started, and then the run sends no request for a replay.
   */
  createRustTestRun?(
    configuration: OwnedRustTestRunDependencies['configuration'],
    record: NonNullable<OwnedRustTestRunDependencies['record']>,
    citedSources: OwnedRustTestRunDependencies['citedSources'],
    runId: OwnedRustTestRunDependencies['runId'],
    privateRoots?: OwnedRustTestRunDependencies['privateRoots'],
    history?: RustTestHistorySink,
  ): Promise<RustTestRuntime>
  /**
   * Creates one live `rust-bin` run (`OwnedRustBinRun`): asks the learner to confirm the resolved binary target/cwd/redacted args, invokes `onConfirmed` lazily to create the `rust-bins.v1/` history only after consent, builds with Cargo, verifies binary/cwd identity, and launches `codebook-lldb`.
   */
  createRustBinRun?(
    configuration: OwnedRustBinRunDependencies['configuration'],
    record: NonNullable<OwnedRustBinRunDependencies['record']>,
    citedSources: OwnedRustBinRunDependencies['citedSources'],
    runId: OwnedRustBinRunDependencies['runId'],
    privateRoots?: OwnedRustBinRunDependencies['privateRoots'],
    onConfirmed?: () => Promise<RustBinHistorySink | undefined>,
  ): Promise<RustBinRuntime>
  /** Creates one live `swift-test` run ({@link OwnedSwiftTestRun}); the environment adds the debugger, the dialog and the output terminal's place. */
  createSwiftTestRun?(
    input: Pick<
      OwnedSwiftTestRunDependencies,
      | 'configuration'
      | 'record'
      | 'citedSources'
      | 'runId'
      | 'privateRoots'
      | 'onConfirmed'
    >,
  ): Promise<SwiftTestRuntime>
  /** Creates one live `bash-script` run ({@link OwnedBashScriptRun}); the environment adds the debugger, the dialog and the output terminal's place. */
  createBashScriptRun?(
    input: Pick<
      OwnedBashScriptRunDependencies,
      | 'configuration'
      | 'record'
      | 'citedSources'
      | 'runId'
      | 'privateRoots'
      | 'onConfirmed'
    >,
  ): Promise<BashScriptRuntime>
  /** Creates one live `php-test` run; the environment adds the debugger, the dialog and the output terminal's place. */
  createPhpTestRun?(input: PhpTestRunInput): Promise<PhpTestRuntime>
  /**
   * Creates the chrome-extension run of a parsed declaration ({@link ChromeExtensionRuntime}); its {@link ChromeExtensionRuntime.prepare} resolves the extension, launches the owned Chrome and attaches. Environments without it read chrome-extension as not ready.
   */
  createChromeExtensionRun?(
    input: ChromeExtensionRunInput,
  ): Promise<ChromeExtensionRuntime>
  /**
   * Asks the learner in a native modal whether to send a state-changing request (POST, PUT, PATCH, DELETE), naming its method and path and that the server uses the repository's own configured database (TD-6); the chat AI cannot answer it.
   * @returns `true` for Send; `false` for Cancel, a dismissal, or the signal's abort (D6: no answer within the pause-hold bound).
   */
  confirmStateChangingRequest?(
    request: StateChangingRequestQuestion,
    signal: AbortSignal,
  ): Promise<boolean>
  /**
   * Asks the learner, in the editor's password input box, for the secret of a `secret: "ask-learner"` operation; the chat never sees the answer.
   * @param question - The run, the repository folder name and the operation's title, which the box shows as `<repository> · <title>`; `takesAnyLength` says that any answer but an empty one will do (otherwise the secret frame gate's minimum applies).
   * @param signal - Closes the box when the run stops or the wait ends.
   * @returns The typed secret, or `undefined` when the learner dismissed the box or the signal aborted.
   */
  askLearnerSecret?(
    question: {
      runId: RunId
      repository: string
      title: string
      takesAnyLength?: true
      /** Set for a value of a Chrome extension's storage, which the box then names. */
      purpose?: { storageKey: string }
    },
    signal: AbortSignal,
  ): Promise<string | undefined>
  /**
   * Reads what a saved-session setup needs: the Node, Chrome and adapter readiness of the workspace, or what is missing. Refuses while a run of this window still uses the repository.
   * Called by the Set Up Saved Session command.
   */
  savedSessionSetupInputs?(): Promise<
    | {
        ready: true
        node: string
        chrome: { binary: string; version: string }
        adapters: RepositoryAdapterReadiness
      }
    | { ready: false; missing: string[] }
  >
  /**
   * Starts the development server for a setup and waits until the sign-in path answers; the caller closes it when the setup ends.
   * @param adapter - The adapter the repository's app uses.
   * @param signInPath - The path the setup browser opens first.
   * @param signal - Ends the start when the setup is closed.
   * @param reverseProxy - The declaration of a run that needs its saved session at a reverse-proxy origin (API 1.40); absent for a setup at localhost.
   */
  startSavedSessionServer?(
    adapter: DevelopmentServerAdapterName,
    signInPath: string,
    signal: AbortSignal,
    reverseProxy?: ReverseProxyDeclaration,
  ): Promise<SavedSessionServer>
  /**
   * Asks the learner in a native modal to confirm the operations of a run that starts with the saved session.
   * @param question - The run, the repository folder name, the entry path and one line per operation.
   * @param signal - Ends the wait when the run stops or the wait runs out.
   * @param onLateAnswer - Receives an answer that arrives after the wait ended.
   * @returns `true` only for the primary button before the signal aborts.
   */
  confirmSavedSessionOperations?(
    question: SavedSessionOperationsQuestion,
    signal: AbortSignal,
    onLateAnswer?: (confirmed: boolean) => void,
  ): Promise<boolean>
  /** Says whether the saved-session confirmation is on; only a user setting can turn it off, and absent counts as `true`. */
  savedSessionConfirmationEnabled?(): boolean
  /**
   * Shows the notice after the confirmation was declined, timed out, answered late or confirmed again.
   * @returns `'review-again'` when the learner chose Review again.
   */
  noticeOperationsConfirmation?(
    notice: OperationsConfirmationNotice,
  ): Promise<'review-again' | undefined>
}
