import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createSwiftTestLineFinder } from '../utils/createSwiftTestLineFinder'

/** The lines a finder keeps of an output. */
function linesNaming(testName: string, output: readonly string[]): string[] {
  const finder = createSwiftTestLineFinder(testName)
  for (const line of output) finder.read(line)
  return finder.lines()
}

// Protects from: the result of test U152 quoted as the result of U15.
test('a result quotes the lines of the declared test and not of one with a longer name', () => {
  // Arrange
  const output = [
    '  ✓ U15 keeps the price',
    '  ✗ U152 cuts the price',
    '  ✓ AU15 another',
    '  ✓ U15𝒜 a letter of two code units makes a longer name',
    '  ✓ 𝒜U15 so does one before it',
    'done: U15, U16',
  ]

  // Act
  const lines = linesNaming('U15', output)

  // Assert
  assert.deepEqual(lines, ['  ✓ U15 keeps the price', 'done: U15, U16'])
})

// Protects from: a test named by its function never being found, because the name ends in a sign.
test('a test named by its function is found in the output', () => {
  assert.deepEqual(
    linesNaming('adds(_:)', [
      'Test adds(_:)() passed',
      'Test loads(_:) passed',
    ]),
    ['Test adds(_:)() passed'],
  )
})
