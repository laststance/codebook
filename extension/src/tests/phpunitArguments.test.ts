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
    reportedName: 'testTotal',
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

// Value: protects=one test of Pest runs, with all rows of its dataset and nothing else, also in a project whose Pest leaves unchanged tests out, that has its tests elsewhere, or a configuration that only its script names; fails_when=a sign of a title widens or breaks the filter, a stored result is shown for a run, a Pest before 3 takes the folder of the tests for a file of its own, or a Pest gets an option it does not know, which ends it at once; no_claim=what Pest makes of it, which the run of a real one shows
test('Pest is given the one test by the name it reports, and its own options only where it needs them', () => {
  // Arrange
  const given = {
    cacheFolder: '/tmp/codebook-php-1-x/phpunit',
    reportedName: '`a till (late)` → it takes 1/2 off: "really"?',
    testFile: 'spec/TillTest.php',
  }
  const pest = {
    version: '4.7.8',
    hasOneMethod: false,
    doesNameAllBlocks: true,
    canSkipUnchanged: false,
  }
  const phpunit = {
    runner: 'pest',
    script: 'vendor/bin/pest',
    version: '12.5.33',
  } as const

  // Act
  const usual = buildPhpunitArguments({
    ...given,
    phpunit: { ...phpunit, pest },
  })
  const special = buildPhpunitArguments({
    ...given,
    phpunit: {
      ...phpunit,
      options: ['--configuration', '/till/ci/phpunit.xml'],
      pest: { ...pest, canSkipUnchanged: true, testDirectory: 'spec' },
    },
  })

  // Assert
  const common = [
    'vendor/bin/pest',
    '--colors=never',
    '--do-not-cache-result',
    '--cache-directory',
    '/tmp/codebook-php-1-x/phpunit',
    '--no-coverage',
    '--no-logging',
    '--display-skipped',
    '--display-incomplete',
  ]
  const filter = String.raw`/^[^:]*::${'`'}a till \(late\)${'`'} → it takes 1\/2 off: "really"\?( with data set .*)?$/s`
  assert.deepEqual(usual, [...common, '--filter', filter, 'spec/TillTest.php'])
  assert.deepEqual(special, [
    ...common,
    '--no-tia',
    '--configuration',
    '/till/ci/phpunit.xml',
    '--test-directory=spec',
    '--filter',
    filter,
    'spec/TillTest.php',
  ])
  const pattern = new RegExp(filter.slice(1, -2), 's')
  assert.deepEqual(
    [
      'Tests\\TillTest::`a till (late)` → it takes 1/2 off: "really"?',
      'Tests\\TillTest::`a till (late)` → it takes 1/2 off: "really"? with data set "(4, 8)"',
      'Tests\\TillTest::`a till (late)` → it takes 1/2 off: "really"? Yes',
      'Tests\\TillTest::it runs::`a till (late)` → it takes 1/2 off: "really"?',
    ].map((name) => pattern.test(name)),
    [true, true, false, false],
  )
})

// Value: protects=one test of Pest 1 runs with all its rows, whose names stand right behind its own; fails_when=a test with a dataset finds no row, or a neighbour whose title goes on with the same words runs too; no_claim=what Pest makes of it, which the run of a real one shows
test('Pest 1 is given the one test with the rows it writes behind the name', () => {
  // Act
  const argumentsOfOne = buildPhpunitArguments({
    cacheFolder: '/tmp/codebook-php-1-x/phpunit',
    reportedName: 'it adds',
    testFile: 'tests/TillTest.php',
    phpunit: {
      runner: 'pest',
      script: 'vendor/bin/pest',
      version: '9.6.39',
      pest: {
        version: '1.23.1',
        hasOneMethod: true,
        doesNameAllBlocks: false,
        canSkipUnchanged: false,
      },
    },
  })

  // Assert
  const filter = String.raw`/^[^:]*::it adds( with (data set |\().*)?$/s`
  assert.deepEqual(argumentsOfOne, [
    'vendor/bin/pest',
    '--colors=never',
    '--do-not-cache-result',
    '--no-coverage',
    '--no-logging',
    '--verbose',
    '--filter',
    filter,
    'tests/TillTest.php',
  ])
  const pattern = new RegExp(filter.slice(1, -2), 's')
  assert.deepEqual(
    [
      'P\\Tests\\TillTest::it adds',
      'P\\Tests\\TillTest::it adds with (4, 8)',
      'P\\Tests\\TillTest::it adds with data set "late" / (3) #2',
      'P\\Tests\\TillTest::it adds with care',
    ].map((name) => pattern.test(name)),
    [true, true, true, false],
  )
})

// Value: protects=one method of one class runs, with all its data sets and nothing else; fails_when=the filter lets a method with a longer name in, or breaks at the backslashes of a namespace; no_claim=what PHPUnit makes of it, which the run of a real project shows
test('PHPUnit is given the one test, and simple-phpunit no second word about colours', () => {
  // Act
  const direct = argumentsFor('13.4.8')
  const bySimplePhpunit = argumentsFor('13.5.6', 'simple-phpunit')
  const dashed = argumentsFor('13.4.8', 'phpunit', '-odd/ATest.php')

  // Assert
  assert.deepEqual(direct, [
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
  assert.deepEqual(bySimplePhpunit, ['./phpunit', ...direct.slice(2)])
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
