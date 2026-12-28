import assert from 'node:assert/strict'
import { test } from 'node:test'

import { swiftTestResultOf } from '../utils/swiftTestResultOf'

/** What a run saw of a test that ended without a word. */
const SEEN = {
  isOfPackage: true,
  hasRunnerStartedIt: false,
  hasPaused: false,
  exitCode: 0,
  testLines: [],
}

// Protects: the learner hears that a test never started, and is not told that it ran past its stops.
test('a test of a Swift package counts as reached by the word of its runner or by a pause, and else not', () => {
  // Act / Assert
  assert.equal(swiftTestResultOf(SEEN).testReached, false)
  assert.equal(
    swiftTestResultOf({ ...SEEN, hasRunnerStartedIt: true }).testReached,
    true,
  )
  assert.equal(
    swiftTestResultOf({ ...SEEN, hasPaused: true }).testReached,
    true,
  )
})

// Protects: a program that holds many tests can pause in another one's code, which says nothing of the declared test.
test('a test in a program of the project counts as reached only once its own function was entered', () => {
  // Arrange
  const seen = { ...SEEN, isOfPackage: false, hasPaused: true }

  // Act
  const without = swiftTestResultOf(seen)
  const entered = swiftTestResultOf({
    ...seen,
    testFunction: 'PriceTests.testAddsTwoPrices()',
    exitCode: 1,
    testLines: ['testAddsTwoPrices failed'],
  })

  // Assert
  assert.deepEqual(without, { testReached: false, exitCode: 0, testLines: [] })
  assert.deepEqual(entered, {
    testReached: true,
    testFunction: 'PriceTests.testAddsTwoPrices()',
    exitCode: 1,
    testLines: ['testAddsTwoPrices failed'],
  })
})
