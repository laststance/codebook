import type {
  CdpSessionId,
  OneBasedLine,
  RunId,
  StopNumber,
} from './domainTypes'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import type { ViewportRecordingObserver } from './runtimeSupport/browserViewport'

/**
 * The host name under which Codebook serves a content script's page on this machine.
 * Made by {@link resolveChromeExtensionRun}, which takes the one that the manifest's `matches` allow.
 * @example 'localhost' // the manifest matches `http://localhost/*` only
 */
export type LoopbackHostname = '127.0.0.1' | 'localhost'

/** The execution context a declared chrome-extension stop names: the surface page, the extension's service worker, or an injected content script on a local host page. */
export type ExtensionStopContext = 'page' | 'service-worker' | 'content-script'

/** The surface a chrome-extension run opens: the manifest's action popup, one extension page, or a local loopback host page for content scripts. */
export type ExtensionSurfaceKind = 'popup' | 'page' | 'content-script'

/** The kind of one declared chrome-extension action: a pointer click, double click, or (on a `content-script` surface) a host-page reload. */
export type ExtensionActionKind = 'click' | 'dblclick' | 'reload'

/**
 * One declared stop after the pre-launch checks, with the source identity pinned at `starting` (ER20).
 * Produced by the configuration resolver; consumed by the debugger, which arms it in the session of its context.
 */
export interface ResolvedExtensionStop {
  /** 1-based position among the declared stops (SR25). */
  index: StopNumber
  /** Path relative to the extension root, forward slashes; for a `wxt-build` run the source's path relative to the repository, which is what the history names. */
  path: string
  /** Canonical absolute path inside the repository (for `wxt-build`, the project source the map lists). */
  absolutePath: string
  /** 1-based line. */
  line: OneBasedLine
  context: ExtensionStopContext
  /** SHA-256 of the file's bytes when the run started. */
  sha256: string
  /** Only a `wxt-build` stop: the text the build's source map embedded, which equals the file on disk. */
  executedText?: string
}

/** What a `wxt-build` run built: the tool, the version it resolved from the project and how long the build took. */
export interface ExtensionBuildFacts {
  tool: 'wxt'
  version: string
  durationMs: number
}

/** One declared action after validation (DR2, CR8, TZ11): a pointer click/double click with a selector and optional inputs, or a `reload` on a `content-script` surface. */
export type ResolvedExtensionClick =
  | {
      /** 1-based position among the declared actions. */
      index: number
      title: string
      selector: string
      kind: 'click' | 'dblclick'
      /** How a JavaScript dialog the step opens is answered; absent means an opened dialog fails the run (`DIALOG_UNDECLARED`). */
      dialog?: 'accept' | 'dismiss'
      /** Text inserted into the surface just before this click, in order. */
      inputs: readonly { selector: string; text: string }[]
    }
  | {
      /** 1-based position among the declared actions. */
      index: number
      title: string
      kind: 'reload'
      /** How a JavaScript dialog the step opens is answered; absent means an opened dialog fails the run (`DIALOG_UNDECLARED`). */
      dialog?: 'accept' | 'dismiss'
      /** Empty for reload; kept as an array so consumers reading `inputs` need no branch. */
      inputs: readonly []
    }

/** What a `content-script` surface serves on loopback before an ephemeral port is bound. */
export type ResolvedExtensionHostPage =
  | {
      kind: 'built-in'
      hostname: LoopbackHostname
      /** Root-anchored encoded request path, e.g. `/index.html`. */
      pathname: string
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
      /** Canonical absolute path of the pinned HTML file inside the repository. */
      absolutePath: string
      /** Exact pinned bytes served verbatim at `pathname` so symlink/alias basenames cannot diverge from ER20 pinned hashes. */
      bytes: Buffer
      /** Optional exact-port predicate re-verified once the OS binds an ephemeral port. */
      matchesBoundUrl?: (url: URL) => boolean
    }

/** One node of the seeded bookmark tree (written under "Other bookmarks"). */
export interface ExtensionSeedBookmark {
  title: string
  url?: string
  children?: readonly ExtensionSeedBookmark[]
}

/** What the run observes after its last click (CR9). */
export type ExtensionObservation =
  | { kind: 'text'; selector: string }
  | { kind: 'storage'; key: string }
  | { kind: 'popup' }

