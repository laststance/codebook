import {
  MILLISECONDS_PER_SECOND,
  ROUTE_HANDLER_REQUEST_LIMIT,
} from '../constants'
import type { RequestNumber } from '../domainTypes'

import { operationWindowOf } from './operationWindowOf'
import { routeHandlerPathMatches } from './routeHandlerPathMatches'

/** One kept request: what the correlation needs and never a header or body. */
export type TrackedRouteHandlerRequest = {
  id: string
  /** The browser's own id, which every hop of a redirect shares. */
  requestId: string
  method: string
  pathname: string
  /** The pathname plus the query string, as the browser sent it: how an API-route pause names its request (E-2). */
  target: string
  /** The URL as the browser sent it, for the run's masks; it never leaves the run. */
  url: URL
  window: number
  /** Its number among the kept requests of its window, dropped ones counted too. */
  requestNumber: RequestNumber
  /** Its place, from 1, among those of its window with its method and pathname. */
  placeAmongAlike: number
  startedAtMs: number
  /** Wall time of the request's start in epoch milliseconds: the browser's own `wallTime` when the event carried one, else the wall time Codebook received the event. */
  wallTimeMs: number
}

/** Names a window's requests of one method and pathname, which read alike in a sentence. @example alikeKeyOf({ window: 2, method: 'GET', pathname: '/orders' }) // => '2 GET /orders' */
const alikeKeyOf = ({
  window,
  method,
  pathname,
}: Pick<
  TrackedRouteHandlerRequest,
  'window' | 'method' | 'pathname'
>): string => `${window} ${method} ${pathname}`

/** The id of a later hop of a redirected request, which Chrome reports under the first one's id. @example hopIdOf('7', 'GET', '/a') // => '7 GET /a' */
function hopIdOf(requestId: string, method: string, target: string): string {
  return `${requestId} ${method} ${target}`
}

/**
 * Keeps the app-origin API requests the page sent whose pathname matches a declared route pattern, with the operation window each started in.
 *
 * Why it exists: a route-handler pause is the learner's only when the browser sent a request for it after the stop's operation, and the browser's own `Network` events are the only record of that. Created once per run by {@link ConfiguredBrowserRun}, fed by the browser participant's `Network.requestWillBeSent`; it keeps at most {@link ROUTE_HANDLER_REQUEST_LIMIT} requests, oldest dropped.
 * @example
 * const tracker = new RouteHandlerRequests(['/api/items'])
 * tracker.start({ requestId: '7', method: 'POST', url: 'http://localhost:3000/api/items' }, 2, 100)
 * tracker.list() // => [{ id: '7', method: 'POST', pathname: '/api/items', target: '/api/items', window: 2, requestNumber: 1, startedAtMs: 100, … }]
 */
export class RouteHandlerRequests {
  private readonly requests = new Map<string, TrackedRouteHandlerRequest>()
  /** The wall time, in epoch milliseconds, at which Codebook sent each operation's input, by operation order (index 0 is operation 1). */
  private readonly dispatchedAtMs: number[] = []
  /** How many requests were kept so far, by window and by {@link alikeKeyOf}; a dropped one stays counted, so no number is given twice. */
  private readonly counts = new Map<string, number>()

  /**
   * @param routes - The route patterns the run's route-handler stops declare.
   * @param isApplicationOrigin - Says whether an origin is the run's application origin; other origins are not kept.
   */
  constructor(
    private readonly routes: readonly string[],
    private readonly isApplicationOrigin: (origin: string) => boolean = () =>
      true,
  ) {}

  /**
   * Records the wall time at which Codebook sent an operation's input, so a request is placed in a window by when the page sent it and not by when its event arrived (E-3).
   * @param operation - The operation (1-based) whose input is being sent.
   * @param wallMs - The wall clock in epoch milliseconds.
   * @example tracker.noteDispatch(1, 1_700_000_000_000)
   */
  noteDispatch(operation: number, wallMs: number): void {
    this.dispatchedAtMs[operation - 1] = wallMs
  }

