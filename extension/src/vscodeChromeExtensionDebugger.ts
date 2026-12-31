import { readFile } from 'node:fs/promises'
import { URL } from 'node:url'

import type { DebugProtocol } from '@vscode/debugprotocol'
import * as vscode from 'vscode'
import { z } from 'zod'

import type {
  ExtensionHitOutside,
  CapturedExtensionStop,
  ExtensionBrowserContext,
} from './chromeExtensionContracts'
import type {
  ChromeExtensionDebugger,
  ExtensionActionGuard,
  ExtensionContinueArguments,
  ExtensionDebuggerHandlers,
  ExtensionDebuggerInput,
  ExtensionIntervention,
  ExtensionPauseView,
} from './chromeExtensionDebugger'
import { ExtensionOutputJournal } from './chromeExtensionOutputJournal'
import {
  ExtensionPauseSet,
  viewOfPause,
  type ExtensionPause,
} from './chromeExtensionPauseSet'
import {
  ExtensionStopRegistry,
  type ExtensionHitVerdict,
  type LogicalExtensionStop,
} from './chromeExtensionStopRegistry'
import {
  CHROME_EXTENSION_SESSION_NAME_PREFIX,
  CHROME_EXTENSION_STOP_DEADLINE_MS,
  CHROME_EXTENSION_WORKER_HOST_SESSION_SUFFIX,
  EXTENSION_OPEN_BOUND_MS,
  EXTENSION_WAKE_BOUND_MS,
  EXTENSION_WORKER_PAUSE_HOLD_MS,
  LOOPBACK_ADDRESS,
  MILLISECONDS_PER_SECOND,
  NODE_REPLAY_DEBUG_CAPTURE_TIMEOUT_MS,
  NODE_REPLAY_DEBUG_MAX_DEPTH,
  NODE_REPLAY_DEBUG_MAX_FRAMES,
  NODE_REPLAY_DEBUG_MAX_VARIABLES,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
} from './constants'
import type {
  DebugSessionId,
  DebugThreadId,
  OneBasedLine,
  StopNumber,
} from './domainTypes'
import { StudyError } from './errors'
import { codebookStopLedger } from './runtimeSupport/codebookStopLedger'
import { FlatCdpCommandError } from './runtimeSupport/flatCdpConnection'
import { awaitResponse } from './runtimeSupport/utils/awaitResponse'
import type { CdpTargetInfo } from './runtimeSupport/utils/cdpFieldReaders'
import { createPhaseReporter } from './runtimeSupport/utils/createPhaseReporter'
import { sha256 } from './runtimeSupport/utils/sha256'
import { WaitTimeoutError } from './runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from './runtimeSupport/utils/waitUntil'
import { captureReplayDebugSnapshot } from './utils/captureReplayDebugSnapshot'
import { CHROME_EXTENSION_RECOVERY } from './utils/chromeExtensionRecovery'
import { extensionContextLabel } from './utils/extensionContextLabel'
import { extensionFileUrl } from './utils/extensionFileUrl'
import { extensionStopPlace } from './utils/extensionStopPlace'
import { hasLearnerBreakpointOn } from './utils/hasLearnerBreakpointOn'
import { isDebugSessionOfRun } from './utils/isDebugSessionOfRun'
import { isExtensionStopDue, sideOfOperation } from './utils/isExtensionStopDue'
import { isFrameInStopSource } from './utils/isFrameInStopSource'
import { isLineOfLearner, isLineOfStop } from './utils/isLineOfStop'
import { PendingResumeRequests } from './utils/pendingResumeRequests'
import { SharedAttempt } from './utils/sharedAttempt'
import { stopRunDebugSessions } from './utils/stopRunDebugSessions'
import { withoutFragment } from './utils/withoutFragment'

type StackBody = DebugProtocol.StackTraceResponse['body']

/** A place where a stop pauses the extension although nobody asked for it there: one that was moved, or one of the extension's server. */
type StrayStop = 'moved-stop' | 'server-stop'

/** The reason a pause of a built extension is kept without a capture: its top frame is not in the stop's own source. */
const FRAME_SOURCE_MISMATCH = 'frame-source-mismatch'

/** The adapter's later news about one of its breakpoints: its id, optional reason, and whether it is verified in the session. */
const breakpointNewsSchema = z.object({
  reason: z.string().optional(),
  breakpoint: z.object({ id: z.number().int(), verified: z.boolean() }),
})

/** What a run-owned session turned out to be: the primary or worker-host attach, the surface's page/content-script host, the hidden worker helper page, the extension's worker, or any other session of the run. */
type SessionKind =
  | 'root'
  | 'worker-root'
  | 'page'
  | 'content-script'
  | 'worker-host'
  | 'worker'
  | 'other'

type StoppableSessionKind = 'page' | 'content-script' | 'worker'

type SessionEntry = {
  session: vscode.DebugSession
  kind: SessionKind
  /** The target URL of an adopted worker, recorded in each capture. */
  targetUrl?: string
  /** The check that an adopted worker is the extension's own; a hit in it waits for the answer ({@link VscodeChromeExtensionDebugger.ownershipOf}). */
  ownership?: Promise<boolean>
}

/** The worker watch of one running action. */
type ActionWatch = { restarted: boolean }

const CONTEXT_OF_KIND: Record<StoppableSessionKind, ExtensionBrowserContext> = {
  page: 'page',
  'content-script': 'content-script',
  worker: 'service-worker',
}

/** Whether a session kind can hold declared stops or console output attributed to the run. */
function isStoppableKind(kind: SessionKind): kind is StoppableSessionKind {
  return kind === 'page' || kind === 'content-script' || kind === 'worker'
}

/** Maps a stop context to the session kind whose sessions execute it. */
function kindOfContext(context: ExtensionBrowserContext): StoppableSessionKind {
  if (context === 'service-worker') return 'worker'
  return context === 'content-script' ? 'content-script' : 'page'
}

/**
 * The editor's side of a chrome-extension run: one js-debug `pwa-chrome` attach to Codebook's own browser, the run's child sessions told apart by target type, the declared stops as physical breakpoints with logical stops per context, and the pause set.
 * Created by {@link createVscodeChromeExtensionDebugger} when the run is made; it follows the tracker and pause bookkeeping of {@link VscodeNodeServerDebugger} but keeps a pause set instead of one pause and several sessions (page and worker).
 */
class VscodeChromeExtensionDebugger implements ChromeExtensionDebugger {
  private readonly name: string
  /** Name of the optional secondary `pwa-chrome` root session attached to `chrome-extension://<id>/manifest.json` on a `content-script` surface with `service-worker` stops. */
  private readonly workerHostName?: string
  private readonly abort = new AbortController()
  private readonly entries = new Map<DebugSessionId, SessionEntry>()
  private readonly registry: ExtensionStopRegistry
  private readonly output: ExtensionOutputJournal
  private readonly holdTimers = new Map<number, ReturnType<typeof setTimeout>>()
  private readonly pendingResumes = new PendingResumeRequests()
  /** How often each thread (or every thread, `*`) of a session ran on, so a stop whose classification awaited can tell it was resumed meanwhile. */
  private readonly resumeEpochs = new Map<string, number>()
  private readonly actionWatches = new Set<ActionWatch>()
  private readonly interventionList: ExtensionIntervention[] = []
  private handlers?: ExtensionDebuggerHandlers
  private generation = 0
  private readonly unverifiedWorkerStops = new Set<number>()
  /** Unretired content-script stop indexes whose breakpoint was withdrawn by js-debug (e.g. during a host reload) and awaits re-verification. */
  private readonly unverifiedContentStops = new Set<number>()
  private ready = false
  /** The operation that runs or ran last; 0 up to the first one. */
  private operation = 0
  /** On which side of its moment a stop's line ran, for the stops that were hit outside it. */
  private readonly hitsOutside = new Map<StopNumber, ExtensionHitOutside>()
  private releaseBegun = false
  /** Number of `startDebugging` calls of {@link attach} still unsettled; while positive, the tracker stays so late sessions are recognized and stopped. */
  private pendingAttaches = 0
  /** Ids of the sessions the editor confirmed stopped; an id joins only after its stop succeeded, so a failed stop is retried. */
  private readonly stoppedSessionIds = new Set<DebugSessionId>()
  /** The stop of each session the editor is still carrying out, by session id (see {@link stopOnce}). */
  private readonly stopsInFlight = new Map<DebugSessionId, Promise<void>>()
  /** Every session of this run the editor announced as started, whether or not its tracker registered it (a session starting after the release began may skip the tracker). */
  private readonly startedSessions = new Map<
    DebugSessionId,
    vscode.DebugSession
  >()
  /** Ends the late-session watch when a pending attach never settles; see {@link armLateWatchBound}. */
  private lateWatchTimer?: ReturnType<typeof setTimeout>
  private listenersDisposed = false
  /** Whether a second page matching the surface URL has been journaled already. */
  private secondPageJournaled = false
  /** Set once a page child was adopted as the surface; stays set after that session ends so a later page child is never promoted. */
  private surfaceAdopted = false
  /** Set once a page child of the secondary attach was adopted as the hidden worker helper. */
  private workerHostAdopted = false
  /** Set once the run told the debugger the owned browser is closing: sessions ending from now on are the close's doing. */
  private browserIsClosing = false
  private readonly releaser = new SharedAttempt(() => this.releaseOwned())
  private readonly tracker: vscode.Disposable
  private readonly termination: vscode.Disposable
  private readonly sessionStarts: vscode.Disposable
  private readonly reportPhase: ReturnType<typeof createPhaseReporter>

