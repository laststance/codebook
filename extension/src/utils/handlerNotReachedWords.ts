import { type OperationFailure } from '../runtime'

import { type RouteHandlerStop } from './configuredBrowserRunHelpers'
import {
  API_ROUTE_NOT_REACHED_POSSIBILITIES,
  API_SERVER_NOT_REACHED_POSSIBILITIES,
  ROUTE_HANDLER_NOT_REACHED_POSSIBILITIES,
  VITE_SERVER_NOT_REACHED_POSSIBILITIES,
} from './routeHandlerWording'

/**
 * Gives the `serverRender` fields that name the unreached handler: the Pages API route's, the route handler's with the method the page used, the resumed hits alone for a stop in the Vite dev server's process, or none for an API server stop (its route is the file).
 * Called by {@link routeHandlerNotReachedText}.
 * @param entry - The unreached stop.
 * @param isApi - Whether it is a Pages API route.
 * @param resumedHits - The hits the run resumed, by reason.
 * @param sent - The page's request in the operation's window, when one matched the route.
 * @returns `{ apiRoute }`, `{ routeHandler }`, `{ viteServer }` or an empty object.
 * @example notReachedHandlerFacts(entry, false, [], undefined) // { routeHandler: { route: '/api/todos', resumedHits: [] } }
 */
export function notReachedHandlerFacts(
  entry: RouteHandlerStop,
  isApi: boolean,
  resumedHits: { reason: string; count: number }[],
  sent: { method: string } | undefined,
): Pick<
  NonNullable<OperationFailure['serverRender']>,
  'apiRoute' | 'routeHandler' | 'viteServer'
> {
  if (entry.kind === 'node-api') return {}
  if (entry.kind === 'vite-server') return { viteServer: { resumedHits } }
  if (isApi) return { apiRoute: { route: entry.route, resumedHits } }
  return {
    routeHandler: {
      route: entry.route,
      ...(sent ? { method: sent.method } : {}),
      resumedHits,
    },
  }
}

/**
 * Names the handler an unreached stop sits in, for the failure sentence.
 * @param entry - The unreached stop.
 * @returns The kind with its route, or that the stop is server code of the Vite dev server.
 * @example handlerKindWords(entry) // 'route handler /api/todos'
 */
export function handlerKindWords(entry: RouteHandlerStop): string {
  // Such a stop names no route: every request the page sends may reach it.
  if (entry.kind === 'vite-server')
    return "server code in the Vite dev server's process"
  const kind =
    entry.kind === 'node-api'
      ? 'API server handler'
      : entry.kind === 'pages-api'
        ? 'API route'
        : 'route handler'
  return `${kind} ${entry.route}`
}

/**
 * Gives the possibilities a failure sentence names for an unreached handler stop of this kind.
 * @param entry - The unreached stop.
 * @returns The kind's possibilities text.
 * @example notReachedPossibilities(entry) // ROUTE_HANDLER_NOT_REACHED_POSSIBILITIES
 */
export function notReachedPossibilities(entry: RouteHandlerStop): string {
  if (entry.kind === 'node-api') return API_SERVER_NOT_REACHED_POSSIBILITIES
  if (entry.kind === 'vite-server') return VITE_SERVER_NOT_REACHED_POSSIBILITIES
  return entry.kind === 'pages-api'
    ? API_ROUTE_NOT_REACHED_POSSIBILITIES
    : ROUTE_HANDLER_NOT_REACHED_POSSIBILITIES
}
