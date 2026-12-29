import type {
  PageRequest,
  PageRequestAnsweredBy,
  PageRequestsFact,
} from './pageRequestsFact'

/** What {@link describePageRequests} words: the parts of a pause's `pageRequests` fact that its sentence names. */
type PageRequestsSentenceInput =
  | (Pick<
      Extract<PageRequestsFact, { available: true }>,
      'sinceOperation' | 'requests' | 'omitted' | 'settled'
    > & { available: true })
  | {
      available: false
      /** The first line of the refusal, already masked by the caller. */
      reason: string
    }

/** Names a count with its noun, `1 request` and `2 requests`. @example countRequests(2) // => '2 requests' */
export function countRequests(count: number): string {
  return `${count} ${count === 1 ? 'request' : 'requests'}`
}

/** The words that end an answered request's state when the answer did not come from the network, so the chat never takes it for the server's answer. */
const ANSWER_SOURCE_WORDS: Record<PageRequestAnsweredBy, string> = {
  'browser-cache': " from the browser's cache",
  'service-worker': ' from a service worker',
}

/**
 * Words where one listed request stands, as far as Codebook observed it: `no answer yet`, `status 200 received` or `failed or cancelled`.
 * An `answered` request's status line arrived (`Network.responseReceived`), while its body may still be streaming; a `failed` one also covers a request the page cancelled (`Network.loadingFailed`), so the words claim no more than that. An answer of the browser's cache or a service worker says so (`status 200 received from the browser's cache`).
 */
export function describeRequestState(
  request: Pick<PageRequest, 'state' | 'status' | 'answeredBy'>,
): string {
  if (request.state === 'unanswered') return 'no answer yet'
  if (request.state === 'failed') return 'failed or cancelled'
  // An answered request carries its status; without one the sentence still states only that a status arrived.
  const received =
    request.status === undefined
      ? 'status received'
      : `status ${request.status} received`
  // An answer that did not come over the network names where it came from.
  return request.answeredBy === undefined
    ? received
    : `${received}${ANSWER_SOURCE_WORDS[request.answeredBy]}`
}

/**
 * Words one listed request: its method and path, how long after the window's start it was sent and where it stands.
 * @param request - The request as the fact lists it; its path is already masked.
 * @param timeBase - What the time counts from, `the input` or `the start of the entry load`.
 * @returns For example `GET /shop/orders (312 ms after the input, status 200 received)`.
 */
function describeListedRequest(request: PageRequest, timeBase: string): string {
  return `${request.method} ${request.path} (${request.sentAfterMs} ms after ${timeBase}, ${describeRequestState(request)})`
}

/**
 * Words the sentence a pause's `pageRequests` fact carries, so the chat relays it instead of wording a request list itself.
 *
 * Why it exists: at a browser pause the source line alone does not prove a sent request, and the chat must be able to say what was observed and nothing more. Every sentence names only what Codebook observed: it never says a request was caused by the paused code, and never that none was sent, only that none was observed. Called by {@link PageRequestLog.factAt} whenever a fact is built.
 * @param input - The window, its listed requests, the count of the unlisted ones and whether the page's connection confirmed the list; or, for a page whose requests cannot be observed, the refusal's first line (already masked by the caller).
 * @returns
 * - no request listed: `No request of the page to the application was observed between operation 1's input and this pause.` (window 0: `… between the start of the entry load and this pause.`)
 * - some listed: `Between operation 1's input and this pause, Codebook observed the page send 2 requests to the application: GET /a (312 ms after the input, no answer yet); POST /a (418 ms after the input, status 200 received).` A failed or cancelled load reads `failed or cancelled`; an answer of the browser's cache reads `status 200 received from the browser's cache`, one of a service worker `status 200 received from a service worker`.
 * - unlisted requests: the sentence ends ` 3 more requests of this window are not listed.`
 * - not confirmed: the sentence ends ` The page's connection did not confirm in time, so this list may be incomplete.`
 * - unavailable: `Codebook could not observe the page's requests in this editor (<reason>), so it cannot tell whether the page sent one.`
 * @example
 * ```ts
 * describePageRequests({ available: true, sinceOperation: 1, requests: [], omitted: 0, settled: true })
 * // => "No request of the page to the application was observed between operation 1's input and this pause."
 * ```
 */
export function describePageRequests(input: PageRequestsSentenceInput): string {
  if (!input.available)
    return `Codebook could not observe the page's requests in this editor (${input.reason}), so it cannot tell whether the page sent one.`
  // Window 0 counts from the entry navigation, every later window from its operation's input.
  const isEntryWindow = input.sinceOperation === 0
  const windowStart = isEntryWindow
    ? 'the start of the entry load'
    : `operation ${input.sinceOperation}'s input`
  const timeBase = isEntryWindow ? windowStart : 'the input'
  const listed =
    input.requests.length === 0
      ? `No request of the page to the application was observed between ${windowStart} and this pause.`
      : `Between ${windowStart} and this pause, Codebook observed the page send ${countRequests(input.requests.length)} to the application: ${input.requests
          .map((request) => describeListedRequest(request, timeBase))
          .join('; ')}.`
  // Requests past the first eight are counted and never listed.
  const unlisted =
    input.omitted === 0
      ? ''
      : ` ${input.omitted} more ${input.omitted === 1 ? 'request of this window is' : 'requests of this window are'} not listed.`
  // A flush that did not come back in time means a request event may still be on its way.
  const unconfirmed = input.settled
    ? ''
    : " The page's connection did not confirm in time, so this list may be incomplete."
  return `${listed}${unlisted}${unconfirmed}`
}
