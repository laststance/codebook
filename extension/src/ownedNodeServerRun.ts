import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  LONE_SECRET_MAX_CHARS,
  MS_PER_MINUTE,
  NODE_SERVER_DEBUGGER_DISCONNECT_NOTICE,
  NODE_SERVER_PAUSE_BEING_READ_TEXT,
  NODE_SERVER_READY_TIMEOUT_MS,
  NODE_SERVER_REQUEST_TIMEOUT_MS,
  NODE_SERVER_REQUEST_WALL_LIMIT_MS,
  NODE_SERVER_STOP_DEADLINE_MS,
  NODE_SERVER_WINDOW_SECRET_MIN_CHARS,
  REDACTION_MASK,
} from './constants'
import type { RunId, StopIndex } from './domainTypes'
import { StudyError } from './errors'
import {
  NodeProcessRun,
  type HeldStop,
  type NodeProcessRunDependencies,
  type NodeProcessRunHooks,
  type NodeProcessSnapshot,
  type OwnedNodeProcess,
} from './nodeProcessRun'
import type { NodeServerConfiguration } from './nodeServerConfigSchemas'
import type { NodeServerHistorySink } from './nodeServerHistorySink'
import type { NodeServerRequestDeclaration } from './nodeServerRequestSchemas'
import type {
  OutputTerminalEditor,
  PrepareOutputTerminalPlace,
} from './nodeTestOutputTerminal'
import type {
  NodeServerCapture,
  NodeServerRecordedStop,
  NodeServerRequestView,
  NodeServerResponse,
  NodeServerRuntime,
  NodeServerSentRequest,
  NodeServerSignInView,
  NodeServerState,
  NodeServerStopCause,
  NodeServerView,
} from './runtime'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import type { LoopbackHost } from './utils/acceptsLoopbackConnection'
import { buildSignInBody } from './utils/buildSignInBody'
import type {
  KnownValueMask,
  ProcessOutputEvent,
} from './utils/captureProcessOutput'
import {
  CarriedValues,
  type AnswerEnd,
  type AnswerSource,
  type LearnedValues,
  type OutgoingRequest,
} from './utils/carriedValues'
import {
  declaredRequestRole,
  type CodebookRequestRole,
} from './utils/codebookRequestHeaderValue'
import { createKnownValueMaskStage } from './utils/createKnownValueMaskStage'
import { cutSecretRangesIn } from './utils/cutSecretRangesIn'
import { declaredBodySecretsOf } from './utils/declaredBodySecretsOf'
import {
  describeDeclaredRequest,
  summarizeDeclaredRequest,
} from './utils/describeDeclaredRequest'
import {
  sanitizeRunCause,
  serverExitedError,
  serverNotListeningError,
  stepFailedError,
} from './utils/describeNodeServerRunFailure'
import { expandLearnerSecretForms } from './utils/expandLearnerSecretForms'
import type { PortOccupant } from './utils/findPortOccupant'
import { HeldServerHistory } from './utils/heldServerHistory'
import { loneTextPattern } from './utils/loneTextPattern'
import { describeLongHold, hasFailedAfterLongHold } from './utils/longHold'
import { maskLearnerSecretData } from './utils/maskLearnerSecretData'
import { maskNodeServerConfiguration } from './utils/maskNodeServerConfiguration'
import { maskRunSecrets } from './utils/maskRunSecrets'
import { maskSecretQueryValues } from './utils/maskSecretQueryValues'
import { masksKnownSoFar } from './utils/masksKnownSoFar'
import { maskTakenIntoPath } from './utils/maskTakenIntoPath'
import { createNodeRunHistoryHooks } from './utils/nodeRunHistoryHooks'
import { declaresRequestFields } from './utils/nodeServerHistoryHeaderFormat'
import { RequestExchange } from './utils/nodeServerRequestExchange'
import { ProcessOutputTerminalSlot } from './utils/openRunOutputTerminal'
import {
  beginReleaseOfOwnedDevelopmentPort,
  claimOwnedDevelopmentPort,
  releaseOwnedDevelopmentPort,
  type OwnedDevelopmentPortClaim,
} from './utils/ownedDevelopmentPorts'
import { recordingStopsOf } from './utils/recordingStopsOf'
import { isAttemptOut, isAttemptOver } from './utils/requestAttemptState'
import type { resolveNodeServerLaunch } from './utils/resolveNodeServerLaunch'
import type { resolveNodeServerStops } from './utils/resolveNodeServerStops'
import { RunChangeListeners } from './utils/RunChangeListeners'
import { RunningTimeLimit, type RunClock } from './utils/runningTimeLimit'
import { hidePrivateRoots } from './utils/sanitizeCause'
import type { CauseRoots } from './utils/sanitizeCause'
import type {
  DeclaredRequestInput,
  ResponseHead,
  SentDeclaredRequest,
} from './utils/sendDeclaredRequest'
import { settledPartOf } from './utils/settledPartOf'
import { signInProblemOf } from './utils/signInProblemOf'

/** The expanded masking forms of a run's secrets and the length of the longest. */
type MaskCache = { forms: ReadonlySet<string>; longestChars: number }

/** The server and the loopback endpoint a request that passed the run's state checks goes to. */
type ReadyForRequest = {
  host: LoopbackHost
  port: number
  server: OwnedNodeProcess
}

/** The codes a request failure of the run can carry. */
type RequestFailureCode = NonNullable<NodeServerView['requestFailure']>['code']

/** The sentence of a declared request refused after its sign-in because the learner holds a pause: the sign-in ran and the declared request was not sent, so the run has nothing left to send; the learner continues the server, the chat stops this run, and a new run starts. */
const DECLARED_REQUEST_REFUSED_BY_LEARNER_PAUSE_TEXT =
  'The declared request was not sent because the learner held a pause of the server after the sign-in, which already ran; Codebook never resumes it. Let the learner continue the server in the debugger, then stop this run (codebook_stop) and start a new run.'

/** The sentence of a declared request refused after its sign-in while the learner's Pause has produced no stop yet: there is nothing to continue until the server stops, so it asks the learner to continue once it does; the sign-in ran and the request was not sent, so the chat stops this run and starts a new one. */
const DECLARED_REQUEST_REFUSED_BY_PENDING_PAUSE_TEXT =
  'The declared request was not sent because the learner pressed Pause after the sign-in, which already ran, and the server has not stopped yet; Codebook never writes a request while a pause is pending. Let the learner continue the server in the debugger once it stops, then stop this run (codebook_stop) and start a new run.'

/** The sentence of a declared request refused after its sign-in while a pause of the server was still being read: nobody knows yet whose pause it is (a stop Codebook itself would resume, or the learner's), so it asks for no Continue; the sign-in ran and the request was not sent, so the chat stops this run and starts a new one. */
const DECLARED_REQUEST_REFUSED_WHILE_PAUSE_IS_READ_TEXT =
  'The sign-in ran, but the declared request was not sent: a pause of the server was still being read. Stop this run (codebook_stop) and start a new run.'

/**
 * Tells whether a send failure is a refusal before any byte left (a listener that is not the server, an unreadable owner, a stop admitted first, or a pause the learner holds).
 * Every member of the code union is thrown only before the first byte is written, so a run that refused may stay ready.
 * Called by the request paths to keep a run ready after such a refusal.
 * @param error - Anything a sender rejected with.
 * @returns True for those {@link StudyError}s.
 * @example isRefusalBeforeAnyByte(new StudyError('LISTENER_NOT_OWNED', 'x')) // => true
 */
function isRefusalBeforeAnyByte(error: unknown): error is StudyError & {
  code:
    | 'LISTENER_NOT_OWNED'
    | 'PORT_OWNER_UNKNOWN'
    | 'RUN_NOT_READY'
    | 'LEARNER_PAUSED'
} {
  return (
    error instanceof StudyError &&
    (error.code === 'LISTENER_NOT_OWNED' ||
      error.code === 'PORT_OWNER_UNKNOWN' ||
      error.code === 'RUN_NOT_READY' ||
      error.code === 'LEARNER_PAUSED')
  )
}

/**
 * Chooses the sentence of a refusal that ends the declared request after its sign-in: a pause the learner holds gets the sentence that asks for a Continue, a pause that is still being read gets one that says only what happened and that the run must be stopped (the generic sentence asks to continue or send again as if the request were still waiting).
 * Called by {@link OwnedNodeServerRun} when the declared request after a sign-in is refused before its first byte.
 * @param code - The refusal's code.
 * @param message - The refusal's sentence.
 * @param pendingPauseMessage - The sentence of the refusal for a Pause that produced no stop yet; a `LEARNER_PAUSED` refusal that carries it keeps that reason (nothing to continue yet).
 * @returns The sentence the request failure carries; the refusal's own for any other refusal.
 * @example refusalSentenceAfterSignIn('LEARNER_PAUSED', 'x') // => 'The declared request was not sent because the learner held a pause …'
 * @example refusalSentenceAfterSignIn('LEARNER_PAUSED', pending, pending) // => 'The declared request was not sent because the learner pressed Pause … the server has not stopped yet; …'
 * @example refusalSentenceAfterSignIn('RUN_NOT_READY', NODE_SERVER_PAUSE_BEING_READ_TEXT) // => 'The sign-in ran, but the declared request was not sent: a pause of the server was still being read. …'
 */
function refusalSentenceAfterSignIn(
  code: string,
  message: string,
  pendingPauseMessage?: string,
): string {
  if (code === 'LEARNER_PAUSED')
    return message === pendingPauseMessage
      ? DECLARED_REQUEST_REFUSED_BY_PENDING_PAUSE_TEXT
      : DECLARED_REQUEST_REFUSED_BY_LEARNER_PAUSE_TEXT
  return code === 'RUN_NOT_READY' &&
    message === NODE_SERVER_PAUSE_BEING_READ_TEXT
    ? DECLARED_REQUEST_REFUSED_WHILE_PAUSE_IS_READ_TEXT
    : message
}

/**
 * Copies a refusal with the phase of the request it refused, so an agent tells the sign-in from the declared request.
 * @param error - The refusal.
 * @param phase - `sign-in` for the sign-in request.
 * @returns A {@link StudyError} of the same code and message with `details.phase`.
 * @example withPhase(new StudyError('LISTENER_NOT_OWNED', 'x'), 'sign-in').details // => { phase: 'sign-in' }
 */
function withPhase(error: StudyError, phase: 'sign-in'): StudyError {
  return new StudyError(
    error.code,
    error.message,
    error.causeDetail,
    error.recoveryOverride,
    error.cause,
    { ...error.details, phase },
  )
}

/** The states in which no request of a run goes out, whatever was sent before. */
const UNSENDABLE_STATES: ReadonlySet<NodeServerState> = new Set([
  'preparing',
  'paused',
  'learner-paused',
  'unattributed',
  'stopping',
  'stopped',
])

/**
 * Names the state a run reads while a request is the one it sent last.
 * Called by the run's state derivation.
 * @param exchange - The request.
 * @returns Its failure, its answer (ended, or reported as still open), or neither yet.
 * @example stateAfterSending(exchange) // => 'request-in-flight' until its answer or failure
 */
function stateAfterSending(exchange: RequestExchange): NodeServerState {
  if (exchange.failure) return 'request-failed'
  return exchange.state === 'ended' ||
    (exchange.state === 'headers' && exchange.isShownOpen)
    ? 'responded'
    : 'request-in-flight'
}

/**
 * Says whether the run's state lets the next declared request go out: the first one while the run is ready, a later one in any live state.
 * Called by the run before it opens a request's window.
 * @param previous - The request sent before it, if any.
 * @param state - The run's state.
 * @returns `true` when it may; a request that failed before its first byte holds up nobody.
 * @example isSendableAfter(undefined, 'ready') // => true
 */
function isSendableAfter(
  previous: RequestExchange | undefined,
  state: NodeServerState,
): boolean {
  return previous ? !UNSENDABLE_STATES.has(state) : state === 'ready'
}

/**
 * Says whether the run knows a request's outcome. A connection that broke has none yet: the run first finds out whether the server exited with it.
 * Called by the run wherever a report about a request may come late.
 * @param exchange - The request.
 * @returns `true` once it ended, was withdrawn, or its failure is worded.
 * @example hasOutcome(exchange) // => false while its response is open
 */
function hasOutcome(exchange: RequestExchange): boolean {
  return exchange.state === 'broken'
    ? exchange.failure !== undefined
    : isAttemptOver(exchange.state)
}

