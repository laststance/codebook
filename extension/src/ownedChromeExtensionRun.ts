import { setTimeout as delay } from 'node:timers/promises'

import type {
  ChromeExtensionActionExecutor,
  ExtensionClickReceipt,
  ExtensionExecutorInput,
} from './chromeExtensionActionExecutor'
import type { ChromeExtensionConfiguration } from './chromeExtensionConfigSchemas'
import type {
  ChromeExtensionViewport,
  ChromeExtensionViewportFactory,
  ExtensionBuildFacts,
  ExtensionPreparationPhase,
  ExtensionStopContext,
  OwnedExtensionBrowser,
  ExtensionMissedStop,
  ResolvedExtensionClick,
  ResolvedExtensionDeclaration,
  ResolvedExtensionHostCandidate,
  ResolvedExtensionHostPage,
  ResolvedExtensionRun,
  ResolvedExtensionServer,
  ResolvedExtensionServerStop,
  ResolvedExtensionStop,
} from './chromeExtensionContracts'
import type {
  ChromeExtensionDebugger,
  ExtensionActionGuard,
  ExtensionContinueArguments,
  ExtensionDebuggerInput,
  ExtensionPauseState,
  ExtensionPauseView,
} from './chromeExtensionDebugger'
import { ExtensionHistoryPauseTracker } from './chromeExtensionHistoryPauseTracker'
import type {
  ChromeExtensionHistorySink,
  ExtensionHistoryResultFacts,
} from './chromeExtensionHistorySink'
import {
  buildExtensionObserved,
  createExtensionObservationReader,
  extensionObservationResult,
  observeAfterLastClick,
  type ExtensionObservationReader,
  waitUntilExtensionSettled,
} from './chromeExtensionObservation'
import { ExtensionPauseSet, viewOfPause } from './chromeExtensionPauseSet'
import {
  CHROME_EXTENSION_STOP_DEADLINE_MS,
  EXTENSION_ANSWER_POLL_MS,
  EXTENSION_DOCUMENT_BOUND_MS,
  EXTENSION_HISTORY_OPERATION_TITLE_LIMIT_CHARS,
  EXTENSION_HISTORY_TEXT_LIMIT_CHARS,
  EXTENSION_NOT_READY_RECOVERY,
  EXTENSION_OPENING_BOUND_MS,
  EXTENSION_OBSERVE_SETTLE_MS,
  EXTENSION_OPENING_QUIET_MS,
  EXTENSION_STEP_REQUEST_TIMEOUT_MS,
  EXTENSION_OUTPUT_EVENT_LIMIT,
  EXTENSION_PIN_CAPTURE_TIMEOUT_MS,
  EXTENSION_STOP_WORKERS_BOUND_MS,
  MILLISECONDS_PER_SECOND,
  REPOSITORY_RUN_TIMEOUT_MS,
  REPOSITORY_SETUP_TIMEOUT_MS,
} from './constants'
import type {
  CdpSessionId,
  OperationNumber,
  RunId,
  StopNumber,
} from './domainTypes'
import { StudyError } from './errors'
import {
  ExtensionApiServer,
  type ExtensionServerParts,
} from './extensionApiServer'
import { REFUSED_OPERATION_CODES } from './extensionOperation'
import { ExtensionRequestRecorder } from './extensionRequestRecorder'
import type { ExtensionSource } from './extensionSource'
import type { resolveChromeExtensionRun } from './resolveChromeExtensionRun'
import type {
  ChromeExtensionClickAnswer,
  ChromeExtensionObserved,
  ChromeExtensionOutputLine,
  ChromeExtensionPhase,
  ChromeExtensionRunInput,
  ChromeExtensionRuntime,
  ChromeExtensionView,
} from './runtime'
import type { ViewportRecordingObserver } from './runtimeSupport/browserViewport'
import type { OwnedBrowserLaunchOptions } from './runtimeSupport/ownedExtensionBrowser'
import {
  readCdpString,
  readCdpTargets,
} from './runtimeSupport/utils/cdpFieldReaders'
import type { ApiServerStep } from './utils/apiServerRefusalOf'
import { causeRootsFor } from './utils/causeRootsFor'
import { classifyChromeExtensionFailure } from './utils/classifyChromeExtensionFailure'
import { createExtensionBuildError } from './utils/createExtensionBuildError'
import { createKnownValueMask } from './utils/createKnownValueMask'
import { createTypedSecretMask } from './utils/createTypedSecretMask'
import { cutTextToLength } from './utils/cutTextToLength'
import {
  chromeExtensionFailureNextStep,
  describeChromeExtensionFailure,
  describeChromeExtensionViewStatus,
} from './utils/describeChromeExtensionStatus'
import { extensionContextLabel } from './utils/extensionContextLabel'
import { extensionServerRefusalOf } from './utils/extensionServerRefusalOf'
import { hiddenRunError } from './utils/hiddenRunError'
import { hideInputTexts, type ExtensionAction } from './utils/hideInputTexts'
import type { ExtensionObservedRawRead } from './utils/maskExtensionObservedRead'
import { maskFactString } from './utils/maskFactString'
import { projectBuildAllowanceMs } from './utils/projectBuildAllowanceMs'
import type { StorageOwnerIdentity } from './utils/readRecordedOwner'
import type { PreparedTextState } from './utils/redactPreparedTexts'
import { redactSecretText } from './utils/redactSecretText'
import { resolveExtensionServer } from './utils/resolveExtensionServer'
import type { RunClock } from './utils/runningTimeLimit'
import { hidePrivateRoots } from './utils/sanitizeCause'
import { secretInputTexts } from './utils/secretInputTexts'
import { shownActionTitles } from './utils/shownActionTitles'
import { shownSurfaceOf } from './utils/shownSurfaceOf'
import {
  startContentScriptHostServer,
  type ContentScriptHostServer,
} from './utils/startContentScriptHostServer'
import { stripTerminalControls } from './utils/stripTerminalControls'
import { startUnpausedClock, type UnpausedClock } from './utils/unpausedClock'
import { untilAborted } from './utils/untilAborted'
import { waitUntilPausesCaptured } from './utils/waitUntilPausesCaptured'
import { withoutFragment } from './utils/withoutFragment'
import { withPausableDeadline } from './utils/withPausableDeadline'
import { withTrimmedForm } from './utils/withTrimmedForm'

/** What the run's own timings default to; a test names shorter ones. */
export type ChromeExtensionRunTimings = {
  /** The whole run's limit without the time of a build; {@link REPOSITORY_RUN_TIMEOUT_MS}. */
  runMs?: number
  /** The limit from the start to `ready`; {@link REPOSITORY_SETUP_TIMEOUT_MS}. */
  setupMs?: number
  settleMs?: number
  pollMs?: number
  boundMs?: number
  readTimeoutMs?: number
}

/** What the run needs from outside, injected so the whole state machine runs against fakes: the pre-launch checks, the owned browser, the debugger, the executor and the editor's view of sources and debug sessions. */
export type ChromeExtensionRunDependencies = {
  clock: RunClock
  resolveRun: typeof resolveChromeExtensionRun
  /**
   * Prepares the source of a run whose adapter builds the extension (the run's `building` phase). Absent for a product that cannot build; an unpacked run never calls it.
   * Rejects with the build's own typed error after removing what it made; the folder of a prepared source is removed by `dispose`.
   */
  prepareSource?(input: {
    repositoryRoot: string
    configuration: ChromeExtensionConfiguration
    /** Ends the build; the build then settles with the stop error, or with the tracked-file refusal when it changed a file. */
    signal: AbortSignal
    /** Tells what builds, just before the build starts. */
    onBuilding(buildingWith: string): void
  }): Promise<{ source: ExtensionSource; dispose(): Promise<void> }>
  launchBrowser(
    options: OwnedBrowserLaunchOptions,
  ): Promise<OwnedExtensionBrowser>
  /** Starts the loopback host page server for a `content-script` surface; defaults to {@link startContentScriptHostServer}. */
  startHostPageServer?(
    hostPage: ResolvedExtensionHostPage,
  ): Promise<ContentScriptHostServer>
  createDebugger(
    input: ExtensionDebuggerInput,
    pauses: ExtensionPauseSet,
  ): ChromeExtensionDebugger
  /** Makes what the extension's own server runs with; absent for a product that starts none. */
  createServerParts?(): Promise<ExtensionServerParts>
  createExecutor(input: ExtensionExecutorInput): ChromeExtensionActionExecutor
  /** Makes the source check of one resolved run: refuses with `SOURCE_CHANGED` while the disk or an open editor document differs from the pinned bytes. */
  createSourceCheck(run: ResolvedExtensionRun): () => void | Promise<void>
  /** Tells once when the learner (or the editor) ended the run's root debug session; returns the unsubscribe. */
  watchDebugSessionEnd(runId: RunId, listener: () => void): { dispose(): void }
  chromeExecutable: string
  profileRoot: string
  readOwner(): Promise<StorageOwnerIdentity>
  timings?: ChromeExtensionRunTimings
}

/** Everything {@link createOwnedChromeExtensionRun} is given. */
type OwnedChromeExtensionRunInput = ChromeExtensionRunInput & {
  /** The opened repository's canonical folder. */
  workspace: string
  dependencies: ChromeExtensionRunDependencies
  /** Creates the Application view; absent → the run goes on without one. */
  createViewport?: ChromeExtensionViewportFactory
  /** The Chrome the run launches, as `--version` reports it; the history's header names it. */
  chromeVersion?: string
}

/** How a run ends; the first one wins. */
type RunEnding =
  | { kind: 'completed' }
  | { kind: 'stopped' }
  | { kind: 'failed'; error: StudyError }

/**
 * What the cleanup already closed; a stuck step that publishes a different one later gets that one closed.
 * Only the viewport and the browser can come late: {@link OwnedChromeExtensionRun}'s preparation publishes each just before an `assertAccepting` check, while the debugger, the executor and every cleanup handle follow such a check with no wait between.
 */
type HandledResources = {
  browser: OwnedExtensionBrowser | undefined
  viewport: ChromeExtensionViewport | undefined
  hostServer: ContentScriptHostServer | undefined
}

/** The preparation phases that the Application view counts as steps. */
type ShownPhase = ExtensionPreparationPhase | 'opened' | 'starting-server'

/** The sentence of each preparation phase for the viewport's "Preparing" body. */
const PREPARING_SENTENCE: Record<ShownPhase, string> = {
  'starting-server': "Starting the extension's server",
  launching: 'Starting the test browser',
  installing: 'Installing the extension',
  opening: 'Opening the extension',
  attaching: 'Attaching the debugger',
  waking: 'Waiting for the service worker',
  arming: 'Setting stops',
  opened: 'Starting the extension',
}

/**
 * What built the extension, without how long the build took: the time is the live run's fact, and a saved history names only what built. Called when {@link OwnedChromeExtensionRun} begins its history.
 * @param build - The build of this run.
 * @returns The tool with its version, or the folder and script of the project's own build.
 * @example builtWith({ tool: 'wxt', version: '0.21.4', durationMs: 900 }) // => { tool: 'wxt', version: '0.21.4' }
 */
function builtWith({ durationMs: _durationMs, ...facts }: ExtensionBuildFacts) {
  return facts
}

/** The click errors that refuse one call and leave the run `ready` (nothing was consumed). */
const REFUSED_CLICK_CODES: readonly string[] = [
  'SELECTOR_NOT_FOUND',
  'SERVICE_WORKER_NOT_ATTACHED',
  ...REFUSED_OPERATION_CODES,
]

/** Turns anything thrown into the run's typed error. */
function asStudyError(error: unknown): StudyError {
  return error instanceof StudyError
    ? error
    : new StudyError(
        'RUNTIME_FAILED',
        'The extension run failed.',
        error instanceof Error ? error.message : String(error),
      )
}

/**
 * The lifecycle of one chrome-extension run: resolves and checks the declaration, launches the owned Chrome, attaches the editor's debugger, arms the stops, performs one declared click per call, observes the result and cleans up through one path.
 * Created by {@link createOwnedChromeExtensionRun}; the service drives it through {@link ChromeExtensionRuntime} and reads {@link OwnedChromeExtensionRun.view}.
 */
class OwnedChromeExtensionRun implements ChromeExtensionRuntime {
  readonly id: RunId
  private readonly listeners = new Set<() => void>()
  private readonly abort = new AbortController()
  private readonly observationAbort = new AbortController()
  private readonly roots: ReturnType<typeof causeRootsFor>
  /** Why the Application view could not be opened, masked and root-hidden; absent while it opened or no editor offers one. */
  private viewUnavailable?: string
  private readonly timings: ChromeExtensionRunTimings
  private readonly outputs: ChromeExtensionOutputLine[] = []
  private readonly captures: ChromeExtensionView['captures'] = []
  /** Where each click's prepared input texts stand, by click then input (zero-based). */
  private readonly inputStates: PreparedTextState[][] = []
  /** One sentence for each text or choice that its control did not simply keep. */
  private readonly valueNotes: string[] = []
  private readonly pinnedGenerations = new Set<number>()
  /** The run's history once it started; `undefined` before, and for a run that goes on unrecorded. */
  private history: ChromeExtensionHistorySink | undefined
  /** What the history was told of the debugger's pauses; created with the history, once the declaration resolved. */
  private historyPauses: ExtensionHistoryPauseTracker | undefined
  private stage: ChromeExtensionPhase = 'starting'
  private launchedAtMs: number | undefined
  /** Settles when a cleanup left a step that ignored its abort behind at the stop bound, so {@link OwnedChromeExtensionRun.prepare} answers then instead of waiting on that step. */
  private readonly stepsLeftBehind: Promise<void>
  private resolveStepsLeftBehind: () => void = () => undefined
  private resolved: ResolvedExtensionRun | undefined
  private hostServer: ContentScriptHostServer | undefined
  private documentGeneration = 1
  /** Last committed main-frame `loaderId` on a `content-script` surface so reloads advance `documentGeneration` once per real document commit (never for pre-commit `beforeunload` pauses). */
  private lastCommittedLoaderId?: string
  /** True while a `reload` action is in flight before its new main-frame loader has been confirmed committed. */
  private reloadInFlight = false
  private reloadCommittedInFlight = false
  /** Serializes pause-history syncing when a pause opens mid-reload and queries `Page.getFrameTree` to verify whether a new loader committed. */
  private pauseSyncChain: Promise<void> = Promise.resolve()
  private pauseSyncPending = 0
  /** Set once `cleanup` finishes draining or detaches `pauseSyncChain` at the stop bound so late CDP replies never mutate generation or history. */
  private pauseSyncDetached = false
  private readonly knownDeclaredGenerations = new Set<number>()
  /** True when `OwnedChromeExtensionRun` ran `browser.stopWorkers` after initial content-script load and before debugger attach. */
  private stoppedWorkersBeforeAttach = false
  private browser: OwnedExtensionBrowser | undefined
  private debug: ChromeExtensionDebugger | undefined
  /** Every open pause of the run, the server's among them. */
  private readonly pauses = new ExtensionPauseSet()
  /** The extension's own server; absent for a run that declares none. */
  private server: ExtensionApiServer | undefined
  /** The values of the server's `.env` files, which its code can hold and print. */
  private serverValues: readonly string[] = []
  /** Reads the values of the server's `.env` files and adds them to the hidden ones; set once a server is declared. */
  private readServerValues?: () => Promise<void>
  /** What the learner typed for the extension's storage, by key. */
  private typedValues: ReadonlyMap<string, string> = new Map()
  /** The process of a server that could not be confirmed gone. */
  private serverLeft: number | undefined
  /** Hides those values and the ones that the learner typed. */
  private readonly maskGiven = createKnownValueMask(() => this.givenValues())
  private readonly maskTyped = createTypedSecretMask(() =>
    secretInputTexts(this.actions(), this.inputStates),
  )
  /** Hides in a text what nobody may read: what the run was given, and what an action typed into a field that takes a secret. */
  private readonly maskKnown = (text: string): string =>
    this.maskTyped(this.maskGiven(text))
  private executor: ChromeExtensionActionExecutor | undefined
  private reader: ExtensionObservationReader | undefined
  private viewport: ChromeExtensionViewport | undefined
  private surfaceSessionId: CdpSessionId | undefined
  private surfaceAttached = false
  /** The operation that began last: 0 is the opening, -1 before it. */
  private operationBegun = -1
  /** What the popup or page and its worker send; none for a content script's page. */
  private requests: ExtensionRequestRecorder | undefined
  /** The attachment of the view that began with the surface's own document. */
  private surfaceView: Promise<void> | undefined
  private surfaceGone = false
  /** Set when the test browser's connection or process ended without the run's own close. */
  private browserGone = false
  private sourceCheck: (() => void | Promise<void>) | undefined
  private actionGuard: ExtensionActionGuard | undefined
  private lastReceipt: ExtensionClickReceipt | undefined
  private clicksPerformed = 0
  /** The latest action whose call has answered; its work can still go on, and only its end counts it as performed. */
  private lastBegunClick = 0
  /** The latest action whose own steps all went through, known up to a second before its call answers. */
  private lastEndedClick = 0
  private clickInFlight: number | undefined
  private workPending = false
  private beforeRead: ExtensionObservedRawRead | undefined
  private observed: ChromeExtensionObserved | null | undefined
  private result: 'complete' | 'partial' | undefined
  private runFailure: StudyError | undefined
  /** What the close of a browser a late step brought up reported ({@link closeIfNew}); merged into a late close of the run's own browser. */
  private lateBrowserCloseResult:
    NonNullable<ChromeExtensionView['cleanup']> | undefined
  private cleanupResult: ChromeExtensionView['cleanup']
  private outputsDropped = 0
  private ending: RunEnding | undefined
  private endingPromise: Promise<void> | undefined
  /** The pending stop of a run that was building; a later stop in that phase returns it instead of arming a second bound. */
  private buildStopPromise: Promise<void> | undefined
  private stepsPromise: Promise<void> | undefined
  private cancelRunTimer: (() => void) | undefined
  private cancelSetupTimer: (() => void) | undefined
  /** Ends the build only; a stop during `building` uses it before the run commits its ending. */
  private readonly buildAbort = new AbortController()
  /** Settles, never rejecting, with the build's typed failure or `undefined` once the build step ended; set while the run builds. */
  private buildSettled: Promise<StudyError | undefined> | undefined
  /** What the build step said it builds with, just before it started. */
  private buildingWith: string | undefined
  /** Whether the box for a typed value stands open. */
  private asksForValue = false
  /** What the build made, once built. */
  private buildFacts: ExtensionBuildFacts | undefined
  /** Removes the build folder; set once the source is prepared. */
  private disposeSource: (() => Promise<void>) | undefined
  /** The stop bound a stop admitted during `building` already armed; the cleanup continues under it instead of arming a second one. */
  private admittedStopBound:
    { passed: Promise<false>; cancel: () => void } | undefined
  /** The cancels of the pause pins' capture timers still running; the cleanup ends them. */
  private readonly pinTimerCancels = new Set<() => void>()
  private lastViewportText: string | undefined
  private readonly cleanups: { dispose(): void }[] = []

