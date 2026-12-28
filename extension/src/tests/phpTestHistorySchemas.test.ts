import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  phpTestHistoryEntrySchema,
  phpTestHistoryHeaderSchema,
} from '../phpTestHistorySchemas'

const INSTANCE_ID = '3f0c3c1e-8a53-4c8e-9d0f-2f4f5a6b7c8d'
const RUN_ID = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d'

/** A valid header; a test names the fields it changes. */
function header(overrides: Record<string, unknown> = {}) {
  return {
    formatVersion: 1,
    profile: 'php-test',
    adapter: 'phpunit',
    workspaceKey: 'c'.repeat(64),
    studyId: `${INSTANCE_ID}_${RUN_ID}`,
    instanceId: INSTANCE_ID,
    runId: RUN_ID,
    createdAt: '2026-12-27T03:00:00.000Z',
    question: 'How does the cart count its total?',
    packageRoot: '.',
    testFile: 'tests/CartTest.php',
    testName: 'testTotal',
    expectedExitCode: 0,
    configurationHash: 'd'.repeat(64),
    declaredStops: [{ path: 'src/Cart.php', line: 12 }],
    repositoryRevision: { revision: 'e'.repeat(40), dirty: false },
    sourceHashes: [{ path: 'src/Cart.php', hash: 'a'.repeat(64) }],
    ...overrides,
  }
}

/** The `end` entry of a run whose one stop was reached; a test names how it ended. */
function end(fields: Record<string, unknown>) {
  return {
    type: 'end',
    sequence: 9,
    elapsedMs: 180,
    stopsReached: [0],
    stopsNotReached: [],
    ...fields,
  }
}

const isEntry = (entry: unknown): boolean =>
  phpTestHistoryEntrySchema.safeParse(entry).success

// Value: protects=a saved PHP test opens again, and an older or newer Codebook does not take it for a file of its own; fails_when=a field of the header is lost, or a header of another format or run is read; no_claim=what the store does with a refused header
test('a header names the test and the run it belongs to, in its own format alone', () => {
  // Act
  const parsed = phpTestHistoryHeaderSchema.parse(header())

  // Assert
  assert.deepEqual(parsed, header())
  for (const other of [
    { formatVersion: 2 },
    { adapter: 'pest' },
    { formatVersion: 3, adapter: 'pest' },
    { profile: 'bash-script' },
    { studyId: `${RUN_ID}_${INSTANCE_ID}` },
    { phpPath: '/Users/ada/php' },
  ])
    assert.equal(
      phpTestHistoryHeaderSchema.safeParse(header(other)).success,
      false,
      JSON.stringify(other),
    )
})

// Value: protects=the replay names what ran the test, as distributions write their versions; fails_when=a version of Ubuntu's packages or a development PHPUnit is refused, or a path passes for one; no_claim=where the versions come from
test('the target entry takes the versions of every distribution and no path', () => {
  // Arrange
  const target = {
    type: 'target',
    sequence: 1,
    elapsedMs: 20,
    runner: 'simple-phpunit',
    testClass: 'Shop\\Tests\\CartTest',
  }

  // Assert
  for (const phpVersion of [
    '8.5.13',
    '8.4.1-1+ubuntu24.04.1+deb.sury.org+1',
    '8.6.0RC1',
  ])
    assert.ok(isEntry({ ...target, phpVersion, xdebugVersion: '3.5.3' }))
  assert.ok(isEntry({ ...target, phpunitVersion: '13.5-dev' }))
  assert.ok(isEntry(target))
  assert.equal(isEntry({ ...target, phpVersion: '/opt/php/8.5' }), false)
  assert.ok(
    isEntry({
      ...target,
      runner: 'pest',
      testClass: undefined,
      pestVersion: '4.7.8',
    }),
  )
  assert.equal(isEntry({ ...target, runner: 'phpspec' }), false)
})

// Value: protects=a replay says how the test ended without a contradiction; fails_when=an end claims an exit code for a run that was stopped, or a failure without its cause; no_claim=the words the replay uses
test('an end is an exit code, a stop by someone or a known failure, never two of them', () => {
  // Arrange
  const result = { exitCode: 1, expectedExitCode: 0 }

  // Assert
  assert.ok(isEntry(end({ kind: 'exited', result })))
  assert.ok(isEntry(end({ kind: 'stopped', stoppedBy: 'learner' })))
  assert.ok(
    isEntry(
      end({
        kind: 'failed',
        failure: { code: 'PHP_TEST_FAILED', reason: 'connection-lost' },
      }),
    ),
  )
  for (const contradiction of [
    { kind: 'exited' },
    { kind: 'stopped', stoppedBy: 'learner', result },
    { kind: 'stopped' },
    { kind: 'failed', failure: { code: 'BASH_SCRIPT_FAILED' } },
    { kind: 'exited', result: { exitCode: 256, expectedExitCode: 0 } },
  ])
    assert.equal(
      isEntry(end(contradiction)),
      false,
      JSON.stringify(contradiction),
    )
})

// Value: protects=the learner sees which data set a recorded stop belongs to, which stops the program also ran over elsewhere, and that a killed PHP may have passed one unseen; fails_when=one of them is lost on the way into the file; no_claim=how a pause finds its data set
test('a stop keeps its data set, and the end the stops passed outside the test and whether it was seen', () => {
  // Arrange
  const stop = {
    type: 'stop',
    sequence: 4,
    elapsedMs: 90,
    declaredStopIndex: 0,
    hit: 1,
    generation: 1,
    source: { path: 'src/Cart.php', hash: 'a'.repeat(64), line: 12, column: 1 },
    frame: { name: 'Shop\\Cart->total' },
    facts: {},
    unavailable: [],
    debuggerSnapshot: {
      version: 1,
      frames: [],
      variables: [],
      limitations: [],
    },
    dataSet: '"one tea"',
  }
  const passed = end({
    kind: 'stopped',
    stoppedBy: 'codebook',
    stopsPassed: [{ stopIndex: 0, count: 3 }],
  })
  const unseen = end({
    kind: 'exited',
    result: { exitCode: 137, expectedExitCode: 0 },
    isEndUnseen: true,
  })

  // Assert
  assert.deepEqual(phpTestHistoryEntrySchema.parse(stop), stop)
  assert.deepEqual(phpTestHistoryEntrySchema.parse(passed), passed)
  assert.deepEqual(phpTestHistoryEntrySchema.parse(unseen), unseen)
  assert.equal(isEntry({ ...stop, dataSet: '' }), false)
  assert.equal(
    isEntry({ ...passed, stopsPassed: [{ stopIndex: 0, count: 0 }] }),
    false,
  )
})
