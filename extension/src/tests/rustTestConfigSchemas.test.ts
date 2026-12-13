import assert from 'node:assert/strict'
import { test } from 'node:test'

import { z } from 'zod'

import { rustTestConfigSchema } from '../rustTestConfigSchemas'

/**
 * The node of a JSON schema at a path of keys, or `undefined` when one is missing.
 * @example schemaNodeAt({ properties: { a: { description: 'x' } } }, ['properties', 'a', 'description']) // => 'x'
 */
function schemaNodeAt(node: unknown, keys: readonly string[]): unknown {
  let current = node
  for (const key of keys) {
    if (typeof current !== 'object' || current === null) return undefined
    current = Object.entries(current).find(([name]) => name === key)?.[1]
  }
  return current
}

/** A valid declaration of one Rust unit test with one stop; each test changes one field. */
function declaration(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    adapter: 'cargo-test',
    book: {
      bookId: 'rust-book',
      revision: 1,
      nodeId: 'closest-match',
      anchorIndex: 0,
    },
    testFile: 'crates/types/src/levenshtein.rs',
    testHash: 'a'.repeat(64),
    testName: 'levenshtein::tests::closest_match_finds_typo',
    source: {
      path: 'crates/types/src/levenshtein.rs',
      hash: 'a'.repeat(64),
      line: 18,
      column: 9,
    },
    inspections: [{ path: 'typo', mode: 'value', required: true }],
    ...overrides,
  }
}

/** The messages of the issues a refused declaration reports. */
function refusalMessages(input: unknown): string[] {
  const result = rustTestConfigSchema.safeParse(input)
  assert.equal(result.success, false, 'the declaration was accepted')
  return result.error?.issues.map((issue) => issue.message) ?? []
}

// protects=the declared shape a chat sends for one Rust test (package, lib target, test file, exact test name, a stop with inspections, an additional stop) parses unchanged; fails_when=a field of the accepted shape is refused or dropped; no_claim=that the files exist (the planner checks them)
test('accepts a declaration of one Rust test with its package, target and two stops', () => {
  // Arrange
  const input = declaration({
    package: 'fallow-types',
    target: { kind: 'lib' },
    additionalStops: [
      {
        path: 'crates/types/src/levenshtein.rs',
        hash: 'b'.repeat(64),
        line: 5,
        column: 13,
        anchorIndex: 1,
        inspections: [{ path: 'candidate', mode: 'value', required: true }],
      },
    ],
  })

  // Act
  const parsed = rustTestConfigSchema.parse(input)

  // Assert
  assert.deepEqual(parsed, input)
})

// protects=only a .rs file can be the test file, so Cargo never compiles or Codebook never hashes another kind of file as the test; fails_when=the .rs refinement is removed; no_claim=a .rs file that is not compiled
test('refuses a test file that is not a Rust source file', () => {
  // Arrange
  const input = declaration({ testFile: 'crates/types/src/levenshtein.py' })

  // Act
  const messages = refusalMessages(input)

  // Assert
  assert.deepEqual(messages, ['Select a Rust source file ending with ".rs".'])
})

// protects=a stop path that starts with "-" never reaches a Cargo or lldb argument where it could read as a flag; fails_when=the leading-dash refinement is removed; no_claim=other flag injection routes (the argv is shell-free)
test('refuses a stop path that begins with a dash', () => {
  // Arrange
  const input = declaration({
    source: {
      path: '-crates.rs',
      hash: 'a'.repeat(64),
      line: 18,
      column: 9,
    },
  })

  // Act
  const messages = refusalMessages(input)

  // Assert
  assert.deepEqual(messages, ['A Rust source file path cannot begin with "-".'])
})

// protects=a bin or integration-test target is selected by its Cargo name, so `--bin`/`--test` never get an empty value; fails_when=the name requirement for non-lib kinds is removed; no_claim=that the name exists in the package (the planner checks it)
test('refuses a bin target declared without its Cargo target name', () => {
  // Arrange
  const input = declaration({ target: { kind: 'bin' } })

  // Act
  const messages = refusalMessages(input)

  // Assert
  assert.deepEqual(messages, [
    'Target kind "bin" requires its Cargo target name.',
  ])
})

// protects=the exact libtest name passed after `--exact` holds no whitespace, so it stays one argument naming one test; fails_when=the test-name pattern allows whitespace; no_claim=that the test exists (the `--list` check proves it)
test('refuses a test name holding whitespace', () => {
  // Arrange
  const input = declaration({ testName: 'levenshtein::tests closest' })

  // Act
  const messages = refusalMessages(input)

  // Assert
  assert.equal(messages.length, 1)
  assert.match(messages[0] ?? '', /no whitespace or leading "-"/)
})

// protects=a test name starting with "-" can never be read by libtest as one of its flags; fails_when=the test-name pattern allows a leading dash; no_claim=libtest's own parsing
test('refuses a test name that begins with a dash', () => {
  // Arrange
  const input = declaration({ testName: '--include-ignored' })

  // Act
  const messages = refusalMessages(input)

  // Assert
  assert.equal(messages.length, 1)
  assert.match(messages[0] ?? '', /no whitespace or leading "-"/)
})