  constructor(private readonly input: OwnedChromeExtensionRunInput) {
    this.stepsLeftBehind = new Promise<void>((resolve) => {
      this.resolveStepsLeftBehind = resolve
    })
    this.id = input.runId
    this.roots = input.privateRoots ?? causeRootsFor([], input.workspace)
    this.timings = input.dependencies.timings ?? {}
  }

  // ------------------------------------------------------------------ view

  /** What the run shows the service. */
  view(): ChromeExtensionView {
    const pauses = this.openPauses()
    const declaredCount = this.resolved
      ? declaredStopsOf(this.resolved).length
      : this.input.configuration.stops.length
    return {
      phase: this.derivedPhase(pauses.length > 0),
      ...(this.stage === 'building' && this.buildingWith !== undefined
        ? { buildingWith: this.buildingWith }
        : {}),
      ...(this.asksForValue && { asksForValue: true as const }),
      ...(this.buildFacts === undefined ? {} : { build: this.buildFacts }),
      ...this.extensionView(),
      procedure: this.procedureView(),
      ...this.performedView(),
      pauses,
      inputStates: this.inputStates.map((states) => [...states]),
      captures: [...this.captures],
      stopsDeclared: declaredCount,
      stopsNotReached: this.stopsNotReached(),
      ...this.missedStopsView(),
      ...(this.server && { apiServer: this.server.view() }),
      ...(this.requests?.operations && { requests: this.requests.operations }),
      ...(this.result && { result: this.result }),
      ...(this.observed !== undefined && { observed: this.observed }),
      claimable: this.isClaimable(),
      interventions: this.debug?.interventions() ?? [],
      outputs: [...this.outputs],
      outputsDropped: this.outputsDropped,
      ...(this.viewUnavailable !== undefined && {
        viewUnavailable: this.viewUnavailable,
      }),
      ...(this.runFailure && { runFailure: this.runFailure }),
      ...(this.cleanupResult && {
        cleanup: {
          ...this.cleanupResult,
          ...(this.serverLeft === undefined
            ? {}
            : { serverLeft: this.serverLeft }),
        },
      }),
    }
  }

  /** What the performed operations left to tell: the inputs that their controls did not simply keep, and the answer of the latest one. */
  private performedView(): Pick<
    ChromeExtensionView,
    'valueNotes' | 'lastClick'
  > {
    return {
      ...(this.valueNotes.length > 0 && { valueNotes: [...this.valueNotes] }),
      ...(this.lastReceipt && { lastClick: this.answerOf(this.lastReceipt) }),
    }
  }

  /** Every open pause, also one of the server before the test browser runs. */
  private openPauses(): ExtensionPauseView[] {
    return this.debug?.pauses() ?? this.pauses.list().map(viewOfPause)
  }

  /** The 1-based numbers of the declared stops that were not shown, those of the extension and those of its server. */
  private stopsNotReached(): StopNumber[] {
    const { debug, server } = this
    if (debug === undefined)
      return this.input.configuration.stops.map((_stop, index) => index + 1)
    return [
      ...debug.stopsNotReached(),
      ...(server?.stopsNotReached() ?? []),
    ].toSorted((left, right) => left - right)
  }

  /** Names the reason of each stop that the run ended without. */
  private missedStopsView(): Pick<ChromeExtensionView, 'stopsMissed'> {
    const stopsMissed = this.missedStops()
    return this.ending === undefined || stopsMissed.length === 0
      ? {}
      : { stopsMissed }
  }

  /** The stops not reached so far, each with what is known of its line. */
  private missedStops(): ExtensionMissedStop[] {
    const { debug, server } = this
    if (debug === undefined) return []
    return this.stopsNotReached().map((stop) => ({
      stop,
      reason:
        debug.hitOutsideOf(stop) ??
        server?.whyMissed(stop) ??
        this.unseenReasonOf(stop),
    }))
  }

  /** Tells a line that was not seen to run from one whose operation never came, as when the learner stops the run before it. */
  private unseenReasonOf(
    stopIndex: StopNumber,
  ): 'operation-not-performed' | 'not-seen' {
    const stop = this.input.configuration.stops[stopIndex - 1]
    // A stop that names no operation waits for the first click.
    return (stop?.afterClick ?? 1) > this.operationBegun
      ? 'operation-not-performed'
      : 'not-seen'
  }

  /** Whether the extension's own code runs for the learner: from its opening under the debugger to the read of the result. */
  private get isLive(): boolean {
    return (
      this.stage === 'opened' ||
      this.stage === 'ready' ||
      this.stage === 'observing'
    )
  }

  /** The phase the service reads: `paused` while any pause is open once the extension runs for the learner. */
  private derivedPhase(hasOpenPause: boolean): ChromeExtensionPhase {
    return this.isLive && hasOpenPause ? 'paused' : this.stage
  }

  /** The extension block, once the pre-launch checks resolved it. */
  private extensionView(): Pick<ChromeExtensionView, 'extension'> {
    const { resolved } = this
    if (resolved === undefined) return {}
    return {
      extension: {
        id: resolved.extensionId,
        surface: { ...resolved.surface, url: resolved.surfaceUrl },
        ...tabView(resolved.tab),
        manifest: {
          name: resolved.manifestName,
          permissions: resolved.permissions,
          hostPermissions: resolved.hostPermissions,
        },
      },
    }
  }

  /** The values that the run was given and nobody may read: what the learner typed, and what the server's `.env` files hold. */
  private givenValues(): ReadonlySet<string> {
    return new Set([
      ...this.serverValues,
      ...[...this.typedValues.values()].flatMap(withTrimmedForm),
    ])
  }

  /** Clicks performed of declared, and the click whose call has not settled. */
  private procedureView(): ChromeExtensionView['procedure'] {
    return {
      clicksDeclared:
        this.resolved?.clicks.length ?? this.input.configuration.clicks.length,
      clicksPerformed: this.clicksPerformed,
      ...(this.clickInFlight === undefined
        ? {}
        : { clickInFlight: this.clickInFlight }),
      ...(this.workPending && { clickWorkPending: true }),
    }
  }

  /** `true` only for a completed run whose observation was read. */
  private isClaimable(): boolean {
    return (
      this.stage === 'completed' &&
      Boolean(this.observed) &&
      this.observed !== null &&
      this.observed !== undefined &&
      extensionObservationResult(this.observed) !== 'unavailable'
    )
  }

  onDidChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener)
    return { dispose: (): void => void this.listeners.delete(listener) }
  }

  /** Tells every listener and the viewport that the view changed. */
  private changed(): void {
    this.syncViewport()
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        // A listener that throws must not break the run's own state machine.
      }
    }
  }

  /** The answer of a click receipt as it stands now. */
  private answerOf(receipt: ExtensionClickReceipt): ChromeExtensionClickAnswer {
    const progress = receipt.progress()
    return {
      clickIndex: receipt.clickIndex,
      outcome: receipt.outcome,
      inputsApplied: progress.inputsApplied,
      clickDispatched: progress.clickDispatched,
      inputEffects: progress.inputEffects,
      clickEffect: progress.clickEffect,
      ...(progress.valueNotes.length === 0
        ? {}
        : {
            valueNotes: progress.valueNotes.map((note) =>
              this.shownSentence(note, receipt.clickIndex),
            ),
          }),
    }
  }

  /** The declared actions, as the run resolved them once it did. */
  private actions(): readonly ExtensionAction[] {
    return this.resolved?.clicks ?? this.input.configuration.clicks
  }

  /** The declared click titles, in order, as the Application view may show them. */
  private clickTitles(): string[] {
    return shownActionTitles(this.actions(), this.inputStates)
  }

  /** Tells the Application view what the run is about. Told again once a field was looked at: a title may then name what the field takes. */
  private showIdentity(resolved: ResolvedExtensionRun): void {
    // An ended view keeps its last words.
    if (this.ending !== undefined) return
    this.viewport?.setIdentity({
      manifestName: resolved.manifestName,
      surface: resolved.surface,
      clickTitles: this.clickTitles(),
      stopFiles: declaredStopsOf(resolved).map((stop) => stop.absolutePath),
    })
  }

  /** Writes the phase text to the viewport when it differs from the last one written. */
  private syncViewport(): void {
    if (this.viewport === undefined || this.ending !== undefined) return
    const text = describeChromeExtensionViewStatus(
      this.view(),
      this.clickTitles(),
    ).viewportPhase
    if (text === this.lastViewportText) return
    this.lastViewportText = text
    this.viewport.setPhase(text)
  }

  /** Milliseconds since the launch began; 0 before. */
  private elapsedMs(): number {
    return this.launchedAtMs === undefined
      ? 0
      : Math.round(performance.now() - this.launchedAtMs)
  }

  // ------------------------------------------------------------------ journal

  /** Journals one event and, for the extension's console output, keeps the line for the view. */
  private readonly record = (type: string, detail?: unknown): void => {
    if (
      type === 'chrome-extension.output' &&
      typeof detail === 'object' &&
      detail !== null
    ) {
      this.keepOutputLine(detail)
    } else if (
      type === 'chrome-extension.output-dropped' &&
      typeof detail === 'object' &&
      detail !== null &&
      typeof Reflect.get(detail, 'count') === 'number'
    ) {
      this.outputsDropped += Number(Reflect.get(detail, 'count'))
    }
    try {
      this.input.record(type, detail)
    } catch {
      // A journal that throws must not end the run.
    }
  }

  /** Keeps one console line, up to the run's output limit. */
  private keepOutputLine(detail: object): void {
    const text = Reflect.get(detail, 'text')
    const context = Reflect.get(detail, 'context')
    if (
      typeof text !== 'string' ||
      this.outputs.length >= EXTENSION_OUTPUT_EVENT_LIMIT
    )
      return
    this.outputs.push({
      context:
        context === 'service-worker'
          ? 'service-worker'
          : context === 'content-script'
            ? 'content-script'
            : 'page',
      text,
      atMs: this.elapsedMs(),
    })
    this.changed()
  }

  /** Enters a phase: journals it, updates the viewport's preparing body and tells the listeners. */
  private enterPhase(name: ChromeExtensionPhase, elapsedMs?: number): void {
    if (this.ending !== undefined) return
    this.stage = name
    this.record('chrome-extension.phase', {
      name,
      elapsedMs: elapsedMs ?? this.elapsedMs(),
    })
    if (name in PREPARING_SENTENCE) this.showPreparing(name)
    this.changed()
  }

  /** Shows `Preparing the extension · step k of N` for a preparation phase. */
  private showPreparing(name: string): void {
    if (this.viewport === undefined || this.surfaceAttached) return
    const isHostPage = this.resolved?.surface.kind === 'content-script'
    const steps: string[] = [
      ...(this.server ? ['starting-server'] : []),
      'installing',
      'opening',
      ...(isHostPage && this.resolved?.stops.some(isWorkerStop)
        ? ['waking']
        : []),
      'arming',
      ...(isHostPage ? [] : ['opened']),
    ]
    // Launching belongs to the installing step, attaching to the opening step.
    const stepName =
      name === 'launching'
        ? 'installing'
        : name === 'attaching'
          ? 'opening'
          : name
    const step = Math.max(1, steps.indexOf(stepName) + 1)
    const sentence = PREPARING_SENTENCE[name as ShownPhase]
    this.viewport.showPreparing(
      step,
      steps.length,
      name === 'opening'
        ? isHostPage
          ? 'Opening the content script host page'
          : `${sentence} ${this.resolved?.surface.kind ?? 'popup'}`
        : sentence,
    )
  }

  // ------------------------------------------------------------------ prepare

  async prepare(): Promise<void> {
    this.armDeadlines()
    this.stepsPromise = this.prepareSteps()
    try {
      // A step the cleanup left behind at the stop bound is not waited for: the ended run answers, so the service's stop returns and frees the run slot.
      await Promise.race([this.stepsPromise, this.stepsLeftBehind])
      // A stop, deadline or failure accepted at the very end still ends the run.
      this.assertAccepting()
    } catch (error) {
      // A stop while the extension opens ends the run as one after `ready` does, with what it reached.
      if (this.ending?.kind === 'stopped') return this.endingPromise
      // A stop, a deadline or a lost browser that was accepted first names the failure; otherwise the step's own error does.
      await this.endRun({ kind: 'failed', error: asStudyError(error) })
      throw this.runFailure ?? asStudyError(error)
    }
  }

  /** Arms the whole-run limit and the limit up to `ready`. */
  private armDeadlines(): void {
    this.armRunDeadline()
    // A run that builds arms the preparation bound after its build, so a slow build never ends as a preparation failure.
    if (this.input.configuration.adapter === 'chrome-mv3-unpacked')
      this.armSetupDeadline()
  }

  /** Arms the whole-run limit from here. */
  private armRunDeadline(): void {
    const { clock } = this.input.dependencies
    const runMs =
      (this.timings.runMs ?? REPOSITORY_RUN_TIMEOUT_MS) +
      projectBuildAllowanceMs(this.input.configuration)
    this.cancelRunTimer = clock.set(
      () =>
        this.fail(
          new StudyError(
            'RUNTIME_FAILED',
            `The extension run reached its limit of ${Math.round(runMs / MILLISECONDS_PER_SECOND)} s and was ended.`,
          ),
        ),
      runMs,
    )
  }

  /** Arms the limit from here up to `ready`. */
  private armSetupDeadline(): void {
    const setupMs = this.timings.setupMs ?? REPOSITORY_SETUP_TIMEOUT_MS
    this.cancelSetupTimer = this.input.dependencies.clock.set(
      () =>
        this.fail(
          new StudyError(
            'RUNTIME_FAILED',
            `The extension run was not ready within ${Math.round(setupMs / MILLISECONDS_PER_SECOND)} s and was ended.`,
          ),
        ),
      setupMs,
    )
  }

  /** Throws the accepted ending's error once a stop, the deadline or a failure was accepted, so no further step starts. */
  private assertAccepting(): void {
    if (this.ending === undefined) return
    throw (
      this.runFailure ??
      this.abort.signal.reason ??
      new StudyError('RUNTIME_FAILED', 'The extension run was stopped.')
    )
  }

  /**
   * Builds the extension of a run whose adapter builds, in the `building` phase, before the preparation bound is armed; an unpacked run builds nothing.
   * @returns The prepared source, or `undefined` for an unpacked run, whose resolver prepares its own.
   * @throws The build's typed refusal, or `RUNTIME_FAILED` when the product has no build step.
   */
  private async buildSource(): Promise<ExtensionSource | undefined> {
    const { dependencies, workspace, configuration } = this.input
    if (configuration.adapter === 'chrome-mv3-unpacked') return undefined
    if (dependencies.prepareSource === undefined)
      throw new StudyError(
        'RUNTIME_FAILED',
        'This product cannot build an extension.',
      )
    this.enterPhase('building')
    const building = dependencies.prepareSource({
      repositoryRoot: workspace,
      configuration,
      signal: AbortSignal.any([this.abort.signal, this.buildAbort.signal]),
      onBuilding: (buildingWith) => {
        this.buildingWith = buildingWith
        this.changed()
      },
    })
    this.buildSettled = building.then(
      () => undefined,
      (error: unknown) => asStudyError(error),
    )
    const prepared = await building
    this.disposeSource = prepared.dispose
    // An ending accepted while the build ran: the folder it made is removed now, the cleanup having run before it existed.
    if (this.ending !== undefined) await this.safelyAsync(prepared.dispose)
    this.assertAccepting()
    this.buildFacts = prepared.source.build
    this.armSetupDeadline()
    return prepared.source
  }

  /**
   * Finds the declared server and its stops, and checks its folder, entry and port, before anything of the run starts.
   * @returns The server for the declaration's own checks; `undefined` for a run that declares none.
   */
  private async checkServer(): Promise<ResolvedExtensionServer | undefined> {
    const { dependencies, workspace, configuration } = this.input
    const resolved = await resolveExtensionServer(workspace, configuration)
    if (resolved === undefined) return undefined
    const parts = await dependencies.createServerParts?.()
    if (parts === undefined)
      throw new StudyError(
        'RUNTIME_FAILED',
        'This product cannot start a server of an extension.',
      )
    this.readServerValues = async (): Promise<void> => {
      const values = await parts.readEnvironmentValues(
        resolved.declaration.packageRoot,
      )
      this.serverValues = [...new Set([...this.serverValues, ...values])]
    }
    await this.readServerValues()
    const { signal } = this.abort
    const server = this.createServer(resolved, parts)
    await this.wordingServer(server, 'api-server-check', () =>
      server.check(signal),
    )
    this.assertAccepting()
    this.server = server
    return resolved
  }

  private createServer(
    resolved: ResolvedExtensionServer,
    parts: ExtensionServerParts,
  ): ExtensionApiServer {
    const { port } = resolved.declaration
    return new ExtensionApiServer({
      runId: this.id,
      workspace: this.input.workspace,
      server: resolved,
      parts,
      pauses: this.pauses,
      extensionStops: () => this.resolved?.stops ?? [],
      readServed: (answer, pausedAtMs) =>
        this.requests?.servedBy(answer, { port, pausedAtMs }),
      readRequests: async (pausedAtMs) =>
        this.requests?.readAtPause(pausedAtMs),
      assertSourcesUnchanged: () => this.sourceCheck?.(),
      secrets: () =>
        new Set([
          ...this.givenValues(),
          ...secretInputTexts(this.actions(), this.inputStates),
        ]),
      maskKnown: this.maskKnown,
      maskText: (text) =>
        hidePrivateRoots(redactSecretText(this.maskKnown(text)), this.roots),
      privateRoots: this.roots,
      record: this.record,
      onChange: () => this.onDebuggerChange(),
      onFailure: (error) => this.fail(error),
    })
  }

  /**
   * Asks the learner for the values of `seed.secrets`, once everything else of the declaration is known to be right, so that nobody types a token for a run that cannot start.
   * How long the learner looks for a token counts neither against the start's limit nor against the run's.
   * @throws `SEED_NOT_APPLIED` when a box was closed or not answered; no server and no browser was started then.
   */
  private async askTypedValues(): Promise<void> {
    const keys = this.input.configuration.seed.secrets ?? []
    if (keys.length === 0) return
    this.cancelSetupTimer?.()
    this.cancelRunTimer?.()
    this.asksForValue = true
    this.changed()
    const values = await untilAborted(
      this.input.askStoredValues?.(keys) ?? Promise.resolve(undefined),
      this.abort.signal,
    ).finally(() => {
      this.asksForValue = false
    })
    this.assertAccepting()
    this.changed()
    if (values === undefined)
      throw new StudyError(
        'SEED_NOT_APPLIED',
        `The learner gave no value for seed.secrets (${keys.join(', ')}), so no server and no browser was started.`,
        undefined,
        "Tell the learner that the run waits for a value that only they know, and that they type it in the editor's box, never in the chat. Recovery: learner decision, at most one new start. See codebook://help/chrome-extension#SEED_NOT_APPLIED.",
      )
    this.typedValues = values
    this.armRunDeadline()
    this.armSetupDeadline()
  }

  /** Starts the declared server and waits until it listens, before the test browser runs. */
  private async startServer(): Promise<void> {
    const { server } = this
    if (server === undefined) return
    this.enterPhase('starting-server')
    // A build or the box for a typed value came between: the server reads its files as they stand now.
    await this.readServerValues?.()
    this.assertAccepting()
    // A breakpoint of the learner can stand in the server's own start, before the extension's debugger is there.
    this.cleanups.push({
      dispose: this.pauses.onChange(() => {
        if (this.debug === undefined) this.onDebuggerChange()
      }),
    })
    const { signal } = this.abort
    await this.wordingServer(server, 'api-server-listen', () =>
      untilAborted(server.start(signal), signal),
    )
    this.assertAccepting()
  }

  /** Runs one step of the server and words its failure for a run of an extension. */
  private async wordingServer(
    server: ExtensionApiServer,
    step: ApiServerStep,
    work: () => Promise<unknown>,
  ): Promise<void> {
    try {
      await work()
    } catch (error) {
      // An accepted ending says itself why the step ended.
      this.assertAccepting()
      throw await extensionServerRefusalOf(error, {
        step,
        port: server.view().port,
        exit: server.exitFact,
        cause: hidePrivateRoots(
          this.maskKnown(
            error instanceof Error ? error.message : String(error),
          ),
          this.roots,
        ),
      })
    }
  }

  /**
   * Ends the server within the stop bound, and keeps the process's number when it could not be confirmed gone.
   * @param manner - `kill` before anything lets go of it, `finish` once the browser is closed.
   */
  private async endServerWithin(
    manner: 'kill' | 'finish',
    boundPassed: Promise<false>,
  ): Promise<void> {
    if (this.server === undefined) return
    const isDone = await this.settlesBefore(this.endServer(manner), boundPassed)
    if (!isDone) this.serverLeft = this.server.pid
  }

  private async endServer(manner: 'kill' | 'finish'): Promise<void> {
    const { server } = this
    if (server === undefined) return
    try {
      await server.end(manner)
      this.serverLeft = undefined
    } catch {
      this.serverLeft = server.pid
    }
    this.changed()
  }

  /** Lists the loopback host candidates to try in priority order for a `content-script` declaration. */
  private hostCandidatesOf(
    declaration: ResolvedExtensionDeclaration,
  ): readonly ResolvedExtensionHostCandidate[] {
    if (declaration.surface.kind !== 'content-script') return []
    if (declaration.hostCandidates && declaration.hostCandidates.length > 0)
      return declaration.hostCandidates
    if (declaration.hostPage === undefined) return []
    return [
      {
        hostPage: declaration.hostPage,
        stops: declaration.stops,
        pinnedHashes: declaration.pinnedHashes,
      },
    ]
  }

  /** Serves one page to the test browser from this computer for as long as the run lives. Called for a content script's host page and for the page that a popup opens over. */
  private async serve(
    hostPage: ResolvedExtensionHostPage,
  ): Promise<ContentScriptHostServer> {
    this.assertAccepting()
    const startServer =
      this.input.dependencies.startHostPageServer ??
      startContentScriptHostServer
    const server = await startServer(hostPage)
    this.hostServer = server
    // A stop or deadline accepted while binding closes the listener right away so it never leaks.
    if (this.ending !== undefined) await this.closeHostServer()
    this.assertAccepting()
    return server
  }

  /** Serves the page that a popup opens over and names its address. @returns Nothing for a run without one */
  private async servedTabOf({
    tab,
  }: ResolvedExtensionDeclaration): Promise<Pick<ResolvedExtensionRun, 'tab'>> {
    if (tab === undefined) return {}
    const { url } = await this.serve(tab.hostPage)
    return { tab: { ...tab, url: url + (tab.suffix ?? '') } }
  }

  /** Binds one loopback host candidate and merges its bound URL, stops, and pinned hashes into a concrete run. */
  private async bindHostCandidate(
    declaration: ResolvedExtensionDeclaration,
    candidate: ResolvedExtensionHostCandidate,
  ): Promise<ResolvedExtensionRun> {
    const server = await this.serve(candidate.hostPage)
    const { hostCandidates: _unused, ...base } = declaration
    return {
      ...base,
      hostPage: candidate.hostPage,
      stops: candidate.stops,
      pinnedHashes: candidate.pinnedHashes,
      surfaceUrl: server.url,
    }
  }

  /** Binds the loopback host server for a `content-script` declaration (falling back across resolved loopback candidates when one host cannot bind an eligible port) and returns the finalized run with a concrete `surfaceUrl`. */
  private async finalizeResolvedRun(
    declaration: ResolvedExtensionDeclaration,
  ): Promise<ResolvedExtensionRun> {
    const candidates = this.hostCandidatesOf(declaration)
    if (candidates.length === 0)
      return {
        ...declaration,
        ...(await this.servedTabOf(declaration)),
        surfaceUrl: declaration.surfaceUrl ?? '',
      }
    let lastError: unknown
    for (const candidate of candidates) {
      try {
        return await this.bindHostCandidate(declaration, candidate)
      } catch (error) {
        lastError = error
        if (this.ending !== undefined) throw error
      }
    }
    throw lastError
  }

  /** `starting` through `ready`. */
  private async prepareSteps(): Promise<void> {
    const { dependencies, workspace, configuration } = this.input
    this.enterPhase('starting', 0)
    this.viewport = await this.openViewport()
    this.assertAccepting()
    // What is wrong with the server costs no build.
    const server = await this.checkServer()
    const source = await this.buildSource()
    const declaration = await dependencies.resolveRun({
      repositoryRoot: workspace,
      ...(server === undefined ? {} : { server }),
      ...(source === undefined ? {} : { source }),
      // The learner's acknowledgement comes with the start, not with the declaration.
      configuration: {
        ...configuration,
        acknowledgedPermissions: [...this.input.acknowledgedPermissions],
      } satisfies ChromeExtensionConfiguration,
    })
    const resolved = await this.finalizeResolvedRun(declaration)
    this.resolved = resolved
    this.sourceCheck = dependencies.createSourceCheck(resolved)
    await this.sourceCheck()
    this.assertAccepting()
    await this.startHistory(resolved)
    this.assertAccepting()
    this.showRecordingState()
    this.showIdentity(resolved)
    this.changed()
    await this.askTypedValues()
    await this.startServer()
    const launchStartedAtMs = performance.now()
    this.launchedAtMs = launchStartedAtMs
    const needsWorkerHost =
      resolved.surface.kind === 'content-script' &&
      resolved.stops.some((stop) => stop.context === 'service-worker')
    const browser = await dependencies.launchBrowser({
      chromeExecutable: dependencies.chromeExecutable,
      run: { ...resolved, needsWorkerHost },
      typedValues: this.typedValues,
      profileRoot: dependencies.profileRoot,
      owner: await dependencies.readOwner(),
      signal: this.abort.signal,
      onPhase: (name, elapsedMs) => this.enterPhase(name, elapsedMs),
    })
    this.browser = browser
    this.assertAccepting()
    this.cleanups.push({ dispose: browser.onLost(() => this.onBrowserLost()) })
    // Watch both surface and optional worker helper targets before debugger attachment so setup-time disappearance fails immediately.
    this.watchSurface(resolved, browser)
    if (resolved.surface.kind === 'content-script') {
      await this.prepareContentScriptBeforeAttach(browser, needsWorkerHost)
    }
    await this.attachDebugger(resolved, browser, launchStartedAtMs)
    await this.becomeReady(resolved, browser)
  }

  /** Attaches the content-script surface, opens its host page, waits for initial `document_idle` so startup messages complete, records the initial loader id, and stops any startup-woken worker before `js-debug` attaches `manifest.json`. */
  private async prepareContentScriptBeforeAttach(
    browser: OwnedExtensionBrowser,
    needsWorkerHost: boolean,
  ): Promise<void> {
    const sessionId = await browser.attachSurface()
    this.surfaceSessionId = sessionId
    this.assertAccepting()
    await this.goToOwnPage(browser, sessionId)
    await this.waitInitialDocumentComplete(browser, sessionId, true)
    this.assertAccepting()
    this.lastCommittedLoaderId = await readMainFrameLoaderId(
      browser.cdp,
      sessionId,
    )
    if (needsWorkerHost) {
      await browser.stopWorkers(EXTENSION_STOP_WORKERS_BOUND_MS)
      this.stoppedWorkersBeforeAttach = true
      this.assertAccepting()
    }
  }

  /**
   * The frame observer the Application view gets before the history exists (the view opens in `starting`, the header needs the resolved declaration): it forwards to the history once that started, and frames only arrive after the surface attached, which is after.
   * @example this.historyFrameObserver.elapsedMs() // => 0 before the history started
   */
  private readonly historyFrameObserver: ViewportRecordingObserver = {
    elapsedMs: () => this.history?.frameObserver.elapsedMs() ?? 0,
    frame: (frame) => this.history?.frameObserver.frame(frame),
    closed: (closing) => this.history?.frameObserver.closed(closing),
    gap: (gap) => this.history?.frameObserver.gap?.(gap),
  }

  /**
   * Starts the run's history once the declaration resolved and keeps the sink; a refusal or a failure leaves the run going unrecorded.
   * @param resolved - The resolved declaration whose extension, surface and stops the header names.
   * @example await this.startHistory(resolved)
   */
  private async startHistory(resolved: ResolvedExtensionRun): Promise<void> {
    const { beginHistory } = this.input
    if (beginHistory === undefined) return
    try {
      // What can throw is built before the history begins, so a failure here never leaves a begun recorder the run does not feed.
      const pauses = new ExtensionHistoryPauseTracker(
        this.id,
        resolved.surfaceUrl,
        new URL(
          resolved.workerPath ?? '',
          `chrome-extension://${resolved.extensionId}/`,
        ).href,
        this.server,
      )
      this.history = await beginHistory({
        ...recordedDeclarationOf(resolved),
        chromeVersion: this.input.chromeVersion ?? 'unknown',
      })
      if (this.history) this.historyPauses = pauses
    } catch {
      // The history never fails the run.
      this.history = undefined
    }
  }

  /**
   * Tells the Application view how the history stands: recording, partial with the code of the first missing part, or not recorded with the cause. The run is never changed by it.
   * Called when the history started, on every change of the pause set and when the surface or browser ended.
   * @example this.showRecordingState() // header ends with `Recording for replay`
   */
  private showRecordingState(): void {
    const code = this.history?.livePartialCode
    this.viewport?.setRecording(
      this.history === undefined
        ? {
            kind: 'not-recorded',
            reason:
              this.input.historyUnavailable?.() ??
              'recording is not available for this run',
          }
        : code === undefined
          ? { kind: 'recording' }
          : { kind: 'partial', code },
    )
  }

  /** Creates the Application view; a view the editor refuses (its layout guard, for example a foreign preview tab where the pane would go) leaves the run without one and says why, in the view and the journal. */
  private async openViewport(): Promise<ChromeExtensionViewport | undefined> {
    try {
      return await this.input.createViewport?.(
        this.id,
        this.abort.signal,
        this.input.beginHistory ? this.historyFrameObserver : undefined,
      )
    } catch (error) {
      this.reportViewUnavailable(error)
      return undefined
    }
  }

  /**
   * Records why the run goes on without its Application view: in {@link ChromeExtensionView.viewUnavailable} and the journal.
   * Called when the editor refuses to create the view, and when the created view cannot show the surface (a learner's tab opened in its group).
   * @param error - The editor's refusal; its text can name the learner's files, so it is masked and root-hidden like every journaled text.
   */
  private reportViewUnavailable(error: unknown): void {
    this.viewUnavailable = hidePrivateRoots(
      redactSecretText(error instanceof Error ? error.message : String(error)),
      this.roots,
    )
    this.record('chrome-extension.view-unavailable', {
      message: this.viewUnavailable,
    })
  }

  /** `attaching`, `waking` and `arming`: the debugger reports its own phases. */
  private async attachDebugger(
    resolved: ResolvedExtensionRun,
    browser: OwnedExtensionBrowser,
    phaseStartedAtMs: number,
  ): Promise<void> {
    const { dependencies } = this.input
    const debug = dependencies.createDebugger(
      {
        runId: this.id,
        workspace: this.input.workspace,
        run: resolved,
        port: browser.port,
        surfaceTargetId: browser.surfaceTargetId,
        ...(browser.waitingSurfaceUrl === undefined
          ? {}
          : { waitingSurfaceUrl: browser.waitingSurfaceUrl }),
        ...(browser.workerHostTargetId === undefined
          ? {}
          : { workerHostTargetId: browser.workerHostTargetId }),
        readTargets: async (timeoutMs) =>
          readCdpTargets(
            await browser.cdp.request(
              'Target.getTargets',
              {},
              undefined,
              timeoutMs,
            ),
          ),
        startWorker: (deadlineAt, signal) =>
          browser.startWorker(deadlineAt, signal),
        assertSourcesUnchanged: () => this.sourceCheck?.(),
        readRequests: async (pausedAtMs) =>
          this.requests?.readAtPause(pausedAtMs),
        roots: this.roots,
        record: this.record,
        // While the extension opens, the wait for its worker is a part of that, and a pause in it is the learner's.
        onPhase: (name, elapsedMs) => {
          if (this.stage !== 'opened') this.enterPhase(name, elapsedMs)
        },
        phaseStartedAtMs,
        maskKnownText: this.maskKnown,
        ...(resolved.server && { serverStops: resolved.server.stops }),
      },
      this.pauses,
    )
    this.debug = debug
    this.cleanups.push(
      debug.subscribe({
        onChange: () => this.onDebuggerChange(),
        onFailure: (error) => this.fail(error),
      }),
      dependencies.watchDebugSessionEnd(this.id, () =>
        this.fail(
          new StudyError(
            'RUNTIME_FAILED',
            'The debug session of the extension run ended.',
          ),
        ),
      ),
    )
    // The launch closed the extension's own copies of the surface page before it stopped the workers; the run discloses both, in that order.
    if (browser.closedDuplicateSurfacePages > 0)
      debug.recordIntervention('close-duplicate-surface-page')
    const stoppedWorkersInLaunch =
      browser.stoppedWorkersCount ??
      (resolved.surface.kind !== 'content-script' ||
      resolved.workerPath !== undefined
        ? 1
        : 0)
    if (stoppedWorkersInLaunch > 0 || this.stoppedWorkersBeforeAttach)
      debug.recordIntervention('stop-all-workers')
    await debug.attach(this.abort.signal)
    this.assertAccepting()
    if (browser.waitingSurfaceUrl !== undefined)
      await this.openUnderDebugger(resolved, browser, debug)
    else {
      await browser.releasePages()
      this.assertAccepting()
      if (resolved.stops.some(isWorkerStop))
        await debug.waitForWorker(this.abort.signal)
    }
    this.assertAccepting()
    await debug.armStops(this.abort.signal)
    this.assertAccepting()
  }

  /**
   * Opens the popup or the extension page in the tab the debugger attached to, once the debugger knows the stops, so the code that runs at the opening can pause.
   *
   * The worker starts first when a stop stands in it, as it does for a person before the popup asks it anything; a pause in it is continued before the surface goes on. The start's own time limit ends here: how long the learner looks at a pause is theirs.
   * Called by {@link attachDebugger}.
   * @throws What ends the run meanwhile, and `RUNTIME_FAILED` when the surface does not finish loading.
   */
  private async openUnderDebugger(
    resolved: ResolvedExtensionRun,
    browser: OwnedExtensionBrowser,
    debug: ChromeExtensionDebugger,
  ): Promise<void> {
    const sessionId = await browser.attachSurface()
    this.surfaceSessionId = sessionId
    this.assertAccepting()
    await debug.registerStops(this.abort.signal)
    this.assertAccepting()
    this.cancelSetupTimer?.()
    await this.startRequests(resolved, browser, sessionId)
    if (resolved.clicks.length === 0) {
      // What the opening alone changes is told against the state before it.
      this.reader = this.createReader(resolved, browser)
      this.beforeRead = await this.reader.read()
      this.assertAccepting()
    }
    // A dialog that the extension opens as it starts blocks it: heard from the first statement on.
    this.executor = this.createExecutor(resolved, browser, debug, sessionId)
    this.operationBegun = 0
    this.server?.noteMoment({ operation: 0, isReady: false })
    this.enterPhase('opened')
    await browser.releasePages()
    this.assertAccepting()
    const { pauseState } = debug
    const { signal } = this.abort
    const openingStops = declaredStopsOf(resolved).filter(isOpeningStop)
    if (resolved.stops.some(isWorkerStop)) {
      await debug.waitForWorker(signal)
      // The worker's first statements run before the surface asks it anything.
      await waitUntilExtensionSettled(
        pauseState,
        openingStops.some(isWorkerStop) ? EXTENSION_OPENING_QUIET_MS : 0,
        signal,
      )
      this.assertAccepting()
    }
    await this.goToOwnPage(browser, sessionId)
    this.surfaceView = this.attachView(resolved, browser, sessionId)
    await this.waitInitialDocumentComplete(browser, sessionId, false)
    await this.waitForOpeningEnd(openingStops, pauseState)
  }

  /**
   * Sends the waiting surface, which has its size by now, to its own page. Chrome answers as the new document begins, before any of its scripts runs; a worker that answers the extension's own files can be paused meanwhile, so the time at a pause does not count.
   * Called by {@link prepareContentScriptBeforeAttach} and {@link openUnderDebugger}.
   * @throws `RUNTIME_FAILED` when Chrome opens no page there; the run's ending when it ends first.
   */
  private async goToOwnPage(
    browser: OwnedExtensionBrowser,
    sessionId: CdpSessionId,
  ): Promise<void> {
    const answer = await untilAborted(
      withPausableDeadline(
        browser.cdp.request(
          'Page.navigate',
          { url: browser.surfaceAddress },
          sessionId,
          REPOSITORY_RUN_TIMEOUT_MS,
        ),
        this.pauses,
        EXTENSION_STEP_REQUEST_TIMEOUT_MS,
        "the run's page",
      ),
      this.abort.signal,
    )
    const errorText: unknown = answer && Reflect.get(answer, 'errorText')
    if (errorText)
      throw new StudyError(
        'RUNTIME_FAILED',
        `Chrome did not open the run's page (${String(errorText)}).`,
      )
  }

  /** Waits until the opening has ended: nothing is paused and, while a stop of it is left, nothing was reached for a moment and no request of it is without an answer, since a first effect often stands behind one. */
  private async waitForOpeningEnd(
    openingStops: readonly DeclaredStop[],
    pauseState: ExtensionPauseState,
  ): Promise<void> {
    const clock = startUnpausedClock(pauseState)
    const isWaiting = (): boolean => this.requests?.hasUnanswered(0) === true
    try {
      let wasWaiting: boolean
      do {
        // An answer that comes during the quiet time gives what it sets off a quiet time of its own.
        wasWaiting = isWaiting()
        await waitUntilExtensionSettled(
          pauseState,
          this.isOpeningStopLeft(openingStops) ? EXTENSION_OPENING_QUIET_MS : 0,
          this.abort.signal,
        )
      } while (
        (wasWaiting || isWaiting()) &&
        this.isOpeningStopLeft(openingStops) &&
        clock.elapsedMs() < EXTENSION_OPENING_BOUND_MS
      )
      // What the server's first answer draws is a part of the opening, and of the state before the first operation.
      await this.untilAnswered(0, clock)
    } finally {
      clock.stop()
    }
  }

  /** Listens to the extension's requests from its first statement on. */
  private async startRequests(
    { extensionId, surface }: ResolvedExtensionRun,
    { cdp }: OwnedExtensionBrowser,
    surfaceSessionId: CdpSessionId,
  ): Promise<void> {
    this.requests = new ExtensionRequestRecorder({
      cdp,
      extensionId,
      surface: surface.kind === 'popup' ? 'popup' : 'page',
      surfaceSessionId,
      maskers: [
        redactSecretText,
        this.maskKnown,
        (text) => hidePrivateRoots(text, this.roots),
      ],
      typedSecrets: () => [
        ...this.typedSecrets(),
        ...this.typedValues.values(),
      ],
    })
    this.cleanups.push({
      dispose: this.pauses.onChange(() =>
        this.requests?.noteStop(this.pauses.isPaused()),
      ),
    })
    await this.requests.start()
    this.assertAccepting()
  }

  /** The texts that the run typed into secret fields; whether a field is secret is known before its text is sent. */
  private typedSecrets(): string[] {
    return (this.resolved?.clicks ?? []).flatMap((click) =>
      click.inputs
        .filter(
          (_input, index) =>
            this.inputStates[click.index - 1]?.[index] === 'secret',
        )
        .map(({ text }) => text),
    )
  }

  /** Whether a stop of the opening was not taken yet. Called by {@link openUnderDebugger}, which waits a moment longer for it. */
  private isOpeningStopLeft(stops: readonly DeclaredStop[]): boolean {
    const left = this.stopsNotReached()
    return stops.some(({ index }) => left.includes(index))
  }

  /** Shows the surface in the Application view. A popup and an extension page are shown from the start of their own document on, and a stop at their first statement holds back what they draw, so nothing waits for a picture here. Called by {@link openUnderDebugger} and {@link becomeReady}. */
  private async attachView(
    resolved: ResolvedExtensionRun,
    browser: OwnedExtensionBrowser,
    sessionId: CdpSessionId,
  ): Promise<void> {
    this.surfaceAttached = true
    try {
      await this.viewport?.attachSurface(
        browser.cdp,
        sessionId,
        shownSurfaceOf(resolved),
      )
    } catch (error) {
      // A view that cannot show the surface leaves the run without one, as a refused view does.
      this.reportViewUnavailable(error)
      this.safely(() => this.viewport?.close())
      this.viewport = undefined
    }
  }

  /** `ready`: the surface's session, the executor, the baseline read and the debugger's ready mark. */
  private async becomeReady(
    resolved: ResolvedExtensionRun,
    browser: OwnedExtensionBrowser,
  ): Promise<void> {
    const debug = this.debug
    if (debug === undefined) return
    const sessionId = this.surfaceSessionId ?? (await browser.attachSurface())
    this.surfaceSessionId = sessionId
    this.assertAccepting()
    await (this.surfaceView ?? this.attachView(resolved, browser, sessionId))
    this.assertAccepting()
    this.executor ??= this.createExecutor(resolved, browser, debug, sessionId)
    this.reader ??= this.createReader(resolved, browser)
    this.beforeRead ??= await this.reader.read()
    await this.requests?.readOperations()
    this.assertAccepting()
    debug.markReady()
    this.server?.noteMoment({ operation: 0, isReady: true })
    this.cancelSetupTimer?.()
    this.enterPhase('ready')
    // A run about the opening alone has nothing left to do but to read what it left.
    if (resolved.clicks.length === 0) void this.observe()
  }

  /** Makes what reads the declared result. */
  private createReader(
    resolved: ResolvedExtensionRun,
    browser: OwnedExtensionBrowser,
  ): ExtensionObservationReader {
    const isContentScript = resolved.surface.kind === 'content-script'
    return createExtensionObservationReader({
      cdp: browser.cdp,
      extensionId: resolved.extensionId,
      observe: resolved.observe,
      surfaceSessionId: () =>
        this.surfaceGone ? undefined : this.surfaceSessionId,
      surfaceIsExtensionOrigin: !isContentScript,
      surfaceOrigin: surfaceOriginOf(resolved),
      allowShadowDom: isContentScript,
      ...(browser.acquireExtensionStorageSession === undefined
        ? {}
        : {
            acquireExtensionStorageSession: (timeoutMs) =>
              browser.acquireExtensionStorageSession!(timeoutMs),
          }),
      ...(this.timings.readTimeoutMs === undefined
        ? {}
        : { readTimeoutMs: this.timings.readTimeoutMs }),
    })
  }

  /** Makes what performs the run's clicks and answers its dialogs. */
  private createExecutor(
    resolved: ResolvedExtensionRun,
    browser: OwnedExtensionBrowser,
    debug: ChromeExtensionDebugger,
    sessionId: CdpSessionId,
  ): ChromeExtensionActionExecutor {
    const shown = shownSurfaceOf(resolved)
    return this.input.dependencies.createExecutor({
      cdp: browser.cdp,
      surfaceSessionId: sessionId,
      extensionId: resolved.extensionId,
      surfaceOrigin: surfaceOriginOf(resolved),
      surfaceUrl: resolved.surfaceUrl,
      allowShadowDom: resolved.surface.kind === 'content-script',
      ...(shown !== 'popup' && { pageSize: shown }),
      onDocumentReloadStarted: () => this.onDocumentReloadStarted(),
      onDocumentReloadCommitted: (loaderId) =>
        this.onDocumentReloadCommitted(loaderId),
      onDocumentReloadEnded: () => this.onDocumentReloadEnded(),
      pauseState: debug.pauseState,
      assertActionCurrent: () => {
        this.assertAccepting()
        this.actionGuard?.assertCurrent()
      },
      assertSourcesUnchanged: () => this.sourceCheck?.(),
      record: this.record,
      roots: this.roots,
      maskKnown: this.maskKnown,
      onDialogBeforeAnyClick: (refusal) => this.fail(refusal),
      ...(browser.toolbarButton && {
        toolbarButton: () => browser.toolbarButton!(),
      }),
      onValueNote: (note) => {
        this.valueNotes.push(this.shownSentence(note, this.operationBegun))
        this.changed()
      },
      onFirstEffect: (clickIndex) => {
        this.operationBegun = clickIndex
        debug.noteOperation(clickIndex)
        this.server?.noteMoment({ operation: clickIndex, isReady: true })
        this.requests?.noteOperation(clickIndex)
        this.noteOperationBegun(resolved, clickIndex)
      },
      onStepsEnded: (clickIndex, failure) => {
        if (failure !== undefined)
          return this.noteOperationFailure(clickIndex, failure)
        this.lastEndedClick = clickIndex
        this.noteOperationEnd(clickIndex, 'done')
      },
      onInputClassified: (clickIndex, inputIndex, secret) => {
        // Fixed before the text is sent, so the manifest never holds a secret text.
        const states = (this.inputStates[clickIndex - 1] ??= [])
        states[inputIndex - 1] = secret ? 'secret' : 'plain'
        this.showIdentity(resolved)
        this.changed()
      },
      ...(this.timings.settleMs === undefined
        ? {}
        : { settleMs: this.timings.settleMs }),
    })
  }

  /** Gives a declared title, or the rest of a sentence about an operation, as one line that may be kept and shown: without what the operation types unless its field shows it, the values that nobody may read, credential shapes, private folders and signs that a reader's screen would act on. */
  private shownLine(
    text: string,
    limitChars: number,
    operation: OperationNumber,
  ): string {
    // The signs go first: a value that they cut in two would not be found.
    const readable = this.maskKnown(
      hideInputTexts(
        stripTerminalControls(text),
        this.actions(),
        this.inputStates,
        operation,
      ),
    )
    return cutTextToLength(
      hidePrivateRoots(maskFactString(readable), this.roots)
        .replace(/\s+/g, ' ')
        .trim(),
      limitChars,
    )
  }

  /** Gives a sentence that Codebook worded about an operation, as {@link shownLine} gives a title. It begins with the number of its operation, by which the replay finds it, so a typed text of one digit hides nothing there. */
  private shownSentence(sentence: string, operation: OperationNumber): string {
    const [number = ''] =
      /^(?:Input \d+ of o|O)peration \d+ (?=\()/.exec(sentence) ?? []
    return (
      number +
      this.shownLine(
        sentence.slice(number.length),
        EXTENSION_HISTORY_TEXT_LIMIT_CHARS,
        operation,
      )
    )
  }

  /** Runs a step of the history in the order of the run: behind a pause that still waits for the reloaded page to be identified, else at once. */
  private inHistoryOrder(step: () => void): void {
    const tell = (): void => {
      // The cleanup has let go of what was still waiting, and the seal follows.
      if (!this.pauseSyncDetached) this.safely(step)
    }
    if (this.pauseSyncPending === 0) return tell()
    this.pauseSyncPending += 1
    this.pauseSyncChain = this.pauseSyncChain.then(tell).finally(() => {
      this.pauseSyncPending -= 1
    })
  }

  /** Gives the title of an operation as the history may keep it now. Called at its beginning and at its end. */
  private keptTitle(title: string, index: OperationNumber): string {
    return this.shownLine(
      title,
      EXTENSION_HISTORY_OPERATION_TITLE_LIMIT_CHARS,
      index,
    )
  }

  /** Tells the history that an operation begins. Called in the turn before its first input is sent, so that it stands before every pause it causes. */
  private noteOperationBegun(
    { clicks }: ResolvedExtensionRun,
    index: OperationNumber,
  ): void {
    const operation = clicks[index - 1]
    if (operation === undefined) return
    const title = this.keptTitle(operation.title, index)
    this.inHistoryOrder(() => {
      // A stop that the learner let go in the editor's own toolbar ended before this operation; one that still stands goes on behind it.
      this.settleVanishedPauses()
      this.history?.operationBegun?.({ index, kind: operation.kind, title })
    })
  }

  /** Tells the history how an operation's own work ended, and its title once more: the fields it typed into were looked at meanwhile, so a text that is no secret can stand in it now. */
  private noteOperationEnd(
    index: OperationNumber,
    outcome: 'done' | 'failed',
  ): void {
    const declared = this.actions()[index - 1]
    const title = declared && this.keptTitle(declared.title, index)
    this.inHistoryOrder(() =>
      this.history?.operationEnded?.(index, outcome, title),
    )
  }

  /** Tells the history of an operation that failed. One that the end of the run cut off, or whose last answer was lost, has no known end: nothing is told, and the replay says so. */
  private noteOperationFailure(index: OperationNumber, error: unknown): void {
    if (this.ending !== undefined) return
    if (asStudyError(error).code === 'CLICK_OUTCOME_UNKNOWN') return
    this.noteOperationEnd(index, 'failed')
  }

  /** True while initial document wait may keep polling. */
  private canPollInitialDocument(isInTime: boolean): boolean {
    return (
      isInTime &&
      this.ending === undefined &&
      !this.surfaceGone &&
      !this.abort.signal.aborted
    )
  }

  /**
   * Waits for the surface's own document (never a pre-commit empty or `about:blank` document) to reach `complete` and settle one post-load idle turn, so default `document_idle` content scripts inject before `beforeRead` and `ready`.
   * @param isRequired - Whether the run fails without it: a content script runs only in the loaded page, while a popup works without the picture that keeps it loading.
   */
  private async waitInitialDocumentComplete(
    browser: OwnedExtensionBrowser,
    sessionId: CdpSessionId,
    isRequired: boolean,
  ): Promise<void> {
    const isComplete = await this.pollInitialDocument(browser, sessionId)
    this.assertAccepting()
    if (!isComplete && isRequired) {
      throw new StudyError(
        'RUNTIME_FAILED',
        "The run's page did not finish loading before setup completed.",
      )
    }
    // Give default MV3 `run_at: "document_idle"` content scripts one post-load idle/paint turn before `beforeRead`.
    await browser.cdp
      .request(
        'Runtime.evaluate',
        {
          expression:
            'new Promise((resolve) => { const done = () => requestAnimationFrame(() => resolve(true)); if (typeof requestIdleCallback === "function") requestIdleCallback(done, { timeout: 250 }); else setTimeout(done, 0); })',
          awaitPromise: true,
          returnByValue: true,
        },
        sessionId,
        500,
      )
      .catch(() => undefined)
  }

  /** Looks until the surface's own document has loaded, at most for its bound; the time at a stop does not count. @returns Whether it has */
  private async pollInitialDocument(
    browser: OwnedExtensionBrowser,
    sessionId: CdpSessionId,
  ): Promise<boolean> {
    const boundMs = Math.min(
      EXTENSION_DOCUMENT_BOUND_MS,
      this.timings.boundMs ?? EXTENSION_DOCUMENT_BOUND_MS,
    )
    const pollMs = Math.min(50, this.timings.pollMs ?? 50)
    // A stop that holds the document back takes none of its time.
    const clock = this.debug
      ? startUnpausedClock(this.debug.pauseState)
      : undefined
    const startedAtMs = performance.now()
    const passedMs = (): number =>
      clock?.elapsedMs() ?? performance.now() - startedAtMs
    let isComplete = false
    while (this.canPollInitialDocument(passedMs() < boundMs)) {
      if (await isCommittedDocumentComplete(browser, sessionId)) {
        isComplete = true
        break
      }
      await abortablePause(pollMs, this.abort.signal)
    }
    clock?.stop()
    return isComplete
  }

  /** Marks a `reload` in flight so any pause opening before `Page.frameNavigated` verifies its actual main-frame loader id before stamping `documentGeneration`. */
  private onDocumentReloadStarted(): void {
    this.reloadInFlight = true
    this.reloadCommittedInFlight = false
  }

  /** Advances `documentGeneration` once per newly committed main-frame loader so replay never pairs pre-reload pixels onto post-reload pauses. */
  private onDocumentReloadCommitted(loaderId?: string): void {
    if (loaderId !== undefined && loaderId === this.lastCommittedLoaderId)
      return
    if (loaderId !== undefined) this.lastCommittedLoaderId = loaderId
    if (this.reloadInFlight) this.reloadCommittedInFlight = true
    this.documentGeneration += 1
    this.history?.documentCommitted?.()
  }

  /** Advances `documentGeneration` without marking the reload committed when `Page.getFrameTree` cannot confirm the loader id during an in-flight reload, preventing pre-reload stream frames from being substituted onto a possibly post-reload pause. */
  private advanceUnconfirmedReloadGeneration(): void {
    this.documentGeneration += 1
    this.history?.documentCommitted?.()
  }

  /** Clears the reload-in-flight flag once a `reload` action finishes (committed or aborted). */
  private onDocumentReloadEnded(): void {
    this.reloadInFlight = false
    this.reloadCommittedInFlight = false
  }

  // ------------------------------------------------------------------ surface and browser loss

  /** Checks whether a reported target URL still belongs to the expected surface (explicit `chrome-extension://<id>/` for popup/page, exact document path without fragment for `content-script`). */
  private isExpectedSurfaceUrl(
    resolved: ResolvedExtensionRun,
    url: string,
  ): boolean {
    if (resolved.surface.kind === 'content-script')
      return withoutFragment(url) === withoutFragment(resolved.surfaceUrl)
    return url.startsWith(`chrome-extension://${resolved.extensionId}/`)
  }

  /** Listens for the surface target closing or leaving its expected origin/document, and for a required worker helper closing or navigating away. */
  private watchSurface(
    resolved: ResolvedExtensionRun,
    browser: OwnedExtensionBrowser,
  ): void {
    const { cdp, workerHostTargetId } = browser
    const helperUrl = `chrome-extension://${resolved.extensionId}/manifest.json`
    // Freshly created targets may briefly emit `""` or `"about:blank"` before their initial navigation commits.
    const seen = { surface: false, workerHost: false }
    this.cleanups.push(
      {
        dispose: cdp.on('Target.targetDestroyed', (params) => {
          if (params.targetId === browser.surfaceTargetId)
            void this.onSurfaceLost(resolved)
          else if (
            workerHostTargetId !== undefined &&
            params.targetId === workerHostTargetId
          )
            this.onWorkerHostLost()
        }),
      },
      {
        dispose: cdp.on('Target.targetInfoChanged', (params) =>
          this.handleTargetInfoChanged(
            params,
            resolved,
            browser,
            helperUrl,
            seen,
          ),
        ),
      },
    )
    // Target events only arrive once discovery is on; a failure here only means the loss goes unnoticed until a read fails.
    void cdp
      .request('Target.setDiscoverTargets', { discover: true })
      .then(() => cdp.request('Target.getTargets', {}))
      .then((answer) => {
        // One that closed before nobody will tell any more, and the debugger would wait for it to the end of the setup time.
        const targetIds = readCdpTargets(answer).map(({ targetId }) => targetId)
        // A browser always has a page of its own to name.
        if (targetIds[0] && !targetIds.includes(browser.surfaceTargetId))
          void this.onSurfaceLost(resolved)
      })
      .catch(() => undefined)
  }

  /** Evaluates one `Target.targetInfoChanged` event, ignoring pre-commit blank URLs until each target first commits its expected URL. */
  private handleTargetInfoChanged(
    params: Record<string, unknown>,
    resolved: ResolvedExtensionRun,
    browser: OwnedExtensionBrowser,
    helperUrl: string,
    seen: { surface: boolean; workerHost: boolean },
  ): void {
    const info = params.targetInfo
    if (typeof info !== 'object' || info === null) return
    const targetId = Reflect.get(info, 'targetId')
    const url = String(Reflect.get(info, 'url') ?? '')
    if (targetId === browser.surfaceTargetId) {
      this.checkSurfaceTargetUrl(resolved, url, seen)
      return
    }
    if (targetId === browser.workerHostTargetId)
      this.checkWorkerHostTargetUrl(helperUrl, url, seen)
  }

  /** Checks one `Target.targetInfoChanged` URL for the surface target, ignoring pre-commit blank URLs before initial commit. */
  private checkSurfaceTargetUrl(
    resolved: ResolvedExtensionRun,
    url: string,
    seen: { surface: boolean; workerHost: boolean },
  ): void {
    if (this.isExpectedSurfaceUrl(resolved, url)) seen.surface = true
    else if (seen.surface || !isInitialBlankUrl(url))
      void this.onSurfaceLost(resolved)
  }

  /** Checks one `Target.targetInfoChanged` URL for the required worker helper target, ignoring pre-commit blank URLs before initial commit. */
  private checkWorkerHostTargetUrl(
    helperUrl: string,
    url: string,
    seen: { surface: boolean; workerHost: boolean },
  ): void {
    if (withoutFragment(url) === helperUrl) seen.workerHost = true
    else if (seen.workerHost || !isInitialBlankUrl(url)) this.onWorkerHostLost()
  }

  /** Required extension-origin worker helper disappeared or navigated away: fail with `SERVICE_WORKER_NOT_ATTACHED` during setup, `SERVICE_WORKER_LOST` once live. */
  private onWorkerHostLost(): void {
    if (this.ending !== undefined) return
    this.fail(
      this.isLive
        ? new StudyError(
            'SERVICE_WORKER_LOST',
            "The extension's service worker helper closed or left the extension.",
          )
        : new StudyError(
            'SERVICE_WORKER_NOT_ATTACHED',
            "The extension's service worker helper closed before attachment completed.",
          ),
    )
  }

  /** The surface is gone before the observation completed: journal it, read what can still be read, fail the run. */
  private async onSurfaceLost(resolved: ResolvedExtensionRun): Promise<void> {
    if (this.ending !== undefined || this.surfaceGone) return
    this.surfaceGone = true
    this.history?.surfaceEnded()
    this.showRecordingState()
    this.observationAbort.abort()
    const { isLive } = this
    if (isLive && (await this.recordAndReadAfterSurfaceLoss(resolved))) return
    this.fail(this.surfaceLostError(isLive))
  }

  /** Journals live surface loss and attempts a final read after the last click; returns true if the run ended while reading. */
  private async recordAndReadAfterSurfaceLoss(
    resolved: ResolvedExtensionRun,
  ): Promise<boolean> {
    this.record('chrome-extension.surface-lost', {
      surface: resolved.surface.kind,
    })
    // Only a run whose last click was performed has an observation to read: a text or popup read finds no context, a storage read still completes. A popup that its own handler closes is gone before the call of that click answers.
    const lastClick = Math.max(this.lastBegunClick, this.lastEndedClick)
    if (
      this.reader === undefined ||
      this.beforeRead === undefined ||
      lastClick < resolved.clicks.length
    )
      return false
    const observedAfterLoss = await this.reader.read()
    // A popup that closes itself after its last operation has sent what the learner asked about.
    await this.requests?.readOperations()
    // A stop accepted during the read already ended the run and kept its own observed result.
    if (this.ending !== undefined) return true
    this.setObserved(observedAfterLoss)
    return false
  }

  /** Returns `SURFACE_NOT_ATTACHED` if the surface disappeared before attachment completed, else `SURFACE_LOST`. */
  private surfaceLostError(isLive: boolean): StudyError {
    if (!isLive && !this.surfaceAttached) {
      return new StudyError(
        'SURFACE_NOT_ATTACHED',
        'The extension surface closed or left the expected URL before attachment completed.',
      )
    }
    return new StudyError(
      'SURFACE_LOST',
      this.resolved?.surface.kind === 'content-script'
        ? 'The content script host page closed or navigated away.'
        : 'The extension surface closed or left the extension.',
    )
  }

  /** The browser's CDP connection or process ended without the run's own close. */
  private onBrowserLost(): void {
    this.browserGone = true
    this.history?.surfaceEnded()
    this.showRecordingState()
    this.fail(
      new StudyError(
        'BROWSER_LOST',
        "The extension's browser stopped unexpectedly.",
      ),
    )
  }

  // ------------------------------------------------------------------ debugger changes and pauses

  /** A pause opened, finished its capture or ended. */
  private onDebuggerChange(): void {
    if (this.ending !== undefined) return
    const pauses = this.openPauses()
    const workerGeneration = this.debug?.workerGeneration() ?? 0
    const hasNewDeclared = pauses.some(
      (pause) =>
        pause.kind === 'declared' &&
        !this.knownDeclaredGenerations.has(pause.generation),
    )
    if (
      (this.reloadInFlight &&
        !this.reloadCommittedInFlight &&
        hasNewDeclared) ||
      this.pauseSyncPending > 0
    ) {
      this.queueReloadAwarePauseSync(hasNewDeclared, pauses, workerGeneration)
      return
    }
    this.applyPauseSnapshot(pauses, workerGeneration)
  }

  /** Serializes pause recording behind a fast `Page.getFrameTree` loader check during an in-flight reload, preserving the notified pause snapshot so pauses continued while awaiting CDP are still opened, pinned/marked, and closed truthfully. */
  private queueReloadAwarePauseSync(
    checkLoader: boolean,
    snapshot: readonly ExtensionPauseView[],
    workerGeneration: number,
  ): void {
    this.pauseSyncPending += 1
    this.pauseSyncChain = this.pauseSyncChain
      .then(() =>
        this.runReloadAwarePauseSync(checkLoader, snapshot, workerGeneration),
      )
      .catch(() => undefined)
      .finally(() => {
        this.pauseSyncPending -= 1
      })
  }

  /** Checks whether a reload committed a new loader id before applying the captured pause snapshot (and reconciling with live pauses if any continued during the wait). */
  private async runReloadAwarePauseSync(
    checkLoader: boolean,
    snapshot: readonly ExtensionPauseView[],
    workerGeneration: number,
  ): Promise<void> {
    if (this.pauseSyncDetached) return
    if (checkLoader) await this.verifyReloadCommitBeforePause()
    if (this.pauseSyncDetached) return
    this.applyPauseSnapshot(snapshot, workerGeneration)
    const livePauses = this.debug?.pauses() ?? []
    if (!samePauseSnapshot(snapshot, livePauses)) {
      this.applyPauseSnapshot(livePauses, this.debug?.workerGeneration() ?? 0)
    }
  }

  /** True while an in-flight reload still awaits loader confirmation and pause sync has not detached. */
  private needsReloadLoaderCheck(): boolean {
    return (
      !this.pauseSyncDetached &&
      this.reloadInFlight &&
      !this.reloadCommittedInFlight
    )
  }

  /** Queries `Page.getFrameTree` while a reload is in flight: stays in the old generation only when Chrome confirms the old loader id, advances cleanly on a new loader id, and advances an unconfirmed generation if CDP cannot answer so pre-reload frames are never substituted. */
  private async verifyReloadCommitBeforePause(): Promise<void> {
    if (!this.needsReloadLoaderCheck()) return
    if (this.browser === undefined || this.surfaceSessionId === undefined)
      return
    const loaderId = await readMainFrameLoaderId(
      this.browser.cdp,
      this.surfaceSessionId,
    )
    // Re-check after awaiting CDP so a commit notification or detached cleanup arriving during the query is never overwritten by a stale reply.
    if (!this.needsReloadLoaderCheck()) return
    if (loaderId === undefined) {
      this.advanceUnconfirmedReloadGeneration()
      return
    }
    if (
      this.lastCommittedLoaderId !== undefined &&
      loaderId !== this.lastCommittedLoaderId
    )
      this.onDocumentReloadCommitted(loaderId)
  }

  /** Records one pause snapshot to history, updates captures, pins new pauses, and updates the view. */
  private applyPauseSnapshot(
    pauses: readonly ExtensionPauseView[],
    workerGeneration: number,
  ): void {
    this.tellHistoryOfPauses(pauses, workerGeneration)
    for (const pause of pauses) {
      if (pause.kind === 'declared')
        this.knownDeclaredGenerations.add(pause.generation)
      if (
        pause.kind === 'declared' &&
        pause.captured !== undefined &&
        !this.captures.some(
          (capture) =>
            capture.stopIndex === pause.captured?.stopIndex &&
            capture.workerGeneration === pause.captured.workerGeneration,
        )
      )
        this.captures.push(pause.captured)
      if (
        this.ending === undefined &&
        pause.kind === 'declared' &&
        !this.pinnedGenerations.has(pause.generation)
      ) {
        this.pinnedGenerations.add(pause.generation)
        void this.pinPause(pause.generation, pause.stopIndex, pause.context)
      }
    }
    if (!pauses.some((pause) => pause.kind === 'declared'))
      this.viewport?.resumeLive()
    this.changed()
  }

  /**
   * Tells the run's history what the debugger's pauses did since the last change. The history only queues what it is told; a fault of its own never reaches the run.
   * Called by {@link OwnedChromeExtensionRun.applyPauseSnapshot} on every change of the pause set.
   */
  private tellHistoryOfPauses(
    pauses: readonly ExtensionPauseView[],
    workerGeneration: number,
  ): void {
    const { history } = this
    if (history === undefined) return
    // A part the history lost shows in the header at once, while the run goes on.
    this.showRecordingState()
    try {
      this.historyPauses?.sync(pauses, workerGeneration, history, () =>
        this.isBrowserAlive(),
      )
    } catch {
      // A history that throws must not end the run.
    }
  }

  /** Whether the test browser and the surface are still alive; tells a manual resume from a lost browser or closed surface (matching {@link settleVanishedPauses} when draining pre-stop snapshots during cleanup). */
  private isBrowserAlive(): boolean {
    return !this.browserGone && !this.surfaceGone
  }

  /**
   * Decides the pauses that vanished with no continue, before the next operation is told and before the history seals.
   * Why: the debugger's pause set can change before the browser's loss reaches the run, so a vanished pause is decided on a later check (the next pause-set change, or here), never at the vanishing; the liveness here ignores `ending`, which is already set at the end. Else an operation that followed a pause let go in the editor would seem to be sent while that pause still stood.
   */
  private settleVanishedPauses(): void {
    const { history } = this
    if (history === undefined) return
    try {
      this.historyPauses?.settleUndecided(() => this.isBrowserAlive(), history)
    } catch {
      // A history that throws must not end the run.
    }
  }

  /** Captures one PNG screenshot of the surface within the pin timeout, registering its timer so cleanup cancels it. */
  private async capturePauseScreenshot(
    browser: OwnedExtensionBrowser,
    sessionId: CdpSessionId,
  ): Promise<string> {
    let cancelTimer: (() => void) | undefined
    try {
      const shot = await Promise.race([
        browser.cdp.request(
          'Page.captureScreenshot',
          { format: 'png' },
          sessionId,
          EXTENSION_PIN_CAPTURE_TIMEOUT_MS,
        ),
        new Promise<never>((_resolve, reject) => {
          const cancelClockTimer = this.input.dependencies.clock.set(
            () => reject(new Error('screenshot timed out')),
            EXTENSION_PIN_CAPTURE_TIMEOUT_MS,
          )
          // A cancel (cleanup or the finally) also settles the race: a paused page may never answer the capture, and a cancelled timer alone would leave the race pending forever.
          cancelTimer = (): void => {
            cancelClockTimer()
            reject(new Error('screenshot cancelled'))
          }
          this.pinTimerCancels.add(cancelTimer)
        }),
      ])
      return readCdpString(shot, 'data')
    } finally {
      if (cancelTimer !== undefined) {
        cancelTimer()
        this.pinTimerCancels.delete(cancelTimer)
      }
    }
  }

  /** Records a post-reload pin capture failure on format-3 content-script pauses so replay completeness reflects it truthfully. */
  private notePostReloadPinFailure(
    pauseId: string | undefined,
    isPostReloadContentPause: boolean,
  ): void {
    if (!isPostReloadContentPause || pauseId === undefined) return
    this.history?.pinCaptureFailed?.(pauseId)
  }

  /** Pins a captured pause frame in the viewport, and resumes live video if the pause already continued. */
  private async deliverPinnedFrame(
    viewport: ChromeExtensionViewport,
    generation: number,
    stopIndex: StopNumber | undefined,
    context: ExtensionStopContext,
    pngBase64: string,
  ): Promise<void> {
    const text = `Paused at stop ${stopIndex ?? '?'} of ${this.view().stopsDeclared} · ${extensionContextLabel(context)}`
    await viewport.pinPause(pngBase64, text)
    if (
      !this.isPauseOpen(generation) &&
      !this.debug?.pauses().some((open) => open.kind === 'declared')
    )
      this.viewport?.resumeLive()
  }

  /** Returns the active capture resources when the viewport, surface session, and browser are all available. */
  private activePinTarget():
    | {
        browser: OwnedExtensionBrowser
        sessionId: CdpSessionId
        viewport: ChromeExtensionViewport
      }
    | undefined {
    // Before its own document the surface stands at an empty page, which is no picture of the extension.
    if (
      this.viewport === undefined ||
      !this.surfaceAttached ||
      this.surfaceSessionId === undefined ||
      this.browser === undefined
    )
      return undefined
    return {
      browser: this.browser,
      sessionId: this.surfaceSessionId,
      viewport: this.viewport,
    }
  }

  /** Pins the surface's frame of a declared pause under its phase text; a paused page may not answer the capture, then the live frame stays. */
  private async pinPause(
    generation: number,
    stopIndex: StopNumber | undefined,
    context: ExtensionStopContext,
  ): Promise<void> {
    const pauseId = this.historyPauses?.pauseIdOf(generation)
    const isPostReloadContentPause =
      this.resolved?.surface.kind === 'content-script' &&
      this.documentGeneration > 1
    const target = this.activePinTarget()
    if (target === undefined) {
      this.notePostReloadPinFailure(pauseId, isPostReloadContentPause)
      return
    }
    let recordedPin = false
    try {
      const pngBase64 = await this.capturePauseScreenshot(
        target.browser,
        target.sessionId,
      )
      if (this.ending !== undefined || !this.isPauseOpen(generation)) {
        this.notePostReloadPinFailure(pauseId, isPostReloadContentPause)
        return
      }
      if (pauseId !== undefined) {
        this.history?.pinned(pauseId, pngBase64)
        recordedPin = true
      }
      await this.deliverPinnedFrame(
        target.viewport,
        generation,
        stopIndex,
        context,
        pngBase64,
      )
    } catch {
      if (!recordedPin)
        this.notePostReloadPinFailure(pauseId, isPostReloadContentPause)
    }
  }

  /** Whether the declared pause of this generation is still open; a screenshot answered after its continue must not pin it (the live frame would stay frozen). */
  private isPauseOpen(generation: number): boolean {
    return Boolean(
      this.debug
        ?.pauses()
        .some(
          (open) => open.kind === 'declared' && open.generation === generation,
        ),
    )
  }

  // ------------------------------------------------------------------ clicks

  async click(): Promise<ChromeExtensionClickAnswer> {
    // A stop of the server that is let go on in a moment refuses no click.
    if (this.server) await this.pauses.untilArrivalsAreRead(this.abort.signal)
    const resolved = this.assertCanClick()
    const click = resolved.clicks[this.lastBegunClick]
    if (click === undefined) throw this.noMoreActions()
    this.clickInFlight = click.index
    this.changed()
    let receipt: ExtensionClickReceipt
    try {
      receipt = await this.dispatchClick(click)
      // A settled click's steps have ended: its failure is this call's failure, and nothing is pending when the call answers.
      if (receipt.outcome === 'settled') {
        await receipt.completed
        receipt = await this.withServerStop(receipt, click.index)
      }
      if (receipt.outcome === 'paused' && this.debug)
        await waitUntilPausesCaptured(this.debug, this.abort.signal)
    } catch (error) {
      throw await this.settleClickFailure(error, click.index)
    } finally {
      this.clickInFlight = undefined
    }
    this.lastBegunClick = click.index
    this.lastReceipt = receipt
    const isLastClick = click.index >= resolved.clicks.length
    if (receipt.outcome === 'settled') {
      this.clicksPerformed = click.index
      this.afterClickWork(isLastClick)
    } else {
      this.workPending = true
      this.followClickWork(receipt, isLastClick)
    }
    this.changed()
    return this.answerOf(receipt)
  }

  /**
   * Whether a run with a server still waits for the answer to something that an operation sent.
   * @param operation - The operation, 0 for the opening.
   * @param clock - The time since the waiting began, without the time at pauses; a request that is never answered costs {@link EXTENSION_OPENING_BOUND_MS} at most.
   * @returns `false` for a run without a server.
   */
  private isAnswerAwaited(operation: number, clock: UnpausedClock): boolean {
    const { server, requests } = this
    return (
      this.ending === undefined &&
      server?.hasEnded === false &&
      requests?.hasUnanswered(operation) === true &&
      clock.elapsedMs() < EXTENSION_OPENING_BOUND_MS
    )
  }

  /**
   * Waits for the answers to what an operation sent, so that a slow route is no missed one, and then for the stops that are still being read.
   * @param isOver - Ends the wait early; a wait without it goes on through pauses.
   */
  private async untilAnswered(
    operation: number,
    clock: UnpausedClock,
    isOver: () => boolean = () => false,
  ): Promise<void> {
    while (this.isAnswerAwaited(operation, clock) && !isOver())
      await delay(EXTENSION_ANSWER_POLL_MS)
    await this.pauses.untilArrivalsAreRead(this.abort.signal)
  }

  /** Answers a click with the stop that its request reached in the server, which comes after the page has settled. A pause of the learner's own ends the wait too: only they can let the route go on. */
  private async withServerStop(
    receipt: ExtensionClickReceipt,
    operation: number,
  ): Promise<ExtensionClickReceipt> {
    if (this.server === undefined) return receipt
    const clock = startUnpausedClock(this.pauses)
    try {
      await this.untilAnswered(
        operation,
        clock,
        () => this.pauses.list().length > 0,
      )
    } finally {
      clock.stop()
    }
    return this.pauses.hasDeclaredPause()
      ? { ...receipt, outcome: 'paused' }
      : receipt
  }

  /** The refusals that consume nothing and say why a click cannot start now. */
  private assertCanClick(): ResolvedExtensionRun {
    const { resolved, debug, executor } = this
    const isAlive = this.stage === 'ready' || this.stage === 'observing'
    // An accepted ending (stop, deadline, failure) refuses the call first, also after the last click, while its cleanup still runs; a completed run keeps the answer that every click was performed.
    if (this.ending !== undefined && this.stage !== 'completed')
      throw new StudyError(
        'RUN_NOT_READY',
        'The extension run is ending and takes no further click.',
        undefined,
        EXTENSION_NOT_READY_RECOVERY,
      )
    // After the last declared click the run only observes; a completed run performed them all. One whose work still goes on, as behind a stop, is not performed yet and is named below.
    if (
      resolved !== undefined &&
      this.clicksPerformed >= resolved.clicks.length &&
      (isAlive || this.stage === 'completed')
    )
      throw this.noMoreActions()
    if (
      !isAlive ||
      resolved === undefined ||
      debug === undefined ||
      executor === undefined
    )
      throw new StudyError(
        'RUN_NOT_READY',
        'The extension run is not ready for a click.',
        undefined,
        EXTENSION_NOT_READY_RECOVERY,
      )
    if (debug.pauseState.isPaused())
      throw new StudyError(
        'RUN_PAUSED',
        'A stop is paused; continue it before the next click.',
      )
    if (this.clickInFlight !== undefined || this.workPending)
      throw new StudyError(
        'ACTION_IN_PROGRESS',
        'A click is still in progress.',
      )
    return resolved
  }

  private noMoreActions(): StudyError {
    return new StudyError(
      'NO_MORE_ACTIONS',
      'Every declared click was performed.',
    )
  }

  /** Readiness, source check and the executor for one declared click. */
  private async dispatchClick(
    click: ResolvedExtensionClick,
  ): Promise<ExtensionClickReceipt> {
    const { debug, executor } = this
    if (debug === undefined || executor === undefined)
      throw new StudyError(
        'RUN_NOT_READY',
        'The extension run is not ready for a click.',
        undefined,
        EXTENSION_NOT_READY_RECOVERY,
      )
    // A refused readiness consumes nothing: the run stays `ready`.
    await debug.ensureWorkerReady(this.abort.signal)
    this.assertAccepting()
    await this.sourceCheck?.()
    this.actionGuard = debug.beginAction()
    this.record('chrome-extension.click', {
      clickIndex: click.index,
      kind: click.kind,
      // A reload has no element, and a press may go to whatever holds the focus.
      ...('selector' in click && click.selector !== undefined
        ? { selector: click.selector }
        : {}),
    })
    return executor.run(click)
  }

  /** Decides what a failed click call does to the run: a refusal leaves it `ready`, anything else fails and cleans it up first. */
  private async settleClickFailure(
    error: unknown,
    operation: OperationNumber,
  ): Promise<StudyError> {
    this.actionGuard?.end()
    this.actionGuard = undefined
    const failure = this.shownFailure(asStudyError(error), operation)
    if (this.ending !== undefined) {
      await this.endingPromise
      return this.runFailure ?? failure
    }
    if (REFUSED_CLICK_CODES.includes(failure.code)) {
      this.viewport?.setPhase(
        describeChromeExtensionFailure(failure.message, 'refused-click'),
      )
      this.lastViewportText = undefined
      return failure
    }
    await this.endRun({ kind: 'failed', error: failure })
    return this.runFailure ?? failure
  }

  /** Gives the failure of an operation as it may be told: its sentence can name the title, and the title what the operation types. */
  private shownFailure(
    failure: StudyError,
    operation: OperationNumber,
  ): StudyError {
    const hide = (text: string): string =>
      hideInputTexts(text, this.actions(), this.inputStates, operation)
    const isShownWhole =
      hide(failure.message) === failure.message &&
      hide(failure.causeDetail) === failure.causeDetail
    return isShownWhole ? failure : hiddenRunError(failure, hide, failure.code)
  }

  /** Follows the work of a click that was still going when its call answered (`paused` or `running`): a failure ends the run, the last one leads into the observation. */
  private followClickWork(
    receipt: ExtensionClickReceipt,
    isLastClick: boolean,
  ): void {
    // An action that a stop held half way is performed once its own work has ended, not when its call answered.
    const performed = receipt.completed.then(() => {
      this.clicksPerformed = receipt.clickIndex
    })
    // The last click leads into the observation, which waits for the server by itself.
    const work = isLastClick
      ? performed
      : performed.then(() => this.untilServerIsDone(receipt.clickIndex))
    void work.then(
      () => {
        this.workPending = false
        this.afterClickWork(isLastClick)
        // The click's work ended after its call answered: the view offers the next step again.
        this.changed()
      },
      (error: unknown) => {
        this.workPending = false
        this.actionGuard?.end()
        this.actionGuard = undefined
        this.fail(this.shownFailure(asStudyError(error), receipt.clickIndex))
      },
    )
  }

  /**
   * Waits in a run with a server until nothing of an operation is under way any more: a request can leave a moment after a continued stop, and its answer can bring the next stop.
   * Called by {@link followClickWork}, so the next click is not offered before.
   */
  private async untilServerIsDone(operation: number): Promise<void> {
    if (this.server === undefined) return
    const settleMs = this.timings.settleMs ?? EXTENSION_OBSERVE_SETTLE_MS
    const { signal } = this.abort
    const clock = startUnpausedClock(this.pauses)
    try {
      await waitUntilExtensionSettled(this.pauses, settleMs, signal)
      while (this.isAnswerAwaited(operation, clock)) {
        await this.untilAnswered(operation, clock)
        await waitUntilExtensionSettled(this.pauses, settleMs, signal)
      }
    } catch (error) {
      // An ending of the run says itself why.
      if (this.ending === undefined) throw error
    } finally {
      clock.stop()
    }
  }

  /** A click's steps ended: its action guard ends, a dialog that opened late fails the run, and the last click starts the observation. */
  private afterClickWork(isLastClick: boolean): void {
    this.actionGuard?.end()
    this.actionGuard = undefined
    if (this.ending !== undefined) return
    const late = this.executor?.lateDialogRefusal()
    if (late !== undefined) return this.fail(late)
    if (isLastClick) return void this.observe()
    void this.requests?.readOperations().then(() => this.changed())
  }

  // ------------------------------------------------------------------ continue

  /** The extension's debugger of a run that stands at a declared stop, of the extension or of its server. @throws `NO_PAUSE` for any other run. */
  private debugAtDeclaredStop(): ChromeExtensionDebugger {
    const isAtStop =
      this.ending === undefined &&
      this.openPauses().some(({ kind }) => kind === 'declared')
    if (this.debug === undefined || !isAtStop)
      throw new StudyError(
        'NO_PAUSE',
        'The extension run is not paused at a declared stop.',
      )
    return this.debug
  }

  async continue(args: ExtensionContinueArguments): Promise<void> {
    const debug = this.debugAtDeclaredStop()
    this.historyPauses?.noteContinue(args.generation)
    try {
      await (this.server?.owns(args) ? this.server : debug).resume(
        args,
        this.abort.signal,
      )
    } catch (error) {
      const failure = asStudyError(error)
      // A changed source ends the run; the pause errors leave it as it is.
      if (failure.code === 'SOURCE_CHANGED')
        await this.endRun({ kind: 'failed', error: failure })
      throw this.runFailure ?? failure
    }
  }

  // ------------------------------------------------------------------ observation

  /** Reads the result after the last click and ends the run. */
  private async observe(): Promise<void> {
    const { reader, debug } = this
    if (reader === undefined || debug === undefined || this.surfaceGone) return
    try {
      const after = await this.readSettledResult(reader, debug)
      if (this.ending !== undefined || this.surfaceGone) return
      // A timer of the page can open a dialog while the result is read, and nobody declared which answer it gets.
      const late = this.executor?.lateDialogRefusal()
      if (late !== undefined) throw late
      this.setObserved(after)
      const word = this.observed
        ? extensionObservationResult(this.observed)
        : 'unavailable'
      if (word === 'unavailable' && 'unavailable' in after)
        this.runFailure = new StudyError(
          'OBSERVATION_UNAVAILABLE',
          `The result could not be read: ${hidePrivateRoots(redactSecretText(after.cause), this.roots)}.`,
        )
      await this.endRun({ kind: 'completed' })
    } catch (error) {
      // An accepted ending or a lost surface already decided the run; any other failure ends it.
      if (this.ending === undefined && !this.surfaceGone)
        await this.endRun({
          kind: 'failed',
          // A page that stands at a dialog answers no question: the dialog is the reason.
          error: this.executor?.lateDialogRefusal() ?? asStudyError(error),
        })
    }
  }

  /** Reads what the last operation left, once nothing changes it any more, with the requests that it sent. Called by {@link OwnedChromeExtensionRun.observe}. */
  private async readSettledResult(
    reader: ExtensionObservationReader,
    debug: ChromeExtensionDebugger,
  ): Promise<ExtensionObservedRawRead> {
    const signal = AbortSignal.any([
      this.abort.signal,
      this.observationAbort.signal,
    ])
    const { pauseState } = debug
    const clock = startUnpausedClock(pauseState)
    let after: ExtensionObservedRawRead
    let hasPaused: boolean
    try {
      do {
        await this.untilAnswered(this.operationBegun, clock)
        after = await observeAfterLastClick({
          ...this.timings,
          read: () => reader.read(),
          pauseState,
          signal,
          onReading: () => this.enterPhase('observing'),
        })
        hasPaused = false
        const stopListening = pauseState.onChange(() => {
          hasPaused = true
        })
        await this.requests?.readOperations()
        stopListening()
        // A stop reached meanwhile is still to be explained, or has let more of the extension run: the result can have changed behind it. So it can behind a request that left meanwhile.
      } while (
        (hasPaused ||
          pauseState.isPaused() ||
          this.isAnswerAwaited(this.operationBegun, clock)) &&
        this.ending === undefined
      )
    } finally {
      clock.stop()
    }
    return after
  }

  /** Builds and keeps the observation report from the baseline and an after read. */
  private setObserved(after: ExtensionObservedRawRead): void {
    const observe = this.resolved?.observe
    this.observed = buildExtensionObserved({
      kind: observe?.kind ?? 'text',
      ...(observe?.kind === 'storage' && { key: observe.key }),
      before: this.beforeRead ?? {
        unavailable: true,
        cause: 'no baseline was read',
      },
      after,
      maskKnown: this.maskKnown,
      observedAtMs: this.elapsedMs(),
      roots: this.roots,
    })
    const { observed } = this
    if (!observed) return
    const facts = this.resultFacts()
    this.inHistoryOrder(() => this.history?.resultObserved(observed, facts))
  }

  /** What a result says besides the observation: each operation's requests, the stops the run went without, and what the controls made of the operations. */
  private resultFacts(): ExtensionHistoryResultFacts {
    const stopsMissed = this.missedStops()
    return {
      ...(this.requests?.operations && {
        requests: this.requests.operations,
      }),
      ...(stopsMissed.length === 0 ? {} : { stopsMissed }),
      ...(this.valueNotes.length > 0 && { valueNotes: [...this.valueNotes] }),
      ...(this.server?.exitFact && {
        serverEnded: {
          exitCode: this.server.exitFact.exitCode,
          signal: this.server.exitFact.signal,
        },
      }),
    }
  }

  // ------------------------------------------------------------------ endings

  /** Fails the run with an error; the first ending wins. */
  private fail(error: StudyError): void {
    // A cleanup that rejects must not become an unhandled rejection; the failure is already recorded.
    this.endRun({ kind: 'failed', error }).catch(() => undefined)
  }

  async stop(): Promise<void> {
    if (this.endingPromise !== undefined) {
      await this.endingPromise
      // A server that could not be confirmed gone is ended by a second Stop.
      if (this.serverLeft !== undefined) await this.endServer('kill')
      return
    }
    if (this.stage === 'building') {
      // A repeat stop shares the pending one, so the stop bound is armed once and never restarts.
      this.buildStopPromise ??= this.stopDuringBuild()
      return this.buildStopPromise
    }
    if (!this.isLive)
      return this.endRun({
        kind: 'failed',
        error: new StudyError(
          'RUNTIME_FAILED',
          'The extension run was stopped before it was ready.',
        ),
      })
    return this.endRun({ kind: 'stopped' })
  }

  /**
   * Stops a run that is still building: ends the build's tree, waits for its tracked-file comparison within the stop bound, then commits the build failure when the comparison flagged a changed or unverified file, and today's stop error otherwise.
   * Called by {@link OwnedChromeExtensionRun.stop} in the `building` phase.
   */
  private async stopDuringBuild(): Promise<void> {
    this.buildAbort.abort()
    // One bound covers the wait for the build and the cleanup that follows, as every other stop's does.
    const bound = this.armStopBound()
    this.admittedStopBound = bound
    const build = this.buildSettled ?? Promise.resolve(undefined)
    const failure = await Promise.race([build, bound.passed])
    // The bound passed first: the build's tree end and tracked-file comparison are unconfirmed, so the stop must not read as a clean one.
    if (failure === false)
      return this.endRun({
        kind: 'failed',
        error: createExtensionBuildError(
          'EXTENSION_BUILD_FAILED',
          'tracked-files-unverified',
          "The build's processes could not be confirmed ended within the stop's bound, so the tracked files could not be checked.",
        ),
      })
    return this.endRun({
      kind: 'failed',
      error:
        failure instanceof StudyError &&
        failure.code === 'EXTENSION_BUILD_FAILED'
          ? failure
          : new StudyError(
              'RUNTIME_FAILED',
              'The extension run was stopped before it was ready.',
            ),
    })
  }

  /** Accepts an ending once: no further step starts, and the one cleanup runs. */
  private endRun(ending: RunEnding): Promise<void> {
    if (this.endingPromise !== undefined) return this.endingPromise
    this.ending = ending
    const view = this.view()
    const stopsNotReached = view.stopsNotReached
    if (ending.kind === 'failed') this.runFailure = ending.error
    if (ending.kind === 'stopped') {
      this.result = 'partial'
      this.observed = null
    }
    if (ending.kind === 'completed')
      this.result = stopsNotReached.length > 0 ? 'partial' : 'complete'
    this.abort.abort(
      ending.kind === 'failed'
        ? ending.error
        : new StudyError('RUNTIME_FAILED', 'The extension run ended.'),
    )
    this.observationAbort.abort()
    this.endingPromise = this.cleanup(ending).then(() => {
      this.stage = ending.kind === 'failed' ? 'failed' : 'completed'
      // The last phase text and accessible detail stay readable after the run.
      this.changed()
    })
    return this.endingPromise
  }

  /** The one cleanup path: viewport result, then debugger, executor and browser in that order, then the lease. */
  private async cleanup(ending: RunEnding): Promise<void> {
    this.cancelRunTimer?.()
    this.cancelSetupTimer?.()
    // One stop bound from the stop's admission covers every wait below (including any pending pause sync), so no step or debugger that stops answering holds the stop past it.
    const stopBound = this.admittedStopBound ?? this.armStopBound()
    // Begun in the turn that accepts the ending: a route or an entry that stands never runs on, so its process ends before anything lets go of it.
    const serverKilled =
      ending.kind === 'completed'
        ? undefined
        : this.endServerWithin('kill', stopBound.passed)
    try {
      await Promise.race([this.pauseSyncChain, stopBound.passed])
      // Detach any still-pending pause sync before settling/sealing so late CDP replies can never mutate documentGeneration or history afterward.
      this.pauseSyncDetached = true
      this.settleVanishedPauses()
      for (const cancelPinTimer of [...this.pinTimerCancels])
        this.safely(cancelPinTimer)
      this.pinTimerCancels.clear()
      await serverKilled
      await this.cleanupWithin(ending, stopBound.passed)
    } finally {
      // Close the loopback host server once (even if browser close hit the stop bound) and remove any build folder.
      await this.closeHostServer()
      await Promise.race([
        this.safelyAsync(() => this.disposeSource?.()),
        stopBound.passed,
      ])
      stopBound.cancel()
    }
  }

  /** Atomically takes and closes the loopback host server at most once so cleanup and late teardown never double-close it. */
  private async closeHostServer(): Promise<void> {
    const server = this.hostServer
    this.hostServer = undefined
    if (server) await this.safelyAsync(() => server.close())
  }

  /**
   * The cleanup's waits and closes, each wait bounded by the stop bound; called once by {@link OwnedChromeExtensionRun.cleanup}.
   * A step still in flight finishes (it was aborted) before anything is closed, so a browser that appears late is closed too; one that ignores the abort is left behind at the bound. A debugger release that does not answer within the bound is journaled and the test browser is closed without it; a browser close that does not answer within the bound reads as unconfirmed until it does.
   * @param ending - How the run ends.
   * @param boundPassed - Settles when the stop bound passes.
   * @example await this.cleanupWithin(ending, stopBound.passed)
   */
  private async cleanupWithin(
    ending: RunEnding,
    boundPassed: Promise<false>,
  ): Promise<void> {
    const didStepsSettle = await this.settlesBefore(
      this.stepsPromise,
      boundPassed,
    )
    this.showEnding(ending)
    for (const handle of this.cleanups.splice(0))
      this.safely(() => handle.dispose())
    const { debug, executor, browser } = this
    await this.settlesBefore(
      this.safelyAsync(async () => {
        // The result of a completed run already told them; any other end tells what was sent until now.
        if (ending.kind !== 'completed') await this.requests?.readOperations()
        await this.requests?.release()
      }),
      boundPassed,
    )
    this.safely(() => debug?.browserClosing())
    const didReleaseSettle = await this.settlesBefore(
      this.safelyAsync(() => debug?.release()),
      boundPassed,
    )
    // A release past the bound is left running; the run says so where its other debugger failures go.
    if (!didReleaseSettle)
      this.record('chrome-extension.debugger-error', {
        message:
          'The debugger did not let go within the stop bound; the test browser is closed without waiting for it.',
      })
    this.safely(() => executor?.dispose())
    this.cleanupResult = browser
      ? await this.closeBrowserWithin(browser, boundPassed)
      : didStepsSettle
        ? { profileLeft: false, exitConfirmed: true }
        : // A launch still under way may have made its profile and started Chrome before it hands back a browser: nothing is confirmed until it settles.
          { profileLeft: true, exitConfirmed: false }
    // A completed run closes the browser first, so the server hears no request that nobody reads.
    if (ending.kind === 'completed')
      await this.endServerWithin('finish', boundPassed)
    // The viewport is read once, after the waits above: the same one is closed here and named as handled, so a late check never closes it twice.
    const closedViewport = this.viewport
    const closedHostServer = this.hostServer
    this.safely(() => closedViewport?.close())
    // Close the host server independently of whether browser shutdown hit the stop bound so loopback ports are always freed.
    await this.closeHostServer()
    // A step that settled only after the bound may have published a viewport, host server or browser nobody closed: each is closed then.
    if (!didStepsSettle) {
      this.closeLateResources({
        browser,
        viewport: closedViewport,
        hostServer: closedHostServer,
      })
      this.resolveStepsLeftBehind()
    }
  }

  /**
   * Closes the test browser, but waits for it only until the stop bound passes; called by {@link cleanupWithin}.
   * A close that answers late reads as unconfirmed meanwhile, and its own result replaces that once it answers, merged with what a late browser's close reported in between ({@link closeIfNew}).
   * @param browser - The run's browser.
   * @param boundPassed - Settles when the stop bound passes.
   * @returns The close's result, or `{ profileLeft: true, exitConfirmed: false }` when the bound passed first.
   * @example this.cleanupResult = await this.closeBrowserWithin(browser, stopBound.passed)
   */
  private async closeBrowserWithin(
    browser: OwnedExtensionBrowser,
    boundPassed: Promise<false>,
  ): Promise<NonNullable<ChromeExtensionView['cleanup']>> {
    const closing = this.closeBrowser(browser)
    const settled = await Promise.race([closing, boundPassed])
    if (settled !== false) return settled
    void closing.then((lateResult) => {
      const otherLate = this.lateBrowserCloseResult
      this.cleanupResult = otherLate
        ? {
            profileLeft: lateResult.profileLeft || otherLate.profileLeft,
            exitConfirmed: lateResult.exitConfirmed && otherLate.exitConfirmed,
          }
        : lateResult
      this.changed()
    })
    return { profileLeft: true, exitConfirmed: false }
  }

  /** Closes the browser; a close that throws or rejects reads as a profile left behind. */
  private async closeBrowser(
    browser: OwnedExtensionBrowser,
  ): Promise<NonNullable<ChromeExtensionView['cleanup']>> {
    try {
      return await browser.close()
    } catch {
      return { profileLeft: true, exitConfirmed: false }
    }
  }

  /**
   * Arms the stop bound: {@link CHROME_EXTENSION_STOP_DEADLINE_MS} on the run's clock.
   * Called first by {@link OwnedChromeExtensionRun.cleanup}; a step or a debugger that ignores its abort would otherwise hold the stop forever.
   * @returns `passed`, which settles with `false` when the bound passes, and `cancel`, which the cleanup calls when it ends.
   * @example const stopBound = this.armStopBound()
   */
  private armStopBound(): { passed: Promise<false>; cancel: () => void } {
    let cancel = (): void => undefined
    const passed = new Promise<false>((resolve) => {
      cancel = this.input.dependencies.clock.set(
        () => resolve(false),
        CHROME_EXTENSION_STOP_DEADLINE_MS,
      )
    })
    return { passed, cancel }
  }

  /**
   * Waits for some work, but never past the stop bound; used by {@link cleanupWithin} for the in-flight step and the debugger release.
   * @param work - The work; `undefined` when there is none.
   * @param boundPassed - Settles when the stop bound passes.
   * @returns `true` when the work settled (or there was none), `false` when the bound passed first.
   * @example await this.settlesBefore(this.stepsPromise, stopBound.passed) // => false when the step never settles
   */
  private async settlesBefore(
    work: Promise<unknown> | undefined,
    boundPassed: Promise<false>,
  ): Promise<boolean> {
    if (work === undefined) return true
    return Promise.race([
      work.then(
        () => true as const,
        () => true as const,
      ),
      boundPassed,
    ])
  }

  /** After a stop bound passed, closes what the stuck step published later than the cleanup read it (a resource the cleanup already handled is not handled twice). */
  private closeLateResources(handled: HandledResources): void {
    void this.stepsPromise?.then(
      () => this.closeIfNew(handled),
      () => this.closeIfNew(handled),
    )
  }

  private closeIfNew(handled: HandledResources): void {
    if (this.viewport !== undefined && this.viewport !== handled.viewport)
      this.safely(() => this.viewport?.close())
    if (this.hostServer !== undefined && this.hostServer !== handled.hostServer)
      void this.safelyAsync(() => this.hostServer?.close())
    const lateBrowser = this.browser
    if (lateBrowser === handled.browser) {
      // The stuck step settled without a browser before its launch began: nothing was made, so the unconfirmed cleanup is confirmed. A launch that began and failed made its profile and Chrome and keeps its own close result, so the cleanup stays unconfirmed.
      if (handled.browser === undefined && this.launchedAtMs === undefined) {
        this.cleanupResult = { profileLeft: false, exitConfirmed: true }
        this.changed()
      }
      return
    }
    if (lateBrowser === undefined) return
    void this.closeBrowser(lateBrowser).then((lateResult) => {
      // Kept for a close of the run's own browser that answers after this one ({@link closeBrowserWithin}).
      this.lateBrowserCloseResult = lateResult
      // Without a browser the cleanup was left unconfirmed, so the late close's own result replaces it; after a closed browser a failed late close still reaches the run resource, never leaving a clean claim.
      const settled = this.cleanupResult
      this.cleanupResult =
        handled.browser === undefined
          ? lateResult
          : {
              profileLeft:
                (settled?.profileLeft ?? false) || lateResult.profileLeft,
              exitConfirmed:
                (settled?.exitConfirmed ?? true) && lateResult.exitConfirmed,
            }
      this.changed()
    })
  }

  /** Hands the last frame and the result line to the viewport. */
  private showEnding(ending: RunEnding): void {
    const viewport = this.viewport
    if (viewport === undefined) return
    this.safely(() => {
      if (ending.kind === 'failed') {
        if (ending.error.code === 'SURFACE_LOST') return viewport.surfaceLost()
        const text = describeChromeExtensionViewStatus(
          { ...this.view(), phase: 'failed', runFailure: ending.error },
          this.clickTitles(),
        ).viewportPhase
        if (this.surfaceAttached) return viewport.end(text)
        const kind = classifyChromeExtensionFailure(
          this.view(),
          ending.error.code,
        )
        return viewport.showFailure(
          ending.error.message,
          chromeExtensionFailureNextStep(kind),
        )
      }
      const view = this.view()
      const finished = describeChromeExtensionViewStatus(
        { ...view, phase: 'completed' },
        this.clickTitles(),
      ).viewportPhase
      viewport.setAccessibleDetail(this.accessibleDetail())
      viewport.end(
        ending.kind === 'stopped' ? `Run stopped · ${finished}` : finished,
      )
    })
  }

  /** The hidden text after the frame: the observation before and after once known. */
  private accessibleDetail(): string {
    const read = (
      value: ChromeExtensionObserved['before'] | undefined,
    ): string =>
      value === undefined
        ? 'not read'
        : 'missing' in value
          ? 'missing'
          : 'unavailable' in value
            ? 'unavailable'
            : JSON.stringify(value.value)
    return this.observed
      ? `Observation before: ${read(this.observed.before)}. After: ${read(this.observed.after)}.`
      : 'The result was not observed.'
  }

  /** Runs one cleanup step; a failure never stops the steps after it. */
  private safely(step: () => unknown): void {
    try {
      step()
    } catch {
      // Cleanup continues.
    }
  }

  private async safelyAsync(
    step: () => Promise<unknown> | undefined,
  ): Promise<void> {
    try {
      await step()
    } catch {
      // Cleanup continues.
    }
  }
}

