import type { NodeServerCarries } from '../nodeServerCarrySchemas'
import type { NodeServerRequestDeclaration } from '../nodeServerRequestSchemas'
import type { NodeServerSentRequest } from '../runtime'

import { describeCarried } from './describeCarried'
import { effectiveContentTypeOf } from './effectiveContentTypeOf'
import { maskSecretQueryValues } from './maskSecretQueryValues'

/** A declared request as the learner and the chat read it before it goes out. */
export type DeclaredRequestSummary = {
  method: string
  path: string
  headers?: Record<string, string>
  contentType?: string
  /** The body's size; as declared, `{{name}}` included, while a value of an earlier answer is still to come. */
  bodyBytes: number
  /** What it takes from earlier answers, as declared. */
  carries?: NodeServerCarries
}

/**
 * Sums up a declared request without its body: what the run resource shows of the request that is sent next.
 * Called by the node-server run for `nextRequest` and by {@link describeRequestList} for the confirmation.
 * @param request - The declared request.
 * @returns Its method, path (secret query values masked), declared headers, content type and body size.
 * @example summarizeDeclaredRequest({ method: 'GET', path: '/?token=x' }) // => { method: 'GET', path: '/?token=[masked]', bodyBytes: 0 }
 */
export function summarizeDeclaredRequest(
  request: NodeServerRequestDeclaration,
): DeclaredRequestSummary {
  const contentType = effectiveContentTypeOf(request)
  return {
    method: request.method,
    path: maskSecretQueryValues(request.path),
    ...(request.headers === undefined ? {} : { headers: request.headers }),
    ...(contentType === undefined ? {} : { contentType }),
    bodyBytes: Buffer.byteLength(request.body ?? ''),
    ...(request.carries === undefined ? {} : { carries: request.carries }),
  }
}

/**
 * Words declared headers in one line, for the learner.
 * Called by {@link describeDeclaredRequest} and by the confirmation of a state-changing request.
 * @param headers - The declared headers.
 * @returns `name: value` for each, joined by `; `.
 * @example describeHeaders({ origin: 'https://a.example', 'x-tenant': 'b' }) // => 'origin: https://a.example; x-tenant: b'
 */
export function describeHeaders(
  headers: Readonly<Record<string, string>>,
): string {
  return Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join('; ')
}

/**
 * Words the request that goes out next, for the learner.
 *
 * Why it exists: a request with headers, or one of several, does something its method and path do not say, and the learner reads it in the server's output terminal right before its first byte. Called by the node-server run.
 * @param sent - The request as it goes out and as the run resource shows it: its real path, the size of its body and what it took from earlier answers.
 * @param place - Its number and how many the run declares.
 * @returns One sentence without a line break; the body is named by its size only.
 * @example describeDeclaredRequest({ method: 'GET', path: '/', headers: { 'accept-language': 'xx' }, bodyBytes: 0 }, { number: 2, count: 2 })
 * // => 'Codebook sends request 2 of 2: GET / with accept-language: xx'
 */
export function describeDeclaredRequest(
  sent: Omit<NodeServerSentRequest, 'key' | 'address' | 'sentAtMs'>,
  place: { number: number; count: number },
): string {
  const { method, path, headers, bodyBytes } = sent
  const which =
    place.count === 1
      ? 'Codebook sends'
      : `Codebook sends request ${place.number} of ${place.count}:`
  const carried = describeCarried(sent.carried, sent.carriedValues)
  const details = [
    ...(carried ? [carried] : []),
    ...(headers ? [describeHeaders(headers)] : []),
    ...(bodyBytes > 0 ? [`a body of ${bodyBytes} bytes`] : []),
  ]
  return `${which} ${method} ${path}${details.length ? ` with ${details.join(' and ')}` : ''}`
}
