import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import type { RustTestEndEntry } from '../rustTestHistorySchemas'
import type { RustTestHistorySummary } from '../rustTestHistoryTypes'
import type { RustTestView } from '../rustTestRuntimeTypes'
import {
  describeRunEndHeadline,
  describeRunEndRegion,
} from '../utils/describeRunEnd'
import {
  describeRustTestEndHeadline,
  describeRustTestEndRegion,
} from '../utils/describeRustTestEnd'
import {
  describeRustTestReplayRow,
  describeRustTestSummaryFailure,
} from '../utils/describeRustTestReplay'
import { describeRustTestViewStatus } from '../utils/describeRustTestViewStatus'

/** An exited end of a Rust test run with libtest's verdict, at sequence 9. */
function exitedEnd(
  verdict: NonNullable<RustTestEndEntry['verdict']>,
  stopsNotReached: number[] = [],
): RustTestEndEntry {
  return {
    type: 'end',
    sequence: 9,
    elapsedMs: 900,
    kind: 'exited',
    verdict,
    stopsReached: [0],
    stopsNotReached,
  }
}

/** A finished, verified Rust test history summary with two declared stops, both reached, saved with a complete explanation. */
function savedSummary(
  overrides: Partial<RustTestHistorySummary> = {},
): RustTestHistorySummary {
  return {
    studyId: 'instance_run',
    createdAt: '2026-12-13T00:00:00.000Z',
    profile: 'rust-test',
    status: 'complete',
    verification: 'verified',
    question: 'How does closest_match pick a typo?',
    title: 'Finding the closest match',
    testFile: 'src/lib.rs',
    testName: 'tests::closest_match_finds_typo',
    endKind: 'exited',
    outcome: 'passed',
    exitCode: 0,
    declaredStopCount: 2,
    reachedStopCount: 2,
    stopCount: 2,
    captureComplete: true,
    captureMissing: [],
    captureMissingCount: 0,
    learningCoverage: 'complete',
    learningMissing: [],
    learningMissingCount: 0,
    materialRevision: 1,
    ...overrides,
  }
}

/** A Rust test run's view in a state, with two declared stops. */
function viewIn(
  state: RustTestView['state'],
  extra: Partial<RustTestView> = {},
): Pick<RustTestView, 'state' | 'pause' | 'stops' | 'verdict' | 'runFailure'> {
  return {
    state,
    stops: [
      { index: 0, path: 'src/lib.rs', line: 3 },
      { index: 1, path: 'src/lib.rs', line: 10 },
    ],
    ...extra,
  }
}

// protects=the end line of a Rust test replay names libtest's outcome with the exit code for each verdict, a stop by Codebook, and a run failure by its reason word or code; fails_when=a verdict reads as another, the exit code is dropped, or a failure shows no reason; no_claim=where the line is drawn
test('the Rust test end headline names each verdict with its exit code, a stop, and a run failure by its reason', () => {
  // Arrange
  const counts = { passed: 0, failed: 0, ignored: 0, ranCount: 1 }
  const ends: RustTestEndEntry[] = [
    exitedEnd({ outcome: 'passed', exitCode: 0, ...counts, passed: 1 }),
    exitedEnd({ outcome: 'failed', exitCode: 101, ...counts, failed: 1 }),
    exitedEnd({ outcome: 'ignored', exitCode: 0, ...counts, ignored: 1 }),
    exitedEnd({ outcome: 'unverified', exitCode: null, ...counts }),
    exitedEnd({ outcome: 'unverified', exitCode: 3, ...counts }),
    {
      type: 'end',
      sequence: 9,
      elapsedMs: 900,
      kind: 'stopped',
      stopsReached: [0],
      stopsNotReached: [1],
    },
    {
      type: 'end',
      sequence: 9,
      elapsedMs: 900,
      kind: 'failed',
      failure: { code: 'RUST_TEST_FAILED', reason: 'run-deadline' },
      stopsReached: [],
      stopsNotReached: [0, 1],
    },
    {
      type: 'end',
      sequence: 9,
      elapsedMs: 900,
      kind: 'failed',
      failure: { code: 'RUST_TEST_BUILD_FAILED' },
      stopsReached: [],
      stopsNotReached: [0, 1],
    },
  ]

  // Act
  const headlines = ends.map((end) => describeRustTestEndHeadline(end))

  // Assert
  assert.deepEqual(headlines, [
    'Test passed · exit code 0',
    'Test failed · exit code 101',
    'Test ignored (not run) · exit code 0',
    'Result unverified · exit code unknown',
    'Result unverified · exit code 3',
    'Stopped by Codebook before the test ended',
    'Run failed: run-deadline',
    'Run failed: RUST_TEST_BUILD_FAILED',
  ])
})

