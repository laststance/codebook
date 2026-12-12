import type { RustTestState, RustTestView } from '../rustTestRuntimeTypes'

import { nodeContinueArguments } from './projectNodePause'

/** What {@link projectRustTestState} reads of the service's record of the run. */
type RustTestProjectionInput = {
  instanceId: string
  runId: string
  /** The run's view; `undefined` before the environment created the run. */
  view: RustTestView | undefined
  /** The article node's item id, once the preparation pinned it. */
  itemId: string | undefined
  /** Whether the service still accepts input for the run: not stopping, not failed, not past its deadline. */
  controllable: boolean
  stopped: boolean
  /** Whether a stop is in flight, or failed and awaits its retry, or the run has an error and is being released. */
  ending: boolean
  /** Replaces the private roots of a text the debugger or the test wrote. */
  sanitize: (text: string) => string
}

/** The state words of a `rust-test` run in the run resource: the run's own, and `stopping` while the service releases it. */
type RustTestStateWord = RustTestState | 'stopping'

/**
 * Says the run's state word: what the run's view reports, except that a released run reads `ended` (the test exited by itself), `failed` (the run's own failure) or `stopped`, and a run being released reads `stopping`.
 * @param view - The run's view; `undefined` before the run exists, which reads `preparing`.
 * @param stopped - Whether the run was released.
 * @param ending - Whether the release is in flight, failed or caused by the run's own failure.
 * @returns The state word.
 * @example rustTestStateWord({ state: 'paused' }, false, false) // => 'paused'
 */
function rustTestStateWord(
  view: Pick<RustTestView, 'state' | 'runFailure' | 'verdict'> | undefined,
  stopped: boolean,
  ending: boolean,
): RustTestStateWord {
  if (stopped) {
    if (view?.verdict) return 'ended'
    return view?.runFailure ? 'failed' : 'stopped'
  }
  if (ending || view?.runFailure) return 'stopping'
  return view?.state ?? 'preparing'
}

/**
 * Projects a `rust-test` run into the fields the run resource and `codebook_status` show: the state, the next actions, the server participant with the continuation arguments of a pause at a declared stop, and the `rustTest` block with the Cargo target, the stops, the pause with its values, the verdict and the output tail.
 * Called by {@link StudyService.state} for a run of the `rust-test` profile.
 * @param input - The service's record of the run ({@link RustTestProjectionInput}).
 * @returns
 * - `state`: the run's state word
 * - `nextActions`: `continue-server` while paused at a declared stop, `stop` until the run is released
 * - `participant`: the participant the continuation names; `continueArguments` only while paused at a declared stop and controllable
 * - `rustTest`: the block described above; `undefined` before the run exists
 * @example
 * projectRustTestState({ ...input, view: pausedView }).participant.continueArguments?.generation // => 3
 */
export function projectRustTestState(input: RustTestProjectionInput) {
  const { view } = input
  const state = rustTestStateWord(view, input.stopped, input.ending)
  const pause = state === 'paused' ? view?.pause : undefined
  const capture = pause ? view?.captures[pause.captureIndex] : undefined
  const isResumable = input.controllable && pause !== undefined
  const continueArguments = nodeContinueArguments(input, pause, isResumable)
  return {
    state,
    nextActions: [
      isResumable ? 'continue-server' : undefined,
      !input.stopped ? 'stop' : undefined,
    ].filter((action) => action !== undefined),
    participant: {
      snapshotUri: undefined,
      sourceUri: undefined,
      itemId: input.itemId,
      actionId: undefined,
      phase:
        pause || view?.heldPause ? ('paused' as const) : ('running' as const),
      resumable: isResumable,
      continueArguments,
    },
    rustTest: view && {
      state,
      ...(view.packageName ? { packageName: view.packageName } : {}),
      ...(view.target ? { target: view.target } : {}),
      testFile: view.testFile,
      testName: view.testName,
      prettyPrintersLoaded: view.prettyPrintersLoaded,
      stops: view.stops,
      stopsReached: view.stopsReached,
      pauseGeneration: view.pauseGeneration,
      pause:
        pause && capture
          ? {
              stopIndex: pause.stopIndex,
              sessionId: pause.sessionId,
              threadId: pause.threadId,
              generation: pause.generation,
              path: capture.source.path,
              line: capture.source.line,
              column: capture.source.column,
              sourceHash: capture.source.hash,
              function: input.sanitize(capture.frame.name),
              facts: capture.facts,
              unavailable: capture.unavailableFacts,
              capturedAtMs: capture.capturedAtMs,
            }
          : undefined,
      heldPause: view.heldPause && {
        reason: input.sanitize(view.heldPause.reason),
      },
      continueArguments,
      // Every stop reached so far with its values, so the chat can relate an earlier stop to the current one.
      captures: view.captures.map((reached) => ({
        stopIndex: reached.stopIndex,
        path: reached.source.path,
        line: reached.source.line,
        function: input.sanitize(reached.frame.name),
        facts: reached.facts,
        unavailable: reached.unavailableFacts,
      })),
      verdict: view.verdict,
      outputTail: view.outputTail.map((line) => input.sanitize(line)),
      outputTruncated: view.outputTruncated,
      ...(view.cleanupConfirmed === undefined
        ? {}
        : { cleanupConfirmed: view.cleanupConfirmed }),
    },
  }
}
