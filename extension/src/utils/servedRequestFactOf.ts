import type { ApiRequestFact } from '../configuredStudySchemas'
import type { RequestNumber } from '../domainTypes'

import { describeApiRequestSentence } from './describeApiRequestSentence'
import { keptRequestPathOf } from './keptRequestPathOf'

/** Which server the request was read in. PHP begins every request anew, so a pause in it also says which one it was: its number after the operation, and its place among alike ones where there are several. */
type ServingServer =
  | { server: 'vite' }
  | {
      server: 'php'
      requestNumber: RequestNumber
      placeAmongAlike?: number
    }

/**
 * Builds the fact a pause in the Vite dev server's process or in PHP keeps: the page's request its code was serving, or that only the time ties the pause to the operation.
 *
 * Why it exists: the chat and the replay say which request reached the server code, with its path masked as every other request path, and never name one that was only guessed. Called by the run ({@link ConfiguredBrowserRun}) for each pause it shows in the Vite process, and by {@link PhpStops} for each one in PHP.
 * @param request - The page's request: its method and its URL as the browser sent it, origin and fragment included, because a mask may run from the origin into the path; `undefined` when no request could be tied to the pause.
 * @param context - The operation the pause followed, that operation's title, the run's masks ({@link keptRequestPathOf}), and which server the request was read in ({@link ServingServer}).
 * @returns The fact with its ready sentence; only the path of the URL is kept in it.
 * @example
 * servedRequestFactOf({ method: 'POST', url: new URL('http://localhost:5173/api/notes?draft=1') }, { operation: 1, title: 'Save', maskers: [], learnerSecrets: [], server: 'vite' })
 * // => { state: 'attributed', method: 'POST', path: '/api/notes', operation: 1, basis: 'server-request', sentence: '…' }
 * servedRequestFactOf(poll, { operation: 2, title: 'Save', maskers: [], learnerSecrets: [], server: 'php', requestNumber: 3, placeAmongAlike: 2 })
 * // => { …, requestNumber: 3, sentence: 'This PHP code ran for the second GET /orders that the page sent after operation 2 "Save"; …' }
 */
export function servedRequestFactOf(
  request: { method: string; url: URL } | undefined,
  context: Parameters<typeof keptRequestPathOf>[1] & {
    operation: number
    title: string
  } & ServingServer,
): ApiRequestFact {
  const { operation, title, server } = context
  if (request === undefined) {
    const unattributed = {
      state: 'unattributed',
      reason: 'none',
      count: 0,
      basis: 'timing',
    } as const
    return {
      ...unattributed,
      sentence: describeApiRequestSentence({ ...unattributed, operation }),
    }
  }
  const path = keptRequestPathOf(request.url, context)
  const attributed = {
    state: 'attributed',
    method: request.method,
    path,
    operation,
    basis: 'server-request',
    ...(context.server === 'php' && { requestNumber: context.requestNumber }),
  } as const
  // Requests whose paths are hidden read alike without being alike, so no place among them is told.
  const placeAmongAlike =
    context.server === 'php' && path === request.url.pathname
      ? context.placeAmongAlike
      : undefined
  return {
    ...attributed,
    sentence: describeApiRequestSentence({
      ...attributed,
      title,
      server,
      placeAmongAlike,
    }),
  }
}
