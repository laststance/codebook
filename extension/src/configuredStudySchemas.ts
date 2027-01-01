import { z } from 'zod'

import { citationContextSchema } from './citationSchemas'
import {
  API_REQUEST_COUNT_LIMIT,
  API_REQUEST_METHOD_LIMIT_CHARS,
  API_REQUEST_METHOD_TOKEN_PATTERN,
  API_REQUEST_PATH_LIMIT_CHARS,
  API_REQUEST_SEVERAL_MIN_COUNT,
  BOOK_MAX_ANCHORS,
  CONFIGURED_CAPTURE_PHASES,
  CROSS_RUNTIME_CAPTURE_PHASES,
  CROSS_RUNTIME_STUDY_VERSION,
  RECORDED_LOCATION_STUDY_VERSION,
  VITE_STUDY_VERSION,
  CONFIGURED_OBSERVATION_LIMIT,
  CONFIGURED_STUDY_VERSION,
  KEY_LENGTH_LIMIT,
  MAX_EXPLANATIONS,
  OPERATIONS_STUDY_VERSION,
  PACKAGE_ROOT_STUDY_VERSION,
  ENTRY_BROWSER_STUDY_VERSION,
  PAGE_NOT_DRAWN_STUDY_VERSION,
  PAGE_REQUESTS_STUDY_VERSION,
  DEV_SERVER_STUDY_VERSION,
  LARAVEL_STUDY_VERSION,
  SEVERAL_PAGES_STUDY_VERSION,
  TYPED_TEXT_STUDY_VERSION,
  TYPING_CHARACTER_LIMIT,
  UNMET_DECLARATION_STUDY_VERSION,
  REDACTED_CITATION_STUDY_VERSION,
  REDACTION_MASK,
  PAGE_REQUEST_FACT_LIMIT,
  PAGE_REQUEST_STATUS_MAX,
  PAGE_REQUEST_STATUS_MIN,
  PAGE_REQUESTS_SENTENCE_LIMIT_CHARS,
  LINE_BREAK_OR_CONTROL_CHARACTER_PATTERN,
  REQUEST_PATH_PATTERN,
  HOLD_STUDY_VERSION,
  PRESS_STUDY_VERSION,
  REVERSE_PROXY_STUDY_VERSION,
  STATIC_PAGE_STUDY_VERSION,
  MODULE_EVALUATION_STUDY_VERSION,
  ROUTE_HANDLER_STUDY_VERSION,
  API_ROUTE_STUDY_VERSION,
  EXPO_VERSION_MAX_CHARS,
  EXPO_WEB_API_SERVER_STUDY_VERSION,
  VITE_API_SERVER_STUDY_VERSION,
  EXPO_WEB_STUDY_VERSION,
  NEXT_LIBRARY_STUDY_VERSION,
  REACT_SCRIPTS_LIBRARY_STUDY_VERSION,
  REACT_SCRIPTS_STUDY_VERSION,
  VITE_LIBRARY_STUDY_VERSION,
  VITE_PACKAGE_ROOT_STUDY_VERSION,
  VITE_SERVER_STUDY_VERSION,
  SERVER_RENDER_STUDY_VERSION,
  REPOSITORY_ENTRY_PATH_LIMIT_CHARS,
  REPOSITORY_OPERATION_LIMIT,
  MAX_UI_TEXT_CHARS,
  REFERENCE_LENGTH_LIMIT,
  REPOSITORY_BROWSER_ACTION,
  REPOSITORY_BROWSER_PROFILE,
  REPOSITORY_INSPECTION_LIMIT,
  REPOSITORY_LITERAL_LIMIT_CHARS,
  API_PROXY_PATHS_MAX_ENTRIES,
  API_PROXY_PATH_MAX_CHARS,
  GUARDED_VISIT_STUDY_VERSION,
  VIEWPORT_STUDY_VERSION,
  OPERATION_KINDS,
  OPERATION_REDIRECT_LIMIT,
} from './constants'
import { repositoryItemSchema } from './identitySchemas'
import { savedLearningSummarySchema } from './learningSummarySchemas'
import { sourceSchema, studyIdSchema } from './legacyStudySchemas'
import { libraryRunFactsSchema } from './libraryRunFactsSchema'
import { phpInspectionPathSchema } from './phpInspectionPathSchema'
import { replayDebugSnapshotSchema } from './replayDebugSchemas'
import {
  inspectionPathSchema,
  studyConfigurationSchema,
} from './repositoryConfigSchemas'
import {
  bookDocumentSchema,
  bookNodeSchema,
  repositorySourceSchema,
} from './repositorySchemas'
import { bookAnchorSchema, repositoryHashSchema } from './sourceSchemas'
import { capturedImageSchema, selectionSchema } from './studySchemas'

