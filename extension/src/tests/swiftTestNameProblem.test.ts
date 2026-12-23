import assert from 'node:assert/strict'
import { test } from 'node:test'

import { scanSwiftBlocks } from '../utils/scanSwiftBlocks'
import { swiftTestNameProblem } from '../utils/swiftTestNameProblem'

import { SWIFT_TESTS_SOURCE } from './utils/swiftRepositoryFixture'

/** Asks for a name at the line that holds `marker`. */
function problemAt(
  text: string,
  testName: string,
  marker: string,
): string | undefined {
  const testLine =
    text.split('\n').findIndex((line) => line.includes(marker)) + 1
  assert.ok(testLine > 0, marker)
  return swiftTestNameProblem(text, { testName, testLine })
}

// Protects from: the values of one test being recorded, and the output of another being quoted, under one name.
test('the name of the test before or after the declared line is refused, and the name of the test around it is taken', () => {
  // Act
  const ownName = swiftTestNameProblem(SWIFT_TESTS_SOURCE, {
    testName: 'P2',
    testLine: 13,
  })
  const nameBefore = swiftTestNameProblem(SWIFT_TESTS_SOURCE, {
    testName: 'P1',
    testLine: 13,
  })
  const nameAfter = swiftTestNameProblem(SWIFT_TESTS_SOURCE, {
    testName: 'P2',
    testLine: 8,
  })

  // Assert
  assert.equal(ownName, undefined)
  assert.equal(
    nameBefore,
    '"P1" is the name of the test at line 7, not of the one that holds line 13.',
  )
  assert.equal(
    nameAfter,
    '"P2" is the name of the test at line 12, not of the one that holds line 8.',
  )
})

// Protects from: a project whose tests are written in another shape being refused, or its neighbour's name being taken there.
test('tests as functions, as pairs in a list, over several lines and with a setup closure are told apart', () => {
  // Arrange
  const source = `
func testAdds() throws {
    let first = 1
}
func testRemoves() throws {
    let second = 2
}
let list: [(String, () -> Bool)] = [
    ("P3", {
        let third = 3
        return third == 3
    }), ("P4", {
        let fourth = 4
        return fourth == 4
    }),
]
suite.run(
    "P5",
    "a title with { and ) and \\(list.map { $0.0 }.joined()) in it",
    setup: { reset() }
) { expect in
    // The first statement comes after a comment.
    let fifth = 5
}
for test in [testAdds, testRemoves] { try test() }
`
  const tests = [
    ['testAdds', 'let first'],
    ['testRemoves', 'let second'],
    ['P3', 'let third'],
    ['P4', 'let fourth'],
    ['P5', 'let fifth'],
  ] as const

  // Act
  const taken = tests.map(
    ([name], index) =>
      tests
        .filter(([, marker]) => problemAt(source, name, marker) === undefined)
        .map(([taker]) => taker)
        .join() === tests[index]?.[0],
  )

  // Assert
  assert.deepEqual(taken, [true, true, true, true, true])
})

// Protects from: a title that speaks of another test, or a comment over a group, choosing that test.
test('a name that is only mentioned at the test is taken only while no other test has it', () => {
  // Arrange
  const source = `
// P1 to P3: discounts.
func priceTests() {
    run("P1", "keeps the price") {
        let first = 1
    }
    run("P2", "cuts more than P1") {
        let second = 2
    }
    // issue 31
    run("P3", "rounds") {
        let third = 3
    }
}
`

  // Act
  const another = problemAt(source, 'P1', 'let second')
  const onlyHere = problemAt(source, 'issue 31', 'let third')
  const partOfAName = problemAt(source, 'P', 'let third')

  // Assert
  assert.equal(
    another,
    '"P1" also stands before the test at line 4, so it does not say which test you mean; use the name that only the test at line 8 has.',
  )
  assert.equal(onlyHere, undefined)
  assert.match(partOfAName ?? '', /does not name the test that holds line 12/)
})

// Protects from: a brace in a string, a comment or a regular expression moving the end of a test.
test('braces in strings, comments and regular expressions open no block', () => {
  // Arrange
  const source = `
let a = "{ \\(names.map { $0 }.count) {"
let b = #"raw { \\( { "# + """
  many { lines \\"""
  """
/* one { /* two { */ still { */
// line {
let c = text.split(/[{]"/), d = 4 / 2 / 1, e = #/ { "x" /#
func only() { }
`

  // Act
  const { blocks, isBalanced } = scanSwiftBlocks(source)

  // Assert
  assert.equal(isBalanced, true)
  assert.deepEqual(
    blocks.map(({ open, close }) => source.slice(open, close)),
    ['{ $0 }', '{ }'],
  )
})
