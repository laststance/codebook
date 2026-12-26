import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readFigureSource } from '../wikiFigureSource'

/** Whether a line repeats what a source hides, read with the real search for secrets. */
const isRepeated = (source: string, line: string, path = 'a.ts'): boolean =>
  readFigureSource(source.split('\n'), path).isRepeatedByLine(line)

// Value: protects=a hidden value that another version of the file shows; fails_when=a password of several words, of few letters or behind a default sign is not recognized in a line of code; why_new=review of Cycle 0211 (the search for words of a sentence passes these over on purpose); seam=none (the real search)
test('a line of another version that holds a hidden value is recognized, also one of several words, of five letters or in a shell default', () => {
  // Act and assert
  assert.equal(
    isRepeated(
      "const password = 'winter lake at dawn'",
      "connect('admin', 'winter lake at dawn')",
    ),
    true,
  )
  assert.equal(
    isRepeated("const password = 'abc12'", "connect('admin', 'abc12')"),
    true,
  )
  assert.equal(
    isRepeated(
      'DB_PASSWORD=${DB_PASSWORD:-sunflower}',
      'psql -W sunflower',
      'a.sh',
    ),
    true,
  )
  assert.equal(
    isRepeated("const token = 'low-entropy'", 'open(`low-entropy`)'),
    true,
  )
})

// Value: protects=the lines of a comparison that have nothing to hide; fails_when=a word that only looks like a short value, a longer word around it, or a value the source shows itself hides a whole line; why_new=review of Cycle 0211; seam=none
test('a line that only shares a short word, a part of a word or an openly shown value with a hidden one stays readable', () => {
  // Act and assert
  assert.equal(
    isRepeated("const password = 'test'", "test('it opens', open)"),
    false,
  )
  assert.equal(
    isRepeated("const password = 'sunny'", "const day = 'sunnyside'"),
    false,
  )
  assert.equal(
    isRepeated(
      "const password = 'admin'\nconst owner = 'admin'",
      "const role = 'admin'",
    ),
    false,
  )
  assert.equal(
    isRepeated('const token = await readToken(file)', 'await readToken(file)'),
    false,
  )
})
