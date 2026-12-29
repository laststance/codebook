import {
  OPERATION_SETTLE_BOUND_MS,
  REPOSITORY_RUN_TIMEOUT_MS,
} from '../constants'
import type { Cdp } from '../runtimeSupport/cdp'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { navigatedDocumentOf } from '../utils/navigatedDocumentOf'

/**
 * Opens an address in the page and tells when the browser shows the document that answered it.
 *
 * Why it exists: Chrome answers `Page.navigate` when the document is about to come, not when it stands, and answers a download the same way. What is read of the page in between belongs to the page before, and would tell a result of the operation that nobody saw.
 * Created by {@link ConfiguredBrowserRun} for its operations that open an address; it tells this part each document of the main frame.
 * @example
 * const opening = new AddressOpening(abort.signal)
 * await opening.open(cdp, 'http://localhost:3000/orders') // => undefined, once /orders or the page it redirects to stands
 */
export class AddressOpening {
  /** The loaders of the documents that came since the address was asked for; absent while none is. */
  private arrived?: Set<string>

  constructor(private readonly signal: AbortSignal) {}

  /** Whether an address was asked for and its document does not stand yet. */
  get isUnderWay(): boolean {
    return this.arrived !== undefined
  }

  /** Notes a document of the main frame. @example opening.noteDocument('loader-3') */
  noteDocument(loaderId: string | undefined): void {
    if (loaderId !== undefined) this.arrived?.add(loaderId)
  }

  /**
   * Opens an address once.
   * A stop in the server holds the answer back, so the run's own limits end that wait.
   * @param cdp - The page's channel.
   * @param url - The address.
   * @returns Why no new document came, in Chrome's words where it has any; `undefined` once the document stands.
   * @throws What ends the run meanwhile.
   * @example await opening.open(cdp, 'http://localhost:3000/export.csv') // => 'net::ERR_ABORTED'
   */
  async open(
    cdp: Pick<Cdp, 'request'>,
    url: string,
  ): Promise<string | undefined> {
    const arrived = new Set<string>()
    this.arrived = arrived
    try {
      const answer = await cdp.request(
        'Page.navigate',
        { url },
        REPOSITORY_RUN_TIMEOUT_MS,
      )
      const document = navigatedDocumentOf(answer)
      if (!document) return answer?.errorText ?? 'it answered with no page'
      await waitUntil(
        () => arrived.has(document.loaderId),
        'the document of the opened address',
        OPERATION_SETTLE_BOUND_MS,
        this.signal,
      )
      return undefined
    } catch (error) {
      if (error instanceof WaitTimeoutError) return 'its document did not come'
      throw error
    } finally {
      this.arrived = undefined
    }
  }
}
