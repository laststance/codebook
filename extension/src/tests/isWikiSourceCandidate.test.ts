import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isWikiSourceCandidate } from '../utils/isWikiSourceCandidate'

// Value: protects=Wiki freshness and live watcher candidate classification for `.svelte`, `.vue`, and `.astro` files: real project components count as candidates while Wiki output, publisher files, manifest exclusions, hidden/generated/sensitive/lockfile component paths do not; fails_when=`isWikiSourceCandidate` drops `.svelte`/`.vue`/`.astro` or bypasses output/exclusion rules; why_new=Cycle 0183 Part 2; seam=none; no_claim=Git listing behavior (covered by inspectDeepWikiFreshness.test.ts)
test('isWikiSourceCandidate accepts .svelte, .vue, and .astro sources while excluding Wiki output, excludedPaths, and sensitive/generated paths', () => {
  // Arrange
  const outputPath = '.codebook/wiki'
  const excludedPaths = ['examples', 'src/ignored.astro']
  const cases: readonly [string, boolean][] = [
    ['src/components/Counter.svelte', true],
    ['src/components/Card.vue', true],
    ['apps/content/src/pages/index.astro', true],
    ['.codebook/wiki/Counter.svelte', false],
    ['.codebook/wiki.stage-3f6c/Card.vue', false],
    ['examples/Demo.svelte', false],
    ['src/ignored.astro', false],
    ['.svelte-kit/generated/Root.svelte', false],
    ['node_modules/ui/Button.vue', false],
    ['config/secrets/Auth.astro', false],
    ['src/deps-lock.vue', false],
    ['public/logo.png', false],
  ]

  // Act
  const actual = cases.map(([path]) =>
    isWikiSourceCandidate(path, outputPath, excludedPaths),
  )

  // Assert
  assert.deepEqual(
    actual,
    cases.map(([, expected]) => expected),
  )
})
