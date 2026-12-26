import {
  NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS,
  NODE_SERVER_LISTED_HEADER_VALUE_LIMIT_CHARS,
  NODE_SERVER_LISTED_PATH_LIMIT_CHARS,
} from '../constants'
import type { NodeServerRequestDeclaration } from '../nodeServerRequestSchemas'

import { cutTextToFit } from './cutTextToFit'
import {
  describeHeaders,
  summarizeDeclaredRequest,
} from './describeDeclaredRequest'
import { mayChangeData } from './mayChangeData'

/** Bounds a path or a header's value, so eight requests stay readable in one dialog; a cut says so. */
function listed(text: string, limitChars: number): string {
  return cutTextToFit(text, (candidate) => candidate.length <= limitChars)
}

/** Words every declared header by its name, each value cut alone: the learner agrees to all of them, so none may fall off the end of a line. @example listHeaders({ accept: 'text/html' }) // => 'accept: text/html' */
function listHeaders(headers: Readonly<Record<string, string>>): string {
  return describeHeaders(
    Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [
        name,
        listed(value, NODE_SERVER_LISTED_HEADER_VALUE_LIMIT_CHARS),
      ]),
    ),
  )
}

/** Words what a request takes from the answers before it, one part for each kind. @example describeCarries({ token: { request: 1 } }) // => ['with the token request 1 answers'] */
function describeCarries(
  carries: NodeServerRequestDeclaration['carries'],
): string[] {
  return [
    ...(carries?.cookies ? ['with the cookies of earlier answers'] : []),
    ...(carries?.token
      ? [`with the token request ${carries.token.request} answers`]
      : []),
  ]
}

/**
 * Words one line of the list: the method and path, then whether the request may change data, before anything that can be long.
 * Called by {@link describeRequestList}.
 * @param request - The declared request.
 * @param number - Its number in the declaration, from 1.
 * @returns The line, without its body.
 * @example describeListedRequest({ method: 'POST', path: '/items', contentType: 'text/plain', body: 'a' }, 2) // => '2. POST /items · may change data · body of 1 byte (text/plain)'
 */
function describeListedRequest(
  request: NodeServerRequestDeclaration,
  number: number,
): string {
  const { method, path, headers, contentType, bodyBytes, carries } =
    summarizeDeclaredRequest(request)
  return [
    `${number}. ${method} ${listed(path, NODE_SERVER_LISTED_PATH_LIMIT_CHARS)}`,
    ...(mayChangeData(request) ? ['may change data'] : []),
    ...(bodyBytes > 0
      ? [
          `body of ${bodyBytes} ${bodyBytes === 1 ? 'byte' : 'bytes'} (${(contentType ?? 'unspecified content type').slice(0, NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS)})`,
        ]
      : []),
    ...describeCarries(carries),
    ...(headers ? [listHeaders(headers)] : []),
  ].join(' · ')
}

/**
 * Lists every request a run declares, one line each, for the learner who confirms them all before the first one goes out.
 *
 * Why it exists: the learner agrees to a list once, so each request that may change data has to stand in it by its method and path. Called by {@link createStateChangingRequestAsker} for a run with several requests.
 * @param requests - The declared requests in the order they are sent.
 * @returns The lines, joined by line breaks; a body by its size and type only, secret query values masked.
 * @example describeRequestList([{ method: 'POST', path: '/items' }, { method: 'GET', path: '/items' }])
 * // => '1. POST /items · may change data\n2. GET /items'
 */
export function describeRequestList(
  requests: readonly NodeServerRequestDeclaration[],
): string {
  return requests
    .map((request, index) => describeListedRequest(request, index + 1))
    .join('\n')
}
