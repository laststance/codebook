import type { ApiRequestFact } from '../configuredStudySchemas'
import type { OperationNumber } from '../domainTypes'

import { describeApiRoutePauseMessage } from './describeApiRoutePauseMessage'
import { describeRouteHandlerPauseMessage } from './describeRouteHandlerPauseMessage'

/** What the run knows about a render in progress, for {@link describeRenderRunMessage}. */
export type RenderRunMessageInput = {
  /** An API server pause is held now: the fact that ties it to the page's request, or says why none could be named (Cycle 0099). */
  apiRequest?: ApiRequestFact
  /** The held pause of {@link RenderRunMessageInput.apiRequest} stands in the PHP that serves the page's request. */
  isInPhp?: true
  /** An entry-render pause is held now: a server-render pause with no operation, `entry-load` or `unconfirmed`. */
  isEntryRenderPaused: boolean
  /** The run waits for the next stop of a set after a continue: the place of the awaited stop among the set's stops and the set's size. */
  waitingForNext?: { position: number; total: number }
  /** A Pages pause is held that Codebook could not prove to be inside the entry page's data function: the journal reason (`no-async-chain`, `no-renderer-frame`, `route-unreadable`, `chain-incomplete`, `verdict-error`). */
  unconfirmedReason?: string
  /** A route-handler pause is held now: the handler's HTTP method, route pattern and the request's pathname, and the operation after which it was observed. */
  routeHandler?: {
    method: string
    route: string
    path: string
    operationIndex: OperationNumber
  }
  /** A Pages API route pause is held now: the handler's HTTP method, route pattern and the request's pathname, and the operation after which it was observed. */
  apiRoute?: {
    method: string
    route: string
    path: string
    operationIndex: OperationNumber
  }
}

/**
 * Words a pause in the app's own API, in the Vite dev server's process or in PHP: its request's sentence, and what continuing does.
 * Called by {@link describeRenderRunMessage}. Only an attributed pause is known to hold the page's request; another one may not. PHP never pauses for a request that is not the page's.
 * @example requestPauseMessageOf(fact) // => '… The paused API handler holds the page's request; continue to let it answer, or stop it with codebook_stop.'
 */
function requestPauseMessageOf(fact: ApiRequestFact, isInPhp = false): string {
  if (isInPhp)
    return `${fact.sentence} PHP stands at the page's request; continue to let Laravel answer, or stop it with codebook_stop.`
  const isViteServerCode =
    fact.basis === 'server-request' || fact.basis === 'timing'
  if (fact.state === 'attributed')
    return `${fact.sentence} The paused ${isViteServerCode ? 'server code' : 'API handler'} holds the page's request; continue to let it answer, or stop it with codebook_stop.`
  return `${fact.sentence} Continue to let the ${isViteServerCode ? 'server code' : 'handler'} run on, or stop it with codebook_stop.`
}

/**
 * Words the run resource's message for a server render in progress (task 3a).
 * Called by {@link ConfiguredBrowserRun.view} so that the run resource, read by status, tells the chat what the render waits for.
 * @param input - The render's state.
 * @returns
 * - `The server render of the entry page is paused; the page finishes loading after you continue. Stop it with codebook_stop if you do not continue.` while an entry-render pause is held
 * - the API pause's ready sentence (what request it waited for, or why none is named) while an API server pause is held, and that of a pause in PHP
 * - `Paused in the route handler <METHOD> <route> (request <path>), observed after operation <k>. …` while a route-handler pause is held
 * - `Waiting for the next stop of the page load (<n> of <m>).` after a continue inside a set of render stops
 * - for a held Pages pause that is unconfirmed, a sentence that says Codebook could not establish that the pause is inside the entry page's data function, with the reason, before the sentence above when both apply
 * - `undefined` otherwise
 * @example
 * describeRenderRunMessage({ isEntryRenderPaused: false, waitingForNext: { position: 2, total: 3 } }) // => 'Waiting for the next stop of the page load (2 of 3).'
 */
export function describeRenderRunMessage(
  input: RenderRunMessageInput,
): string | undefined {
  if (input.apiRequest)
    return requestPauseMessageOf(input.apiRequest, input.isInPhp)
  if (input.apiRoute) {
    const { operationIndex, ...apiRoute } = input.apiRoute
    return `${describeApiRoutePauseMessage({ apiRoute, operationIndex })}. The page's request waits for the handler; continue to let it answer, or stop it with codebook_stop.`
  }
  if (input.routeHandler) {
    const { operationIndex, ...routeHandler } = input.routeHandler
    return `${describeRouteHandlerPauseMessage({ routeHandler, operationIndex })}. The page's request waits for the handler; continue to let it answer, or stop it with codebook_stop.`
  }
  if (input.unconfirmedReason !== undefined) {
    const note = `This pause is unconfirmed (${input.unconfirmedReason}): Codebook could not establish that it is inside the entry page's data function, so explain the values as unconfirmed and never as proof.`
    return input.isEntryRenderPaused
      ? `${note} The server render of the entry page is paused; the page finishes loading after you continue. Stop it with codebook_stop if you do not continue.`
      : note
  }
  if (input.isEntryRenderPaused)
    return 'The server render of the entry page is paused; the page finishes loading after you continue. Stop it with codebook_stop if you do not continue.'
  if (input.waitingForNext)
    return `Waiting for the next stop of the page load (${input.waitingForNext.position} of ${input.waitingForNext.total}).`
  return undefined
}
