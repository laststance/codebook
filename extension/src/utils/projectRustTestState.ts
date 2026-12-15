import type {
  RustTestCapture,
  RustTestState,
  RustTestView,
} from '../rustTestRuntimeTypes'

import { projectPauseControl } from './projectNodePause'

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
  /** Whether the service holds an error of the run (a refused start, the run's own failure, its deadline), also one that came before the run existed. */
  hasError: boolean
  /** Replaces the private roots of a text the debugger gave (the paused function, a held pause's reason); captured values and the output tail arrive with their roots already hidden by the run, and are quoted as kept. */
  sanitize: (text: string) => string
}

/** The state words of a `rust-test` run in the run resource: the run's own, and `stopping` while the service releases it. */
type RustTestStateWord = RustTestState | 'stopping'

/**
 * Says the run's state word: what the run's view reports, except that a released run reads `ended` (the test exited by itself), `failed` (the run's own failure) or `stopped`, and a run being released reads `stopping`.
 * @param view - The run's view; `undefined` before the run exists, which reads `preparing`.
 * @param stopped - Whether the run was released.
 * @param ending - Whether the release is in flight, failed or caused by the run's own failure.
 * @param hasError - Whether the service holds an error of the run.
 * @returns The state word.
 * @example rustTestStateWord({ state: 'paused' }, false, false, false) // => 'paused'
 */
function rustTestStateWord(
  view: Pick<RustTestView, 'state' | 'runFailure' | 'verdict'> | undefined,
  stopped: boolean,
  ending: boolean,
  hasError: boolean,
): RustTestStateWord {
  if (stopped) return releasedRustTestStateWord(view, hasError)
  if (ending || view?.runFailure) return 'stopping'
  return view?.state ?? 'preparing'
}

/**
 * Says the state word of a released run by why it ended: the test's verdict before the run's own failure.
 * Called by {@link rustTestStateWord} for a released run.
 * @param view - The run's view; `undefined` for a run released before it existed.
 * @param hasError - Whether the service holds an error of the run, which a run refused before it existed has without a view.
 * @returns `ended` once the test exited with a verdict, `failed` for the run's own failure or an error of the service, else `stopped`.
 * @example
 * releasedRustTestStateWord({ verdict: { outcome: 'passed', exitCode: 0, passed: 1, failed: 0, ignored: 0, ranCount: 1 } }, false) // => 'ended'
 * releasedRustTestStateWord(undefined, true) // => 'failed'
 */
function releasedRustTestStateWord(
  view: Pick<RustTestView, 'runFailure' | 'verdict'> | undefined,
  hasError: boolean,
): 'ended' | 'failed' | 'stopped' {
  if (view?.verdict) return 'ended'
  return view?.runFailure || hasError ? 'failed' : 'stopped'
}

/**
 * Lists the declared stops a test that exited by itself never reached, so a stop on a line the test never executes reads as such without comparing two lists.
 * Called by {@link projectRustTestState} for the `rustTest` block.
 * @param view - The run's view.
 * @returns
 * - Once the test exited (the view has a verdict): `stopsNotReached`, the zero-based indices of the declared stops not in `stopsReached`, in declared order
 * - Before: no field
 * @example stopsNotReachedOf({ stops: [stop0, stop1], stopsReached: [0], verdict }) // => { stopsNotReached: [1] }
 */
function stopsNotReachedOf(
  view: Pick<RustTestView, 'stops' | 'stopsReached' | 'verdict'>,
): { stopsNotReached?: number[] } {
  if (!view.verdict) return {}
  const reached = new Set(view.stopsReached)
  return {
    stopsNotReached: view.stops
      .map((stop) => stop.index)
      .filter((index) => !reached.has(index)),
  }
}

/**
 * Gives the cleanup fields of the `rustTest` block once the run ended: whether cleanup is confirmed, and the test binary whose exit the debugger did not confirm, its private roots hidden (the test binary's path names the workspace).
 * Called by {@link projectRustTestState}.
 * @param view - The run's view.
 * @param sanitize - Replaces the private roots of a text.
 * @returns `cleanupConfirmed` when the view has it, and `cleanupUnconfirmable` when it names the test binary.
 * @example cleanupFieldsOf({ cleanupConfirmed: false, cleanupUnconfirmable: ['… look for /Users/ada/repo/target/debug/deps/t'] }, sanitize) // => { cleanupConfirmed: false, cleanupUnconfirmable: ['… look for <workspace>/target/debug/deps/t'] }
 */
