import { OWN_REQUEST_AGENT } from '../constants'

import { fetchOwnedServer } from './fetchOwnedServer'

/** What the global `fetch` sends of its own, so the application answers this request as it answered that one, and who sent it. */
const PLAIN_REQUEST_HEADERS = {
  accept: '*/*',
  'accept-language': '*',
  'user-agent': OWN_REQUEST_AGENT,
}

/**
 * Asks the project's own server for a page and waits for its answer as long as the run does, never following a redirect.
 *
 * Why it exists: a development server compiles a page before it answers, and the global `fetch` gives up after 300 s without an answer whatever limit it is given. Called by {@link launchDevelopmentServer} for every request that proves a server ready.
 * @param url - The page's address on the server's loopback origin.
 * @param signal - Ends the request.
 * @param accept - The `accept` header, where the caller needs one kind of answer.
 * @returns The answer as it came.
 * @throws The signal's reason when the wait was ended; what the connection failed with otherwise.
 * @example (await askOwnedPage('http://127.0.0.1:3000/shop', signal)).status // => 200
 */
export function askOwnedPage(
  url: string,
  signal: AbortSignal,
  accept?: string,
): Promise<Response> {
  return fetchOwnedServer(url, new URL(url).host, signal, {
    ...PLAIN_REQUEST_HEADERS,
    ...(accept === undefined ? {} : { accept }),
  })
}
