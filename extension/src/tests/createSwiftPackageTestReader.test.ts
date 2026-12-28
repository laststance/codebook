import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createSwiftPackageTestReader } from '../utils/createSwiftPackageTestReader'

/** What a reader keeps of an output. */
function read(testName: string, output: readonly string[]) {
  const reader = createSwiftPackageTestReader(testName)
  for (const line of output) reader.read(line)
  return { lines: reader.lines(), hasStarted: reader.hasStarted() }
}

// Protects from: a replay that does not say whether an XCTest test passed, or that quotes the lines of its class as the test's.
test('the lines of XCTest about the declared test are quoted, its own failure among them, and not those of its class', () => {
  // Act
  const result = read('PriceTests.DiscountTests/testCutsPrice', [
    "Test Suite 'DiscountTests' started at 2026-12-28 09:00:00.000.",
    "Test Case '-[PriceTests.DiscountTests testCutsPrice]' started.",
    '/repo/Tests.swift:9: error: -[PriceTests.DiscountTests testCutsPrice] : XCTAssertEqual failed: ("150") is not equal to ("160")',
    "Test Case '-[PriceTests.DiscountTests testCutsPrice]' failed (0.021 seconds).",
    '	 Executed 1 test, with 1 failure (0 unexpected) in 0.021 (0.022) seconds',
  ])

  // Assert
  assert.equal(result.hasStarted, true)
  assert.deepEqual(result.lines, [
    "Test Case '-[PriceTests.DiscountTests testCutsPrice]' started.",
    '/repo/Tests.swift:9: error: -[PriceTests.DiscountTests testCutsPrice] : XCTAssertEqual failed: ("150") is not equal to ("160")',
    "Test Case '-[PriceTests.DiscountTests testCutsPrice]' failed (0.021 seconds).",
  ])
})

// Protects from: a titled Swift Testing test reads as never reached, because its lines hold the title and not the name.
test('the lines of Swift Testing are quoted also when they hold the test’s title, without those of the run, the suite and each argument', () => {
  // Act
  const result = read('PriceTests.DiscountSuite/cutsPrice(percent:)', [
    '◇ Test run started.',
    '◇ Suite DiscountSuite started.',
    '◇ Test "a discount cuts the price" started.',
    '◇ Test case passing 1 argument percent → 25 to "a discount cuts the price" started.',
    '✘ Test "a discount cuts the price" recorded an issue with 1 argument percent → 25 at Tests.swift:18:9: Expectation failed: (price → 40) == 41',
    '✘ Test "a discount cuts the price" with 2 test cases failed after 0.002 seconds with 1 issue.',
    '✘ Suite DiscountSuite failed after 0.002 seconds with 1 issue.',
    '✘ Test run with 1 test in 1 suite failed after 0.002 seconds with 1 issue.',
  ])

  // Assert
  assert.equal(result.hasStarted, true)
  assert.deepEqual(result.lines, [
    '◇ Test "a discount cuts the price" started.',
    '✘ Test "a discount cuts the price" recorded an issue with 1 argument percent → 25 at Tests.swift:18:9: Expectation failed: (price → 40) == 41',
    '✘ Test "a discount cuts the price" with 2 test cases failed after 0.002 seconds with 1 issue.',
  ])
})

// Protects from: a test that is switched off is explained as one that ran and passed, because the program's exit code is 0.
test('a test that is switched off did not start, and its line says so', () => {
  // Act
  const result = read('PriceTests.later()', [
    '◇ Test run started.',
    '➜ Test later() skipped: "waits for the new prices"',
    '✔ Test run with 1 test in 0 suites passed after 0.001 seconds.',
  ])

  // Assert
  assert.equal(result.hasStarted, false)
  assert.deepEqual(result.lines, [
    '➜ Test later() skipped: "waits for the new prices"',
  ])
})

// Protects from: a test with many failures is quoted without the line that says how it ended.
test('of a long report the first seven lines and the last one are quoted', () => {
  // Arrange
  const issues = Array.from(
    { length: 20 },
    (_, index) => `✘ Test cuts() recorded an issue at A.swift:${index + 1}:9`,
  )

  // Act
  const { lines } = read('PriceTests.cuts()', [
    '◇ Test cuts() started.',
    ...issues,
    '✘ Test cuts() failed after 0.002 seconds with 20 issues.',
  ])

  // Assert
  assert.equal(lines.length, 8)
  assert.equal(lines[0], '◇ Test cuts() started.')
  assert.equal(lines[6], '✘ Test cuts() recorded an issue at A.swift:6:9')
  assert.equal(
    lines[7],
    '✘ Test cuts() failed after 0.002 seconds with 20 issues.',
  )
})