/** The sentence for a response whose status was known when its connection closed. */
function brokenResponseSentence(exchange: RequestExchange): string {
  return `The server answered with HTTP ${exchange.status} and then closed the connection before the response was complete.`
}

/** Names a stop for the learner by its number and place. @example stopPlace(capture) // => 'stop 2 (src/routes/items.ts:24)' */
function stopPlace({
  stopNumber,
  path,
  line,
}: Pick<NodeServerCapture, 'stopNumber' | 'path' | 'line'>): string {
  return `stop ${stopNumber} (${path}:${line})`
}

/** The loopback endpoint readiness selected. */
type ServerAddress = { host: LoopbackHost; port: number }

/** What a run needs from outside, injected so the whole state machine runs against fakes: the process core's dependencies ({@link NodeProcessRunDependencies}) and the utilities of the request and listener parts. */
export type NodeServerRunDependencies = NodeProcessRunDependencies & {
  resolveLaunch: typeof resolveNodeServerLaunch
  resolveStops: typeof resolveNodeServerStops
  /** Refuses with `PORT_UNAVAILABLE` while the declared port is taken. */
  assertPortFree(input: { port: number; signal: AbortSignal }): Promise<void>
  findPortOccupant(port: number): Promise<PortOccupant | undefined>
  waitForReadiness(input: {
    port: number
    hasTimeLeft: () => boolean
    signal: AbortSignal
  }): Promise<{ host: LoopbackHost; bothAccept: boolean } | undefined>
  verifyListener(input: {
    port: number
    selectedHost: LoopbackHost
    ownerPid: number
    processGroup: number
    acceptedWithoutListener?: boolean
  }): Promise<
    | { owned: true }
    | {
        owned: false
        code: 'LISTENER_NOT_OWNED' | 'PORT_OWNER_UNKNOWN'
        message: string
      }
  >
  readConnectionServerPid(input: {
    clientPort: number
    serverPort: number
  }): Promise<number[]>
  /** Sends one of the run's requests as {@link sendDeclaredRequest} does; every request the run sends names its role, sent as `x-codebook-request` so the server's request context tells the work of one from another's. A sender without `responseSoFar` never reports an open response. */
  sendRequest(
    input: DeclaredRequestInput & { requestRole: CodebookRequestRole },
  ): Pick<SentDeclaredRequest, 'written' | 'response'> &
    Partial<Pick<SentDeclaredRequest, 'responseSoFar'>>
}

/** What the run hands its sender. */
type SenderInput = Parameters<NodeServerRunDependencies['sendRequest']>[0]

/** What {@link createOwnedNodeServerRun} is given. */
type NodeServerRunInput = {
  /** The opened repository's real root. */
  workspace: string
  configuration: NodeServerConfiguration
  /** Journals the run's `node-server.*` events. */
  record: (type: string, detail?: unknown) => unknown
  /** The article's text of every source the selected node cites (the debugger refuses a start while the editor holds other text). */
  citedSources: ConfiguredDescriptor['sources']
  /** The service's run id: sent as `x-codebook-run` and, with each request's role, as `x-codebook-request`; named in the debug session and the orphan record. */
  runId: RunId
  /** Where the run reports what a saved server replay records; absent when no history started. It is told synchronously and never awaited, and nothing it does reaches the run. */
  history?: NodeServerHistorySink
  /** The private roots the service hides everywhere (storage, learning directory, workspace, home), frozen for this run: used for the server's output and the response body, so both read the same placeholders as the history, which hides with the same snapshot; absent in tests, where the workspace and the home directory are used. */
  privateRoots?: CauseRoots
  /** Awaits exclusive secret registration on {@link StudyService}'s {@link SecretWriteGate} before secrets enter the run's output or requests. */
  registerLearnerSecrets?: (values: Iterable<string>) => Promise<number>
  /** Optional editor presentation hook reserving the left editor column for live masked server output. */
  prepareOutputTerminalPlace?: PrepareOutputTerminalPlace
  /** Native editor API paired with {@link prepareOutputTerminalPlace}; omitted in plain-Node tests. */
  outputTerminalEditor?: OutputTerminalEditor
  dependencies: NodeServerRunDependencies
}

/**
 * The node-server run the service drives (Issue #139 tasks 9–10): it launches the repository's server under the debugger, arms the declared stops, sends each declared request once, captures their hits and stops the server.
 * Its state is derived from what happened (lifecycle, held pauses, current pause, the outcome of the request sent last), so a state "returns to what it was" when a held pause is continued.
 * The process, its pauses and its stop belong to the composition core ({@link NodeProcessRun}); this class keeps the declared port, readiness, listener verification and the request.
 */
class OwnedNodeServerRun implements NodeServerRuntime {
  readonly id: RunId
  private readonly listeners = new RunChangeListeners()
  private readonly clock: RunClock
  private readonly readiness: RunningTimeLimit
  private readonly core: NodeProcessRun
  private portClaim?: OwnedDevelopmentPortClaim
  private address?: ServerAddress
  // The declared requests.
  /** Every request of the declaration, in the order they are sent. */
  private readonly declaredRequests: readonly NodeServerRequestDeclaration[]
  /** Their paths as the saved declaration has them, without what it hides itself. */
  private readonly savedPaths: readonly string[]
  /** The requests sent so far, in that order; one refused before its first byte is taken out again. */
  private readonly exchanges: RequestExchange[] = []
  /** The declared stops that go on by themselves once they are recorded. */
  private readonly recordingStops: ReturnType<typeof recordingStopsOf>
  /** Whether the run waits for no further stop of any request: its last request ended, or ran past its time while its response stays open. */
  private isWindowOver = false
  /** How many pauses hold the running time now, for a request that is sent meanwhile. */
  private holds = 0
  private registeringSignInSecret = false
  // The optional sign-in (a run without `signIn` never touches any of these).
  /** The learner's typed secret and the forms of the values the answers gave (word-like cookies included, {@link LearnedValues}), applied immediately to this run's local sinks (stdout/stderr, events, stop captures) before `SecretWriteGate` settles. */
  private readonly localSecrets = new Set<string>()
  /** The subset of {@link OwnedNodeServerRun.localSecrets} already registered on {@link SecretWriteGate}, exposed window-wide through {@link learnerSecrets} only once `secretEpoch` has advanced. */
  private readonly publishedSecrets = new Set<string>()
  /** Finds a typed password of three characters or fewer where it stands alone; hidden inside words too, it would make every text of the run unreadable. */
  private loneSecret?: RegExp
  /** The expanded masking forms of {@link OwnedNodeServerRun.localSecrets}, rebuilt only when the set changes. */
  private maskCache?: MaskCache
  private signInView: NodeServerSignInView = { state: 'none' }
  private signInStartedMs = 0
  // What a request takes from an earlier answer (a run that declares nothing of the kind never touches it).
  /** The cookies, tokens and plain values the answers gave so far. */
  private readonly carried: CarriedValues
  /** The secrets the declared bodies hold themselves, such as the password a chat made up for an account that the run registers. */
  private readonly declaredSecrets: LearnedValues
  /** Whether the run holds values to mask: those of a declared body, or what an answer gives. */
  private readonly holdsValues: boolean
  /** The requests whose answer may still teach the run a value to mask: a new session value may be printed before the headers that set it, a token before the body that answers it. The server's output is held meanwhile. */
  private readonly awaitedAnswers = new Set<RequestExchange>()
  /** Counts the changes of what may be shown: a new value to mask, the begin and the end of a hold. */
  private maskRevision = 0
  /** Where the run reports what a replay saves; {@link heldHistory} itself in a run whose stops may show a value before it is known. */
  private readonly history?: NodeServerHistorySink
  private readonly heldHistory: HeldServerHistory | undefined
  /** Optional read-only editor-area terminal showing live masked server output in the left column. */
  private readonly outputTerminal = new ProcessOutputTerminalSlot()
  /** Active external {@link stop} calls in flight so a preparation unwinding inside `core.stop()` delegates deadline-bounded terminal release to `stop()`. */
  private stopRequested = false
  /** Shared bounded terminal-close wait latched once `core.stop()` succeeds so repeat `stop()` calls do not wait another full deadline. */
  private stopTerminalClose?: Promise<void>

  constructor(private readonly input: NodeServerRunInput) {
    this.id = input.runId
    this.clock = input.dependencies.clock
    this.readiness = new RunningTimeLimit(
      NODE_SERVER_READY_TIMEOUT_MS,
      this.clock,
      () => undefined,
    )
    const { configuration } = input
    this.declaredRequests = [
      configuration.request,
      ...(configuration.additionalRequests ?? []),
    ]
    const saved = maskNodeServerConfiguration(configuration)
    this.savedPaths = [saved.request, ...(saved.additionalRequests ?? [])].map(
      ({ path }) => path,
    )
    this.recordingStops = recordingStopsOf(configuration)
    this.carried = new CarriedValues(configuration)
    this.declaredSecrets = declaredBodySecretsOf(configuration)
    const { secrets, words } = this.declaredSecrets
    this.holdsValues = this.carried.isUsed || secrets.length + words.length > 0
    this.addLocalSecrets([...secrets, ...words])
    this.heldHistory = this.heldHistoryFor(input.history)
    this.history = this.heldHistory ?? input.history
    this.core = new NodeProcessRun({
      workspace: input.workspace,
      runId: input.runId,
      record: (type, detail) => this.record(type, detail),
      citedSources: input.citedSources,
      declaredPort: input.configuration.port,
      privateRoots: input.privateRoots,
      dependencies: input.dependencies,
      notify: () => this.notify(),
      // The request's window is the HTTP exchange: a stop is judged by the window as it stood when it arrived.
      options: { stopsJudgedByArrivalWindow: true },
      // Only a run that signs in, carries a value of an answer or declares a password holds secret values to mask in its output and stop captures.
      ...(this.holdsValues
        ? {
            knownValues: this.knownValues(),
            // Its history holds the answers beside the output, each at its own time.
            keepsArrivalOrder: true,
            maskKnownText: (text: string) => this.maskText(text),
          }
        : {}),
      hooks: {
        inWindow: () => this.inRequestWindow(),
        inSignIn: () => this.signInView.state === 'signing-in',
        // Only the hits of a run with several requests name their request.
        ...(this.declaredRequests.length === 1
          ? {}
          : {
              requestsOut: () => this.requestsOut(),
              passesStop: (index: number, cause: NodeServerStopCause) =>
                this.passesStop(index, cause),
            }),
        holdLimits: () => {
          this.holds += 1
          this.readiness.hold()
          for (const exchange of this.exchanges) exchange.hold()
        },
        releaseLimits: () => {
          this.holds = Math.max(0, this.holds - 1)
          this.readiness.release()
          for (const exchange of this.exchanges) exchange.release()
        },
        onStopAdmitted: () => this.cancelRequestAndTimers(),
        onProcessOutput: (event) => this.onServerOutput(event),
        ...createNodeRunHistoryHooks(this.history),
        onStopCaptured: (elapsedMs, pause, generation, read, cause) =>
          this.history?.stop(elapsedMs, pause, generation, read, cause),
        onStopHeld: (elapsedMs, stop) => this.onStopHeld(elapsedMs, stop),
        ...this.recordingStopHooks(),
        onReleaseBegin: () => {
          if (this.portClaim) beginReleaseOfOwnedDevelopmentPort(this.portClaim)
        },
        onReleased: () => {
          if (this.portClaim) releaseOwnedDevelopmentPort(this.portClaim)
        },
        onStopped: async () => {
          void this.outputTerminal.close()
          await this.reportForeignListener()
        },
      },
    })
  }

  private get dependencies(): NodeServerRunDependencies {
    return this.input.dependencies
  }

  /**
   * Puts the run's mask before its history, for a run that holds values to hide.
   * Called by the constructor.
   * @param history - Where the run reports what a replay saves.
   * @returns The history that masks, and waits while an answer may still give a value; `undefined` for a run without a history or without such values.
   */
  private heldHistoryFor(
    history: NodeServerHistorySink | undefined,
  ): HeldServerHistory | undefined {
    if (!history || !this.holdsValues) return undefined
    const held = new HeldServerHistory(
      history,
      {
        text: (text) => this.maskText(text),
        data: (value) => maskLearnerSecretData(value, this.localSecrets),
        path: (path, requestNumber) => this.maskPath(path, requestNumber),
        outputStage: () =>
          createKnownValueMaskStage(masksKnownSoFar(this.knownValues())),
      },
      (report) => this.reportInOrder(report),
    )
    // No answer can teach the run another value, so nothing has to wait.
    if (!this.carried.isUsed) held.release()
    return held
  }

