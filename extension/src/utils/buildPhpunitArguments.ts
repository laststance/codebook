import { escapeRegExp } from './escapeRegExp'
import type { PhpunitInstallation } from './findPhpunit'

/** Whether a version is at least `major.minor`. @example isFrom('13.4.8', 13, 3) // => true */
function isFrom(version: string, major: number, minor: number): boolean {
  const [ownMajor = 0, ownMinor = 0] = version
    .split('.')
    .map((part) => Number.parseInt(part, 10))
  return ownMajor === major ? ownMinor >= minor : ownMajor > major
}

/**
 * Builds what PHP is given to run one test once, with all its data sets.
 *
 * Why it exists: each release of PHPUnit has another word for what a run has to keep off the disk. Its records hold the names of data sets, and one can be named after a secret; its cache would lie in the project. A coverage report or a log of one test would replace the project's, and from 12.5 on PHPUnit runs no test at all when it is to report a coverage that nobody measures, as under a debugger. Why a test was skipped it says only when asked, and the short environment of a run makes a skip likely. Pest takes the same words, and matches a filter with the name it reports.
 * Called by {@link OwnedPhpTestRun} right before the start, with the version that is in force then.
 *
 * @param input - The PHPUnit, the run's own cache folder, the class with its namespace, which a test of Pest has none of, the method or the name Pest reports, and the test's file relative to the folder PHPUnit starts in.
 * @returns The arguments, the script first.
 * @example
 * buildPhpunitArguments({ phpunit: { runner: 'phpunit', script: 'vendor/bin/phpunit', version: '13.4.8' }, cacheFolder: '/tmp/c', testClass: 'Shop\\CartTest', reportedName: 'testTotal', testFile: 'tests/CartTest.php' })
 * // => ['vendor/bin/phpunit', '--colors=never', '--do-not-record-test-run-history', '--cache-directory', '/tmp/c', '--no-coverage', '--no-logging', '--display-skipped', '--display-incomplete', '--filter', '/^Shop\\\\CartTest::testTotal( with data set .*)?$/s', 'tests/CartTest.php']
 */
export function buildPhpunitArguments({
  phpunit,
  cacheFolder,
  testClass,
  reportedName,
  testFile,
}: {
  phpunit: PhpunitInstallation
  cacheFolder: string
  testClass?: string
  reportedName: string
  testFile: string
}): string[] {
  const { runner, script, version, options = [], pest } = phpunit
  const isFromTen = isFrom(version, 10, 0)
  return [
    script,
    // `simple-phpunit` always gives its own, and a second one is a warning, on which a project can fail.
    ...(runner === 'simple-phpunit' ? [] : ['--colors=never']),
    // The older word is deprecated from 13.3 on, which would add a line to the report and can fail the run.
    isFrom(version, 13, 3)
      ? '--do-not-record-test-run-history'
      : '--do-not-cache-result',
    ...(isFromTen ? ['--cache-directory', cacheFolder] : []),
    '--no-coverage',
    '--no-logging',
    // Before 10 one word asks for the reasons, and for what else a later release says anyway.
    ...(isFromTen
      ? ['--display-skipped', '--display-incomplete']
      : ['--verbose']),
    // A project can have Pest leave out what did not change, and give an earlier result for it.
    ...(pest?.canSkipUnchanged ? ['--no-tia'] : []),
    ...options,
    // In one word: before Pest 3 a second one is left for PHPUnit, which takes it for a file of tests.
    ...(pest?.testDirectory === undefined
      ? []
      : [`--test-directory=${pest.testDirectory}`]),
    '--filter',
    // The file alone is loaded, so the class that Pest makes for it need not be named.
    `/^${testClass === undefined ? '[^:]*' : escapeRegExp(testClass)}::${escapeRegExp(reportedName).replaceAll('/', String.raw`\/`)}( with ${pest?.hasOneMethod ? String.raw`(data set |\()` : 'data set '}.*)?$/s`,
    // A path cannot be taken for an option.
    testFile.startsWith('-') ? `./${testFile}` : testFile,
  ]
}
