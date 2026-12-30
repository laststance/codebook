import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createStatementLineRule } from '../utils/createStatementLineRule'

/** What each later line is to a stop declared at a place: `true` for the stop itself. */
function acceptedLines(
  lines: readonly string[],
  declared: { line: number; column: number },
  path = 'src/db.ts',
): number[] {
  const rule = createStatementLineRule(
    { path, text: lines.join('\n') },
    declared,
  )
  return lines.flatMap((_text, index) =>
    index + 1 > declared.line && rule.accepts(index + 1) ? [index + 1] : [],
  )
}

/** A database query as an application writes it, inside a transaction and with a callback of its own. */
const QUERY = [
  'export async function rename(id: string, title: string) {',
  '  return db.transaction(async (tx) =>',
  '    one(',
  '      await tx',
  '        // the row',
  '        .update(activities)',
  '        .set({ title })',
  '        .where((row) =>',
  '          eq(row.id, id),',
  '        ),',
  '    ),',
  '  )',
  '}',
  'export const later = 1',
]

// Value: protects=the stop of a database query whose first line cannot stop: every later line of the chain is that stop, and the callback inside it, the next statement and the function around it are not; fails_when=a line is taken by its distance, or a line of another function counts; why_new=a server run accepted the declared line alone; seam=the rule over the text of a TypeScript source
test('a stop on the first line of a chain of calls may stand on the later lines of that chain and nowhere else', () => {
  // Arrange
  const declaredAtAwait = { line: 4, column: 7 }
  const declaredBeforeTheCode = { line: 4, column: 1 }

  // Act
  const fromAwait = acceptedLines(QUERY, declaredAtAwait)
  const fromTheIndent = acceptedLines(QUERY, declaredBeforeTheCode)

  // Assert
  assert.deepEqual(fromAwait, [5, 6, 7, 8, 10, 11])
  assert.deepEqual(fromTheIndent, fromAwait)
})

// Value: protects=a stop on a line that holds no code of its own: the next statement is another one, so its values are never told as those of the declared line; fails_when=a comment, a head of a function or a condition, or a closing bracket lends its stop to the statement behind it; why_new=the rule is new; seam=the rule over the text of a TypeScript source
test('a stop on a comment, on a head or behind the last statement does not move into the next statement', () => {
  // Arrange
  const lines = [
    'function load(id: string) {',
    '  // reads the row',
    '  const row = read(id)',
    '  if (',
    '    row &&',
    '    row.isOpen',
    '  ) {',
    '    close(row)',
    '  }',
    '  for (',
    '    let turn = 0;',
    '    turn < 3;',
    '    turn++',
    '  )',
    '    say(turn)',
    '  return row',
    '}',
  ]

  // Act
  const accepted = [
    acceptedLines(lines, { line: 1, column: 1 }),
    acceptedLines(lines, { line: 2, column: 3 }),
    acceptedLines(lines, { line: 3, column: 3 }),
    acceptedLines(lines, { line: 4, column: 3 }),
    acceptedLines(lines, { line: 10, column: 3 }),
  ]

  // Assert
  assert.deepEqual(accepted, [
    // Its own closing bracket, and the comment, where nothing can stop.
    [2, 17],
    [17],
    [],
    [5, 6, 7, 9],
    [11, 12, 13, 14],
  ])
})

// Value: protects=a source nobody can judge: it moves no stop; fails_when=a guess of the parser, a file of another language or a missing source accepts another line; why_new=the rule is new; seam=the rule over broken and missing texts
test('a source that cannot be read, or that the run does not have, moves no stop', () => {
  // Arrange
  const broken = createStatementLineRule(
    { path: 'src/db.ts', text: 'await tx\n  .update(\n' },
    { line: 1, column: 1 },
  )
  const missing = createStatementLineRule(undefined, { line: 1, column: 1 })

  // Act
  const moves = [broken, missing].map((rule) => rule.moveTo({ line: 2 }))
  const accepted = [broken, missing].map((rule) => rule.accepts(2))

  // Assert
  assert.deepEqual(moves, ['unreadable', 'unreadable'])
  assert.deepEqual(accepted, [false, false])
})

// Value: protects=a stop on an exported value that begins on the next line is known as that stop; fails_when=the word `export` makes a statement of its own, so the run takes the pause for somebody else's; why_new=outside check of Cycle 0214, seen with Node's own inspector; seam=the rule over the text
test('a stop on an exported declaration may stand on the later lines of its value', () => {
  // Arrange, Act, Assert
  assert.deepEqual(
    acceptedLines(['export const link =', '  String(1)', 'say(link)'], {
      line: 1,
      column: 1,
    }),
    [2],
  )
  assert.deepEqual(
    acceptedLines(['export function read() {', '  return 1', '}'], {
      line: 1,
      column: 1,
    }),
    [],
  )
})

// Value: protects=the most usual stop of a component, its `return (`: the element below it is that stop, and what the element's callbacks and the next function return is not; fails_when=a component's file is not read, or a callback inside the element counts as the component; why_new=tests and extensions follow the rule now, and their components stop there; seam=the rule over the text of a component
test('a stop on the `return (` of a component may stand on the lines of its element, but not in a callback inside it', () => {
  // Arrange
  const component = [
    'export function Table({ rows }: { rows: string[] }) {',
    '  return (',
    '    <table>',
    '      {rows.map((row) => (',
    '        <Row key={row}>{row}</Row>',
    '      ))}',
    '    </table>',
    '  )',
    '}',
    'const Row = (props: object) => <tr {...props} />',
  ]

  // Act
  const accepted = acceptedLines(
    component,
    { line: 2, column: 3 },
    'src/table.tsx',
  )

  // Assert
  assert.deepEqual(accepted, [3, 4, 7, 8])
})
