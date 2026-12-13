import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import type { RustTestView } from '../rustTestRuntimeTypes'
import type { NodeTestFact } from '../utils/inspectNodeTestVariables'
import { projectRustTestState } from '../utils/projectRustTestState'

/** A view of a run paused at its first declared stop with one captured value (or the given facts). */
function pausedView(
  facts: NodeTestFact[] = [{ path: 'distance', mode: 'value', display: '3' }],
): RustTestView {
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
        facts,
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
    hasError: false,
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

// protects=the paused function's name reaches the resource with the private roots hidden; fails_when=a workspace path reaches the pause; no_claim=the sanitizer itself, and the output tail, whose roots the run hides (rustTestOutputMasking tests)
test('a Rust test projection hides private roots in the paused function', () => {
  // Act
  const projected = projectRustTestState(inputOf(pausedView()))

  // Assert
  assert.equal(
    projected.rustTest?.pause?.function,
    '<workspace>::closest_match',
  )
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

// protects=a run refused before its run existed (an unready toolchain, a refused source) reads failed once released, since nobody stopped it; a run released before it existed without an error reads stopped; fails_when=the refused run reads stopped; no_claim=the service's wiring of the error (the service tests)
test('a Rust test released before its run existed reads failed with an error and stopped without one', () => {
  // Act
  const refused = projectRustTestState(
    inputOf(undefined, { stopped: true, hasError: true }),
  )
  const stoppedEarly = projectRustTestState(
    inputOf(undefined, { stopped: true, hasError: false }),
  )

  // Assert
  assert.equal(refused.state, 'failed')
  assert.equal(refused.rustTest, undefined)
  assert.equal(stoppedEarly.state, 'stopped')
})

// protects=a captured value reaches the current pause and every capture of the run resource exactly as the run kept it (its roots already hidden by the run, its line breaks written as Rust escapes them): no space collapsed, no escape rewritten; fails_when=the projection passes each display through the service's cause sanitizer, which collapses repeated spaces; no_claim=the run's root hiding and the inspector's escaping (rustTestOutputMasking tests)
test('a Rust test projection quotes captured values as the run kept them', () => {
  // Arrange
  const view = pausedView([
    {
      path: 'source',
      mode: 'value',
      display: '"<workspace>/Cargo.toml\\n  [package]"',
      type: '&str',
    },
  ])

  // Act
  const projected = projectRustTestState(
    inputOf(view, { sanitize: (text) => text.replace(/ {2,}/g, ' ') }),
  )

  // Assert
  assert.deepEqual(projected.rustTest?.pause?.facts, [
    {
      path: 'source',
      mode: 'value',
      display: '"<workspace>/Cargo.toml\\n  [package]"',
      type: '&str',
    },
  ])
  assert.deepEqual(projected.rustTest?.captures[0]?.facts, [
    {
      path: 'source',
      mode: 'value',
      display: '"<workspace>/Cargo.toml\\n  [package]"',
      type: '&str',
    },
  ])
})

/** A view of a test that exited by itself with two declared stops, having reached the given ones. */
function exitedView(stopsReached: number[]): RustTestView {
  return {
    ...pausedView(),
    state: 'ended',
    pause: undefined,
    stops: [
      { index: 0, path: 'src/lib.rs', line: 3 },
      { index: 1, path: 'src/lib.rs', line: 10 },
    ],
    stopsReached,
    verdict: {
      outcome: 'passed',
      exitCode: 0,
      passed: 1,
      failed: 0,
      ignored: 0,
      ranCount: 1,
    },
  }
}

// protects=once the test exited by itself, rustTest.stopsNotReached lists the declared stops it never reached (a stop on a line that binds but never runs) in declared order, and an empty list when every stop was reached; fails_when=the unreached stop is missing, a reached one is listed, or the field is absent after the exit; no_claim=which stops the debugger bound
test('a Rust test that exited lists the declared stops it never reached', () => {
  // Act
  const oneNotReached = projectRustTestState(inputOf(exitedView([0])))
  const allReached = projectRustTestState(inputOf(exitedView([1, 0])))

  // Assert
  assert.deepEqual(oneNotReached.rustTest?.stopsNotReached, [1])
  assert.deepEqual(allReached.rustTest?.stopsNotReached, [])
})

// protects=before the test exited, rustTest carries no stopsNotReached, since a stop not reached yet may still be reached; fails_when=a paused run lists its later stops as never reached; no_claim=none beyond protects
test('a paused Rust test lists no stops as never reached', () => {
  // Act
  const projected = projectRustTestState(inputOf(pausedView()))

  // Assert
  assert.ok(projected.rustTest)
  assert.equal('stopsNotReached' in projected.rustTest, false)
})
