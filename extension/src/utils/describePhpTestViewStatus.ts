import type { PhpTestState, PhpTestView } from '../phpTestRuntimeTypes'

import { describeObservedExitCode } from './describeObservedExitCode'
import { describeRustCommonViewStatus } from './rustProjectionShared'

/** What the status item says in each state but `ended`. */
const PHP_TEST_STATE_WORDS: Record<Exclude<PhpTestState, 'ended'>, string> = {
  preparing: 'PHP test starting',
  confirming: 'Waiting for confirmation',
  running: 'PHP test running',
  paused: 'Paused by you in the debugger',
  'learner-paused': 'Paused by you in the debugger',
  stopped: 'Stopped',
  failed: 'Failed',
}

/**
 * Words a live `php-test` run for the status item beside **Save learning replay**.
 * Called by `StudyWorkspace`.
 * @param view - The run's view.
 * @returns A short phrase.
 * @example describePhpTestViewStatus({ state: 'paused', pause: { stopIndex: 0 }, stops: [stop] }) // => 'Paused at stop 1 of 1'
 */
export function describePhpTestViewStatus(
  view: Pick<
    PhpTestView,
    'state' | 'pause' | 'stops' | 'result' | 'runFailure'
  >,
): string {
  const { result } = view
  return describeRustCommonViewStatus(view, PHP_TEST_STATE_WORDS, () =>
    result
      ? `Ended with ${describeObservedExitCode(result)}`
      : 'The test ended',
  )
}
