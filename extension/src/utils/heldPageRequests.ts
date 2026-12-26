import type { Protocol } from 'devtools-protocol'

import type { Cdp } from '../runtimeSupport/cdp'

/** What {@link HeldPageRequests} needs from its owner. */
type HeldPageRequestsOptions = Readonly<{
  /** The run's page session, reached through js-debug's `requestCDPProxy`. */
  cdp: Pick<Cdp, 'request' | 'on' | 'subscribe'>
  /** The first word of its journal entries: `<label>.failed` and `<label>.disable-failed`. */
  label: string
  /** Lets one held request go on, answers it or fails it; a request nobody settles hangs. */
  answer: (event: Protocol.Fetch.RequestPausedEvent) => Promise<void>
  /** Appends to the run's evidence journal. */
  record: (type: string, detail?: unknown) => unknown
}>

/**
 * Holds requests of the run's page in the browser's network layer until its owner has settled each one.
 *
 * Why it exists: js-debug forwards `Fetch.requestPaused` only after `JsDebug.subscribe` names it (Cycle 0105 E1), and a request held in the gap before `Fetch.disable` took effect would hang the page; both owners need the same care. Created by {@link CdnImportRedirect} and {@link PageRequestStamps}, one per run.
 * @example
 * const held = new HeldPageRequests({ cdp, label: 'request-stamps', answer, record })
 * await held.enable([{ urlPattern: 'http://localhost:5173/*' }]) // before the page's first load
 * await held.disable() // when the run ends, before the browser closes
 */
export class HeldPageRequests {
  private isEnabled = false

  constructor(private readonly options: HeldPageRequestsOptions) {}

  /**
   * Starts to hold the requests the patterns name.
   * @throws When the page session refuses the subscription or `Fetch.enable`.
   * @example await held.enable([{ urlPattern: 'https://unpkg.com/lib@*', requestStage: 'Request' }])
   */
  async enable(patterns: Protocol.Fetch.RequestPattern[]): Promise<void> {
    const { cdp, label, record } = this.options
    await cdp.subscribe(['Fetch.requestPaused'])
    cdp.on('Fetch.requestPaused', (event) => {
      this.settle(event).catch((error: unknown) =>
        record(`${label}.failed`, { cause: String(error) }),
      )
    })
    this.isEnabled = true
    await cdp.request('Fetch.enable', { patterns })
  }

  /**
   * Ends the hold; safe to call again and after the page session closed.
   * @returns Whether it was held until now.
   * @example await held.disable() // => false for a second call
   */
  async disable(): Promise<boolean> {
    if (!this.isEnabled) return false
    this.isEnabled = false
    const { cdp, label, record } = this.options
    try {
      await cdp.request('Fetch.disable', undefined)
    } catch (error) {
      // A session that is already gone holds no request back.
      record(`${label}.disable-failed`, { cause: String(error) })
    }
    return true
  }

  /** Hands a held request to the owner; one held in the gap before `Fetch.disable` took effect goes on unchanged, best effort. @example await this.settle(event) */
  private async settle(
    event: Protocol.Fetch.RequestPausedEvent,
  ): Promise<void> {
    if (this.isEnabled) return this.options.answer(event)
    await this.options.cdp
      .request('Fetch.continueRequest', { requestId: event.requestId })
      .catch(() => undefined)
  }
}
