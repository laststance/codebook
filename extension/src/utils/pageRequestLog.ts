import {
  LINE_BREAK_OR_CONTROL_CHARACTER_PATTERN,
  MILLISECONDS_PER_SECOND,
  PAGE_REQUEST_FACT_LIMIT,
  PAGE_REQUEST_HOT_UPDATE_MARKER,
  PAGE_REQUEST_IGNORED_PATH_PREFIXES,
  PAGE_REQUEST_IGNORED_PATHS,
  PAGE_REQUEST_JOURNAL_LIMIT,
  PAGE_REQUESTS_REASON_LIMIT_CHARS,
} from '../constants'
import type { OperationNumber } from '../domainTypes'

import { describePageRequests } from './describePageRequests'
import { isKeepableRequestMethod } from './isKeepableRequestMethod'
import { isListableResponseStatus } from './isListableResponseStatus'
import { keptRequestPathOf, type TextMasker } from './keptRequestPathOf'
import { matchedPrefixOf } from './matchedPrefixOf'
import { operationWindowOf } from './operationWindowOf'
import type {
  PageRequest,
  PageRequestAnsweredBy,
  PageRequestsFact,
  PageRequestType,
} from './pageRequestsFact'

/** The resource types of `Network.requestWillBeSent` that count as a request of the application, and how the fact names them. */
const PAGE_REQUEST_TYPES = new Map<string, PageRequestType>([
  ['Document', 'document'],
  ['XHR', 'xhr'],
  ['Fetch', 'fetch'],
])

/** The fields of `Network.requestWillBeSent` {@link PageRequestLog.start} reads, with the request's `method` and `url` lifted out of its `request`. */
type PageRequestWillBeSent = {
  requestId: string
  method: string
  /** The request's URL with its fragment: the protocol gives the fragment apart (`request.urlFragment`), and a secret the page put raw into a path may run on into it. */
  url: string
  /** The protocol's resource type (`Document`, `XHR`, `Fetch`, `Script`, …); absent when the event gave none. */
  type?: string
  /** Wall-clock seconds since the epoch, as the protocol gives them. */
  wallTime: number
  /** The protocol's loader id: the document load the request belongs to; absent when the event gave none, and empty for a request no document load owns (a worker's fetch), which is read as absent. */
  loaderId?: string
  /** The status code of the response that redirected the request to this URL, when this event is a redirect hop (`redirectResponse.status`). */
  redirectStatus?: number
  /** Where that redirect response came from when it was not the network ({@link answerSourceOf} of `redirectResponse`). */
  redirectAnsweredBy?: PageRequestAnsweredBy
}

/** What the run journals as `page.request-sent` for one accepted request. */
type PageRequestJournalRecord = Pick<
  PageRequest,
  'method' | 'path' | 'type' | 'sentAfterMs'
> & {
  /** The operation whose input opens the window the request was sent in; 0 = the entry load. */
  window: number
}

/** What {@link PageRequestLog.start} answers: whether the request passed the filter and, while the journal bound allows, the record to journal. */
type PageRequestStartResult = {
  accepted: boolean
  journal?: PageRequestJournalRecord
}

/** One kept request: the fact's request plus the wall time the cut-off at a pause compares against. */
type KeptPageRequest = PageRequest & { wallTimeMs: number }

/** What the log holds for one operation window. */
type WindowRequests = {
  /** Every request of the window that passed the filter. */
  accepted: number
  /** The first {@link PAGE_REQUEST_FACT_LIMIT} accepted requests, oldest first. */
  kept: KeptPageRequest[]
}

/**
 * Copies a kept request as a fact lists it: without the wall time the cut-off reads, with its status when it has one, and with its answer's source only when it was answered.
 * @example listedRequestOf(kept) // => { method: 'GET', path: '/a', type: 'fetch', sentAfterMs: 12, state: 'answered', status: 200, answeredBy: 'browser-cache' }
 */
function listedRequestOf({
  method,
  path,
  type,
  sentAfterMs,
  state,
  status,
  answeredBy,
}: KeptPageRequest): PageRequest {
  return {
    method,
    path,
    type,
    sentAfterMs,
    state,
    ...(status === undefined ? {} : { status }),
    // The cache can announce itself before a load that then fails; a failed or unanswered request names no answer's source.
    ...(answeredBy === undefined || state !== 'answered' ? {} : { answeredBy }),
  }
}

/**
 * Says whether a pathname belongs to the development tooling: one of the ignored prefixes, one of the ignored paths or below it (whole path segments), or a hot-update download.
 * @example isIgnoredPagePath('/_next/static/chunks/app.js') // => true; isIgnoredPagePath('/symbolicated-reports') // => false
 */
