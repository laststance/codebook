import type { z } from 'zod'

import type { pageRequestsFactSchema } from '../configuredStudySchemas'

/**
 * The requests Codebook observed the page send to the application in a pause's operation window, as the pause carries them and a format 26 study keeps them key for key.
 *
 * Why it exists: at a browser pause the source line alone does not prove a sent request, so every pause of a version 3 run carries what the page really sent, for the chat to relay and for the replay to show with the saved moment. Built by {@link PageRequestLog.factAt}, with its `sentence` from {@link describePageRequests}; carried by the run's snapshot as `pageRequests` and saved by {@link captureStudy}. Inferred from {@link pageRequestsFactSchema}, so the live fact and the saved one cannot drift apart.
 */
export type PageRequestsFact = z.infer<typeof pageRequestsFactSchema>

/** One request of the page to the application as a pause's `pageRequests` fact lists it: its method and path, never a query, a fragment, a header or a body. */
export type PageRequest = Extract<
  PageRequestsFact,
  { available: true }
>['requests'][number]

/** The resource types of `Network.requestWillBeSent` the page request log keeps, in lower case. */
export type PageRequestType = PageRequest['type']

/** Where an answer that did not come straight from the network came from: the browser's own cache (memory, disk or prefetch; it may have confirmed the answer with the server) or a service worker (it may have passed the request on). Codebook did not observe whether the application's server was asked. */
export type PageRequestAnsweredBy = NonNullable<PageRequest['answeredBy']>
