import assert from 'node:assert/strict'
import { test } from 'node:test'

import { withWiderLines } from '../utils/widerWikiLines'

/** Makes a source of numbered lines of 100 characters, of which some are chosen. @example sourceOf(3, [0]).lines.length // => 3 */
function sourceOf(count: number, selectedLines: number[]) {
  return {
    lines: Array.from({ length: count }, (_, index) =>
      `line ${index + 1} `.padEnd(100, '.'),
    ),
    selectedLines,
  }
}

// Bug: of a build file of 117 lines the model got 80, and the answer said that omitted lines kept it from the point.
test('a chosen file that fits is brought whole', () => {
  // Arrange
  const buildFile = sourceOf(117, [0, 40, 41])

  // Act
  const [wider] = withWiderLines([buildFile], 65_536)

  // Assert
  assert.equal(wider!.selectedLines.length, 117)
  assert.equal(wider!.selectedLines[116], 116)
})

test('a file too long to fit gets the lines around the chosen ones, at most 320, and files that fit stay whole beside it', () => {
  // Arrange
  const testFile = sourceOf(3_000, [1_000, 2_000])
  const helper = sourceOf(120, [5])

  // Act
  const [longFile, shortFile] = withWiderLines([testFile, helper], 65_536)

  // Assert
  assert.equal(shortFile!.selectedLines.length, 120)
  assert.equal(longFile!.selectedLines.length, 320)
  assert.ok(longFile!.selectedLines.includes(930))
  assert.ok(longFile!.selectedLines.includes(1_070))
  assert.ok(longFile!.selectedLines.includes(1_930))
  assert.equal(longFile!.selectedLines.includes(1_500), false)
})

test('the files a question asks about get their lines before those that only fill up', () => {
  // Arrange: there is room for one of the two.
  const context = { ...sourceOf(200, [0]), role: 'context' as const }
  const asked = { ...sourceOf(200, [0]), role: 'asked' as const }

  // Act
  const [filling, askedAbout] = withWiderLines([context, asked], 31_000)

  // Assert
  assert.equal(askedAbout!.selectedLines.length, 200)
  assert.ok(filling!.selectedLines.length < 100)
})

test('a request without room keeps the chosen lines as they are', () => {
  // Arrange
  const source = sourceOf(500, [10, 20])

  // Act
  const [wider] = withWiderLines([source], 100)

  // Assert
  assert.deepEqual(wider!.selectedLines, [10, 20])
})
