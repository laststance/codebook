import type { ApiRequestWatched } from '../configuredStudySchemas'

const ORDINAL_RULES = new Intl.PluralRules('en', { type: 'ordinal' })
/** The ending of a number in English by its ordinal rule: 21st, 22nd, 23rd, 24th; the last two rules exist in other languages only. */
const ORDINAL_ENDINGS: Record<Intl.LDMLPluralRule, string> = {
  one: 'st',
  two: 'nd',
  few: 'rd',
  other: 'th',
  zero: 'th',
  many: 'th',
}

/** What {@link describeApiRequestSentence} words: one API pause's attribution outcome. */
type ApiRequestSentenceInput =
  | {
      state: 'attributed'
      method: string
      path: string
      operation: number
      title: string
      /** `server-request` when the request was read inside the server that served it, not matched by time. */
      basis?: 'time-window' | 'server-request'
      /** Which server a `server-request` was read in; the Vite dev server when absent. */
      server?: 'vite' | 'php'
      /** For PHP: the request's place, from 1, among those after the operation with the same method and path; absent while there is no other one. */
      placeAmongAlike?: number
      /** The declared prefix the page's request was sent under; present only for the dev-server proxy route. */
      proxyPath?: string
    }
  | {
      state: 'unattributed'
      reason: 'none' | 'several'
      count: number
      /** `timing` for a pause in the Vite dev server's process that no request of the page could be tied to. */
      basis?: 'timing'
      /** The operation such a pause came after. */
      operation?: number
      /** What a proxy-aware run watched; the `none` sentence names it. */
      watched?: ApiRequestWatched
    }

/**
 * Words what a proxy-aware run watched, from ports and declared prefixes only.
 *
 * Why it exists: the `none` sentence of a `vite-dev` run must say which requests it could have seen, so "no request" is not read as "no request anywhere". Called by {@link describeApiRequestSentence}.
 * @param watched - The structured `watched` of an unattributed fact.
 * @returns For example `the API on port 4000 and the dev server on port 3010 under /api`.
 * @example
 * ```ts
 * describeWatched({ apiPort: 4000, devServerPort: 3010, proxyPaths: ['/api'] })
 * // => 'the API on port 4000 and the dev server on port 3010 under /api'
 * ```
 */
function describeWatched(watched: ApiRequestWatched): string {
  const api = `the API on port ${watched.apiPort}`
  // No declared prefix: only the API origin is watched.
  if (watched.proxyPaths.length === 0) return api
  const server =
    watched.devServerPort === undefined
      ? 'the dev server'
      : `the dev server on port ${watched.devServerPort}`
  return `${api} and ${server} under ${watched.proxyPaths.join(', ')}`
}

/** Names the page's request that PHP served; one of several alike ones is told by its place. @example phpRequestWords({ method: 'GET', path: '/orders', placeAmongAlike: 2, … }) // => 'the second GET /orders that the page sent' */
function phpRequestWords({
  method,
  path,
  placeAmongAlike,
}: Extract<ApiRequestSentenceInput, { state: 'attributed' }>): string {
  if (placeAmongAlike === undefined) return `the page's ${method} ${path}, sent`
  const place =
    ['first', 'second', 'third'][placeAmongAlike - 1] ??
    `${placeAmongAlike}${ORDINAL_ENDINGS[ORDINAL_RULES.select(placeAmongAlike)]}`
  return `the ${place} ${method} ${path} that the page sent`
}

/**
 * Words the sentence a server pause (the app's own API, the Vite dev server, PHP) carries about the page request that waited for it.
 *
 * Why it exists: the chat relays this sentence instead of wording a time-window match itself (DX-5, with the OV-2 amendment that `none` claims no cause). Called by {@link apiRequestFactOf} and by anything that must render the same sentence again.
 * @param input - The outcome; `path` must already be masked by the caller.
 * @returns The ready sentence.
 * @example
 * ```ts
 * describeApiRequestSentence({ state: 'unattributed', reason: 'several', count: 2 })
 * // => '2 requests from the page were waiting when the API paused here, so Codebook does not say which one reached this line.'
 * ```
 */
export function describeApiRequestSentence(
  input: ApiRequestSentenceInput,
): string {
  // Attributed: matched by time only; never claim the API read the request.
  if (input.state === 'attributed') {
    // PHP serves one request at a time, and Codebook's debugger read which one before the first statement ran: nothing is left to add.
    if (input.basis === 'server-request' && input.server === 'php')
      return `This PHP code ran for ${phpRequestWords(input)} after operation ${input.operation} "${input.title}"; Codebook read the request inside PHP before the application began.`
    // Read in the paused process itself: the request that led to this code. A batch works for others too, and nothing in the process tells.
    if (input.basis === 'server-request')
      return `This server code ran for the page's ${input.method} ${input.path}, sent after operation ${input.operation} "${input.title}", which had no answer yet when the code paused here; Codebook read the request inside the Vite dev server. Code that works for several requests at once (a batch) names the one that started it.`
    // Proxied: the forward is a declared relation, never an observed one.
    if (input.proxyPath !== undefined)
      return `While the API paused here, the page's ${input.method} ${input.path}, sent to the dev server after operation ${input.operation} "${input.title}" under ${input.proxyPath}, which apiServer.proxyPaths declares as forwarded to the API, was the only request waiting for it; Codebook matched it by time and did not observe the forward or read the request inside the API.`
    return `While the API paused here, the page's ${input.method} ${input.path}, sent after operation ${input.operation} "${input.title}", was the only request waiting for it; Codebook matched it by time and did not read it inside the API.`
  }
  // The Vite dev server's own process: after the operation in time, and nothing more, as for an answer that is under way (an open event stream).
  if (input.basis === 'timing')
    return `This server code paused after operation ${input.operation} was sent, and only the time ties the two together: Codebook could not tie the pause to one request of the page, so it does not say that this operation made the code run.`
  // None: no cause is claimed, because a request from before the window may be the cause (OV-2).
  if (input.reason === 'none') {
    if (input.watched)
      return `Among the requests it watches (${describeWatched(input.watched)}), Codebook observed none from the page that started in this operation's window and was still open when the API paused, so it cannot say what made the API reach this line.`
    return "Codebook observed no request from the page that started in this operation's window and was still open when the API paused, so it cannot say what made the API reach this line."
  }
  return `${input.count} requests from the page were waiting when the API paused here, so Codebook does not say which one reached this line.`
}
