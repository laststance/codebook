import assert from 'node:assert/strict'
import { test } from 'node:test'

import { lastLineBeforeNextSwiftBlock } from '../utils/lastLineBeforeNextSwiftBlock'

// Protects from: the run waiting for its test inside a nested function, in the next test or behind a condition, and naming that as the test's body.
test('a test is waited for only on lines that run straight after its first statement', () => {
  // Arrange
  const source = `run("P1") { expect in
    let side = 258
    // Act
    let bytes = pixels(side)
    func pixel(_ column: Int) -> Int {
        return bytes[column]
    }
    expect(pixel(1))
}
run("P2") {
    let only = 1
}
run("P3") {
    let limit = 2
    check(
        limit,
        with: { $0 }
    )
}
run("P4") {
    let a = 1
    let b = 2
    go(a, b)
}
func runAll() {
    run("P5") {
        let c = 1 }
    other()
    run("P6") { let d = 1 }
    other()
}
`

  // Act
  const beforeAFunction = lastLineBeforeNextSwiftBlock(source, 2)
  const nothingAfter = lastLineBeforeNextSwiftBlock(source, 11)
  const beforeAClosureArgument = lastLineBeforeNextSwiftBlock(source, 14)
  const toTheEnd = lastLineBeforeNextSwiftBlock(source, 21)
  const afterATestThatEndsOnTheLine = lastLineBeforeNextSwiftBlock(source, 27)
  const afterATestOfOneLine = lastLineBeforeNextSwiftBlock(source, 29)
  const outsideATest = lastLineBeforeNextSwiftBlock('let a = 1\ngo(a)\n', 1)

  // Assert
  assert.equal(beforeAFunction, 4)
  assert.equal(nothingAfter, undefined)
  assert.equal(beforeAClosureArgument, undefined)
  assert.equal(toTheEnd, 23)
  assert.equal(afterATestThatEndsOnTheLine, undefined)
  assert.equal(afterATestOfOneLine, undefined)
  assert.equal(outsideATest, undefined)
})
