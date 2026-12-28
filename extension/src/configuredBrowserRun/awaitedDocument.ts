import type { Cdp } from '../runtimeSupport/cdp'
import type { SecretFrameGate } from '../runtimeSupport/secretFrameGate'

/** What {@link AwaitedDocument} needs from the run. */
type AwaitedDocumentOptions = {
  gate: Pick<SecretFrameGate, 'awaitDocument' | 'endDocumentWait'>
  /** Whether a frame is the page's main frame. */
  isMainFrame(frameId: string | undefined): boolean
}

/**
 * Tells the secret frame gate while the page's main frame waits for its next document.
 *
 * Why it exists: between the request for a document and its commit Chrome answers nothing that is asked of the page. A sign-in form without a script is such a request, and the server can stand at a stop for minutes meanwhile; the gate would read the silence as a password control that stopped being safe and end the run. A document of a frame inside the page and a script's `fetch` hold no answer back.
 * Created by {@link ConfiguredBrowserRun}; fed by the page's own `Network` events and by the commits of its main frame, for every adapter of a version 3 run.
 * @example
 * const awaited = new AwaitedDocument({ gate, isMainFrame: (frameId) => frameId === 'main' })
 * cdp.subscribe(awaited.watch(cdp)) // POST /login of a form: images are withheld until the next page commits
 */
export class AwaitedDocument {
  /** The document request that is open. The main frame has one at most: a further one ends the one before it. */
  private open?: { requestId: string; loaderId: string }

  constructor(private readonly options: AwaitedDocumentOptions) {}

  /**
   * Listens to the page's document requests.
   * @param cdp - The page's channel.
   * @returns The event names to subscribe.
   * @example events.push(...awaitedDocument.watch(cdp))
   */
  watch(cdp: Pick<Cdp, 'on'>): string[] {
    cdp.on(
      'Network.requestWillBeSent',
      ({ type, frameId, requestId, loaderId }) => {
        if (type !== 'Document' || !this.options.isMainFrame(frameId)) return
        this.open = { requestId, loaderId }
        this.options.gate.awaitDocument()
      },
    )
    // An answer that opens no document (204, a download) and a request that was given up end this way too.
    cdp.on('Network.loadingFailed', ({ requestId }) => {
      if (this.open?.requestId === requestId) this.end()
    })
    return ['Network.requestWillBeSent', 'Network.loadingFailed']
  }

  /**
   * Notes a commit of the page's main frame.
   * Called by {@link ConfiguredBrowserRun} for each one.
   * @param loaderId - The committed document's loader; a commit that names none is taken for the awaited one.
   * @example awaitedDocument.noteDocument('loader-3')
   */
  noteDocument(loaderId: string | undefined): void {
    if (loaderId === undefined || this.open?.loaderId === loaderId) this.end()
  }

  private end(): void {
    this.open = undefined
    this.options.gate.endDocumentWait()
  }
}