// protects=the `codebook://help/rust-test` schema tells a chat what a Rust stop's inspections read (the paused function's locals and arguments), for the first stop and each additional stop, and carries no JavaScript callback advice; fails_when=a Rust inspections field reuses the node-test description; no_claim=how a chat follows the description
test('the Rust inspections description names locals and arguments and no JavaScript callback', () => {
  // Arrange
  const jsonSchema = z.toJSONSchema(rustTestConfigSchema, { io: 'input' })

  // Act
  const descriptions = [
    schemaNodeAt(jsonSchema, ['properties', 'inspections', 'description']),
    schemaNodeAt(jsonSchema, [
      'properties',
      'additionalStops',
      'items',
      'properties',
      'inspections',
      'description',
    ]),
  ]

  // Assert
  for (const description of descriptions) {
    assert.ok(typeof description === 'string', 'the field has no description')
    assert.match(description, /locals or arguments/)
    assert.match(description, /before the stop's line runs/)
    assert.doesNotMatch(description, /forEach/)
  }
})

// protects=the Rust inspections keep the node-test validation: a stop of type inspections only is refused with the same rule; fails_when=the Rust description replaces the schema's checks; no_claim=every inspection rule (the shared schema's tests)
test('refuses a stop whose inspections are all of mode type', () => {
  // Arrange
  const input = declaration({
    inspections: [{ path: 'typo', mode: 'type', required: true }],
  })

  // Act
  const messages = refusalMessages(input)

  // Assert
  assert.equal(messages.length, 1)
  assert.match(messages[0] ?? '', /declares only type inspections/)
})

// protects=a run declares at most 8 stops (the source and 7 additional ones), the bound every owned run shares; fails_when=the additionalStops maximum is raised or removed; no_claim=the bound's value itself
test('refuses a declaration with more stops than a run may hold', () => {
  // Arrange
  const extraStop = {
    path: 'crates/types/src/levenshtein.rs',
    hash: 'b'.repeat(64),
    line: 5,
    column: 13,
    anchorIndex: 1,
    inspections: [{ path: 'candidate', mode: 'value', required: true }],
  }
  const input = declaration({
    additionalStops: Array.from({ length: 8 }, () => extraStop),
  })

  // Act
  const messages = refusalMessages(input)

  // Assert
  assert.deepEqual(messages, ['Too big: expected array to have <=7 items'])
})

// protects=a Rust local or field named like a JavaScript word (`export`, `import`, `class`, `function`, `default`, `new`, `this`) can be required at a stop, in the first stop and in an additional one: a Rust value is read by its name from the debugger's lists, never as an expression; fails_when=the Rust inspections reuse the JavaScript path rule, whose reserved roots refuse these names; no_claim=whether the paused function holds such a name, which the run reports as unavailable
test('accepts a Rust inspection whose root is a JavaScript reserved word', () => {
  // Arrange
  const input = declaration({
    inspections: [
      { path: 'export.is_type_only', mode: 'value', required: true },
      { path: 'import', mode: 'value', required: false },
      { path: 'class', mode: 'value', required: false },
      { path: 'function', mode: 'value', required: false },
    ],
    additionalStops: [
      {
        path: 'crates/types/src/levenshtein.rs',
        hash: 'b'.repeat(64),
        line: 5,
        column: 13,
        anchorIndex: 1,
        inspections: [
          { path: 'default', mode: 'value', required: true },
          { path: 'new', mode: 'value', required: false },
          { path: 'this.package', mode: 'value', required: false },
        ],
      },
    ],
  })

  // Act
  const parsed = rustTestConfigSchema.parse(input)

  // Assert
  assert.deepEqual(parsed, input)
})

// protects=a Rust field named `constructor` or `prototype` (a syntax tree of JavaScript written in Rust has both) is read like any field; fails_when=the JavaScript rule against prototype access is applied to Rust paths; no_claim=JavaScript profiles, which keep that rule
test('accepts a Rust inspection path through a field named constructor or prototype', () => {
  // Arrange
  const input = declaration({
    inspections: [
      { path: 'class.constructor.span', mode: 'value', required: true },
      { path: 'node.prototype', mode: 'value', required: false },
    ],
  })

  // Act
  const parsed = rustTestConfigSchema.parse(input)

  // Assert
  assert.deepEqual(parsed, input)
})

// protects=a Rust inspection path stays a short list of names: more than four segments is refused with a sentence that says what a path may be; fails_when=the Rust path rule loses its segment limit; no_claim=the limit's value
test('refuses a Rust inspection path of five segments', () => {
  // Arrange
  const input = declaration({
    inspections: [{ path: 'a.b.c.d.e', mode: 'value', required: true }],
  })

  // Act
  const messages = refusalMessages(input)

  // Assert
  assert.deepEqual(messages, [
    'Use up to 4 Rust identifiers joined by dots (letters, digits and "_", none starting with a digit), for example `order.customer`.',
  ])
})

// protects=a Rust inspection path holds Rust identifiers only: a dollar sign, a dash, an empty segment, a tuple index and a call are each refused with the same sentence, so no text other than names reaches the debugger's lists; fails_when=the path pattern admits another character; no_claim=tuple fields, which this version cannot require
test('refuses a Rust inspection path that holds more than Rust identifiers', () => {
  // Arrange
  const paths = ['$scope', 'a-b', 'a..b', 'pair.0', 'items.len()', '0abc']

  // Act
  const messages = paths.map((path) =>
    refusalMessages(
      declaration({ inspections: [{ path, mode: 'value', required: true }] }),
    ),
  )

  // Assert
  const sentence =
    'Use up to 4 Rust identifiers joined by dots (letters, digits and "_", none starting with a digit), for example `order.customer`.'
  assert.deepEqual(messages, [
    [sentence],
    [sentence],
    [sentence],
    [sentence],
    [sentence],
    [sentence],
  ])
})
