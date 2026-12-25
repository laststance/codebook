import assert from 'node:assert/strict'
import { test } from 'node:test'

import { declarationSourceOf } from '../utils/definitionLinesOf'
import { memberLinesOf, ownMemberLinesOf } from '../utils/memberLinesOf'

// Bug: a line of the same name inside a method, a nested object or behind the owner's end was taken for the member.
test('a member stands directly in the body of its owner, in braces and by indentation', () => {
  // Arrange
  const sources: [path: string, lines: string[]][] = [
    [
      'a.ts',
      [
        'export const Limits = {',
        '  inner: { ROWS: 92 },',
        '  read() {',
        '    const ROWS = 93',
        '  },',
        '  ROWS: 5,',
        '}',
        'export const ROWS = 91',
      ],
    ],
    ['a.ts', ['const Limits = { COLUMNS: 3, ROWS: 5 }', 'const ROWS = 91']],
    [
      'a.swift',
      ['enum Limits', '{', '  static let ROWS = 5', '}', 'let ROWS = 91'],
    ],
    [
      'a.py',
      [
        'class Limits:',
        '    def read(self):',
        '        ROWS = 92',
        '',
        '    ROWS = 5',
        'ROWS = 91',
      ],
    ],
    ['a.ts', ['const Limits = readLimits()', 'const other = { ROWS: 91 }']],
  ]

  // Act
  const found = sources.map(([path, lines]) =>
    memberLinesOf(declarationSourceOf({ path, lines }), 'Limits', 'ROWS'),
  )

  // Assert
  assert.deepEqual(found, [[5], [0], [2], [4], []])
})

// Bug: `this.ROWS` was explained with a constant of the module instead of the field of its class.
test('a name after this or self is a member of the type around the line, and of nothing else', () => {
  // Arrange
  const sources: [path: string, useLine: number, lines: string[]][] = [
    [
      'a.ts',
      4,
      [
        'const ROWS = 91',
        'class Table {',
        '  ROWS = 5',
        '  show() {',
        '    return show(this.ROWS)',
        '  }',
        '}',
      ],
    ],
    [
      'a.ts',
      3,
      [
        'const ROWS = 91',
        'class Table {',
        '  show() {',
        '    return this.ROWS',
        '  }',
        '}',
      ],
    ],
    [
      'a.py',
      4,
      [
        'ROWS = 91',
        'class Table:',
        '    ROWS = 5',
        '    def show(self):',
        '        return self.ROWS',
      ],
    ],
    ['a.ts', 1, ['const ROWS = 91', 'show(this.ROWS)']],
    // A word of a type in the head of a method or a loop opens no type.
    [
      'a.py',
      4,
      [
        'class Table:',
        '    ROWS = 5',
        '    def show(self, record):',
        '        for object in record:',
        '            show(self.ROWS)',
      ],
    ],
  ]

  // Act
  const found = sources.map(([path, useLine, lines]) =>
    ownMemberLinesOf(declarationSourceOf({ path, lines }), 'ROWS', useLine),
  )

  // Assert
  assert.deepEqual(found, [[2], [], [2], [], [1]])
})
