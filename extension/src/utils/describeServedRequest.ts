import type { ExtensionRequest } from './extensionRequestsFact'
import type { ServedRequestFact, UnservedReason } from './servedRequestFact'

/** Names the part of the extension that sent a request, as a sentence about requests names it. @example describeExtensionSender('surface', 'popup') // => 'the popup' */
export function describeExtensionSender(
  sentBy: ExtensionRequest['sentBy'],
  surface: 'popup' | 'page',
): string {
  return {
    surface: `the ${surface}`,
    'service-worker': 'the service worker',
    'offscreen-document': 'the offscreen document',
  }[sentBy]
}

/** What follows the request that the server is answering, by why no request of the extension is named for it. */
const UNSERVED_ENDINGS: Record<
  Exclude<
    UnservedReason,
    'outside-a-request' | 'browser-asks-first' | 'answered-already'
  >,
  string
> = {
  several:
    'The extension sent that more than once, so which of them it is cannot be told.',
  'not-seen': 'The extension was not seen to send it.',
  'not-observed':
    'A part of the extension did not say in time what it had sent, so who sent it cannot be told.',
}

/**
 * Words which request of the extension a pause of its server serves, so the chat relays it instead of guessing.
 * Called by {@link ExtensionRequestLog.servedBy}.
 * @param fact - The fact without its sentence.
 * @param surface - What the learner sees of the extension.
 * @returns
 * - named: `The server is answering POST /links, which the service worker sent.`
 * - named, behind its answer: `The server has answered POST /links, which the service worker sent, and this code still runs for it.`
 * - several, unseen: `The server is answering GET /links. The extension was not seen to send it.`
 * - a request answered before: `The server names GET /links, which it had answered already, while another request of the extension waits for its answer, so which one this code works for cannot be told.`
 * - a question before a request: `The browser asks the server first whether a request to /links may be sent; the request itself has not come yet.`
 * - a server that said nothing: `The server did not say in time which request it is answering, so who sent it cannot be told.`
 * - no request: `This code of the server runs for no request that can be named, such as its start, a timer or work left over from a request.`
 * @example
 * describeServedRequest({ state: 'cannot-tell', reason: 'not-seen', method: 'GET', path: '/health' }, 'popup') // => 'The server is answering GET /health. The extension was not seen to send it.'
 */
export function describeServedRequest(
  fact:
    | Omit<Extract<ServedRequestFact, { state: 'named' }>, 'sentence'>
    | Omit<Extract<ServedRequestFact, { state: 'cannot-tell' }>, 'sentence'>,
  surface: 'popup' | 'page',
): string {
  if (fact.state === 'named') {
    const request = `${fact.method} ${fact.path}, which ${describeExtensionSender(fact.sentBy, surface)} sent`
    return fact.isAnswered
      ? `The server has answered ${request}, and this code still runs for it.`
      : `The server is answering ${request}.`
  }
  const { reason, method, path } = fact
  if (reason === 'outside-a-request')
    return 'This code of the server runs for no request that can be named, such as its start, a timer or work left over from a request.'
  if (reason === 'browser-asks-first')
    return `The browser asks the server first whether a request to ${path ?? 'this address'} may be sent; the request itself has not come yet.`
  if (reason === 'answered-already')
    return `The server names ${method === undefined || path === undefined ? 'a request' : `${method} ${path}`}, which it had answered already, while another request of the extension waits for its answer, so which one this code works for cannot be told.`
  // Without an address it is the server that said nothing, not a part of the extension.
  if (reason === 'not-observed' && path === undefined)
    return 'The server did not say in time which request it is answering, so who sent it cannot be told.'
  const start =
    method === undefined || path === undefined
      ? 'The server is answering a request.'
      : `The server is answering ${method} ${path}.`
  return `${start} ${UNSERVED_ENDINGS[reason]}`
}
