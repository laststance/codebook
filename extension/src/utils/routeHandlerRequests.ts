import {
  MILLISECONDS_PER_SECOND,
  ROUTE_HANDLER_REQUEST_LIMIT,
} from '../constants'

import { operationWindowOf } from './operationWindowOf'
import { routeHandlerPathMatches } from './routeHandlerPathMatches'

/** One kept request: what the correlation needs and never a header or body. */
export type TrackedRouteHandlerRequest = {
  id: string
  method: string
  pathname: string
  /** The pathname plus the query string, as the browser sent it: how an API-route pause names its request (E-2). */
  target: string
  /** The URL as the browser sent it, for the run's masks; it never leaves the run. */
  url: URL
  window: number
  startedAtMs: number
  /** Wall time of the request's start in epoch milliseconds: the browser's own `wallTime` when the event carried one, else the wall time Codebook received the event. */
  wallTimeMs: number
}

/** The id of a later hop of a redirected request, which Chrome reports under the first one's id. @example hopIdOf('7', 'GET', '/a') // => '7 GET /a' */
function hopIdOf(requestId: string, method: string, target: string): string {
  return `${requestId} ${method} ${target}`
}

/**
 * Keeps the app-origin API requests the page sent whose pathname matches a declared route pattern, with the operation window each started in.
 *
 * Why it exists: a route-handler pause is the learner's only when the browser sent a request for it after the stop's operation, and the browser's own `Network` events are the only record of that. Created once per run by {@link ConfiguredBrowserRun}, fed by the browser participant's `Network.requestWillBeSent`; it keeps at most {@link ROUTE_HANDLER_REQUEST_LIMIT} requests, oldest dropped.
 * @example
 * const tracker = new RouteHandlerRequests(['/api/todos'])
 * tracker.start({ requestId: '7', method: 'POST', url: 'http://localhost:3000/api/todos' }, 2, 100)
 * tracker.list() // => [{ id: '7', method: 'POST', pathname: '/api/todos', target: '/api/todos', window: 2, startedAtMs: 100, wallTimeMs: … }]
 */
export class RouteHandlerRequests {
  private readonly requests = new Map<string, TrackedRouteHandlerRequest>()
  /** The wall time, in epoch milliseconds, at which Codebook sent each operation's input, by operation order (index 0 is operation 1). */
  private readonly dispatchedAtMs: number[] = []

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
   * @param event - The method and URL of `Network.requestWillBeSent`, and its `wallTime` in seconds since the epoch when the event has one.
   * @param window - The number of operations dispatched so far, when the event arrived.
   * @param nowMs - The run's clock reading.
   * @example tracker.start({ requestId: '7', method: 'GET', url: 'http://localhost:3000/api/todos' }, 0, 5)
   */
  start(
    event: {
      requestId: string
      method: string
      url: string
      wallTime?: number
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
    const first = this.requests.get(event.requestId)
    // Chrome reports each redirect hop under the request's id: the same method and target (path plus query) is the same hop, another one is a hop of its own.
    if (first?.method === method && first.target === target) return
    const id = first
      ? hopIdOf(event.requestId, method, target)
      : event.requestId
    if (this.requests.has(id)) return
    const wallTimeMs =
      event.wallTime === undefined
        ? undefined
        : event.wallTime * MILLISECONDS_PER_SECOND
    this.requests.set(id, {
      id,
      method,
      pathname: parsed.pathname,
      target,
      url: parsed,
      window: operationWindowOf(this.dispatchedAtMs, window, wallTimeMs),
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
   * @returns The record; `undefined` for a request that was not kept or was dropped since.
   * @example tracker.find({ requestId: '7', method: 'POST', url: 'http://localhost:3000/api/todos' })?.window // => 2
   */
  find(event: {
    requestId: string
    method: string
    url: string
  }): TrackedRouteHandlerRequest | undefined {
    const { pathname, search } = new URL(event.url)
    const method = event.method.toUpperCase()
    const target = `${pathname}${search}`
    const first = this.requests.get(event.requestId)
    return first?.method === method && first.target === target
      ? first
      : this.requests.get(hopIdOf(event.requestId, method, target))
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
