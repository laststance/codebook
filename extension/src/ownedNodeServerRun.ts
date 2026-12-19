import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  MS_PER_MINUTE,
  NODE_SERVER_DEBUGGER_DISCONNECT_NOTICE,
  NODE_SERVER_PAUSE_BEING_READ_TEXT,
  NODE_SERVER_READY_TIMEOUT_MS,
  NODE_SERVER_REQUEST_TIMEOUT_MS,
  NODE_SERVER_REQUEST_WALL_LIMIT_MS,
  NODE_SERVER_STOP_DEADLINE_MS,
} from './constants'
import { StudyError } from './errors'
import {
  NodeProcessRun,
  type NodeProcessRunDependencies,
  type NodeProcessSnapshot,
  type OwnedNodeProcess,
} from './nodeProcessRun'
import type { NodeServerConfiguration } from './nodeServerConfigSchemas'
import type { NodeServerHistorySink } from './nodeServerHistorySink'
import type {
  OutputTerminalEditor,
  OutputTerminalPlacement,
} from './nodeTestOutputTerminal'
import type {
  NodeServerResponse,
  NodeServerRuntime,
  NodeServerSentRequest,
  NodeServerSignInView,
  NodeServerState,
  NodeServerView,
} from './runtime'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import {
  applySetCookies,
  cookieHeaderOf,
  type SessionCookies,
} from './utils/applySetCookies'
import { buildSignInBody } from './utils/buildSignInBody'
import type {
  KnownValueMask,
  ProcessOutputEvent,
} from './utils/captureProcessOutput'
import type { CodebookRequestRole } from './utils/codebookRequestHeaderValue'
import { cookieMaskValues } from './utils/cookieMaskValues'
import {
  sanitizeRunCause,
  serverExitedError,
  serverNotListeningError,
  stepFailedError,
} from './utils/describeNodeServerRunFailure'
import { expandLearnerSecretForms } from './utils/expandLearnerSecretForms'
import type { PortOccupant } from './utils/findPortOccupant'
import { maskLearnerSecretData } from './utils/maskLearnerSecretData'
import { maskRunSecrets } from './utils/maskRunSecrets'
import { createNodeRunHistoryHooks } from './utils/nodeRunHistoryHooks'
import { ProcessOutputTerminalSlot } from './utils/openRunOutputTerminal'
import {
  beginReleaseOfOwnedDevelopmentPort,
  claimOwnedDevelopmentPort,
  releaseOwnedDevelopmentPort,
  type OwnedDevelopmentPortClaim,
} from './utils/ownedDevelopmentPorts'
import type { resolveNodeServerLaunch } from './utils/resolveNodeServerLaunch'
import type { resolveNodeServerStops } from './utils/resolveNodeServerStops'
import { RunChangeListeners } from './utils/RunChangeListeners'
import { RunningTimeLimit, type RunClock } from './utils/runningTimeLimit'
import { hidePrivateRoots } from './utils/sanitizeCause'
import type { CauseRoots } from './utils/sanitizeCause'
import type { DeclaredRequestInput } from './utils/sendDeclaredRequest'
import { signInOutcomeOf } from './utils/signInOutcomeOf'

/** The expanded masking forms of a run's secrets and the length of the longest. */
type MaskCache = { forms: ReadonlySet<string>; longestChars: number }

/** The server and the loopback endpoint a request that passed the run's state checks goes to. */
type ReadyForRequest = {
  host: '127.0.0.1' | '::1'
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

/** The loopback endpoint readiness selected. */
type ServerAddress = { host: '127.0.0.1' | '::1'; port: number }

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
  }): Promise<{ host: '127.0.0.1' | '::1'; bothAccept: boolean } | undefined>
  verifyListener(input: {
    port: number
    selectedHost: '127.0.0.1' | '::1'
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
  /** Sends one of the run's requests as {@link sendDeclaredRequest} does; every request the run sends names its role, sent as `x-codebook-request` so the server's request context tells the sign-in's work from the declared request's. */
  sendRequest(
    input: DeclaredRequestInput & { requestRole: CodebookRequestRole },
  ): { written: Promise<void>; response: Promise<NodeServerResponse> }
}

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
  runId: string
  /** Where the run reports what a saved server replay records; absent when no history started. It is told synchronously and never awaited, and nothing it does reaches the run. */
  history?: NodeServerHistorySink
  /** The private roots the service hides everywhere (storage, learning directory, workspace, home), frozen for this run: used for the server's output and the response body, so both read the same placeholders as the history, which hides with the same snapshot; absent in tests, where the workspace and the home directory are used. */
  privateRoots?: CauseRoots
  /** Awaits exclusive secret registration on {@link StudyService}'s {@link SecretWriteGate} before secrets enter the run's output or requests. */
  registerLearnerSecrets?: (values: Iterable<string>) => Promise<number>
  /** Optional editor presentation hook reserving the left editor column for live masked server output. */
  prepareOutputTerminalPlace?: (
    signal?: AbortSignal,
  ) => Promise<OutputTerminalPlacement>
  /** Native editor API paired with {@link prepareOutputTerminalPlace}; omitted in plain-Node tests. */
  outputTerminalEditor?: OutputTerminalEditor
  dependencies: NodeServerRunDependencies
}

