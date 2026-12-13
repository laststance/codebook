import type { RustTestState, RustTestView } from '../rustTestRuntimeTypes'

import type { RustLibtestVerdict } from './parseRustTestOutput'

/** What the Save item says of each state that needs no detail of the run; a pause at a declared stop and an ended run are worded from the view. */
const RUST_TEST_STATE_WORDS: Record<Exclude<RustTestState, 'ended'>, string> = {
  preparing: 'Rust test starting',
  building: 'Building the Rust test…',
  running: 'Rust test running',
  // A pause with no declared stop is one Codebook did not cause.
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
 * Words where a Rust test run stands for the status bar item: starting, building, running, paused at a stop or by the learner, libtest's outcome once the test exited, stopped, or the run's own failure with its code.
 * Called by the Study workspace when it draws a Rust test run's Save item, beside the learning replay's state {@link RustTestLearningSave} gives.
 * @param view - The run's view.
 * @returns A short state phrase.
 * @example
 * describeRustTestViewStatus({ state: 'paused', pause: { stopIndex: 0, … }, stops: [stop, stop], … }) // => 'Paused at stop 1 of 2'
 * describeRustTestViewStatus({ state: 'failed', runFailure: { code: 'RUST_TEST_FAILED', … }, … }) // => 'Failed: RUST_TEST_FAILED'
 */
export function describeRustTestViewStatus(
  view: Pick<
    RustTestView,
    'state' | 'pause' | 'stops' | 'verdict' | 'runFailure'
  >,
): string {
  if (view.runFailure) return `Failed: ${view.runFailure.code}`
  if (view.state === 'paused' && view.pause)
    return `Paused at stop ${view.pause.stopIndex + 1} of ${view.stops.length}`
  if (view.state === 'ended')
    return view.verdict
      ? RUST_TEST_VERDICT_WORDS[view.verdict.outcome]
      : 'Rust test ended'
  return RUST_TEST_STATE_WORDS[view.state]
}
