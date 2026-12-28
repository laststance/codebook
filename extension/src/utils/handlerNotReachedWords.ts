import type { PhpPassedHits } from '../laravelRunTypes'
import { type OperationFailure } from '../runtime'

import { type HandlerStop } from './configuredBrowserRunHelpers'
import { isBladeTemplate } from './phpBlockOfTemplate'
import {
  API_ROUTE_NOT_REACHED_POSSIBILITIES,
  API_SERVER_NOT_REACHED_POSSIBILITIES,
  PHP_NOT_REACHED_POSSIBILITIES,
  PHP_OF_TEMPLATE_NOT_REACHED,
  ROUTE_HANDLER_NOT_REACHED_POSSIBILITIES,
  VITE_SERVER_NOT_REACHED_POSSIBILITIES,
} from './routeHandlerWording'

/**
 * Gives the `serverRender` fields that name the unreached handler: the Pages API route's, the route handler's with the method the page used, the resumed hits alone for a stop in the Vite dev server's process or in PHP, or none for an API server stop (its route is the file).
 * Called by {@link routeHandlerNotReachedText}.
 * @param entry - The unreached stop.
 * @param isApi - Whether it is a Pages API route.
 * @param resumedHits - The hits the run resumed, by reason.
 * @param sent - The page's request in the operation's window, when one matched the route.
 * @returns `{ apiRoute }`, `{ routeHandler }`, `{ viteServer }`, `{ php }` or an empty object.
 * @example notReachedHandlerFacts(entry, false, [], undefined) // { routeHandler: { route: '/api/items', resumedHits: [] } }
 */
export function notReachedHandlerFacts(
  entry: HandlerStop,
  isApi: boolean,
  resumedHits: { reason: string; count: number }[],
  sent: { method: string } | undefined,
): Pick<
  NonNullable<OperationFailure['serverRender']>,
  'apiRoute' | 'routeHandler' | 'viteServer' | 'php'
> {
  if (entry.kind === 'node-api') return {}
  if (entry.kind === 'php-request') return { php: { resumedHits } }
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
 * @example handlerKindWords(entry) // 'route handler /api/items'
 */
export function handlerKindWords(entry: HandlerStop): string {
  // Such a stop names no route: every request the page sends may reach it.
  if (entry.kind === 'vite-server')
    return "server code in the Vite dev server's process"
  if (entry.kind === 'php-request') return 'PHP code of the application'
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
export function notReachedPossibilities(entry: HandlerStop): string {
  if (entry.kind === 'node-api') return API_SERVER_NOT_REACHED_POSSIBILITIES
  if (entry.kind === 'vite-server') return VITE_SERVER_NOT_REACHED_POSSIBILITIES
  return entry.kind === 'pages-api'
    ? API_ROUTE_NOT_REACHED_POSSIBILITIES
    : ROUTE_HANDLER_NOT_REACHED_POSSIBILITIES
}

/**
 * Lists the hits of an unreached stop that ran on, by reason: those the run resumed and counted itself, or those PHP's debugger ran past.
 * Called by {@link ConfiguredBrowserRun} for the facts of a stop that was not reached.
 * @param entry - The unreached stop.
 * @param php - What PHP's debugger counted; absent for a stop in JavaScript.
 * @returns One entry for each reason that happened.
 * @example resumedHitsOf(entry, { hits: { 'before-operation': 2 } }) // => [{ reason: 'before-operation', count: 2 }]
 */
export function resumedHitsOf(
  entry: HandlerStop,
  php: { hits: PhpPassedHits } | undefined,
): { reason: string; count: number }[] {
  const counted =
    entry.kind === 'php-request'
      ? Object.entries(php?.hits ?? {})
      : [...entry.resumed]
  return counted.map(([reason, count]) => ({ reason, count }))
}

/**
 * Says what became of a stop whose time is over, for the sentence that names it: PHP can stand at the line while its values have not come.
 * Called by {@link ConfiguredBrowserRun}.
 * @param php - What PHP's debugger knows of the stop; absent for a stop in JavaScript.
 * @example missedStopVerb({ isClaimed: true }) // => 'gave no pause'
 */
export function missedStopVerb(php?: { isClaimed: boolean }): string {
  return php?.isClaimed ? 'gave no pause' : 'was not reached'
}

/** Counts requests in words. @example requestsWord(1) // => '1 request' */
const requestsWord = (count: number): string =>
  `${count} ${count === 1 ? 'request' : 'requests'}`

/**
 * Says what is known of a stop in PHP that no request of its operation paused at: which requests ran the line all the same, and why the line may not run at all.
 *
 * Why it exists: without the counts the learner reads "was not reached" as "no request ran the line", also where a poll ran it before the press. Called by {@link ConfiguredBrowserRun} in place of the possibilities of the other kinds.
 * @param php - The hits PHP ran past, by reason, and whether PHP stands at the line for a request of the operation whose values have not come.
 * @param path - The stop's file.
 * @returns The sentences.
 * @example phpStopNotReachedWords({ hits: { 'before-operation': 2 }, isClaimed: false }, 'app/Order.php') // => 'Codebook saw no request that the page sent after this operation run the line, but 2 requests from before this operation ran it. …'
 */
export function phpStopNotReachedWords(
  php: {
    hits: PhpPassedHits
    isClaimed: boolean
  },
  path: string,
): string {
  // PHP stands at the line: the debugger did not read the values in time, and nothing else may be said of the line.
  if (php.isClaimed)
    return 'A request of this operation did reach the line, but Codebook could not read its values in time.'
  const earlier = php.hits['before-operation'] ?? 0
  const untold = php.hits['unknown-request'] ?? 0
  const ran = [
    // Sent before it; one that runs long reaches the line after it. Codebook's own request for the entry page is one of them.
    ...(earlier > 0
      ? [`${requestsWord(earlier)} from before this operation ran it`]
      : []),
    ...(untold > 0
      ? [
          `${requestsWord(untold)} of the page ran it for which Codebook did not learn when the page had sent ${untold === 1 ? 'it' : 'them'}`,
        ]
      : []),
  ]
  return `Codebook saw no request that the page sent after this operation run the line${ran.length > 0 ? `, but ${ran.join(', and ')}` : ''}. ${PHP_NOT_REACHED_POSSIBILITIES}${isBladeTemplate(path) ? ` ${PHP_OF_TEMPLATE_NOT_REACHED}` : ''}`
}