function isIgnoredPagePath(pathname: string): boolean {
  return (
    PAGE_REQUEST_IGNORED_PATH_PREFIXES.some((prefix) =>
      pathname.startsWith(prefix),
    ) ||
    matchedPrefixOf(pathname, PAGE_REQUEST_IGNORED_PATHS) !== undefined ||
    pathname.includes(PAGE_REQUEST_HOT_UPDATE_MARKER)
  )
}

/**
 * Observes the page's own requests to the application, one operation window at a time, so each pause of a browser run can say what was and was not observed.
 *
 * Why it exists: at a browser pause the source line alone does not prove a sent request. Created once per run that has an operations configuration, fed by the browser participant's `Network.requestWillBeSent`, `Network.requestServedFromCache`, `Network.responseReceived` and `Network.loadingFailed` events and by the run's dispatch times, and asked for a fact ({@link PageRequestLog.factAt}) whenever a pause is committed. It keeps a method and a path per request, never a query, a fragment, a header or a body, and it keeps at most {@link PAGE_REQUEST_FACT_LIMIT} records for each operation window and the entry load: later requests of the window are only counted, so nothing is ever evicted. Pure: it reads no clock, sends no CDP and starts no timer.
 * @example
 * ```ts
 * const log = new PageRequestLog({ isApplicationOrigin: (origin) => origin === 'http://app.test:3000', maskers: [], learnerSecrets: () => [] })
 * log.noteEntryRequested(1_000)
 * log.noteDispatch(1, 2_000)
 * log.start({ requestId: '7', method: 'GET', url: 'http://app.test:3000/shop/orders?query=a', type: 'Fetch', wallTime: 2.312 })
 * // => { accepted: true, journal: { method: 'GET', path: '/shop/orders', type: 'fetch', window: 1, sentAfterMs: 312 } }
 * log.factAt({ pausedAtWallMs: 2_500, settled: true }).available // => true
 * ```
 */
export class PageRequestLog {
  private readonly isApplicationOrigin: (origin: string) => boolean
  private readonly maskers: readonly TextMasker[]
  private readonly learnerSecrets: () => Iterable<string>
  private readonly sentBack: () => readonly string[]
  /** The wall time, in epoch milliseconds, at which Codebook sent each operation's input, by operation order (index 0 is operation 1). */
  private readonly dispatchedAtMs: number[] = []
  /** The wall time at which Codebook requested the entry navigation: where window 0 starts. */
  private entryRequestedAtMs: number | undefined
  private readonly windows = new Map<number, WindowRequests>()
  /** The latest kept request of each request id, so an end event reaches its record; a request past the window's bound has none. */
  private readonly keptById = new Map<string, KeptPageRequest>()
  /** The loader ids of every request event seen so far. */
  private readonly loaderIds = new Set<string>()
  /** The loader ids seen when the latest entry request was noted: the document loads before it, whose later requests are no request of the entry load. */
  private earlierLoaderIds: ReadonlySet<string> = new Set()
  private acceptedCount = 0
  private journaledCount = 0
  /** The masked first line of the refusal that made the page's requests unobservable; `undefined` while they are observable. */
  private unavailableReason: string | undefined

  /**
   * @param options.isApplicationOrigin - Says whether an origin (`http://app.test:3000`) is the run's application origin: the run's own origin test, which {@link RouteHandlerRequests} takes too, and for a run with an `apiServer` the API server's origin as well. A request to any other origin is not kept.
   * @param options.maskers - The run's masks, credential shapes included, each a text in and a text out: each is shown a request's original text on its own, so a path is not kept when any of them changes anything after the origin ({@link keptRequestPathOf}), and the refusal of `Network.enable` is masked by all of them in turn.
   * @param options.learnerSecrets - Reads the secrets the learner typed so far in any run of the service, each time a request starts (the learner can type one during the run): a path that holds one is not kept ({@link maskPathFromLearnerSecret}).
   * @param options.sentBack - Reads what another site sent the page back with, which hides no path by standing in the query; none for a run that follows no such way.
   */
  constructor(options: {
    isApplicationOrigin: (origin: string) => boolean
    maskers: readonly TextMasker[]
    learnerSecrets: () => Iterable<string>
    sentBack?: () => readonly string[]
  }) {
    this.isApplicationOrigin = options.isApplicationOrigin
    this.maskers = options.maskers
    this.learnerSecrets = options.learnerSecrets
    this.sentBack = options.sentBack ?? (() => [])
  }

