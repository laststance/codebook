import assert from 'node:assert/strict'
import { test } from 'node:test'

import { matchesWikiExclusion } from '../utils/matchesWikiExclusion'
import { areWikiExclusionsReadable } from '../utils/wikiGlob'

// Value: protects=the exclusions that the publisher and its chats write, in every form that a Wiki was told to use; fails_when=one of them covers another set of files than before the matcher was bounded; why_new=review round of Cycle 0230
test('each form of an exclusion covers the files that it names and everything below them', () => {
  // Arrange
  const paths = [
    'README.md',
    'app/[id]/page.tsx',
    'app/(shop)/page.tsx',
    'packages/web/dist/app.js',
    'packages/web/src/app.js',
    'src/a.test.ts',
    'src/deep/b.spec.tsx',
    'src/a1.ts',
  ]
  const coveredBy = (exclusion: string): string[] =>
    paths.filter((path) => matchesWikiExclusion(path, exclusion))

  // Act
  const covered = Object.fromEntries(
    [
      'app/[id]',
      'app/(shop)/**',
      'packages/*/dist/',
      '**/*.{test,spec}.{ts,tsx}',
      '**/dist/**',
      'src/*.ts',
      'src/a?.ts',
      'src/[!b]*',
      '*.md',
      './packages\\web',
      '**',
      '',
      '/',
      'packages/*.js',
    ].map((exclusion) => [exclusion, coveredBy(exclusion)]),
  )

  // Assert
  assert.deepEqual(covered, {
    'app/[id]': ['app/[id]/page.tsx'],
    'app/(shop)/**': ['app/(shop)/page.tsx'],
    'packages/*/dist/': ['packages/web/dist/app.js'],
    '**/*.{test,spec}.{ts,tsx}': ['src/a.test.ts', 'src/deep/b.spec.tsx'],
    '**/dist/**': ['packages/web/dist/app.js'],
    'src/*.ts': ['src/a.test.ts', 'src/a1.ts'],
    'src/a?.ts': ['src/a1.ts'],
    'src/[!b]*': ['src/a.test.ts', 'src/deep/b.spec.tsx', 'src/a1.ts'],
    '*.md': ['README.md'],
    './packages\\web': ['packages/web/dist/app.js', 'packages/web/src/app.js'],
    '**': paths,
    '': [],
    '/': [],
    'packages/*.js': [],
  })
})

// Value: protects=the thread of every extension of the window, which looks at each added file against the exclusions of a cloned repository's Wiki; fails_when=the time of a look grows by the ways in which a glob can match and no longer by the two lengths, or a list of any length is read; why_new=review round of Cycle 0230; no_claim=the time of the machine: the processor time of this process is asked
test('the exclusions that cost most are looked at in little time, and longer ones are not read', () => {
  // Arrange
  const path = `${'a'.repeat(400)}/${'a'.repeat(100)}.ts`
  const globs = [
    `**/${'*a'.repeat(490)}b`,
    `${'**/'.repeat(330)}b`,
    `${'{a,aa}'.repeat(166)}b`,
    `${'{*,'.repeat(200)}b${'}'.repeat(200)}`,
    `${'?'.repeat(500)}*b`,
  ]

  // Act
  const before = process.cpuUsage()
  const covered = globs.map((glob) => matchesWikiExclusion(path, glob))
  const isSlashedCovered = matchesWikiExclusion(
    path,
    `${'/'.repeat(1_000_000)}b`,
  )
  const { user } = process.cpuUsage(before)

  // Assert
  assert.deepEqual(covered, [false, false, false, true, false])
  assert.equal(isSlashedCovered, false)
  assert.ok(user < 2_000_000, `The looks took ${user / 1_000} ms.`)
  assert.equal(areWikiExclusionsReadable(globs), true)
  assert.equal(areWikiExclusionsReadable(['a'.repeat(1_001)]), false)
  assert.equal(
    areWikiExclusionsReadable(Array<string>(51).fill('a'.repeat(1_000))),
    false,
  )
})
