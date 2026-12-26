import type { BashScriptView } from '../bashScriptRuntimeTypes'

import { nextRustBinState } from './nextRustBinState'

/**
 * Says what a continued `bash-script` run reached, by the rules of every confirmed run under a debugger of Codebook's; its natural end is the script's exit.
 * Called by `StudyService` at every turn of a `codebook_continue` with `answer: "next"`.
 * @param view - The run's view, if there is one.
 * @param generationBefore - The pause generation when the call began.
 * @param endings - Whether the run failed or ended in the service's record.
 * @returns What ended the wait, or `undefined` while the script runs.
 * @example nextBashScriptState({ ...view, result }, 1, { failed: false, ended: false }) // => 'ended'
 */
export function nextBashScriptState(
  view: BashScriptView | undefined,
  generationBefore: number,
  endings: { failed: boolean; ended: boolean },
): ReturnType<typeof nextRustBinState> {
  return nextRustBinState(
    view && { ...view, outcome: view.result },
    generationBefore,
    endings,
  )
}
