import type { RustTestView } from '../rustTestRuntimeTypes'

/** What ended the wait of a rust-test `codebook_continue`. */
type NextRustTestState =
  'paused' | 'ended' | 'learner-paused' | 'stopped' | 'failure'

/**
 * Names what the Rust test did after a continuation was accepted, read at every turn of the wait of {@link StudyService.continueToNextState} for a rust-test run.
 * @param view - The run's view at this turn; `undefined` for a run that has none.
 * @param generationBefore - The run-wide pause generation when the call began, so the pause being continued is not taken for the next one.
 * @param endings - Whether the run failed (its error, a run failure of the view, or its deadline) or is being released or was (a stop, a stopped run, a shutting-down service).
 * @returns
 * - `'failure'` once the run failed, before any other word
 * - `'ended'` once the test process exited by itself (its libtest `verdict` is set), whatever the test reported; the run stays until `codebook_stop`
 * - `'stopped'` once the run is being released or was, before the test exited
 * - `'paused'` once the test paused at a declared stop with a pause generation newer than `generationBefore`
 * - `'learner-paused'` while the learner holds a pause
 * - `undefined` while the test is still on its way
 * @example
 * nextRustTestState({ ...view, verdict: { outcome: 'failed', exitCode: 101 } }, 2, { failed: false, ended: false }) // => 'ended'
 */
export function nextRustTestState(
  view:
    | Pick<RustTestView, 'state' | 'pauseGeneration' | 'verdict' | 'heldPause'>
    | undefined,
  generationBefore: number,
  endings: { failed: boolean; ended: boolean },
): NextRustTestState | undefined {
  if (endings.failed) return 'failure'
  // The test's own exit is an observed end, a failing test included.
  if (view?.verdict) return 'ended'
  if (endings.ended || view?.state === 'stopped') return 'stopped'
  if (view?.heldPause) return 'learner-paused'
  if (view?.state === 'paused' && view.pauseGeneration > generationBefore)
    return 'paused'
  return undefined
}