  /** Runs a report behind the server's output that arrived before it: that output may still wait to be masked. At once before the launch, and with a launcher that keeps no order. */
  private reportInOrder(report: () => void): void {
    const server = this.core.launched
    if (server?.reportInOrder) server.reportInOrder(report)
    else report()
  }

  /** What the core asks and tells about stops that go on by themselves; nothing for a run that declares none. */
  private recordingStopHooks(): Pick<NodeProcessRunHooks, 'recordingStops'> {
    const { recordingStops } = this
    if (recordingStops.size === 0) return {}
    return {
      recordingStops: {
        isDeclaredAt: (index) => recordingStops.has(index),
        refusal: () => this.recordingRefusal(),
        onKept: (stop, reason): void =>
          this.tellLearner(
            `The server stands at ${stopPlace(stop)} until somebody continues it, because ${reason}`,
          ),
      },
    }
  }

  /** Why a stop recorded now would be in no replay, so the learner has to see it live. Taken over in memory is enough: a run that hides values writes its history only once an answer named them, and a server that stands gives none. */
  private recordingRefusal(): string | undefined {
    if (!this.history) return 'this run has no history to record it in'
    return this.history.takesNothing()
      ? "this run's history takes no more entries"
      : undefined
  }

  /**
   * A captured stop holds the server no longer: the history tells for how long it did, and for one that went on by itself the learner reads that it was there.
   * Called by the core once for each captured stop.
   * @param elapsedMs - When the hold ended, since the launch.
   * @param stop - The stop, how long it held the server and what ended that.
   */
  private onStopHeld(
    elapsedMs: number,
    { capture, heldMs, until }: HeldStop,
  ): void {
    this.history?.stopHeld(elapsedMs, {
      generation: capture.pauseGeneration,
      heldMs,
      until,
    })
    if (until !== 'went-on') return
    this.record('node-server.stop-recorded', {
      declaredStopIndex: capture.declaredStopIndex,
      stopNumber: capture.stopNumber,
      heldMs,
    })
    // Behind the lines the server printed before it, which may still wait to be masked.
    this.reportInOrder(() =>
      this.tellLearner(
        `Codebook recorded ${stopPlace(capture)} and let the server run on after ${heldMs} ms`,
      ),
    )
  }

  /** Journals one event of the run, with the run's known secret values masked in every string of its detail. */
  private record(type: string, detail?: unknown): void {
    this.input.record(
      type,
      this.localSecrets.size === 0
        ? detail
        : maskLearnerSecretData(detail, this.localSecrets),
    )
  }

  get learnerSecrets(): ReadonlySet<string> | undefined {
    return this.holdsValues ? this.publishedSecrets : undefined
  }

  /**
   * Adds newly entered values to {@link localSecrets} synchronously (protecting local output and events even on timeout or registration failure) and exposes them on {@link publishedSecrets} only after {@link SecretWriteGate} settles so `service.learnerSecretsOfRuns()` never publishes a secret ahead of `secretEpoch`.
   * @param values - The typed secret or the cookie mask values; empty strings are ignored.
   * @returns `undefined` when no async registration callback is wired, else a promise settling once registration completes and {@link publishedSecrets} is updated.
   */
  private registerSecrets(values: Iterable<string>): Promise<void> | undefined {
    const nonEmpty = [...values].filter((value) => value !== '')
    if (nonEmpty.length === 0) return undefined
    this.addLocalSecrets(nonEmpty)
    if (!this.input.registerLearnerSecrets) {
      this.addPublishedSecrets(nonEmpty)
      return undefined
    }
    return this.input.registerLearnerSecrets(nonEmpty).then(() => {
      this.addPublishedSecrets(nonEmpty)
    })
  }

  /**
   * Hides the password the learner typed: in the whole window when it is long enough to be no ordinary word, else in what this run shows and saves.
   * Called once, before the first byte of the sign-in.
   * @param secret - The typed password, not empty.
   * @returns What {@link registerSecrets} returns; `undefined` for a short password, which nothing outside the run has to learn.
   */
  private registerTypedSecret(secret: string): Promise<void> | undefined {
    if (secret.length >= NODE_SERVER_WINDOW_SECRET_MIN_CHARS)
      return this.registerSecrets([secret])
    if (secret.length <= LONE_SECRET_MAX_CHARS)
      this.loneSecret = loneTextPattern(secret)
    else this.addLocalSecrets([secret])
    return undefined
  }

  /** Adds values to this run's local masking set; the masking forms are rebuilt only when the set grew. */
  private addLocalSecrets(values: readonly string[]): void {
    const before = this.localSecrets.size
    for (const value of values) if (value !== '') this.localSecrets.add(value)
    if (this.localSecrets.size === before) return
    this.maskCache = undefined
    this.maskRevision += 1
  }

  /** Adds registered values to the window-wide published secret set exposed via {@link learnerSecrets}. */
  private addPublishedSecrets(values: readonly string[]): void {
    for (const value of values)
      if (value !== '') this.publishedSecrets.add(value)
  }

  /** The cached masking forms of the run's local secrets (raw, percent-, form-, HTML- and JSON-escaped). */
  private maskForms(): MaskCache {
    if (!this.maskCache) {
      const forms = expandLearnerSecretForms(this.localSecrets, true)
      this.maskCache = {
        forms,
        longestChars: Math.max(0, ...[...forms].map((form) => form.length)),
      }
    }
    return this.maskCache
  }

  /**
   * Masks the run's known secret values in a text, in every form a server may echo them.
   * @param text - Any text the run publishes or stores.
   * @returns The text itself when the run holds no secret.
   */
  private maskText(text: string): string {
    const shown = this.loneSecret
      ? text.replace(this.loneSecret, REDACTION_MASK)
      : text
    if (this.localSecrets.size === 0) return shown
    const { forms } = this.maskForms()
    // The debugger cuts the middle out of a long text: what is left of a secret there is hidden too.
    return maskRunSecrets(shown, forms, (cut) => cutSecretRangesIn(cut, forms))
  }

  /** Masks what a request took into its path ({@link maskTakenIntoPath}); a run with one request leaves its number out. */
  private maskPath(path: string, requestNumber = 1): string {
    return maskTakenIntoPath(
      path,
      this.savedPaths[requestNumber - 1] ?? '',
      (text) => this.maskText(text),
    )
  }

  /** The mask the launcher applies to the server's output; every member is read at call time because the set grows during the sign-in. */
  private knownValues(): KnownValueMask {
    return {
      mask: (text) => this.maskText(text),
      holdback: () =>
        this.awaitedAnswers.size > 0
          ? Number.POSITIVE_INFINITY
          : this.localSecrets.size === 0
            ? 0
            : this.maskForms().longestChars,
      forms: () =>
        this.localSecrets.size === 0 ? [] : [...this.maskForms().forms],
      onWithheld: (bytes): void =>
        this.record('node-server.output-withheld', { bytes }),
    }
  }

  /**
   * Holds the server's output until the answer of a request is known, because that answer may give a value to mask.
   * Called when the sign-in opens its window, and right before the first byte of a later request that may bring one.
   * @param exchange - The request.
   */
  private awaitAnswer(exchange: RequestExchange): void {
    // Reading the open answers now marks what of them arrived before the hold ({@link settledPartOfAnswer}).
    for (const other of this.exchanges) other.openResponse()
    this.awaitedAnswers.add(exchange)
    this.maskRevision += 1
  }

  /**
   * Ends the hold on the server's output and on the saved history that a request began, once its answer settled what they may show; while another answer is awaited both stay held.
   * @param exchange - The request; one that holds nothing changes nothing.
   * @param output - `release` publishes the held output under the mask (the answer gave its values, or no byte was sent); `drop` discards it (a sign-in run's exchange ended without the headers it waited for, so a session value may be in it).
   */
  private endOutputHold(
    exchange: RequestExchange,
    output: 'release' | 'drop',
  ): void {
    if (!this.awaitedAnswers.delete(exchange)) return
    this.maskRevision += 1
    const server = this.core.launched
    if (output === 'drop') server?.dropHeldOutput?.()
    else if (this.awaitedAnswers.size === 0) server?.releaseHeldOutput?.()
    this.releaseHistoryOnceKnown()
  }

  /** Ends each hold on the output when the run ends: the answers they waited for come no more. A second call changes nothing. */
  private endEveryOutputHold(): void {
    for (const exchange of [...this.awaitedAnswers])
      this.endOutputHold(exchange, this.outputWithoutAnswer)
  }

  /**
   * Writes the waiting history once no answer can teach the run another value to mask: each request that may bring one was answered, failed, or goes out no more.
   * Why it exists: a stop of the first request may show the token that only the second one's answer gives. Called whenever an answer or a request is over; the end of the run writes it whatever is left.
   */
  private releaseHistoryOnceKnown(): void {
    const mayLearnMore = this.declaredRequests.some((_request, index) => {
      const exchange = this.exchanges[index]
      const isAhead = exchange
        ? exchange.isBeforeDeclaredByte || this.awaitedAnswers.has(exchange)
        : this.nextDeclaredRequest() !== undefined
      return isAhead && this.carried.mayTeach(index + 1)
    })
    if (!mayLearnMore) this.heldHistory?.startWriting()
  }

  /** What becomes of the output held for an answer that never came: a run that signs in drops it, because a session value may be in it; another run shows it, as every run does whose requests carry nothing. */
  private get outputWithoutAnswer(): 'release' | 'drop' {
    return this.input.configuration.signIn ? 'drop' : 'release'
  }

  setSignInAwaiting(awaiting: boolean): void {
    if (!this.input.configuration.signIn) return
    const { state } = this.signInView
    if (awaiting && state === 'none')
      this.signInView = { state: 'awaiting-learner' }
    else if (!awaiting && state === 'awaiting-learner')
      this.signInView = { state: 'none' }
    else return
    this.notify()
  }

  onDidChange(listener: () => void): { dispose(): void } {
    return this.listeners.add(listener)
  }

  private notify(): void {
    this.listeners.notify()
  }

  /**
   * Derives the state from what happened, in the order a reader needs: the end of the run first, then a held pause, a declared-stop pause, the outcome of the request sent last, that request in flight, readiness.
   * @param snapshot - The core's state.
   * @returns The state of the run's table.
   * @example this.currentState(this.core.snapshot()) // => 'request-in-flight' after the request was sent and nothing answered
   */
  private currentState(snapshot: NodeProcessSnapshot): NodeServerState {
    if (snapshot.lifecycle !== 'live') return snapshot.lifecycle
    if (snapshot.heldPause)
      return snapshot.heldPause.kind === 'learner'
        ? 'learner-paused'
        : 'unattributed'
    if (snapshot.pause) return 'paused'
    const latest = this.exchanges.at(-1)
    if (latest) return stateAfterSending(latest)
    return snapshot.prepared ? 'ready' : 'preparing'
  }

  view(): NodeServerView {
    const snapshot = this.core.snapshot()
    const latest = this.exchanges.at(-1)
    return {
      state: this.currentState(snapshot),
      pid: snapshot.pid,
      address: this.address && { ...this.address },
      stops: snapshot.stops,
      stopsHitAtStart: snapshot.stopsHitAtStart,
      ...(this.input.configuration.signIn
        ? {
            stopsHitDuringSignIn: snapshot.stopsHitDuringSignIn,
            signIn: { ...this.signInView },
          }
        : {}),
      ...(this.declaredRequests.length === 1
        ? {}
        : { stopsHitByOtherRequests: snapshot.stopsHitByOtherRequests }),
      stopsReached: snapshot.stopsReached,
      pauseGeneration: snapshot.pauseGeneration,
      pause: snapshot.pause,
      heldPause: snapshot.heldPause,
      // The declared request is described only once its own window opened, after the sign-in of a run that has one.
      request: latest?.isDeclaredOpen ? this.shownRequest(latest) : undefined,
      response: latest?.answer(),
      requestFailure: latest?.failure && { ...latest.failure },
      ...this.declaredRequestsView(),
      captures: snapshot.captures,
      ...(this.recordingStops.size === 0
        ? {}
        : { recordedStops: this.recordedStopsView(snapshot) }),
      captureBudgetExhausted: snapshot.captureBudgetExhausted,
      runFailure: snapshot.runFailure,
      failedStops: snapshot.failedStops,
    }
  }

