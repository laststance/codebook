import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PausedSessions } from '../utils/pausedSessions'

// protects=a session's running clock stands still from each pause to its resume, so a wait that reads it twice counts only the time the session could run between the readings, a pause that began and ended between them and the pause still under way left out; fails_when=the clock counts a pause that ended before the second reading, or the time of the pause under way; no_claim=when the run reports the transitions (ownedNodeTestRunBun tests)
test('a session’s running clock leaves out every pause between two readings, the one under way included', () => {
  // Arrange
  let nowMs = 1_000
  const paused = new PausedSessions(() => nowMs)
  const startedMs = paused.runningClockMs('session-1')

  // Act
  nowMs = 1_100
  paused.pause('session-1')
  nowMs = 3_100
  paused.resume('session-1')
  nowMs = 3_400
  paused.pause('session-1')
  nowMs = 4_400
  const runningMs = paused.runningClockMs('session-1') - startedMs

  // Assert
  assert.equal(runningMs, 400)
  assert.equal(paused.has('session-1'), true)
})

// protects=a pause reported again before its resume keeps the time it began, a resume of a running session banks nothing, and another session's pauses leave a session's clock alone; fails_when=a repeated report restarts the pause (its earlier part would count as running time), a resume without a pause subtracts time, or the clock is shared between sessions; no_claim=the order in which the editor delivers the events
test('a repeated pause report keeps the time its pause began, and pauses count only for their own session', () => {
  // Arrange
  let nowMs = 0
  const paused = new PausedSessions(() => nowMs)

  // Act
  paused.resume('session-1')
  nowMs = 100
  paused.pause('session-1')
  nowMs = 600
  paused.pause('session-1')
  nowMs = 900
  paused.resume('session-1')
  nowMs = 1_000

  // Assert
  assert.equal(paused.runningClockMs('session-1'), 200)
  assert.equal(paused.has('session-1'), false)
  assert.equal(paused.runningClockMs('session-2'), 1_000)
})
