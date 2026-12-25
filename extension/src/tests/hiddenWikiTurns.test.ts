import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hiddenWikiTurns } from '../utils/hiddenWikiTurns'

const turn = (
  id: number,
  path: string,
  toldAfter?: number,
): Parameters<typeof hiddenWikiTurns>[0][number] => ({
  id,
  readSources: [{ path, sha256: 'a'.repeat(64), shown: 1, total: 1 }],
  citations: {},
  toldAfter,
})

// Bug: a later answer that repeated what an excluded file said stayed on the page and in the next request, because it named other files.
test('a turn that read a file the Wiki leaves out hides itself and all after it, but no question that was asked once they were hidden', () => {
  // Arrange: the fourth question was asked while the second and third were hidden, the fifth after it.
  const turns = [
    turn(1, 'a.ts'),
    turn(2, 'secret.ts'),
    turn(3, 'a.ts'),
    turn(4, 'c.ts', 3),
    turn(5, 'a.ts', 3),
  ]
  const hiddenWith = (...allowed: string[]): number[] => [
    ...hiddenWikiTurns(turns, new Set(allowed)),
  ]

  // Act / Assert
  assert.deepEqual(hiddenWith('a.ts', 'secret.ts', 'c.ts'), [])
  assert.deepEqual(hiddenWith('a.ts', 'c.ts'), [2, 3])
  assert.deepEqual(hiddenWith('a.ts'), [2, 3, 4, 5])
  assert.deepEqual(hiddenWith('secret.ts', 'c.ts'), [1, 2, 3, 5])
})