const shortText = z.string().min(1).max(REFERENCE_LENGTH_LIMIT)
export const configuredPauseSchema = z.strictObject({
  sessionId: z.string().min(1).max(KEY_LENGTH_LIMIT),
  threadId: z.number().int().nonnegative(),
  generation: z.number().int().positive(),
})
/** The key of a fact: its mode, then its path in JavaScript's grammar or, for a PHP stop, in PHP's. Only the first `:` parts the two, since an array key of PHP may hold one (`value:$data['a:b']`). */
export const configuredFactPathSchema = z.string().refine((value) => {
  const modeEnd = value.indexOf(':')
  const mode = value.slice(0, modeEnd)
  const path = value.slice(modeEnd + 1)
  return (
    (mode === 'value' || mode === 'type') &&
    (inspectionPathSchema.safeParse(path).success ||
      phpInspectionPathSchema.safeParse(path).success)
  )
}, 'Use a declared value:<path> or type:<path> inspection.')
/** Snapshot-scoped reference to a declared inspection by zero-based index (`inspection:0`), used when the inspection path itself collides with a learner secret (Format 28, MCP API 1.51). */
export const inspectionIndexRefSchema = z
  .string()
  .regex(/^inspection:(0|[1-9]\d*)$/, 'Use an inspection:<index> reference.')
  .refine(
    (value) =>
      Number(value.slice('inspection:'.length)) < REPOSITORY_INSPECTION_LIMIT,
    'Use a declared inspection index within the inspection limit.',
  )
