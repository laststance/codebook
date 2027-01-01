import type { ExtensionServerDeclaration } from './chromeExtensionServerSchema'
import type { EXTENSION_SERVER_CONTEXT } from './constants'
import type {
  CdpSessionId,
  OneBasedLine,
  RunId,
  StopNumber,
} from './domainTypes'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import type {
  ViewportRecordingObserver,
  ViewportSurface,
} from './runtimeSupport/browserViewport'
import type { PageSize } from './runtimeSupport/utils/pageMetricsOf'

/**
 * The host name under which Codebook serves a content script's page on this machine.
 * Made by {@link resolveChromeExtensionRun}, which takes the one that the manifest's `matches` allow.
 * @example 'localhost' // the manifest matches `http://localhost/*` only
 */
export type LoopbackHostname = '127.0.0.1' | 'localhost'

/** The context of a stop that the test browser runs: the surface page, the extension's service worker, or an injected content script on a local host page. */
export type ExtensionBrowserContext =
  'page' | 'service-worker' | 'content-script'

/** The execution context a declared chrome-extension stop names: one of the test browser, or the extension's own server beside it. */
export type ExtensionStopContext =
  ExtensionBrowserContext | typeof EXTENSION_SERVER_CONTEXT

/** The surface a chrome-extension run opens: the manifest's action popup, one extension page, or a local loopback host page for content scripts. */
export type ExtensionSurfaceKind = 'popup' | 'page' | 'content-script'

/** The kinds of a declared chrome-extension action, as the configuration and the click event name them: a pointer click, a double click, a right click, a drag from one element to another, the page run's `text`, `choose` and `press`, the extension's button in the toolbar (never beside a popup), or (on a `content-script` surface) a host-page reload. */
export const EXTENSION_ACTION_KINDS = [
  'click',
  'dblclick',
  'contextmenu',
  'drag',
  'text',
  'choose',
  'press',
  'toolbar',
  'reload',
] as const

/** One of {@link EXTENSION_ACTION_KINDS}. */
export type ExtensionActionKind = (typeof EXTENSION_ACTION_KINDS)[number]

/**
 * One declared stop after the pre-launch checks, with the source identity pinned at `starting`.
 * Produced by the configuration resolver; consumed by the debugger, which arms it in the session of its context.
 */
export interface ResolvedExtensionStop {
  /** 1-based position among the declared stops. */
  index: StopNumber
  /** Path relative to the extension root, forward slashes; for a built extension the source's path relative to the repository, which is what the history names. */
  path: string
  /** Canonical absolute path inside the repository (for a built extension, the source the map lists). */
  absolutePath: string
  /** 1-based line. */
  line: OneBasedLine
  context: ExtensionBrowserContext
  /** The operation whose code the stop is in, 0 for the opening; absent for a stop that any operation can reach. */
  afterClick?: number
  /** SHA-256 of the file's bytes when the run started. */
  sha256: string
  /** The file's text when the run started; for a stop of a built extension the text that the build's source map embedded, which equals it. */
  text: string
  /** Only when the build's map counts the source from its bundler's folder and not from the map (`webpack://app/./src/a.ts`, or `src/a.ts` beside a map in `dist/`): that name, which the debugger is told to read as {@link ResolvedExtensionStop.absolutePath}. */
  mapSource?: string
}

/** One declared stop in the extension's own server, found in a file below its package. */
export type ResolvedExtensionServerStop = Pick<
  ResolvedExtensionStop,
  'index' | 'path' | 'absolutePath' | 'line' | 'afterClick' | 'sha256' | 'text'
> & {
  context: typeof EXTENSION_SERVER_CONTEXT
}

/** The extension's own server as a run starts it. Made by {@link resolveExtensionServer} before anything starts. */
export type ResolvedExtensionServer = {
  declaration: ExtensionServerDeclaration
  stops: readonly ResolvedExtensionServerStop[]
}

/** How the extension's own server stands, as the run resource shows it. */
export type ExtensionServerView = {
  packageRoot: string
  entry: string
  port: number
  state: 'starting' | 'listening' | 'ended'
  /** How the process ended by itself, once it did. */
  exit?: { exitCode: number | null; signal: string | null }
  /** The last lines that the server wrote, masked. */
  outputTail?: string
}

/** On which side of the operation that a stop names its line ran, without a pause for the learner. */
export type ExtensionHitOutside =
  'ran-before-its-operation' | 'ran-after-its-operation'

