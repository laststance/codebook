import type { NodeServerRequestDeclaration } from '../nodeServerRequestSchemas'

import type {
  ServerReplayEvent,
  ServerReplayModel,
} from './buildServerReplayModel'
import { describeCarried } from './describeCarried'
import { describeHeaders } from './describeDeclaredRequest'
import { requestsOutAt, type RecordedAttempt } from './readRequestAttempts'
import { stripTerminalControls } from './stripTerminalControls'

// Which declared request a moment of a server replay belongs to, for the surfaces that word it. A replay of one request names none, as in every version before.

/** What the words of a moment read of its replay: the declaration, when the caller has it. */
type ReplayHeader = Partial<Pick<ServerReplayModel, 'header'>>

/**
 * Lists the declared requests of a server replay in the order they were sent.
 * Called by the words of the Application pane, the events list and the Study section.
 * @param model - The replay model.
 * @returns The declarations as the history saved them; empty for another profile's replay.
 * @example declaredRequestsOf(model).length // => 2
 */
export function declaredRequestsOf(
  model: ReplayHeader,
): readonly NodeServerRequestDeclaration[] {
  const { header } = model
  if (header?.profile !== 'node-server') return []
  const { request, additionalRequests } = header.configuration
  return [request, ...(additionalRequests ?? [])]
}

/**
 * Says which request an event belongs to, in a replay of several.
 * Called by {@link describeServerPosition} and the other words of one event.
 * @param event - The event.
 * @param model - The replay model.
 * @returns ` · request 2`, ` · request 1 or 2` for a stop nobody can tie to one, or nothing (a replay of one request, an event of no request).
 * @example requestSuffixOf(stop, model) // => ' · request 2'
 */
export function requestSuffixOf(
  event: ServerReplayEvent,
  model: ReplayHeader,
): string {
  if (!hasSeveralRequests(model)) return ''
  if ('requestNumber' in event && event.requestNumber !== undefined)
    return ` · request ${event.requestNumber}`
  return 'openRequests' in event && event.openRequests
    ? ` · request ${event.openRequests.join(' or ')}`
    : ''
}

/**
 * Finds the requests whose story the Application pane shows at a moment: the event's own, all that were out for a stop nobody can tie to one, else the one opened last.
 * Called by {@link projectServerApplication}.
 * @param model - The replay model.
 * @param selected - The selected event.
 * @returns The numbers in a replay of several; `[1]` in a replay of one, whose every request entry is the one's.
 * @example requestNumbersAt(model, stopOfRequestOneOrTwo) // => [1, 2]
 */
export function requestNumbersAt(
  model: ServerReplayModel,
  selected: ServerReplayEvent,
): readonly number[] {
  if (!hasSeveralRequests(model)) return [1]
  if ('openRequests' in selected && selected.openRequests)
    return selected.openRequests
  if ('requestNumber' in selected && selected.requestNumber !== undefined)
    return [selected.requestNumber]
  return [
    model.attempts.findLast(
      ({ opened }) => opened.sequence <= selected.sequence,
    )?.requestNumber ?? 1,
  ]
}

/** Says whether a replay is one of several requests, whose words name them. @example hasSeveralRequests(model) // => false */
export function hasSeveralRequests(model: ReplayHeader): boolean {
  return declaredRequestsOf(model).length > 1
}

/**
 * Finds the recorded answer or failure of one request.
 * Called by {@link projectServerApplication} and {@link describeServerAnswers}.
 * @param model - The replay model.
 * @param requestNumber - The request.
 * @returns The event that closed the request, a failed sign-in for every one, or `undefined`.
 * @example terminalOfRequest(model, 2)?.type // => 'response'
 */
export function terminalOfRequest(
  model: ServerReplayModel,
  requestNumber: number,
): ServerReplayModel['terminal'] {
  if (!hasSeveralRequests(model) || model.terminal?.type === 'sign-in')
    return model.terminal
  return model.events.find(
    (
      event,
    ): event is Extract<
      ServerReplayEvent,
      { type: 'response' | 'request-failed' }
    > =>
      (event.type === 'response' || event.type === 'request-failed') &&
      event.requestNumber === requestNumber,
  )
}

/**
 * Names the other requests that were out at a moment, so the learner sees what the shown request met.
 * Called by {@link projectServerApplication} for the request region.
 * @param model - The replay model.
 * @param requestNumber - The request the region shows.
 * @param selected - The selected event.
 * @returns ` · request 1 still open`, or nothing.
 * @example openRequestsBeside(model, 2, selected) // => ' · request 1 still open'
 */
export function openRequestsBeside(
  model: ServerReplayModel,
  requestNumber: number,
  selected: ServerReplayEvent,
): string {
  const others = requestsOutAt(model.attempts, selected.sequence).filter(
    (number) => number !== requestNumber,
  )
  return others.length === 0
    ? ''
    : ` · request ${others.join(' and ')} still open`
}

/**
 * Words the declared headers of the request an event belongs to.
 * Called by {@link projectServerApplication} and {@link describeServerEventRow}.
 * @param model - The replay model.
 * @param requestNumber - The request; `undefined` in a replay of one.
 * @returns The headers in one line, free of terminal controls; `undefined` for a request that declares none.
 * @example declaredHeadersOf(model, undefined) // => 'accept-language: xx, yy'
 */
export function declaredHeadersOf(
  model: ReplayHeader,
  requestNumber: number | undefined,
): string | undefined {
  const headers = declaredRequestsOf(model)[(requestNumber ?? 1) - 1]?.headers
  return headers && stripTerminalControls(describeHeaders(headers))
}

/**
 * Words what a request took from earlier answers, for the replay: its declared headers name what the chat wrote, this names what Codebook added.
 * Called by {@link projectServerApplication} and {@link describeServerEventRow}.
 * @param event - The entry that opened the request.
 * @returns The words, a plain value with it; `undefined` for a request that took nothing, as in every history saved before API 1.70.
 * @example carriedOf(request) // => 'with the cookies of earlier answers'
 */
export function carriedOf(
  event: ServerReplayEvent | undefined,
): string | undefined {
  const carried =
    event?.type === 'request'
      ? describeCarried(event.carried, event.carriedValues)
      : undefined
  return carried === undefined ? undefined : `with ${carried}`
}

/**
 * Words the recorded headers of a response.
 * Called by {@link projectServerApplication} and {@link describeServerEventRow}.
 * @param answer - The recorded response, or what is known of one from its headers on.
 * @returns The headers in one line, free of terminal controls; `undefined` for a history that recorded none.
 * @example responseHeadersOf(response) // => 'content-language: en'
 */
export function responseHeadersOf(
  answer: NonNullable<RecordedAttempt['head']>,
): string | undefined {
  return (
    answer.headers && stripTerminalControls(describeHeaders(answer.headers))
  )
}
