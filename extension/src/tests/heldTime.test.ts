import assert from 'node:assert/strict'
import { test } from 'node:test'

import { HeldTime } from '../utils/heldTime'

import { createManualClock } from './utils/createManualClock'

// protects=the time a learner reads as "stops held the server": two stops that stand at the same time held it once; fails_when=overlapping holds add up, or the time between them counts; no_claim=which stops overlap in a real server
test('stops that stand at the same time hold a request once', () => {
  // Arrange
  const clock = createManualClock()
  const held = new HeldTime(clock)
  held.start()

  // Act
  held.hold()
  clock.advance(1_000)
  held.hold()
  clock.advance(500)
  held.release()
  clock.advance(700)
  const whileOneStands = { settled: held.settledMs, total: held.totalMs }
  held.release()
  clock.advance(9_000)

  // Assert
  assert.deepEqual(whileOneStands, { settled: 0, total: 2_200 })
  assert.deepEqual(
    { settled: held.settledMs, total: held.totalMs },
    { settled: 2_200, total: 2_200 },
  )
})

// protects=a request sent behind a sign-in, or after another request's stop: only what held the server while it was out is its own; fails_when=a hold from before its first byte counts; no_claim=who starts the count
test('a hold counts for a request from its first byte on', () => {
  // Arrange
  const clock = createManualClock()
  const held = new HeldTime(clock)
  held.start()
  held.hold()
  clock.advance(4_000)

  // Act
  held.start()
  clock.advance(250)
  held.release()

  // Assert
  assert.equal(held.settledMs, 250)
})
