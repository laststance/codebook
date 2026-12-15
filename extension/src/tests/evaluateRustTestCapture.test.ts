import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type {
  RustTestEndEntry,
  RustTestHistoryEntry,
} from '../rustTestHistorySchemas'
import { evaluateRustTestCapture } from '../utils/evaluateRustTestCapture'

import {
  RUST_PASSED_VERDICT,
  RUST_SOURCE_PATH,
  RUST_SOURCE_TEXT,
  rustStopSnapshot,
} from './utils/rustTestHistoryFixture'

const SOURCE_HASH = sha256(RUST_SOURCE_TEXT)
/** The header of a run that declares two stops, at lines 4 and 6. */
const TWO_STOP_HEADER = {
  declaredStops: [
    { path: RUST_SOURCE_PATH, line: 4 },
    { path: RUST_SOURCE_PATH, line: 6 },
  ],
}

/** The journal's `target` entry at a sequence. */
function targetEntry(sequence: number): RustTestHistoryEntry {
  return {
    type: 'target',
    sequence,
    elapsedMs: 0,
    packageName: 'fallow-types',
    target: { kind: 'lib', name: 'fallow_types' },
    toolchain: { cargoVersion: '1.100.0' },
    prettyPrintersLoaded: true,
  }
}

/** The journal's `source` entry of the fixture's file, its text stored. */
function sourceEntry(sequence: number): RustTestHistoryEntry {
  return {
    type: 'source',
    sequence,
    elapsedMs: 10,
    path: RUST_SOURCE_PATH,
    hash: SOURCE_HASH,
    text: RUST_SOURCE_TEXT,
  }
}

/** A `stop` entry of a declared stop at its line, with a given snapshot. */
function stopEntry(
  sequence: number,
  declaredStopIndex: number,
  line: number,
  debuggerSnapshot: ReplayDebugSnapshot = rustStopSnapshot({
    line,
    path: RUST_SOURCE_PATH,
  }),
): RustTestHistoryEntry {
  return {
    type: 'stop',
    sequence,
    elapsedMs: 10 + sequence,
    declaredStopIndex,
    hit: 1,
    generation: 1,
    source: { path: RUST_SOURCE_PATH, hash: SOURCE_HASH, line, column: 9 },
    frame: { name: 'levenshtein::closest_match' },
    facts: { 'value:word': '"dta"' },
    unavailable: [],
    debuggerSnapshot,
  }
}

/** The journal's `end` entry at a sequence. */
function endEntry(
  sequence: number,
  end: Omit<RustTestEndEntry, 'type' | 'sequence' | 'elapsedMs'>,
): RustTestHistoryEntry {
  return { type: 'end', sequence, elapsedMs: 900, ...end }
}

// protects=a failing test whose exit libtest confirmed is an observed result, so its history is a complete replay; fails_when=a failed outcome or a nonzero exit code is read as a gap; no_claim=how the replay words the failure
test('a failing test with a confirmed exit, its target and every declared stop is a complete capture', () => {
  // Arrange
  const entries = [
    targetEntry(1),
    sourceEntry(2),
    stopEntry(3, 0, 4),
    stopEntry(4, 1, 6),
    endEntry(5, {
      kind: 'exited',
      verdict: {
        outcome: 'failed',
        exitCode: 101,
        passed: 0,
        failed: 1,
        ignored: 0,
        ranCount: 1,
        reason:
          'Test "tests::closest_match_finds_typo" failed with exit code 101.',
      },
      stopsReached: [0, 1],
      stopsNotReached: [],
    }),
  ]

  // Act
  const reasons = evaluateRustTestCapture(TWO_STOP_HEADER, entries)

  // Assert
  assert.deepEqual(reasons, [])
})

// Value: protects=a passing Rust test whose output the history cut at its bound names the cut as its one capture reason; fails_when=the Rust evaluator no longer reads the journal's output-truncated entry, so a replay missing output lines names no reason; why_new=no Rust journal that reaches the evaluator or a seal in the tests holds an output-truncated entry; seam=none; no_claim=which bound the writer reached and when (the shared writer's bound tests)
test('a passing test whose output the history cut reads OUTPUT_TRUNCATED', () => {
  // Arrange
  const entries: RustTestHistoryEntry[] = [
    targetEntry(1),
    sourceEntry(2),
    stopEntry(3, 0, 4),
    { type: 'output-truncated', sequence: 4, elapsedMs: 20, limit: 'bytes' },
    endEntry(5, {
      kind: 'exited',
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0],
      stopsNotReached: [],
    }),
  ]

  // Act
  const codes = evaluateRustTestCapture(
    { declaredStops: [TWO_STOP_HEADER.declaredStops[0]!] },
    entries,
  ).map((reason) => reason.code)

  // Assert
  assert.deepEqual(codes, ['RUST_TEST_HISTORY_OUTPUT_TRUNCATED'])
})

