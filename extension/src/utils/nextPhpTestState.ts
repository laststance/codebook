import type { PhpTestView } from '../phpTestRuntimeTypes'

import { nextRustBinState } from './nextRustBinState'

/**
 * Says what a continued `php-test` run reached, by the rules of every confirmed run under a debugger of Codebook's; its natural end is PHPUnit's exit.
 * Called by `StudyService` at every turn of a `codebook_continue` with `answer: "next"`.
 * @param view - The run's view, if there is one.
 * @param generationBefore - The pause generation when the call began.
 * @param endings - Whether the run failed or ended in the service's record.
 * @returns What ended the wait, or `undefined` while the test runs.
 * @example nextPhpTestState({ ...view, result }, 1, { failed: false, ended: false }) // => 'ended'
 */
export function nextPhpTestState(
  view: PhpTestView | undefined,
  generationBefore: number,
  endings: { failed: boolean; ended: boolean },
): ReturnType<typeof nextRustBinState> {
  return nextRustBinState(
    view && { ...view, outcome: view.result },
    generationBefore,
    endings,
  )
}
