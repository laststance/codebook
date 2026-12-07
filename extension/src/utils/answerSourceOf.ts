import type { Protocol } from 'devtools-protocol'

import type { PageRequestAnsweredBy } from './pageRequestsFact'

/**
 * Tells where the browser took a response from when it was not the network: its own cache or a service worker.
 *
 * Why it exists: when the browser's cache or a service worker gave the answer, Codebook did not observe whether the application's server was asked (the cache may have confirmed it with the server, the worker may have passed the request on), so a pause's `pageRequests` fact must not read it as the server's answer (Cycle 0166 review). Called by the browser run for each `Network.responseReceived` it hands to {@link PageRequestLog.answered}, and for the `redirectResponse` of a redirect hop.
 * @param response - The response fields of `Network.responseReceived` that name its source.
 * @returns
 * - `browser-cache` for an answer from the disk cache or the prefetch cache
 * - `service-worker` for an answer of a service worker
 * - `undefined` for an answer from the network
 * @example
 * answerSourceOf({ fromDiskCache: true })     // => 'browser-cache'
 * answerSourceOf({ fromServiceWorker: true }) // => 'service-worker'
 * answerSourceOf({})                          // => undefined
 */
export function answerSourceOf(
  response: Pick<
    Protocol.Network.Response,
    'fromDiskCache' | 'fromPrefetchCache' | 'fromServiceWorker'
  >,
): PageRequestAnsweredBy | undefined {
  if (response.fromServiceWorker === true) return 'service-worker'
  // The disk and the prefetch cache are both the browser's own; the memory cache is told by `Network.requestServedFromCache` instead.
  return response.fromDiskCache === true || response.fromPrefetchCache === true
    ? 'browser-cache'
    : undefined
}
