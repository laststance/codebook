import type { SwiftTestState, SwiftTestView } from '../swiftTestRuntimeTypes'

import { describeRustCommonViewStatus } from './rustProjectionShared'

/** What the status item says in each state but `ended`. */
const SWIFT_TEST_STATE_WORDS: Record<
  Exclude<SwiftTestState, 'ended'>,
  string
> = {
  preparing: 'Swift test starting',
  confirming: 'Waiting for confirmation',
  building: 'Building the Swift test…',
  running: 'Swift tests running',
  paused: 'Paused by you in the debugger',
  'learner-paused': 'Paused by you in the debugger',
  stopped: 'Stopped',
  failed: 'Failed',
}

/**
 * Words a live `swift-test` run for the status item beside **Save learning replay**.
 * Called by `StudyWorkspace`.
 * @param view - The run's view.
 * @returns A short phrase.
 * @example describeSwiftTestViewStatus({ state: 'paused', pause: { stopIndex: 0 }, stops: [stop] }) // => 'Paused at stop 1 of 1'
 */
export function describeSwiftTestViewStatus(
  view: Pick<
    SwiftTestView,
    'state' | 'pause' | 'stops' | 'result' | 'runFailure'
  >,
): string {
  return describeRustCommonViewStatus(view, SWIFT_TEST_STATE_WORDS, () => {
    const { exitCode = null, testReached = false } = view.result ?? {}
    if (!testReached) return 'Ended without reaching the test'
    return exitCode === null
      ? 'Test program ended'
      : `Test program exited with code ${exitCode}`
  })
}
