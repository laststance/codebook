import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildPhpunitArguments } from '../utils/buildPhpunitArguments'

/** The arguments for one test of a project with this PHPUnit. */
const argumentsFor = (
  version: string,
  runner: 'phpunit' | 'simple-phpunit' = 'phpunit',
  testFile = 'tests/CartTest.php',
): string[] =>
  buildPhpunitArguments({
    phpunit: {
      runner,
      script: runner === 'phpunit' ? 'vendor/bin/phpunit' : './phpunit',
      version,
    },
    cacheFolder: '/tmp/codebook-php-1-x/phpunit',
    testClass: 'Shop\\Tests\\CartTest',
    testName: 'testTotal',
    testFile,
  })

const FILTER = String.raw`/^Shop\\Tests\\CartTest::testTotal( with data set .*)?$/s`

// Value: protects=no name of a data set goes to the disk and no cache into the project, no report of one test replaces the project's coverage or log, and a skipped test says why, with the words each release of PHPUnit knows; fails_when=a project that asks for coverage runs no test from PHPUnit 12.5 on, or a release gets an option it deprecated, which can fail the run, or one it does not know, which ends it at once; no_claim=releases after 13.5
test('each release of PHPUnit gets its own words for keeping records and reports off the disk and for the reason of a skip', () => {
  // Act
  const options = ['9.6.21', '10.5.67', '13.2.0', '13.3.0', '14.0.1'].map(
    (version) => argumentsFor(version).slice(2, -3),
  )

  // Assert
  const fromTen = [
    '--cache-directory',
    '/tmp/codebook-php-1-x/phpunit',
    '--no-coverage',
    '--no-logging',
    '--display-skipped',
    '--display-incomplete',
  ]
  assert.deepEqual(options, [
    ['--do-not-cache-result', '--no-coverage', '--no-logging', '--verbose'],
    ['--do-not-cache-result', ...fromTen],
    ['--do-not-cache-result', ...fromTen],
    ['--do-not-record-test-run-history', ...fromTen],
    ['--do-not-record-test-run-history', ...fromTen],
  ])
})

// Value: protects=one method of one class runs, with all its data sets and nothing else; fails_when=the filter lets a method with a longer name in, or breaks at the backslashes of a namespace; no_claim=what PHPUnit makes of it, which the run of a real project shows
test('PHPUnit is given the one test, and Symfony’s script no second word about colours', () => {
  // Act
  const composer = argumentsFor('13.4.8')
  const symfony = argumentsFor('13.5.6', 'simple-phpunit')
  const dashed = argumentsFor('13.4.8', 'phpunit', '-odd/ATest.php')

  // Assert
  assert.deepEqual(composer, [
    'vendor/bin/phpunit',
    '--colors=never',
    '--do-not-record-test-run-history',
    '--cache-directory',
    '/tmp/codebook-php-1-x/phpunit',
    '--no-coverage',
    '--no-logging',
    '--display-skipped',
    '--display-incomplete',
    '--filter',
    FILTER,
    'tests/CartTest.php',
  ])
  assert.deepEqual(symfony, ['./phpunit', ...composer.slice(2)])
  assert.equal(dashed.at(-1), './-odd/ATest.php')
  const pattern = new RegExp(FILTER.slice(1, -2), 's')
  assert.deepEqual(
    [
      'Shop\\Tests\\CartTest::testTotal',
      'Shop\\Tests\\CartTest::testTotal with data set "one\ntea"',
      'Shop\\Tests\\CartTest::testTotalOfNothing',
      'Other\\Shop\\Tests\\CartTest::testTotal',
    ].map((name) => pattern.test(name)),
    [true, true, false, false],
  )
})