  /**
   * Lists the declared requests of a run with several, and says what the next `http-request` sends.
   * Called by {@link view}. A run that declares one plain request shows neither, as in every version before.
   * @returns `requests` for a run with several, `nextRequest` while one is left in a run that declares headers, variables or several requests.
   * @example this.declaredRequestsView().nextRequest // => { number: 2, of: 2, method: 'GET', path: '/', bodyBytes: 0 }
   */
  private declaredRequestsView(): Pick<
    NodeServerView,
    'requests' | 'nextRequest'
  > {
    const count = this.declaredRequests.length
    const next = this.nextDeclaredRequest()
    const waitsForRequest = this.requestToWaitFor()
    return {
      ...(count === 1
        ? {}
        : {
            requests: this.declaredRequests.map((request, index) =>
              this.requestView(request, index),
            ),
          }),
      ...(next && this.showsWhatGoesOut()
        ? {
            nextRequest: {
              number: this.exchanges.length + 1,
              of: count,
              ...summarizeDeclaredRequest(next),
              ...(waitsForRequest === undefined ? {} : { waitsForRequest }),
            },
          }
        : {}),
    }
  }

  /**
   * Lists the stops with `hold: "record"` that are over, each once its request is answered or over: until then the chat has nothing to explain, and the server is still at work. One that stood for somebody to continue is the run's pause meanwhile, and is listed too once it ended: the learner may have continued it before the chat read it.
   * Called by {@link view}. The values an answer named meanwhile are masked here, as they are at a pause; the stop's file and the names of its inspected values are the declaration's own words and stay.
   * @param snapshot - The core's state.
   * @returns The stops in the order the server reached them, without the debugger's snapshots.
   */
  private recordedStopsView({
    captures,
    lifecycle,
  }: NodeProcessSnapshot): NodeServerRecordedStop[] {
    return captures
      .filter((stop) => this.isRecordedStopOver(stop, lifecycle === 'live'))
      .map(({ snapshot: _snapshot, goesOn: _goesOn, ...stop }) => ({
        ...maskLearnerSecretData(stop, this.localSecrets),
        path: stop.path,
        unavailable: stop.unavailable,
      }))
  }

  /** Whether a capture is a stop with `hold: "record"` that went on, by itself or continued by somebody, and whose request is answered; once the run is over each of them is. */
  private isRecordedStopOver(
    { goesOn, heldBecause, heldMs, ...cause }: NodeServerCapture,
    isRunLive: boolean,
  ): boolean {
    if (!this.recordingStops.has(cause.declaredStopIndex)) return false
    const wasKept = heldBecause !== undefined
    if (!isRunLive) return goesOn === true || wasKept
    const wentOn = goesOn === true || (wasKept && heldMs !== undefined)
    return wentOn && this.isAnswered(cause)
  }

  /** Whether each request a stop may belong to is answered (a response that is still open is an answer) or over. */
  private isAnswered({
    requestNumber = 1,
    openRequests = [requestNumber],
  }: Pick<NodeServerCapture, 'requestNumber' | 'openRequests'>): boolean {
    return openRequests.every((number) => {
      const exchange = this.exchanges[number - 1]
      return !exchange || hasOutcome(exchange) || exchange.isShownOpen
    })
  }

  /** The declared request that goes out next; none once every one was sent, and none after a sign-in that failed: the learner agreed to send them with its session. */
  private nextDeclaredRequest(): NodeServerRequestDeclaration | undefined {
    return this.signInView.state === 'failed'
      ? undefined
      : this.declaredRequests[this.exchanges.length]
  }

  /** The earlier request the next one waits for: one whose first byte has not left, or one whose answer holds what the next one carries. */
  private requestToWaitFor(): number | undefined {
    const previous: RequestExchange | undefined = this.exchanges.at(-1)
    if (previous?.isBeforeDeclaredByte) return previous.number
    return this.carried.answerToWaitFor(
      this.exchanges.length + 1,
      this.exchanges.map((exchange) => exchange.answerProgress()),
    )
  }

  /** One declared request with what became of it. @example this.requestView(request, 1).state // => 'not-sent' */
  private requestView(
    request: NodeServerRequestDeclaration,
    index: number,
  ): NodeServerRequestView {
    const exchange = this.exchanges[index]
    // While the sign-in of the first request is out, the request itself has not been sent.
    const opened = exchange?.isDeclaredOpen ? exchange : undefined
    return {
      number: index + 1,
      method: request.method,
      path: maskSecretQueryValues(request.path),
      state: opened?.state ?? 'not-sent',
      ...(opened ? this.sentRequestView(opened) : {}),
      ...(exchange?.failure ? { failure: { ...exchange.failure } } : {}),
    }
  }

  /** The request sent, with what it took into its path and the values themselves masked anew at each read: an answer after it may have named one of them a secret. */
  private shownRequest({
    number,
    sent,
  }: RequestExchange): NodeServerSentRequest {
    return {
      ...sent,
      path: this.maskPath(sent.path, number),
      ...(sent.carriedValues
        ? {
            carriedValues: maskLearnerSecretData(
              sent.carriedValues,
              this.localSecrets,
            ),
          }
        : {}),
    }
  }

  /** What a request that went out adds to its view: its real path, when, what it carried, and its answer. */
  private sentRequestView(
    exchange: RequestExchange,
  ): Pick<
    NodeServerRequestView,
    'path' | 'sentAtMs' | 'carried' | 'carriedValues' | 'response'
  > {
    const { path, sentAtMs, carried, carriedValues } =
      this.shownRequest(exchange)
    // The answer of the request sent last stands in the view itself, so a body is never there twice.
    const response =
      exchange === this.exchanges.at(-1) ? undefined : exchange.answer()
    return {
      path,
      sentAtMs,
      ...(carried ? { carried } : {}),
      ...(carriedValues ? { carriedValues } : {}),
      ...(response ? { response } : {}),
    }
  }

  /** Whether the run declares headers, variables or several requests, so the learner and the chat read each request before it goes out. */
  private showsWhatGoesOut(): boolean {
    return declaresRequestFields(this.input.configuration)
  }

  /**
   * Writes one line of Codebook's own into the server's output terminal, for the learner.
   * Why it exists: a variable or a header changes what the server does without a trace in its output. Called right after the terminal opened and right before a request's first byte; the line is no output of the server and is not saved as one.
   * @param sentence - The sentence without its full stop.
   * @example this.tellLearner('Codebook sends request 2 of 2: GET /')
   */
  private tellLearner(sentence: string): void {
    if (this.showsWhatGoesOut())
      this.outputTerminal.writeText(`${this.maskText(sentence)}.\n`)
  }

  /**
   * Says what a long hold means for a request that failed, once its outcome is known, and tells the learner in the output terminal of every run.
   * Called for each answer and each failure of a declared request.
   * @param exchange - The request.
   * @param status - The answer's status, if one came.
   * @returns The sentences for the chat; `undefined` for any other outcome.
   * @example this.longHoldNotice(exchange, 500) // => 'Stops held the server for 14.9 s of this request, …'
   */
  private longHoldNotice(
    exchange: RequestExchange,
    status?: number,
  ): string | undefined {
    const { heldMs, sent } = exchange
    if (!hasFailedAfterLongHold({ status, heldMs })) return undefined
    const notice = describeLongHold(heldMs, {
      hasHoldingStop: this.core
        .snapshot()
        .captures.some(
          (stop) =>
            stop.capturedAtMs >= sent.sentAtMs &&
            stop.heldBecause === undefined &&
            !this.recordingStops.has(stop.declaredStopIndex),
        ),
    })
    // Behind the error it speaks of.
    this.reportInOrder(() => this.outputTerminal.writeText(`${notice}\n`))
    return notice
  }

  // ---------------------------------------------------------------- preparation

  async prepare(): Promise<void> {
    const { workspace, configuration } = this.input
    try {
      await this.registerSecrets(this.declaredSecrets.secrets)
      await this.core.prepare({
        resolveStops: () =>
          this.dependencies.resolveStops(workspace, configuration),
        resolveLaunch: () =>
          this.dependencies.resolveLaunch(workspace, configuration),
        beforeLaunch: async (signal) => {
          await this.openOutputTerminal(signal)
          signal.throwIfAborted()
          if (configuration.env)
            this.tellLearner(
              `Codebook starts the server with ${Object.entries(
                configuration.env,
              )
                .map(([name, value]) => `${name}=${value}`)
                .join(' ')}`,
            )
          await this.dependencies.assertPortFree({
            port: configuration.port,
            signal,
          })
          signal.throwIfAborted()
        },
        afterLaunch: (server) => {
          // The server's port is claimed from the launch on.
          this.portClaim = claimOwnedDevelopmentPort(configuration.port)
          // A server that ended answers no more. Its last words may say why, so they are let go before the run words its failure from them.
          void server.whenExited().then(() => this.endEveryOutputHold())
        },
        beforeRelease: () => this.readiness.start(),
        afterRelease: () => this.becomeReady(),
      })
    } catch (error) {
      await this.closeOutputTerminalAfterPrepareFailure()
      throw error
    }
  }

  /** Closes the output terminal when preparation fails: fire-and-forget once `stop()` has been requested so `stop()` owns the deadline wait, otherwise bounded by {@link NODE_SERVER_STOP_DEADLINE_MS}. */
  private closeOutputTerminalAfterPrepareFailure(): Promise<void> {
    if (this.stopRequested) {
      void this.outputTerminal.close()
      return Promise.resolve()
    }
    return this.outputTerminal.close({
      clock: this.clock,
      timeoutMs: NODE_SERVER_STOP_DEADLINE_MS,
    })
  }

  /** A stop was admitted (the learner's Stop, a failure or the server's exit): the request still checking its connection writes nothing, the debugger's attribution window closes, and every running-time limit and the wall limit stop. */
  private cancelRequestAndTimers(): void {
    // A request under way ends with the run, so its window closes here and not only when the debug session terminates.
    if (this.inRequestWindow() || this.keepsWindowOpen())
      this.core.debuggerSession?.setRequestWindow(false)
    // No awaited answer comes any more: a run that shows its held output shows the open answers whole too, before their connections end.
    if (this.outputWithoutAnswer === 'release') this.endEveryOutputHold()
    for (const exchange of this.exchanges) {
      // What a stream has sent is read before its connection ends.
      this.settleAtStop(exchange)
      // A request still checking its connection writes nothing once the stop is admitted.
      exchange.abort.abort(
        new StudyError(
          'RUN_NOT_READY',
          'The run was stopped before its request was written, so nothing was sent.',
        ),
      )
      exchange.stopLimits()
    }
    this.readiness.stop()
    // A stop (or the server's exit, which stops the run) during a hold ends the exchange without the answer it waited for.
    this.endEveryOutputHold()
    // Nothing more is learned: what waited is saved with the values known by now.
    this.heldHistory?.release()
  }

  /**
   * Journals one chunk of the server's output. Node's own notice on stderr that only the attached debugger keeps a finished program alive lets the run's debugger go, so the exit follows and is reported as one.
   * The notice must be a line of stderr by itself, outside the request, and the process must listen on nothing but its inspector: output an application logs (stdout, a request's body, a database value) never counts.
   * @param event - The stamped chunk.
   */
  private async onServerOutput(event: ProcessOutputEvent): Promise<void> {
    // The output keeps its place: it is recorded in this turn, not once the debugger has let go.
    const released = this.isDisconnectNotice(event)
      ? this.core.releaseFinishedServer()
      : undefined
    // The launcher's mask already hid the run's secrets; masking again here keeps a launcher without one from leaking into the history or live terminal.
    const text = this.maskText(event.text)
    this.outputTerminal.writeText(text)
    this.history?.output(event.elapsedMs, event.channel, text)
    this.record('node-server.output', {
      sequence: event.sequence,
      elapsedMs: event.elapsedMs,
      channel: event.channel,
      text,
    })
    await released
  }

  /** Whether a chunk is Node's own notice that only the debugger keeps the finished server alive. */
  private isDisconnectNotice(event: ProcessOutputEvent): boolean {
    return (
      event.channel === 'stderr' &&
      this.core.lifecycle === 'live' &&
      !this.inRequestWindow() &&
      event.text
        .split('\n')
        .some(
          (line) =>
            line.trim().replace(/\.+$/, '') ===
            NODE_SERVER_DEBUGGER_DISCONNECT_NOTICE,
        )
    )
  }