/** Key allowed in a saved observation's `values` map and `unavailableValues[].path`; `inspection:<index>` is permitted only in Format 28. */
const configuredObservationFactKeySchema = z.union([
  configuredFactPathSchema,
  inspectionIndexRefSchema,
])
// JSON preserves this marker as observed undefined, distinct from missing facts and the literal string.
export const configuredFactValueSchema = z.union([
  z.string().max(REPOSITORY_LITERAL_LIMIT_CHARS),
  z.number().finite(),
  z.boolean(),
  z.null(),
  // Markers for a value that is not a bounded primitive: undefined itself, and an object or function whose members are not captured.
  z.strictObject({ type: z.enum(['undefined', 'object', 'function']) }),
])
export const configuredDescriptorSchema = z.strictObject({
  itemId: repositoryItemSchema,
  bookTitle: bookDocumentSchema.shape.title,
  nodeTitle: bookNodeSchema.shape.title,
  anchors: z.array(bookAnchorSchema).min(1).max(BOOK_MAX_ANCHORS),
  citationContext: citationContextSchema,
  sources: z.array(repositorySourceSchema).min(1).max(BOOK_MAX_ANCHORS),
})
/** Which path a request took to the API: straight to its origin, or through the dev server under a declared prefix. */
const apiRequestRouteSchema = z.enum(['api-origin', 'dev-server-proxy'])
/** A declared `apiServer.proxyPaths` prefix as an `apiRequest` fact keeps it. */
const apiRequestProxyPathSchema = z
  .string()
  .min(1)
  .max(API_PROXY_PATH_MAX_CHARS)
  .regex(
    /^\/[^?#*]*$/,
    'Use a prefix that starts with "/" and has no "*", "?" or "#".',
  )
  // A control character would reach the saved text and sentences.
  .refine((value) => !/\p{Cc}/u.test(value), {
    message: 'Use a prefix without control characters.',
  })
/**
 * What an unattributed fact of a proxy-aware run watched: ports and declared prefixes only, never host strings.
 * `devServerPort` is present only when `proxyPaths` is not empty.
 */
const apiRequestWatchedSchema = z
  .strictObject({
    apiPort: z.number().int().min(1).max(65_535),
    devServerPort: z.number().int().min(1).max(65_535).optional(),
    proxyPaths: z
      .array(apiRequestProxyPathSchema)
      .max(API_PROXY_PATHS_MAX_ENTRIES),
  })
  // A dev server port names the proxy route, so it only goes with declared prefixes.
  .refine(
    (watched) =>
      watched.devServerPort === undefined || watched.proxyPaths.length > 0,
    { message: 'devServerPort is kept only with a non-empty proxyPaths.' },
  )
export type ApiRequestWatched = z.infer<typeof apiRequestWatchedSchema>
/** One cited fact on a saved explanation: either its captured `{ path, value }`, or a Format 28 redacted reference `{ inspectionIndex, redacted: true }` naming the stop's declared inspection without repeating a secret path or value. */
const configuredCitedFactSchema = z.union([
  z.strictObject({
    path: configuredFactPathSchema,
    value: configuredFactValueSchema,
  }),
  z.strictObject({
    inspectionIndex: z
      .number()
      .int()
      .nonnegative()
      .max(REPOSITORY_INSPECTION_LIMIT - 1),
    redacted: z.literal(true),
  }),
])
export type ConfiguredCitedFact = z.infer<typeof configuredCitedFactSchema>
/** An upper-case HTTP method token as a saved request fact (`apiRequest`, `pageRequests`) names it, or {@link REDACTION_MASK} in Format 28 when the method collided with a learner secret. */
export const requestMethodSchema = z.union([
  z.literal(REDACTION_MASK),
  z
    .string()
    .max(API_REQUEST_METHOD_LIMIT_CHARS)
    .regex(
      API_REQUEST_METHOD_TOKEN_PATTERN,
      'Use an upper-case HTTP method token.',
    ),
])
/** A request's pathname as a saved request fact (`apiRequest`, `pageRequests`) keeps it: at most {@link API_REQUEST_PATH_LIMIT_CHARS} characters, never a query, a fragment or a control character. {@link keptRequestPathOf} gives every new path this shape (the path as sent, or `/[masked]`); a study saved earlier may hold a path with a `[masked]` segment or one cut at the bound. */
export const requestPathSchema = z
  .string()
  .max(API_REQUEST_PATH_LIMIT_CHARS)
  .regex(
    REQUEST_PATH_PATTERN,
    'Use a request path that starts with "/" and has no query, fragment or control characters.',
  )

/**
 * The request a format 19 server pause was tied to: the one page request the API was serving when it paused (`attributed`, matched by time), or the reason no single request could be named (`unattributed`: none or several candidates).
 * Why it exists: a server stop in the app's own API pauses during a request the page sent, and the replay must say which request, or say that none could be named, without claiming a request it did not observe.
 * Read by {@link configuredObservationSchema}; the cross-field rules (operation equals the stop's `afterOperation`, format 19 server observations only) are checked by `assertObservationFormatFields`. Built by the run's request attribution.
 * @example
 * apiRequestFactSchema.parse({ state: 'attributed', method: 'POST', path: '/api/orders', operation: 2, basis: 'time-window', sentence: '…' })
 */
const apiRequestFactSchema = z.union([
  z.strictObject({
    state: z.literal('attributed'),
    method: requestMethodSchema,
    path: requestPathSchema,
    operation: z.number().int().min(1).max(REPOSITORY_OPERATION_LIMIT),
    // `time-window`: matched by time (an `apiServer` run); `server-request`: read inside the Vite dev server's process (format 30) or inside PHP (format 33). Which format admits which is checked by `assertObservationFormatFields`.
    basis: z.enum(['time-window', 'server-request']),
    /**
     * Format 33 only, and always there: which request of the page this was, counted from 1 in the order the page sent them after `operation` and before the next one ({@link RequestNumber}).
     * PHP begins each request anew, so two pauses belong to one run of the program only when `operation` and this number are the same; a method and a path can be the same for two.
     */
    requestNumber: z.number().int().min(1).optional(),
    sentence: z.string().min(1).max(MAX_UI_TEXT_CHARS),
    // Proxy-aware (`vite-dev`) runs only; which format admits them is checked by `assertObservationFormatFields`.
    route: apiRequestRouteSchema.optional(),
    proxyPath: apiRequestProxyPathSchema.optional(),
  }),
  z
    .strictObject({
      state: z.literal('unattributed'),
      reason: z.enum(['none', 'several']),
      count: z.number().int().nonnegative().max(API_REQUEST_COUNT_LIMIT),
      // Format 30 only: the pause in the Vite dev server's process is known by its time alone. `assertObservationFormatFields` checks where it stands.
      basis: z.literal('timing').optional(),
      sentence: z.string().min(1).max(MAX_UI_TEXT_CHARS),
      watched: apiRequestWatchedSchema.optional(),
    })
    // `none` counts no candidate; `several` counts at least two (one candidate is attributed).
    .refine(
      (fact) =>
        fact.reason === 'none'
          ? fact.count === 0
          : fact.count >= API_REQUEST_SEVERAL_MIN_COUNT,
      'Use count 0 for reason none and a count of at least 2 for reason several.',
    ),
])
export type ApiRequestFact = z.infer<typeof apiRequestFactSchema>
/** How far a request had come, and when it left; the same for a page run and for an extension run. */
export const observedRequestShape = {
  /** Milliseconds between the window's start and the request. */
  sentAfterMs: z.number().int().nonnegative(),
  /** How far the request has come: no end seen yet, the response's status code arrived (its body may still be arriving), or the load failed or was cancelled. */
  state: z.enum(['unanswered', 'answered', 'failed']),
  /** The response's status code, when `state` is `answered`. */
  status: z
    .number()
    .int()
    .min(PAGE_REQUEST_STATUS_MIN)
    .max(PAGE_REQUEST_STATUS_MAX)
    .optional(),
  /** Present only when the answer did not come straight from the network: the browser's own cache (memory, disk or prefetch; it may have confirmed the answer with the server) or a service worker (it may have passed the request on), and Codebook did not observe whether the application's server was asked. */
  answeredBy: z.enum(['browser-cache', 'service-worker']).optional(),
}
/** One request of the page to the application as a pause's `pageRequests` fact lists it: its method and path, never a query, a fragment, a header or a body. */
const pageRequestSchema = z
  .strictObject({
    method: requestMethodSchema,
    /** The masked pathname, within the request path bound. */
    path: requestPathSchema,
    /** The resource type of `Network.requestWillBeSent`, in lower case. */
    type: z.enum(['document', 'xhr', 'fetch']),
    ...observedRequestShape,
  })
  // A status code arrives with an answer only.
  .refine(
    (request) => request.status === undefined || request.state === 'answered',
    'Use a status only with state answered.',
  )
/** The sentence of a saved `pageRequests` fact: never empty, within {@link PAGE_REQUESTS_SENTENCE_LIMIT_CHARS}, on one line. */
export const pageRequestsSentenceSchema = z
  .string()
  .min(1)
  .max(PAGE_REQUESTS_SENTENCE_LIMIT_CHARS)
  // The Study pane keeps line breaks in the selected-observation text, so a line break in a saved sentence would show a line Codebook did not write.
  .refine(
    (sentence) => !LINE_BREAK_OR_CONTROL_CHARACTER_PATTERN.test(sentence),
    'Use a sentence on one line, without control characters.',
  )
/**
 * The `pageRequests` fact of a pause: the requests Codebook observed the page send to the application in the pause's operation window, with the sentence the chat relays; or, for a page whose requests cannot be observed, that sentence alone.
 * Why it exists: at a browser pause the source line alone does not prove a sent request, so every pause of a version 3 run carries what the page really sent, and a format 26 study keeps the fact key for key, so the replay shows the words the chat relayed. Built by {@link PageRequestLog.factAt} (its `sentence` from {@link describePageRequests}); read by {@link configuredObservationSchema}. The TypeScript type {@link PageRequestsFact} is inferred from it.
 * @example
 * pageRequestsFactSchema.parse({ available: true, sinceOperation: 1, requests: [], omitted: 0, settled: true, basis: 'observed', sentence: "No request of the page to the application was observed between operation 1's input and this pause." })
 */
export const pageRequestsFactSchema = z.discriminatedUnion('available', [
  z.strictObject({
    available: z.literal(true),
    /** The operation whose input opens the window: the last one whose input was sent at or before the pause's own time; 0 = since the entry navigation was requested. */
    sinceOperation: z.number().int().nonnegative(),
    /** Oldest first: those of the window's first {@link PAGE_REQUEST_FACT_LIMIT} accepted requests that were sent at or before the pause's own time. */
    requests: z.array(pageRequestSchema).max(PAGE_REQUEST_FACT_LIMIT),
    /** The window's accepted requests beyond the first eight, counted when the fact is built and only when all of those eight are listed; 0 when the pause's own time left one of them out, since the page's requests arrive in the order they were sent, so every later one was sent after the pause too. They are not listed. */
    omitted: z.number().int().nonnegative(),
    /** False when the page's connection did not answer the flush in time, so the list may miss a request. */
    settled: z.boolean(),
    basis: z.literal('observed'),
    sentence: pageRequestsSentenceSchema,
  }),
  z.strictObject({
    available: z.literal(false),
    basis: z.literal('observed'),
    sentence: pageRequestsSentenceSchema,
  }),
])
/**
 * The page of the application a pause belongs to, and how Codebook knows it.
 *
 * Why it exists: Next draws the next page while the address still reads the page before, and a component can belong to several pages; a replay over several pages therefore names the page of each moment, and never as certain where it was not observed.
 * Written by {@link PageStops} and {@link PageWay}; read by {@link configuredObservationSchema} and by whatever names a moment's page ({@link pageWordsOf}).
 * - `address`: the browser showed this path at the pause.
 * - `navigation`: the page had asked for this path, and the address still read the page before.
 * - `route`: Next rendered this route on the server; `path` is there when a request named it, and alone for an address that only the project's proxy answers ({@link assertGuardedVisitFields}).
 * - `unconfirmed`: nothing observed tells the page; `path` is the address at the pause.
 * @example observedPageSchema.parse({ path: '/orders/17', route: '/orders/[id]', basis: 'navigation' })
 */
const observedPageSchema = z
  .strictObject({
    path: requestPathSchema.optional(),
    /** The application's own route pattern, when the page's files name one. */
    route: z.string().min(1).max(REPOSITORY_ENTRY_PATH_LIMIT_CHARS).optional(),
    basis: z.enum(['address', 'navigation', 'route', 'unconfirmed']),
  })
  .refine(
    ({ path, route, basis }) =>
      path !== undefined || (basis === 'route' && route !== undefined),
    'A page known by its route names the route or its path, every other one its path.',
  )
/** The source a pause of the page or of JavaScript on the server stands in: the declared file with the module the runtime ran for it. */
export const moduleObservedSourceSchema = sourceSchema.extend({
  column: z.number().int().positive(),
  javascriptHash: repositoryHashSchema,
  mapHash: repositoryHashSchema,
  scriptId: shortText,
  scriptUrl: shortText,
  generated: z.strictObject({
    line: z.number().int().nonnegative(),
    column: z.number().int().nonnegative(),
  }),
  // The run's receipt that its binding rule held when it committed the stop: no line between the two had a mapped position or, once the run had read the debugger's break locations, a break location between the two generated places of the request and the binding (`mappedLinesBetween` stays 0 in both cases). A saved study has no sealed map to repeat that check with; studies saved by 0.2.27 and older carry none.
  binding: z
    .strictObject({
      declaredLine: z.number().int().positive(),
      // Present only for a stop declared on a line without a mapped position: the first mapped line after it, where its breakpoint was requested and from which the rule was measured.
      requestedLine: z.number().int().positive().optional(),
      boundLine: z.number().int().positive(),
      mappedLinesBetween: z.literal(0),
    })
    .optional(),
})
/** A field of a module's source that a pause in PHP never holds; it is named so that a reader can ask any source for it. */
const absentInPhp = z.never().optional()
/**
 * The source a pause in the PHP of a `laravel-dev` run stands in: PHP runs the declared file itself, so there is no module, no map and no script beside it. `column` is 1, since PHP pauses at a line.
 * Read by {@link configuredObservationSchema}; only a study of format 33 may keep it ({@link validateConfiguredStudyEvidence}). {@link isPhpObservedSource} tells it from a module's source.
 * @example phpObservedSourceSchema.parse({ text, hash, line: 33, column: 1, language: 'php' })
 */
const phpObservedSourceSchema = sourceSchema.extend({
  column: z.number().int().positive(),
  language: z.literal('php'),
  javascriptHash: absentInPhp,
  mapHash: absentInPhp,
  scriptId: absentInPhp,
  scriptUrl: absentInPhp,
  generated: absentInPhp,
  binding: absentInPhp,
})
export const configuredObservationSchema = z.strictObject({
  id: shortText,
  itemId: repositoryItemSchema,
  actionId: z.literal(REPOSITORY_BROWSER_ACTION),
  capturePhase: z.enum(['paused-browser', 'paused-server']),
  snapshotUri: shortText,
  participant: z.enum(['browser', 'server']),
  // Format 8 only (checked by validateConfiguredStudyEvidence, which refuses them in format 7 and requires `execution`, `declaredIndex` and `executionIndex` in format 8): where the paused code runs, why a server render ran, and the stop's place in the declared list and in the order the run paused.
  // `route-handler` and `routeHandler` exist in format 13 only (checked by assertObservationFormatFields): a pause in an App Router route handler's function, observed after an operation.
  execution: z
    .enum([
      'browser',
      'server-action',
      'server-render',
      'route-handler',
      'api-route',
      // Format 35 only: the project's proxy or middleware, which a visit passes before its page.
      'proxy',
    ])
    .optional(),
  routeHandler: z
    .strictObject({
      method: shortText,
      route: shortText,
      path: shortText,
    })
    .optional(),
  // `api-route` and `apiRoute` exist in format 14 only (checked by assertObservationFormatFields): a pause in a Pages API route's handler, observed after an operation.
  apiRoute: z
    .strictObject({
      method: shortText,
      route: shortText,
      path: shortText,
    })
    .optional(),
  // `preparation` and `scope` exist in format 12 only (checked by assertObservationFormatFields): a pause in Codebook's own preparation request, and a pause inside a module's evaluation.
  attribution: z
    .enum(['entry-load', 'after-operation', 'unconfirmed', 'preparation'])
    .optional(),
  scope: z.literal('module').optional(),
  // Formats 19, 20, 30 and 33 only (checked by assertObservationFormatFields): on every server observation of a run that declared `apiServer`, the page request the API pause was tied to, or why none was; on every server observation of a run with a stop in the Vite dev server's process, the page request that code served; on every pause in PHP, the page request that PHP served.
  apiRequest: apiRequestFactSchema.optional(),
  // Format 26 only (checked by assertObservationFormatFields): the requests Codebook observed the page send to the application at this pause, as the pause carried them.
  pageRequests: pageRequestsFactSchema.optional(),
  // Format 27 only, on a server observation (checked by assertObservationFormatFields): the browser had drawn nothing of the requested page when this stop's image timed out, so the stop has no image and owes none.
  pageDrawn: z.literal(false).optional(),
  operationIndex: z
    .number()
    .int()
    .min(1)
    .max(REPOSITORY_OPERATION_LIMIT)
    .optional(),
  declaredIndex: z.number().int().nonnegative().optional(),
  executionIndex: z.number().int().nonnegative().optional(),
  capturedAt: z.iso.datetime(),
  elapsedMs: z.number().finite().nonnegative(),
  pause: configuredPauseSchema,
  source: z.union([moduleObservedSourceSchema, phpObservedSourceSchema]),
  values: z.record(
    configuredObservationFactKeySchema,
    configuredFactValueSchema,
  ),
  debugger: replayDebugSnapshotSchema.optional(),
  unavailableValues: z
    .array(
      z.strictObject({
        path: configuredObservationFactKeySchema,
        reason: z.string().min(1).max(MAX_UI_TEXT_CHARS),
      }),
    )
    .max(REPOSITORY_INSPECTION_LIMIT),
  // Formats 34 and 35 only (checked by assertObservedPages): the page of the application this pause belongs to, on every pause of a run that names pages.
  page: observedPageSchema.optional(),
  // Formats 31 to 35 only (checked by assertUnmetDeclarations): the declared inspections, by index, whose value is the property a proxy reported, because reading it would have run the proxy's own code.
  reportedByProxy: z
    .array(z.number().int().nonnegative())
    .min(1)
    .max(REPOSITORY_INSPECTION_LIMIT)
    .optional(),
  // Formats 32 to 35 only: how many characters of its operation's typed text the page had received at this pause; the declared text, never a secret, gives the words ({@link typedSoFarOf}).
  typedCharacters: z
    .number()
    .int()
    .min(0)
    .max(TYPING_CHARACTER_LIMIT)
    .optional(),
  interpretations: z
    .array(
      z.strictObject({
        id: z.uuid(),
        text: z.string().max(MAX_UI_TEXT_CHARS),
        createdAt: z.iso.datetime(),
        facts: z
          .array(configuredCitedFactSchema)
          .min(1)
          .max(REPOSITORY_INSPECTION_LIMIT),
      }),
    )
    .max(MAX_EXPLANATIONS),
})
/**
 * One declared operation of a version 3 run as the saved study keeps it: its progress when the run ended or was last saved, and the recording-clock time its input was sent.
 * Absent `atMs` means the operation was never sent. A saved study of a stopped or failed run keeps the states it had (`done`, `failed`, `not-run`), so it replays as a partial run.
 */
const configuredOperationRecordSchema = z.strictObject({
  /** 1-based, as in `afterOperation` and every receipt. */
  index: z.number().int().min(1).max(REPOSITORY_OPERATION_LIMIT),
  kind: z.enum(OPERATION_KINDS),
  title: shortText,
  /** Milliseconds on the recording clock at which the operation's input was sent; absent for an operation that was never sent. */
  atMs: z.number().finite().nonnegative().optional(),
  state: z.enum(['not-run', 'sending', 'paused', 'done', 'failed']),
  ack: z.enum(['pending', 'yes']),
  valueCheck: z.enum(['pending', 'passed', 'failed', 'n/a']),
  effect: z.enum(['pending', 'dispatched', 'after-verified']),
  /** Formats 31 to 35 only: why the operation's own `after` did not hold in time, for an operation the run went on from. */
  afterNotMet: z.string().min(1).max(MAX_UI_TEXT_CHARS).optional(),
  /** Formats 31 to 35 only: the selector the operation was sent to in place of its declared one, which the run had refused unsent. */
  correctedSelector: z.string().min(1).max(MAX_UI_TEXT_CHARS).optional(),
  /** Formats 32 to 35 only: how many characters of a text typed key by key the page had received. */
  typedCharacters: z
    .number()
    .int()
    .min(0)
    .max(TYPING_CHARACTER_LIMIT)
    .optional(),
  /** Formats 34 and 35 only: the path of the page that stood in the browser when the input was sent. */
  page: requestPathSchema.optional(),
  /** Format 35 only: each answer that sent the operation's visit on to another address; an address of another site is left out. */
  redirects: z
    .array(
      z.strictObject({
        status: z.number().int().min(100).max(599),
        from: requestPathSchema.optional(),
        to: requestPathSchema.optional(),
      }),
    )
    .min(1)
    .max(OPERATION_REDIRECT_LIMIT)
    .optional(),
})
const configuredPhaseSchema = z.enum(CROSS_RUNTIME_CAPTURE_PHASES)
export const configuredImageSchema = z.discriminatedUnion('status', [
  capturedImageSchema.options[0].extend({
    phase: configuredPhaseSchema,
    snapshotId: shortText.optional(),
  }),
  capturedImageSchema.options[1].extend({
    phase: configuredPhaseSchema,
    snapshotId: shortText.optional(),
  }),
])
export const configuredStudySchema = z.strictObject({
  version: z.union([
    z.literal(CONFIGURED_STUDY_VERSION),
    z.literal(CROSS_RUNTIME_STUDY_VERSION),
    z.literal(VITE_STUDY_VERSION),
    z.literal(RECORDED_LOCATION_STUDY_VERSION),
    z.literal(OPERATIONS_STUDY_VERSION),
    z.literal(SERVER_RENDER_STUDY_VERSION),
    z.literal(PACKAGE_ROOT_STUDY_VERSION),
    z.literal(VITE_PACKAGE_ROOT_STUDY_VERSION),
    z.literal(REACT_SCRIPTS_STUDY_VERSION),
    z.literal(MODULE_EVALUATION_STUDY_VERSION),
    z.literal(ROUTE_HANDLER_STUDY_VERSION),
    z.literal(API_ROUTE_STUDY_VERSION),
    z.literal(EXPO_WEB_STUDY_VERSION),
    z.literal(VITE_LIBRARY_STUDY_VERSION),
    z.literal(REACT_SCRIPTS_LIBRARY_STUDY_VERSION),
    z.literal(NEXT_LIBRARY_STUDY_VERSION),
    z.literal(EXPO_WEB_API_SERVER_STUDY_VERSION),
    z.literal(VITE_API_SERVER_STUDY_VERSION),
    z.literal(PRESS_STUDY_VERSION),
    z.literal(REVERSE_PROXY_STUDY_VERSION),
    z.literal(STATIC_PAGE_STUDY_VERSION),
    z.literal(HOLD_STUDY_VERSION),
    z.literal(ENTRY_BROWSER_STUDY_VERSION),
    z.literal(PAGE_REQUESTS_STUDY_VERSION),
    z.literal(PAGE_NOT_DRAWN_STUDY_VERSION),
    z.literal(REDACTED_CITATION_STUDY_VERSION),
    z.literal(DEV_SERVER_STUDY_VERSION),
    z.literal(VITE_SERVER_STUDY_VERSION),
    z.literal(UNMET_DECLARATION_STUDY_VERSION),
    z.literal(TYPED_TEXT_STUDY_VERSION),
    z.literal(LARAVEL_STUDY_VERSION),
    z.literal(SEVERAL_PAGES_STUDY_VERSION),
    z.literal(GUARDED_VISIT_STUDY_VERSION),
    z.literal(VIEWPORT_STUDY_VERSION),
  ]),
  workspaceKey: repositoryHashSchema,
  id: studyIdSchema,
  instanceId: z.uuid(),
  runId: z.uuid(),
  profile: z.literal(REPOSITORY_BROWSER_PROFILE),
  createdAt: z.iso.datetime(),
  savedAt: z.iso.datetime(),
  state: shortText,
  terminal: z.boolean(),
  finalOutcome: z.enum([
    'pending-teardown',
    'demonstrated',
    'not-demonstrated',
    'partial',
  ]),
  reason: z.string().max(MAX_UI_TEXT_CHARS).optional(),
  materialSignature: repositoryHashSchema,
  // Formats 3 to 8 hold a retained configuration; formats 9, 10 and 11 hold the package-root variants (format 9 Next, format 10 Vite, format 11 react-scripts), and format 33 the laravel-dev variant. The pairing is checked by validateConfiguredStudyEvidence.
  configuration: studyConfigurationSchema,
  configurationHash: repositoryHashSchema,
  descriptor: configuredDescriptorSchema.optional(),
  // The Vite version a `vite-dev` run started on (read from the resolved `vite/package.json`); a Next study has none.
  viteVersion: z.string().min(1).max(64).optional(),
  // The Expo SDK version an `expo-web-dev` run started on (read from the resolved `expo/package.json`, format 15 only); other studies have none.
  expoVersion: z.string().min(1).max(EXPO_VERSION_MAX_CHARS).optional(),
  // The library facts of a `vite-dev`, `react-scripts-dev` or `next-dev-webpack` run that declared `library` (formats 16, 17 and 18 only, checked by validateConfiguredStudyEvidence); every other study has none.
  library: libraryRunFactsSchema.optional(),
  operation: z
    .strictObject({
      id: z.uuid(),
      key: z.string().min(1).max(KEY_LENGTH_LIMIT),
      inputDispatched: z.boolean(),
      inputAcknowledged: z.boolean(),
      continuedPause: configuredPauseSchema.optional(),
      afterVerified: z.boolean(),
    })
    .optional(),
  // Present on a study saved from a version 3 configuration: every declared operation in order, with the final state of each.
  operations: z
    .array(configuredOperationRecordSchema)
    .min(1)
    .max(REPOSITORY_OPERATION_LIMIT)
    .optional(),
  // Formats 31 to 35 only (checked by assertUnmetDeclarations): the declared stops, by index, their operation did not reach in time, each with what Codebook knows about why.
  stopsNotReached: z
    .array(
      z.strictObject({
        declaredIndex: z.number().int().nonnegative(),
        reason: z.string().min(1).max(MAX_UI_TEXT_CHARS),
      }),
    )
    .min(1)
    .max(CONFIGURED_OBSERVATION_LIMIT)
    .optional(),
  // Formats 34 and 35 only (checked by assertObservedPages): the path the browser showed in the picture of the result, in a run that names pages.
  resultPage: requestPathSchema.optional(),
  learningSummary: savedLearningSummarySchema.optional(),
  // Format 8 only: present (and false) when the configuration has a server stop, so the replay can say the first execution of the page was not observed.
  firstExecutionObserved: z.literal(false).optional(),
  observations: z
    .array(configuredObservationSchema)
    .max(CONFIGURED_OBSERVATION_LIMIT),
  captures: z
    .array(configuredImageSchema)
    .max(CONFIGURED_CAPTURE_PHASES.length - 1 + CONFIGURED_OBSERVATION_LIMIT),
  // Chronological stops alone do not prove a cross-runtime causal link.
  links: z.array(z.never()).max(0),
})
export const configuredStudyMetadataSchema = configuredStudySchema
  .pick({
    version: true,
    workspaceKey: true,
    id: true,
    profile: true,
    createdAt: true,
    savedAt: true,
    state: true,
    terminal: true,
    finalOutcome: true,
    materialSignature: true,
  })
  .extend({
    archive: z.strictObject({
      byteLength: z.number().int().positive(),
      modifiedMs: z.number().nonnegative(),
      hash: repositoryHashSchema,
    }),
  })
export const configuredSelectionSchema = z.strictObject({
  ...selectionSchema.shape,
  studyId: studyIdSchema.optional(),
  profile: z.literal(REPOSITORY_BROWSER_PROFILE),
  itemId: repositoryItemSchema,
})
export const configuredDefinitionSchema = configuredStudySchema
  .pick({ configuration: true, configurationHash: true, descriptor: true })
  .extend({ descriptor: configuredDescriptorSchema })
export type ConfiguredOperationRecord = z.infer<
  typeof configuredOperationRecordSchema
>
export type ConfiguredStudy = z.infer<typeof configuredStudySchema>
export type ConfiguredObservation = z.infer<typeof configuredObservationSchema>
/** The page a pause belongs to, as {@link observedPageSchema} describes it. */
export type ObservedPage = z.infer<typeof observedPageSchema>
/** The source of a pause in PHP. */
export type PhpObservedSource = z.infer<typeof phpObservedSourceSchema>
export type ConfiguredDescriptor = z.infer<typeof configuredDescriptorSchema>
export type ConfiguredFactValue = z.infer<typeof configuredFactValueSchema>
export type ConfiguredDefinition = z.infer<typeof configuredDefinitionSchema>
