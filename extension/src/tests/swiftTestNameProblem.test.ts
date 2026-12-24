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

// Protects from: a flag that is asked in a test choosing another test, and a test refused because its own body asks for its name.
test('a condition names no test, and what stands inside a test is no other test', () => {
  // Arrange
  const source = `
run("P1") {
    let first = 1
}
run("P2") {
    if enabled("P1") {
        let second = 2
    }
}
run("adds", id: "U7") {
    let third = names.map { $0 }
    guard !names.contains(where: { $0 == "U7" }) else { return }
    if flag("U7", or: { false }) { step("U7") { go() } }
    for name in ["U7"] { check(name) }
    repeat { go() } while asks("U7")
}
run("P5") {
    switch kind {
    case .plain:
        if enabled("U8"),
           enabled("P3") {
            let fifth = 5
        }
    }
}
`

  // Act
  const flagOnTheLine = problemAt(source, 'P1', 'if enabled("P1")')
  const flagAroundTheLine = problemAt(source, 'P1', 'let second')
  const ownId = problemAt(source, 'U7', 'let third')
  const flagNobodyIsNamedBy = problemAt(source, 'P3', 'let fifth')

  // Assert
  const another =
    /^"P1" also stands before the test at line 2, so it does not say which test you mean/
  assert.match(flagOnTheLine ?? '', another)
  assert.match(flagAroundTheLine ?? '', another)
  assert.equal(ownId, undefined)
  assert.equal(flagNobodyIsNamedBy, undefined)
})

// Protects from: the title of a group, or a step inside a test, passing for the name of one of the group's tests.
test('a group’s title and a step’s title do not choose a test that has the name itself', () => {
  // Arrange
  const source = `
suite("P1 to P2") {
    run("P1") {
        let first = 1
    }
    run("P2") {
        step("P1") { prepare() }
        let second = 2
    }
}
let table = [
    "P3": {
        let third = 3
    },
    "P4": {
        let fourth = 4
    },
]
func shortTests() {
    run("P8") { one() }
    run("P9", "more than P8") { two() }
}
suite.run("P5", setup: { reset() }, body: {
    let fifth = 5
})
func testPrice(label: String = "P6") {
    let sixth = 6
}
`

  // Act
  const group = problemAt(source, 'P1', 'let second')
  const step = problemAt(source, 'P1', 'step("P1")')
  const onOneLine = problemAt(source, 'P8', 'two()')
  const taken = [
    problemAt(source, 'P1', 'let first'),
    problemAt(source, 'P3', 'let third'),
    problemAt(source, 'P4', 'let fourth'),
    problemAt(source, 'P5', 'let fifth'),
    problemAt(source, 'P8', 'one()'),
    problemAt(source, 'testPrice', 'let sixth'),
  ]
  const neighbour = problemAt(source, 'P3', 'let fourth')

  // Assert
  const nameOfTheFirst =
    /^"P1" is the name of the test at line 3, not of the one that holds line/
  assert.match(group ?? '', nameOfTheFirst)
  assert.match(step ?? '', nameOfTheFirst)
  assert.match(
    onOneLine ?? '',
    /^"P8" also stands before the test at line 20, so/,
  )
  assert.deepEqual(
    taken.filter((problem) => problem !== undefined),
    [],
  )
  assert.equal(
    neighbour,
    '"P3" is the name of the test at line 12, not of the one that holds line 16.',
  )
})

// Protects from: a runner's setup line choosing one of the tests it starts, an entry of a dictionary taking the name of the entry before it, and a test refused because its first step has a title.
test('a runner that only speaks of a test, the entry before it and a step in it do not decide which test is meant', () => {
  // Arrange
  const source = `
func runAll() {
    print("Preparing P1")
    check("P1") { one() }
    check("P2") { two() }
}
let table = [
    "P3": { three() },
    "P4": /* cuts */ {
        let fourth = 4
    },
]
run("P5") {
    step("warmup") { prepare() }
    step("P5") { go() }
}
suite("P6") {
    run("P6") { six() }
    run("P7") {
        let seventh = 7
    }
}
`

  // Act
  const runner = problemAt(source, 'P1', 'print("Preparing P1")')
  const entryBefore = problemAt(source, 'P3', 'let fourth')
  const ownEntry = problemAt(source, 'P4', 'let fourth')
  const firstStep = problemAt(source, 'P5', 'step("warmup")')
  const siblingInAGroupOfTheName = problemAt(source, 'P6', 'let seventh')

  // Assert
  assert.equal(
    runner,
    '"P1" also stands before the test at line 4, so it does not say which test you mean; use the name that only the test at line 3 has.',
  )
  assert.equal(
    entryBefore,
    '"P3" is the name of the test at line 8, not of the one that holds line 10.',
  )
  assert.equal(ownEntry, undefined)
  assert.equal(firstStep, undefined)
  assert.equal(
    siblingInAGroupOfTheName,
    '"P6" is the name of the test at line 18, not of the one that holds line 20.',
  )
})

// Protects from: a keyword that opens no block turning the next test into the body of a condition.
test('labels, members, directives and a repeat’s end are no control flow', () => {
  // Arrange
  const source = `
#if DEBUG
run("P1", for: 2, if: true) {
    let first = 1
}
#endif
repeat { go() } while asks("x")
run("P2") {
    let second = 2
}
let text = "\\(value.if) for"
queue.do("P3") {
    let third = 3
}
if ready { go() } else { stop() }
run("P4") {
    let fourth = 4
}
`

  // Act
  const { blocks } = scanSwiftBlocks(source)

  // Assert
  assert.deepEqual(
    blocks.map(({ open, isControlFlow }) => [
      source.slice(source.lastIndexOf('\n', open) + 1, open).trim(),
      isControlFlow,
    ]),
    [
      ['run("P1", for: 2, if: true)', false],
      ['repeat', true],
      ['run("P2")', false],
      ['queue.do("P3")', false],
      ['if ready', true],
      ['if ready { go() } else', true],
      ['run("P4")', false],
    ],
  )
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
