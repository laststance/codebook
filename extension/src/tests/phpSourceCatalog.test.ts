import assert from 'node:assert/strict'
import { test } from 'node:test'

import { repositoryHarness } from './utils/repositoryHarness'

// Protects: a repository that keeps Composer's packages in Git lists its own code alone, and a `vendor` folder of the project's own stays open.
test('packages in the vendor folder beside a composer.json are no source, and any other vendor folder is', async (context) => {
  // Arrange
  const { sources, track } = await repositoryHarness(context)
  await track('apps/shop/composer.json', '{}\n')
  await track('apps/shop/src/Cart.php', '<?php\n')
  await track('apps/shop/vendor/acme/time/Day.php', '<?php\n')
  await track('src/vendor/PriceList.php', '<?php\n')

  // Act
  const page = await sources.list()
  const refusal = await sources
    .read('apps/shop/vendor/acme/time/Day.php')
    .catch((error: Error) => error.message)

  // Assert
  assert.deepEqual(page.files, [
    'apps/shop/composer.json',
    'apps/shop/src/Cart.php',
    'src/vendor/PriceList.php',
  ])
  assert.deepEqual(page.excluded, { 'generated-or-dependency': 1 })
  assert.equal(refusal, 'Source path is unavailable: generated-or-dependency.')
})