/** A declared stop that the run ended without, and why: its line ran beside its operation, its operation never came, or the line was not seen to run in it. */
export type ExtensionMissedStop = {
  stop: StopNumber
  reason:
    | ExtensionHitOutside
    | 'operation-not-performed'
    | 'not-seen'
    /** The extension's own server had ended by itself. */
    | 'server-ended'
}

/** What built the extension of a run: the project's own WXT with the version resolved from it, or the project's own script with the folder it wrote (no `script` for a folder loaded as an earlier build left it), and how long the build took. */
export type ExtensionBuildFacts =
  | { tool: 'wxt'; version: string; durationMs: number }
  | { tool: 'project'; folder: string; script?: string; durationMs: number }

/** What every declared action carries, whatever its kind. */
type ResolvedExtensionActionCommon = {
  /** 1-based position among the declared actions. */
  index: number
  title: string
  /** How a JavaScript dialog the step opens is answered; absent means an opened dialog fails the run (`DIALOG_UNDECLARED`). */
  dialog?: 'accept' | 'dismiss'
}

/** An action a page run has too ({@link prepareOperation} performs both): one text, one option of a select, or one key. */
export type ResolvedExtensionOperation = ResolvedExtensionActionCommon & {
  /** Empty: only a pointer click takes inputs; kept as an array so consumers reading `inputs` need no branch. */
  inputs: readonly []
} & (
    | { kind: 'text'; selector: string; text: string }
    | { kind: 'choose'; selector: string; value: string }
    | { kind: 'press'; key: string; selector?: string }
  )

/** An action of several inputs of the mouse: a right click, or a drag of one element to another. Performed by {@link prepareExtensionGesture}, which also tells what the page got of it. */
export type ResolvedExtensionGesture = ResolvedExtensionActionCommon & {
  /** Empty: only a pointer click takes inputs. */
  inputs: readonly []
} & (
    | { kind: 'contextmenu'; selector: string }
    | { kind: 'drag'; selector: string; to: string }
  )

/** One declared action after validation: a pointer click or double click with a selector and optional inputs, a right click or a drag, one of the page run's operations, the extension's button in the toolbar, or a `reload` on a `content-script` surface. */
export type ResolvedExtensionClick =
  | (ResolvedExtensionActionCommon & {
      selector: string
      kind: 'click' | 'dblclick'
      /** Text inserted into the surface just before this click, in order. */
      inputs: readonly { selector: string; text: string }[]
    })
  | ResolvedExtensionOperation
  | ResolvedExtensionGesture
  | (ResolvedExtensionActionCommon & { kind: 'toolbar'; inputs: readonly [] })
  | (ResolvedExtensionActionCommon & { kind: 'reload'; inputs: readonly [] })

/** What a `content-script` surface serves on loopback before an ephemeral port is bound. */
export type ResolvedExtensionHostPage =
  | {
      kind: 'built-in'
      hostname: LoopbackHostname
      /** Root-anchored encoded request path, e.g. `/index.html`. */
      pathname: string
      /** The page's title; the content-script host's own when left out. */
      title?: string
      /** Optional exact-port predicate re-verified once the OS binds an ephemeral port. */
      matchesBoundUrl?: (url: URL) => boolean
    }
  | {
      kind: 'file'
      hostname: LoopbackHostname
      /** Root-anchored encoded request path matched against `content_scripts`, e.g. `/fixtures/host.html`. */
      pathname: string
      /** Canonical directory under the repository from which relative sibling assets may be served. */
      pageRoot: string
      /** Canonical absolute path of the pinned file inside the repository; its name says how it is served. */
      absolutePath: string
      /** Exact pinned bytes served verbatim at `pathname` so symlink/alias basenames cannot diverge from the pinned hashes. */
      bytes: Buffer
      /** Optional exact-port predicate re-verified once the OS binds an ephemeral port. */
      matchesBoundUrl?: (url: URL) => boolean
    }

/** One `chrome.*` call of a run's seed, made in the extension's own page before the surface opens. */
export interface ExtensionSeedCall {
  /** The dotted name as the extension's code writes it, such as `chrome.tabs.create`. */
  method: string
  /** The call's arguments; `{ "$call": n, "field": "id" }` anywhere in them stands for the answer of the n-th call (1-based) or for that field of it. */
  arguments: readonly unknown[]
  /** The configuration field the call comes from, named when Chrome refuses it. */
  from: string
}

