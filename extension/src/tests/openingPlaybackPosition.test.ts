import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openingPlaybackPosition } from '../utils/openingPlaybackPosition'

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
