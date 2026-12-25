import type { ApiRequestFact } from '../configuredStudySchemas'

import { describeApiRequestSentence } from './describeApiRequestSentence'
import { keptRequestPathOf } from './keptRequestPathOf'

/**
 * Builds the fact a pause in the Vite dev server's process keeps: the page's request its code was serving, or that only the time ties the pause to the operation.
 *
 * Why it exists: the chat and the replay say which request reached the server code, with its path masked as every other request path, and never name one that was only guessed. Called by the run ({@link ConfiguredBrowserRun}) for each pause it shows.
 * @param request - The page's request: its method and its URL as the browser sent it, origin and fragment included, because a mask may run from the origin into the path; `undefined` when no request could be tied to the pause.
 * @param context - The operation the pause followed, that operation's title, and the run's masks ({@link keptRequestPathOf}).
 * @returns The fact with its ready sentence; only the path of the URL is kept in it.
 * @example
 * viteServerRequestFactOf({ method: 'POST', url: new URL('http://localhost:5173/api/notes?draft=1') }, { operation: 1, title: 'Save', maskers: [], learnerSecrets: [] })
 * // => { state: 'attributed', method: 'POST', path: '/api/notes', operation: 1, basis: 'server-request', sentence: '…' }
 */
export function viteServerRequestFactOf(
  request: { method: string; url: URL } | undefined,
  context: Parameters<typeof keptRequestPathOf>[1] & {
    operation: number
    title: string
  },
): ApiRequestFact {
  const { operation, title } = context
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
  const attributed = {
    state: 'attributed',
    method: request.method,
    path: keptRequestPathOf(request.url, context),
    operation,
    basis: 'server-request',
  } as const
  return {
    ...attributed,
    sentence: describeApiRequestSentence({ ...attributed, title }),
  }
}
