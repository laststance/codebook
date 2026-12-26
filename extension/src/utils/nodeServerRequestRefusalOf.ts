import { StudyError } from '../errors'
import type { NodeServerView } from '../runtime'

import { canSendRequest } from './projectNodeServerState'

/** What the refusal reads of the run's view. */
type RequestableView = Pick<
  NodeServerView,
  'state' | 'heldPause' | 'request' | 'nextRequest' | 'requests' | 'signIn'
>

/** Whether a pause Codebook never resumes holds the server. */
function isHeldByLearner(view: RequestableView | undefined): boolean {
  return (
    view?.heldPause !== undefined ||
    view?.state === 'learner-paused' ||
    view?.state === 'unattributed'
  )
}

/** Words why the next request cannot go out yet, and when it can. */
function notReadyText(view: RequestableView | undefined): string {
  if (view?.state === 'paused')
    return 'The server stands at a declared stop and cannot take the next request. Explain the stop, continue it, then send the request with the same key.'
  const { waitsForRequest, carries } = view?.nextRequest ?? {}
  if (waitsForRequest === undefined)
    return 'The server run is not ready for its request. Read the run resource until its state is ready.'
  // A request that waits for all cookies would wait for a long poll that itself waits for it.
  const longPoll =
    carries?.cookies === true
      ? ` If request ${waitsForRequest} itself waits for this one (a long poll), declare carries.cookies in a new run as the number of the request whose answer set the cookie.`
      : ''
  return `The next request waits for request ${waitsForRequest}: its first byte has not left, or its answer holds what the next one carries. Read the run resource until its nextActions list http-request, then send it with the same key.${longPoll}`
}

/**
 * Says why a node-server run sends no request now, in the order the contract names the refusals.
 *
 * Why it exists: the run's one request, or the next of several, goes out only while the server runs and none of the declared ones was sent twice. Called by {@link StudyService} before it asks the learner, and again after the learner answered.
 * @param view - The run's view; `undefined` before the run exists.
 * @param service - What the service knows beside it: whether a key already sent a request, and whether the run still accepts input (prepared, not ending, within its deadline).
 * @returns `LEARNER_PAUSED`, `NODE_SERVER_SIGN_IN_FAILED` for a further request of a run whose sign-in failed, `REQUEST_ALREADY_SENT` once no declared request is left, `RUN_NOT_READY`, or `undefined` when the request may go.
 * @example nodeServerRequestRefusalOf({ state: 'ready' }, { hasSentKey: false, acceptsInput: true }) // => undefined
 */
export function nodeServerRequestRefusalOf(
  view: RequestableView | undefined,
  service: { hasSentKey: boolean; acceptsInput: boolean },
): StudyError | undefined {
  if (isHeldByLearner(view))
    return new StudyError(
      'LEARNER_PAUSED',
      'The server is paused by the learner in the native debugger, so no request is sent. Ask the learner to continue it there, then read the run.',
    )
  if (view?.requests && view.signIn?.state === 'failed')
    return new StudyError(
      'NODE_SERVER_SIGN_IN_FAILED',
      'The sign-in of this run failed, so none of its requests goes out. Nothing was sent. Read nodeServer.requestFailure for its reason, then stop the run.',
    )
  const hasSent = service.hasSentKey || view?.request !== undefined
  if (hasSent && !view?.nextRequest)
    return new StudyError(
      'REQUEST_ALREADY_SENT',
      view?.requests
        ? 'Every request this run declares was already sent. Read nodeServer.requests in the run resource for their responses or failures; another request needs a new run.'
        : 'The declared request was already sent in this run. Read the run resource for its pause, response or failure; a new request needs a new run.',
    )
  if (service.acceptsInput && canSendRequest(view, view?.state))
    return undefined
  return new StudyError('RUN_NOT_READY', notReadyText(view))
}