  constructor(
    private readonly input: ExtensionDebuggerInput,
    /** The run's open pauses, those of the extension's own server among them. */
    private readonly pauseSet: ExtensionPauseSet,
  ) {
    this.name = `${CHROME_EXTENSION_SESSION_NAME_PREFIX}${input.runId}`
    this.workerHostName =
      input.workerHostTargetId === undefined
        ? undefined
        : `${this.name}${CHROME_EXTENSION_WORKER_HOST_SESSION_SUFFIX}`
    this.registry = new ExtensionStopRegistry(input.run.stops)
    this.output = new ExtensionOutputJournal(
      input.record,
      input.roots,
      input.maskKnownText,
    )
    this.reportPhase = createPhaseReporter(
      input.onPhase,
      input.phaseStartedAtMs,
    )
    this.tracker = vscode.debug.registerDebugAdapterTrackerFactory('*', {
      createDebugAdapterTracker: (session) => this.trackerFor(session),
    })
    this.termination = vscode.debug.onDidTerminateDebugSession((session) =>
      this.onSessionTerminated(session),
    )
    this.sessionStarts = vscode.debug.onDidStartDebugSession((session) => {
      if (!this.isOwnedSession(session)) return
      this.startedSessions.set(session.id, session)
    })
  }

  /** Whether a debug session belongs to this run's primary root attach or optional secondary worker-host attach. */
  private isOwnedSession(session: vscode.DebugSession): boolean {
    return (
      isDebugSessionOfRun(session, this.name) ||
      (this.workerHostName !== undefined &&
        isDebugSessionOfRun(session, this.workerHostName))
    )
  }

  /** Whether this run attaches to and wakes the extension's service worker. */
  private needsWorkerDebugger(): boolean {
    if (!this.input.run.workerPath) return false
    if (this.input.run.surface.kind !== 'content-script') return true
    return this.input.run.stops.some(
      (stop) => stop.context === 'service-worker',
    )
  }

  /** The session kind adopted for the primary surface child (`content-script` or `page`). */
  private surfaceSessionKind(): 'page' | 'content-script' {
    return this.input.run.surface.kind === 'content-script'
      ? 'content-script'
      : 'page'
  }

  get pauseState() {
    return this.pauseSet
  }

  private now(): number {
    return (this.input.now ?? Date.now)()
  }

  private fail(error: StudyError): void {
    this.handlers?.onFailure(error)
  }

  subscribe(handlers: ExtensionDebuggerHandlers): { dispose(): void } {
    this.handlers = handlers
    const stopListening = this.pauseSet.onChange(() => handlers.onChange())
    return {
      dispose: (): void => {
        stopListening()
        if (this.handlers === handlers) this.handlers = undefined
      },
    }
  }

  // ---------------------------------------------------------------- sessions

  /** Offers the tracker for a session of this run; every other session is not the run's. */
  private trackerFor(
    session: vscode.DebugSession,
  ): vscode.DebugAdapterTracker | undefined {
    if (!this.isOwnedSession(session)) return undefined
    const entry: SessionEntry = { session, kind: 'other' }
    this.entries.set(session.id, entry)
    this.classify(entry)
    return {
      onWillReceiveMessage: (message): void =>
        this.onClientMessage(entry, message),
      onDidSendMessage: (message): void =>
        this.onAdapterMessage(entry, message),
      onError: (error) =>
        this.input.record('chrome-extension.debugger-error', {
          message: error.message,
        }),
    }
  }

  /**
   * Decides what a session is from the session tree js-debug builds, never from its name and never from `__pendingTargetId`.
   * The surface is the first page child of the primary attach (`page` or `content-script`); the hidden worker helper is the first page child of the secondary attach (`worker-host`); the extension's worker is a worker child of `page` or `worker-host`; everything else is `other`.
   */
  private classify(entry: SessionEntry): void {
    const { name, __browserTargetType: targetType } =
      entry.session.configuration
    if (name === this.name) {
      entry.kind = 'root'
      return
    }
    if (this.workerHostName !== undefined && name === this.workerHostName) {
      entry.kind = 'worker-root'
      return
    }
    this.classifyChild(entry, targetType)
  }

  /** Classifies a child session from its target type and parent session kind. */
  private classifyChild(entry: SessionEntry, targetType: unknown): void {
    const parentKind = this.entries.get(
      entry.session.parentSession?.id ?? '',
    )?.kind
    if (targetType === 'page') {
      if (parentKind === 'root') return this.classifyPage(entry)
      if (parentKind === 'worker-root') return this.classifyWorkerHost(entry)
    } else if (
      targetType === 'service_worker' &&
      (parentKind === 'page' || parentKind === 'worker-host')
    ) {
      return this.adoptWorker(entry)
    }
    entry.kind = 'other'
  }

  /** The first page child of the attach is the surface; a later one (even after the surface session ended) is another matching tab, journaled once so it is visible. */
  private classifyPage(entry: SessionEntry): void {
    if (!this.surfaceAdopted) {
      this.surfaceAdopted = true
      entry.kind = this.surfaceSessionKind()
      return
    }
    entry.kind = 'other'
    if (this.secondPageJournaled) return
    this.secondPageJournaled = true
    this.input.record('chrome-extension.debugger-error', {
      message: 'A second page matching the surface URL is open and ignored.',
    })
  }

  /** Adopts the first page child of the secondary attach as the hidden extension-origin worker helper. */
  private classifyWorkerHost(entry: SessionEntry): void {
    if (!this.workerHostAdopted) {
      this.workerHostAdopted = true
      entry.kind = 'worker-host'
      return
    }
    entry.kind = 'other'
  }

  /**
   * Adopts a worker session of the surface's page (or hidden worker helper) as the extension's worker and starts a new generation.
   */
  private adoptWorker(entry: SessionEntry): void {
    entry.kind = 'worker'
    entry.targetUrl = extensionFileUrl(
      this.input.run.workerPath ?? '',
      this.input.run.extensionId,
    ).href
    // A replacement worker verifies its stops through `setBreakpoints`, not a `breakpoint` event: earlier losses are superseded.
    this.unverifiedWorkerStops.clear()
    this.bumpGeneration()
  }

  private entriesOf(
    kind: 'page' | 'content-script' | 'worker-host' | 'worker',
  ): SessionEntry[] {
    return [...this.entries.values()].filter((entry) => entry.kind === kind)
  }

  private sessionsOf(context: ExtensionBrowserContext): vscode.DebugSession[] {
    return this.entriesOf(kindOfContext(context)).map((entry) => entry.session)
  }

  /** A new worker instance: later captures carry the new generation, and an action in progress fails. */
  private bumpGeneration(): void {
    this.generation += 1
    // The first worker of the run, seen before any action, is no restart.
    for (const watch of this.actionWatches) watch.restarted = true
    if (this.actionWatches.size > 0)
      this.fail(
        new StudyError(
          'SERVICE_WORKER_RESTARTED',
          "The extension's service worker restarted during a click.",
        ),
      )
  }

  /** Fails the run when a required worker or worker-helper session ends unexpectedly. */
  private reportUnexpectedWorkerEnd(
    kind: SessionEntry['kind'],
    endedPauses: number,
  ): void {
    if (this.releaseBegun || this.browserIsClosing) return
    if (kind === 'worker-host') {
      this.fail(
        this.ready
          ? new StudyError(
              'SERVICE_WORKER_LOST',
              "The extension's service worker helper session ended unexpectedly.",
            )
          : this.workerNotAttached(),
      )
      return
    }
    // A worker that ends while a pause was open lost the pause and the run's state.
    if (kind === 'worker' && endedPauses > 0) {
      this.fail(
        new StudyError(
          'SERVICE_WORKER_LOST',
          "The extension's service worker stopped while it was paused.",
        ),
      )
    }
  }