// protects=the Application pane's end region of a Rust test replay adds the verdict's reason, libtest's counts and the stops never reached, and strips terminal controls from the reason; fails_when=an ignored test reads like a whole run, a count or an unreached stop is missing, or a control sequence reaches the pane; no_claim=the pane's layout
test('the Rust test end region adds the verdict reason, the libtest counts and the stops not reached', () => {
  // Arrange
  const ignored = exitedEnd(
    {
      outcome: 'ignored',
      exitCode: 0,
      passed: 0,
      failed: 0,
      ignored: 1,
      ranCount: 1,
      reason:
        'Test "tests::closest_match_finds_typo" is marked #[ignore] and did not execute.\u001b[31m',
    },
    [0, 1],
  )

  // Act
  const region = describeRustTestEndRegion(ignored)

  // Assert
  assert.deepEqual(region, {
    state: 'Test ignored (not run) · exit code 0',
    note: 'Test "tests::closest_match_finds_typo" is marked #[ignore] and did not execute. libtest counted 0 passed, 0 failed, 1 ignored. Stops not reached: 1, 2.',
  })
})

// protects=a stopped Rust test run's end region names the unreached stops and no libtest counts, since the test never exited; fails_when=a stopped run shows counts or loses the unreached stop; no_claim=the seal's partial reason
test('a stopped Rust test end region names only the stops not reached', () => {
  // Arrange
  const stopped: RustTestEndEntry = {
    type: 'end',
    sequence: 5,
    elapsedMs: 300,
    kind: 'stopped',
    stopsReached: [0],
    stopsNotReached: [1],
  }

  // Act
  const region = describeRustTestEndRegion(stopped)

  // Assert
  assert.deepEqual(region, {
    state: 'Stopped by Codebook before the test ended',
    note: 'Stops not reached: 2.',
  })
})

// protects=the end words of the shared replay surfaces pick the Rust test's words for a Rust end and keep the script's for a script end; fails_when=a Rust end reads as a script exit or a script end changes; no_claim=the event list's layout
test('the run end words read a Rust end in Rust test words and a script end in script words', () => {
  // Arrange
  const rustEnd = exitedEnd({
    outcome: 'failed',
    exitCode: 101,
    passed: 0,
    failed: 1,
    ignored: 0,
    ranCount: 1,
  })
  const scriptEnd = {
    type: 'end' as const,
    sequence: 4,
    elapsedMs: 40,
    kind: 'exited' as const,
    exitCode: 3,
    stopsReached: [0],
    stopsNeverReached: [1],
  }

  // Act
  const rustHeadline = describeRunEndHeadline(rustEnd)
  const rustRegion = describeRunEndRegion(rustEnd)
  const scriptHeadline = describeRunEndHeadline(scriptEnd)
  const scriptRegion = describeRunEndRegion(scriptEnd)

  // Assert
  assert.equal(rustHeadline, 'Test failed · exit code 101')
  assert.equal(
    rustRegion.note,
    'libtest counted 0 passed, 1 failed, 0 ignored.',
  )
  assert.equal(scriptHeadline, 'Exited with code 3')
  assert.equal(scriptRegion.note, 'Stops never reached: 2.')
})

// protects=a Saved studies row of a Rust test replay leads with its title, names the Rust test replay, its test, how it ended, its stops and its status; fails_when=the row reads as a script or test replay, the end or the counts are wrong, or the status is missing; no_claim=the list's drawing
test('the Saved studies row of a Rust test replay names its title, test, end, stops and status', () => {
  // Arrange
  const saved = savedSummary()

  // Act
  const row = describeRustTestReplayRow(saved)

  // Assert
  assert.equal(
    row,
    'Finding the closest match · Rust test replay · tests::closest_match_finds_typo → Test passed · 2 of 2 stops · Saved',
  )
})

// protects=the end word of a Rust test replay's row for every end kind and verdict, and none while it records; fails_when=a verdict or an end kind is worded as another, or a recording row claims an end; no_claim=the status words, which the shared row status owns
test('the Rust test replay row words every end kind and verdict, and no end while it records', () => {
  // Arrange
  const summaries = [
    savedSummary({ outcome: 'failed', exitCode: 101 }),
    savedSummary({ outcome: 'ignored', exitCode: 0 }),
    savedSummary({ outcome: 'unverified', exitCode: null }),
    savedSummary({ endKind: 'stopped', outcome: undefined }),
    savedSummary({ endKind: 'failed', outcome: undefined }),
    savedSummary({ endKind: undefined, outcome: undefined }),
    savedSummary({
      endKind: undefined,
      outcome: undefined,
      status: 'recording',
    }),
  ]

  // Act
  const rows = summaries.map((summary) => describeRustTestReplayRow(summary))

  // Assert
  assert.deepEqual(rows, [
    'Finding the closest match · Rust test replay · tests::closest_match_finds_typo → Test failed · exit code 101 · 2 of 2 stops · Saved',
    'Finding the closest match · Rust test replay · tests::closest_match_finds_typo → Test ignored (not run) · 2 of 2 stops · Saved',
    'Finding the closest match · Rust test replay · tests::closest_match_finds_typo → Result unverified · 2 of 2 stops · Saved',
    'Finding the closest match · Rust test replay · tests::closest_match_finds_typo → stopped · 2 of 2 stops · Saved',
    'Finding the closest match · Rust test replay · tests::closest_match_finds_typo → run failed · 2 of 2 stops · Saved',
    'Finding the closest match · Rust test replay · tests::closest_match_finds_typo → no result recorded · 2 of 2 stops · Saved',
    'Finding the closest match · Rust test replay · tests::closest_match_finds_typo · 2 of 2 stops · Recording',
  ])
})

