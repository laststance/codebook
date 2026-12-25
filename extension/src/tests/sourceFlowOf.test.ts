import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sourceFlowOf } from '../utils/sourceFlowOf'

/** The function of each line, by the line it begins on and its name; `-` for a line outside every function. */
const functionsOf = (lines: string[], path: string): string[] => {
  const flow = sourceFlowOf(lines, path)
  return lines.map((_line, index) => {
    const found = flow.functionAt(index + 1)
    return found ? `${found.firstLine} ${found.name ?? '?'}` : '-'
  })
}

// Value: protects=the reader of a tour: two lines count as one call only when they run in one function; fails_when=a block of an `if`, a type, an object or a bracket in a text is taken for a function, or a method, an arrow function or parameters over several lines are not recognised; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:230); seam=none (the real tokens)
test('the function a line runs in is told by the tokens of TypeScript, not by its brackets', () => {
  // Act
  const functions = functionsOf(
    [
      'export default async function Page({',
      '  query,',
      '}: { query: string }) {',
      '  const send = useCallback((term: string) => {',
      "    if (term !== '{') {",
      '      replace(term)',
      '    }',
      '  }, [])',
      '  const options = { a: 1 }',
      '  return send',
      '}',
      'export const config = {',
      '  authorized({ auth }): boolean {',
      '    return auth',
      '  },',
      '}',
    ],
    'app/page.tsx',
  )

  // Assert
  assert.deepEqual(functions, [
    '-',
    '-',
    '-',
    '1 Page',
    '4 send',
    '4 send',
    '4 send',
    '4 send',
    '1 Page',
    '1 Page',
    '1 Page',
    '-',
    '-',
    '13 authorized',
    '13 authorized',
    '-',
  ])
})

// Value: protects=the same reader in the other languages of a Wiki; fails_when=a function of Rust, Swift, Go, shell or Python is not recognised or an arm of a match is taken for one; why_new=Cycle 0198; seam=none (the real tokens)
test('the function a line runs in is told in Rust, Swift, Go, shell and Python', () => {
  // Act
  const functions = [
    functionsOf(
      [
        'fn run(x: i32) -> Result<(), E> {',
        '  match x {',
        '    1 => {',
        '      go()',
        '    }',
        '  }',
        '}',
      ],
      'src/main.rs',
    )[3],
    functionsOf(
      [
        'func open(_ door: Door) throws -> Bool {',
        '  guard door.isShut else { return true }',
        '}',
      ],
      'Sources/Door.swift',
    )[1],
    functionsOf(
      ['func (s *Server) Handle(w Writer) error {', '  return nil', '}'],
      'server.go',
    )[1],
    functionsOf(['build() {', '  return 1', '}'], 'scripts/dw')[1],
    functionsOf(
      [
        'class A:',
        '    def load(self):',
        '        if self.a:',
        '            return 1',
      ],
      'a.py',
    )[3],
  ]

  // Assert
  assert.deepEqual(functions, [
    '1 run',
    '1 open',
    '1 Handle',
    '1 build',
    '2 load',
  ])
})

// Value: protects=the reader of a tour: a line that ended its function is known as one; fails_when=a bracket or a word in a text or a comment decides, a property or a method named return counts, or a return over several lines ends too early; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:230); seam=none (the real tokens)
test('a return and a throw are found where they are statements, with the lines they reach', () => {
  // Arrange
  const lines = [
    'function work(rows) {',
    "  const text = 'return {'",
    '  // return early',
    '  const options = { return: 1 }',
    '  rows.map((row) => { return row })',
    "  return '{';",
    '  return rows.map((row) => ({',
    '    ...row,',
    '  }))',
    '  return rows',
    '    .length',
    '  throw stop',
    '  rows.return(1)',
    '}',
  ]
  const flow = sourceFlowOf(lines, 'src/work.ts')

  // Act
  const exits = lines.map((line, index) => {
    const exit = flow.exitIn({ line: index + 1, has: line.trim() })
    return exit ? `${exit.line}-${exit.lastLine}` : '-'
  })

  // Assert
  assert.deepEqual(exits, [
    '-',
    '-',
    '-',
    '-',
    '-',
    '6-6',
    '7-9',
    '-',
    '-',
    '10-11',
    '-',
    '12-12',
    '-',
    '-',
  ])
})

