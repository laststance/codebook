import assert from 'node:assert/strict'
import { test } from 'node:test'

import { entryStopCauseWords } from '../utils/entryStopNotReachedWords'

/** A server stop of the entry load that nothing reached. */
const STOP = {
  declaredIndex: 0,
  participant: 'server',
  place: 'app/guide/page.tsx:2',
  isPagesStop: false,
} as const

const GUESS_WHERE_NOBODY_WATCHED =
  'It may stand in a branch that this render did not take, or it may have run only while Codebook prepared the page (code at module scope, or a cached result). To see it run, declare the stop inside the component or function that runs on every render.'

// Value: protects=a learner who reads the reason is not told guesses that contradict it; fails_when=what may have been follows a reason that is known, or nothing is said where none is known
test('what may be the cause is told only where the reason is not known', () => {
  // Act
  const words = [
    entryStopCauseWords(
      {
        ...STOP,
        known: () => ({
          isExplained: true,
          words: ['Next runs it in a process of its own.'],
        }),
      },
      false,
    ),
    entryStopCauseWords(
      {
        ...STOP,
        known: () => ({ isExplained: false, words: ['Nothing ran its line.'] }),
      },
      false,
    ),
    entryStopCauseWords(STOP, false),
  ]

  // Assert
  assert.deepEqual(words, [
    'Next runs it in a process of its own.',
    `Nothing ran its line. ${GUESS_WHERE_NOBODY_WATCHED}`,
    GUESS_WHERE_NOBODY_WATCHED,
  ])
})