/**
 * Creates a chrome-extension run for the service.
 * Called by the environment's `createChromeExtensionRun` hook; the service then calls `prepare`, `click`, `continue` and `stop` and reads `view`.
 * @param input - The run id, configuration, acknowledgement, journal, workspace, dependencies and optional Application view.
 * @returns A {@link ChromeExtensionRuntime} that has not started anything yet.
 * @example
 * const run = createOwnedChromeExtensionRun({ runId, configuration, acknowledgedPermissions: [], record, workspace, dependencies })
 * await run.prepare()
 */
/** Reads `frame.loaderId` from `Page.getFrameTree` on the surface session, returning `undefined` on transient CDP errors or missing frames. */
async function readMainFrameLoaderId(
  cdp: OwnedExtensionBrowser['cdp'],
  sessionId: CdpSessionId,
  timeoutMs = 250,
): Promise<string | undefined> {
  try {
    const answer = await cdp.request(
      'Page.getFrameTree',
      {},
      sessionId,
      timeoutMs,
    )
    const tree = answer.frameTree
    if (typeof tree !== 'object' || tree === null) return undefined
    const frame = Reflect.get(tree, 'frame')
    if (typeof frame !== 'object' || frame === null) return undefined
    const loaderId = Reflect.get(frame, 'loaderId')
    return typeof loaderId === 'string' && loaderId.length > 0
      ? loaderId
      : undefined
  } catch {
    return undefined
  }
}