  private onSessionTerminated(session: vscode.DebugSession): void {
    const entry = this.entries.get(session.id)
    if (!entry) return
    this.entries.delete(session.id)
    // The last worker session is gone: its lost stops wait for no event any more.
    if (entry.kind === 'worker' && this.entriesOf('worker').length === 0)
      this.unverifiedWorkerStops.clear()
    codebookStopLedger.forget(session.id)
    this.pendingResumes.forgetSession(session.id)
    const ended = this.pauseSet.close(session.id)
    for (const pause of ended) this.clearHold(pause)
    this.reportUnexpectedWorkerEnd(entry.kind, ended.length)
  }

  // ---------------------------------------------------------------- the editor's and adapter's messages

  private onClientMessage(
    entry: SessionEntry,
    message: DebugProtocol.ProtocolMessage,
  ): void {
    if (message.type !== 'request') return
    const request = message as DebugProtocol.Request
    this.registry.onRequest(entry.session, request)
    // Whether the thread runs on is the adapter's answer: a rejected resume leaves it paused.
    this.pendingResumes.noteRequest(entry.session.id, request)
  }

  private onAdapterMessage(
    entry: SessionEntry,
    message: DebugProtocol.ProtocolMessage,
  ): void {
    if (message.type === 'response') {
      const response = message as DebugProtocol.Response
      this.registry.onResponse(entry.session, response)
      if (response.command === 'setBreakpoints') this.replaceMovedStops(entry)
      this.reconcileSetBreakpoints(entry, response)
      // An accepted resume lets its thread, or every thread, run on; a refused one leaves the pause.
      const ranOn = this.pendingResumes.takeAnswered(entry.session.id, response)
      if (ranOn) this.resumeThreads(entry.session.id, ranOn.threadId)
      return
    }
    if (message.type !== 'event') return
    const event = message as DebugProtocol.Event
    if (event.event === 'breakpoint') this.onBreakpointEvent(entry, event)
    if (event.event === 'continued') {
      const continued = (event as DebugProtocol.ContinuedEvent).body
      this.resumeThreads(
        entry.session.id,
        continued.allThreadsContinued === false
          ? continued.threadId
          : undefined,
      )
    }
    if (event.event === 'stopped')
      void this.onStopped(entry, (event as DebugProtocol.StoppedEvent).body)
    if (event.event === 'output')
      void this.onOutput(entry, (event as DebugProtocol.OutputEvent).body)
  }

  /** Clears stale withdrawal flags only for stops whose latest bound receipt was acknowledged by this `setBreakpoints` response. */
  private reconcileSetBreakpoints(
    entry: SessionEntry,
    response: DebugProtocol.Response,
  ): void {
    if (response.command !== 'setBreakpoints' || !response.success) return
    if (entry.kind === 'content-script') {
      this.clearBoundUnverifiedStops(
        entry.session,
        response.request_seq,
        'content-script',
        (index) => this.unverifiedContentStops.delete(index),
      )
    } else if (entry.kind === 'worker') {
      this.clearBoundUnverifiedStops(
        entry.session,
        response.request_seq,
        'service-worker',
        (index) => this.trackWorkerBreakpoint(index, true),
      )
    }
  }

  /** Invokes `onBound` for every unretired stop of `context` verified by `requestSeq` in `session`. */
  private clearBoundUnverifiedStops(
    session: vscode.DebugSession,
    requestSeq: number,
    context: ExtensionBrowserContext,
    onBound: (stopIndex: StopNumber) => void,
  ): void {
    for (const logical of this.registry.logical) {
      if (logical.retired || logical.stop.context !== context) continue
      let receipt
      try {
        receipt = logical.physical.registration(session)
      } catch {
        continue
      }
      if (receipt?.status === 'bound' && receipt.requestSequence === requestSeq)
        onBound(logical.stop.index)
    }
  }

  /** Updates worker-stop verification bookkeeping on a `breakpoint` event, bumping generation on withdrawal and recording `re-arm` once all recover. */
  private trackWorkerBreakpoint(index: number, verified: boolean): void {
    if (!verified && !this.unverifiedWorkerStops.has(index)) {
      const isNewRestart = this.unverifiedWorkerStops.size === 0
      this.unverifiedWorkerStops.add(index)
      if (isNewRestart) this.bumpGeneration()
      return
    }
    if (
      verified &&
      this.unverifiedWorkerStops.delete(index) &&
      this.unverifiedWorkerStops.size === 0
    ) {
      this.recordIntervention('re-arm')
    }
  }

  /** Routes a `breakpoint` event; tracks worker restarts and content-script reload withdrawals. */
  private onBreakpointEvent(
    entry: SessionEntry,
    event: DebugProtocol.Event,
  ): void {
    this.registry.onEvent(entry.session, event)
    this.replaceMovedStops(entry)
    if (entry.kind !== 'worker' && entry.kind !== 'content-script') return
    const news = breakpointNewsSchema.safeParse(event.body)
    if (!news.success) return
    const expectedContext = CONTEXT_OF_KIND[entry.kind]
    const logical = this.registry.stopOfBreakpointId(
      entry.session,
      news.data.breakpoint.id,
      expectedContext,
    )
    if (logical?.stop.context !== expectedContext) return
    const index = logical.stop.index
    const verified =
      news.data.reason !== 'removed' && news.data.breakpoint.verified
    if (entry.kind === 'content-script') {
      if (verified) this.unverifiedContentStops.delete(index)
      else this.unverifiedContentStops.add(index)
      return
    }
    this.trackWorkerBreakpoint(index, verified)
  }

  /** Looks for moved stops after a message. The tracker hears of it before the editor does, so the change waits for the end of this turn. */
  private replaceMovedStops(entry: SessionEntry): void {
    queueMicrotask(() => this.replaceMoved(entry))
  }

  /** Sets a stop anew that the editor or its debugger moved off its line, and journals it. */
  private replaceMoved(entry: SessionEntry): void {
    if (this.releaseBegun) return
    const stops = this.registry.replaceMoved(entry.session)
    if (stops.length > 0)
      this.input.record('chrome-extension.stop-replaced', { stops })
  }

  /** Whether every unretired content-script stop is verified in a content-script session and none is withdrawn after a reload; fails fast if refused. */
  private contentStopsBound(): boolean {
    const sessions = this.sessionsOf('content-script')
    if (sessions.length === 0) return false
    let allBound = true
    for (const entry of this.registry.logical) {
      if (entry.retired || entry.stop.context !== 'content-script') continue
      const state = this.registry.bindingOf(entry, sessions)
      if (state === 'refused') throw this.notBound(entry)
      if (
        state !== 'bound' ||
        this.unverifiedContentStops.has(entry.stop.index)
      )
        allBound = false
    }
    return allBound
  }

  /** Whether every unretired worker stop is verified in a worker session and none was lost to a restart; vacuously true without worker stops or worker. */
  private workerStopsBound(): boolean {
    const sessions = this.sessionsOf('service-worker')
    if (sessions.length === 0) return true
    return this.registry.logical
      .filter(
        (entry) => !entry.retired && entry.stop.context === 'service-worker',
      )
      .every(
        (entry) =>
          this.registry.bindingOf(entry, sessions) === 'bound' &&
          !this.unverifiedWorkerStops.has(entry.stop.index),
      )
  }

  /** The number of resumes that touched one thread so far. */
  private resumeEpochOf(
    sessionId: DebugSessionId,
    threadId: DebugThreadId,
  ): number {
    return (
      (this.resumeEpochs.get(`${sessionId}:${threadId}`) ?? 0) +
      (this.resumeEpochs.get(`${sessionId}:*`) ?? 0)
    )
  }

  /** Threads ran on (Codebook's continue, the learner's, the adapter's own): their pauses end and their captures and continue arguments go stale. */
  private resumeThreads(
    sessionId: DebugSessionId,
    threadId?: DebugThreadId,
  ): void {
    const epochKey = `${sessionId}:${threadId ?? '*'}`
    this.resumeEpochs.set(epochKey, (this.resumeEpochs.get(epochKey) ?? 0) + 1)
    for (const pause of this.pauseSet.close(sessionId, threadId))
      this.clearHold(pause)
  }

  // ---------------------------------------------------------------- stops

  /** Classifies a breakpoint hit on a stoppable session against the owned stop registry. */
  private ownedVerdictOf(
    session: vscode.DebugSession,
    context: ExtensionBrowserContext,
    body: DebugProtocol.StoppedEvent['body'],
  ): ExtensionHitVerdict | undefined {
    if (body.reason !== 'breakpoint') return undefined
    const ids = body.hitBreakpointIds ?? []
    if (this.registry.hasForeignId(session, ids)) return undefined
    return this.registry.verdictOf(session, context, ids)
  }

