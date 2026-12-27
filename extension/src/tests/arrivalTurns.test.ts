import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ArrivalTurns } from '../utils/arrivalTurns'

/** Does a piece of work in its turn, as a capture of a stop does. */
async function inTurn(
  turns: ArrivalTurns,
  done: string[],
  name: string,
): Promise<void> {
  const turn = turns.take()
  if (turn.earlier) await turn.earlier
  done.push(name)
  turn.end()
}

// protects=the order of the recorded stops when one in the middle ends before its values are read: what comes behind it still waits for the one before it; fails_when=the third overtakes the first through the second; no_claim=how long a read takes
test('work given up early lets nothing behind it overtake what came before it', async () => {
  // Arrange
  const turns = new ArrivalTurns()
  const done: string[] = []
  const first = turns.take()
  const second = turns.take()

  // Act
  const third = inTurn(turns, done, 'third')
  second.end()
  await new Promise((resolve) => setImmediate(resolve))
  const beforeTheFirst = [...done]
  done.push('first')
  first.end()
  await third

  // Assert
  assert.deepEqual(beforeTheFirst, [])
  assert.deepEqual(done, ['first', 'third'])
})

// protects=the run that has one stop at a time, as every run has with one thread: its captures wait for nobody; fails_when=a turn waits behind work that is over; no_claim=the order of overlapping work
test('work that arrives when nothing is under way waits for nothing', async () => {
  // Arrange
  const turns = new ArrivalTurns()
  turns.take().end()
  await new Promise((resolve) => setImmediate(resolve))

  // Act
  const turn = turns.take()

  // Assert
  assert.equal(turn.earlier, undefined)
})
