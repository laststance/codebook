import assert from 'node:assert/strict'
import { test } from 'node:test'

import { rareWordFilesOf } from '../utils/rareWordFilesOf'

test('a word that few code files hold is listed with them, and one that many files or only prose hold is not', () => {
  // Arrange
  const sources = [
    ...Array.from({ length: 40 }, (_, index) => ({
      path: `src/file${index}.ts`,
      words: ['provider'],
    })),
    { path: 'docs/hydration.md', words: ['hydration', 'snapshot'] },
    { path: 'src/provider.tsx', words: ['provider', 'hydration'] },
    { path: 'test/ssr.spec.tsx', words: ['provider', 'hydration'] },
  ]

  // Act
  const files = rareWordFilesOf(sources, [
    'the',
    'provider',
    'hydration',
    'snapshot',
  ])

  // Assert
  assert.deepEqual(files, {
    hydration: ['src/provider.tsx', 'test/ssr.spec.tsx'],
  })
})