/** True when two pause snapshots contain the exact same generations and captured objects in order. */
function samePauseSnapshot(
  left: readonly ExtensionPauseView[],
  right: readonly ExtensionPauseView[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (item, index) =>
        item.generation === right[index]?.generation &&
        item.captured === right[index]?.captured,
    )
  )
}

/** True when the surface session has finished loading the surface's document, and not a blank one or the page the tab waited at. */
async function isCommittedDocumentComplete(
  browser: OwnedExtensionBrowser,
  sessionId: CdpSessionId,
): Promise<boolean> {
  const docState = await readDocumentReadyState(browser.cdp, sessionId)
  return (
    docState !== undefined &&
    docState.readyState === 'complete' &&
    !isInitialBlankUrl(docState.href) &&
    docState.href !== browser.waitingSurfaceUrl
  )
}

/** The origin whose page the run operates: the extension's own, or the served page's for a content script. @example surfaceOriginOf(popupRun) // => 'chrome-extension://<id>' */
function surfaceOriginOf({
  surface,
  surfaceUrl,
  extensionId,
}: ResolvedExtensionRun): string {
  return surface.kind === 'content-script'
    ? new URL(surfaceUrl).origin
    : `chrome-extension://${extensionId}`
}

/** Reads `document.readyState` and `location.href` on the surface session, returning `undefined` on transient CDP errors. */
async function readDocumentReadyState(
  cdp: OwnedExtensionBrowser['cdp'],
  sessionId: CdpSessionId,
): Promise<{ readyState: string; href: string } | undefined> {
  const answer = await cdp
    .request(
      'Runtime.evaluate',
      {
        expression:
          '({ readyState: document.readyState, href: location.href })',
        returnByValue: true,
      },
      sessionId,
      500,
    )
    .catch(() => undefined)
  const result = answer && Reflect.get(answer, 'result')
  const value =
    typeof result === 'object' && result !== null
      ? Reflect.get(result, 'value')
      : undefined
  if (typeof value !== 'object' || value === null) return undefined
  const readyState = Reflect.get(value, 'readyState')
  const href = Reflect.get(value, 'href')
  return typeof readyState === 'string' && typeof href === 'string'
    ? { readyState, href }
    : undefined
}

