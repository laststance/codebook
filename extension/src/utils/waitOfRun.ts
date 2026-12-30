import { VITE_SETUP_STEPS, WINDOW_AWAITED_MESSAGE } from '../constants'
import type { ConfiguredRuntimeView, PreparationWait } from '../runtime'

import { describePreparationStep } from './describePreparationStep'

/** What a run waits for while the editor asks the learner whether its start may go on. */
const ASKS_LEARNER =
  'The editor asks whether this run may start; it goes on after the answer.'

/**
 * Tells what a browser run waits for on its way to its entry page, and since when.
 *
 * Why it exists: a start takes from seconds to minutes. The Application view shows this in place of the picture that is not there yet, and the run resource gives the chat the same words, so that it tells the learner instead of trying again.
 * Called by {@link StudyService} for the run resource, and by {@link StudyMessages} for the view.
 * @param createdAtMs - When the run was started (epoch milliseconds).
 * @param isPreparing - Whether the run still prepares.
 * @param runtime - The run's view; absent until its declaration was read.
 * @returns The sentence and the moment its seconds count from; `undefined` for a run that waits for nothing of this kind.
 * @example waitOfRun(createdAtMs, true, undefined) // => { text: 'Codebook is checking the project.', startedAtMs: createdAtMs }
 */
export function waitOfRun(
  createdAtMs: number,
  isPreparing: boolean,
  runtime: ConfiguredRuntimeView | undefined,
): PreparationWait | undefined {
  if (runtime === undefined)
    return isPreparing
      ? {
          text: describePreparationStep(
            VITE_SETUP_STEPS.validatingProject,
            '/',
          ),
          startedAtMs: createdAtMs,
        }
      : undefined
  const wait = runtime.preparationWait
  const words = specialWaitOf(runtime)
  return wait && words !== undefined ? { ...wait, text: words } : wait
}

/** Words the waits that are not the server's or Codebook's own work: the learner's answer, a library's build and the editor window. Called by {@link waitOfRun}. */
function specialWaitOf({
  library,
  libraryPhase,
  laravel,
  awaitsWindow,
}: ConfiguredRuntimeView): string | undefined {
  if (libraryPhase === 'confirming' || laravel?.state === 'confirming')
    return ASKS_LEARNER
  if (libraryPhase === 'building' && library)
    return `Building ${library.package} for the Example…`
  return awaitsWindow ? WINDOW_AWAITED_MESSAGE : undefined
}
