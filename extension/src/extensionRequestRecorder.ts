import type { FlatCdpConnection } from './chromeExtensionContracts'
import type { CdpSessionId } from './domainTypes'
import { ExtensionRequestWatch } from './runtimeSupport/extensionRequestWatch'
import { ExtensionRequestLog } from './utils/extensionRequestLog'
import type { ExtensionRequestsFact } from './utils/extensionRequestsFact'
import type { TextMasker } from './utils/keptRequestPathOf'
import type { ServedRequestAnswer } from './utils/servedRequestAnswerOf'
import type { ServedRequestFact } from './utils/servedRequestFact'

/** What the recorder needs of its run. */
type ExtensionRequestRecorderOptions = {
  cdp: Pick<FlatCdpConnection, 'request' | 'on'>
  extensionId: string
  surface: 'popup' | 'page'
  surfaceSessionId: CdpSessionId
  /** The run's masks for a path and a host. */
  maskers: readonly TextMasker[]
  /** The texts that the run typed into secret fields so far. */
  typedSecrets?: () => readonly string[]
}

/**
 * Tells, for each pause and each operation of an extension run, which requests the popup or page and the service worker had sent.
 *
 * Why it exists: an event of the network and a pause come over different connections, so a fact is read only after every part of the extension confirmed that its events have arrived; this ties the listening ({@link ExtensionRequestWatch}) to the keeping ({@link ExtensionRequestLog}).
 * Created by {@link OwnedChromeExtensionRun} for a popup or an extension page, before the surface goes to its own page.
 * @example
 * const requests = new ExtensionRequestRecorder({ cdp, extensionId, surface: 'popup', surfaceSessionId, maskers })
 * await requests.start()
 * (await requests.readAtPause(Date.now())).sentence // => 'No request of the extension was observed between the start of the opening and this pause.'
 */
export class ExtensionRequestRecorder {
  private readonly log: ExtensionRequestLog
  private readonly watch: ExtensionRequestWatch
  private operationFacts: ExtensionRequestsFact[] | undefined
  private readonly extensionOrigin: string

  constructor({
    surface,
    maskers,
    typedSecrets,
    ...watched
  }: ExtensionRequestRecorderOptions) {
    this.log = new ExtensionRequestLog({ surface, maskers, typedSecrets })
    this.watch = new ExtensionRequestWatch({ ...watched, log: this.log })
    this.extensionOrigin = `chrome-extension://${watched.extensionId}`
  }

  /** Listens from here on; the opening begins now. */
  async start(): Promise<void> {
    await this.watch.start()
    this.noteOperation(0)
  }

  /** Notes that an operation begins, right before its first input. @example requests.noteOperation(1) */
  noteOperation(operation: number): void {
    this.log.noteOperation(operation, Date.now())
  }

  /** Notes whether anything of the run stands at a stop; called at each change of its pauses. @example requests.noteStop(pauses.isPaused()) */
  noteStop(isStopped: boolean): void {
    this.log.noteStop(isStopped, Date.now())
  }

  /**
   * Reads what was sent up to a pause, in the operation it belongs to. Called by the debugger while it captures the pause.
   * @param pausedAtMs - When the run first heard of the pause.
   * @example (await requests.readAtPause(pause.pausedAtMs)).requests[0]?.state // => 'unanswered'
   */
  async readAtPause(pausedAtMs: number): Promise<ExtensionRequestsFact> {
    const isSettled = await this.watch.settle()
    return this.log.factAtPause(pausedAtMs, isSettled)
  }

  /**
   * Tells which request of the extension its server is answering at a pause. Called by {@link ExtensionApiServer} for each hit of a declared stop.
   * @param answer - What the paused server said of its request.
   * @param pause - The server's port, and when it paused.
   * @example (await requests.servedBy(answer, { port: 4100, pausedAtMs })).sentence // => 'The server is answering POST /links, which the service worker sent.'
   */
  async servedBy(
    answer: ServedRequestAnswer,
    pause: { port: number; pausedAtMs: number },
  ): Promise<ServedRequestFact> {
    const settled = await this.watch.settle()
    const { extensionOrigin } = this
    return this.log.servedBy({ ...pause, answer, extensionOrigin, settled })
  }

  /** Reads what each operation sent so far. Called when the opening and when each operation has ended, and before the run ends. */
  async readOperations(): Promise<void> {
    const isSettled = await this.watch.settle()
    this.operationFacts = this.log.factsOfOperations(isSettled)
  }

  /** Whether a request of an operation has no answer yet, as far as its events have arrived. @example requests.hasUnanswered(0) // => true while the popup waits for its server */
  hasUnanswered(operation: number): boolean {
    return this.log.hasUnanswered(operation)
  }

  /** What each operation sent, the opening included, as of the last {@link ExtensionRequestRecorder.readOperations}; `undefined` before the first. */
  get operations(): readonly ExtensionRequestsFact[] | undefined {
    return this.operationFacts
  }

  /** Stops listening. Called in the run's cleanup. */
  release(): Promise<void> {
    return this.watch.release()
  }
}
