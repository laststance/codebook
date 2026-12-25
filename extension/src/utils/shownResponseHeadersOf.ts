import type { IncomingHttpHeaders } from 'node:http'

import { NODE_SERVER_REQUEST_HEADER_VALUE_LIMIT_CHARS } from '../constants'

import { maskSecretQueryValues } from './maskSecretQueryValues'

/** The response headers the run shows and saves beside the content type and the location of a redirect: a closed list, so no application's own header can carry a credential into a chat or a file. */
export const SHOWN_RESPONSE_HEADERS = [
  'content-length',
  'content-language',
  'content-encoding',
  'cache-control',
  'etag',
  'last-modified',
  'vary',
  'retry-after',
  'allow',
] as const

/**
 * Picks the response headers the run shows beside the status, the content type and the location.
 *
 * Why it exists: the answer to a request with a plain header often stands in one (`content-language`, `etag` for the next `if-none-match`, `retry-after` of a 503); every other header stays unseen, whatever its name. Called by {@link sendDeclaredRequest} once the headers arrived.
 * @param headers - The headers as Node read them, names in lower case.
 * @param sanitize - Hides the run's private roots and known values.
 * @returns The listed headers the server sent, credentials masked by shape and in URLs, each cut to its bound; `undefined` when it sent none of them.
 * @example shownResponseHeadersOf({ etag: '"a1"', 'x-auth': 'opaque' }) // => { etag: '"a1"' }
 */
export function shownResponseHeadersOf(
  headers: IncomingHttpHeaders,
  sanitize: (text: string) => string = (text) => text,
): Record<string, string> | undefined {
  const shown = SHOWN_RESPONSE_HEADERS.flatMap((name) => {
    const value = headers[name]
    if (typeof value !== 'string') return []
    const masked = sanitize(maskSecretQueryValues(value))
    return [
      [
        name,
        masked.slice(0, NODE_SERVER_REQUEST_HEADER_VALUE_LIMIT_CHARS),
      ] as const,
    ]
  })
  return shown.length === 0 ? undefined : Object.fromEntries(shown)
}
