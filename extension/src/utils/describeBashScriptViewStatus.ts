import type { BashScriptState, BashScriptView } from '../bashScriptRuntimeTypes'

import { describeObservedExitCode } from './describeObservedExitCode'
import { describeRustCommonViewStatus } from './rustProjectionShared'

/** What the status item says in each state but `ended`. */
const BASH_SCRIPT_STATE_WORDS: Record<
  Exclude<BashScriptState, 'ended'>,
  string
> = {
  preparing: 'Bash script starting',
  confirming: 'Waiting for confirmation',
  running: 'Bash script running',
  paused: 'Paused by you in the debugger',
  'learner-paused': 'Paused by you in the debugger',
  stopped: 'Stopped',
  failed: 'Failed',
}

/**
 * Words a live `bash-script` run for the status item beside **Save learning replay**.
 * Called by `StudyWorkspace`.
 * @param view - The run's view.
 * @returns A short phrase.
 * @example describeBashScriptViewStatus({ state: 'paused', pause: { stopIndex: 0 }, stops: [stop] }) // => 'Paused at stop 1 of 1'
 */
export function describeBashScriptViewStatus(
  view: Pick<
    BashScriptView,
    'state' | 'pause' | 'stops' | 'result' | 'runFailure'
  >,
): string {
  return describeRustCommonViewStatus(view, BASH_SCRIPT_STATE_WORDS, () =>
    view.result
      ? `Ended with ${describeObservedExitCode(view.result)}`
      : 'Script ended',
  )
}
