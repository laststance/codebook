import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sourceExclusion } from '../utils/sourceExclusion'

import { repositoryHarness } from './utils/repositoryHarness'

// Value: protects=which PHP files a chat can list and cite; fails_when=Lock.php of Laravel and Symfony counts as a lockfile, a file named for its secrets can be read, or a file of vendor/ is offered; no_claim=what stands in the files
test('PHP files are citable sources, except those named for secrets or lying in vendor/ and hidden folders', () => {
  // Arrange
  const paths = [
    'src/Illuminate/Cache/Lock.php',
    'src/Symfony/Component/Lock/Lock.php',
    'app/Http/Controllers/DiaryController.php',
    'app/PasswordBroker.php',
    'config/AppSecrets.php',
    'config/awsCredentials.php',
    'vendor/laravel/framework/src/Foo.php',
    '.phpunit/phpunit-13-0/phpunit.php',
    'composer.lock',
    'bootstrap/cache/config.php',
    'apps/api/bootstrap/cache/config.php',
    'config/cache.php',
  ]

  // Act
  const exclusions = paths.map((path) => [path, sourceExclusion(path)])

  // Assert
  assert.deepEqual(exclusions, [
    ['src/Illuminate/Cache/Lock.php', undefined],
    ['src/Symfony/Component/Lock/Lock.php', undefined],
    ['app/Http/Controllers/DiaryController.php', undefined],
    ['app/PasswordBroker.php', undefined],
    ['config/AppSecrets.php', 'sensitive-name'],
    ['config/awsCredentials.php', 'sensitive-name'],
    ['vendor/laravel/framework/src/Foo.php', 'generated-or-dependency'],
    ['.phpunit/phpunit-13-0/phpunit.php', 'hidden-path'],
    ['composer.lock', 'lockfile'],
    // Laravel writes every setting with its value into it.
    ['bootstrap/cache/config.php', 'sensitive-name'],
    ['apps/api/bootstrap/cache/config.php', 'sensitive-name'],
    ['config/cache.php', undefined],
  ])
})

// Value: protects=the chat that explains a large test class: Laravel's ValidationValidatorTest.php has 480 KB; fails_when=codebook_source refuses it, or has no bound for PHP; no_claim=how much of it one answer gives
test('a PHP test class of 480 KB can be read and cited, and one above a megabyte cannot', async (context) => {
  // Arrange
  const { sources, track } = await repositoryHarness(context)
  const large = `<?php\n${'// one of many cases\n'.repeat(23_000)}`
  await track('tests/ValidationValidatorTest.php', large)
  await track('tests/HugeTest.php', `${large}${large}${large}`)

  // Act
  const page = await sources.list()
  const read = await sources.read('tests/ValidationValidatorTest.php')
  const refusal = await sources
    .read('tests/HugeTest.php')
    .catch((error: Error) => error.message)

  // Assert
  assert.deepEqual(page.files, [
    'tests/HugeTest.php',
    'tests/ValidationValidatorTest.php',
  ])
  assert.equal(read.lineCount, 23_002)
  assert.equal(refusal, 'Source exceeds 1048576 bytes: tests/HugeTest.php')
})