  /** Waits for the server to accept on its declared port, verifies the listener and publishes `ready`. */
  private async becomeReady(): Promise<void> {
    const server = this.requireServer()
    const { port } = this.input.configuration
    const accepted = await this.awaitAcceptance(server, port)
    const { pid, processGroup } = this.core.identityOf(server)
    const verdict = await this.dependencies.verifyListener({
      port,
      selectedHost: accepted.host,
      ownerPid: pid,
      processGroup,
      acceptedWithoutListener: true,
    })
    this.core.signal.throwIfAborted()
    if (!verdict.owned) throw new StudyError(verdict.code, verdict.message)
    // A Bun launch arms its stops only now, with the server's files loaded and before any request.
    await this.core.armDeferredStops()
    this.readiness.stop()
    this.address = { host: accepted.host, port }
    this.core.markPrepared()
    this.record('node-server.ready', { host: accepted.host, port })
    this.notify()
  }

  /** The launched server, which exists from the launch on. */
  private requireServer(): OwnedNodeProcess {
    const server = this.core.launched
    if (!server) throw new Error('The run has no server yet.')
    return server
  }

  /**
   * Polls the declared port until it accepts, within the readiness budget of running time, or until the server exits first.
   * @returns The accepted loopback address.
   * @throws `SERVER_EXITED` when the server exited first; `SERVER_NOT_LISTENING` when the budget passed (naming the port the launched process listens on instead, if any); the run's failure when a pause hold expired.
   */
  private async awaitAcceptance(
    server: OwnedNodeProcess,
    port: number,
  ): Promise<{ host: LoopbackHost; bothAccept: boolean }> {
    const exited = server.whenExited()
    const outcome = await Promise.race([
      this.dependencies.waitForReadiness({
        port,
        hasTimeLeft: () => this.readiness.hasTimeLeft(),
        signal: this.core.signal,
      }),
      exited.then((exit) => ({ exit })),
    ])
    if (outcome && 'exit' in outcome)
      throw serverExitedError(
        outcome.exit,
        server.output(),
        this.input.workspace,
      )
    if (outcome) return outcome
    if (this.core.runFailure) throw this.core.runFailure
    throw serverNotListeningError(port, await this.listeningElsewhere(server))
  }

  /** Finds the port the launched process listens on other than the declared one and the inspector's. */
  private async listeningElsewhere(
    server: OwnedNodeProcess,
  ): Promise<number | undefined> {
    if (server.pid === undefined) return undefined
    const ports = await this.dependencies
      .readListeningPorts(server.pid)
      .catch(() => [])
    return ports.find(
      (port) =>
        port !== this.input.configuration.port &&
        port !== this.core.inspectorPort,
    )
  }

  /** Whether a declared request is under way: sent, and not answered or failed yet; a response that stays open counts until the run waits for no further stop. */
  private inRequestWindow(): boolean {
    return (
      !this.isWindowOver &&
      this.exchanges.some((exchange) => !hasOutcome(exchange))
    )
  }

  /** The numbers of the requests the server has now and has not finished answering, for a stop whose own context cannot name its request. One whose first byte has not left is none of them: no work in the server can be its work. */
  private requestsOut(): number[] {
    return this.exchanges
      .filter((exchange) => isAttemptOut(exchange.state))
      .map((exchange) => exchange.number)
  }

  /** Whether the debugger's window stays open: a request is on its way or out and within its time, or a request was sent and another one is left. */
  private keepsWindowOpen(): boolean {
    return (
      !this.isWindowOver &&
      ((this.exchanges.length > 0 &&
        this.nextDeclaredRequest() !== undefined) ||
        this.exchanges.some(
          (exchange) => !isAttemptOver(exchange.state) && !exchange.isOvertime,
        ))
    )
  }

  /**
   * Says whether a hit passes a declared stop because the stop belongs to another request.
   * Called by the core for each hit of a run with several requests.
   * @param declaredStopIndex - The stop that was hit.
   * @param cause - Whose work reached it, as far as anybody can tell.
   * @returns `true` when the stop names a request (`afterRequest`) that did not, or cannot, have reached it.
   * @example this.passesStop(1, { attribution: 'request', requestNumber: 1 }) // => true for a stop with afterRequest 2
   */
  private passesStop(
    declaredStopIndex: StopIndex,
    cause: NodeServerStopCause,
  ): boolean {
    const { source, additionalStops } = this.input.configuration
    const stop =
      declaredStopIndex === 0
        ? source
        : additionalStops?.[declaredStopIndex - 1]
    const afterRequest = stop?.afterRequest
    if (afterRequest === undefined) return false
    return cause.requestNumber === undefined
      ? !cause.openRequests?.includes(afterRequest)
      : cause.requestNumber !== afterRequest
  }

  continue(identity: PauseIdentity): Promise<void> {
    return this.core.continue(identity)
  }

  // ---------------------------------------------------------------- the declared request

  async sendRequest(key: string, options?: { secret?: string }): Promise<void> {
    const ready = this.assertReadyForRequest()
    // A Bun stop withdrawn since the preparation, or a pause not classified yet, refuses the send before any byte.
    const refusal = this.core.requestRefusalNow()
    if (refusal) throw new StudyError('RUN_NOT_READY', refusal)
    const { signIn } = this.input.configuration
    if (signIn && this.signInView.state !== 'signed-in')
      return this.sendSignInRequest(key, ready, options?.secret)
    const outgoing = this.outgoingRequest(this.exchanges.length + 1)
    const exchange = this.openRequestWindow(key, ready, outgoing)
    if (outgoing.problem) {
      // An answer it needs a token or a value from is over and gave none that may go along: the request takes its turn and nothing is sent.
      this.failRequest(exchange, 'REQUEST_VALUE_MISSING', outgoing.problem)
      return
    }
    const handle = this.startSender(
      exchange,
      this.declaredSenderInput(ready, outgoing, exchange),
    )
    handle.response.then(
      (response) => this.onResponse(response, exchange),
      (error: unknown) => void this.onRequestError(error, exchange),
    )
    await this.awaitWritten(exchange, handle)
  }

  /** Works out a declared request once: as it goes out, with the values of the answers before it, and as it is shown. */
  private outgoingRequest(requestNumber: number): OutgoingRequest {
    const roots = this.core.privateRoots()
    return this.carried.requestFor(requestNumber, {
      forms: this.maskForms().forms,
      hideRoots: (text) => hidePrivateRoots(text, roots),
    })
  }

  /**
   * Builds what every sender of the run is given: the endpoint, the request, the run id and the request's role, the owned-peer check, the abort signal and the body sanitizer.
   * @param ready - The server and endpoint.
   * @param request - The request to send.
   * @param requestRole - `sign-in` for the sign-in request, the role of its number for a declared one ({@link CodebookRequestRole}).
   * @param exchange - The exchange the request belongs to.
   * @param extra - What the request carries of earlier answers, and the observers of its own answer.
   * @returns The sender's input; the optional members are present only when given.
   */
  private senderInput(
    ready: ReadyForRequest,
    request: NodeServerRequestDeclaration,
    requestRole: CodebookRequestRole,
    exchange: RequestExchange,
    extra: Pick<
      SenderInput,
      'cookie' | 'tokenHeaders' | 'onSetCookie' | 'onBody'
    > = {},
  ): SenderInput {
    const { host, port, server } = ready
    return {
      host,
      port,
      request,
      runId: this.input.runId,
      requestRole,
      verifyPeer: (connection): Promise<void> =>
        this.verifyPeer(connection, server, port),
      beforeWrite: (): void => {
        this.beforeRequestWrite(exchange)
        // The sign-in stands in the confirmation, and in the history once it is answered.
        if (requestRole === 'sign-in') return
        // The learner reads what goes out before its first byte.
        this.tellLearner(
          describeDeclaredRequest(exchange.sent, {
            number: exchange.number,
            count: this.declaredRequests.length,
          }),
        )
        this.recordSentRequest(exchange)
      },
      signal: exchange.abort.signal,
      // A sign-in's own answer is no answer of the declared request, so only the latter is followed while it is open.
      ...(requestRole === 'sign-in'
        ? {}
        : {
            onHead: (head: ResponseHead): void => this.onHead(exchange, head),
          }),
      settledPart: (text) => this.settledPartOfAnswer(exchange, text),
      settledRevision: () => this.maskRevision,
      // The body is the server's own text: private roots and the run's known secret values are hidden before it is cut, its spacing and lines stay.
      sanitize: (body) =>
        this.maskText(hidePrivateRoots(body, this.core.privateRoots())),
      ...extra,
    }
  }

  /**
   * Gives the part of a request's unfinished answer that may be shown now, the known values masked.
   *
   * Why it exists: while another answer is awaited, what arrives may already hold the value that answer is about to name, as in the server's output; what arrived before was shown then and stays. An answer that holds a token shows nothing before it is whole. Called through the sender for an open response, also when the run ends.
   * @param exchange - The request the answer is for.
   * @param text - Everything that has arrived, from its beginning.
   * @returns The masked text that may be shown.
   */
  private settledPartOfAnswer(exchange: RequestExchange, text: string): string {
    if (this.carried.awaitsToken(exchange.number)) return ''
    if (this.awaitedAnswers.size === 0) exchange.shownChars = text.length
    return settledPartOf(text.slice(0, exchange.shownChars), {
      privateRoots: this.core.privateRoots(),
      ...(this.holdsValues
        ? { knownValues: { ...this.knownValues(), holdback: () => 0 } }
        : {}),
    })
  }

  /**
   * Builds the sender's input of a declared request: what it carries, and in a run that learns values to mask the observers of its answer.
   * Called for every declared request, the one after a sign-in included.
   * @param ready - The server and endpoint.
   * @param outgoing - The request with what it takes from earlier answers ({@link CarriedValues.requestFor}).
   * @param exchange - Its exchange.
   * @returns The sender's input.
   */
  private declaredSenderInput(
    ready: ReadyForRequest,
    outgoing: OutgoingRequest,
    exchange: RequestExchange,
  ): SenderInput {
    const { request, cookie, tokenHeaders, carried } = outgoing
    const { number } = exchange
    return this.senderInput(
      ready,
      request,
      declaredRequestRole(number),
      exchange,
      {
        ...(cookie === undefined ? {} : { cookie }),
        ...(carried.includes('token') ? { tokenHeaders } : {}),
        // A rotated or sliding session's cookies join the mask set; the cookies sent stay as they were. A run that takes plain values has to know them too.
        ...(this.carried.isUsed || this.carried.takesPlainValues
          ? {
              onSetCookie: (cookies) =>
                this.onAnswerCookies(number, cookies, request.path, exchange),
            }
          : {}),
        ...(this.carried.isValueSource(number)
          ? {
              onBody: (body, end) =>
                this.onAnswerBody(number, body, end, exchange),
            }
          : {}),
      },
    )
  }

  /**
   * Starts a sender; one that cannot start takes the request window back, so the request may be tried again.
   * @param exchange - The request's exchange.
   * @param input - What the sender is given.
   * @param phase - `sign-in` names the phase in a refusal.
   * @returns The sender's two promises.
   * @throws The sender's refusal, or `REQUEST_FAILED` when it threw something else.
   */
  private startSender(
    exchange: RequestExchange,
    input: SenderInput,
    phase?: 'sign-in',
  ): ReturnType<NodeServerRunDependencies['sendRequest']> {
    try {
      const handle = this.dependencies.sendRequest(input)
      if (phase === undefined) exchange.follow(handle.responseSoFar)
      return handle
    } catch (error) {
      this.closeRequestWindow(
        exchange,
        error instanceof StudyError ? error.code : undefined,
      )
      if (error instanceof StudyError)
        throw phase ? withPhase(error, phase) : error
      throw new StudyError(
        'REQUEST_FAILED',
        `The ${phase ? 'sign-in ' : ''}request could not be started: ${sanitizeRunCause(error, this.input.workspace)}`,
        undefined,
        undefined,
        undefined,
        phase ? { phase } : undefined,
      )
    }
  }