function cleanupFieldsOf(
  view: Pick<RustTestView, 'cleanupConfirmed' | 'cleanupUnconfirmable'>,
  sanitize: (text: string) => string,
): { cleanupConfirmed?: boolean; cleanupUnconfirmable?: string[] } {
  return {
    ...(view.cleanupConfirmed === undefined
      ? {}
      : { cleanupConfirmed: view.cleanupConfirmed }),
    ...(view.cleanupUnconfirmable
      ? {
          cleanupUnconfirmable: view.cleanupUnconfirmable.map((sentence) =>
            sanitize(sentence),
          ),
        }
      : {}),
  }
}

/**
 * Gives the unavailable fields of one capture as the run resource shows them: the required inspections not read and, when the debugger did not answer a read of the stop's variables in time, the sentence that says so (a fixed sentence of Codebook, quoted as kept).
 * Called by {@link projectRustTestState} for the current pause and for each capture.
 * @param capture - A capture of the run.
 * @returns `unavailable`, and `unavailableReason` only when the capture has one.
 * @example unavailableFieldsOf({ unavailableFacts: ['value:typo'], unavailableReason: 'The debugger did not answer …' }) // => { unavailable: ['value:typo'], unavailableReason: 'The debugger did not answer …' }
 */
function unavailableFieldsOf(
  capture: Pick<RustTestCapture, 'unavailableFacts' | 'unavailableReason'>,
): { unavailable: string[]; unavailableReason?: string } {
  return {
    unavailable: capture.unavailableFacts,
    ...(capture.unavailableReason === undefined
      ? {}
      : { unavailableReason: capture.unavailableReason }),
  }
}

/**
 * Projects a `rust-test` run into the fields the run resource and `codebook_status` show: the state, the next actions, the server participant with the continuation arguments of a pause at a declared stop, and the `rustTest` block with the Cargo target, the stops, the pause with its values, the verdict and the output tail.
 * Called by {@link StudyService.state} for a run of the `rust-test` profile.
 * @param input - The service's record of the run ({@link RustTestProjectionInput}).
 * @returns
 * - `state`: the run's state word
 * - `nextActions`: `continue-server` while paused at a declared stop, `stop` until the run is released
 * - `participant`: the participant the continuation names; `continueArguments` only while paused at a declared stop and controllable
 * - `rustTest`: the block described above, with `stopsNotReached` once the test exited by itself; `undefined` before the run exists
 * @example
 * projectRustTestState({ ...input, view: pausedView }).participant.continueArguments?.generation // => 3
 */
export function projectRustTestState(input: RustTestProjectionInput) {
  const { view } = input
  const state = rustTestStateWord(
    view,
    input.stopped,
    input.ending,
    input.hasError,
  )
  const pause = state === 'paused' ? view?.pause : undefined
  const capture = pause ? view?.captures[pause.captureIndex] : undefined
  const isResumable = input.controllable && pause !== undefined
  // A pause the learner holds reads paused too, with nothing to continue.
  const { continueArguments, nextActions, participant } = projectPauseControl(
    input,
    pause,
    Boolean(pause || view?.heldPause),
    isResumable,
  )
  return {
    state,
    nextActions,
    participant,
    rustTest: view && {
      state,
      ...(view.packageName ? { packageName: view.packageName } : {}),
      ...(view.target ? { target: view.target } : {}),
      testFile: view.testFile,
      testName: view.testName,
      prettyPrintersLoaded: view.prettyPrintersLoaded,
      stops: view.stops,
      stopsReached: view.stopsReached,
      ...stopsNotReachedOf(view),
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
              // A value is quoted as the run kept it: a cause's rewording would turn a line break into a space or collapse repeated spaces.
              facts: capture.facts,
              ...unavailableFieldsOf(capture),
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
        ...unavailableFieldsOf(reached),
      })),
      verdict: view.verdict,
      // Quoted as the test wrote it: the run already masked its secrets and hid its private roots, and a cause's rewording (a dropped `Error: `, collapsed spaces) would change what the chat quotes.
      outputTail: view.outputTail,
      outputTruncated: view.outputTruncated,
      ...cleanupFieldsOf(view, input.sanitize),
    },
  }
}
