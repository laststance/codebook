import { EXPLAIN_STOP_BEFORE_CONTINUING } from '../constants'
import type { InstanceId, LearningItemId, RunId } from '../domainTypes'
import type {
  NodeServerResponse,
  NodeServerState,
  NodeServerView,
} from '../runtime'

import {
  currentNodePause,
  nodeContinueArguments,
  projectNodePause,
  projectServerParticipant,
} from './projectNodePause'

/** What {@link projectNodeServerState} reads of the service's record of the run. */
type NodeServerProjectionInput = {
  instanceId: InstanceId
  runId: RunId
  /** The run's view; `undefined` before the environment created the run. */
  view: NodeServerView | undefined
  /** The article node's item id, once the preparation pinned it. */
  itemId: LearningItemId | undefined
  /** Whether the service still accepts input for the run: not stopping, not failed, not past its deadline. */
  controllable: boolean
  stopped: boolean
  /** Whether a stop is in flight, or failed and awaits its retry (D9), or the run has an error and is being released. */
  ending: boolean
  /** Replaces the private roots of a text; applied to the response and held-pause texts, which a server or the debugger wrote. */
  sanitize: (text: string) => string
}

/** The states of a run in which the next of several declared requests may go out, whatever became of the one before it. */
const NEXT_REQUEST_STATES: ReadonlySet<NodeServerState> = new Set([
  'ready',
  'request-in-flight',
  'responded',
  'request-failed',
])

/**
 * Says whether the run sends a declared request now: its one request while `ready`, or the next of several, once the answer it needs is there.
 * Called by {@link projectNodeServerState} and by the service before it sends one.
 * @param view - The run's view.
 * @param state - The projected state word.
 * @returns `true` when `http-request` is a next action.
 * @example canSendRequest({ nextRequest: { number: 2, of: 2 } }, 'responded') // => true
 */
export function canSendRequest(
  view: Pick<NodeServerView, 'nextRequest'> | undefined,
  state: NodeServerState | undefined,
): boolean {
  if (state === 'ready') return true
  return (
    view?.nextRequest !== undefined &&
    view.nextRequest.waitsForRequest === undefined &&
    state !== undefined &&
    NEXT_REQUEST_STATES.has(state)
  )
}

/** Hides the private roots of a response's texts, which the server wrote. @example hideResponseRoots({ body: '/Users/a/x', … }, sanitize).body // => '<home>/x' */
function hideResponseRoots(
  response: NodeServerResponse,
  sanitize: (text: string) => string,
): NodeServerResponse {
  return {
    ...response,
    body: sanitize(response.body),
    ...(response.headers
      ? {
          headers: Object.fromEntries(
            Object.entries(response.headers).map(([name, value]) => [
              name,
              sanitize(value),
            ]),
          ),
        }
      : {}),
    location:
      response.location === undefined ? undefined : sanitize(response.location),
  }
}

/**
 * Says the run's state as the ten words of {@link NodeServerState}: what the run's view reports, except that a run released reads `stopped` and a run being released, or whose failed release awaits its retry (D9), or whose own failure ended it, reads `stopping`.
 * Called by {@link projectNodeServerState} and by the wait of `codebook_continue`.
 * @param view - The run's view; `undefined` before the run exists, which reads `preparing`.
 * @param stopped - Whether the run was released.
 * @param ending - Whether the release is in flight, failed or caused by the run's own failure.
 * @returns The state word.
 * @example nodeServerStateWord({ state: 'ready' }, false, false) // => 'ready'
 */
function nodeServerStateWord(
  view: Pick<NodeServerView, 'state' | 'runFailure'> | undefined,
  stopped: boolean,
  ending: boolean,
): NodeServerState {
  if (stopped) return 'stopped'
  if (ending || view?.state === 'stopping' || view?.runFailure)
    return 'stopping'
  return view?.state ?? 'preparing'
}

/**
 * Projects a node-server run into the fields the run resource and `codebook_status` show: the state, the next actions, the server participant with the continuation arguments of a pause at a declared stop, and the `nodeServer` block with the stop, request, response and failure facts. A lost response is recovered by reading these, never by sending again.
 * Called by {@link StudyService.nodeServerParts} for a run of the node-server profile.
 * @param input - The service's record of the run ({@link NodeServerProjectionInput}).
 * @returns
 * - `state`: one of the ten {@link NodeServerState} words
 * - `nextActions`: `http-request` while `ready`, and while a run with several requests has one left and does not stand at a stop; `continue-server` while paused at a declared stop, `stop` until the run is released
 * - `participant`: the server participant; `continueArguments` (`answer: 'next'`, session, thread, generation) only while paused at a declared stop and controllable
 * - `nodeServer`: address, stops, stops hit at start and reached, the pause with its capture's facts, a held pause, the request, the response, the request failure, every request of a run with several (`requests`) and what the next one sends (`nextRequest`), the stops that went on by themselves (`recordedStops`), the capture count, whether the capture budget was exhausted and the count of failed stops
 * @example
 * projectNodeServerState({ ...input, view: pausedView }).participant.continueArguments?.generation // => 3
 */
export function projectNodeServerState(input: NodeServerProjectionInput) {
  const { view } = input
  const state = nodeServerStateWord(view, input.stopped, input.ending)
  const { pause, capture, isResumable } = currentNodePause(
    view,
    state,
    input.controllable,
  )
  const nextActions = [
    input.controllable && canSendRequest(view, state)
      ? 'http-request'
      : undefined,
    isResumable ? 'continue-server' : undefined,
    !input.stopped ? 'stop' : undefined,
  ].filter((action) => action !== undefined)
  return {
    state,
    nextActions,
    participant: projectServerParticipant(
      input.itemId,
      pause !== undefined,
      isResumable,
      nodeContinueArguments(input, pause, isResumable),
    ),
    nodeServer: view && {
      address: view.address,
      stops: view.stops,
      stopsHitAtStart: view.stopsHitAtStart,
      ...(view.signIn
        ? {
            signIn: view.signIn,
            stopsHitDuringSignIn: view.stopsHitDuringSignIn ?? [],
          }
        : {}),
      ...(view.stopsHitByOtherRequests
        ? { stopsHitByOtherRequests: view.stopsHitByOtherRequests }
        : {}),
      stopsReached: view.stopsReached,
      pauseGeneration: view.pauseGeneration,
      pause: projectNodePause(pause, capture),
      heldPause: view.heldPause && {
        ...view.heldPause,
        reason: input.sanitize(view.heldPause.reason),
      },
      ...(isResumable && { beforeContinuing: EXPLAIN_STOP_BEFORE_CONTINUING }),
      request: view.request,
      response:
        view.response && hideResponseRoots(view.response, input.sanitize),
      requestFailure: view.requestFailure,
      ...(view.requests
        ? {
            requests: view.requests.map((request) => ({
              ...request,
              ...(request.response
                ? {
                    response: hideResponseRoots(
                      request.response,
                      input.sanitize,
                    ),
                  }
                : {}),
            })),
          }
        : {}),
      ...(view.nextRequest ? { nextRequest: view.nextRequest } : {}),
      ...(view.recordedStops ? { recordedStops: view.recordedStops } : {}),
      captureCount: view.captures.length,
      captureBudgetExhausted: view.captureBudgetExhausted,
      failedStops: view.failedStops,
    },
  }
}
