import assert from 'node:assert/strict'
import { test } from 'node:test'

import { nextRustTestState } from '../utils/nextRustTestState'

type View = NonNullable<Parameters<typeof nextRustTestState>[0]>

/** A running view that has not paused, exited or been held. */
const running = (fields: Partial<View> = {}): View => ({
  state: 'running',
  pauseGeneration: 2,
  ...fields,
})

const calm = { failed: false, ended: false }

const failingVerdict: NonNullable<View['verdict']> = {
  outcome: 'failed',
  exitCode: 101,
  passed: 0,
  failed: 1,
  ignored: 0,
  ranCount: 1,
}

// protects=a run failure is named before anything else the view shows, an exit included; fails_when=a failure that also exited reads ended; no_claim=the wait loop that calls it
test('a Rust test continuation reports failure before its exit', () => {
  // Act
  const next = nextRustTestState(running({ verdict: failingVerdict }), 2, {
    failed: true,
    ended: true,
  })

  // Assert
  assert.equal(next, 'failure')
})

// protects=the test's own exit, a failing test included, reads ended even while the run is then released; fails_when=a failing verdict or a later stop hides the exit; no_claim=the verdict's parsing
test('a Rust test that exited reads ended, a failing test and a later stop included', () => {
  // Act
  const exitedAlone = nextRustTestState(
    running({ state: 'ended', verdict: failingVerdict }),
    2,
    calm,
  )
  const exitedThenStopped = nextRustTestState(
    running({ state: 'ended', verdict: failingVerdict }),
    2,
    { failed: false, ended: true },
  )

  // Assert
  assert.equal(exitedAlone, 'ended')
  assert.equal(exitedThenStopped, 'ended')
})

// protects=a release before the test exited reads stopped, whether the service is releasing it or the run already reads stopped; fails_when=either reads undefined and the wait runs on; no_claim=none beyond protects
test('a Rust test released before it exited reads stopped', () => {
  // Act
  const releasing = nextRustTestState(running(), 2, {
    failed: false,
    ended: true,
  })
  const stoppedView = nextRustTestState(running({ state: 'stopped' }), 2, calm)

  // Assert
  assert.equal(releasing, 'stopped')
  assert.equal(stoppedView, 'stopped')
})

// protects=a pause the learner holds reads learner-paused, and only a pause with a newer generation reads paused, so the pause being continued is never taken for the next; fails_when=the continued pause ends the wait or the learner's hold reads paused; no_claim=none beyond protects
test('a Rust test reads learner-paused for a held pause and paused only for a newer generation', () => {
  // Act
  const held = nextRustTestState(
    running({
      state: 'learner-paused',
      pauseGeneration: 3,
      heldPause: { reason: 'step' },
    }),
    2,
    calm,
  )
  const samePause = nextRustTestState(running({ state: 'paused' }), 2, calm)
  const nextPause = nextRustTestState(
    running({ state: 'paused', pauseGeneration: 3 }),
    2,
    calm,
  )
  const stillRunning = nextRustTestState(running(), 2, calm)
  const noRun = nextRustTestState(undefined, 2, calm)

  // Assert
  assert.equal(held, 'learner-paused')
  assert.equal(samePause, undefined)
  assert.equal(nextPause, 'paused')
  assert.equal(stillRunning, undefined)
  assert.equal(noRun, undefined)
})
