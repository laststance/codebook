import { randomUUID } from 'node:crypto'

import type { Protocol } from 'devtools-protocol'

import {
  ROUTE_HANDLER_REQUEST_LIMIT,
  PAGE_REQUEST_STAMP_HEADER,
  PAGE_REQUEST_STAMP_PREFIX,
} from '../constants'
import type { Cdp } from '../runtimeSupport/cdp'

import { HeldPageRequests } from './heldPageRequests'

/** The kinds of request that reach server code; scripts, styles, images and fonts pass untouched, so the page loads as fast as before. */
const STAMPED_TYPES = [
  'Document',
  'XHR',
  'Fetch',
  'EventSource',
  'Ping',
] as const

/** Tells whether requests of a kind are stamped. @example isStampedType('Script') // => false */
export function isStampedType(
  type: Protocol.Network.ResourceType | undefined,
): boolean {
  return STAMPED_TYPES.some((stamped) => stamped === type)
}

/** A request of the page as the browser names it in its `Network` events too: the id, and what tells the hops of a redirect apart. */
type StampedRequest = { requestId: string; method: string; url: string }

/** What {@link PageRequestStamps} needs from the run. */
type PageRequestStampsOptions = Readonly<{
  /** The run's page session, reached through js-debug's `requestCDPProxy`. */
  cdp: Pick<Cdp, 'request' | 'requestQuietly' | 'on' | 'subscribe'>
  /** Every origin the run's own server answers under; a request to any other origin is never touched. */
  origins: readonly string[]
  /** Appends to the run's evidence journal. */
  record: (type: string, detail?: unknown) => unknown
}>

/**
 * Gives each request the page sends to its own server a one-time stamp, so a pause in the server names the very request it serves.
 *
 * Why it exists: nothing else is known on both sides. A method, a path and a `User-Agent` are the same for a poll, another tab and the click, and the browser's protocol gives no port of the socket, which is all Node knows (measured on Chrome 159). The stamp is a request header put on in the browser's network layer: the page's own code never sees it, and it is taken off before any code of the server runs: by the launcher in the Vite dev server ({@link ViteRequestTracker}), by Codebook's debugger in PHP ({@link PhpRequestJudge}). Created by {@link ConfiguredBrowserRun} before the page's first load of a run with a stop in one of the two ({@link declaresServedRequestStop}).
 * What no stamp names is a request of a worker or a service worker, one of another tab, and one of the server itself: a pause of the Vite dev server for it reads as matched by time only, and PHP does not pause for it.
 * @example
 * const stamps = new PageRequestStamps({ cdp, origins: ['http://localhost:5173'], record })
 * await stamps.enable() // before the page's first load
 * stamps.requestOf('codebook-request-7f0c…') // => { requestId: '7', method: 'POST', url: 'http://localhost:5173/api/notes' }
 */
export class PageRequestStamps {
  private readonly held: HeldPageRequests
  private readonly requests = new Map<string, StampedRequest>()
  private readonly recorded = new Set<string>()

  constructor(private readonly options: PageRequestStampsOptions) {
    this.held = new HeldPageRequests({
      cdp: options.cdp,
      label: 'request-stamps',
      answer: (event) => this.stamp(event),
      // A page can poll for the whole run, so a failure is told once and never per request.
      record: (type, detail) => {
        if (this.recorded.has(type)) return
        this.recorded.add(type)
        options.record(type, detail)
      },
    })
  }

  /**
   * Starts stamping the requests to the app's own origins.
   * @throws When the page session refuses the subscription or `Fetch.enable`.
   * @example await stamps.enable()
   */
  async enable(): Promise<void> {
    const { origins, record } = this.options
    await this.held.enable(
      origins.flatMap((origin) =>
        STAMPED_TYPES.map((resourceType) => ({
          urlPattern: `${origin}/*`,
          resourceType,
          requestStage: 'Request' as const,
        })),
      ),
    )
    record('request-stamps.enabled', { origins })
  }

  /**
   * Ends the stamping and forgets the requests; safe to call again and after the page session closed. Called when the run ends, before its browser closes.
   * @example await stamps.disable()
   */
  async disable(): Promise<void> {
    await this.held.disable()
    this.requests.clear()
  }

  /**
   * Finds the page's request a stamp was given to.
   * @param stamp - What the paused server code answered; `undefined` for code that serves no stamped request.
   * @returns The request as the browser names it; `undefined` for a stamp this run never gave, and for one of a worker's request, which the page's `Network` events do not hold.
   * @example stamps.requestOf(undefined) // => undefined
   */
  requestOf(stamp: string | undefined): StampedRequest | undefined {
    return stamp === undefined ? undefined : this.requests.get(stamp)
  }

  /**
   * Lets one held request go on, with its stamp.
   * @param event - The held request; each hop of a redirect is held on its own.
   * @example await this.stamp(event)
   */
  private async stamp(event: Protocol.Fetch.RequestPausedEvent): Promise<void> {
    const { requestId, networkId, request } = event
    const { method, url } = request
    const stamp = `${PAGE_REQUEST_STAMP_PREFIX}${randomUUID()}`
    if (networkId !== undefined)
      this.requests.set(stamp, { requestId: networkId, method, url })
    // The oldest goes first when the bound is passed, as in the run's own list of the page's requests.
    if (this.requests.size > ROUTE_HANDLER_REQUEST_LIMIT)
      this.requests.delete(this.requests.keys().next().value ?? stamp)
    const headers = Object.entries(request.headers).map(([name, value]) => ({
      name,
      value: String(value),
    }))
    headers.push({ name: PAGE_REQUEST_STAMP_HEADER, value: stamp })
    await this.options.cdp.requestQuietly('Fetch.continueRequest', {
      requestId,
      headers,
    })
  }
}