// Value: protects=the author of a tour whose path passes a guard, and the reader of one that does not; fails_when=a guard whose return the author cited lets the path go on, one whose condition alone is cited ends it, or a lit return below its condition counts as passed; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:236); seam=none (the real tokens)
test('a guard ends its function only where the cited piece reaches its return', () => {
  // Arrange
  const flow = sourceFlowOf(
    [
      'function load(user) {',
      '  if (!user) return null',
      '  if (!user.name) {',
      '    return undefined',
      '  }',
      '  log(user)',
      '  if (user.isOld) return 0',
      '  return user.name',
      '}',
    ],
    'src/load.ts',
  )

  // Act
  const ends = [
    flow.exitIn({ line: 2, has: 'if (!user)' }),
    flow.exitIn({ line: 2, has: 'if (!user) return null' }),
    flow.exitIn({ line: 2, has: 'return null' }),
    flow.exitIn({ line: 3, has: 'if (!user.name) {' }),
    flow.exitIn({ line: 3, endLine: 5, has: 'if (!user.name) {' }),
    flow.exitIn({ line: 6, endLine: 7, has: 'log(user)' }),
  ].map((exit) => exit?.line)

  // Assert
  assert.deepEqual(ends, [undefined, 2, 2, undefined, 4, 7])
})

// Value: protects=the reader of a tour that enters a function again; fails_when=the declaration of a function, its name in a text or another function counts as its call, or the call by an element does not; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:236); seam=none (the real tokens)
test('a cited line calls a function when it writes its name with brackets or as an element', () => {
  // Arrange
  const lines = [
    'function Row(props) {',
    '  return Row.name',
    '}',
    'const a = Row({ id: 1 })',
    'const b = <Row id={1} />',
    "const c = 'Row(1)'",
    'const d = [Row]',
  ]
  const flow = sourceFlowOf(lines, 'src/row.tsx')

  // Act
  const calls = lines.map((line, index) =>
    flow.isCallIn({ line: index + 1, has: line }, 'Row'),
  )

  // Assert
  assert.deepEqual(calls, [false, false, false, true, true, false, false])
})

// Value: protects=the reader of a Decision Table: yes and no are not swapped where the line itself tells; fails_when=a negation is read the wrong way round, or a condition that is only part of the line's, or a line with two returns, is judged; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:178); seam=none (the real tokens)
test('a line tells what the piece of its own condition has to be for its return, and nothing about any other piece', () => {
  // Arrange
  const typescript = sourceFlowOf(
    [
      'function may(user, isOk) {',
      '  if (isOk) return 1',
      '  if (!(user)) { return 2 }',
      '  if (user && isOk) return 3',
      '  if (isOk) return 4; else return 5',
      '  return 6',
      '}',
    ],
    'src/may.ts',
  )
  const swift = sourceFlowOf(
    ['func may() {', '  guard isOk else { return }', '}'],
    'may.swift',
  )

  // Act
  const needed = [
    typescript.truthNeededBy({ line: 2, has: 'return 1' }, 'isOk'),
    typescript.truthNeededBy({ line: 2, has: 'if (isOk)' }, 'isOk'),
    typescript.truthNeededBy({ line: 3, has: 'return 2' }, 'user'),
    typescript.truthNeededBy({ line: 3, has: 'return 2' }, '!user'),
    typescript.truthNeededBy({ line: 4, has: 'return 3' }, 'isOk'),
    typescript.truthNeededBy({ line: 5, has: 'return 5' }, 'isOk'),
    typescript.truthNeededBy({ line: 6, has: 'return 6' }, 'isOk'),
    swift.truthNeededBy({ line: 2, has: 'return' }, 'isOk'),
  ]

  // Assert
  assert.deepEqual(needed, [
    true,
    undefined,
    false,
    true,
    undefined,
    undefined,
    undefined,
    false,
  ])
})