// protects=a partial Rust test replay's row names its first missing part and the count of the rest, and an untitled one leads with its question; fails_when=the partial reason is lost or the question does not stand in for a missing title; no_claim=how the seal words its reasons
test('a partial Rust test replay row leads with its question and names the first missing part', () => {
  // Arrange
  const partial = savedSummary({
    title: undefined,
    status: 'partial',
    captureComplete: false,
    reachedStopCount: 1,
    captureMissing: [
      {
        code: 'RUST_TEST_HISTORY_STOP_NOT_REACHED',
        params: { stop: 2 },
        text: 'Nothing was recorded at declared stop 2.',
      },
      {
        code: 'RUST_TEST_HISTORY_VERDICT_UNVERIFIED',
        params: {},
        text: 'zero tests ran',
      },
    ],
    captureMissingCount: 2,
  })

  // Act
  const row = describeRustTestReplayRow(partial)

  // Assert
  assert.equal(
    row,
    'How does closest_match pick a typo? · Rust test replay · tests::closest_match_finds_typo → Test passed · 1 of 2 stops · Partial: Nothing was recorded at declared stop 2. (+1 more)',
  )
})

// protects=the learning line of a Rust test replay whose summary could not be read names the Rust test replay and the cause; fails_when=it names another replay or drops the cause; no_claim=when the open reads the summary
test('the unreadable summary line names the Rust test replay and the cause', () => {
  // Arrange
  const cause = 'journal unreadable'

  // Act
  const line = describeRustTestSummaryFailure(cause)

  // Assert
  assert.equal(
    line,
    'Learning status of this Rust test replay could not be read: journal unreadable',
  )
})

// protects=the Save item's run text of a Rust test run for each state: starting, building, running, paused at a declared stop or by the learner, each verdict once ended, stopped, and the run's own failure with its code; fails_when=a state reads as another, the stop number is off by one, or a failure hides its code; no_claim=the learning replay half of the item
test('the Save item names where a Rust test run stands in each state', () => {
  // Arrange
  const verdict = {
    exitCode: 0,
    passed: 0,
    failed: 0,
    ignored: 0,
    ranCount: 1,
  }
  const views = [
    viewIn('preparing'),
    viewIn('building'),
    viewIn('running'),
    viewIn('paused', {
      pause: {
        sessionId: 'rust-session',
        threadId: 7,
        generation: 1,
        stopIndex: 1,
        captureIndex: 0,
      },
    }),
    viewIn('paused'),
    viewIn('learner-paused'),
    viewIn('ended', { verdict: { outcome: 'passed', ...verdict } }),
    viewIn('ended', { verdict: { outcome: 'failed', ...verdict } }),
    viewIn('ended', { verdict: { outcome: 'ignored', ...verdict } }),
    viewIn('ended', { verdict: { outcome: 'unverified', ...verdict } }),
    viewIn('stopped'),
  ]

  // Act
  const texts = views.map((view) => describeRustTestViewStatus(view))

  // Assert
  assert.deepEqual(texts, [
    'Rust test starting',
    'Building the Rust test…',
    'Rust test running',
    'Paused at stop 2 of 2',
    'Paused by you in the debugger',
    'Paused by you in the debugger',
    'Test passed',
    'Test failed',
    'Test ignored',
    'Result unverified',
    'Stopped',
  ])
})

// protects=a Rust test run that failed shows its error code beside Failed in the Save item; fails_when=the code is dropped; no_claim=the run resource's failure words
test('the Save item of a failed Rust test run names the failure code', () => {
  // Arrange
  const failed = viewIn('failed', {
    runFailure: new StudyError('RUST_TEST_FAILED', 'The debugger exited.'),
  })

  // Act
  const text = describeRustTestViewStatus(failed)

  // Assert
  assert.equal(text, 'Failed: RUST_TEST_FAILED')
})