  /**
   * Waits until the request's bytes are written.
   * @param exchange - The request's exchange.
   * @param handle - The sender's promises.
   * @param phase - `sign-in` names the phase in a refusal.
   * @throws A refusal before any byte (a listener that is not the server, a stop admitted first, or `LEARNER_PAUSED` while the learner holds a pause): the window is taken back and nothing was sent. Any other failure is reported by the response promise, which rejects with it too.
   */
  private async awaitWritten(
    exchange: RequestExchange,
    handle: ReturnType<NodeServerRunDependencies['sendRequest']>,
    phase?: 'sign-in',
  ): Promise<void> {
    try {
      await handle.written
    } catch (error) {
      if (isRefusalBeforeAnyByte(error)) {
        this.closeRequestWindow(exchange, error.code)
        throw phase ? withPhase(error, phase) : error
      }
    }
  }

  /**
   * Refuses a request the run's state does not admit.
   * @returns The server and the loopback endpoint the request goes to.
   * @throws A held pause's refusal, `REQUEST_ALREADY_SENT` once no declared request is left, `NODE_SERVER_SIGN_IN_FAILED` for a later request after a sign-in that failed, and `RUN_NOT_READY`, also while the server stands at a declared stop or the next request waits for an earlier one.
   */
  private assertReadyForRequest(): ReadyForRequest {
    this.core.assertNoLearnerPause()
    this.assertRequestLeft()
    this.core.assertNoDeclaredPause()
    const waitsFor = this.requestToWaitFor()
    if (waitsFor !== undefined)
      throw new StudyError(
        'RUN_NOT_READY',
        `The next request waits for request ${waitsFor}. Nothing was sent; read the run until its nextActions list http-request.`,
      )
    const server = this.core.launched
    const state = this.currentState(this.core.snapshot())
    if (
      !isSendableAfter(this.exchanges.at(-1), state) ||
      !this.address ||
      !server
    )
      throw new StudyError(
        'RUN_NOT_READY',
        'The server is not ready for its request yet.',
      )
    return { host: this.address.host, port: this.address.port, server }
  }

  /**
   * Refuses a request once none is left to send: every declared one was sent, or the sign-in failed.
   * Called by {@link OwnedNodeServerRun.assertReadyForRequest}.
   * @throws `REQUEST_ALREADY_SENT`, or `NODE_SERVER_SIGN_IN_FAILED` for a later request after a sign-in that failed.
   */
  private assertRequestLeft(): void {
    if (
      this.exchanges.length === this.declaredRequests.length ||
      this.registeringSignInSecret
    )
      throw new StudyError(
        'REQUEST_ALREADY_SENT',
        this.declaredRequests.length === 1
          ? 'This run already sent its request; read the run for its outcome.'
          : 'This run already sent every request it declares; read the run for their outcomes.',
      )
    if (this.exchanges.length > 0 && !this.nextDeclaredRequest())
      throw new StudyError(
        'NODE_SERVER_SIGN_IN_FAILED',
        'The sign-in of this run failed, so none of its requests goes out. Nothing was sent; stop the run.',
      )
  }

  /**
   * Sends the sign-in request that precedes the declared request; resolves once its bytes are written (the receipt of D10). The declared request follows by itself after a sign-in response that keeps a session cookie.
   * The secret joins the run's mask set before the first byte, and the server's output is held from now until the DECLARED request's response headers say which cookie values to mask (a rotated session is printed before them); output of an exchange that ends without those headers is dropped, a mask in its place, and journaled as `node-server.output-withheld`.
   * @param key - The action key.
   * @param ready - The server and endpoint ({@link OwnedNodeServerRun.assertReadyForRequest}).
   * @param secret - The password the learner typed in the editor's box.
   * @throws `REQUEST_NOT_CONFIRMED` without a secret; `LISTENER_NOT_OWNED`, `PORT_OWNER_UNKNOWN`, `RUN_NOT_READY` or `LEARNER_PAUSED` with `details.phase: "sign-in"` when refused before any byte (the run stays `ready`).
   */
  private async sendSignInRequest(
    key: string,
    ready: ReadyForRequest,
    secret: string | undefined,
  ): Promise<void> {
    const { signIn } = this.input.configuration
    if (!signIn) return
    if (secret === undefined || secret === '')
      throw new StudyError(
        'REQUEST_NOT_CONFIRMED',
        'The learner did not provide the sign-in password, so nothing was sent. The run stays ready.',
        undefined,
        undefined,
        undefined,
        { question: 'secret' },
      )
    const registered = this.registerTypedSecret(secret)
    let activeReady = ready
    if (registered) {
      this.registeringSignInSecret = true
      try {
        await registered
      } finally {
        this.registeringSignInSecret = false
      }
      // Re-check lifecycle and readiness after awaiting SecretWriteGate so a run stopped or paused meanwhile opens no timers or sockets.
      try {
        activeReady = this.assertReadyForRequest()
      } catch (error) {
        throw error instanceof StudyError ? withPhase(error, 'sign-in') : error
      }
      const refusal = this.core.requestRefusalNow()
      if (refusal)
        throw withPhase(new StudyError('RUN_NOT_READY', refusal), 'sign-in')
    }
    this.carried.clear()
    this.signInStartedMs = this.clock.now()
    this.signInView = { state: 'signing-in' }
    // Output is held before anything is learned, and the typed secret is masked before it is written.
    const exchange = this.openRequestWindow(key, activeReady, 'sign-in')
    const handle = this.startSender(
      exchange,
      this.senderInput(
        activeReady,
        {
          method: 'POST',
          path: signIn.path,
          contentType: 'application/json',
          body: buildSignInBody(signIn, secret),
        },
        'sign-in',
        exchange,
        {
          onSetCookie: (cookies) =>
            this.onAnswerCookies('sign-in', cookies, signIn.path, exchange),
          ...(signIn.token
            ? {
                onBody: (body, end) =>
                  this.onAnswerBody('sign-in', body, end, exchange),
              }
            : {}),
        },
      ),
      'sign-in',
    )
    handle.response.then(
      (response) => void this.onSignInResponse(response, exchange),
      (error: unknown) => void this.onRequestError(error, exchange),
    )
    await this.awaitWritten(exchange, handle, 'sign-in')
  }

  /**
   * Closes the debugger's attribution window of an exchange whose response promise rejected, before the run awaits the server's exit to word the failure.
   * Why it exists: {@link onRequestError} waits up to the exit settle time, and a declared line hit meanwhile would still read as the failed exchange's (a sign-in hit Codebook continues, or a request hit it captures); with the window closed it is held as a stop outside the request instead. A run with another request out, or one left, keeps its window, and the failed exchange counts no more. Called first by {@link onRequestError}, which every sender's rejection reaches.
   * @param exchange - The exchange the rejection belongs to.
   * @example this.closeAttributionWindowOfFailedExchange(exchange) // the exchange's window closes at once
   */
  private closeAttributionWindowOfFailedExchange(
    exchange: RequestExchange,
  ): void {
    exchange.become('broken')
    this.settleDebuggerWindow()
  }

  /** Whether an answer or a failure still belongs to a request of the run: it was not taken back, and it has no outcome yet. */
  private isUnderWay(exchange: RequestExchange): boolean {
    return this.exchanges.includes(exchange) && !hasOutcome(exchange)
  }

  /** Sets the debugger's window to what the requests that are out need: closed, or open between two requests. */
  private settleDebuggerWindow(): void {
    if (!this.keepsWindowOpen())
      this.core.debuggerSession?.setRequestWindow(false)
    else if (this.requestsOut().length === 0)
      this.core.debuggerSession?.setRequestWindow(true, {
        signIn: false,
        betweenRequests: true,
      })
  }

  /**
   * The headers of an answer arrived: the cookies they set, with every form of their values, join the mask set before the body is read, and only then may the held output be published.
   * The sign-in's own headers end no hold, because the answer of the declared request after it may rotate the session.
   * @param source - The sign-in, or the number of the request.
   * @param cookies - The raw `Set-Cookie` values.
   * @param path - The path of the request they answer.
   * @param exchange - Its exchange.
   * @returns Settles once the values are registered; `undefined` when there is nothing to wait for.
   */
  private onAnswerCookies(
    source: AnswerSource,
    cookies: readonly string[],
    path: string,
    exchange: RequestExchange,
  ): Promise<void> | undefined {
    if (!this.exchanges.includes(exchange)) return undefined
    return this.afterRegistering(
      this.carried.takeCookies(source, cookies, path),
      () => {
        if (!this.carried.isTokenSource(exchange.number))
          this.endAnsweredHold(exchange)
      },
    )
  }

  /**
   * The body of an answer that a later request takes something out of arrived: a token joins the mask set before anything of the body is shown, a plain value is kept.
   * @param source - The sign-in, or the number of the request.
   * @param body - The body, or its beginning.
   * @param end - Its status, and whether it was longer than Codebook reads.
   * @param exchange - The exchange it answers.
   * @returns Settles once the token is registered; `undefined` when there is nothing to wait for.
   */
  private onAnswerBody(
    source: AnswerSource,
    body: Buffer,
    end: AnswerEnd,
    exchange: RequestExchange,
  ): Promise<void> | undefined {
    if (!this.exchanges.includes(exchange)) return undefined
    return this.afterRegistering(
      { secrets: this.carried.takeBody(source, body, end), words: [] },
      () => this.endAnsweredHold(exchange),
    )
  }

  /** Registers values to mask, then goes on: at once when there are none to wait for. Word-like ones stay with this run ({@link LearnedValues}). */
  private afterRegistering(
    { secrets, words }: LearnedValues,
    proceed: () => void,
  ): Promise<void> | undefined {
    this.addLocalSecrets(words)
    const registered = this.registerSecrets(secrets)
    if (registered) return registered.then(proceed)
    proceed()
    return undefined
  }

  /** Publishes what was held for a declared request's answer, now that its values are masked; a sign-in's answer publishes nothing. */
  private endAnsweredHold(exchange: RequestExchange): void {
    if (exchange.phase === 'request' && this.exchanges.includes(exchange))
      this.endOutputHold(exchange, 'release')
  }

  /** The sign-in response arrived: the debugger's attribution window closes, then a session sends the declared request with its cookie, anything else ends the request. */
  private async onSignInResponse(
    response: NodeServerResponse,
    exchange: RequestExchange,
  ): Promise<void> {
    if (!this.isUnderWay(exchange)) return
    if (this.core.lifecycle !== 'live') return
    const { signIn } = this.input.configuration
    if (!signIn) return
    // The sign-in exchange is over: its attribution window closes now, so a declared stop hit while the declared request connects and verifies its peer is no hit of that request. The declared request opens the window again in {@link beforeRequestWrite}.
    this.core.debuggerSession?.setRequestWindow(false)
    const problem = signInProblemOf(
      response.status,
      this.carried.missingSession(),
    )
    if (problem) {
      // No declared request follows, so nothing more can rotate the session: the held output is published masked.
      this.endOutputHold(exchange, 'release')
      this.signInView = { state: 'failed', status: response.status }
      const unsent =
        this.declaredRequests.length === 1
          ? 'the declared request was not sent'
          : 'no request of this run was sent'
      this.history?.signIn(this.elapsedSinceLaunchMs(), {
        path: signIn.path,
        status: response.status,
        outcome: 'failed',
        code: 'NODE_SERVER_SIGN_IN_FAILED',
        durationMs: response.elapsedMs,
      })
      this.finishFailure(
        exchange,
        'NODE_SERVER_SIGN_IN_FAILED',
        `The sign-in to ${signIn.path} ${problem.words}, so ${unsent}.`,
        { status: response.status, reason: problem.reason },
      )
      return
    }
    this.signInView = { state: 'signed-in', status: response.status }
    this.history?.signIn(this.elapsedSinceLaunchMs(), {
      path: signIn.path,
      status: response.status,
      outcome: 'signed-in',
      durationMs: response.elapsedMs,
    })
    exchange.prepareDeclared()
    this.notify()
    await this.sendDeclaredAfterSignIn(exchange)
  }

