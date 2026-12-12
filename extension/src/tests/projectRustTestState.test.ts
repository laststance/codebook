import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import type { RustTestView } from '../rustTestRuntimeTypes'
import { projectRustTestState } from '../utils/projectRustTestState'

/** A view of a run paused at its first declared stop with one captured value. */
function pausedView(): RustTestView {
  return {
    state: 'paused',
    testFile: 'src/lib.rs',
    testName: 'tests::closest_match_finds_typo',
    prettyPrintersLoaded: true,
    stops: [{ index: 0, path: 'src/lib.rs', line: 3 }],
    stopsReached: [0],
    pauseGeneration: 1,
    pause: {
      sessionId: 'rust-session',
      threadId: 7,
      generation: 1,
      stopIndex: 0,
      captureIndex: 0,
    },
    captures: [
      {
        stopIndex: 0,
        source: {
          path: 'src/lib.rs',
          hash: 'a'.repeat(64),
          line: 3,
          column: 5,
        },
        frame: { name: '/Users/ada/repo::closest_match', line: 3, column: 5 },
        facts: [{ path: 'distance', mode: 'value', display: '3' }],
        unavailableFacts: [],
        capturedAtMs: 10,
      },
    ],
    outputTail: ['running 1 test from /Users/ada/repo'],
    outputTruncated: false,
  }
}

/** The service's record of the run, controllable and live, hiding `/Users/ada/repo`. */
function inputOf(
  view: RustTestView | undefined,
  fields: Partial<Parameters<typeof projectRustTestState>[0]> = {},
) {
  return {
    instanceId: 'instance',
    runId: 'run',
    view,
    itemId: 'repository/crate/closest-match',
    controllable: true,
    stopped: false,
    ending: false,
    sanitize: (text: string) =>
      text.replaceAll('/Users/ada/repo', '<workspace>'),
    ...fields,
  }
}

// protects=a run paused at a declared stop offers its continuation only while the service still accepts input; fails_when=continueArguments appear for a run that is ending or past its deadline; no_claim=the service's own refusals
test('a paused Rust test offers its continuation only while it is controllable', () => {
  // Act
  const controllable = projectRustTestState(inputOf(pausedView()))
  const uncontrollable = projectRustTestState(
    inputOf(pausedView(), { controllable: false }),
  )

  // Assert
  assert.deepEqual(controllable.nextActions, ['continue-server', 'stop'])
  assert.equal(controllable.participant.continueArguments?.generation, 1)
  assert.equal(controllable.rustTest?.pause?.sessionId, 'rust-session')
  assert.deepEqual(uncontrollable.nextActions, ['stop'])
  assert.equal(uncontrollable.participant.continueArguments, undefined)
  assert.equal(uncontrollable.rustTest?.continueArguments, undefined)
})

// protects=the paused function's name and the output the test wrote reach the resource with the private roots hidden; fails_when=a workspace path reaches the pause or the output tail; no_claim=the sanitizer itself
test('a Rust test projection hides private roots in the paused function and the output', () => {
  // Act
  const projected = projectRustTestState(inputOf(pausedView()))

  // Assert
  assert.equal(
    projected.rustTest?.pause?.function,
    '<workspace>::closest_match',
  )
  assert.deepEqual(projected.rustTest?.outputTail, [
    'running 1 test from <workspace>',
  ])
})

// protects=a released run reads ended after the test's own exit, failed after the run's own failure and stopped otherwise, and a run being released reads stopping; fails_when=any of the four reads another word; no_claim=the service's release itself
test('a Rust test projection reads ended, failed, stopped or stopping by how the run ends', () => {
  // Arrange
  const exited: RustTestView = {
    ...pausedView(),
    state: 'ended',
    pause: undefined,
    verdict: {
      outcome: 'passed',
      exitCode: 0,
      passed: 1,
      failed: 0,
      ignored: 0,
      ranCount: 1,
    },
  }
  const failed: RustTestView = {
    ...pausedView(),
    state: 'failed',
    pause: undefined,
    runFailure: new StudyError('RUST_TEST_FAILED', 'lldb-dap stopped.'),
  }

  // Act
  const words = [
    projectRustTestState(inputOf(exited, { stopped: true })).state,
    projectRustTestState(inputOf(failed, { stopped: true })).state,
    projectRustTestState(inputOf(pausedView(), { stopped: true })).state,
    projectRustTestState(inputOf(pausedView(), { ending: true })).state,
    projectRustTestState(inputOf(undefined)).state,
  ]

  // Assert
  assert.deepEqual(words, [
    'ended',
    'failed',
    'stopped',
    'stopping',
    'preparing',
  ])
})
