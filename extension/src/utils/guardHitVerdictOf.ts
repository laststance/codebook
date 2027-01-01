import type { PageRequest, PageStopHitVerdict } from './pageStopHitVerdictOf'
import { percentDecodedText } from './percentDecodedText'

/** What the paused proxy or middleware tells of the request it serves; every field is absent where Next does not keep it. */
export type GuardedRequest = {
  address?: string
  /** Whether the request only fetches a page ahead of a visit; known while Next's own request is in reach. */
  isPrefetch?: boolean
  /** Whether Codebook sent the request itself, to have the page built. */
  isOwnRequest?: boolean
  /** What the browser wants the answer for (`sec-fetch-dest`): `document`, `empty`, `image`, … */
  destination?: string
  /** The request's cookies as one header; empty for a request without any, and absent when no request could be read. */
  cookies?: string
}

/** A request of the page to the application that is no visit: a page fetched ahead, or what its code asks for by itself. */
export type RequestBeside = { address: string; isPrefetch: boolean }

/** The destinations of a visit: a document, and what the router fetches for one. */
const VISIT_DESTINATIONS: ReadonlySet<string> = new Set(['document', 'empty'])

/**
 * Decides whether a pause in the project's proxy or middleware serves the visit that the stop is declared for.
 *
 * Why it exists: Next runs this code for every matched request: other pages, images, prefetches, and the page that Next's server fetches for itself after a redirecting action. The request that is served names its address, and the browser's own list of requests says whether the page went there.
 * Called by {@link PageStops} for a pause in the layer of the proxy.
 * @param hit - What the paused code tells of its request, where the page went since the operation, and what it asked for beside that.
 * @param isPage - Whether an address shows the declared page.
 * @returns
 * - A pause on the way to the page, for a visit that the browser reports
 * - A pause known by the server alone (`route`), for the page that Next fetches for itself after an action
 * - An unconfirmed pause, where another request of the page to the same address cannot be told from the visit
 * - A hit to let go on: a request of Codebook's own, one that could not be read or has no address, another address, a prefetch, or a request that is no visit
 * @example
 * guardHitVerdictOf({ served: { address: 'http://localhost:3000/orders', isPrefetch: false, cookies: '' }, requests: [{ kind: 'document', address: 'http://localhost:3000/orders' }], beside: [] }, (address) => address.endsWith('/orders'))
 * // => { action: 'pause', address: 'http://localhost:3000/orders', basis: 'navigation' }
 */
export function guardHitVerdictOf(
  hit: {
    served: GuardedRequest
    requests: readonly PageRequest[]
    beside: readonly RequestBeside[]
  },
  isPage: (address: string) => boolean,
): PageStopHitVerdict {
  const { served, requests } = hit
  // The page's own request goes to the same address.
  if (served.isOwnRequest) return { action: 'resume', reason: 'preparation' }
  // Nobody can tell which cookies the paused code holds, so none of its values is shown.
  if (served.cookies === undefined)
    return { action: 'resume', reason: 'unread-request' }
  if (!canBeVisit(served)) return { action: 'resume', reason: 'no-visit' }
  const asked = requests.filter((request) => isPage(request.address))
  const address = served.address ?? documentServedBy(served, requests)
  if (address === undefined) {
    const last = asked.at(-1)
    return last
      ? { action: 'pause', address: last.address, basis: 'unconfirmed' }
      : { action: 'resume', reason: 'unnamed-request' }
  }
  if (!isPage(address)) return { action: 'resume', reason: 'other-page' }
  // A pattern (`/orders/[id]`) names many pages: only a request for this very one is its visit.
  const isAskedByPage = asked.some((request) =>
    isSamePath(request.address, address),
  )
  const isAskedByServer = requests.some(({ kind }) => kind === 'action')
  if (!isAskedByPage && !isAskedByServer)
    return { action: 'resume', reason: 'no-visit' }
  if (isLikeOneBeside(served, hit.beside, isPage))
    return { action: 'pause', address, basis: 'unconfirmed' }
  return {
    action: 'pause',
    address,
    basis: isAskedByPage ? 'navigation' : 'route',
  }
}

/** Whether two addresses name one page: the origin is left out, since a team's own proxy asks the server under another one. Called by {@link guardHitVerdictOf}. @example isSamePath('https://app.example.test/orders/17/', 'http://localhost:3000/orders/17?tab=new') // => true */
function isSamePath(one: string, other: string): boolean {
  const [left, right] = [one, other].map((address) =>
    percentDecodedText(new URL(address).pathname).replace(/\/$/, ''),
  )
  return left === right
}

/** Whether a request can lead to a page: no prefetch, no image, no script. Called by {@link guardHitVerdictOf}. @example canBeVisit({ destination: 'image' }) // => false */
const canBeVisit = ({ isPrefetch, destination }: GuardedRequest): boolean =>
  isPrefetch !== true &&
  (destination === undefined || VISIT_DESTINATIONS.has(destination))

/**
 * Whether another request of the page went to the same address and looks like this one. Only a visit is fetched as a document, and Next's own request tells a prefetch.
 * Called by {@link guardHitVerdictOf}.
 * @example isLikeOneBeside({ destination: 'empty', isPrefetch: false }, [{ address: '/orders', isPrefetch: true }], isOrders) // => false
 */
function isLikeOneBeside(
  { isPrefetch, destination }: GuardedRequest,
  beside: readonly RequestBeside[],
  isPage: (address: string) => boolean,
): boolean {
  if (destination === 'document') return false
  return beside.some(
    (request) =>
      isPage(request.address) && !(request.isPrefetch && isPrefetch === false),
  )
}

/**
 * Names the document a request without an address stands for: the main frame asked for one alone since the operation, and only a document is fetched as one.
 * Next 14 keeps no address once the proxy has awaited something. Called by {@link guardHitVerdictOf}.
 * @example documentServedBy({ destination: 'document' }, [{ kind: 'document', address: '/orders' }]) // => '/orders'
 */
function documentServedBy(
  { destination }: GuardedRequest,
  requests: readonly PageRequest[],
): string | undefined {
  const documents = requests.filter(({ kind }) => kind === 'document')
  return destination === 'document' && documents.length === 1
    ? documents[0]!.address
    : undefined
}
