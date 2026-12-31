import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  describeReplayMoment,
  placeOfBrowserMoment,
} from '../utils/describeReplayMoment'

/** A page's recording of 9 s with two stops: the page stood at the first from 2 s to 3 s, at the second from 6 s to 7 s. */
const TWO_STOPS = {
  range: { endMs: 9_000 },
  historyTimeline: {
    status: 'mapped',
    gaps: [
      { startMs: 0, endMs: 2_000 },
      { startMs: 3_000, endMs: 6_000 },
      { startMs: 7_000, endMs: 9_000 },
    ],
    recordedPoints: [2_000, 6_000],
  },
} as const

for (const [presentedMs, stepLabel, expected] of [
  [2_000, 'Before database insert', 'Recorded state · Before database insert'],
  [2_000, undefined, 'Recorded state · stop 1 of 2'],
  [6_500, undefined, 'Recorded state · stop 2 of 2'],
  [4_000, undefined, 'Not recorded at this moment'],
  [9_000, 'The list shows it', 'Not recorded at this moment'],
  [1_000, undefined, 'Not recorded at this moment'],
] as const)
  // protects=the strip names another moment than the source and the debugger show, or claims recorded values between two stops; fails_when=a gap is named like a stop, or the stop's number counts the ones ahead; no_claim=which step stands for a moment.
  test(`a page's replay at ${presentedMs / 1_000} s ${stepLabel ? 'with a step' : 'without a step'} reads "${expected}"`, () => {
    // Arrange
    const place = placeOfBrowserMoment({ presentedMs, ...TWO_STOPS })

    // Act
    const words = describeReplayMoment({
      place,
      ...(stepLabel ? { stepLabel } : {}),
    })

    // Assert
    assert.equal(words, expected)
  })

for (const [state, moment, expected] of [
  [
    'at a line of output',
    { place: { kind: 'event', name: 'recorded output' } },
    'Recorded output',
  ],
  [
    'at an answer a step stands for',
    {
      place: { kind: 'event', name: 'recorded response' },
      stepLabel: 'The server answers 201',
    },
    'Recorded response · The server answers 201',
  ],
  [
    'on its way to a stop',
    {
      place: { kind: 'state', name: 'stop 2 of 4' },
      stepLabel: 'Of the moment before',
      isPending: true,
    },
    'Loading stop 2 of 4…',
  ],
  [
    'at a stop whose source is not proven',
    { place: { kind: 'missing', name: 'stop 2 of 4' } },
    'Not recorded at this moment',
  ],
  [
    'at an operation whose step has the same title',
    {
      place: { kind: 'event', name: 'operation 1 · Save as draft · failed' },
      stepLabel: 'Save as draft',
    },
    'Operation 1 · Save as draft · failed',
  ],
  [
    'at an operation whose step has a title of its own',
    {
      place: { kind: 'event', name: 'operation 1 · Save as draft' },
      stepLabel: 'Save',
    },
    'Operation 1 · Save as draft · Save',
  ],
  [
    'in front of its first event',
    { place: undefined },
    'Before the first recorded moment',
  ],
] as const)
  // protects=the strip counts lines of output as stops, or names a moment that is not shown yet; fails_when=every event reads as a recorded state; no_claim=what each kind of replay calls its events.
  test(`a replay ${state} reads "${expected}"`, () => {
    // Arrange, Act
    const words = describeReplayMoment(moment)

    // Assert
    assert.equal(words, expected)
  })

// protects=an old recording claims that its source was not recorded, or names a stop it cannot know; fails_when=an unknown timeline is read as one without gaps; no_claim=which versions wrote such recordings.
test('a recording that does not tell what it recorded beside the picture reads "Recorded application"', () => {
  // Arrange
  const place = placeOfBrowserMoment({
    presentedMs: 2_000,
    range: { endMs: 9_000 },
    historyTimeline: { status: 'unknown' },
  })

  // Act
  const words = describeReplayMoment({ place })

  // Assert
  assert.equal(words, 'Recorded application')
})

// protects=the strip names a moment while nothing is shown; fails_when=a replay without a shown position gets a place; no_claim=what the page says meanwhile.
test('a recording that shows nothing yet has no moment', () => {
  // Arrange, Act
  const place = placeOfBrowserMoment({ ...TWO_STOPS })

  // Assert
  assert.equal(place, undefined)
})
