import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ArrivalOrderedOutput } from '../utils/arrivalOrderedOutput'

/**
 * Prints three lines on both channels, `gapMs` apart, and lets every timer fire at its time, over a clock that goes on by 0.3 ms at each look from then on.
 * @returns What was shown once no timer is left, in order.
 * @example shownAfterEveryTimer(0.6) // => ['stdout: 1 …', …]
 */
function shownAfterEveryTimer(gapMs: number): string[] {
  let nowMs = 0,
    lookMs = 0
  const timers: { atMs: number; fire: () => void }[] = []
  const shown: string[] = []
  const output = new ArrivalOrderedOutput({
    masks: {},
    // Every line is shorter than what may be the beginning of a value, so each waits for its limit.
    knownValues: {
      mask: (text) => text,
      holdback: () => 40,
      forms: () => [],
      onWithheld: () => undefined,
    },
    elapsedMs: () => (nowMs += lookMs),
    schedule: (fire, delayMs) => {
      const timer = { atMs: nowMs + delayMs, fire }
      timers.push(timer)
      return () => void timers.splice(timers.indexOf(timer), 1)
    },
    delivery: {
      deliver: (channel, text) =>
        void (text && shown.push(`${channel}: ${text}`)),
      attempt: (step) => step(),
      tail: () => '',
      settled: async () => undefined,
      failure: () => undefined,
    },
  })
  const stdout = output.channel('stdout'),
    stderr = output.channel('stderr')
  stdout.write('1 for the guest\n')
  nowMs += gapMs
  stderr.write('2 cannot save\n')
  nowMs += gapMs
  stdout.write('3 closes the cart\n')
  lookMs = 0.3
  // A timer that was left out would leave a line behind; one that comes again and again would not end.
  for (let turn = 0; turn < 20 && timers.length > 0; turn++) {
    const timer = timers.shift()!
    nowMs = Math.max(nowMs, timer.atMs)
    timer.fire()
  }
  return shown
}

// protects=the last lines of a server that then stays quiet, in the output pane and in the replay's order: each is shown a second after it came, at whatever moment the clock passes that second; fails_when=the queue looks at the clock twice in one turn, finds the line first not late and then late, and sets no timer for it; no_claim=a real process (nodeServerCarriedValues.test.ts)
test('lines that a server prints within a moment of each other are all shown a second later, whenever that second ends', () => {
  // Arrange: gaps from nothing to 4 ms, so the limit of the second line falls before, between and behind the looks at the clock.
  const gapsMs = Array.from({ length: 41 }, (_, step) => step / 10)

  // Act
  const lastLines = gapsMs.map((gapMs) => shownAfterEveryTimer(gapMs).at(-1))

  // Assert
  assert.deepEqual(
    lastLines,
    gapsMs.map(() => 'stdout: 3 closes the cart\n'),
  )
})
