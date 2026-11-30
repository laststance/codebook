import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { CitableEvent } from '../utils/recordingJournalScan'
import { spreadStopWithdrawal } from '../utils/spreadStopWithdrawal'

// Value: protects=/gstack-ship pass 2: the withdrawal a Bun run journals with one stop reaches every stop of a history without a seal, the earlier stops too, with the first stop's sentence, while an output and the result keep their form; fails_when=only the stop that carries the withdrawal is withdrawn (a step that cites an earlier stop of a run that later saw a second test still saves), a later stop's sentence replaces the first, or an output or the result gains the mark; why_new=the rule is new in /gstack-ship pass 2; seam=none; no_claim=when the store applies it (nodeTestHistoryUnattributedStops and nodeTestBunReportRefusal tests)
test('a stop’s journaled withdrawal attributes every stop of a history to no test with the first sentence, and leaves outputs and the result as they are', () => {
  // Arrange
  const events = new Map<number, CitableEvent>([
    [1, { type: 'output', channel: 'stdout' }],
    [
      2,
      {
        type: 'stop',
        sourceHash: 'a'.repeat(64),
        path: 'src/slug.ts',
        line: 3,
      },
    ],
    [
      3,
      {
        type: 'stop',
        sourceHash: 'a'.repeat(64),
        path: 'src/slug.ts',
        line: 4,
        journaledWithdrawal:
          'Bun had entered 2 tests of test/slug.test.ts when declared stop 2 paused.',
      },
    ],
    [
      4,
      {
        type: 'stop',
        sourceHash: 'a'.repeat(64),
        path: 'src/slug.ts',
        line: 5,
        journaledWithdrawal:
          'Codebook could not read whether the cited test of test/slug.test.ts was running when declared stop 3 paused.',
      },
    ],
    [5, { type: 'result' }],
  ])

  // Act
  const spread = spreadStopWithdrawal(events)

  // Assert
  assert.deepEqual(
    [...spread],
    [
      [1, { type: 'output', channel: 'stdout' }],
      [
        2,
        {
          type: 'stop',
          sourceHash: 'a'.repeat(64),
          path: 'src/slug.ts',
          line: 3,
          unattributed:
            'Bun had entered 2 tests of test/slug.test.ts when declared stop 2 paused.',
        },
      ],
      [
        3,
        {
          type: 'stop',
          sourceHash: 'a'.repeat(64),
          path: 'src/slug.ts',
          line: 4,
          journaledWithdrawal:
            'Bun had entered 2 tests of test/slug.test.ts when declared stop 2 paused.',
          unattributed:
            'Bun had entered 2 tests of test/slug.test.ts when declared stop 2 paused.',
        },
      ],
      [
        4,
        {
          type: 'stop',
          sourceHash: 'a'.repeat(64),
          path: 'src/slug.ts',
          line: 5,
          journaledWithdrawal:
            'Codebook could not read whether the cited test of test/slug.test.ts was running when declared stop 3 paused.',
          unattributed:
            'Bun had entered 2 tests of test/slug.test.ts when declared stop 2 paused.',
        },
      ],
      [5, { type: 'result' }],
    ],
  )
})

// Value: protects=a history none of whose stops carries a journaled withdrawal keeps its citable events unchanged, the same map, so the stops of an attributed test run and every other profile's events stay citable as before; fails_when=the rule marks a stop that no journal entry withdrew, or copies the events of every recording at each refresh; why_new=the rule is new in /gstack-ship pass 2; seam=none; no_claim=a seal's own marks (the store applies no spread to a sealed history: nodeTestHistoryUnattributedStops tests)
test('a history whose stops carry no journaled withdrawal keeps its citable events as they are', () => {
  // Arrange
  const events = new Map<number, CitableEvent>([
    [1, { type: 'output', channel: 'stderr' }],
    [
      2,
      {
        type: 'stop',
        sourceHash: 'b'.repeat(64),
        path: 'src/theme.ts',
        line: 1,
      },
    ],
  ])

  // Act
  const spread = spreadStopWithdrawal(events)

  // Assert
  assert.equal(spread, events)
  assert.deepEqual(
    [...spread],
    [
      [1, { type: 'output', channel: 'stderr' }],
      [
        2,
        {
          type: 'stop',
          sourceHash: 'b'.repeat(64),
          path: 'src/theme.ts',
          line: 1,
        },
      ],
    ],
  )
})

// Value: protects=/gstack-ship pass 3: the withdrawal a Bun run journaled apart from its stops (a stops-unattributed entry, which the store reads from the history's entries and hands over) reaches every stop of a history without a seal, also when no stop carries one, while an output and the result keep their form; fails_when=only a stop's own journaled withdrawal is spread, so a run that withdrew its stops at a pause it resumed, or at its report, keeps its earlier stops citable before the seal; why_new=the journal entry is new in pass 3; seam=none; no_claim=how the store reads the entries' withdrawal (nodeTestHistoryUnattributedStops tests)
test('a withdrawal the history’s entries hold apart from its stops attributes every stop to no test with that sentence', () => {
  // Arrange
  const events = new Map<number, CitableEvent>([
    [1, { type: 'output', channel: 'stdout' }],
    [
      2,
      {
        type: 'stop',
        sourceHash: 'c'.repeat(64),
        path: 'src/slug.ts',
        line: 3,
      },
    ],
    [4, { type: 'result' }],
  ])

  // Act
  const spread = spreadStopWithdrawal(
    events,
    'The title pattern matched 2 tests in test/slug.test.ts: ["slug a","b"], ["slug","a b"]; Codebook requires exactly the cited test.',
  )

  // Assert
  assert.deepEqual(
    [...spread],
    [
      [1, { type: 'output', channel: 'stdout' }],
      [
        2,
        {
          type: 'stop',
          sourceHash: 'c'.repeat(64),
          path: 'src/slug.ts',
          line: 3,
          unattributed:
            'The title pattern matched 2 tests in test/slug.test.ts: ["slug a","b"], ["slug","a b"]; Codebook requires exactly the cited test.',
        },
      ],
      [4, { type: 'result' }],
    ],
  )
})