  /** Sends the first declared request with the session; every failure from here on ends the request (D14), and nothing is awaited by the receipt. */
  private async sendDeclaredAfterSignIn(
    exchange: RequestExchange,
  ): Promise<void> {
    const server = this.core.launched
    if (!this.exchanges.includes(exchange)) return
    if (!this.address || !server) {
      // The server or its address is gone before the declared request could open: the request ends here with no history request (none was opened), so the seal keeps the run's real cause.
      this.finishFailure(
        exchange,
        'REQUEST_FAILED',
        'The server was gone before the declared request could be sent.',
        { phase: 'request' },
      )
      return
    }
    const { host, port } = this.address
    const outgoing = this.outgoingRequest(exchange.number)
    this.openDeclaredRequest(exchange, outgoing)
    this.notify()
    // The sign-in already ran: a stop withdrawn meanwhile ends the declared request before its bytes.
    const refusal = this.core.requestRefusalNow()
    if (refusal) {
      this.failRequest(
        exchange,
        'REQUEST_FAILED',
        refusalSentenceAfterSignIn('RUN_NOT_READY', refusal),
      )
      return
    }
    let handle: ReturnType<NodeServerRunDependencies['sendRequest']>
    try {
      handle = this.dependencies.sendRequest(
        this.declaredSenderInput({ host, port, server }, outgoing, exchange),
      )
      exchange.follow(handle.responseSoFar)
    } catch (error) {
      this.failRequest(
        exchange,
        'REQUEST_FAILED',
        `The request could not be started: ${sanitizeRunCause(error, this.input.workspace)}`,
      )
      return
    }
    handle.response.then(
      (response) => this.onResponse(response, exchange),
      (error: unknown) => void this.onRequestError(error, exchange),
    )
    // The response promise rejects with the same error and ends the request.
    await handle.written.catch(() => undefined)
  }

  /**
   * Opens the window of the next declared request before any byte is written: the state reads `request-in-flight` and its limits run.
   * @param key - The action key.
   * @param ready - The server and endpoint ({@link OwnedNodeServerRun.assertReadyForRequest}).
   * @param opens - The request with what it takes from earlier answers, or `sign-in` when its attempt begins with the sign-in: the history then opens the declared request after the sign-in entry.
   * @returns The request's exchange.
   */
  private openRequestWindow(
    key: string,
    ready: ReadyForRequest,
    opens: OutgoingRequest | 'sign-in',
  ): RequestExchange {
    const number = this.exchanges.length + 1
    const { request, shownPath } =
      opens === 'sign-in' ? this.carried.declaredRequest(number) : opens
    const exchange: RequestExchange = new RequestExchange(
      number,
      this.sentRequestOf(key, ready, request, shownPath),
      this.clock,
      {
        onTimeOut: (limit) => this.timeOutRequest(exchange, limit),
        onStillOpen: () => this.showOpenResponse(exchange),
      },
      opens === 'sign-in' ? 'sign-in' : 'request',
    )
    // A pause that holds the running time now holds the new request's too.
    for (let hold = 0; hold < this.holds; hold += 1) exchange.hold()
    this.exchanges.push(exchange)
    exchange.start()
    // The debugger's attribution window opens later, in {@link beforeRequestWrite}, when the first byte is about to be written.
    if (opens === 'sign-in') this.awaitAnswer(exchange)
    else this.openDeclaredRequest(exchange, opens)
    this.notify()
    return exchange
  }

  /** Describes a request as the run resource and the journal show it once it goes out, so a token in its query is masked here once. */
  private sentRequestOf(
    key: string,
    { host, port }: ReadyForRequest,
    request: NodeServerRequestDeclaration,
    shownPath: string,
  ): NodeServerSentRequest {
    return {
      key,
      method: request.method,
      path: maskSecretQueryValues(shownPath),
      bodyBytes: Buffer.byteLength(request.body ?? ''),
      ...(request.headers ? { headers: request.headers } : {}),
      address: host === '::1' ? `[::1]:${port}` : `${host}:${port}`,
      sentAtMs: this.core.launched?.elapsedMs() ?? 0,
    }
  }

  /**
   * Opens the declared request itself in the run resource and in the history, with what it carries.
   * @param exchange - Its exchange.
   * @param outgoing - The request with what it takes from earlier answers; named only in a run whose saved format has the words.
   */
  private openDeclaredRequest(
    exchange: RequestExchange,
    { request, shownPath, carried, carriedValues }: OutgoingRequest,
  ): void {
    const { sent } = exchange
    exchange.isDeclaredOpen = true
    if (carried.length > 0 && this.showsWhatGoesOut())
      sent.carried = [...carried]
    if (carriedValues.length > 0) sent.carriedValues = carriedValues
    this.history?.openRequest(this.elapsedSinceLaunchMs(), {
      method: request.method,
      path: shownPath,
      bodyBytes: sent.bodyBytes,
      requestNumber: exchange.number,
      ...(sent.carried ? { carried: sent.carried } : {}),
      ...(sent.carriedValues ? { carriedValues: sent.carriedValues } : {}),
    })
  }

  /** Milliseconds since the launch, the one clock every entry of the history carries; the seal reads it for the end entry's time. It stops moving once the run's end is known (a stop admitted, or the failure that ends the run). */
  elapsedSinceLaunchMs(): number {
    return this.core.elapsedSinceLaunchMs()
  }

  /** Journals the request as its bytes are handed to the socket, after the last check that may refuse it: a refused request never reads as sent, and a stop it reaches never stands before its mark. */
  private recordSentRequest(exchange: RequestExchange): void {
    if (!this.exchanges.includes(exchange)) return
    const sent = this.shownRequest(exchange)
    this.history?.markRequestSent(this.elapsedSinceLaunchMs(), exchange.number)
    // Masked already: a second mask of the whole entry would reach the declared path.
    this.input.record('node-server.request', {
      ...this.eventNumberOf(exchange),
      method: sent.method,
      path: sent.path,
      ...(sent.carried ? { carried: sent.carried } : {}),
      ...(sent.carriedValues ? { carriedValues: sent.carriedValues } : {}),
      bodyBytes: sent.bodyBytes,
      address: sent.address,
    })
  }

  /** The request's number for an event of a run with several requests; nothing for a run with one. */
  private eventNumberOf(exchange: RequestExchange): { requestNumber?: number } {
    return this.declaredRequests.length === 1 || exchange.phase === 'sign-in'
      ? {}
      : { requestNumber: exchange.number }
  }

  /** Takes the window back when the request was refused before its bytes were written. */
  private closeRequestWindow(
    exchange: RequestExchange,
    code = 'REQUEST_NOT_SENT',
  ): void {
    const index = this.exchanges.indexOf(exchange)
    if (index < 0) return
    // Nothing could have reached the server.
    this.endOutputHold(exchange, 'release')
    if (exchange.phase === 'sign-in') {
      // The sign-in sent nothing: the history opened no request, and the run reads ready again.
      this.signInView = { state: 'none' }
    } else {
      this.history?.withdrawRequest(
        this.elapsedSinceLaunchMs(),
        code,
        exchange.number,
      )
    }
    exchange.become('withdrawn')
    this.exchanges.splice(index, 1)
    exchange.stopLimits()
    // Requests sent before it keep the window they had.
    if (this.exchanges.length === 0)
      this.core.requireDebugger().setRequestWindow(false)
    else this.settleDebuggerWindow()
    this.notify()
  }

  /**
   * Rechecks the declared stops and opens the debugger's request-attribution window, synchronously, right before a sender writes its first byte.
   *
   * Why it exists: the sender awaits a process lookup between connecting and writing, and a stop withdrawn during it would otherwise let a mutating request go out unobserved; a pause that arrives before the bytes are written is no effect of the request, so the attribution window must not open earlier.
   * When it runs: passed to every sender as `beforeWrite` ({@link senderInput}); the sign-in request and the declared request after it included.
   * A pause classified while the peer was being verified (the learner's, or a declared stop outside the request) refuses the write too: Codebook never writes a request while a pause is held.
   * With several requests an earlier one may have reached a declared stop meanwhile: the server stands still, so that refuses the write as well.
   * From here on the attempt counts as written: a stop that arrives later may be its work, one that arrived before cannot.
   * @param exchange - The attempt whose first byte follows, the sign-in's or the declared request's.
   * @throws `LEARNER_PAUSED` ({@link NodeProcessRun.assertNoHeldPause}) while a pause is held, or `RUN_NOT_READY` at a declared stop ({@link NodeProcessRun.assertNoDeclaredPause}) or with the refusal sentence ({@link NodeProcessRun.requestRefusalNow}); the sender then writes nothing, and the request paths take the window back as for any refusal before a byte.
   * @example this.beforeRequestWrite(exchange) // throws StudyError('LEARNER_PAUSED', 'The learner paused the server; Codebook never resumes it. …')
   */
  private beforeRequestWrite(exchange: RequestExchange): void {
    // A pause the learner holds, or asked for and has not reached yet, stops the write before any byte.
    this.core.assertNoLearnerPause()
    this.core.assertNoDeclaredPause()
    const refusal = this.core.requestRefusalNow()
    if (refusal) throw new StudyError('RUN_NOT_READY', refusal)
    exchange.become('written')
    // With a session every answer may rotate it; without one only an answer that a later request needs gives a value to mask.
    if (this.carried.mayTeach(exchange.number)) this.awaitAnswer(exchange)
    // A window that opens for the sign-in request is marked as such, so a stop the sign-in causes is told apart from the declared request's.
    this.core.requireDebugger().setRequestWindow(true, {
      signIn: this.signInView.state === 'signing-in',
    })
  }

  /** Reads which process the connected socket reaches and refuses unless it is the launched server. */
  private async verifyPeer(
    connection: { localPort: number; remotePort: number },
    server: OwnedNodeProcess,
    port: number,
  ): Promise<void> {
    const holders = await this.dependencies.readConnectionServerPid({
      clientPort: connection.localPort,
      serverPort: connection.remotePort,
    })
    if (holders.length === 0)
      throw new StudyError(
        'PORT_OWNER_UNKNOWN',
        `Codebook could not read which process answers on port ${port}, so it sent nothing.`,
      )
    // Exactly the launched server may hold the connection's server end; a socket it shares with another process does not pass.
    const others = holders.filter((pid) => pid !== server.pid)
    if (others.length > 0)
      throw new StudyError(
        'LISTENER_NOT_OWNED',
        `Process ${others.join(', ')} answers on port ${port}, not the server Codebook started alone (process ${server.pid}); nothing was sent.`,
      )
  }

  /** The response arrived: it is the request's outcome. */
  private onResponse(
    response: NodeServerResponse,
    exchange: RequestExchange,
  ): void {
    if (!this.isUnderWay(exchange)) return
    if (this.core.lifecycle !== 'live') return
    if (!exchange.become('ended')) return
    // A response whose headers reported no cookies callback still ends the hold (a no-op once released).
    this.endOutputHold(exchange, 'release')
    this.recordResponse(exchange, response)
    void this.endRequest(exchange)
  }

  /** Keeps a response as the request's outcome and tells the history and the journal. */
  private recordResponse(
    exchange: RequestExchange,
    answered: NodeServerResponse,
  ): void {
    const { heldMs } = exchange
    const heldNotice = this.longHoldNotice(exchange, answered.status)
    const response = {
      ...answered,
      ...(heldMs > 0 ? { heldMs } : {}),
      ...(heldNotice ? { heldNotice } : {}),
    }
    exchange.response = response
    // A stop that arrived inside the request is recorded before the response, however late its stack read ends.
    this.history?.response(
      this.elapsedSinceLaunchMs(),
      response,
      this.core.whenArrivedStopsAreRecorded(),
      exchange.number,
    )
    this.record('node-server.response', {
      ...this.eventNumberOf(exchange),
      status: response.status,
      contentType: response.contentType,
      body: response.body,
      bodyBytes: response.bodyBytes,
      readCut: response.readCut,
      ...(response.stillOpen ? { stillOpen: true } : {}),
      location: response.location,
      elapsedMs: response.elapsedMs,
      ...(heldMs > 0 ? { heldMs } : {}),
    })
  }

  /**
   * The response's headers arrived a while ago and it has not ended: the chat reads what has arrived, and the request stays open.
   * Why it exists: a stream (server-sent events, a long poll) never ends by itself, and waiting for its end hid the status the server had answered at once. Called by the exchange's settle limit.
   * @param exchange - The request.
   * @example this.showOpenResponse(exchange) // the run reads responded, and response.stillOpen is true
   */
  private showOpenResponse(exchange: RequestExchange): void {
    if (!this.isUnderWay(exchange) || this.core.lifecycle !== 'live') return
    const response = exchange.openResponse()
    // Without a reader of the open response, or with a body that cannot be shown, the end of the response is awaited as before.
    if (!response || exchange.isShownOpen) return
    exchange.isShownOpen = true
    this.record('node-server.response-open', {
      ...this.eventNumberOf(exchange),
      status: response.status,
      contentType: response.contentType,
      bodyBytes: response.bodyBytes,
      elapsedMs: response.elapsedMs,
    })
    this.notify()
  }

