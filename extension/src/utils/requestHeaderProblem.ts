import {
  NODE_SERVER_REQUEST_HEADER_NAME_LIMIT_CHARS,
  NODE_SERVER_REQUEST_HEADER_VALUE_LIMIT_CHARS,
} from '../constants'

import { isSecretName } from './isSecretName'
import { maskSecretQueryValues } from './maskSecretQueryValues'

/** The headers a question about a server's answer needs: what the client reads and speaks, what it already holds, where it comes from, and which part or event it asks for. */
const PLAIN_HEADERS: ReadonlySet<string> = new Set([
  'accept',
  'accept-language',
  'cache-control',
  'content-language',
  'content-type',
  'if-match',
  'if-modified-since',
  'if-none-match',
  'if-range',
  'if-unmodified-since',
  'idempotency-key',
  'last-event-id',
  'origin',
  'prefer',
  'range',
  'referer',
  'user-agent',
])

/** Prefixes whose headers carry an application's own plain words (`x-…`), a page library's (`hx-…`) or the browser's account of the request (`sec-fetch-…`). */
const PLAIN_PREFIX = /^(?:x-|hx-|sec-fetch-)[a-z0-9-]*[a-z0-9]$/

/** Headers of the connection itself, which Codebook writes: another value would break the exchange or make the answer unreadable. */
const OWNED_HEADERS: ReadonlySet<string> = new Set([
  'accept-encoding',
  'connection',
  'content-length',
  'host',
  'transfer-encoding',
])

/**
 * Says whether a header belongs to the connection or to Codebook, so no declaration may set it.
 * Called by {@link requestHeaderProblem} and for the header a carried token goes in ({@link answerTokenShape}).
 * @param name - The header's name, in any case.
 * @returns `true` for a header Codebook writes itself.
 * @example isConnectionHeader('Host') // => true
 */
export function isConnectionHeader(name: string): boolean {
  const lowerName = name.toLowerCase()
  return OWNED_HEADERS.has(lowerName) || lowerName.startsWith('x-codebook-')
}

/** What a credential's name holds once it is written in lower case without its hyphens, however its author joined the words: `X-Api-Key`, `x-apikey` and `X-Api-kEY` read alike. */
const CREDENTIAL_NAME =
  /auth(?:$|[^o]|ori[sz])|apikey|accesskey|privatekey|cookie|credential|jwt|pass(?:code|phrase|w)|secret|session|token/

/** Printable ASCII without a blank at either end: what every client sends as written. */
const HEADER_VALUE = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/

/** What a chat does instead of naming a credential. */
const CREDENTIAL_ADVICE =
  'This configuration is saved and the chat reads it. For a route behind a session declare signIn, so the learner types the password in the editor; otherwise send the request without it and explain the refusal the server answers.'

/**
 * Says why a declared request header is refused, without quoting its value.
 *
 * Why it exists: many questions about a server turn on one plain header (`Accept-Language`, `If-None-Match`, `Origin`), while a credential must never stand in a configuration that is saved and read by the chat, and the headers of the connection are Codebook's. Called by {@link nodeServerRequestSchema} for each entry of `headers`.
 * @param name - The header's name, in any case.
 * @param value - The header's value; never part of the answer.
 * @returns The refusal sentence, or `undefined` for a header that can be sent.
 * @example
 * requestHeaderProblem('Accept-Language', 'xx, yy;q=0.5') // => undefined
 * requestHeaderProblem('Authorization', 'Basic …') // => 'expected no credential: Authorization signs the client in. This configuration is saved …'
 */
export function requestHeaderProblem(
  name: string,
  value: string,
): string | undefined {
  const lowerName = name.toLowerCase()
  // A credential is named as one before anything else is said, so the answer always tells what to do instead. HTTP reads a name in any case, so its case never decides.
  if (
    isSecretName(name) ||
    isSecretName(lowerName) ||
    CREDENTIAL_NAME.test(lowerName.replaceAll('-', ''))
  )
    return `expected no credential: ${name.slice(0, NODE_SERVER_REQUEST_HEADER_NAME_LIMIT_CHARS)} signs the client in. ${CREDENTIAL_ADVICE}`
  if (isConnectionHeader(lowerName))
    return `expected a header the server's own code reads: Codebook writes ${lowerName} itself.`
  if (
    name.length > NODE_SERVER_REQUEST_HEADER_NAME_LIMIT_CHARS ||
    !(PLAIN_HEADERS.has(lowerName) || PLAIN_PREFIX.test(lowerName))
  )
    return `expected one of ${[...PLAIN_HEADERS].join(', ')}, or a name that begins with x-, hx- or sec-fetch-.`
  if (
    value.length > NODE_SERVER_REQUEST_HEADER_VALUE_LIMIT_CHARS ||
    !HEADER_VALUE.test(value)
  )
    return `expected 1 to ${NODE_SERVER_REQUEST_HEADER_VALUE_LIMIT_CHARS} printable ASCII characters without a blank at either end.`
  // A referer can carry a token in its query, and any value can have a credential's shape.
  return maskSecretQueryValues(value) === value
    ? undefined
    : `expected no credential: this value has the shape of one. ${CREDENTIAL_ADVICE}`
}