/**
 * Everything the pre-launch checks establish, handed to the launch, the debugger and the executor.
 * Built by the configuration resolver from a parsed configuration and the repository; nothing here is read again from the configuration later.
 */
export interface ResolvedExtensionRun {
  /** Canonical absolute extension root (realpath), the exact string passed to `Extensions.loadUnpacked` (SR28); for `wxt-build` the build's load root. */
  root: string
  /** The adapter's build facts; absent for an unpacked extension. */
  build?: ExtensionBuildFacts
  /** The id Chrome must answer for the root (path rule or manifest key). */
  extensionId: string
  manifestName: string
  /** The manifest's `version`. */
  manifestVersion: string
  permissions: readonly string[]
  hostPermissions: readonly string[]
  surface: { kind: ExtensionSurfaceKind; path: string }
  /** `chrome-extension://<id>/<surface path>`, or `http://<127.0.0.1|localhost>:<port><pathname>` for a `content-script` surface once its host server binds. */
  surfaceUrl: string
  /** Loopback host page descriptor for a `content-script` surface; absent for `popup` and `page`. */
  hostPage?: ResolvedExtensionHostPage
  /** The manifest's `background.service_worker`, relative to the root, when declared. */
  workerPath?: string
  stops: readonly ResolvedExtensionStop[]
  clicks: readonly ResolvedExtensionClick[]
  seed: {
    bookmarks: readonly ExtensionSeedBookmark[]
    storage: Readonly<Record<string, unknown>>
  }
  observe: ExtensionObservation
  /** SHA-256 per pinned file (manifest, surface HTML or custom host page, every stop file), keyed by absolute path (ER20). */
  pinnedHashes: Readonly<Record<string, string>>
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

/** A borrowed or temporary flat CDP session on an extension-origin page, used for TZ2 storage reads on non-extension surfaces. */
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

/** What {@link OwnedExtensionBrowser.startWorker} found when its wait ended. */
export interface WorkerStart {
  /** Whether this extension's service-worker target was listed before the deadline. */
  listed: boolean
  /** How many `ServiceWorker.startWorker` commands were sent. */
  sends: number
}

/**
 * The browser a chrome-extension run owns once the surface is open and every worker is stopped, ready for the js-debug attach (TZ1–TZ4).
 * Produced by the owned-browser launch; consumed by the debugger (attach port, surface identity) and the executor (CDP input).
 */
export interface OwnedExtensionBrowser {
  /** The browser's random local debugging port (`DevToolsActivePort`). */
  port: number
  extensionId: string
  cdp: FlatCdpConnection
  /** Target id of the open surface (popup, extension page, or loopback content-script host page). */
  surfaceTargetId: string
  /** Target id of the hidden extension-origin `manifest.json` helper tab opened when a `content-script` surface also declares `service-worker` stops. */
  workerHostTargetId?: string
  /** How many other pages at the surface url the launch closed after it opened the surface (the extension's own copies, for example an install handler's tab); the run lists a close as the `close-duplicate-surface-page` intervention. */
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
   * Attaches a flat session to the surface target and enables `Page` and `Runtime` on it, for the executor's input and observation.
   * The run calls it after the debugger attached and before the first click.
   * @returns The surface's CDP session id.
   * @throws {@link StudyError} `BROWSER_LOST` when the connection is gone; the command's own error otherwise.
   */
  attachSurface(): Promise<string>
  /**
   * Acquires an extension-origin CDP session for TZ2 `Extensions.getStorageItems`: reuses the persistent worker helper target when open, or opens a temporary `chrome-extension://<id>/manifest.json` target closed by its own target id on release.
   * @param timeoutMs - Overall budget for acquiring the session.
   */
  acquireExtensionStorageSession?(
    timeoutMs: number,
  ): Promise<ExtensionStorageSessionLease>
  /**
   * Registers a one-shot listener that fires once when the browser was lost after the launch: the CDP socket closed or the process exited without {@link OwnedExtensionBrowser.close} having begun. It never fires after `close()` began; the returned function removes the listener.
   */
  onLost(listener: () => void): () => void
  /**
   * Ends the browser and removes the profile; the run releases the debugger (the debugger's `release`) and calls `browserClosing` before it calls this, so the debugger never sees the browser vanish under an open pause.
   * Reports what could not be confirmed instead of throwing (ER18).
   */
  close(): Promise<{ profileLeft: boolean; exitConfirmed: boolean }>
}

/** One captured stop, ready for the run resource and the later save cycle (CR11). */
export interface CapturedExtensionStop {
  stopIndex: StopNumber
  /** The declared stop's file, relative to the extension root, so an explanation cites where it paused without guessing. */
  path: string
  /** The declared stop's 1-based line. */
  line: OneBasedLine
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

/** Reports that a preparation phase started, with the milliseconds on a monotonic clock since the preparation began; the run lifecycle journals it as `chrome-extension.phase` (CR15). */
export type ExtensionPhaseReporter = (
  name: ExtensionPreparationPhase,
  elapsedMs: number,
) => void

/** The surface identity and declared clicks the Application view's header and hidden text name (DR1, DR8). */
export type ExtensionViewportIdentity = {
  /** The manifest's `name`. */
  manifestName: string
  surface: { kind: ExtensionSurfaceKind; path: string }
  /** The declared click titles, in order (DR8's hidden text). */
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
 * The Application view of one chrome-extension run (DR1–DR8, DR13, ER22), implemented over the leased Application panel ({@link StudyPresentation.createChromeExtensionViewport}).
 * The run drives it in order: identity, preparing steps, the surface's screencast, phase texts and pinned pause frames, then exactly one of `surfaceLost` / `end`; `close` at every ending releases the lease without closing the kept view of an ended run.
 */
export interface ChromeExtensionViewport {
  /** Writes the header: `codebook · <name> · Extension popup` (or `Extension page <path>`), then the provenance line `Operated by chat · Test profile · seeded data` with the recording state after it (DR1, C1, C2). */
  setIdentity(identity: ExtensionViewportIdentity): void
  /** Words the recording state at the end of the provenance line: `Recording for replay`, `Recording partial · <code>` or `Not recorded · <reason>` (D16). */
  setRecording(state: ExtensionRecordingState): void
  /** Before the first frame: `Preparing the extension · step <k> of <N>: <sentence>` (DR4). */
  showPreparing(step: number, steps: number, sentence: string): void
  /**
   * Starts the screencast of the surface target on its flat session (SR6): a popup at its own CSS size with no device-metrics override, scrolled when the pane is smaller (DR7); a page with the existing 720 × 640 metrics and fit.
   * @param cdp - The run's browser-level connection.
   * @param sessionId - The surface's flat session ({@link OwnedExtensionBrowser.attachSurface}).
   */
  attachSurface(cdp: FlatCdpConnection, sessionId: CdpSessionId): Promise<void>
  /** The phase text of the header's status element (the C4 table), announced politely on a change only (DR8). */
  setPhase(text: string): void
  /** The hidden accessible text after the frame: the current context and the observation before and after once known (DR8). */
  setAccessibleDetail(detail: string): void
  /** Pins the surface's frame of a pause with its phase text, `Paused at stop <n> of <m> · <page|service worker>` (DR3); resolves once it was painted. */
  pinPause(pngBase64: string, phaseText: string): Promise<void>
  /** Lets the live frames show again after a pinned pause. */
  resumeLive(): void
  /** A failure before the surface opened: its refusal sentence and the DR10 next-step line (DR4). */
  showFailure(sentence: string, nextStep: string): void
  /** The surface closed or left the extension: the last frame stays dimmed with `Popup closed` or `Page closed` (DR4). */
  surfaceLost(): void
  /** The run ended: the last captured frame stays with `Run ended · last captured view <hh:mm:ss>` and the result line, without taking the keyboard, until the next run's view replaces it or the learner closes the tab (ER22). */
  end(resultLine: string): void
  /** Stops the screencast and releases the lease; the kept view of an ended run stays. Idempotent. */
  close(): void
}

/**
 * Creates the Application view of a chrome-extension run, before its launch (the lease must exist before the first frame).
 * @param observer - When the run records a history, the observer that receives the surface's frames; the view only offers frames to it and never waits for it.
 */
export type ChromeExtensionViewportFactory = (
  runId: RunId,
  signal?: AbortSignal,
  observer?: ViewportRecordingObserver,
) => Promise<ChromeExtensionViewport>