  /**
   * Records the wall time at which Codebook sent an operation's input: the start of that operation's window.
   * @param operationIndex - The operation (1-based) whose input is being sent.
   * @param wallTimeMs - The wall clock in epoch milliseconds, read before the input is sent.
   * @example log.noteDispatch(1, 1_700_000_000_000)
   */
  noteDispatch(operationIndex: OperationNumber, wallTimeMs: number): void {
    this.dispatchedAtMs[operationIndex - 1] = wallTimeMs
  }

  /**
   * Records the wall time at which Codebook requested the entry navigation: the start of window 0, the entry load.
   *
   * A later call starts window 0 afresh: a saved-session run loads its entry once to warm it up before the real load, and that load's requests are no request of the real one. Window 0's kept records, their ids and its count are dropped, so an end event of a dropped request is ignored; {@link PageRequestLog.summary} still counts them, as the journal does. A request of a document load seen before the call (its loader id) is the earlier load's too, also when its event arrives after the call ({@link PageRequestLog.start}).
   * @param wallTimeMs - The wall clock in epoch milliseconds; a later call replaces the earlier one.
   * @example log.noteEntryRequested(1_700_000_000_000)
   */
  noteEntryRequested(wallTimeMs: number): void {
    this.entryRequestedAtMs = wallTimeMs
    this.earlierLoaderIds = new Set(this.loaderIds)
    const dropped = new Set(this.windows.get(0)?.kept)
    // The ids of the earlier load's kept requests go too, so their later end events reach nothing.
    for (const [requestId, request] of this.keptById)
      if (dropped.has(request)) this.keptById.delete(requestId)
    this.windows.delete(0)
  }

  /**
   * Says whether Codebook requested the page's entry navigation yet: before it, no page load exists to tell about, so the run carries no fact (a pause during Codebook's own readiness request, before the browser opens).
   * @example log.isEntryRequested // => false until log.noteEntryRequested(…) ran
   */
  get isEntryRequested(): boolean {
    return this.entryRequestedAtMs !== undefined
  }

  /**
   * Notes a request the page sent, when it is a request of the application.
   *
   * A request is accepted when its URL's origin is the application's, its resource type is `Document`, `XHR` or `Fetch`, its path is no development tooling path and its method is an HTTP token. It is placed in its window by the wall time the page sent it. The first {@link PAGE_REQUEST_FACT_LIMIT} accepted requests of a window are kept to follow their end; later ones are only counted. One whose loader id belongs to a document load seen before the latest entry request ({@link PageRequestLog.noteEntryRequested}) is the earlier load's: it is counted in the summary and journaled, never kept or counted in a window. Its path is kept exactly as sent, or as `/[masked]` when a learner secret is in it or one of the run's masks changes anything after the origin, and is always of the shape a saved study accepts, never a query or a fragment ({@link keptRequestPathOf}). A redirect hop is a request of its own, and the redirect's response ends the hop before it.
   * @param event - The fields of `Network.requestWillBeSent` the log reads.
   * @returns Whether the request was accepted and, for each of the first {@link PAGE_REQUEST_JOURNAL_LIMIT} accepted requests, the record the caller journals as `page.request-sent`.
   * @example
   * ```ts
   * log.start({ requestId: '9', method: 'GET', url: 'http://app.test:3000/_next/static/app.js', type: 'Script', wallTime: 2.4 })
   * // => { accepted: false }
   * ```
   */
  start(event: PageRequestWillBeSent): PageRequestStartResult {
    this.endRedirectedHop(event)
    // A request of a document load that was seen before the latest entry request is no request of the entry load.
    // The protocol gives an empty loader id to a request no document load owns (a worker's fetch), so it tells no load from another.
    const loaderId = event.loaderId === '' ? undefined : event.loaderId
    const isEarlierLoad =
      loaderId !== undefined && this.earlierLoaderIds.has(loaderId)
    if (loaderId !== undefined) this.loaderIds.add(loaderId)
    const wallTimeMs = event.wallTime * MILLISECONDS_PER_SECOND
    const type =
      event.type === undefined ? undefined : PAGE_REQUEST_TYPES.get(event.type)
    const url = this.applicationUrlOf(event.url)
    const method = event.method.toUpperCase()
    // Anything outside the application's own documents and calls is no request of the application.
    if (
      type === undefined ||
      url === undefined ||
      isIgnoredPagePath(url.pathname) ||
      !isKeepableRequestMethod(method)
    )
      return { accepted: false }
    const window = operationWindowOf(
      this.dispatchedAtMs,
      this.dispatchedAtMs.length,
      wallTimeMs,
    )
    const windowStartMs =
      window === 0 ? this.entryRequestedAtMs : this.dispatchedAtMs[window - 1]
    // A window whose start was never noted has nothing to measure from, so its requests read 0.
    const sentAfterMs = Math.max(
      0,
      Math.round(wallTimeMs - (windowStartMs ?? wallTimeMs)),
    )
    const path = keptRequestPathOf(url, {
      maskers: this.maskers,
      learnerSecrets: this.learnerSecrets(),
      sentBack: this.sentBack(),
    })
    // A request of an earlier load (the saved-session warm-up) whose event came late is counted and journaled, never kept, listed or counted as omitted.
    if (!isEarlierLoad)
      this.keep(event.requestId, window, {
        method,
        path,
        type,
        sentAfterMs,
        state: 'unanswered',
        wallTimeMs,
      })
    this.acceptedCount += 1
    // Only the first requests of a run are journaled; the rest are counted in the summary.
    if (this.journaledCount >= PAGE_REQUEST_JOURNAL_LIMIT)
      return { accepted: true }
    this.journaledCount += 1
    return {
      accepted: true,
      journal: { method, path, type, window, sentAfterMs },
    }
  }

