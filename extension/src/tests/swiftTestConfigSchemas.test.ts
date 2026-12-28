import assert from 'node:assert/strict'
import { test } from 'node:test'

import { swiftTestConfigSchema } from '../swiftTestConfigSchemas'

/** A valid declaration of one Swift test with one stop; each test changes one field. */
function declaration(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    adapter: 'swiftc-command',
    book: {
      bookId: 'price-book',
      revision: 1,
      nodeId: 'discount',
      anchorIndex: 0,
    },
    command: 'scripts/unit-tests',
    testFile: 'Tests/main.swift',
    testHash: 'b'.repeat(64),
    testName: 'P2',
    testLine: 13,
    source: {
      path: 'Sources/Price.swift',
      hash: 'a'.repeat(64),
      line: 8,
      column: 5,
    },
    inspections: [{ path: 'cut', mode: 'value', required: true }],
    ...overrides,
  }
}

/** A valid declaration of one test of a package; each test changes one field. */
function packageDeclaration(overrides: Record<string, unknown> = {}) {
  const { version, book, source, inspections } = declaration()
  return {
    version,
    adapter: 'swift-package',
    book,
    packageRoot: 'packages/pricing',
    testName: 'PriceTests.DiscountTests/testCutsPrice',
    source,
    inspections,
    ...overrides,
  }
}

/** The messages of the issues a refused declaration reports. */
function refusalMessages(input: unknown): string[] {
  const result = swiftTestConfigSchema.safeParse(input)
  assert.equal(result.success, false, 'the declaration was accepted')
  return result.error?.issues.map((issue) => issue.message) ?? []
}

// Protects from: a chat's plain declaration of one Swift test is refused, or a field of it is dropped.
test('a declaration that names the command, the test and one stop is accepted unchanged', () => {
  // Arrange
  const input = declaration()

  // Act
  const parsed = swiftTestConfigSchema.parse(input)

  // Assert
  assert.deepEqual(parsed, input)
})

// Protects from: a name that `swift test list` prints is refused before the package is built.
test('a declaration that names a package and a test of it is accepted unchanged, for every form of name the runner prints', () => {
  for (const testName of [
    'PriceTests.DiscountTests/testCutsPrice',
    'PriceTests.DiscountSuite/cutsPrice(percent:)',
    'PriceTests.cutsPrice()',
    'PriceTests.Outer/Inner/deep()',
    'PriceTests.`a price is never negative`()',
    '料金.割引/安くなる()',
  ]) {
    // Arrange
    const input = packageDeclaration({ testName })

    // Act
    const parsed = swiftTestConfigSchema.parse(input)

    // Assert
    assert.deepEqual(parsed, input)
  }
})

// Protects from: a run that builds a whole package for a name no runner prints, or that takes a field of the other adapter without a word.
test('a package declaration is refused for a name without its test target, for a folder outside the repository and for a command', () => {
  assert.match(
    refusalMessages(packageDeclaration({ testName: 'testCutsPrice' }))[0] ?? '',
    /the whole name as `swift test list` prints it/,
  )
  assert.equal(
    refusalMessages(packageDeclaration({ packageRoot: '../other' })).length,
    1,
  )
  assert.deepEqual(
    refusalMessages(packageDeclaration({ command: 'scripts/unit-tests' })),
    ['Unrecognized key: "command"'],
  )
})

// Protects from: a chat cannot ask for an element of an array, a field of a tuple or a name in another script, all of which the debugger lists.
test('a stop can ask for a property, a tuple field, an array element and a name in Japanese', () => {
  // Arrange
  const paths = ['self.count', 'pair.0', 'rows.[0].name', '値段']

  // Act
  const parsed = swiftTestConfigSchema.parse(
    declaration({
      inspections: paths.map((path) => ({
        path,
        mode: 'value',
        required: true,
      })),
    }),
  )

  // Assert
  assert.deepEqual(
    parsed.inspections.map((inspection) => inspection.path),
    ['self.count', 'pair.0', 'rows.[0].name', '値段'],
  )
})

// Protects from: an expression with side effects is read as a value path.
test('a stop cannot ask for a call, a subscript or an operator', () => {
  for (const path of ['rows.removeAll()', 'rows[0]', 'a + b', '0.name'])
    assert.deepEqual(
      refusalMessages(
        declaration({ inspections: [{ path, mode: 'value', required: true }] }),
      ),
      [
        'Use up to 4 names joined by dots, for example `order.customer`, `pair.0` or `rows.[0]`.',
      ],
    )
})

// Protects from: a stop in a file the Swift compiler never reads, or a path the command would read as an option.
test('a test file that is no Swift file and a command that starts with a dash are refused', () => {
  assert.deepEqual(refusalMessages(declaration({ testFile: 'Tests/main.m' })), [
    'Select a Swift source file ending with ".swift".',
  ])
  assert.deepEqual(refusalMessages(declaration({ command: '-rf' })), [
    'The path cannot begin with "-".',
  ])
})

// Protects from: a run with no value to explain at a stop.
test('a stop that asks only for a type is refused', () => {
  // Arrange
  const input = declaration({
    inspections: [{ path: 'cut', mode: 'type', required: true }],
  })

  // Act
  const messages = refusalMessages(input)

  // Assert
  assert.equal(messages.length, 1)
  assert.match(messages[0] ?? '', /declares only type inspections/)
})