/**
 * The node-server run the service drives (Issue #139 tasks 9–10): it launches the repository's server under the debugger, arms the declared stops, sends the declared request once, captures its hits and stops the server.
 * Its state is derived from what happened (lifecycle, held pauses, current pause, request outcome), so a state "returns to what it was" when a held pause is continued.
 * The process, its pauses and its stop belong to the composition core ({@link NodeProcessRun}); this class keeps the declared port, readiness, listener verification and the request.
 */
class OwnedNodeServerRun implements NodeServerRuntime {
  readonly id: string
  private readonly listeners = new RunChangeListeners()
  private readonly clock: RunClock
  private readonly readiness: RunningTimeLimit
  private readonly requestLimit: RunningTimeLimit
  private readonly core: NodeProcessRun
  private portClaim?: OwnedDevelopmentPortClaim
  private address?: ServerAddress
  // The declared request.
  private request?: NodeServerSentRequest
  private requestAbort = new AbortController()
  private requestToken = 0
  private registeringSignInSecret = false
  private requestEnded = false
  private cancelWall?: () => void
  private response?: NodeServerResponse
  private requestFailure?: NodeServerView['requestFailure']
  // The optional sign-in (a run without `signIn` never touches any of these).
  /** The learner's typed secret and session cookie forms applied immediately to this run's local sinks (stdout/stderr, events, stop captures) before `SecretWriteGate` settles. */
  private readonly localSecrets = new Set<string>()
  /** The subset of {@link OwnedNodeServerRun.localSecrets} already registered on {@link SecretWriteGate}, exposed window-wide through {@link learnerSecrets} only once `secretEpoch` has advanced. */
  private readonly publishedSecrets = new Set<string>()
  /** The expanded masking forms of {@link OwnedNodeServerRun.localSecrets}, rebuilt only when the set changes. */
  private maskCache?: MaskCache
  private signInView: NodeServerSignInView = { state: 'none' }
  /** True from the moment the sign-in window opens until the DECLARED response's headers (or the end of the exchange) settle what the output may show: a rotated session value may be printed before those headers. */
  private awaitingSignInHeaders = false
  /** Which of the two requests is under way: the sign-in, then the declared request. */
  private requestPhase: 'sign-in' | 'request' = 'request'
  private cookies?: SessionCookies
  private signInStartedMs = 0
  /** True once a signed-in sign-in opened the declared request's window; until then the sign-in alone describes what was sent. */
  private declaredRequestOpened = false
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
    this.requestLimit = new RunningTimeLimit(
      NODE_SERVER_REQUEST_TIMEOUT_MS,
      this.clock,
      () => this.timeOutRequest('running-time'),
    )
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
      // Only a run with sign-in holds secret values to mask in its output and stop captures.
      ...(input.configuration.signIn
        ? {
            knownValues: this.knownValues(),
            maskKnownText: (text: string) => this.maskText(text),
          }
        : {}),
      hooks: {
        inWindow: () => this.inRequestWindow(),
        inSignIn: () => this.signInView.state === 'signing-in',
        holdLimits: () => {
          this.readiness.hold()
          this.requestLimit.hold()
        },
        releaseLimits: () => {
          this.readiness.release()
          this.requestLimit.release()
        },
        onStopAdmitted: () => this.cancelRequestAndTimers(),
        onProcessOutput: (event) => this.onServerOutput(event),
        ...createNodeRunHistoryHooks(input.history),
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
    return this.input.configuration.signIn ? this.publishedSecrets : undefined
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

  /** Adds values to this run's local masking set; the masking forms are rebuilt only when the set grew. */
  private addLocalSecrets(values: readonly string[]): void {
    const before = this.localSecrets.size
    for (const value of values) if (value !== '') this.localSecrets.add(value)
    if (this.localSecrets.size !== before) this.maskCache = undefined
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
    if (this.localSecrets.size === 0) return text
    return maskRunSecrets(text, this.maskForms().forms)
  }

  /** The mask the launcher applies to the server's output; every member is read at call time because the set grows during the sign-in. */
  private knownValues(): KnownValueMask {
    return {
      mask: (text) => this.maskText(text),
      holdback: () =>
        this.awaitingSignInHeaders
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
   * Ends the hold on the server's output once the sign-in exchange (the sign-in and the declared request) settled what it may show.
   * @param output - `release` publishes the held output under the mask (the declared response's headers gave the last cookies, the sign-in failed with a response, or no byte was sent); `drop` discards it (the exchange ended without those headers, so a session value may be in it).
   */
  private endOutputHold(output: 'release' | 'drop'): void {
    if (!this.awaitingSignInHeaders) return
    this.awaitingSignInHeaders = false
    const server = this.core.launched
    if (output === 'release') server?.releaseHeldOutput?.()
    else server?.dropHeldOutput?.()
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
   * Derives the state from what happened, in the order a reader needs: the end of the run first, then a held pause, a declared-stop pause, the request's outcome, the request in flight, readiness.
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
    if (this.requestFailure) return 'request-failed'
    if (this.response) return 'responded'
    if (this.request) return 'request-in-flight'
    return snapshot.prepared ? 'ready' : 'preparing'
  }

  view(): NodeServerView {
    const snapshot = this.core.snapshot()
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
      stopsReached: snapshot.stopsReached,
      pauseGeneration: snapshot.pauseGeneration,
      pause: snapshot.pause,
      heldPause: snapshot.heldPause,
      // With sign-in the declared request is described only once its window opened after the sign-in.
      request:
        this.request &&
        (!this.input.configuration.signIn || this.declaredRequestOpened)
          ? { ...this.request }
          : undefined,
      response: this.response,
      requestFailure: this.requestFailure && { ...this.requestFailure },
      captures: snapshot.captures,
      captureBudgetExhausted: snapshot.captureBudgetExhausted,
      runFailure: snapshot.runFailure,
      failedStops: snapshot.failedStops,
    }
  }

  // ---------------------------------------------------------------- preparation

  async prepare(): Promise<void> {
    const { workspace, configuration } = this.input
    try {
      await this.core.prepare({
        resolveStops: () =>
          this.dependencies.resolveStops(workspace, configuration),
        resolveLaunch: () =>
          this.dependencies.resolveLaunch(workspace, configuration),
        beforeLaunch: async (signal) => {
          await this.openOutputTerminal(signal)
          signal.throwIfAborted()
          await this.dependencies.assertPortFree({
            port: configuration.port,
            signal,
          })
          signal.throwIfAborted()
        },
        // The server's port is claimed from the launch on.
        afterLaunch: () => {
          this.portClaim = claimOwnedDevelopmentPort(configuration.port)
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
    if (this.inRequestWindow())
      this.core.debuggerSession?.setRequestWindow(false)
    // A request still checking its connection writes nothing once the stop is admitted.
    this.requestAbort.abort(
      new StudyError(
        'RUN_NOT_READY',
        'The run was stopped before its request was written, so nothing was sent.',
      ),
    )
    this.readiness.stop()
    this.requestLimit.stop()
    this.cancelWall?.()
    // A stop (or the server's exit, which stops the run) during the sign-in hold ends the exchange without headers: the held output is dropped and journaled.
    this.endOutputHold('drop')
  }

  /**
   * Journals one chunk of the server's output. Node's own notice on stderr that only the attached debugger keeps a finished program alive lets the run's debugger go, so the exit follows and is reported as one.
   * The notice must be a line of stderr by itself, outside the request, and the process must listen on nothing but its inspector: output an application logs (stdout, a request's body, a database value) never counts.
   * @param event - The stamped chunk.
   */
  private async onServerOutput(event: ProcessOutputEvent): Promise<void> {
    if (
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
      await this.core.releaseFinishedServer()
    // The launcher's mask already hid the run's secrets; masking again here keeps a launcher without one from leaking into the history or live terminal.
    const text = this.maskText(event.text)
    this.outputTerminal.writeText(text)
    this.input.history?.output(event.elapsedMs, event.channel, text)
    this.record('node-server.output', {
      sequence: event.sequence,
      elapsedMs: event.elapsedMs,
      channel: event.channel,
      text,
    })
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
  ): Promise<{ host: '127.0.0.1' | '::1'; bothAccept: boolean }> {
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

  /** Whether the declared request is under way: sent, and not answered or failed yet. */
  private inRequestWindow(): boolean {
    return this.request !== undefined && !this.requestEnded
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
    if (signIn) return this.sendSignInRequest(key, ready, options?.secret)
    const { host, port } = ready
    const declared = this.input.configuration.request
    const token = ++this.requestToken
    this.openRequestWindow(key, host, port, declared)
    const handle = this.startSender(
      token,
      this.senderInput(ready, declared, 'declared'),
    )
    handle.response.then(
      (response) => this.onResponse(response, token),
      (error: unknown) => void this.onRequestError(error, token),
    )
    await this.awaitWritten(token, handle, () => this.recordSentRequest(token))
  }

  /**
   * Builds what every sender of the run is given: the endpoint, the request, the run id and the request's role, the owned-peer check, the abort signal and the body sanitizer.
   * @param ready - The server and endpoint.
   * @param request - The request to send.
   * @param requestRole - `sign-in` for the sign-in request, `declared` for the declared request ({@link CodebookRequestRole}).
   * @param extra - A body sanitizer other than the private-root one, the `Cookie` header value, or the `Set-Cookie` observer.
   * @returns The sender's input; the optional members are present only when given.
   */
  private senderInput(
    ready: ReadyForRequest,
    request: NodeServerConfiguration['request'],
    requestRole: CodebookRequestRole,
    extra: Pick<
      Parameters<NodeServerRunDependencies['sendRequest']>[0],
      'sanitize' | 'cookie' | 'onSetCookie'
    > = {},
  ): Parameters<NodeServerRunDependencies['sendRequest']>[0] {
    const { host, port, server } = ready
    const { sanitize, ...rest } = extra
    return {
      host,
      port,
      request,
      runId: this.input.runId,
      requestRole,
      verifyPeer: (connection): Promise<void> =>
        this.verifyPeer(connection, server, port),
      beforeWrite: (): void => this.beforeRequestWrite(),
      signal: this.requestAbort.signal,
      // The body is the server's own text: only private roots are hidden, its spacing and lines stay.
      sanitize:
        sanitize ??
        ((text) => hidePrivateRoots(text, this.core.privateRoots())),
      ...rest,
    }
  }

  /**
   * Starts a sender; one that cannot start takes the request window back, so the request may be tried again.
   * @param token - The request's token.
   * @param input - What the sender is given.
   * @param phase - `sign-in` names the phase in a refusal.
   * @returns The sender's two promises.
   * @throws The sender's refusal, or `REQUEST_FAILED` when it threw something else.
   */
  private startSender(
    token: number,
    input: Parameters<NodeServerRunDependencies['sendRequest']>[0],
    phase?: 'sign-in',
  ): ReturnType<NodeServerRunDependencies['sendRequest']> {
    try {
      return this.dependencies.sendRequest(input)
    } catch (error) {
      this.closeRequestWindow(
        token,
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
   * @param token - The request's token.
   * @param handle - The sender's promises.
   * @param onWritten - Called once the bytes are written.
   * @param phase - `sign-in` names the phase in a refusal.
   * @throws A refusal before any byte (a listener that is not the server, a stop admitted first, or `LEARNER_PAUSED` while the learner holds a pause): the window is taken back and nothing was sent. Any other failure is reported by the response promise, which rejects with it too.
   */
  private async awaitWritten(
    token: number,
    handle: ReturnType<NodeServerRunDependencies['sendRequest']>,
    onWritten?: () => void,
    phase?: 'sign-in',
  ): Promise<void> {
    try {
      await handle.written
      onWritten?.()
    } catch (error) {
      if (isRefusalBeforeAnyByte(error)) {
        this.closeRequestWindow(token, error.code)
        throw phase ? withPhase(error, phase) : error
      }
    }
  }

  /**
   * Refuses a request the run's state does not admit.
   * @returns The server and the loopback endpoint the request goes to.
   * @throws A held pause's refusal, `REQUEST_ALREADY_SENT` and `RUN_NOT_READY`.
   */
  private assertReadyForRequest(): ReadyForRequest {
    this.core.assertNoLearnerPause()
    if (this.request || this.registeringSignInSecret)
      throw new StudyError(
        'REQUEST_ALREADY_SENT',
        'This run already sent its request; read the run for its outcome.',
      )
    const server = this.core.launched
    if (
      this.currentState(this.core.snapshot()) !== 'ready' ||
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
   * Sends the sign-in request that precedes the declared request; resolves once its bytes are written (the receipt of D10). The declared request follows by itself after a sign-in response that keeps a session cookie.
   * The secret joins the run's mask set before the first byte, and the server's output is held from now until the DECLARED request's response headers say which cookie values to mask (a rotated session is printed before them); output of an exchange that ends without those headers is dropped and journaled as `node-server.output-withheld`.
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
    const registered = this.registerSecrets([secret])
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
    const { host, port } = activeReady
    const declared = this.input.configuration.request
    const token = ++this.requestToken
    // Output is held before anything is learned, and the typed secret is masked before it is written.
    this.awaitingSignInHeaders = true
    this.requestPhase = 'sign-in'
    this.cookies = undefined
    this.declaredRequestOpened = false
    this.signInStartedMs = this.clock.now()
    this.signInView = { state: 'signing-in' }
    this.openRequestWindow(key, host, port, declared, { openHistory: false })
    const handle = this.startSender(
      token,
      this.senderInput(
        activeReady,
        {
          method: 'POST',
          path: signIn.path,
          contentType: 'application/json',
          body: buildSignInBody(signIn, secret),
        },
        'sign-in',
        { onSetCookie: (values) => this.onSignInHeaders(values, token) },
      ),
      'sign-in',
    )
    handle.response.then(
      (response) => void this.onSignInResponse(response, token),
      (error: unknown) => void this.onRequestError(error, token),
    )
    await this.awaitWritten(token, handle, undefined, 'sign-in')
  }

  /**
   * Closes the debugger's attribution window of an exchange whose response promise rejected, before the run awaits the server's exit to word the failure.
   * Why it exists: {@link onRequestError} waits up to the exit settle time, and a declared line hit meanwhile would still read as the failed exchange's (a sign-in hit Codebook continues, or a request hit it captures); with the window closed it is held as a stop outside the request instead. Called first by {@link onRequestError}, which every sender's rejection reaches.
   * @param token - The request the rejection belongs to; a rejection of an older request changes nothing.
   * @example this.closeAttributionWindowOfFailedExchange(this.requestToken) // the exchange's window closes at once
   */
  private closeAttributionWindowOfFailedExchange(token: number): void {
    if (token !== this.requestToken || !this.inRequestWindow()) return
    this.core.debuggerSession?.setRequestWindow(false)
  }

  /** The sign-in response headers arrived: the session's cookies and every form of their values join the mask set. The output stays held, because the declared response may rotate the session. */
  private onSignInHeaders(
    values: readonly string[],
    token: number,
  ): Promise<void> | undefined {
    if (token !== this.requestToken || this.requestPhase !== 'sign-in')
      return undefined
    this.cookies = applySetCookies(
      values,
      Date.now(),
      this.cookies,
      this.input.configuration.signIn?.path,
    )
    return this.registerSecrets(cookieMaskValues(this.cookies.seenValues))
  }

  /** The sign-in response arrived: the debugger's attribution window closes, then a session sends the declared request with its cookie, anything else ends the request. */
  private async onSignInResponse(
    response: NodeServerResponse,
    token: number,
  ): Promise<void> {
    if (token !== this.requestToken || !this.inRequestWindow()) return
    if (this.core.lifecycle !== 'live') return
    const { signIn } = this.input.configuration
    if (!signIn) return
    // The sign-in exchange is over: its attribution window closes now, so a declared stop hit while the declared request connects and verifies its peer is no hit of that request. The declared request opens the window again in {@link beforeRequestWrite}.
    this.core.debuggerSession?.setRequestWindow(false)
    const cookies = this.cookies ?? applySetCookies([], Date.now())
    const outcome = signInOutcomeOf(response.status, cookies)
    if (outcome.kind === 'failed') {
      // No declared request follows, so nothing more can rotate the session: the held output is published masked.
      this.endOutputHold('release')
      this.signInView = { state: 'failed', status: response.status }
      const message =
        outcome.reason === 'no-session-cookie'
          ? `The sign-in to ${signIn.path} answered HTTP ${response.status} without a session cookie, so the declared request was not sent.`
          : `The sign-in to ${signIn.path} was refused with HTTP ${response.status}, so the declared request was not sent.`
      this.input.history?.signIn(this.elapsedSinceLaunchMs(), {
        path: signIn.path,
        status: response.status,
        outcome: 'failed',
        code: 'NODE_SERVER_SIGN_IN_FAILED',
        durationMs: response.elapsedMs,
      })
      this.finishFailure('NODE_SERVER_SIGN_IN_FAILED', message, {
        status: response.status,
        reason: outcome.reason,
      })
      return
    }
    this.signInView = { state: 'signed-in', status: response.status }
    this.input.history?.signIn(this.elapsedSinceLaunchMs(), {
      path: signIn.path,
      status: response.status,
      outcome: 'signed-in',
      durationMs: response.elapsedMs,
    })
    this.requestPhase = 'request'
    this.notify()
    await this.sendDeclaredAfterSignIn(token, cookies)
  }

  /** The declared request's response headers arrived: cookies they set (a rotated session) join the mask set before the body is cut, and only then is the held server output published, masked with the values of both responses. */
  private onDeclaredSetCookie(
    values: readonly string[],
    token: number,
  ): Promise<void> | undefined {
    if (token !== this.requestToken) return undefined
    this.cookies = applySetCookies(
      values,
      Date.now(),
      this.cookies,
      this.input.configuration.signIn?.path,
    )
    const registered = this.registerSecrets(
      cookieMaskValues(this.cookies.seenValues),
    )
    if (!registered) {
      this.endOutputHold('release')
      return undefined
    }
    return registered.then(() => {
      if (token !== this.requestToken) return
      this.endOutputHold('release')
    })
  }

  /** Sends the declared request with the session cookie; every failure from here on ends the request (D14), and nothing is awaited by the receipt. */
  private async sendDeclaredAfterSignIn(
    token: number,
    cookies: SessionCookies,
  ): Promise<void> {
    const server = this.core.launched
    if (token !== this.requestToken) return
    if (!this.address || !server) {
      // The server or its address is gone before the declared request could open: the request ends here with no history request (none was opened), so the seal keeps the run's real cause.
      this.finishFailure(
        'REQUEST_FAILED',
        'The server was gone before the declared request could be sent.',
        { phase: 'request' },
      )
      return
    }
    const { host, port } = this.address
    const declared = this.input.configuration.request
    this.declaredRequestOpened = true
    this.input.history?.openRequest(this.elapsedSinceLaunchMs(), {
      method: declared.method,
      path: declared.path,
      bodyBytes: Buffer.byteLength(declared.body ?? ''),
    })
    this.notify()
    // The sign-in already ran: a stop withdrawn meanwhile ends the declared request before its bytes.
    const refusal = this.core.requestRefusalNow()
    if (refusal) {
      this.failRequest(
        'REQUEST_FAILED',
        refusalSentenceAfterSignIn('RUN_NOT_READY', refusal),
      )
      return
    }
    const cookie = cookieHeaderOf(cookies, declared.path)
    let handle: ReturnType<NodeServerRunDependencies['sendRequest']>
    try {
      handle = this.dependencies.sendRequest(
        this.senderInput(
          { host, port, server },
          declared,
          'declared',
          // The response body may echo the session: the run's secrets are masked before it is cut.
          {
            sanitize: (text) =>
              this.maskText(hidePrivateRoots(text, this.core.privateRoots())),
            ...(cookie === undefined ? {} : { cookie }),
            // A rotated or sliding session's cookies join the mask set; the cookies sent stay as they were.
            onSetCookie: (values) => this.onDeclaredSetCookie(values, token),
          },
        ),
      )
    } catch (error) {
      this.failRequest(
        'REQUEST_FAILED',
        `The request could not be started: ${sanitizeRunCause(error, this.input.workspace)}`,
      )
      return
    }
    handle.response.then(
      (response) => this.onResponse(response, token),
      (error: unknown) => void this.onRequestError(error, token),
    )
    try {
      await handle.written
      this.recordSentRequest(token)
    } catch {
      // The response promise rejects with the same error and ends the request.
    }
  }

  /** Opens the request window before any byte is written: the state reads `request-in-flight` and the limits run. */
  private openRequestWindow(
    key: string,
    host: ServerAddress['host'],
    port: number,
    declared: NodeServerConfiguration['request'],
    window: { openHistory: boolean } = { openHistory: true },
  ): void {
    this.requestAbort = new AbortController()
    this.requestEnded = false
    this.request = {
      key,
      method: declared.method,
      path: declared.path,
      bodyBytes: Buffer.byteLength(declared.body ?? ''),
      address: host === '::1' ? `[::1]:${port}` : `${host}:${port}`,
      sentAtMs: this.core.launched?.elapsedMs() ?? 0,
    }
    this.requestLimit.start()
    this.cancelWall = this.clock.set(
      () => this.timeOutRequest('wall-time'),
      NODE_SERVER_REQUEST_WALL_LIMIT_MS,
    )
    // The debugger's attribution window opens later, in {@link beforeRequestWrite}, when the first byte is about to be written.
    // With sign-in the history opens the declared request after the sign-in entry.
    if (window.openHistory)
      this.input.history?.openRequest(this.elapsedSinceLaunchMs(), {
        method: declared.method,
        path: declared.path,
        bodyBytes: this.request.bodyBytes,
      })
    this.notify()
  }

  /** Milliseconds since the launch, the one clock every entry of the history carries; the seal reads it for the end entry's time. It stops moving once the run's end is known (a stop admitted, or the failure that ends the run). */
  elapsedSinceLaunchMs(): number {
    return this.core.elapsedSinceLaunchMs()
  }

  /** Journals the request once its bytes were handed to the socket, so a refused or stopped request never reads as sent. */
  private recordSentRequest(token: number): void {
    if (token !== this.requestToken || !this.request) return
    this.input.history?.markRequestSent(this.elapsedSinceLaunchMs())
    this.record('node-server.request', {
      method: this.request.method,
      path: this.request.path,
      bodyBytes: this.request.bodyBytes,
      address: this.request.address,
    })
  }

  /** Takes the window back when the request was refused before its bytes were written. */
  private closeRequestWindow(token: number, code = 'REQUEST_NOT_SENT'): void {
    if (token !== this.requestToken) return
    if (this.input.configuration.signIn) {
      // The sign-in sent nothing: the history opened no request, the output hold ends (nothing could have reached the server) and the run reads ready again.
      this.endOutputHold('release')
      this.signInView = { state: 'none' }
      this.requestPhase = 'request'
    } else {
      this.input.history?.withdrawRequest(this.elapsedSinceLaunchMs(), code)
    }
    this.requestToken += 1
    this.request = undefined
    this.declaredRequestOpened = false
    this.requestLimit.stop()
    this.cancelWall?.()
    this.core.requireDebugger().setRequestWindow(false)
    this.notify()
  }

  /**
   * Rechecks the declared stops and opens the debugger's request-attribution window, synchronously, right before a sender writes its first byte.
   *
   * Why it exists: the sender awaits a process lookup between connecting and writing, and a stop withdrawn during it would otherwise let a mutating request go out unobserved; a pause that arrives before the bytes are written is no effect of the request, so the attribution window must not open earlier.
   * When it runs: passed to every sender as `beforeWrite` ({@link senderInput}); the sign-in request and the declared request after it included.
   * A pause classified while the peer was being verified (the learner's, or a declared stop outside the request) refuses the write too: Codebook never writes a request while a pause is held.
   * @throws `LEARNER_PAUSED` ({@link NodeProcessRun.assertNoHeldPause}) while a pause is held, or `RUN_NOT_READY` with the refusal sentence ({@link NodeProcessRun.requestRefusalNow}); the sender then writes nothing, and the request paths take the window back as for any refusal before a byte.
   * @example this.beforeRequestWrite() // throws StudyError('LEARNER_PAUSED', 'The learner paused the server; Codebook never resumes it. …')
   */
  private beforeRequestWrite(): void {
    // A pause the learner holds, or asked for and has not reached yet, stops the write before any byte.
    this.core.assertNoLearnerPause()
    const refusal = this.core.requestRefusalNow()
    if (refusal) throw new StudyError('RUN_NOT_READY', refusal)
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
  private onResponse(response: NodeServerResponse, token: number): void {
    if (token !== this.requestToken || !this.inRequestWindow()) return
    if (this.core.lifecycle !== 'live') return
    // A response whose headers reported no cookies callback still ends the hold (a no-op once released).
    this.endOutputHold('release')
    this.response = response
    // A stop that arrived inside the request is recorded before the response, however late its stack read ends.
    this.input.history?.response(
      this.elapsedSinceLaunchMs(),
      response,
      this.core.whenArrivedStopsAreRecorded(),
    )
    this.record('node-server.response', {
      status: response.status,
      contentType: response.contentType,
      body: response.body,
      bodyBytes: response.bodyBytes,
      readCut: response.readCut,
      location: response.location,
      elapsedMs: response.elapsedMs,
    })
    void this.endRequest()
  }

  /** The request failed: a reset is `REQUEST_FAILED` unless the server exited meanwhile, which is the run's failure. */
  private async onRequestError(error: unknown, token: number): Promise<void> {
    if (token !== this.requestToken || !this.inRequestWindow()) return
    if (this.core.lifecycle !== 'live') return
    // A failed exchange owns no stop from here on: its window closes now, not after the exit check below.
    this.closeAttributionWindowOfFailedExchange(token)
    const exit = await this.core.settledExit()
    if (exit && this.core.launched) {
      this.core.onServerExit(exit)
      return
    }
    if (token !== this.requestToken || !this.inRequestWindow()) return
    // After the sign-in the declared request's own peer check may refuse: the sign-in already changed the server, so the request ends (D14).
    if (
      this.input.configuration.signIn &&
      this.requestPhase === 'request' &&
      isRefusalBeforeAnyByte(error)
    ) {
      // A stop withdrawn during the peer check refuses with `RUN_NOT_READY`, a pause the learner holds with `LEARNER_PAUSED`: the request ends as `REQUEST_FAILED` carrying the sentence, as the earlier refusal after the sign-in does.
      this.failRequest(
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
      'REQUEST_FAILED',
      `The connection failed before a response: ${sanitizeRunCause(error, this.input.workspace)}`,
    )
  }

  /**
   * The request ran past a limit; each limit names itself in the message.
   * @param limit - `running-time` for the 30 s of running time (paused time excluded), `wall-time` for the 15-minute backstop (paused time included).
   */
  private timeOutRequest(limit: 'running-time' | 'wall-time'): void {
    this.failRequest(
      'REQUEST_TIMEOUT',
      limit === 'running-time'
        ? `The server did not answer within ${NODE_SERVER_REQUEST_TIMEOUT_MS / 1_000} s of running time.`
        : `The server did not answer within ${NODE_SERVER_REQUEST_WALL_LIMIT_MS / MS_PER_MINUTE} minutes of waiting, however long it was paused.`,
    )
  }

  /**
   * Ends the request with a failure that is its outcome, not the run's (D1). For a run with sign-in the failure names its phase, and a failure before the sign-in response is the sign-in's own history entry.
   * @param code - The failure's code.
   * @param message - The failure's sentence; the run's secret values are masked in it.
   */
  private failRequest(code: RequestFailureCode, message: string): void {
    if (!this.inRequestWindow() || this.core.lifecycle !== 'live') return
    const text = this.maskText(message)
    const { signIn } = this.input.configuration
    if (!signIn) {
      this.input.history?.failRequest(
        this.elapsedSinceLaunchMs(),
        code,
        text,
        this.core.whenArrivedStopsAreRecorded(),
      )
      this.finishFailure(code, text)
      return
    }
    const phase = this.requestPhase
    // The exchange ended without the declared response's headers: output held for a possible session value is dropped (a no-op once released).
    this.endOutputHold('drop')
    if (phase === 'sign-in') {
      this.signInView = { state: 'failed' }
      this.input.history?.signIn(this.elapsedSinceLaunchMs(), {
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
      this.input.history?.failRequest(
        this.elapsedSinceLaunchMs(),
        code,
        text,
        this.core.whenArrivedStopsAreRecorded(),
      )
    }
    this.finishFailure(code, text, { phase })
  }

  /** Keeps the failure as the request's outcome, journals it and ends the request's window. */
  private finishFailure(
    code: RequestFailureCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ): void {
    this.requestFailure = { code, message, ...(details ? { details } : {}) }
    this.record('node-server.failure', {
      code,
      cause: message,
      ...(details ? { details } : {}),
    })
    this.requestAbort.abort(new Error(code))
    void this.endRequest()
  }

  /** The request ended: its window closes and every owned breakpoint is retired. */
  private async endRequest(): Promise<void> {
    this.requestEnded = true
    this.requestLimit.stop()
    this.cancelWall?.()
    this.core.debuggerSession?.setRequestWindow(false)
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
