import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { NodeScriptHistoryEntry } from '../nodeScriptHistorySchemas'
import { evaluateNodeScriptLearning } from '../utils/evaluateNodeScriptLearning'

const entries = [
  { type: 'output', sequence: 1 },
  { type: 'stop', sequence: 2, declaredStopIndex: 0, hit: 1 },
  { type: 'stop', sequence: 3, declaredStopIndex: 0, hit: 2 },
  { type: 'stop', sequence: 4, declaredStopIndex: 1, hit: 1 },
  { type: 'end', sequence: 5 },
] as unknown as NodeScriptHistoryEntry[]

// Value: protects=an explanation of a script counting as saved whatever it cites, with the stops and the end it leaves out listed in journal order; fails_when=an explanation that leaves out a stop reads worse than a full one, or a second hit of an explained stop is listed; seam=none; no_claim=the material schema that produces the cited sequences
test('a script has no explanation before the first save, and after it only the names of what no step cites', () => {
  // Arrange
  const verdicts = [
    undefined,
    new Set<number>(),
    new Set([3, 4]),
    new Set([2, 4]),
    new Set([3, 4, 5]),
  ]

  // Act
  const results = verdicts.map((cited) =>
    evaluateNodeScriptLearning(entries, cited),
  )

  // Assert
  assert.deepEqual(
    results.map((result) => result.coverage),
    ['none', 'saved', 'saved', 'saved', 'saved'],
  )
  assert.deepEqual(
    results[0]!.missing.map((part) => part.sequence),
    [2, 4, 5],
  )
  assert.deepEqual(
    results[2]!.missing.map((part) => part.type),
    ['end'],
  )
  assert.deepEqual(results[4]!.missing, [])
})
