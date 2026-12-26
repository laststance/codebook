import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  HeldExplanation,
  momentBeforeBets,
} from '../replayFigures/heldExplanation'

import { recordedStopEntry } from './utils/recordedStopEntry'
import { figureFrom } from './utils/replayFigureOf'

/** Two stops of a loop: `delay` has its last value at the second one already, `tries` turns to 3 at the third. */
const STOPS = [
  recordedStopEntry(3, { values: { delay: '100', tries: '1' } }),
  recordedStopEntry(5, { values: { delay: '400', tries: '2' } }),
  recordedStopEntry(8, { values: { delay: '400', tries: '3' } }),
]
/** The events of the replay, output between the stops included. */
const EVENTS = [1, 2, 3, 4, 5, 6, 7, 8, 9]
const betOn = (fact: string, stop: number, id = fact) =>
  figureFrom(
    {
      id,
      kind: 'place-your-bets',
      title: 'What the last try finds',
      point: 'It is doubled and then kept.',
      question: 'What does the last try find?',
      stop,
      fact,
      guesses: ['7', '9'],
    },
    STOPS,
  )
const TABLE = figureFrom(
  {
    id: 'table',
    kind: 'trace-table',
    title: 'How the tries go',
    point: 'The wait grows.',
    columns: [{ label: 'tries', fact: 'tries' }],
    rows: [{ stop: 3 }, { stop: 8 }],
  },
  STOPS,
)

// Value: protects=the learner who opens a replay with a question: the debugger does not show its answer yet; fails_when=the replay opens at the stop of the answer, at an earlier stop that holds the same value under the same name, at a saved place behind it, or gives up a usual place in front of it; why_new=Cycle 0213; seam=none
test('a replay with a bet opens at the last event before the debugger first shows an answer', () => {
  // Act and assert: the usual place stands in front of the answer.
  assert.equal(momentBeforeBets([betOn('tries', 8)], EVENTS, [undefined, 3]), 3)
  // The usual place shows the answer, so the event in front of it is taken.
  assert.equal(momentBeforeBets([betOn('delay', 3)], EVENTS, [undefined, 3]), 2)
  // Stop 5 holds the value that stop 8 is asked for.
  assert.equal(momentBeforeBets([betOn('delay', 8)], EVENTS, [6, 5]), 4)
  // The first answer of several bets counts, and a place the learner left in front of it is kept.
  assert.equal(
    momentBeforeBets(
      [betOn('tries', 8), betOn('tries', 5, 'two')],
      EVENTS,
      [4, 3],
    ),
    4,
  )
})

// Value: protects=a replay whose first event is the stop that is asked for, and every replay without a bet; fails_when=the replay opens at that stop after all, or a replay without a bet no longer opens at its saved place; why_new=Cycle 0213; seam=none
test('nothing is selected when no event stands before the answer, and without a bet the saved place wins', () => {
  // Act and assert
  assert.equal(
    momentBeforeBets([betOn('delay', 3)], [3, 5, 8], [undefined, 3]),
    undefined,
  )
  assert.equal(momentBeforeBets([TABLE], EVENTS, [8, 3]), 8)
  assert.equal(momentBeforeBets(undefined, EVENTS, [undefined, 3]), 3)
  assert.equal(momentBeforeBets([], [], [undefined]), undefined)
})

// Value: protects=the learner who asked for the explanation, or guessed, and goes on reading while the chat saves it again; fails_when=the message of a replay without a bet changes, a later save of the same questions closes the explanation again, a new question leaves it open, or an opened replay starts with it open; why_new=Cycle 0213; seam=none
test('an explanation is held back from its open until its questions are done, and once more for a new question', () => {
  // Arrange
  const held = new HeldExplanation()
  const asked = [TABLE, betOn('tries', 8)]

  // Act and assert
  assert.deepEqual(held.fieldFor([TABLE]), {})
  assert.deepEqual(held.fieldFor(undefined), {})
  assert.deepEqual(held.fieldFor(asked), { explanationHeld: true })
  held.show(asked)
  assert.deepEqual(held.fieldFor(asked), {})
  assert.deepEqual(
    held.fieldFor([
      figureFrom(
        {
          id: 'tries',
          kind: 'place-your-bets',
          title: 'What the last try finds',
          point: 'The reason in other words.',
          question: 'What does the last try find?',
          stop: 8,
          fact: 'tries',
          guesses: ['7', '9'],
        },
        STOPS,
      ),
    ]),
    {},
  )
  assert.deepEqual(held.fieldFor([...asked, betOn('delay', 5)]), {
    explanationHeld: true,
  })
  held.reset()
  assert.deepEqual(held.fieldFor(asked), { explanationHeld: true })
})