/** One node of the seeded bookmark tree (created under "Other bookmarks"). */
export interface ExtensionSeedBookmark {
  title: string
  url?: string
  children?: readonly ExtensionSeedBookmark[]
}

/** What the run observes after its last click. */
export type ExtensionObservation =
  | { kind: 'text'; selector: string }
  | { kind: 'storage'; key: string }
  | { kind: 'popup' }

/**
 * Everything the pre-launch checks establish, handed to the launch, the debugger and the executor.
 * Built by the configuration resolver from a parsed configuration and the repository; nothing here is read again from the configuration later.
 */
export interface ResolvedExtensionRun {
  /** Canonical absolute extension root (realpath), the exact string passed to `Extensions.loadUnpacked`; for a built extension the build's load root. */
  root: string
  /** The adapter's build facts; absent for an unpacked extension. */
  build?: ExtensionBuildFacts
  /** Where the debugger finds the sources a bundler names by a url of its own (`webpack://…`): js-debug's `sourceMapPathOverrides`; absent when the maps name files. */
  sourceMapPathOverrides?: Readonly<Record<string, string>>
  /** The id Chrome must answer for the root (path rule or manifest key). */
  extensionId: string
  manifestName: string
  /** The manifest's `version`. */
  manifestVersion: string
  permissions: readonly string[]
  hostPermissions: readonly string[]
  surface: { kind: ExtensionSurfaceKind; path: string }
  /** `chrome-extension://<id>/<surface path>` with the query and fragment the manifest or the configuration names, or `http://<127.0.0.1|localhost>:<port><pathname>` for a `content-script` surface once its host server binds. */
  surfaceUrl: string
  /** Loopback host page descriptor for a `content-script` surface; absent for `popup` and `page`. */
  hostPage?: ResolvedExtensionHostPage
  /** The declared size of the page; absent for the ordinary one, and for a popup. */
  viewport?: PageSize
  /** The page in the tab that the popup opens over; absent when the popup opens over an empty tab. */
  tab?: ResolvedPopupTab
  /** The manifest's `background.service_worker`, relative to the root, when declared. */
  workerPath?: string
  /** The declared stops that the test browser runs; those of the server stand in {@link ResolvedExtensionRun.server}. */
  stops: readonly ResolvedExtensionStop[]
  /** The extension's own server; absent when none is declared. */
  server?: ResolvedExtensionServer
  clicks: readonly ResolvedExtensionClick[]
  /** Every call of the seed in order: the bookmark tree, the storage, then the declared calls ({@link extensionSeedCalls}). */
  seed: readonly ExtensionSeedCall[]
  observe: ExtensionObservation
  /** SHA-256 per pinned file (manifest, surface HTML or custom host page, every stop file), keyed by absolute path. */
  pinnedHashes: Readonly<Record<string, string>>
}

/** The page that a popup opens over, as the learner's own page stands behind the popup. */
export interface ResolvedPopupTab {
  hostPage: ResolvedExtensionHostPage
  /** The page's file below the repository; absent for the page that Codebook makes. */
  path?: string
  /** The query and the fragment that the page is opened with. */
  suffix?: string
  /** The title of the page that Codebook makes. */
  title?: string
  /** Where the page is served, once its server has a port. */
  url?: string
}

/** One resolved loopback host candidate (`127.0.0.1` or `localhost`) with its own stops and pinned hashes, tried in order until one binds an eligible port. */
export interface ResolvedExtensionHostCandidate {
  hostPage: ResolvedExtensionHostPage
  stops: readonly ResolvedExtensionStop[]
  pinnedHashes: Readonly<Record<string, string>>
}

/**
 * What {@link resolveChromeExtensionRun} returns before an ephemeral `content-script` host server binds its port: `popup` and `page` carry `surfaceUrl` directly; `content-script` carries `hostPage` (plus optional fallback `hostCandidates` when multiple loopback hosts resolve) with `surfaceUrl` unset until the host listener binds.
 */
export type ResolvedExtensionDeclaration = Omit<
  ResolvedExtensionRun,
  'surfaceUrl'
> & {
  surfaceUrl?: string
  hostCandidates?: readonly ResolvedExtensionHostCandidate[]
}

/** A borrowed or temporary flat CDP session on an extension-origin page, used for storage reads on non-extension surfaces. */
export interface ExtensionStorageSessionLease {
  sessionId: CdpSessionId
  /** Releases the lease (closing a temporary target by its own target id, or leaving a persistent worker helper open). */
  close(): Promise<void>
}

