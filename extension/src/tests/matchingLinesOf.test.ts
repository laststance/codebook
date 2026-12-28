import assert from 'node:assert/strict'
import { test } from 'node:test'

import { matchingLinesOf } from '../utils/matchingLinesOf'

test('the lines of a question come in the order of what they say: declarations of its names, uses of its names, then its words', () => {
  // Arrange
  const source = {
    path: 'src/rows.py',
    lines: [
      'rows = 5',
      'total = load_rows(save_rows())',
      'print(load_rows())',
      '# saves the rows of a table',
      'def save_rows():',
      'def load_rows():',
      'preload_rows()',
      'pass',
    ],
    identifiers: ['load_rows', 'store.save_rows', 'save_rows'],
  }

  // Act
  const { declaring, holding } = matchingLinesOf(source, ['rows', 'table'])

  // Assert: a name counts only as a whole one, a word also inside a longer one.
  assert.deepEqual(declaring, [5, 4])
  assert.deepEqual(holding, [1, 2, 3, 0, 6])
})