/** True for pre-commit initial tab URLs Chrome emits right after `Target.createTarget`. */
function isInitialBlankUrl(url: string): boolean {
  return url === '' || url === 'about:blank'
}

/** Sleeps `ms` milliseconds, resolving immediately if `signal` aborts. */
function abortablePause(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** Shows the page behind a popup in the run resource: its address, and its file or title. */
function tabView(
  tab: ResolvedExtensionRun['tab'],
): Pick<NonNullable<ChromeExtensionView['extension']>, 'tab'> {
  if (tab?.url === undefined) return {}
  const { url, path, title } = tab
  return {
    tab: {
      url,
      ...(path === undefined ? {} : { path }),
      ...(title === undefined ? {} : { title }),
    },
  }
}

/** Whether a stop stands in the service worker. @example resolved.stops.some(isWorkerStop) */
function isWorkerStop({ context }: Pick<DeclaredStop, 'context'>): boolean {
  return context === 'service-worker'
}

/** A declared stop, of the extension or of its own server. */
type DeclaredStop = ResolvedExtensionStop | ResolvedExtensionServerStop

/** Every declared stop of a run in the order of the declaration, those of the extension and those of its server. @example declaredStopsOf(resolved).length // => 3 */
function declaredStopsOf({
  stops,
  server,
}: Pick<ResolvedExtensionRun, 'stops' | 'server'>): DeclaredStop[] {
  return [...stops, ...(server?.stops ?? [])].toSorted(
    (left, right) => left.index - right.index,
  )
}

/**
 * Picks what a run's history keeps of its declaration: the extension, its surface, the stops, the page below the popup, the server, the size of the page and the build.
 * Called by {@link OwnedChromeExtensionRun.startHistory}.
 * @example recordedDeclarationOf(resolved).surface // => { kind: 'popup', path: 'popup.html' }
 */
function recordedDeclarationOf(resolved: ResolvedExtensionRun) {
  const { tab, server, viewport, build } = resolved
  return {
    extension: {
      id: resolved.extensionId,
      name: resolved.manifestName,
      version: resolved.manifestVersion,
    },
    surface: resolved.surface,
    declaredStops: declaredStopsOf(resolved).map(
      ({ index, path, line, context, afterClick }) => ({
        index,
        path,
        line,
        context,
        ...(afterClick === undefined ? {} : { afterClick }),
      }),
    ),
    ...(tab && { tab: { title: tab.title, path: tab.path } }),
    ...(server && {
      apiServer: {
        packageRoot: server.declaration.packageRoot,
        entry: server.declaration.entry,
        port: server.declaration.port,
      },
    }),
    ...(viewport && { viewport }),
    ...(build && { build: builtWith(build) }),
  }
}

/** Whether a stop names the opening. @example resolved.stops.filter(isOpeningStop) */
function isOpeningStop({
  afterClick,
}: Pick<DeclaredStop, 'afterClick'>): boolean {
  return afterClick === 0
}

export function createOwnedChromeExtensionRun(
  input: OwnedChromeExtensionRunInput,
): ChromeExtensionRuntime {
  return new OwnedChromeExtensionRun(input)
}
