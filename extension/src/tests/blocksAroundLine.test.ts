import assert from 'node:assert/strict'
import { test } from 'node:test'

import { blocksAroundLine, blockSourceOf } from '../utils/blocksAroundLine'

/** Lists the blocks around the first line that holds a text, each as its first and last line. */
function blocksAt(path: string, text: string, holding: string) {
  const lines = text.split('\n')
  return blocksAroundLine(
    blockSourceOf(lines, path),
    lines.findIndex((line) => line.includes(holding)),
  ).map(({ first, last }) => [first, last])
}

test('the blocks around a line go from its statement outwards to the outermost one', () => {
  // Act
  const inPython = blocksAt(
    'cart.py',
    'class Cart:\n    def add(self, item):\n        if item:\n            self.items.append(item)\n        return self\n\ndef other():\n    pass',
    'append',
  )
  const inTypeScript = blocksAt(
    'cart.ts',
    'export class Cart {\n  add(\n    item: Item,\n  ): Cart {\n    this.items.push(item)\n    return this\n  }\n}\nother()',
    'push',
  )

  // Assert
  assert.deepEqual(inPython, [
    [3, 3],
    [2, 3],
    [1, 4],
    [0, 4],
  ])
  assert.deepEqual(inTypeScript, [
    [4, 4],
    [1, 6],
    [0, 7],
  ])
})

test('a statement keeps its branches, its brace on the next line, its comment and its attributes', () => {
  // Act
  const branches = blocksAt(
    'a.ts',
    'start()\nif (ready) {\n  run()\n} else {\n  wait()\n}\nend()',
    'if (ready)',
  )
  const allman = blocksAt(
    'A.cs',
    '  int rows;\n\n  /// Adds one.\n  [Pure]\n  public int Add(\n      int value)\n  {\n      return value + 1;\n  }\n\n  int others;',
    'public int Add',
  )
  const comment = blocksAt(
    'a.py',
    'x = 1\n\n# Adds one.\n@pure\ndef add(value):\n    return value + 1\n',
    '# Adds one.',
  )

  // Assert
  assert.deepEqual(branches, [[1, 5]])
  assert.deepEqual(allman, [[2, 8]])
  assert.deepEqual(comment, [[2, 5]])
})

test('each object of a list is a block of its own', () => {
  // Act
  const blocks = blocksAt(
    'rows.json',
    '[\n  {\n    "id": 1\n  },\n  {\n    "id": 2\n  }\n]',
    '"id": 2',
  )

  // Assert
  assert.deepEqual(blocks, [
    [5, 5],
    [4, 6],
    [0, 7],
  ])
})

test('a text, a label or a line of the preprocessor at the left edge does not end the function around it', () => {
  // Act
  const template = blocksAt(
    'a.ts',
    'function query() {\n  const sql = `\nselect *\nfrom rows\n`\n  return run(sql)\n}\nother()',
    'return run',
  )
  const label = blocksAt(
    'a.c',
    'int load(int id)\n{\n\tif (!id)\n\t\tgoto out;\n#ifdef CACHE\n\tread(id);\n#endif\nout:\n\treturn 0;\n}\nint other;',
    'read(id)',
  )

  // Assert
  assert.deepEqual(template.at(-1), [0, 6])
  assert.deepEqual(label.at(-1), [0, 9])
})

test('a blank line, and a comment that nothing follows directly, have no block', () => {
  // Arrange
  const source = blockSourceOf(['// Alone.', '', 'run()'], 'a.ts')

  // Act / Assert
  assert.deepEqual(blocksAroundLine(source, 0), [])
  assert.deepEqual(blocksAroundLine(source, 1), [])
})

// Bug: a question about such a file ended with "Maximum call stack size exceeded".
test('a line in a file of 40,000 lists, one on each line, has its block, and the block of every line is found at once', () => {
  // Arrange
  const lines = Array.from(
    { length: 40_000 },
    (_, index) => `["door ${index}", ${index}]`,
  )
  const source = blockSourceOf(lines, 'doors.jsonl')

  // Act
  const blocks = lines.map((_, index) => blocksAroundLine(source, index))

  // Assert
  assert.deepEqual(blocks[17], [{ first: 0, last: 39_999 }])
  assert.deepEqual(blocks[39_999], [{ first: 0, last: 39_999 }])
})
