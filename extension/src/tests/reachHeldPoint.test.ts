import assert from 'node:assert/strict'
import { test } from 'node:test'

import { defer } from './utils/defer'
import { reachHeldPoint } from './utils/reachHeldPoint'

// Value: protects=a test that holds a native step and acts only once the editor reached it; fails_when=the wait returns before the hold started, so the test acts on a state the editor never reached; why_new=Cycle 0161 final-range review (CodeRabbit CLI, F10 and F16); seam=reachHeldPoint; no_claim=which native step a hold names
test('waits for the held point until the editor reaches it', async () => {
  // Arrange
  const held = defer<void>()
  let hasReturned = false
  const waiting = reachHeldPoint(held.promise, 'the held frame').then(() => {
    hasReturned = true
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(hasReturned, false)

  // Act
  held.resolve()
  await waiting

  // Assert
  assert.equal(hasReturned, true)
})

// Value: protects=a test whose held point is never reached failing with the name of that point instead of waiting for the runner's limit; fails_when=the wait has no budget, so an operation that never reaches the hold leaves the test, its `finally` and the harness's close pending until the runner stops the file; why_new=Cycle 0161 final-range review (CodeRabbit CLI, F10 and F16); seam=reachHeldPoint; no_claim=the length of the default budget
test('fails naming the held point when the editor never reaches it within the budget', async () => {
  // Arrange
  const never = defer<void>()

  // Act
  const waiting = reachHeldPoint(
    never.promise,
    'the first paint',
    undefined,
    60,
  )

  // Assert
  await assert.rejects(waiting, /Timed out waiting for the first paint/)
})

// Value: protects=a test whose operation ends before it reached the hold failing at once with that fact; fails_when=the wait goes on until its budget after the operation resolved, or reports only a timeout, so the answer to why the hold was not reached is lost; why_new=Cycle 0161 final-range review (CodeRabbit CLI, F10 and F16); seam=reachHeldPoint; no_claim=what the operation itself did
test('fails at once when the operation ends without reaching the held point', async () => {
  // Arrange
  const never = defer<void>()
  const operation = defer<void>()
  const startedAtMs = performance.now()

  // Act
  const waiting = reachHeldPoint(
    never.promise,
    'the held frame',
    operation.promise,
  )
  operation.resolve()

  // Assert: far below the default budget of 10 s.
  await assert.rejects(
    waiting,
    /The operation ended before it reached the held frame/,
  )
  assert.ok(performance.now() - startedAtMs < 2_000)
})

// Value: protects=the error of an operation that fails before the hold reaching the test as that error; fails_when=the wait swallows the operation's failure and reports a timeout, so a test names no cause for the missing hold; why_new=Cycle 0161 final-range review (CodeRabbit CLI, F10 and F16); seam=reachHeldPoint; no_claim=how the operation reports its failure
test('fails with the error of an operation that rejects before the held point', async () => {
  // Arrange
  const never = defer<void>()
  const operation = defer<void>()

  // Act
  const waiting = reachHeldPoint(
    never.promise,
    'the held frame',
    operation.promise,
  )
  operation.reject(new Error('Application ownership changed.'))

  // Assert
  await assert.rejects(waiting, /Application ownership changed\./)
})

// Value: protects=a hold reached by an operation that ended in the same turn counting as reached; fails_when=an operation that resolved just after the hold started is reported as ended before it, so a passing test fails; why_new=Cycle 0161 final-range review (CodeRabbit CLI, F10 and F16); seam=reachHeldPoint; no_claim=the order the editor settles two promises in
test('counts the held point as reached when the operation ends after the hold started', async () => {
  // Arrange
  const held = defer<void>()
  const operation = defer<void>()

  // Act
  const waiting = reachHeldPoint(
    held.promise,
    'the held frame',
    operation.promise,
  )
  held.resolve()
  operation.resolve()

  // Assert
  await assert.doesNotReject(waiting)
})
