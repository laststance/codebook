/** The resource types of `Network.requestWillBeSent` the page request log keeps, in lower case. */
export type PageRequestType = 'document' | 'xhr' | 'fetch'

/** How far a kept page request has come: no end seen yet, the response's status code arrived (its body may still be arriving), or the load failed or was cancelled. */
type PageRequestState = 'unanswered' | 'answered' | 'failed'

/** One request of the page to the application as a pause's `pageRequests` fact lists it: its method and path, never a query, a fragment, a header or a body. */
export type PageRequest = {
  method: string
  /** The masked pathname, within the request path bound. */
  path: string
  type: PageRequestType
  /** Milliseconds between the window's start and the request. */
  sentAfterMs: number
  state: PageRequestState
  /** The response's status code, when `state` is `answered`. */
  status?: number
}

/**
 * Live only: the requests Codebook observed the page send to the application in the pause's operation window. Never saved with the study in this cycle.
 *
 * Why it exists: at a browser pause the source line alone does not prove a sent request, so every pause of a browser run with operations carries what the page really sent, for the chat to relay. Built by {@link PageRequestLog.factAt}, with its `sentence` from {@link describePageRequests}; carried by the run's snapshot as `pageRequests`.
 */
export type PageRequestsFact =
  | {
      available: true
      /** The operation whose input opens the window; 0 = since the entry navigation was requested. */
      sinceOperation: number
      /** Oldest first: those of the window's first `PAGE_REQUEST_FACT_LIMIT` accepted requests that were sent at or before the pause's own time. */
      requests: PageRequest[]
      /** The window's accepted requests beyond the first eight, counted when the fact is built. They are not listed, and a few of them may have been sent while the pause was being read. */
      omitted: number
      /** False when the page's connection did not answer the flush in time, so the list may miss a request. */
      settled: boolean
      basis: 'observed'
      sentence: string
    }
  | { available: false; basis: 'observed'; sentence: string }
