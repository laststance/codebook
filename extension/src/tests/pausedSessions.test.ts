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

// Value: protects=a resume or step request counts the session as asked to run on at once, while its running clock stands still until the adapter answers: a refused answer leaves the session paused as if it had not been asked, and an accepted one ends the pause then; fails_when=the request alone ends the pause, so the clock counts the time a learner's pause still holds the test after a refused Continue, or a refused answer leaves the session counted as asked to run on; why_new=Cycle 0156 /gstack-ship pass 1 (outside voice): the tracker ended a pause at the request and never heard the adapter's answer; seam=none; no_claim=which requests and answers the run passes in (ownedNodeTestRunBun tests)
test('a resume the adapter refuses leaves the session paused with its clock still, and an accepted one ends the pause', () => {
  // Arrange
  let nowMs = 1_000
  const paused = new PausedSessions(() => nowMs)
  const startedMs = paused.runningClockMs('session-1')
  nowMs = 1_100
  paused.pause('session-1')

  // Act
  nowMs = 1_200
  paused.requestResume('session-1', 7)
  const pausedWhileAsked = paused.has('session-1')
  nowMs = 1_250
  paused.settleResume('session-1', 7, false)
  const pausedAfterRefusal = paused.has('session-1')
  nowMs = 3_100
  paused.requestResume('session-1', 8)
  nowMs = 3_150
  paused.settleResume('session-1', 8, true)
  nowMs = 3_400

  // Assert
  assert.deepEqual(
    {
      pausedWhileAsked,
      pausedAfterRefusal,
      pausedAfterAcceptance: paused.has('session-1'),
    },
    {
      pausedWhileAsked: false,
      pausedAfterRefusal: true,
      pausedAfterAcceptance: false,
    },
  )
  assert.equal(paused.runningClockMs('session-1') - startedMs, 350)
})

// Value: protects=an accepted answer that comes after the next pause arrived ends no pause, and an answer to a request that was no resume or step leaves the pause alone; fails_when=the late answer ends the newer pause (the run then takes a paused test for a running one and counts its pause as running time), or any successful answer, a stack read's among them, ends a pause; why_new=Cycle 0156 /gstack-ship pass 1 (outside voice): a pause now ends at the adapter's answer, which an adapter may send after the stop the resume led to; seam=none; no_claim=the order in which js-debug sends a Continue's answer and the next stop
test('an accepted answer that comes after the next pause ends no pause, and an answer to another request changes nothing', () => {
  // Arrange
  let nowMs = 0
  const paused = new PausedSessions(() => nowMs)
  paused.pause('session-1')
  paused.requestResume('session-1', 7)

  // Act
  nowMs = 100
  paused.pause('session-1')
  nowMs = 150
  paused.settleResume('session-1', 7, true)
  paused.settleResume('session-1', 9, true)
  nowMs = 1_000

  // Assert
  assert.equal(paused.has('session-1'), true)
  assert.equal(paused.runningClockMs('session-1'), 0)
})

// Value: protects=extension/src/utils/pausedSessions.ts:94:pending-continue-counted-resumed: a pause is still under way for remainsPaused while a Continue of it waits for the adapter's answer and after the adapter refused it, and ends at an accepted answer or a continued event, while has answers false from the request on, so a caller that must not send a second Continue still learns of the request; fails_when=remainsPaused answers false from the request on (the wait before a Bun test's release then lets the test run on while the adapter can still refuse the Continue), stays true after an accepted answer or a continued event, or has no longer answers false while the request waits; why_new=Cycle 0156 /gstack-ship pass 2 (Codex structured review): PausedSessions had only has, which takes a Continue's request for the end of the pause; seam=none; no_claim=which requests and answers the run passes in (ownedNodeTestRunBun tests)
test('a pause stays under way while its Continue waits for the adapter’s answer and after a refusal, and ends at an accepted answer or a continued event', () => {
  // Arrange
  const paused = new PausedSessions(() => 0)
  paused.pause('session-1')

  // Act
  paused.requestResume('session-1', 7)
  const whileUnanswered = {
    remainsPaused: paused.remainsPaused('session-1'),
    has: paused.has('session-1'),
  }
  paused.settleResume('session-1', 7, false)
  const afterRefusal = paused.remainsPaused('session-1')
  paused.requestResume('session-1', 8)
  paused.settleResume('session-1', 8, true)
  const afterAcceptance = paused.remainsPaused('session-1')
  paused.pause('session-1')
  paused.resume('session-1')
  const afterContinuedEvent = paused.remainsPaused('session-1')

  // Assert
  assert.deepEqual(
    { whileUnanswered, afterRefusal, afterAcceptance, afterContinuedEvent },
    {
      whileUnanswered: { remainsPaused: true, has: false },
      afterRefusal: true,
      afterAcceptance: false,
      afterContinuedEvent: false,
    },
  )
})
