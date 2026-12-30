import { countRequests, describeRequestState } from './describePageRequests'
import type {
  ExtensionRequest,
  ExtensionRequestsFact,
} from './extensionRequestsFact'

/** What {@link describeExtensionRequests} words. */
type ExtensionRequestsSentenceInput = Omit<
  ExtensionRequestsFact,
  'sentence'
> & {
  /** What the learner sees of the extension. */
  surface: 'popup' | 'page'
  /** Whether the list ends at a pause or holds the whole operation. */
  until: 'pause' | 'end'
}

/** Words one request: who sent it where, when, and how far it has come. A server elsewhere is named by its host alone. */
function describeRequest(
  request: ExtensionRequest,
  { surface, operation }: ExtensionRequestsSentenceInput,
): string {
  const sender = {
    surface: `the ${surface}`,
    'service-worker': 'the service worker',
    'offscreen-document': 'the offscreen document',
  }[request.sentBy]
  const place =
    request.path === undefined
      ? `to ${request.host}`
      : `${request.host}${request.path}`
  const start = operation === 0 ? 'the start of the opening' : 'the input'
  const act =
    request.type === 'websocket'
      ? `asked ${request.host}${request.path ?? ''} for a WebSocket`
      : `sent ${request.method} ${place}`
  return `${sender} ${act} (${request.sentAfterMs} ms after ${start}, ${describeRequestState(request)})`
}

/**
 * Words what Codebook observed of an extension's requests, so the chat relays it instead of wording a list itself.
 *
 * Why it exists: the sentence claims only what was observed: never that the paused line caused a request, and never that none was sent. Called by {@link ExtensionRequestLog} whenever it builds a fact.
 * @param input - The operation, its requests and whether the list ends at a pause.
 * @returns
 * - at a pause: `Between operation 1's input and this pause, Codebook observed 1 request of the extension: the popup sent GET 127.0.0.1:4230/links (12 ms after the input, no answer yet).`
 * - of a whole operation: `In operation 1, Codebook observed …`; of the opening: `Before any operation, Codebook observed …`, since a request that leaves after the page has loaded, while the run waits for its first click, belongs to it too, and a run about the opening alone has no operation
 * - without one: `No request of the extension was observed between operation 1's input and this pause.`; where pictures, styles, fonts or scripts were loaded, `No request of the extension's code was observed …`, with their number
 * @example
 * describeExtensionRequests({ operation: 1, requests: [], omitted: 0, resources: 0, settled: true, surface: 'popup', until: 'end' })
 * // => 'No request of the extension was observed in operation 1.'
 */
export function describeExtensionRequests(
  input: ExtensionRequestsSentenceInput,
): string {
  const { operation, requests, omitted, resources, settled, until } = input
  const isOpening = operation === 0
  const start = isOpening
    ? 'the start of the opening'
    : `operation ${operation}'s input`
  const whole = isOpening ? 'before any operation' : `in operation ${operation}`
  const span = until === 'pause' ? `between ${start} and this pause` : whole
  const listed =
    requests.length === 0
      ? `No request of the extension${resources === 0 ? '' : "'s code"} ${omitted === 0 ? 'was observed' : 'is listed'} ${span}.`
      : `${span[0]?.toUpperCase()}${span.slice(1)}, Codebook observed ${countRequests(requests.length)} of the extension: ${requests
          .map((request) => describeRequest(request, input))
          .join('; ')}.`
  const unlisted =
    omitted === 0
      ? ''
      : ` ${omitted} more ${omitted === 1 ? 'request is' : 'requests are'} not listed.`
  const loaded =
    resources === 0
      ? ''
      : ` ${countRequests(resources)} for pictures, styles, fonts or scripts ${resources === 1 ? 'is' : 'are'} only counted.`
  const unconfirmed = settled
    ? ''
    : ' A part of the extension did not answer in time, so this list may be incomplete.'
  return `${listed}${unlisted}${loaded}${unconfirmed}`
}
