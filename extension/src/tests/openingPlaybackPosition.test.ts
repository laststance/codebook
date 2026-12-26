import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { SavedFigure } from '../replayFigures/resolveExplainer'
import {
  openingOfRecording,
  openingPlaybackPosition,
} from '../utils/openingPlaybackPosition'

/** A recording of nine seconds whose first frame came after 310 ms. */
const RECORDING = {
  header: { startedMs: 0 },
  entries: [
    { type: 'gap', elapsedMs: 40 },
    { type: 'frame', elapsedMs: 310 },
    { type: 'frame', elapsedMs: 900 },
  ],
  endMs: 9_000,
  lastVerifiedMs: 9_000,
}
/** The same recording without a frame. */
const FRAMELESS = { ...RECORDING, entries: [{ type: 'gap', elapsedMs: 40 }] }
const STOPS = [{ elapsedMs: 5_000 }, { elapsedMs: 2_400 }]

// protects=a browser replay opens at 0.00 s on an empty pane with "No application frame was received at this position.", while every other replay opens at its first stop (seen natively).
test('a browser replay the learner never moved opens at its first stop, else at its first frame', () => {
  assert.equal(openingPlaybackPosition(RECORDING, STOPS, undefined), 2_400)
  assert.equal(openingPlaybackPosition(RECORDING, [], undefined), 310)
  // The study of this replay cannot be read.
  assert.equal(openingPlaybackPosition(RECORDING, undefined, undefined), 310)
  // The recording broke off before its only stop.
  assert.equal(
    openingPlaybackPosition(RECORDING, [{ elapsedMs: 9_500 }], undefined),
    310,
  )
  assert.equal(openingPlaybackPosition(FRAMELESS, [], undefined), undefined)
})

// protects=the learner's place is lost, or a replay that an earlier version saved at 0.00 s keeps opening on the empty pane.
test('a browser replay opens where the learner left it, unless nothing was recorded by then', () => {
  assert.equal(openingPlaybackPosition(RECORDING, STOPS, 700), 700)
  assert.equal(openingPlaybackPosition(RECORDING, STOPS, 0), 2_400)
  assert.equal(openingPlaybackPosition(FRAMELESS, STOPS, 1_200), 2_400)
  assert.equal(openingPlaybackPosition(FRAMELESS, [], 1_200), 1_200)
})

// Value: protects=the learner who guesses what a browser recording holds, and the one who had moved it behind the answer; fails_when=it opens at the stop with the answer although the learner never went there, takes Codebook's own earlier opening for their place, or gives up a place they left; why_new=Cycle 0213, Replay acceptance 4; seam=none
test('a browser replay that asks opens at the last frame before its answer, or where the learner left it', () => {
  // Arrange
  const askAbout = (...answerMoments: number[]): SavedFigure[] => [
    {
      kind: 'place-your-bets',
      id: 'guess',
      title: 'How many',
      point: 'Counted twice.',
      question: 'How many?',
      fact: 'count',
      choices: ['1', '2'],
      recorded: 1,
      answer: {
        stop: 1,
        moment: 2_400,
        time: '2.40 s',
        place: 'a.ts:1',
        wholePlace: 'src/a.ts:1',
      },
      answerMoments,
    },
  ]
  const opening = (
    saved: { positionMs: number; isOfLearner: boolean } | undefined,
    figures: SavedFigure[],
    index = RECORDING,
  ) => openingOfRecording({ index, stops: STOPS, saved, figures })
  const leftAt = (positionMs: number) => ({ positionMs, isOfLearner: true })
  const openedAt = (positionMs: number) => ({ positionMs, isOfLearner: false })

  // Act and assert: nobody moved it yet; the first stop stands at 2.4 s.
  const ownOpening = { positionMs: 900, isOwnOpening: true }
  assert.deepEqual(opening(undefined, askAbout(2_400)), ownOpening)
  // Codebook itself opened it there before the question was asked.
  assert.deepEqual(opening(openedAt(2_400), askAbout(2_400)), ownOpening)
  // The learner went to the answer, or behind it.
  assert.deepEqual(opening(leftAt(2_400), askAbout(2_400)), {
    positionMs: 2_400,
    isOwnOpening: false,
  })
  assert.deepEqual(opening(leftAt(3_000), askAbout(2_400)), {
    positionMs: 3_000,
    isOwnOpening: false,
  })
  // The first stop does not hold the answer.
  assert.deepEqual(opening(undefined, askAbout(5_000)), {
    positionMs: 2_400,
    isOwnOpening: true,
  })
  // Nothing was recorded before the answer.
  assert.deepEqual(
    opening(undefined, askAbout(2_400), { ...FRAMELESS, entries: [] }),
    { positionMs: 0, isOwnOpening: true },
  )
  // Without a question a replay opens as it always did.
  assert.equal(opening(openedAt(2_400), []).positionMs, 2_400)
  assert.equal(opening(leftAt(700), []).positionMs, 700)
})