  /**
   * Notes a request the browser sent when its pathname matches a declared route; a redirect hop to another declared route or with another method is kept as its own entry (id `<requestId> <METHOD> <target>`, the target being the pathname plus the query string, so a hop that changes only the query is its own entry).
   * @param event - The method and URL of `Network.requestWillBeSent`, and its `wallTime` in seconds since the epoch when the event has one; `isRedirect` says that a redirect led to it, so also one back to the same address is a request of its own.
   * @param window - The number of operations dispatched so far, when the event arrived.
   * @param nowMs - The run's clock reading.
   * @example tracker.start({ requestId: '7', method: 'GET', url: 'http://localhost:3000/api/items' }, 0, 5)
   */
  start(
    event: {
      requestId: string
      method: string
      url: string
      wallTime?: number
      isRedirect?: boolean
    },
    window: number,
    nowMs: number,
  ): void {
    let parsed: URL
    try {
      parsed = new URL(event.url)
    } catch {
      // A URL that does not parse names no route.
      return
    }
    if (
      !this.isApplicationOrigin(parsed.origin) ||
      !this.routes.some((route) =>
        routeHandlerPathMatches(route, parsed.pathname),
      )
    )
      return
    const method = event.method.toUpperCase()
    const target = `${parsed.pathname}${parsed.search}`
    // Chrome reports each redirect hop under the request's id: the same method and target (path plus query) is the same hop unless a redirect led back to it, another one is a hop of its own.
    if (
      !event.isRedirect &&
      this.latestHop(event.requestId, method, target) !== undefined
    )
      return
    const wallTimeMs =
      event.wallTime === undefined
        ? undefined
        : event.wallTime * MILLISECONDS_PER_SECOND
    const place = {
      window: operationWindowOf(this.dispatchedAtMs, window, wallTimeMs),
      method,
      pathname: parsed.pathname,
    }
    const requestNumber = this.count(`${place.window}`)
    const id = this.freeId(event.requestId, method, target, requestNumber)
    this.requests.set(id, {
      id,
      requestId: event.requestId,
      ...place,
      target,
      url: parsed,
      requestNumber,
      placeAmongAlike: this.count(alikeKeyOf(place)),
      startedAtMs: nowMs,
      wallTimeMs: wallTimeMs ?? Date.now(),
    })
    // The oldest request goes first when the bound is passed.
    if (this.requests.size > ROUTE_HANDLER_REQUEST_LIMIT) {
      const oldest = this.requests.keys().next().value
      if (oldest !== undefined) this.requests.delete(oldest)
    }
  }

  /**
   * Finds the kept record of one request the browser names, or of one hop of it.
   * Called when the page's request is stamped ({@link PageRequestStamps}).
   * @param event - The request's id, method and URL.
   * @returns The record, the latest one when a redirect led back to the same address; `undefined` for a request that was not kept or was dropped since.
   * @example tracker.find({ requestId: '7', method: 'POST', url: 'http://localhost:3000/api/items' })?.window // => 2
   */
  find(event: {
    requestId: string
    method: string
    url: string
  }): TrackedRouteHandlerRequest | undefined {
    const { pathname, search } = new URL(event.url)
    return this.latestHop(
      event.requestId,
      event.method.toUpperCase(),
      `${pathname}${search}`,
    )
  }

  /**
   * Says which one of several alike requests one is, for the sentence of a pause.
   * Called by {@link PhpStops} when a request reaches a stop.
   * @param request - A kept request.
   * @returns Its place, from 1, among the requests of its window with its method and pathname; `undefined` while it is the only one, where the method and the path tell it apart.
   * @example tracker.placeAmongAlike(secondPoll) // => 2
   */
  placeAmongAlike(request: TrackedRouteHandlerRequest): number | undefined {
    return (this.counts.get(alikeKeyOf(request)) ?? 0) > 1
      ? request.placeAmongAlike
      : undefined
  }

  /** Counts one more request under a name. @returns How many there are now. */
  private count(name: string): number {
    const count = (this.counts.get(name) ?? 0) + 1
    this.counts.set(name, count)
    return count
  }

  /** Finds the latest kept hop of a request to one address. Called by {@link start} and {@link find}. */
  private latestHop(
    requestId: string,
    method: string,
    target: string,
  ): TrackedRouteHandlerRequest | undefined {
    return this.list().findLast(
      (request) =>
        request.requestId === requestId &&
        request.method === method &&
        request.target === target,
    )
  }

  /** Gives a hop an id that no kept request has. Called by {@link start}. */
  private freeId(
    requestId: string,
    method: string,
    target: string,
    requestNumber: RequestNumber,
  ): string {
    if (!this.requests.has(requestId)) return requestId
    const id = hopIdOf(requestId, method, target)
    // A redirect led back to an address the same request was sent to before.
    return this.requests.has(id) ? `${id} ${requestNumber}` : id
  }

  /**
   * Lists the kept requests, oldest first.
   * @returns A copy of the list.
   * @example tracker.list().length // => 0
   */
  list(): readonly TrackedRouteHandlerRequest[] {
    return [...this.requests.values()]
  }
}
