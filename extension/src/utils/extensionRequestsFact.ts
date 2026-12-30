import { z } from 'zod'

import {
  observedRequestShape,
  pageRequestsSentenceSchema,
  requestMethodSchema,
  requestPathSchema,
} from '../configuredStudySchemas'
import {
  EXTENSION_CLICK_LIMIT,
  EXTENSION_REQUEST_HOST_LIMIT_CHARS,
  PAGE_REQUEST_FACT_LIMIT,
} from '../constants'

/** Which part of an extension sent a request: the popup or the extension page with its own workers, the extension's service worker, or its offscreen document. */
export const extensionRequestSenderSchema = z.enum([
  'surface',
  'service-worker',
  'offscreen-document',
])

/** One request that a part of the extension sent: never a query, a fragment, a header or a body. */
const extensionRequestSchema = z
  .strictObject({
    sentBy: extensionRequestSenderSchema,
    method: requestMethodSchema,
    /** The host with its port. */
    host: z.string().min(1).max(EXTENSION_REQUEST_HOST_LIMIT_CHARS),
    /** The masked pathname; only for a server on this computer, the learner's own. */
    path: requestPathSchema.optional(),
    /** What the code used: `ping` is `navigator.sendBeacon`, `websocket` the opening of a WebSocket. */
    type: z.enum([
      'document',
      'xhr',
      'fetch',
      'eventsource',
      'ping',
      'websocket',
    ]),
    ...observedRequestShape,
  })
  // A status code arrives with an answer only.
  .refine(
    (request) => request.status === undefined || request.state === 'answered',
    'Use a status only with state answered.',
  )

/**
 * The requests that Codebook observed the extension send in one operation, with the sentence that the chat relays and a replay shows.
 *
 * Why it exists: at a stop the source line alone does not prove a sent request, and in an extension the popup and its service worker can both send. Built by {@link ExtensionRequestLog}, its sentence by {@link describeExtensionRequests}; saved in a format 5 history.
 * @example
 * extensionRequestsFactSchema.parse({ operation: 0, requests: [], omitted: 0, resources: 0, settled: true, sentence: 'No request of the extension was observed between the start of the opening and this pause.' })
 */
export const extensionRequestsFactSchema = z.strictObject({
  /** The operation in which they were sent; 0 is the opening. */
  operation: z.number().int().min(0).max(EXTENSION_CLICK_LIMIT),
  /** Oldest first, at most {@link PAGE_REQUEST_FACT_LIMIT}. */
  requests: z.array(extensionRequestSchema).max(PAGE_REQUEST_FACT_LIMIT),
  /** How many more the code sent in the operation. */
  omitted: z.number().int().nonnegative(),
  /** How many went out for pictures, styles, fonts and scripts, which are only counted. */
  resources: z.number().int().nonnegative(),
  /** False when a part of the extension did not answer in time, so the list may miss a request. */
  settled: z.boolean(),
  sentence: pageRequestsSentenceSchema,
})

export type ExtensionRequestsFact = z.infer<typeof extensionRequestsFactSchema>
export type ExtensionRequest = z.infer<typeof extensionRequestSchema>