/**
 * A browser-level CDP connection that routes flattened target sessions (`sessionId`), used for the browser Codebook owns.
 * Implemented by {@link WebSocketFlatCdp} (a separate client from the js-debug page proxy's `Cdp`); the launch, the debugger, the executor, the observation and the Application view depend only on this shape.
 */
export interface FlatCdpConnection {
  /** Sends one command to the browser target (no `sessionId`) or to an attached target session. */
  request(
    method: string,
    params: Record<string, unknown>,
    sessionId?: CdpSessionId,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>>
  /** Observes one event method on the browser or any session; the listener receives the event's session when it has one. */
  on(
    method: string,
    listener: (
      params: Record<string, unknown>,
      sessionId?: CdpSessionId,
    ) => void,
  ): () => void
  /** Tells once when the connection ended, whether the socket closed by itself or {@link FlatCdpConnection.close} was called; returns the unsubscribe. A listener added after the end is called at once. */
  onClose(listener: () => void): () => void
  close(): void
}

/** What the extension says of its button over the run's page, asked right before the button is pressed. */
export interface ExtensionToolbarState {
  /** Whether the button is switched on, as the extension's own calls left it. */
  isEnabled: boolean
  /** Whether the extension can switch the button on by rules (`chrome.declarativeContent`): `isEnabled` is `false` then whatever the rules say (measured, 20 of 20). */
  mayBeOnByRules: boolean
  /** The page that a press opens instead of telling the extension; empty when it opens none. */
  popup: string
  /** Whether a press opens the extension's side panel instead of telling the extension. */
  opensPanel: boolean
}

/** The extension's button over the run's own page; made by {@link OwnedExtensionBrowser.toolbarButton} for one press. */
export interface ExtensionToolbarButton {
  /** Asks the run's page whether it is the one in front of its window: the button belongs to that page alone. @throws When the page does not answer, as at a stop. */
  isInFront(): Promise<boolean>
  /** Has the browser put the run's page in front, which the page hears of; {@link ExtensionToolbarButton.isInFront} tells when it stands there. */
  bringForward(): Promise<void>
  /** Asks the extension for the button's state over the page in front; `undefined` when it does not answer, as at a stop. */
  readState(): Promise<ExtensionToolbarState | undefined>
  /** Presses the button once. Chrome's answer says that it was pressed, not that the extension's `onClicked` ran. */
  press(): Promise<void>
}

/** What {@link OwnedExtensionBrowser.startWorker} found when its wait ended. */
export interface WorkerStart {
  /** Whether this extension's service-worker target was listed before the deadline. */
  listed: boolean
  /** How many `ServiceWorker.startWorker` commands were sent. */
  sends: number
}

/**
 * The browser a chrome-extension run owns once the surface is open and every worker is stopped, ready for the js-debug attach.
 * Produced by the owned-browser launch; consumed by the debugger (attach port, surface identity) and the executor (CDP input).
 */
export interface OwnedExtensionBrowser {
  /** The local port the debugger attaches to: a {@link CdpBridge} before the browser's own debugging port, so a starting service worker waits for its stops. */
  port: number
  extensionId: string
  cdp: FlatCdpConnection
  /** Target id of the open surface (popup, extension page, or loopback content-script host page). */
  surfaceTargetId: string
  /**
   * The page of the extension at which a popup or an extension page waits, and which runs none of its code: the debugger attaches there, the run sets its stops, and then the surface goes to {@link OwnedExtensionBrowser.surfaceAddress} in the same tab. Absent for a content script's host page, which waits on an empty page and opens before the debugger attaches.
   */
  waitingSurfaceUrl?: string
  /** The surface's own address, with the query and the fragment that the manifest or the extension itself gave the popup. */
  surfaceAddress: string
  /** Lets the held pages run on: the scripts of every page but the waiting surface are held from the last stop of the workers on, so that none of them wakes the worker before the debugger is there. */
  releasePages(): Promise<void>
  /** Target id of the hidden extension-origin `manifest.json` helper tab opened when a `content-script` surface also declares `service-worker` stops. */
  workerHostTargetId?: string
  /** How many pages of the extension's own (for example an install handler's tab) the launch closed: copies of the surface, and a page in the tab a popup opens from; the run lists a close as the `close-duplicate-surface-page` intervention. */
  closedDuplicateSurfacePages: number
  /** How many times the launch actually stopped extension service workers (`ServiceWorker.stopAllWorkers`); used by the run to disclose `stop-all-workers` truthfully. */
  stoppedWorkersCount?: number
  /** A session of the run's own about:blank page, used for `ServiceWorker.*` commands. */
  controlSessionId: CdpSessionId
  /** Owner-marked profile folder. */
  profile: string
  /**
   * Starts the extension's service worker (`ServiceWorker.startWorker`) and waits until its target is listed.
   * Chrome answers the command at once and discards whether the worker started, so the command is sent again every second until this extension's `service_worker` target is listed or `deadlineAt` passes.
   * @param deadlineAt - The `performance.now()` reading at which the wait ends; every request and pause inside it is bounded by the time left.
   * @param signal - The run's abort signal; a Stop ends the wait with the signal's reason.
   * @returns `listed` is whether the worker target was listed; `sends` counts the `ServiceWorker.startWorker` commands sent (0 for an extension without a declared worker, which returns at once with `listed: false`). Never rejects for time.
   * @throws {@link StudyError} `BROWSER_LOST` when the connection ended; `CHROME_COMMAND_UNAVAILABLE` when Chrome lacks the command.
   */
  startWorker(deadlineAt: number, signal?: AbortSignal): Promise<WorkerStart>
  /** Stops every service worker and waits until none of the extension's remains, at most `boundMs`. */
  stopWorkers(boundMs: number): Promise<void>
  /**
   * Attaches a flat session to the surface target, for the executor's input and observation: enables `Page` and `Runtime` on it, and gives a page its size.
   * The run calls it once, before the surface goes to {@link OwnedExtensionBrowser.surfaceAddress}: a page that reads its width as it starts finds the run's.
   * @returns The surface's CDP session id.
   * @throws {@link StudyError} `BROWSER_LOST` when the connection is gone; the command's own error otherwise.
   */
  attachSurface(): Promise<string>
  /**
   * Acquires an extension-origin CDP session for `Extensions.getStorageItems`: reuses the persistent worker helper target when open, or opens a temporary `chrome-extension://<id>/manifest.json` target closed by its own target id on release.
   * @param timeoutMs - Overall budget for acquiring the session.
   */
  acquireExtensionStorageSession?(
    timeoutMs: number,
  ): Promise<ExtensionStorageSessionLease>
  /**
   * Finds the extension's button over the surface, for a `toolbar` action; nothing is pressed yet.
   * @returns `undefined` when the surface's tab is not found.
   */
  toolbarButton?(): Promise<ExtensionToolbarButton | undefined>
  /**
   * Registers a one-shot listener that fires once when the browser was lost after the launch: the CDP socket closed or the process exited without {@link OwnedExtensionBrowser.close} having begun. It never fires after `close()` began; the returned function removes the listener.
   */
  onLost(listener: () => void): () => void
  /**
   * Ends the browser and removes the profile; the run releases the debugger (the debugger's `release`) and calls `browserClosing` before it calls this, so the debugger never sees the browser vanish under an open pause.
   * Reports what could not be confirmed instead of throwing.
   */
  close(): Promise<{ profileLeft: boolean; exitConfirmed: boolean }>
}

/** One captured stop, ready for the run resource and the later save cycle. */
export interface CapturedExtensionStop {
  stopIndex: StopNumber
  /** The declared stop's file, relative to the extension root, so an explanation cites where it paused without guessing. */
  path: string
  /** The 1-based line on which the stop stood ({@link extensionStopPlace}). */
  line: OneBasedLine
  /** The line it was declared on, only where the debugger put it on a later line of its statement. */
  declaredLine?: OneBasedLine
  context: ExtensionStopContext
  /** Incremented for each new worker child session; 0 for page stops. */
  workerGeneration: number
  /** A page stop's URL is the surface URL; a worker stop's URL is derived from the manifest's worker path (`chrome-extension://<id>/<workerPath>`) because js-debug exposes no URL for a worker session, and the session tree proves the worker belongs to the surface. */
  targetUrl: string
  sha256: string
  capturedAtMs: number
  snapshot: ReplayDebugSnapshot
}

/** The preparation phases of a chrome-extension run reported through `onPhase`, named as the run phase state machine names them: the owned launch reports `launching`, `installing` and `opening`; the debugger reports `attaching`, `waking` and `arming`. */
export type ExtensionPreparationPhase =
  'launching' | 'installing' | 'opening' | 'attaching' | 'waking' | 'arming'

/** Reports that a preparation phase started, with the milliseconds on a monotonic clock since the preparation began; the run lifecycle journals it as `chrome-extension.phase`. */
export type ExtensionPhaseReporter = (
  name: ExtensionPreparationPhase,
  elapsedMs: number,
) => void

/** The surface identity and declared clicks the Application view's header and hidden text name. */
export type ExtensionViewportIdentity = {
  /** The manifest's `name`. */
  manifestName: string
  surface: { kind: ExtensionSurfaceKind; path: string }
  /** The declared click titles, in order for the hidden text. */
  clickTitles: readonly string[]
  /** The declared stops' files as canonical absolute paths: the only files the Application group's lease moves out when the editor opens them in front of the view. */
  stopFiles: readonly string[]
}

/** What the Application view's header says of the run's recording: the history records, it is partial with the stable code of the first missing part, or no history started and the cause (shortened) says why. */
export type ExtensionRecordingState =
  | { kind: 'recording' }
  | { kind: 'partial'; code: string }
  | { kind: 'not-recorded'; reason: string }

/**
 * The Application view of one chrome-extension run, implemented over the leased Application panel ({@link StudyPresentation.createChromeExtensionViewport}).
 * The run drives it in order: identity, preparing steps, the surface's screencast, phase texts and pinned pause frames, then exactly one of `surfaceLost` / `end`; `close` at every ending releases the lease without closing the kept view of an ended run.
 */
export interface ChromeExtensionViewport {
  /** Writes the header: `codebook · <name> · Extension popup` (or `Extension page <path>`), then the provenance line `Operated by chat · Test profile · seeded data` with the recording state after it. */
  setIdentity(identity: ExtensionViewportIdentity): void
  /** Words the recording state at the end of the provenance line: `Recording for replay`, `Recording partial · <code>` or `Not recorded · <reason>`. */
  setRecording(state: ExtensionRecordingState): void
  /** Before the first frame: `Preparing the extension · step <k> of <N>: <sentence>`. */
  showPreparing(step: number, steps: number, sentence: string): void
  /**
   * Starts the screencast of the surface target on its flat session: a popup at its own CSS size, scrolled when the pane is smaller; a page at the run's size, fitted into the pane.
   * @param cdp - The run's browser-level connection.
   * @param sessionId - The surface's flat session ({@link OwnedExtensionBrowser.attachSurface}).
   * @param surface - What is shown ({@link shownSurfaceOf}).
   */
  attachSurface(
    cdp: FlatCdpConnection,
    sessionId: CdpSessionId,
    surface: ViewportSurface,
  ): Promise<void>
  /** The phase text of the header's status element, announced politely on a change only. */
  setPhase(text: string): void
  /** The hidden accessible text after the frame: the current context and the observation before and after once known. */
  setAccessibleDetail(detail: string): void
  /** Pins the surface's frame of a pause with its phase text, `Paused at stop <n> of <m> · <page|service worker>`; resolves once it was painted. */
  pinPause(pngBase64: string, phaseText: string): Promise<void>
  /** Lets the live frames show again after a pinned pause. */
  resumeLive(): void
  /** A failure before the surface opened: its refusal sentence and the next-step line. */
  showFailure(sentence: string, nextStep: string): void
  /** The surface closed or left the extension: the last frame stays dimmed with `Popup closed` or `Page closed`. */
  surfaceLost(): void
  /** The run ended: the last captured frame stays with `Run ended · last captured view <hh:mm:ss>` and the result line, without taking the keyboard, until the next run's view replaces it or the learner closes the tab. */
  end(resultLine: string): void
  /** Stops the screencast and releases the lease; the kept view of an ended run stays. Idempotent. */
  close(): void
}

/**
 * Creates the Application view of a chrome-extension run, before its launch (the lease must exist before the first frame).
 * @param observer - When the run records a history, the observer that receives the surface's frames; the view only offers frames to it and never waits for it.
 * @param onWindowAwaited - Told when the view starts and ends its wait for the editor window to come to the front.
 */
export type ChromeExtensionViewportFactory = (
  runId: RunId,
  signal?: AbortSignal,
  observer?: ViewportRecordingObserver,
  onWindowAwaited?: (isAwaited: boolean) => void,
) => Promise<ChromeExtensionViewport>
