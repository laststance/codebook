import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ExtensionPauseSet } from '../chromeExtensionPauseSet'
import { isExtensionStopDue } from '../utils/isExtensionStopDue'

/** Tells whether a promise has settled by the end of this turn. */
async function hasSettled(promise: Promise<unknown>): Promise<boolean> {
  let isSettled = false
  void promise.then(() => (isSettled = true))
  await new Promise((resolve) => setImmediate(resolve))
  return isSettled
}

// Value: protects=everything that waits for an unpaused extension also waits for a stop that nobody has read yet, and is told when it is over; fails_when=the set reads as running until the pause is opened, or says nothing at the end; seam=the set; no_claim=who tells it (extensionApiServer.test.ts)
test('a stop that is still being read pauses the run without a pause to continue, and its end is told', () => {
  // Arrange
  const pauses = new ExtensionPauseSet()
  const told: boolean[] = []
  pauses.onChange(() => told.push(pauses.isPaused()))
  // Act
  pauses.noteArrival('api-server:7')
  const whileRead = {
    isPaused: pauses.isPaused(),
    hasDeclaredPause: pauses.hasDeclaredPause(),
    listed: pauses.list().length,
  }
  pauses.settleArrival('api-server:7')
  // A stop that was settled already changes nothing.
  pauses.settleArrival('api-server:7')
  // Assert
  assert.deepEqual(whileRead, {
    isPaused: true,
    hasDeclaredPause: false,
    listed: 0,
  })
  assert.deepEqual(told, [true, false])
})

// Value: protects=a wait for stops that are still read ends with the last of them, and with the run; fails_when=it ends with the first one, or hangs in a run that was stopped; seam=the set; no_claim=nothing
test('the wait for stops that are still being read ends with the last one, or as the run ends', async () => {
  // Arrange
  const pauses = new ExtensionPauseSet()
  const run = new AbortController()
  pauses.noteArrival('api-server:1')
  pauses.noteArrival('api-server:2')
  const waiting = pauses.untilArrivalsAreRead(run.signal)
  // Act
  pauses.settleArrival('api-server:1')
  const afterFirst = await hasSettled(waiting)
  pauses.settleArrival('api-server:2')
  const afterLast = await hasSettled(waiting)
  pauses.noteArrival('api-server:3')
  const waitingAtStop = pauses.untilArrivalsAreRead(run.signal)
  run.abort()
  const afterStop = await hasSettled(waitingAtStop)
  const withoutArrivals = await hasSettled(
    new ExtensionPauseSet().untilArrivalsAreRead(new AbortController().signal),
  )
  // Assert
  assert.deepEqual(
    { afterFirst, afterLast, afterStop, withoutArrivals },
    {
      afterFirst: false,
      afterLast: true,
      afterStop: true,
      withoutArrivals: true,
    },
  )
})

// Value: protects=each stop pauses in the operation that it names, by one rule for the extension and its server; fails_when=a stop without an operation pauses in the opening, one of the opening pauses after it, or any stop pauses before the extension opens; seam=the rule; no_claim=how a run counts its operations
test('a stop is due in its own operation, and one without an operation from the first moment after the opening', () => {
  // Arrange
  const beforeOpening = undefined
  const opening = { operation: 0, isReady: false }
  const ready = { operation: 0, isReady: true }
  const firstPress = { operation: 1, isReady: true }
  const moments = [beforeOpening, opening, ready, firstPress]
  // Act
  const dueOf = (afterClick: number | undefined): boolean[] =>
    moments.map((moment) => isExtensionStopDue(afterClick, moment))
  // Assert
  assert.deepEqual(dueOf(0), [false, true, true, false])
  assert.deepEqual(dueOf(1), [false, false, false, true])
  assert.deepEqual(dueOf(undefined), [false, false, true, true])
})
