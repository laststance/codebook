import type { RustTestState, RustTestView } from '../rustTestRuntimeTypes'

import type { RustLibtestVerdict } from './parseRustTestOutput'
import { describeRustCommonViewStatus } from './rustProjectionShared'

/** What the Save item says of each state that needs no detail of the run; a pause at a declared stop and an ended run are worded from the view. */
const RUST_TEST_STATE_WORDS: Record<Exclude<RustTestState, 'ended'>, string> = {
  preparing: 'Rust test starting',
  building: 'Building the Rust test…',
  running: 'Rust test running',
  paused: 'Paused by you in the debugger',
  'learner-paused': 'Paused by you in the debugger',
  stopped: 'Stopped',
  failed: 'Failed',
}

/** What the Save item says of an ended run, by libtest's outcome. */
const RUST_TEST_VERDICT_WORDS: Record<RustLibtestVerdict['outcome'], string> = {
  passed: 'Test passed',
  failed: 'Test failed',
  ignored: 'Test ignored',
  unverified: 'Result unverified',
}

/**
 * Words where a Rust test run stands for the status bar item.
 * Called by the Study workspace when it draws a Rust test run's Save item.
 *
 * @param view - The run's view.
 * @returns A short state phrase.
 * @example describeRustTestViewStatus({ state: 'paused', pause: { stopIndex: 0 }, stops: [s1, s2] }) // => 'Paused at stop 1 of 2'
 */
export function describeRustTestViewStatus(
  view: Pick<
    RustTestView,
    'state' | 'pause' | 'stops' | 'verdict' | 'runFailure' | 'buildState'
  >,
): string {
  return describeRustCommonViewStatus(view, RUST_TEST_STATE_WORDS, () =>
    view.verdict
      ? RUST_TEST_VERDICT_WORDS[view.verdict.outcome]
      : 'Rust test ended',
  )
}