  /**
   * Notes the response of a kept request (`Network.responseReceived`); a request that already ended, or was not kept, stays as it is.
   * @param requestId - The protocol's request id.
   * @param status - The response's status code.
   * @param answeredBy - Where the answer came from when it was not the network ({@link answerSourceOf}); absent for the network, which leaves the browser's cache noted by {@link PageRequestLog.servedFromCache} as it is.
   * @example log.answered('7', 200) // or log.answered('7', 200, 'service-worker')
   */
  answered(
    requestId: string,
    status: number,
    answeredBy?: PageRequestAnsweredBy,
  ): void {
    const request = this.keptById.get(requestId)
    if (request?.state !== 'unanswered') return
    request.state = 'answered'
    // A status outside what a browser delivers is not named: the request still reads answered, and the saved fact stays within its schema.
    if (isListableResponseStatus(status)) request.status = status
    // The memory cache is told before the response, by `Network.requestServedFromCache`, and its response names no source of its own.
    if (answeredBy !== undefined) request.answeredBy = answeredBy
  }

  /**
   * Notes that the browser's cache answers a kept request (`Network.requestServedFromCache`, which comes before its response).
   * @param requestId - The protocol's request id; a request that already ended, or was not kept, stays as it is.
   * @example log.servedFromCache('7') // its later answer reads "from the browser's cache"
   */
  servedFromCache(requestId: string): void {
    const request = this.keptById.get(requestId)
    if (request?.state !== 'unanswered') return
    request.answeredBy = 'browser-cache'
  }

  /**
   * Notes the failure of a kept request (`Network.loadingFailed`); a request that already ended, or was not kept, stays as it is.
   * @param requestId - The protocol's request id.
   * @example log.failed('7')
   */
  failed(requestId: string): void {
    const request = this.keptById.get(requestId)
    if (request?.state !== 'unanswered') return
    request.state = 'failed'
  }

  /**
   * Marks the page's requests as unobservable, after `Network.enable` was refused: every later fact reads `available: false`.
   * @param refusal - The refusal's message; it is masked whole, and only its first line is kept: the text before its first line break or other control character ({@link LINE_BREAK_OR_CONTROL_CHARACTER_PATTERN}), so the saved sentence stays on one line.
   * @returns The masked first line the facts name, which the run journals once as `page.requests-unavailable`.
   * @example log.markUnavailable('Network domain is not available\nat …') // => 'Network domain is not available'
   */
  markUnavailable(refusal: string): string {
    // Masked before any cut, so a secret across a line break or the length bound is hidden whole.
    const firstLine =
      this.maskers
        .reduce((text, mask) => mask(text), refusal)
        .split(LINE_BREAK_OR_CONTROL_CHARACTER_PATTERN, 1)[0]
        ?.trim() ?? ''
    const maskedReason = firstLine === '' ? 'no reason was given' : firstLine
    // The fact is saved with the study, so its sentence stays bounded whatever the editor's message holds.
    this.unavailableReason =
      maskedReason.length <= PAGE_REQUESTS_REASON_LIMIT_CHARS
        ? maskedReason
        : `${maskedReason.slice(0, PAGE_REQUESTS_REASON_LIMIT_CHARS - 1)}…`
    return this.unavailableReason
  }

  /**
   * Says whether the page's requests can be observed: `false` once {@link PageRequestLog.markUnavailable} ran, so the run skips the flush that only a list of requests needs.
   * @example log.isAvailable // => true until Network.enable was refused
   */
  get isAvailable(): boolean {
    return this.unavailableReason === undefined
  }