// protects=a recording that ended without its end (the window died) names the missing end; fails_when=an interrupted Rust journal reads complete or names another reason first; no_claim=how the store detects that no writer is alive
test('an interrupted Rust journal without an end reads END_MISSING', () => {
  // Arrange
  const entries = [targetEntry(1), sourceEntry(2), stopEntry(3, 0, 4)]

  // Act
  const reasons = evaluateRustTestCapture(
    { declaredStops: [TWO_STOP_HEADER.declaredStops[0]!] },
    entries,
    { interrupted: true },
  )

  // Assert
  assert.deepEqual(reasons, [
    {
      code: 'RUST_TEST_HISTORY_END_MISSING',
      params: {},
      text: 'The recording ended before the test ended.',
    },
  ])
})

// protects=an append failure explains a journal's missing end itself, so the seal never names a second, misleading reason for it; fails_when=END_MISSING is added beside APPEND_FAILED; no_claim=the wording of the append failure
test('an interrupted Rust journal whose append failed names the failed write and no missing end', () => {
  // Arrange
  const entries = [targetEntry(1)]

  // Act
  const codes = evaluateRustTestCapture(
    { declaredStops: [TWO_STOP_HEADER.declaredStops[0]!] },
    entries,
    {
      interrupted: true,
      appendFailure: { lastEntry: 'target (entry 1)', cause: 'ENOSPC' },
    },
  ).map((reason) => reason.code)

  // Assert
  assert.deepEqual(codes, [
    'RUST_TEST_HISTORY_STOP_NOT_REACHED',
    'RUST_TEST_HISTORY_APPEND_FAILED',
  ])
})

// protects=the run's own failure is named by its error code and reason word in the seal; fails_when=a failed end reads complete, loses its code or reason, or reads RUN_STOPPED; no_claim=which failures the run reports
test('a failed end reads RUN_FAILED naming its code and reason', () => {
  // Arrange
  const entries = [
    targetEntry(1),
    sourceEntry(2),
    stopEntry(3, 0, 4),
    endEntry(4, {
      kind: 'failed',
      failure: { code: 'RUST_TEST_FAILED', reason: 'run-deadline' },
      stopsReached: [0],
      stopsNotReached: [],
    }),
  ]

  // Act
  const reasons = evaluateRustTestCapture(
    { declaredStops: [TWO_STOP_HEADER.declaredStops[0]!] },
    entries,
  )

  // Assert
  assert.deepEqual(reasons, [
    {
      code: 'RUST_TEST_HISTORY_RUN_FAILED',
      params: { code: 'RUST_TEST_FAILED', reason: 'run-deadline' },
      text: 'The run failed with RUST_TEST_FAILED (reason run-deadline) before the test ended on its own.',
    },
  ])
})

// protects=a failure whose words the history left out still reads as a failed run, with fixed words in their place; fails_when=an empty failure crashes the evaluator or reads complete; no_claim=which words are kept
test('a failed end whose code and reason were left out reads RUN_FAILED with both as unknown', () => {
  // Arrange
  const entries = [
    targetEntry(1),
    sourceEntry(2),
    stopEntry(3, 0, 4),
    endEntry(4, {
      kind: 'failed',
      failure: {},
      stopsReached: [0],
      stopsNotReached: [],
    }),
  ]

  // Act
  const [reason] = evaluateRustTestCapture(
    { declaredStops: [TWO_STOP_HEADER.declaredStops[0]!] },
    entries,
  )

  // Assert
  assert.deepEqual(reason?.params, { code: 'unknown', reason: 'unknown' })
})

// protects=a test that exited ran in a target Cargo resolved, so its journal must hold the target to be whole; fails_when=an exited end or a stop without a target entry reads complete; no_claim=the target entry's fields
test('an exited test whose journal holds no target entry reads TARGET_MISSING', () => {
  // Arrange
  const entries = [
    sourceEntry(1),
    stopEntry(2, 0, 4),
    endEntry(3, {
      kind: 'exited',
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0],
      stopsNotReached: [],
    }),
  ]

  // Act
  const codes = evaluateRustTestCapture(
    { declaredStops: [TWO_STOP_HEADER.declaredStops[0]!] },
    entries,
  ).map((reason) => reason.code)

  // Assert
  assert.deepEqual(codes, ['RUST_TEST_HISTORY_TARGET_MISSING'])
})

// protects=a run failed before Cargo resolved the target needs no target entry, so its seal names only its failure; fails_when=TARGET_MISSING is added to a run that never launched the test; no_claim=that such a run keeps a folder at all
test('a run that failed before any stop or exit names no missing target', () => {
  // Arrange
  const entries = [
    endEntry(1, {
      kind: 'failed',
      failure: { code: 'RUST_TEST_BUILD_FAILED', reason: 'build-error' },
      stopsReached: [],
      stopsNotReached: [0],
    }),
  ]

  // Act
  const codes = evaluateRustTestCapture(
    { declaredStops: [TWO_STOP_HEADER.declaredStops[0]!] },
    entries,
  ).map((reason) => reason.code)

  // Assert
  assert.deepEqual(codes, [
    'RUST_TEST_HISTORY_RUN_FAILED',
    'RUST_TEST_HISTORY_STOP_NOT_REACHED',
  ])
})

