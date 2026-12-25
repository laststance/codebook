import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  declarationSourceOf,
  definitionLinesOf,
} from '../utils/definitionLinesOf'

// Bug: a request cut for room kept a function and its comment, lost its `#[cfg(feature = "fast")]`, and said nothing of it.
test('an attribute or a decorator belongs to the definition below it, and the comment above it does not', () => {
  // Arrange
  const sources: [path: string, declaration: number, lines: string[]][] = [
    [
      'a.rs',
      2,
      [
        '/// Counts the rows.',
        '#[cfg(feature = "fast")]',
        'pub fn rows() -> usize {',
        '    5',
        '}',
      ],
    ],
    [
      'a.rs',
      2,
      [
        '// Chosen by eye.',
        '#[cfg(feature = "fast")]',
        'pub const ROWS: usize = 5;',
      ],
    ],
    [
      'a.py',
      2,
      ['# Kept.', '@cached(5)', 'def rows():', '    return 5', 'rows()'],
    ],
    ['a.ts', 1, ['// Chosen by eye.', 'export const ROWS = 5']],
  ]

  // Act
  const found = sources.map(([path, declaration, lines]) => {
    const definition = definitionLinesOf(
      declarationSourceOf({ path, lines }),
      declaration,
    )
    return [definition.lines, definition.neededLines]
  })

  // Assert
  assert.deepEqual(found, [
    [
      [0, 1, 2, 3, 4],
      [1, 2, 3, 4],
    ],
    [
      [0, 1, 2],
      [1, 2],
    ],
    [
      [0, 1, 2, 3],
      [1, 2, 3],
    ],
    [[0, 1], [1]],
  ])
})
