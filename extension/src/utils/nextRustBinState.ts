import type { RustBinView } from '../rustBinRuntimeTypes'

/** What ended the wait of a `rust-bin` `codebook_continue`. */
type NextRustBinState =
  'paused' | 'ended' | 'learner-paused' | 'stopped' | 'failure'

/**
 * Determines what a `rust-bin` run reached after a continuation was accepted.
 *
 * Why it exists: mirrors `nextRustTestState` using the binary's natural DAP `exited` outcome (`view.outcome`) rather than a libtest verdict.
 * Called by `StudyService.continueToNextState` for `rust-bin` runs.
 *
 * @param view - Current run view, or `undefined` when absent.
 * @param generationBefore - Run-wide pause generation before continuing.
 * @param endings - Service-level failure or release flags.
 * @returns The settled transition kind, or `undefined` while still running.
 * @example nextRustBinState({ ...view, outcome: { exitCode: 0 } }, 1, { failed: false, ended: false }) // => 'ended'
 */
export function nextRustBinState(
  view:
    | Pick<RustBinView, 'state' | 'pauseGeneration' | 'outcome' | 'heldPause'>
    | undefined,
  generationBefore: number,
  endings: { failed: boolean; ended: boolean },
): NextRustBinState | undefined {
  if (endings.failed) return 'failure'
  if (!view) return endings.ended ? 'stopped' : undefined
  if (view.outcome) return 'ended'
  if (endings.ended || view.state === 'stopped') return 'stopped'
  return settledPauseState(view, generationBefore)
}

/** Classifies a paused or learner-held `rust-bin` view once terminal checks passed. */
function settledPauseState(
  view: Pick<RustBinView, 'state' | 'pauseGeneration' | 'heldPause'>,
  generationBefore: number,
): 'learner-paused' | 'paused' | undefined {
  if (view.heldPause) return 'learner-paused'
  return view.state === 'paused' && view.pauseGeneration > generationBefore
    ? 'paused'
    : undefined
}
