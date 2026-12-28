import assert from 'node:assert/strict'
import { test } from 'node:test'

import { rareWordFilesOf } from '../utils/rareWordFilesOf'

test('the words of a question are listed by how few code files hold them, with the number of files, and a word that only prose holds is not', () => {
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
  assert.deepEqual(Object.entries(files), [
    [
      'hydration',
      { fileCount: 2, files: ['src/provider.tsx', 'test/ssr.spec.tsx'] },
    ],
    [
      'provider',
      {
        fileCount: 42,
        files: ['src/file0.ts', 'src/file1.ts', 'src/file2.ts', 'src/file3.ts'],
      },
    ],
  ])
})
