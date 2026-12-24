import { EXPLAIN_STOP_BEFORE_CONTINUING } from '../constants'
import type { NodeServerState, NodeServerView } from '../runtime'

import {
  currentNodePause,
  nodeContinueArguments,
  projectNodePause,
  projectServerParticipant,
} from './projectNodePause'

/** What {@link projectNodeServerState} reads of the service's record of the run. */
type NodeServerProjectionInput = {
  instanceId: string
  runId: string
  /** The run's view; `undefined` before the environment created the run. */
  view: NodeServerView | undefined
  /** The article node's item id, once the preparation pinned it. */
  itemId: string | undefined
  /** Whether the service still accepts input for the run: not stopping, not failed, not past its deadline. */
  controllable: boolean
  stopped: boolean
  /** Whether a stop is in flight, or failed and awaits its retry (D9), or the run has an error and is being released. */
  ending: boolean
  /** Replaces the private roots of a text; applied to the response and held-pause texts, which a server or the debugger wrote. */
  sanitize: (text: string) => string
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
 * Called by {@link StudyService.state} for a run of the node-server profile.
 * @param input - The service's record of the run ({@link NodeServerProjectionInput}).
 * @returns
 * - `state`: one of the ten {@link NodeServerState} words
 * - `nextActions`: `http-request` while `ready`, `continue-server` while paused at a declared stop, `stop` until the run is released
 * - `participant`: the server participant; `continueArguments` (`answer: 'next'`, session, thread, generation) only while paused at a declared stop and controllable
 * - `nodeServer`: address, stops, stops hit at start and reached, the pause with its capture's facts, a held pause, the request, the response, the request failure, the capture count, whether the capture budget was exhausted and the count of failed stops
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
    input.controllable && state === 'ready' ? 'http-request' : undefined,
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
      stopsReached: view.stopsReached,
      pauseGeneration: view.pauseGeneration,
      pause: projectNodePause(pause, capture),
      heldPause: view.heldPause && {
        ...view.heldPause,
        reason: input.sanitize(view.heldPause.reason),
      },
      ...(isResumable && { beforeContinuing: EXPLAIN_STOP_BEFORE_CONTINUING }),
      request: view.request,
      response: view.response && {
        ...view.response,
        body: input.sanitize(view.response.body),
        location:
          view.response.location === undefined
            ? undefined
            : input.sanitize(view.response.location),
      },
      requestFailure: view.requestFailure,
      captureCount: view.captures.length,
      captureBudgetExhausted: view.captureBudgetExhausted,
      failedStops: view.failedStops,
    },
  }
}
