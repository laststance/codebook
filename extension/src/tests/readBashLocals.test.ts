import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readBashLocals } from '../utils/readBashLocals'

// A value with a line that looks like a variable would stand in the editor as a local the function does not have.
test('the locals are read as Bash 3.2 and newer versions print them, whatever their values hold', () => {
  // Arrange
  const known = new Set(['a', 'arr', 'b', 'c', 'n', 'num', 'q', 'r', 'z'])
  const older = [
    'a=1',
    String.raw`arr=([0]="1" [1]="q`,
    String.raw`r=2 \" (" [2]=")")`,
    "b='x y'",
    'c=',
    String.raw`n=$'l1\nz=3\''`,
    String.raw`q='it'\''s)'`,
    '',
  ].join('\n')
  const newer = [
    // `local -` keeps the shell's options and is no variable; `declare -- local` would be one.
    'local -',
    'declare -- a="1"',
    String.raw`declare -a arr=([0]="1" [1]=$'q\nr=2' [2]=")")`,
    'declare -- unset_one',
    'declare -ir num="4"',
    'declare -- __codebook_x="1"',
    '',
  ].join('\n')

  // Act
  const names = [readBashLocals(older, known), readBashLocals(newer, known)]

  // Assert
  assert.deepEqual(names, [
    ['a', 'arr', 'b', 'c', 'n', 'q'],
    ['a', 'arr', 'unset_one', 'num'],
  ])
})

test('a list that is cut, or that names a variable the shell does not have, gives no locals', () => {
  // Arrange
  const known = new Set(['a'])

  // Act
  const lists = ['a="1', 'a=(1\n', "a=$'x\n", 'b=1\n', '=1\n'].map((list) =>
    readBashLocals(list, known),
  )

  // Assert
  assert.deepEqual(
    lists,
    Array.from({ length: 5 }, () => undefined),
  )
})
