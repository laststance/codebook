import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { NodeTestHistoryEntry } from '../nodeTestHistorySchemas'
import { journaledStopWithdrawal } from '../utils/journaledStopWithdrawal'

/** The output entry a Bun test journal starts with. */
const BUN_OUTPUT: NodeTestHistoryEntry = {
  type: 'output',
  sequence: 1,
  elapsedMs: 5,
  outputSequence: 1,
  channel: 'stdout',
  text: 'bun test v1.4.5\n',
}

/** The sentence a Bun run journals at a pause after Bun entered a second test. */
const SECOND_TEST =
  "Bun had entered 2 tests of test/slug.test.ts when declared stop 2 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test."

/** The sentence a Bun run journals at a pause whose test window it could not read. */
const UNREAD_WINDOW =
  "Codebook could not read whether the cited test of test/slug.test.ts was running when declared stop 1 paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test."

/**
 * Builds a stop entry of a test journal at its sequence, carrying the run's withdrawal when one is given.
 * @param sequence - The entry's sequence.
 * @param withdrawal - The run's sentence the stop carries, if any.
 * @returns The stop entry.
 */
function stopEntry(
  sequence: number,
  withdrawal?: string,
): NodeTestHistoryEntry {
  return {
    type: 'stop',
    sequence,
    elapsedMs: sequence * 10,
    index: sequence - 2,
    source: { path: 'src/slug.ts', hash: 'a'.repeat(64), line: 3, column: 3 },
    frame: { name: 'slugify', line: 3, column: 3 },
    facts: [],
    debuggerSnapshot: {
      version: 1,
      frames: [],
      variables: [],
      limitations: [],
    },
    ...(withdrawal === undefined
      ? {}
      : { unattributed: { reason: withdrawal } }),
  }
}

// Value: protects=/gstack-ship pass 3: a history without a seal names the withdrawal its journal holds first, whichever entry holds it (a stop that carries one, or a stops-unattributed entry the run wrote at a pause it resumed or at its report), so its citations and its summary refuse the stops with one sentence; fails_when=only one kind of entry is read (a run that withdrew its stops at a pause it resumed reads as never withdrawn), or a later entry's sentence replaces the first; why_new=the stops-unattributed entry is new in pass 3; seam=none; no_claim=how the store and the summary apply it (nodeTestHistoryUnattributedStops tests)
test('the first entry that withdrew a test history’s stops names the withdrawal, a stop that carries one or the run’s own entry', () => {
  // Arrange
  const stopFirst: NodeTestHistoryEntry[] = [
    BUN_OUTPUT,
    stopEntry(2, UNREAD_WINDOW),
    {
      type: 'stops-unattributed',
      sequence: 3,
      elapsedMs: 40,
      reason: SECOND_TEST,
    },
  ]
  const entryFirst: NodeTestHistoryEntry[] = [
    BUN_OUTPUT,
    stopEntry(2),
    {
      type: 'stops-unattributed',
      sequence: 3,
      elapsedMs: 40,
      reason: SECOND_TEST,
    },
    stopEntry(4, UNREAD_WINDOW),
  ]

  // Act
  const named = [
    journaledStopWithdrawal(stopFirst),
    journaledStopWithdrawal(entryFirst),
  ]

  // Assert
  assert.deepEqual(named, [UNREAD_WINDOW, SECOND_TEST])
})

// Value: protects=a test history whose journal withdrew nothing keeps its stops citable before its seal: no stop and no entry of it names a withdrawal; fails_when=a stop that carries none, or a result, is read as a withdrawal, so every unsealed Bun replay refuses its stops; why_new=the rule is new in pass 3; seam=none; no_claim=a sealed history (its seal decides alone)
test('a test journal that withdrew nothing names no withdrawal', () => {
  // Arrange
  const entries: NodeTestHistoryEntry[] = [
    BUN_OUTPUT,
    stopEntry(2),
    {
      type: 'result',
      sequence: 3,
      elapsedMs: 40,
      exitCode: 0,
      signal: null,
      outputTail: '1 pass\n',
    },
  ]

  // Act
  const named = journaledStopWithdrawal(entries)

  // Assert
  assert.equal(named, undefined)
})
