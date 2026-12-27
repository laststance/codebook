import type { InstanceId, LearningItemId, RunId } from '../domainTypes'
import type { NodeServerCapture, NodeServerPause } from '../runtime'
import type { PauseIdentity } from '../runtimeSupport/pauseGate'

/**
 * Projects the current pause of a node run (server or script) into the run resource's `pause`: the stop, the identity a continuation copies and the captured facts.
 * Called by {@link projectNodeServerState} and {@link projectNodeScriptState}.
 * @param pause - The run's current pause at a declared stop.
 * @param capture - The pause's capture.
 * @returns The pause block, or `undefined` without a pause or a capture.
 * @example projectNodePause(pause, capture)?.stopNumber // => 1
 */
export function projectNodePause(
  pause: NodeServerPause | undefined,
  capture: NodeServerCapture | undefined,
) {
  return pause && capture
    ? {
        declaredStopIndex: pause.declaredStopIndex,
        stopNumber: pause.stopNumber,
        sessionId: pause.sessionId,
        threadId: pause.threadId,
        generation: pause.generation,
        path: capture.path,
        line: capture.line,
        // The debugger moved the stop to a later line of its statement: the chat names the line it stands on.
        ...(capture.declaredLine === undefined
          ? {}
          : { declaredLine: capture.declaredLine }),
        sourceHash: capture.sourceHash,
        facts: capture.facts,
        unavailable: capture.unavailable,
        attribution: capture.attribution,
        // A run with several requests says which one the stop belongs to, or which ones were out when nobody can tell.
        ...(capture.requestNumber === undefined
          ? {}
          : { requestNumber: capture.requestNumber }),
        ...(capture.openRequests === undefined
          ? {}
          : { openRequests: capture.openRequests }),
        capturedAtMs: capture.capturedAtMs,
        // A recorded stop that somebody has to continue all the same says why.
        ...(pause.heldBecause === undefined
          ? {}
          : { heldBecause: pause.heldBecause }),
      }
    : undefined
}

/**
 * Builds the arguments a continuation copies for the current pause of a node run, only while it is resumable.
 * @param run - The service's instance and run ids.
 * @param pause - The current pause's identity (a node run's or a Rust test run's).
 * @param isResumable - Whether the run is controllable and paused at a declared stop.
 * @returns The `codebook_continue` arguments with `answer: 'next'`, or `undefined`.
 * @example nodeContinueArguments({ instanceId, runId }, pause, true)?.generation // => 3
 */
export function nodeContinueArguments(
  run: { instanceId: InstanceId; runId: RunId },
  pause: PauseIdentity | undefined,
  isResumable: boolean,
) {
  return isResumable && pause
    ? {
        instanceId: run.instanceId,
        runId: run.runId,
        participant: 'server' as const,
        sessionId: pause.sessionId,
        threadId: pause.threadId,
        generation: pause.generation,
        answer: 'next' as const,
      }
    : undefined
}

/**
 * Projects the run resource's `server` participant of a run the service drives through its view (node-server, node-script, rust-test): no snapshot or source URI, the article node's item, the phase and the continuation of a pause at a declared stop.
 * Called by {@link projectNodeServerState}, {@link projectNodeScriptState} and {@link projectRustTestState}.
 * @param itemId - The article node's item id, once the preparation pinned it.
 * @param isPaused - Whether the run is paused now (at a declared stop, or for the learner where the profile counts that pause).
 * @param isResumable - Whether the run is controllable and paused at a declared stop.
 * @param continueArguments - What {@link nodeContinueArguments} gave for the pause.
 * @returns The participant: `phase` `paused` or `running`, `resumable` and `continueArguments` as given.
 * @example projectServerParticipant('repository/interface/theme', true, true, args).phase // => 'paused'
 */
export function projectServerParticipant(
  itemId: LearningItemId | undefined,
  isPaused: boolean,
  isResumable: boolean,
  continueArguments: ReturnType<typeof nodeContinueArguments>,
) {
  return {
    snapshotUri: undefined,
    sourceUri: undefined,
    itemId,
    actionId: undefined,
    phase: isPaused ? ('paused' as const) : ('running' as const),
    resumable: isResumable,
    continueArguments,
  }
}

/**
 * Projects how the chat drives a run whose only ways forward are continuing a pause at a declared stop and stopping (node-script, rust-test): the continuation arguments, the next actions and the `server` participant.
 * Called by {@link projectNodeScriptState} and {@link projectRustTestState}.
 * @param input - The service's ids of the run, the article node's item id and whether the run was released.
 * @param pause - The run's current pause at a declared stop, if any.
 * @param isPaused - Whether the participant reads paused (the profile decides whether a learner's pause counts).
 * @param isResumable - Whether the run is controllable and paused at a declared stop.
 * @returns
 * - `continueArguments`: what {@link nodeContinueArguments} gives
 * - `nextActions`: `continue-server` while resumable, `stop` until the run is released
 * - `participant`: what {@link projectServerParticipant} gives
 * @example projectPauseControl({ instanceId, runId, itemId, stopped: false }, pause, true, true).nextActions // => ['continue-server', 'stop']
 */
export function projectPauseControl(
  input: {
    instanceId: InstanceId
    runId: RunId
    itemId: LearningItemId | undefined
    stopped: boolean
  },
  pause: PauseIdentity | undefined,
  isPaused: boolean,
  isResumable: boolean,
) {
  const continueArguments = nodeContinueArguments(input, pause, isResumable)
  return {
    continueArguments,
    nextActions: [
      isResumable ? 'continue-server' : undefined,
      !input.stopped ? 'stop' : undefined,
    ].filter((action) => action !== undefined),
    participant: projectServerParticipant(
      input.itemId,
      isPaused,
      isResumable,
      continueArguments,
    ),
  }
}

/**
 * Reads the current pause of a node run's view, its capture and whether the run may be continued now.
 * Called by {@link projectNodeServerState} and {@link projectNodeScriptState}.
 * @param view - The run's view; `undefined` before the run exists.
 * @param state - The projected state word.
 * @param controllable - Whether the service still accepts input for the run.
 * @returns The pause, its capture and `isResumable` (controllable, paused at a declared stop and reading `paused`).
 * @example currentNodePause(view, 'paused', true).isResumable // => true
 */
export function currentNodePause(
  view: { pause?: NodeServerPause; captures: NodeServerCapture[] } | undefined,
  state: string,
  controllable: boolean,
) {
  const pause = view?.pause
  const capture = pause ? view?.captures[pause.captureIndex] : undefined
  return {
    pause,
    capture,
    isResumable: Boolean(controllable && pause && state === 'paused'),
  }
}