// protects=a declared stop the test never reached is named by its number in the seal; fails_when=the unreached stop goes unnamed or another stop is named; no_claim=why the test did not reach it
test('a declared stop with no stop entry reads that nothing was recorded at it', () => {
  // Arrange
  const entries = [
    targetEntry(1),
    sourceEntry(2),
    stopEntry(3, 0, 4),
    endEntry(4, {
      kind: 'exited',
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0],
      stopsNotReached: [1],
    }),
  ]

  // Act
  const reasons = evaluateRustTestCapture(TWO_STOP_HEADER, entries)

  // Assert
  assert.deepEqual(reasons, [
    {
      code: 'RUST_TEST_HISTORY_STOP_NOT_REACHED',
      params: { stop: 2 },
      text: 'Nothing was recorded at declared stop 2.',
    },
  ])
})

// protects=a result libtest's output could not confirm keeps the replay partial and says why; fails_when=an unverified verdict reads complete or loses its reason; no_claim=the parser's reasons themselves
test('an unverified verdict reads VERDICT_UNVERIFIED with the verdict reason', () => {
  // Arrange
  const entries = [
    targetEntry(1),
    sourceEntry(2),
    stopEntry(3, 0, 4),
    endEntry(4, {
      kind: 'exited',
      verdict: {
        outcome: 'unverified',
        exitCode: null,
        passed: 0,
        failed: 0,
        ignored: 0,
        ranCount: null,
        reason: 'The Rust test process ended without reporting an exit code.',
      },
      stopsReached: [0],
      stopsNotReached: [],
    }),
  ]

  // Act
  const reasons = evaluateRustTestCapture(
    { declaredStops: [TWO_STOP_HEADER.declaredStops[0]!] },
    entries,
  )

  // Assert
  assert.deepEqual(reasons, [
    {
      code: 'RUST_TEST_HISTORY_VERDICT_UNVERIFIED',
      params: {
        reason: 'The Rust test process ended without reporting an exit code.',
      },
      text: "The test's result could not be verified: The Rust test process ended without reporting an exit code.",
    },
  ])
})

// protects=completeness is read from the snapshot's structure: a stop whose Locals scope was not listed is not presentable, whatever any sentence says; fails_when=a scope with an unavailable reason and no variable counts as read; no_claim=the wording of the scope's reason
test('a stop whose Locals scope was not listed reads SNAPSHOT_MISSING', () => {
  // Arrange
  const whole = rustStopSnapshot({ line: 4, path: RUST_SOURCE_PATH })
  const notListed: ReplayDebugSnapshot = {
    ...whole,
    frames: [
      {
        ...whole.frames[0]!,
        scopes: [
          {
            name: 'Locals',
            variables: [],
            unavailable: 'The locals of this function were not listed in time.',
          },
        ],
      },
    ],
    variables: [],
  }
  const entries = [
    targetEntry(1),
    sourceEntry(2),
    stopEntry(3, 0, 4, notListed),
    endEntry(4, {
      kind: 'exited',
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0],
      stopsNotReached: [],
    }),
  ]

  // Act
  const codes = evaluateRustTestCapture(
    { declaredStops: [TWO_STOP_HEADER.declaredStops[0]!] },
    entries,
  ).map((reason) => reason.code)

  // Assert
  assert.deepEqual(codes, ['RUST_TEST_HISTORY_SNAPSHOT_MISSING'])
})

// Value: protects=a stop whose Locals scope was skipped for a frame-selection race (`frame-changed`) marks the Rust test replay partial with RUST_TEST_HISTORY_SNAPSHOT_MISSING by structure (Cycle 0177 Task 1); fails_when=a frame-changed snapshot passes as complete; seam=evaluateRustTestCapture; no_claim=how buildRustStopSnapshot creates the sentence (rustStopSnapshot)
test('a stop whose Locals scope reads frame-changed marks the capture partial with SNAPSHOT_MISSING', () => {
  // Arrange
  const whole = rustStopSnapshot({ line: 4, path: RUST_SOURCE_PATH })
  const frameChanged: ReplayDebugSnapshot = {
    ...whole,
    frames: [
      {
        ...whole.frames[0]!,
        scopes: [
          {
            name: 'Locals',
            variables: [],
            unavailable:
              'Another stack frame was selected while reading the locals of this function, so none were recorded.',
          },
        ],
      },
    ],
    variables: [],
  }
  const entries = [
    targetEntry(1),
    sourceEntry(2),
    stopEntry(3, 0, 4, frameChanged),
    endEntry(4, {
      kind: 'exited',
      verdict: RUST_PASSED_VERDICT,
      stopsReached: [0],
      stopsNotReached: [],
    }),
  ]

  // Act
  const codes = evaluateRustTestCapture(
    { declaredStops: [TWO_STOP_HEADER.declaredStops[0]!] },
    entries,
  ).map((reason) => reason.code)

  // Assert
  assert.deepEqual(codes, ['RUST_TEST_HISTORY_SNAPSHOT_MISSING'])
})