  /** The status and headers of a declared request's response arrived: the history records them now, and the response is reported as open if it does not end soon. */
  private onHead(exchange: RequestExchange, head: ResponseHead): void {
    if (this.core.lifecycle !== 'live') return
    exchange.noteHeaders(head.status)
    if (exchange.state === 'headers')
      this.history?.startResponse(
        this.elapsedSinceLaunchMs(),
        head,
        this.core.whenArrivedStopsAreRecorded(),
        exchange.number,
      )
  }

  /**
   * Gives a request without an outcome the one it has when the run ends: what arrived of a response that is still open, or the failure of a connection the server's exit broke.
   * Called for each request when a stop is admitted, before its connection ends. A plain request whose status nobody saw keeps no outcome, as in every version before.
   * @param exchange - The request.
   */
  private settleAtStop(exchange: RequestExchange): void {
    if (hasOutcome(exchange)) return
    // A server that exited sends nothing more: its stream broke, however late the socket says so.
    if (this.core.launched?.exited()) exchange.become('broken')
    const response = exchange.openResponse()
    if (response) this.recordResponse(exchange, response)
    const isBrokenAfterItsStatus =
      exchange.state === 'broken' && exchange.status !== undefined
    if (!isBrokenAfterItsStatus || !this.showsBrokenResponse(exchange)) return
    const { message, hold } = this.failureAfterHolds(
      exchange,
      brokenResponseSentence(exchange),
    )
    exchange.failure = { code: 'REQUEST_FAILED', message, ...hold }
    this.history?.failRequest(
      this.elapsedSinceLaunchMs(),
      'REQUEST_FAILED',
      message,
      this.core.whenArrivedStopsAreRecorded(),
      exchange.number,
      hold.heldMs,
    )
  }

  /**
   * Adds to a request's failure how long stops held the server while the request was out, and after a long hold what that means.
   * Called for each failure of a declared request. One that failed before its first byte was held by nothing.
   * @param exchange - The request.
   * @param sentence - What failed.
   * @returns The whole message, and the hold as the view shows it.
   */
  private failureAfterHolds(
    exchange: RequestExchange,
    sentence: string,
  ): { message: string; hold: { heldMs?: number } } {
    const { heldMs } = exchange
    const notice = this.longHoldNotice(exchange)
    return {
      message: notice ? `${sentence} ${notice}` : sentence,
      hold: heldMs > 0 ? { heldMs } : {},
    }
  }

  /** Whether a response that broke when the run ended is shown as a failure: one the learner saw open, or any in a run that shows each request. */
  private showsBrokenResponse(exchange: RequestExchange): boolean {
    return exchange.isShownOpen || this.showsWhatGoesOut()
  }

  /** The request failed: a reset is `REQUEST_FAILED` unless the server exited meanwhile, which is the run's failure. */
  private async onRequestError(
    error: unknown,
    exchange: RequestExchange,
  ): Promise<void> {
    if (!this.isUnderWay(exchange)) return
    if (this.core.lifecycle !== 'live') return
    // A request refused before its first byte is withdrawn by the caller that waits for the write; after a sign-in nobody waits, and the refusal ends the request below.
    if (isRefusalBeforeAnyByte(error) && !this.isAfterSignIn(exchange)) return
    // A failed exchange owns no stop from here on: its window closes now, not after the exit check below.
    this.closeAttributionWindowOfFailedExchange(exchange)
    const exit = await this.core.settledExit()
    if (exit && this.core.launched) {
      this.core.onServerExit(exit)
      return
    }
    if (!this.isUnderWay(exchange)) return
    // After the sign-in the declared request's own peer check may refuse: the sign-in already changed the server, so the request ends (D14).
    if (this.isAfterSignIn(exchange) && isRefusalBeforeAnyByte(error)) {
      // A stop withdrawn during the peer check refuses with `RUN_NOT_READY`, a pause the learner holds with `LEARNER_PAUSED`: the request ends as `REQUEST_FAILED` carrying the sentence, as the earlier refusal after the sign-in does.
      this.failRequest(
        exchange,
        error.code === 'LISTENER_NOT_OWNED' ||
          error.code === 'PORT_OWNER_UNKNOWN'
          ? error.code
          : 'REQUEST_FAILED',
        refusalSentenceAfterSignIn(
          error.code,
          error.message,
          this.core.pauseAwaitingStopSentence(),
        ),
      )
      return
    }
    this.failRequest(
      exchange,
      'REQUEST_FAILED',
      exchange.isShownOpen
        ? brokenResponseSentence(exchange)
        : `The connection failed before a response: ${sanitizeRunCause(error, this.input.workspace)}`,
    )
  }

  /** Whether a request follows the run's sign-in: the run sent it by itself, so no caller waits for its write. */
  private isAfterSignIn(exchange: RequestExchange): boolean {
    return (
      this.input.configuration.signIn !== undefined &&
      exchange.number === 1 &&
      exchange.phase === 'request'
    )
  }

  /**
   * The request ran past a limit; each limit names itself in the message. A request whose response is open did not fail: it stays open, and the run waits for no further stop of it.
   * @param exchange - The request.
   * @param limit - `running-time` for the 30 s of running time (paused time excluded), `wall-time` for the 15-minute backstop (paused time included).
   */
  private timeOutRequest(
    exchange: RequestExchange,
    limit: 'running-time' | 'wall-time',
  ): void {
    this.showOpenResponse(exchange)
    if (exchange.isShownOpen) {
      exchange.isOvertime = true
      void this.endWindowWhenDone()
      return
    }
    this.failRequest(
      exchange,
      'REQUEST_TIMEOUT',
      limit === 'running-time'
        ? `The server did not answer within ${NODE_SERVER_REQUEST_TIMEOUT_MS / 1_000} s of running time.`
        : `The server did not answer within ${NODE_SERVER_REQUEST_WALL_LIMIT_MS / MS_PER_MINUTE} minutes of waiting, however long it was paused.`,
    )
  }

  /**
   * Ends the request with a failure that is its outcome, not the run's (D1). For a run with sign-in the failure names its phase, and a failure before the sign-in response is the sign-in's own history entry.
   * @param exchange - The request.
   * @param code - The failure's code.
   * @param message - The failure's sentence; the run's secret values are masked in it.
   */
  private failRequest(
    exchange: RequestExchange,
    code: RequestFailureCode,
    message: string,
  ): void {
    if (!this.isUnderWay(exchange) || this.core.lifecycle !== 'live') return
    const { message: told, hold } = this.failureAfterHolds(exchange, message)
    const text = this.maskText(told)
    const { signIn } = this.input.configuration
    const { phase } = exchange
    // The exchange ended without the answer its output waited for (a no-op once released).
    this.endOutputHold(exchange, this.outputWithoutAnswer)
    if (signIn && phase === 'sign-in') {
      this.signInView = { state: 'failed' }
      this.history?.signIn(this.elapsedSinceLaunchMs(), {
        path: signIn.path,
        status: null,
        outcome: 'failed',
        code,
        durationMs: Math.max(
          0,
          Math.round(this.clock.now() - this.signInStartedMs),
        ),
      })
    } else {
      this.history?.failRequest(
        this.elapsedSinceLaunchMs(),
        code,
        text,
        this.core.whenArrivedStopsAreRecorded(),
        exchange.number,
        hold.heldMs,
      )
    }
    this.finishFailure(
      exchange,
      code,
      text,
      signIn ? { phase } : undefined,
      hold,
    )
  }

  /** Keeps the failure as the request's outcome, journals it and ends the request's window. */
  private finishFailure(
    exchange: RequestExchange,
    code: RequestFailureCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
    hold: { heldMs?: number } = {},
  ): void {
    exchange.become('broken')
    exchange.failure = {
      code,
      message,
      ...hold,
      ...(details ? { details } : {}),
    }
    this.record('node-server.failure', {
      ...this.eventNumberOf(exchange),
      code,
      cause: message,
      ...(details ? { details } : {}),
    })
    exchange.abort.abort(new Error(code))
    void this.endRequest(exchange)
  }

  /** The request ended: once no other one is out or left, its window closes and every owned breakpoint is retired. */
  private endRequest(exchange: RequestExchange): Promise<void> {
    exchange.stopLimits()
    this.releaseHistoryOnceKnown()
    return this.endWindowWhenDone()
  }

  /** Closes the debugger's window and retires every owned breakpoint when the run waits for no further stop: every declared request was sent, and each ended or ran past its time while its response stays open. */
  private async endWindowWhenDone(): Promise<void> {
    const wasOver = this.isWindowOver
    this.settleDebuggerWindow()
    if (this.keepsWindowOpen() || wasOver) {
      this.notify()
      return
    }
    this.isWindowOver = true
    this.notify()
    try {
      await this.core.debuggerSession?.retireStops(this.core.signal)
    } catch (error) {
      if (this.core.lifecycle === 'live')
        this.core.failRun(
          stepFailedError(
            'retiring the declared stops',
            error,
            this.input.workspace,
          ),
        )
    }
  }

  // ---------------------------------------------------------------- stop

  /** Opens a best-effort left-column editor terminal for masked live server output; never fails the run on refusal. */
  private openOutputTerminal(signal?: AbortSignal): Promise<void> {
    return this.outputTerminal.open({
      kind: 'Server',
      runId: this.id,
      editor: this.input.outputTerminalEditor,
      preparePlace: this.input.prepareOutputTerminalPlace,
      signal,
      releaseBound: {
        clock: this.clock,
        timeoutMs: NODE_SERVER_STOP_DEADLINE_MS,
      },
      privateRoots: this.core.privateRoots(),
      record: (type, detail) => this.record(type, detail),
    })
  }

  /** Remaining milliseconds of {@link NODE_SERVER_STOP_DEADLINE_MS} from `startedAtMs`, clamped at `0`. */
  private remainingStopBudgetMs(startedAtMs: number): number {
    return Math.max(
      0,
      NODE_SERVER_STOP_DEADLINE_MS - (this.clock.now() - startedAtMs),
    )
  }

  /** Closes the run's output terminal within the remaining stop budget, retrying on repeat `stop()` if native `terminal.dispose()` threw earlier. */
  private async closeOutputTerminalBounded(startedAtMs: number): Promise<void> {
    if (this.outputTerminal.hasPendingClose())
      this.stopTerminalClose = undefined
    this.stopTerminalClose ??= this.outputTerminal.close({
      clock: this.clock,
      timeoutMs: this.remainingStopBudgetMs(startedAtMs),
    })
    await this.stopTerminalClose
    if (this.outputTerminal.hasPendingClose())
      this.stopTerminalClose = undefined
  }

  async stop(): Promise<void> {
    const startedAtMs = this.clock.now()
    this.stopRequested = true
    await this.core.stop()
    // Share one bounded close wait across repeat stops after `core.stop()` succeeds, retrying if native disposal threw.
    await this.closeOutputTerminalBounded(startedAtMs)
  }

  /** Reports a process that holds the declared port after the owned cleanup, apart from the stop's outcome. */
  private async reportForeignListener(): Promise<void> {
    const occupant = await this.dependencies
      .findPortOccupant(this.input.configuration.port)
      .catch(() => undefined)
    if (occupant)
      this.record('node-server.port-held-by-other', {
        port: this.input.configuration.port,
        pid: occupant.pid,
        command: occupant.command,
      })
  }
}

/**
 * Creates the run of one node-server declaration, to be prepared, sent a request, continued and stopped by the service.
 * Called by the environment's `createNodeServerRun` hook, which supplies the product's dependencies ({@link createProductNodeServerRunDependencies}); tests supply fakes.
 * @param input - The repository, the strictly parsed declaration, the event journal, the cited sources, the run id and the dependencies.
 * @returns The run, in state `preparing`; nothing is spawned until `prepare()` is called.
 * @example
 * const run = createOwnedNodeServerRun({ workspace, configuration, record, citedSources, runId, dependencies })
 * await run.prepare() // => resolves when run.view().state is 'ready'
 */
export function createOwnedNodeServerRun(
  input: NodeServerRunInput,
): NodeServerRuntime {
  return new OwnedNodeServerRun(input)
}
