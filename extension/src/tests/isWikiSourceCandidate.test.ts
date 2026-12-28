import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isWikiSourceCandidate } from '../utils/isWikiSourceCandidate'
import { wikiSourceExtensionsOf } from '../utils/wikiSourceExtensionsOf'

// Value: protects=Wiki freshness and live watcher candidate classification for `.svelte`, `.vue`, and `.astro` files: real project components count as candidates while non-hidden Wiki output (`docs/wiki`), publisher stage files, manifest exclusions, and hidden/generated/sensitive/lockfile component paths do not; fails_when=`isWikiSourceCandidate` drops `.svelte`/`.vue`/`.astro` or bypasses `!isWikiOutput` or exclusion rules; why_new=Cycle 0183 Part 2 + OCR review; seam=none; no_claim=Git listing behavior (covered by inspectDeepWikiFreshness.test.ts)
test('isWikiSourceCandidate accepts .svelte, .vue, and .astro sources while excluding Wiki output, excludedPaths, and sensitive/generated paths', () => {
  // Arrange: non-hidden `outputPath` ensures `!isWikiOutput` is exercised rather than hidden-path exclusion.
  const outputPath = 'docs/wiki'
  const excludedPaths = ['examples', 'src/ignored.astro']
  const paths = [
    'src/components/Counter.svelte',
    'src/components/Card.vue',
    'apps/content/src/pages/index.astro',
    'docs/wiki/Counter.svelte',
    'docs/wiki.stage-3f6c/Card.vue',
    'examples/Demo.svelte',
    'src/ignored.astro',
    '.svelte-kit/generated/Root.svelte',
    'dist/App.svelte',
    'src/build/plan.ts',
    'node_modules/ui/Button.vue',
    'config/secrets/Auth.astro',
    '.env.svelte',
    'src/deps-lock.vue',
    'pnpm-lock.yaml',
    'public/logo.png',
  ] as const

  // Act
  const actual = Object.fromEntries(
    paths.map((path) => [
      path,
      isWikiSourceCandidate(
        path,
        outputPath,
        excludedPaths,
        wikiSourceExtensionsOf(['src/App.svelte']),
      ),
    ]),
  )

  // Assert
  assert.deepEqual(actual, {
    'src/components/Counter.svelte': true,
    'src/components/Card.vue': true,
    'apps/content/src/pages/index.astro': true,
    'docs/wiki/Counter.svelte': false,
    'docs/wiki.stage-3f6c/Card.vue': false,
    'examples/Demo.svelte': false,
    'src/ignored.astro': false,
    '.svelte-kit/generated/Root.svelte': false,
    // Git, not the folder's name, tells what a build wrote.
    'dist/App.svelte': true,
    'src/build/plan.ts': true,
    'node_modules/ui/Button.vue': false,
    'config/secrets/Auth.astro': false,
    '.env.svelte': false,
    'src/deps-lock.vue': true,
    'pnpm-lock.yaml': false,
    'public/logo.png': false,
  })
})