  /** The adapter reports a stop: classified by reason, owned breakpoint id and location, then kept or resumed. */
  private async onStopped(
    entry: SessionEntry,
    body: DebugProtocol.StoppedEvent['body'],
  ): Promise<void> {
    if (this.releaseBegun || !Number.isInteger(body.threadId)) return
    const threadId = body.threadId!
    const epochAtStop = this.resumeEpochOf(entry.session.id, threadId)
    const isForeign = await this.isForeign(entry)
    if (this.releaseBegun) return
    // It ended while it was looked at: no pause can be opened, and the run lost the worker at a stop.
    if (this.entries.get(entry.session.id) !== entry)
      return this.reportUnexpectedWorkerEnd(entry.kind, 1)
    // A session outside the surface's stoppable tree that pauses would hang for good: continue it.
    if (isForeign) return this.resumeForeignPause(entry, threadId, epochAtStop)
    await this.onOwnStopped(entry, body, threadId, epochAtStop)
  }

  /** Keeps or resumes a stop of one of the run's own sessions. */
  private async onOwnStopped(
    entry: SessionEntry,
    body: DebugProtocol.StoppedEvent['body'],
    threadId: DebugThreadId,
    epochAtStop: number,
  ): Promise<void> {
    if (!isStoppableKind(entry.kind)) return
    // A `continued` processed while the classification awaited: the thread runs, so no pause is opened for it.
    if (this.resumeEpochOf(entry.session.id, threadId) !== epochAtStop) return
    const verdict = this.ownedVerdictOf(
      entry.session,
      CONTEXT_OF_KIND[entry.kind],
      body,
    )
    if (!verdict)
      return this.onUnexplainedStop(entry, threadId, body.reason, epochAtStop)
    await this.actOnVerdict(entry, threadId, body.reason, verdict, epochAtStop)
  }

  /** Continues a pause at a stray stop ({@link StrayStop}), since nobody asked for one there; any other pause that no stop explains is the learner's. */
  private async onUnexplainedStop(
    entry: SessionEntry,
    threadId: DebugThreadId,
    reason: string,
    epochAtStop: number,
  ): Promise<void> {
    const strayStop =
      reason === 'breakpoint'
        ? await this.strayStopAt(entry, threadId)
        : undefined
    // The run, the session or the pause can have ended while the place was read.
    if (this.releaseBegun) return
    if (this.resumeEpochOf(entry.session.id, threadId) !== epochAtStop) return
    if (this.entries.get(entry.session.id) !== entry)
      return this.reportUnexpectedWorkerEnd(entry.kind, 1)
    if (!strayStop) return this.keepLearnerPause(entry, threadId, reason)
    this.recordIntervention(`resume-${strayStop}`)
    await this.autoResume(entry, threadId)
  }

  /** Where the extension can pause for a stop that is not its own: the lines that one was moved to, and the stops of its server in a file that both sides load. One on which the learner has a breakpoint is theirs. */
  private strayPlaces(): {
    path: string
    isAt: (line: OneBasedLine) => boolean
    kind: StrayStop
  }[] {
    const ofServer = (this.input.serverStops ?? []).map(
      ({ absolutePath: path, line, text }) => ({
        path,
        // The value of a statement can begin on a later line, where the debugger then puts the stop.
        isAt: (paused: OneBasedLine): boolean =>
          isLineOfStop({ path, text, line }, paused) &&
          !isLineOfLearner({ path, text }, paused, (one) =>
            hasLearnerBreakpointOn(vscode.debug.breakpoints, {
              path,
              line: one,
            }),
          ),
        kind: 'server-stop' as const,
      }),
    )
    const moved = this.registry.linesOfMovedStops().map(({ path, line }) => ({
      path,
      isAt: (paused: OneBasedLine): boolean => paused === line,
      kind: 'moved-stop' as const,
    }))
    return [...moved, ...ofServer]
  }

  /** Tells whether a thread stands where nobody asked it to, and why. */
  private async strayStopAt(
    entry: SessionEntry,
    threadId: DebugThreadId,
  ): Promise<StrayStop | undefined> {
    // The move can have come to light with the pause itself.
    this.replaceMoved(entry)
    const places = this.strayPlaces()
    if (places.length === 0) return undefined
    const frame = await this.readTopFrame(entry, threadId).catch(
      () => undefined,
    )
    for (const { path, isAt, kind } of places)
      if (
        frame !== undefined &&
        isAt(frame.line) &&
        (await isFrameInStopSource(frame.source?.path, path))
      )
        return kind
    return undefined
  }

  /** Whether a session is none of the run's: another tab, the hidden worker helper, or a worker that is not the extension's own. */
  private async isForeign(entry: SessionEntry): Promise<boolean> {
    // A worker of another kind must not use up a stop: its first statement can pause before it was looked at.
    if (entry.kind === 'worker')
      await this.ownershipOf(entry, this.abort.signal).catch(() => false)
    return entry.kind === 'other' || entry.kind === 'worker-host'
  }

  /** Continues a pause of a session the run does not own and journals it as an intervention, unless the thread already ran on. */
  private async resumeForeignPause(
    entry: SessionEntry,
    threadId: DebugThreadId,
    epochAtStop: number,
  ): Promise<void> {
    if (this.resumeEpochOf(entry.session.id, threadId) !== epochAtStop) return
    this.recordIntervention('resume-foreign-pause')
    await this.autoResume(entry, threadId)
  }

  /** Reads where a paused thread stands. */
  private async readTopFrame(
    entry: SessionEntry,
    threadId: DebugThreadId,
  ): Promise<StackBody['stackFrames'][number] | undefined> {
    const stack = (await awaitResponse(
      entry.session.customRequest('stackTrace', {
        threadId,
        startFrame: 0,
        levels: 1,
      }),
      'the top frame',
      this.abort.signal,
    )) as StackBody
    return stack.stackFrames[0]
  }

  /** Verifies that a content-script pause's top frame matches the declared stop's source before retiring the logical stop. */
  private async confirmContentScriptStopSource(
    entry: SessionEntry,
    threadId: DebugThreadId,
    stopAbsolutePath: string,
  ): Promise<boolean> {
    try {
      const frame = await this.readTopFrame(entry, threadId)
      return (
        frame !== undefined &&
        !this.isHostPageSource(frame.source) &&
        (await isFrameInStopSource(frame.source?.path, stopAbsolutePath))
      )
    } catch {
      return false
    }
  }

  /** Journals a repeat hit on an already-retired logical stop. */
  private recordRepeatHit(stop: LogicalExtensionStop['stop']): void {
    this.input.record('chrome-extension.repeat-hit', {
      stopIndex: stop.index,
      path: stop.path,
      line: stop.line,
    })
  }

  /** Verifies top-frame source attribution for a content-script stop before retiring it; returns false when already handled or resumed. */
  private async verifyContentScriptHit(
    entry: SessionEntry,
    threadId: DebugThreadId,
    logical: LogicalExtensionStop,
    epochAtStop: number,
  ): Promise<boolean> {
    const matched = await this.confirmContentScriptStopSource(
      entry,
      threadId,
      logical.stop.absolutePath,
    )
    if (
      this.releaseBegun ||
      this.entries.get(entry.session.id) !== entry ||
      this.resumeEpochOf(entry.session.id, threadId) !== epochAtStop
    )
      return false
    if (!matched) {
      this.input.record('chrome-extension.context-mismatch', {
        stopIndex: logical.stop.index,
        context: 'content-script',
      })
      await this.autoResume(entry, threadId)
      return false
    }
    // Guard against a concurrent hit retiring the same logical stop while stackTrace was awaited.
    if (logical.retired) {
      this.recordRepeatHit(logical.stop)
      await this.autoResume(entry, threadId)
      return false
    }
    return true
  }

  private async actOnVerdict(
    entry: SessionEntry,
    threadId: DebugThreadId,
    reason: string,
    verdict: ExtensionHitVerdict,
    epochAtStop: number,
  ): Promise<void> {
    const { stop } = verdict.logical
    if (!isStoppableKind(entry.kind)) return
    const context = CONTEXT_OF_KIND[entry.kind]
    if (verdict.kind === 'repeat') {
      this.recordRepeatHit(stop)
      return this.autoResume(entry, threadId)
    }
    if (verdict.kind === 'mismatch') {
      this.input.record('chrome-extension.context-mismatch', {
        stopIndex: stop.index,
        context,
      })
      return this.autoResume(entry, threadId)
    }
    const moment = { operation: this.operation, isReady: this.ready }
    if (!isExtensionStopDue(stop.afterClick, moment)) {
      this.noteHitOutside(stop, context)
      if (!this.ready) this.recordIntervention('resume-prepare-pause')
      return this.autoResume(entry, threadId)
    }
    // Verify top-frame source identity before retiring a content-script stop so an unintended frame/source hit leaves the stop armed.
    if (
      context === 'content-script' &&
      !(await this.verifyContentScriptHit(
        entry,
        threadId,
        verdict.logical,
        epochAtStop,
      ))
    )
      return
    this.keepDeclaredPause(entry, threadId, reason, verdict.logical)
  }