  /**
   * Builds the `pageRequests` fact of one pause, with its sentence.
   *
   * The window is the one the pause's own time falls in, so an operation sent while the pause was being read moves no fact to its window. Lists the window's kept requests sent in or before the pause's own millisecond (a request's send time has fractions of a millisecond, the pause's own time is a whole one), as they stand now, so a request the page sent while the pause was being read belongs to no earlier pause's fact.
   * @param pause.pausedAtWallMs - The wall time, in epoch milliseconds, at which the run first observed the pause.
   * @param pause.settled - False when the page's connection did not answer the flush in time, so the list may miss a request.
   * @returns The `available: false` fact after {@link PageRequestLog.markUnavailable}; otherwise the window's requests (oldest first), `omitted` = the window's accepted requests beyond the kept ones when every kept one is listed (else 0), and the sentence.
   * @example
   * ```ts
   * log.factAt({ pausedAtWallMs: 2_500, settled: true }).sentence
   * // => "No request of the page to the application was observed between operation 1's input and this pause."
   * ```
   */
  factAt(pause: {
    pausedAtWallMs: number
    settled: boolean
  }): PageRequestsFact {
    if (this.unavailableReason !== undefined)
      return {
        available: false,
        basis: 'observed',
        sentence: describePageRequests({
          available: false,
          reason: this.unavailableReason,
        }),
      }
    const sinceOperation = operationWindowOf(
      this.dispatchedAtMs,
      this.dispatchedAtMs.length,
      pause.pausedAtWallMs,
    )
    const window = this.windows.get(sinceOperation)
    const kept = window?.kept ?? []
    // The cut-off: a request sent after the pause's own time belongs to a later pause; the pause's time is a whole millisecond, so a request is compared by the millisecond it was sent in.
    const requests = kept
      .filter(
        (request) => Math.floor(request.wallTimeMs) <= pause.pausedAtWallMs,
      )
      .map(listedRequestOf)
    // A page's requests arrive in the order it sent them: when the cut-off left out a kept one, every unkept one was sent after the pause too.
    const omitted =
      requests.length === kept.length
        ? (window?.accepted ?? 0) - kept.length
        : 0
    return {
      available: true,
      sinceOperation,
      requests,
      omitted,
      settled: pause.settled,
      basis: 'observed',
      sentence: describePageRequests({
        available: true,
        sinceOperation,
        requests,
        omitted,
        settled: pause.settled,
      }),
    }
  }

  /**
   * Counts the requests the log saw.
   * @returns `accepted`: every request of the run that passed the filter, those of an entry load a later entry request started afresh included; `journaled`: those {@link PageRequestLog.start} handed back to be journaled as `page.request-sent`. The run journals them once, as `page.requests-summary`, at cleanup.
   * @example log.summary() // => { accepted: 60, journaled: 40 }
   */
  summary(): { accepted: number; journaled: number } {
    return { accepted: this.acceptedCount, journaled: this.journaledCount }
  }

  /** Parses a request URL; `undefined` when it is no URL, is no `http:` or `https:` URL, or its origin is not the application's. */
  private applicationUrlOf(text: string): URL | undefined {
    let url: URL
    try {
      url = new URL(text)
    } catch {
      // A URL that does not parse names no request of the application.
      return undefined
    }
    // A `blob:` URL carries its page's origin but never leaves the browser, so only a network scheme counts.
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    return this.isApplicationOrigin(url.origin) ? url : undefined
  }

  /** Lets a request id that starts again (a redirect hop) leave its earlier hop behind: the redirect's response ended that hop, and later end events belong to the new one. */
  private endRedirectedHop(event: PageRequestWillBeSent): void {
    if (event.redirectStatus !== undefined)
      this.answered(
        event.requestId,
        event.redirectStatus,
        event.redirectAnsweredBy,
      )
    this.keptById.delete(event.requestId)
  }

  /** Counts an accepted request in its window and keeps its record while the window holds fewer than {@link PAGE_REQUEST_FACT_LIMIT}. */
  private keep(
    requestId: string,
    windowNumber: number,
    request: KeptPageRequest,
  ): void {
    const window = this.windows.get(windowNumber) ?? {
      accepted: 0,
      kept: [],
    }
    this.windows.set(windowNumber, window)
    window.accepted += 1
    // The first requests of a window are the ones listed; later ones are only counted.
    if (window.kept.length >= PAGE_REQUEST_FACT_LIMIT) return
    window.kept.push(request)
    this.keptById.set(requestId, request)
  }
}
