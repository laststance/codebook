import type { OperationNumber } from '../domainTypes'

import type { TrackedRouteHandlerRequest } from './routeHandlerRequests'

/** What {@link servedRequestVerdictOf} decides for one hit of a stop in the server that serves the page's requests. */
type ServedRequestVerdict =
  /** The paused code serves this request, which the page sent after the stop's operation. */
  | { action: 'publish'; request: TrackedRouteHandlerRequest }
  /** Nothing ties the paused code to one request of the page: the pause is shown and says so. */
  | { action: 'publish'; request?: undefined }
  | { action: 'resume'; reason: 'before-operation' | 'after-retired' }

/**
 * Decides whose a hit of a stop in the Vite dev server's process, or in the PHP of a Laravel page, is.
 *
 * Why it exists: the page's stamp ({@link PageRequestStamps}) names one request for certain, and only it may be told as the page's. A request that is certainly not the operation's is passed over; a hit without a stamp may be the Vite server's own work, a service worker's or another tab's request, so it is shown as matched by time only. Called by {@link ConfiguredBrowserRun} for each hit in the Vite process, and by {@link PhpStops} for each hit in PHP, which asks only about a request it knows.
 * @param hit.request - The page's request the paused code serves; `undefined` when nothing names one.
 * @param hit.operationIndex - The stop's `afterOperation`.
 * @param hit.operationsDispatched - How many operations were sent so far.
 * @param hit.claimedRequest - The id of the request the stop already paused for.
 * @returns The verdict.
 * @example
 * servedRequestVerdictOf({ request: undefined, operationIndex: 1, operationsDispatched: 1 }) // => { action: 'publish' }
 * servedRequestVerdictOf({ request: { …, window: 0 }, operationIndex: 1, operationsDispatched: 1 }) // => { action: 'resume', reason: 'before-operation' }
 */
export function servedRequestVerdictOf(hit: {
  request: TrackedRouteHandlerRequest | undefined
  operationIndex: OperationNumber
  operationsDispatched: number
  claimedRequest?: string
}): ServedRequestVerdict {
  const { request, operationIndex, operationsDispatched, claimedRequest } = hit
  if (operationsDispatched < operationIndex)
    return { action: 'resume', reason: 'before-operation' }
  if (request === undefined) return { action: 'publish' }
  if (request.window < operationIndex)
    return { action: 'resume', reason: 'before-operation' }
  if (request.id === claimedRequest)
    return { action: 'resume', reason: 'after-retired' }
  return { action: 'publish', request }
}
