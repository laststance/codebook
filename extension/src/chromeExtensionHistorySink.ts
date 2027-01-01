import type {
  CapturedExtensionStop,
  ExtensionMissedStop,
  ExtensionStopContext,
  ExtensionSurfaceKind,
} from './chromeExtensionContracts'
import type {
  ExtensionHistoryEntryOf,
  ExtensionHistoryHeader,
  ExtensionOperationOutcome,
} from './chromeExtensionHistorySchemas'
import type { OneBasedLine, OperationNumber, StopNumber } from './domainTypes'
import type { ChromeExtensionObserved } from './runtime'
import type { ViewportRecordingObserver } from './runtimeSupport/browserViewport'
import type { ExtensionRequestsFact } from './utils/extensionRequestsFact'
import type { ServedRequestFact } from './utils/servedRequestFact'

/** The identity of one declared pause as the history journals it. */
export type ExtensionHistoryPause = {
  /** Run id, pause generation, context and stop index, joined: unique in the run. */
  pauseId: string
  generation: number
  context: ExtensionStopContext
  /** 1-based index of the declared stop. */
  stopIndex: StopNumber
  /** The surface URL for a page or content-script stop; `chrome-extension://<id>/<workerPath>` for a worker stop; the address of the extension's own server for a stop in it. */
  targetUrl: string
  /** Incremented for each new worker child session; 0 for page and content-script stops. */
  workerGeneration: number
  /** Optional host-page document generation (format 3): pairs the pause only with frames from the same document. */
  documentGeneration?: number
}

/** An operation as the history journals it: its number and kind as declared, and its title without what nobody may read. */
export type ExtensionHistoryOperation = Pick<
  ExtensionHistoryEntryOf<'operation'>,
  'index' | 'kind' | 'title'
>

/** What a result says besides the observation. */
export type ExtensionHistoryResultFacts = {
  /** What each operation sent, the opening included. */
  requests?: readonly ExtensionRequestsFact[]
  /** The declared stops the run went without, and why. */
  stopsMissed?: readonly ExtensionMissedStop[]
  /** How the extension's own server ended by itself, once it did. */
  serverEnded?: { exitCode: number | null; signal: string | null }
  /** What the controls made of the operations where that is not what was sent, without what nobody may read. */
  valueNotes?: readonly string[]
}

/**
 * What a chrome-extension run tells its history while it lives. Every method returns at once, never throws and never waits for a disk: a history that fails leaves the live run exactly as it is.
 * Implemented by {@link ChromeExtensionHistoryRecorder}; the service passes it into the run, and the run calls it where it already notices a pause, a capture, a continue, the surface ending and the result.
 */
export interface ChromeExtensionHistorySink {
  /** Receives the surface's screencast frames; give it to the Application view. */
  readonly frameObserver: ViewportRecordingObserver
  /** The stable code of the first part the history is known to miss while the run lives (a refused append, a lost filmstrip frame, the surface ending); `undefined` while nothing is missing. The capture codes of a stop never reached are known only at the seal. */
  readonly livePartialCode: string | undefined
  /** A declared stop paused. */
  pauseOpened(pause: ExtensionHistoryPause): void
  /** The run took the surface screenshot of an open pause (its pinned frame); the history stores it as that pause's `pin` frame when it can. Never waits for the screenshot: the run calls this only once it has it. */
  pinned(pauseId: string, pngBase64: string): void
  /** The pause's asynchronous capture finished. */
  captured(pauseId: string, capture: CapturedExtensionStop): void
  /** What the extension had sent up to an open pause; the end of the pause keeps it. A repeat changes nothing. */
  requestsRead?(pauseId: string, requests: ExtensionRequestsFact): void
  /** Which request of the extension its server was answering at an open pause; the end of the pause keeps it. A repeat changes nothing. */
  servedRequestRead?(pauseId: string, served: ServedRequestFact): void
  /** The history's run clock in milliseconds since the run began; the tracker reads it when a pause vanishes, to date a close it journals later. */
  nowMs(): number
  /**
   * The pause ended on its own account: it was continued, its worker went away, or the server it stood in ended.
   * @param endedAtMs - When the pause left the debugger's open set, when that was earlier than this call.
   */
  pauseClosed(
    pauseId: string,
    reason: 'continue' | 'worker-lost' | 'server-ended',
    endedAtMs?: number,
  ): void
  /** An operation's first input is about to be sent; told in the same turn, so that it stands before every pause it causes. */
  operationBegun?(operation: ExtensionHistoryOperation): void
  /**
   * An operation's own work ended. One that nobody saw end is not told, and the replay says so.
   * @param title - Its title as it may be shown now that the fields it typed into were looked at; the one of its beginning when left out.
   */
  operationEnded?(
    index: OperationNumber,
    outcome: ExtensionOperationOutcome,
    title?: string,
  ): void
  /** The run read its observation. */
  resultObserved(
    observed: ChromeExtensionObserved,
    facts?: ExtensionHistoryResultFacts,
  ): void
  /** The surface or the test browser ended while the run lived. */
  surfaceEnded(): void
  /** A host-page reload committed a new document (format 3): flushes pending pre-reload frames and advances documentGeneration. */
  documentCommitted?(): void
  /** A pause's screenshot capture failed (e.g. post-reload `document_start` before first paint), marking that pause's pin lost for capture completeness. */
  pinCaptureFailed?(pauseId: string): void
}

/** What the history's header names of the run, known once its declaration resolved. */
export type ExtensionHistoryIdentity = {
  extension: { id: string; name: string; version: string }
  surface: { kind: ExtensionSurfaceKind; path: string }
  declaredStops: readonly {
    index: number
    path: string
    line: OneBasedLine
    context: ExtensionStopContext
    /** The operation the stop names, 0 for the opening; absent for any. */
    afterClick?: number
  }[]
  /** The page that a popup opened over. */
  tab?: ExtensionHistoryHeader['tab']
  /** The extension's own server; absent for a run that starts none. */
  apiServer?: ExtensionHistoryHeader['apiServer']
  /** The size that the run declared for its page; absent when it declared none. */
  viewport?: ExtensionHistoryHeader['viewport']
  /** The Chrome that runs the extension, as `--version` reports it. */
  chromeVersion: string
  /** What built the extension; absent for an unpacked run. */
  build?: ExtensionHistoryHeader['build']
}