  /** Journals a hit that comes before or after the moment of its stop, once per stop and side; the stop stays armed, and the run says so when it is not reached at all. Called by {@link actOnVerdict}. */
  private noteHitOutside(
    stop: LogicalExtensionStop['stop'],
    context: ExtensionBrowserContext,
  ): void {
    const side = sideOfOperation(stop.afterClick, this.operation)
    if (this.hitsOutside.get(stop.index) === side) return
    this.hitsOutside.set(stop.index, side)
    this.input.record('chrome-extension.hit-outside', {
      stopIndex: stop.index,
      path: stop.path,
      line: stop.line,
      context,
      operation: this.operation,
    })
  }

  private async autoResume(
    entry: SessionEntry,
    threadId: DebugThreadId,
  ): Promise<void> {
    try {
      await awaitResponse(
        entry.session.customRequest('continue', { threadId }),
        'the automatic continuation',
        this.abort.signal,
      )
    } catch (error) {
      this.input.record('chrome-extension.debugger-error', {
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  private keepLearnerPause(
    entry: SessionEntry,
    threadId: DebugThreadId,
    reason: string,
  ): void {
    if (!isStoppableKind(entry.kind)) return
    codebookStopLedger.recordStop(entry.session.id, false)
    this.pauseSet.open({
      sessionId: entry.session.id,
      threadId,
      context: CONTEXT_OF_KIND[entry.kind],
      reason,
      kind: 'learner',
      status: 'not-captured',
      pausedAtMs: this.now(),
    })
  }

  private keepDeclaredPause(
    entry: SessionEntry,
    threadId: DebugThreadId,
    reason: string,
    logical: LogicalExtensionStop,
  ): void {
    if (!isStoppableKind(entry.kind)) return
    const context = CONTEXT_OF_KIND[entry.kind]
    // The stop is taken at its hit, so a second thread reaching it is a repeat.
    this.registry.retire(logical)
    codebookStopLedger.recordStop(entry.session.id, true)
    const pause = this.pauseSet.open({
      sessionId: entry.session.id,
      threadId,
      context,
      reason,
      kind: 'declared',
      stopIndex: logical.stop.index,
      status: 'capturing',
      pausedAtMs: this.now(),
    })
    this.startHold(pause)
    pause.captureDone = this.capture(pause, logical, entry)
  }

  private startHold(pause: ExtensionPause): void {
    const holdMs =
      pause.context === 'service-worker'
        ? EXTENSION_WORKER_PAUSE_HOLD_MS
        : REPOSITORY_PAUSE_HOLD_TIMEOUT_MS
    const timer = setTimeout(
      () =>
        this.fail(
          new StudyError(
            'PAUSE_HOLD_EXPIRED',
            `A stop was held longer than ${holdMs / MILLISECONDS_PER_SECOND} s.`,
            undefined,
            CHROME_EXTENSION_RECOVERY.pauseHoldExpired(holdMs),
          ),
        ),
      holdMs,
    )
    // A held pause alone never keeps the editor process alive.
    timer.unref?.()
    this.holdTimers.set(pause.generation, timer)
  }

  private clearHold(pause: ExtensionPause): void {
    clearTimeout(this.holdTimers.get(pause.generation))
    this.holdTimers.delete(pause.generation)
  }

  /** Matches HTTP/HTTPS URLs or js-debug's native loopback source display spelling (`127.0.0.1꞉<port>/...` with U+A789 or ASCII `:`). */
  private isHostPageSourceRef(value: string | undefined): boolean {
    if (!value) return false
    return (
      /^https?:\/\//i.test(value) ||
      /^(?:127\.0\.0\.1|localhost)[:\uA789]\d+(?:\/|$)/i.test(value)
    )
  }

  /** True when a DAP source identity belongs to the HTTP host page rather than the extension's isolated-world content script. */
  private isHostPageSource(
    source: DebugProtocol.OutputEvent['body']['source'],
  ): boolean {
    if (!source) return false
    if (
      this.isHostPageSourceRef(source.name) ||
      this.isHostPageSourceRef(source.path)
    )
      return true
    const surface = this.input.run.surface
    if (
      surface.kind === 'content-script' &&
      surface.path &&
      (source.path?.endsWith(surface.path) ||
        source.name?.endsWith(surface.path))
    )
      return true
    return false
  }

  private async onOutput(
    entry: SessionEntry,
    body: DebugProtocol.OutputEvent['body'],
  ): Promise<void> {
    if (this.releaseBegun) return
    if (!isStoppableKind(entry.kind)) return
    if (body.category === 'telemetry') return
    if (entry.kind === 'content-script' && this.isHostPageSource(body.source))
      return
    this.output.add(CONTEXT_OF_KIND[entry.kind], body.output)
  }

  // ---------------------------------------------------------------- capture and continue

  /** Captures a declared pause and what the extension had sent up to it; a pause that ended meanwhile (the learner's continue) drops what was not read yet. */
  private async capture(
    pause: ExtensionPause,
    logical: LogicalExtensionStop,
    entry: SessionEntry,
  ): Promise<void> {
    const reading = this.input.readRequests?.(pause.pausedAtMs)
    let status: ExtensionPause['status'] = 'captured'
    try {
      pause.captured = await this.readCapture(pause, logical, entry)
      // The values are told before the requests are known: a learner who continues now keeps them.
      this.pauseSet.notify()
    } catch (error) {
      if (!this.pauseSet.isCurrent(pause)) return
      status = 'capture-failed'
      pause.captureFailure =
        error instanceof Error ? error.message : String(error)
      if (error instanceof StudyError) this.fail(error)
    }
    const requests = await reading
    if (requests) pause.requests = requests
    pause.status = status
    this.pauseSet.notify()
  }

  private async readCapture(
    pause: ExtensionPause,
    logical: LogicalExtensionStop,
    entry: SessionEntry,
  ): Promise<CapturedExtensionStop> {
    const { stop } = logical
    const assertCurrent = (): void => {
      if (this.releaseBegun || !this.pauseSet.isCurrent(pause))
        throw new Error('The extension pause changed during the capture.')
    }
    await this.input.assertSourcesUnchanged()
    assertCurrent()
    const sourceText = await this.readPinnedSource(logical)
    const stack = (await awaitResponse(
      entry.session.customRequest('stackTrace', {
        threadId: pause.threadId,
        startFrame: 0,
        levels: NODE_REPLAY_DEBUG_MAX_FRAMES,
      }),
      'the paused stack',
      this.abort.signal,
    )) as StackBody
    const frame = stack.stackFrames[0]
    if (!frame) throw new Error('The paused stack has no frame.')
    assertCurrent()
    // Confirm the top frame matches the stop's own source for every stop of a built extension and every `content-script` stop (unpacked or built).
    if (
      (this.input.run.build !== undefined ||
        pause.context === 'content-script') &&
      !(await isFrameInStopSource(frame.source?.path, stop.absolutePath))
    )
      throw new Error(FRAME_SOURCE_MISMATCH)
    assertCurrent()
    const snapshot = await captureReplayDebugSnapshot({
      stack,
      verifiedSource: {
        name: stop.path,
        text: sourceText,
        hash: stop.sha256,
        line: frame.line,
      },
      request: (command, arguments_) =>
        entry.session.customRequest(command, arguments_),
      assertCurrent,
      signal: this.abort.signal,
      workspaceRoot: this.input.workspace,
      ...(this.input.maskKnownText && {
        maskKnownText: this.input.maskKnownText,
      }),
      limits: {
        timeoutMs: NODE_REPLAY_DEBUG_CAPTURE_TIMEOUT_MS,
        maxFrames: NODE_REPLAY_DEBUG_MAX_FRAMES,
        maxVariables: NODE_REPLAY_DEBUG_MAX_VARIABLES,
        maxDepth: NODE_REPLAY_DEBUG_MAX_DEPTH,
        // A page's or worker's `this` is a host object with many members: the locals are kept before any value is expanded.
        topLevelFirst: true,
      },
    })
    // The pinned bytes and the editor's documents are checked again after the read.
    await this.readPinnedSource(logical)
    await this.input.assertSourcesUnchanged()
    assertCurrent()
    return {
      stopIndex: stop.index,
      path: stop.path,
      ...extensionStopPlace(stop, frame.line),
      context: pause.context,
      workerGeneration:
        pause.context === 'service-worker' ? this.generation : 0,
      targetUrl:
        pause.context === 'service-worker'
          ? (entry.targetUrl ?? this.input.run.surfaceUrl)
          : this.input.run.surfaceUrl,
      sha256: stop.sha256,
      capturedAtMs: this.now(),
      snapshot,
    }
  }

  /**
   * Reads the stop's file and requires the bytes pinned at `starting`.
   * @returns The text of the pinned file.
   * @throws A {@link StudyError} `SOURCE_CHANGED` when the file's hash differs.
   */
  private async readPinnedSource(
    logical: LogicalExtensionStop,
  ): Promise<string> {
    const bytes = await readFile(logical.stop.absolutePath)
    if (sha256(bytes) !== logical.stop.sha256)
      throw new StudyError(
        'SOURCE_CHANGED',
        `${logical.stop.path} changed after the run started.`,
        undefined,
        CHROME_EXTENSION_RECOVERY.sourceChanged,
      )
    return bytes.toString('utf8')
  }

  pauses(): ExtensionPauseView[] {
    return this.pauseSet.list().map((pause) => viewOfPause(pause))
  }

  async resume(
    args: ExtensionContinueArguments,
    signal: AbortSignal,
  ): Promise<void> {
    const pause = this.pauseSet.find(args)
    if (!pause || pause.resuming)
      throw new StudyError(
        'STALE_PAUSE',
        'The stop is no longer paused or its continue arguments are out of date.',
      )
    if (pause.kind === 'learner')
      throw new StudyError(
        'LEARNER_PAUSED',
        "The learner paused the extension; the learner continues it in the editor's debugger.",
        undefined,
        CHROME_EXTENSION_RECOVERY.learnerPaused,
      )
    // Claimed before any await, so a second continue of the same pause is stale.
    pause.resuming = true
    try {
      await pause.captureDone
      await this.input.assertSourcesUnchanged()
      const session = this.entries.get(pause.sessionId)?.session
      if (!session || !this.pauseSet.isCurrent(pause))
        throw new StudyError(
          'STALE_PAUSE',
          'The stop ended before it was continued.',
        )
      await awaitResponse(
        session.customRequest('continue', { threadId: pause.threadId }),
        'the continuation',
        signal,
      )
      // Only this pause ends here, and only if no answer ended it yet: the adapter's answer already closed it when the tracker saw it, and the thread's next stop may be reported before this call returns; that newer pause stays open.
      if (this.pauseSet.isCurrent(pause))
        this.resumeThreads(pause.sessionId, pause.threadId)
    } catch (error) {
      pause.resuming = false
      throw error
    }
  }

  stopsNotReached(): StopNumber[] {
    return this.registry.unretiredIndexes()
  }

  workerGeneration(): number {
    return this.generation
  }

  browserClosing(): void {
    this.browserIsClosing = true
  }

  markReady(): void {
    this.ready = true
  }

  noteOperation(clickIndex: number): void {
    this.operation = clickIndex
  }

  hitOutsideOf(stopIndex: StopNumber): ExtensionHitOutside | undefined {
    return this.hitsOutside.get(stopIndex)
  }

  beginAction(): ExtensionActionGuard {
    const watch: ActionWatch = { restarted: false }
    this.actionWatches.add(watch)
    return {
      assertCurrent: (): void => {
        if (watch.restarted)
          throw new StudyError(
            'SERVICE_WORKER_RESTARTED',
            "The extension's service worker restarted during a click.",
          )
      },
      end: (): void => {
        this.actionWatches.delete(watch)
      },
    }
  }

  // ---------------------------------------------------------------- attach, worker, arming

  /** Bounds a wait and words its timeout as the run's refusal. */
  private async waitOr<Value>(
    read: () => Value | Promise<Value>,
    description: string,
    boundMs: number,
    signal: AbortSignal,
    refusal: () => StudyError,
  ): Promise<NonNullable<Value>> {
    try {
      return await waitUntil(read, description, boundMs, signal)
    } catch (error) {
      if (error instanceof WaitTimeoutError) throw refusal()
      throw error
    }
  }

  /** Starts one `pwa-chrome` root attach with late-watch tracking so overlapping or cancelled attaches still stop every session. */
  private async startOneAttach(
    sessionName: string,
    urlFilter: string,
    signal: AbortSignal,
    refusal: () => StudyError,
  ): Promise<void> {
    const { run, workspace } = this.input
    signal.throwIfAborted()
    if (this.releaseBegun) throw refusal()
    this.pendingAttaches += 1
    let started: boolean
    try {
      started = await vscode.debug.startDebugging(
        vscode.workspace.getWorkspaceFolder(vscode.Uri.file(workspace)),
        {
          type: 'pwa-chrome',
          request: 'attach',
          name: sessionName,
          port: this.input.port,
          // The owned Chrome listens on 127.0.0.1 only; js-debug 1.93 (Cursor 3.29) races `localhost` over ::1 and 127.0.0.1 and never connected, so the address is named.
          address: LOOPBACK_ADDRESS,
          // Keep webRoot: run.root so js-debug resolves unpacked extension scripts (including extensions below workspace root) to absolute paths; map the content-script HTTP host origin away from run.root so colliding host scripts (e.g. /content.js) cannot alias extension scripts.
          webRoot: run.root,
          urlFilter,
          pathMapping: {
            ...(run.surface.kind === 'content-script' &&
            sessionName === this.name
              ? {
                  [`${new URL(run.surfaceUrl).origin}/`]:
                    '/__codebook_host_page_unmapped__/',
                }
              : {}),
            [`chrome-extension://${run.extensionId}/`]: `${run.root}/`,
          },
          ...(run.sourceMapPathOverrides === undefined
            ? {}
            : { sourceMapPathOverrides: run.sourceMapPathOverrides }),
          targetSelection: 'automatic',
          internalConsoleOptions: 'neverOpen',
        },
        // The editor would save the learner's modified documents as the session starts; a learner's document is saved by the learner alone.
        { suppressSaveBeforeStart: true },
      )
    } finally {
      this.pendingAttaches -= 1
      if (this.pendingAttaches === 0) {
        clearTimeout(this.lateWatchTimer)
        // The release began while the editor was still starting a session: drain and stop every late session now.
        if (this.releaseBegun) await this.endLateWatch()
      }
    }
    signal.throwIfAborted()
    if (!started) throw refusal()
  }

  async attach(signal: AbortSignal): Promise<void> {
    this.reportPhase('attaching')
    const { run } = this.input
    const surfaceLabel =
      run.surface.kind === 'content-script'
        ? 'content script host page'
        : `extension ${run.surface.kind}`
    const refusal = (): StudyError =>
      new StudyError(
        'SURFACE_NOT_ATTACHED',
        `The debugger could not attach to the ${surfaceLabel}.`,
      )
    const attachUrl = this.input.waitingSurfaceUrl ?? run.surfaceUrl
    await this.startOneAttach(this.name, attachUrl, signal, refusal)
    const surfaceKind = this.surfaceSessionKind()
    const surface = await this.waitOr(
      async () => this.entriesOf(surfaceKind)[0],
      'the extension surface session',
      EXTENSION_OPEN_BOUND_MS,
      signal,
      refusal,
    )
    await this.verifyPageTarget(
      surface,
      attachUrl,
      this.input.surfaceTargetId,
      refusal,
      'surface',
    )
    if (
      this.workerHostName !== undefined &&
      this.input.workerHostTargetId !== undefined
    ) {
      const manifestUrl = `chrome-extension://${run.extensionId}/manifest.json`
      const workerRefusal = (): StudyError => this.workerNotAttached()
      await this.startOneAttach(
        this.workerHostName,
        manifestUrl,
        signal,
        workerRefusal,
      )
      const helper = await this.waitOr(
        async () => this.entriesOf('worker-host')[0],
        'the extension worker helper session',
        EXTENSION_OPEN_BOUND_MS,
        signal,
        workerRefusal,
      )
      await this.verifyPageTarget(
        helper,
        manifestUrl,
        this.input.workerHostTargetId,
        workerRefusal,
        'worker helper',
      )
    }
  }

  /**
   * Ties an adopted page child (primary surface or worker helper) to its unique target id, demoting it to `other` if ambiguous or missing.
   */
  private async verifyPageTarget(
    entry: SessionEntry,
    expectedUrl: string,
    expectedTargetId: string,
    refusal: () => StudyError,
    label: 'surface' | 'worker helper',
  ): Promise<void> {
    const targets = await this.input.readTargets()
    const matchingPageIds = targets
      .filter(
        (target) =>
          target.type === 'page' &&
          withoutFragment(target.url) === withoutFragment(expectedUrl),
      )
      .map((target) => target.targetId)
    if (matchingPageIds.length === 1 && matchingPageIds[0] === expectedTargetId)
      return
    entry.kind = 'other'
    this.input.record('chrome-extension.debugger-error', {
      message:
        matchingPageIds.length === 0
          ? `The attached page could not be tied to the ${label} target; no page is open at the ${label} URL.`
          : `The attached page could not be tied to the ${label} target; another page matches the ${label} URL.`,
    })
    throw refusal()
  }

  /** How many `ServiceWorker.startWorker` commands the latest wake sent; named in the refusal. */
  private workerStartSends = 0

  /** Words the refusal of a wake that reached its deadline, with the figures an agent decides a retry by (`details.workerStartSends`, `details.wakeBoundMs`). */
  private workerNotAttached(): StudyError {
    return new StudyError(
      'SERVICE_WORKER_NOT_ATTACHED',
      `The extension's service worker did not start while ${this.input.run.surface.kind} was open.`,
      undefined,
      undefined,
      undefined,
      {
        workerStartSends: this.workerStartSends,
        wakeBoundMs: EXTENSION_WAKE_BOUND_MS,
      },
    )
  }

  async waitForWorker(signal: AbortSignal): Promise<void> {
    // `waking` exists only for a declared service-worker stop.
    if (this.input.run.stops.some((stop) => stop.context === 'service-worker'))
      this.reportPhase('waking')
    await this.wakeWorker(signal)
  }

  /**
   * Starts the extension's worker when no worker session of the surface is attached, then waits for its child session; called by {@link waitForWorker} at `waking` and by {@link ensureWorkerReady} before each click.
   * Why: the launch stops every worker so js-debug can attach, and an idle worker stops by itself later; either way nothing starts it but this, and the start is journaled as an intervention.
   * @param signal - The run's abort signal.
   * @throws {@link StudyError} `SERVICE_WORKER_NOT_ATTACHED` when no worker session appears within the wake bound.
   */
  private async wakeWorker(
    signal: AbortSignal,
    // One deadline bounds the start, its re-sends, the worker session and its verification.
    deadlineAt = performance.now() + EXTENSION_WAKE_BOUND_MS,
  ): Promise<void> {
    this.workerStartSends = 0
    if (this.entriesOf('worker').length === 0) {
      this.recordIntervention('start-worker')
      const started = await this.input.startWorker(deadlineAt, signal)
      this.workerStartSends = started.sends
      this.input.record('chrome-extension.worker-start', {
        sends: started.sends,
      })
      // The worker target never appeared: waiting for a session of it would only wait out the same deadline.
      if (!started.listed) throw this.workerNotAttached()
    }
    const worker = await this.waitOr(
      async () => {
        return this.entriesOf('worker')[0]
      },
      'the extension worker session',
      // A start that listed the worker at the deadline still gets one read.
      Math.max(1, timeLeft(deadlineAt)),
      signal,
      () => this.workerNotAttached(),
    )
    if (await this.ownershipOf(worker, signal, deadlineAt)) return
    // The worker ended while it was looked at: the one that comes next is judged by itself.
    if (timeLeft(deadlineAt) <= 0) throw this.workerNotAttached()
    await this.wakeWorker(signal, deadlineAt)
  }

  /** Looks once at whether an adopted worker is the extension's own ({@link verifyWorker}); asked by the wake and by the first hit in it, whichever comes first. */
  private ownershipOf(
    entry: SessionEntry,
    signal: AbortSignal,
    deadlineAt = performance.now() + EXTENSION_WAKE_BOUND_MS,
  ): Promise<boolean> {
    entry.ownership ??= this.verifyWorker(entry, signal, deadlineAt).catch(
      (error: unknown) => {
        // Nothing was decided: the next wake looks again.
        entry.ownership = undefined
        throw error
      },
    )
    return entry.ownership
  }

  /** Reads the browser's targets; `undefined` when the list is not answered in the time left, which is no answer at all. */
  private async readTargetsInTime(
    deadlineAt: number,
  ): Promise<readonly CdpTargetInfo[] | undefined> {
    try {
      return await this.input.readTargets(Math.max(1, timeLeft(deadlineAt)))
    } catch (error) {
      if (error instanceof FlatCdpCommandError && error.detail === 'timed out')
        return undefined
      throw error
    }
  }

  /**
   * Ties the adopted worker child to the extension's own service worker: it is kept only while the owned browser lists exactly one service-worker target of the extension's origin, at the extension's worker URL (a second worker of the extension makes the adoption ambiguous; other origins' workers are not counted).
   * Called by {@link wakeWorker} after a worker child appears; a worker child while no such single target exists is another extension's and is demoted to `other`.
   * @param entry - The worker child adopted as the extension's worker.
   * @param signal - The run's abort signal.
   * @param deadlineAt - The wake's deadline, a `performance.now()` reading; the target list is read with the time left.
   * @throws {@link StudyError} `SERVICE_WORKER_NOT_ATTACHED` when the extension's worker target is not listed by the deadline; the child is demoted only when a target list was answered and did not match, never when the deadline left no time to read it.
   */
  private async verifyWorker(
    entry: SessionEntry,
    signal: AbortSignal,
    deadlineAt: number,
  ): Promise<boolean> {
    const isAlive = (): boolean => this.entries.get(entry.session.id) === entry
    // Whether any target list was answered: a wake that ran out of time without one has seen nothing that contradicts the child.
    let listAnswered = false
    // The target list can trail the worker's child session, so it is polled within the wake deadline before the child is demoted.
    await this.waitOr(
      async () => {
        const origin = `chrome-extension://${this.input.run.extensionId}/`
        const listed = await this.readTargetsInTime(deadlineAt)
        if (listed === undefined) return false
        listAnswered = true
        // The answer is about the worker that runs now, which is no longer this one.
        if (!isAlive()) return true
        const workers = listed.filter(
          (target) =>
            target.type === 'service_worker' &&
            normalizedUrl(target.url).startsWith(origin),
        )
        // Exactly the extension's worker among the extension's own: js-debug's child names no target id, so a second worker of the extension could be the one adopted; another origin's worker (a component extension, a web worker) is never the extension's. Chrome lists the url encoded and normalized, so both sides are compared normalized.
        return (
          workers.length === 1 &&
          normalizedUrl(workers[0]?.url ?? '') ===
            normalizedUrl(entry.targetUrl ?? '')
        )
      },
      "the extension's service worker target to be the only one of the extension listed",
      // One read happens even when the deadline has passed.
      Math.max(1, timeLeft(deadlineAt)),
      signal,
      () => {
        // No answered read means no evidence against the child: it stays a worker so a later wake can verify it.
        if (!listAnswered) return this.workerNotAttached()
        entry.kind = 'other'
        this.input.record('chrome-extension.debugger-error', {
          message:
            "A worker child of the surface is not the extension's service worker and is ignored.",
        })
        return this.workerNotAttached()
      },
    )
    return isAlive()
  }

  async registerStops(signal: AbortSignal): Promise<void> {
    this.reportPhase('arming')
    this.registry.arm()
    // The adapter keeps a stop whose script is not loaded and places it as the script comes; a script that comes before the adapter heard of the stop runs past it.
    await this.waitOr(
      () =>
        this.registry.logical.every(
          (logical) =>
            logical.stop.context !== 'page' ||
            this.sessionsOf('page').some((session) =>
              this.registry.isKnownTo(logical, session),
            ),
        ),
      'the declared stops to be known to the debugger',
      EXTENSION_WAKE_BOUND_MS,
      signal,
      () => this.firstUnboundRefusal(),
    )
  }

  async armStops(signal: AbortSignal): Promise<void> {
    if (this.registry.logical.length === 0) {
      this.reportPhase('arming')
      this.registry.arm()
    }
    await this.waitOr(
      () => this.assertAllBound(),
      'the declared stops to be verified',
      EXTENSION_WAKE_BOUND_MS,
      signal,
      () => this.firstUnboundRefusal(),
    )
  }

  /** Whether every stop is verified in its context; a stop the adapter refused fails at once. */
  private assertAllBound(): boolean {
    let allBound = true
    for (const logical of this.registry.logical) {
      // A stop that the opening took has no breakpoint any more.
      if (logical.retired) continue
      const state = this.registry.bindingOf(
        logical,
        this.sessionsOf(logical.stop.context),
      )
      if (state === 'refused') throw this.notBound(logical)
      if (state === 'pending') allBound = false
    }
    return allBound
  }

  private notBound(logical: LogicalExtensionStop): StudyError {
    const { index, context } = logical.stop
    return new StudyError(
      'STOP_NOT_BOUND',
      `Stop ${index} could not be set in the ${extensionContextLabel(context)}.`,
    )
  }

  /** Whether a logical stop is currently unbound or withdrawn after a restart or reload. */
  private isStopUnbound(entry: LogicalExtensionStop): boolean {
    if (
      this.registry.bindingOf(entry, this.sessionsOf(entry.stop.context)) !==
      'bound'
    )
      return true
    if (entry.stop.context === 'service-worker')
      return this.unverifiedWorkerStops.has(entry.stop.index)
    return (
      entry.stop.context === 'content-script' &&
      this.unverifiedContentStops.has(entry.stop.index)
    )
  }

  /** The refusal for the first stop (optionally restricted to one context) that is still not verified when the bound ends. */
  private firstUnboundRefusal(context?: ExtensionBrowserContext): StudyError {
    const logical = this.registry.logical.find(
      (entry) =>
        !entry.retired &&
        (context === undefined || entry.stop.context === context) &&
        this.isStopUnbound(entry),
    )
    if (!logical) return this.workerNotAttached()
    const hasWorker = this.entriesOf('worker').length > 0
    return logical.stop.context === 'service-worker' && !hasWorker
      ? this.workerNotAttached()
      : this.notBound(logical)
  }

  async ensureWorkerReady(signal: AbortSignal): Promise<void> {
    // After a host reload, require any unretired content-script stops to be re-verified before the next action (never auto-reloading).
    if (
      this.input.run.surface.kind === 'content-script' &&
      this.registry.logical.some(
        (entry) => !entry.retired && entry.stop.context === 'content-script',
      ) &&
      !this.contentStopsBound()
    ) {
      await this.waitOr(
        () => this.contentStopsBound(),
        'the content-script stops to be verified',
        EXTENSION_WAKE_BOUND_MS,
        signal,
        () => this.firstUnboundRefusal('content-script'),
      )
    }
    if (!this.needsWorkerDebugger()) return
    // The worker went idle: Codebook starts it again before the click.
    await this.wakeWorker(signal)
    await this.waitOr(
      () => this.workerStopsBound(),
      'the worker stops to be verified',
      EXTENSION_WAKE_BOUND_MS,
      signal,
      () => this.firstUnboundRefusal('service-worker'),
    )
  }

  // ---------------------------------------------------------------- bookkeeping and release

  interventions(): readonly ExtensionIntervention[] {
    return this.interventionList
  }

  recordIntervention(kind: string): void {
    const time = new Date(this.now()).toISOString()
    this.interventionList.push({ kind, time })
    this.input.record('chrome-extension.intervention', { kind, time })
  }

  /**
   * Releases the run once and, on every call, retries any session whose stop failed (also one the pending attach started late).
   * @throws The editor's error for the first session that did not stop.
   */
  async release(): Promise<void> {
    await this.releaser.run()
    try {
      await this.stopKnownSessions()
    } catch (error) {
      // A retried stop that fails again is journaled like the first, then still reaches the caller.
      this.recordStopFailure(error)
      throw error
    }
  }

  /** Removes the breakpoints, ends the sessions this run started and stops listening; a session that would not stop is journaled as a debugger error and rethrown after the listeners are disposed; repeatable after a failure. */
  private async releaseOwned(): Promise<void> {
    this.releaseBegun = true
    this.abort.abort()
    for (const timer of this.holdTimers.values()) clearTimeout(timer)
    this.holdTimers.clear()
    this.output.finish()
    this.registry.removeAll()
    try {
      await this.stopKnownSessions()
    } catch (error) {
      // The failure is journaled where the run's other debugger failures go, then still reaches the caller; a repeat release runs again.
      this.recordStopFailure(error)
      throw error
    } finally {
      // Listeners go in every case: a failed stop never leaves them alive; any pending attach keeps them, for a bounded time, until all settles (see endLateWatch).
      if (this.pendingAttaches > 0) this.armLateWatchBound()
      else this.disposeListeners()
    }
  }

  private recordStopFailure(error: unknown): void {
    this.input.record('chrome-extension.debugger-error', {
      message: error instanceof Error ? error.message : String(error),
    })
  }

  /**
   * Asks the editor to stop every session of this run not yet confirmed stopped, draining newly discovered children that arrive during shutdown.
   * An id is marked stopped only after its stop succeeded, so a later call retries a failed one.
   * @throws The editor's error for the first session that did not stop; every other session was still asked to stop.
   */
  private async stopKnownSessions(): Promise<void> {
    const attemptedThisCall = new Set<DebugSessionId>()
    let firstFailure: unknown
    let hasFailure = false
    for (;;) {
      const known = new Map(this.startedSessions)
      for (const entry of this.entries.values())
        known.set(entry.session.id, entry.session)
      const pending = [...known.values()].filter(
        (session) =>
          !this.stoppedSessionIds.has(session.id) &&
          !attemptedThisCall.has(session.id),
      )
      if (pending.length === 0) break
      for (const session of pending) attemptedThisCall.add(session.id)
      const results = await Promise.allSettled(
        pending.map((session) => this.stopOnce(session)),
      )
      if (!hasFailure) {
        const failure = results.find((result) => result.status === 'rejected')
        if (failure?.status === 'rejected') {
          hasFailure = true
          firstFailure = failure.reason
        }
      }
    }
    if (hasFailure) throw firstFailure
  }

  /** Stops one session, sharing the stop already in flight for it, so overlapping stop paths ask the editor once; a failed stop is forgotten when it settles, so a later call retries it. */
  private stopOnce(session: vscode.DebugSession): Promise<void> {
    const inFlight = this.stopsInFlight.get(session.id)
    if (inFlight) return inFlight
    const stop = stopRunDebugSessions([session], (target) =>
      vscode.debug.stopDebugging(target),
    )
      .then(() => {
        this.stoppedSessionIds.add(session.id)
      })
      .finally(() => this.stopsInFlight.delete(session.id))
    this.stopsInFlight.set(session.id, stop)
    return stop
  }

  /** Bounds how long the listeners wait for an attach that never settles after the release began; at the bound the known sessions are stopped once more and the listeners go. */
  private armLateWatchBound(): void {
    // A repeated release re-arms the one bound; the earlier timer never fires on its own.
    clearTimeout(this.lateWatchTimer)
    this.lateWatchTimer = setTimeout(
      () => void this.endLateWatch(),
      CHROME_EXTENSION_STOP_DEADLINE_MS,
    )
    // The bound alone never keeps the editor process alive.
    this.lateWatchTimer.unref?.()
  }

  /** Stops the sessions the pending attach started after the release began, journals a failed stop (a later release retries it), and disposes the listeners the release left for it. */
  private async endLateWatch(): Promise<void> {
    try {
      await this.stopKnownSessions()
    } catch (error) {
      this.recordStopFailure(error)
    } finally {
      this.disposeListeners()
    }
  }

  private disposeListeners(): void {
    if (this.listenersDisposed) return
    this.listenersDisposed = true
    this.tracker.dispose()
    this.termination.dispose()
    this.sessionStarts.dispose()
  }
}

/**
 * Milliseconds left until a wake's deadline, never below zero.
 * Called by the wake of {@link VscodeChromeExtensionDebugger} for each wait that shares the wake's one deadline.
 * @param deadlineAt - A `performance.now()` reading.
 * @example
 * timeLeft(performance.now() + 3_000) // => about 3000
 */
function timeLeft(deadlineAt: number): number {
  return Math.max(0, deadlineAt - performance.now())
}

/**
 * Normalizes a url the way Chrome lists it (encoded, dot segments resolved), so a manifest path and a listed target compare equal; an unparsable value is returned as given.
 * Called by the worker tie of {@link VscodeChromeExtensionDebugger}.
 */
function normalizedUrl(url: string): string {
  try {
    return new URL(url).href
  } catch {
    return url
  }
}

/**
 * Creates the editor-backed debugger of one chrome-extension run.
 * Called by the run's dependencies when its preparation starts; nothing attaches until the run calls `attach`.
 * @param input - The run id, the resolved run, the owned browser's port and surface, and the journal.
 * @param pauses - The run's open pauses, which the debugger of its server shares.
 * @returns The debugger, listening to the editor's debug sessions of this run only.
 * @example
 * const debug = createVscodeChromeExtensionDebugger({ runId, workspace, run, port, surfaceTargetId, readTargets, startWorker, assertSourcesUnchanged, roots, record })
 * await debug.attach(signal)
 */
export function createVscodeChromeExtensionDebugger(
  input: ExtensionDebuggerInput,
  pauses = new ExtensionPauseSet(),
): ChromeExtensionDebugger {
  return new VscodeChromeExtensionDebugger(input, pauses)
}
