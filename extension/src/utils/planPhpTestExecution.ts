import { realpath } from 'node:fs/promises'
import { basename, relative, resolve } from 'node:path'

import {
  LARAVEL_CACHED_CONFIG,
  LARAVEL_CACHED_CONFIG_SETTING,
  PHP_REFUSAL_LISTED_NAMES,
} from '../constants'
import type { OneBasedLine } from '../domainTypes'
import { StudyError } from '../errors'
import type { ReadPhpCodeLines } from '../phpDebugTypes'
import type { PhpRunSecrets } from '../phpRunSecrets'
import type { PhpTestConfiguration } from '../phpTestConfigSchemas'
import type { PhpTestTargetFacts } from '../phpTestRuntimeTypes'

import type { PhpChecker } from './askPhpCheck'
import { checkDeclaredStops } from './checkDeclaredStops'
import { findPhpunit, type PhpunitInstallation } from './findPhpunit'
import { isFile } from './isFile'
import { phpTestRefusal } from './phpTestRefusal'
import type { CheckedRustStop } from './planRustTestExecution'
import { type FileIdentity, readFileIdentity } from './readFileIdentity'
import type { NamedValue } from './readPhpEnvFileValues'
import {
  type PhpInstallation,
  readPhpInstallation,
} from './readPhpInstallation'
import { readPhpTestFile, type PhpTestClass } from './readPhpTestFile'
import { readPhpunitSettings } from './readPhpunitSettings'
import { resolveOwnedRepositoryFile } from './resolveOwnedRepositoryFile'
import { type CheckedRustBinCwd, verifyRustBinCwd } from './verifyRustBinCwd'
import { withoutQuotes } from './withoutQuotes'

/** A checked `php-test` declaration: a PHP that can be paused, an installed PHPUnit, a test that is there, and lines PHP can pause on. */
export type PhpTestPlan = {
  workspace: string
  cwd: CheckedRustBinCwd
  installation: PhpInstallation
  phpunit: PhpunitInstallation
  test: {
    /** With its namespace. */
    testClass: string
    /** The file under its real path, with its identity at the check. */
    file: { path: string; identity: FileIdentity }
    /** Relative to the folder PHPUnit starts in. */
    relativePath: string
  }
  stops: CheckedRustStop[]
  target: PhpTestTargetFacts
}

/** What {@link planPhpTestExecution} checks with. */
type PhpTestPlanInput = {
  workspace: string
  configuration: PhpTestConfiguration
  environment: Readonly<Record<string, string>>
  secrets: PhpRunSecrets
  readCodeLines: ReadPhpCodeLines
  signal: AbortSignal
}

/** The class whose name PHPUnit derives from a file: `tests/CartTest.unit.php` runs `CartTest`. */
function classNameOf(testFile: string): string {
  return basename(testFile, '.php').split('.')[0] ?? ''
}

/** Finds the class PHPUnit runs for a file: the first one that is no abstract class, extends another one and ends with the file's name, compared without case. */
function findTestClass(
  testFile: string,
  declared: { classes: PhpTestClass[]; hasPestTests: boolean },
): PhpTestClass {
  const wanted = classNameOf(testFile)
  const testClass = declared.classes.find(
    ({ name, isAbstract, hasParent }) =>
      hasParent &&
      !isAbstract &&
      (name.split('\\').at(-1) ?? '')
        .toLowerCase()
        .endsWith(wanted.toLowerCase()),
  )
  if (testClass) return testClass
  if (declared.hasPestTests)
    throw phpTestRefusal(
      'pest',
      `"${testFile}" holds Pest tests. This version of Codebook runs PHPUnit tests only.`,
      { path: testFile },
    )
  const names = declared.classes.map(({ name }) => name)
  throw phpTestRefusal(
    'test-class',
    `"${testFile}" declares no class that PHPUnit runs for it: its name has to end with "${wanted}", it extends PHPUnit's TestCase, and it cannot be abstract. The file declares ${names.length > 0 ? listed(names) : 'no class'}.`,
    { path: testFile, classes: names.slice(0, PHP_REFUSAL_LISTED_NAMES) },
  )
}

/** Names the first {@link PHP_REFUSAL_LISTED_NAMES} of a list. @example listed(['a', 'b']) // => 'a, b' */
function listed(names: readonly string[]): string {
  const more = names.length - PHP_REFUSAL_LISTED_NAMES
  return (
    names.slice(0, PHP_REFUSAL_LISTED_NAMES).join(', ') +
    (more > 0 ? ` and ${more} more` : '')
  )
}

/** Checks the test's file, class and method. */
async function checkTest(
  root: string,
  configuration: PhpTestConfiguration,
  checker: PhpChecker,
): Promise<PhpTestPlan['test']> {
  const { testFile, testName } = configuration
  const realPath = await resolveOwnedRepositoryFile(root, testFile)
  // Before the read, so a change during it is seen when the test starts.
  const identity = realPath && readFileIdentity(realPath)
  if (!realPath || !identity)
    throw phpTestRefusal(
      'test-file',
      `Test file "${testFile}" is no file inside the opened repository.`,
      { path: testFile },
    )
  const declared = await readPhpTestFile(checker, { realPath, path: testFile })
  if ('syntaxError' in declared)
    throw syntaxErrorIn(testFile, declared.syntaxError)
  const { name, methods, mayInheritTests } = findTestClass(testFile, declared)
  // One that can inherit tests is left to PHPUnit: only running code would tell its methods.
  if (!mayInheritTests && !methods.includes(testName))
    throw phpTestRefusal(
      'test-name',
      `${name} has no method "${testName}". ${methods.length > 0 ? `Its methods are ${listed(methods)}.` : 'It has no methods.'}`,
      { path: testFile, methods: methods.slice(0, PHP_REFUSAL_LISTED_NAMES) },
    )
  return {
    testClass: name,
    file: { path: realPath, identity },
    relativePath: relative(checker.folder, realPath),
  }
}

function syntaxErrorIn(path: string, sentence: string): StudyError {
  return phpTestRefusal(
    'syntax-error',
    `PHP cannot read "${path}": ${sentence}.`,
    { path },
  )
}

/** Says at which lines around a stop PHP can pause. */
function nearestSentence(
  line: OneBasedLine,
  codeLines: readonly number[],
): string {
  const before = codeLines.filter((near) => near < line).at(-1)
  const after = codeLines.find((near) => near > line)
  if (before !== undefined && after !== undefined)
    return `The nearest lines where it can are ${before} and ${after}.`
  const only = before ?? after
  return only === undefined
    ? 'It can at no line near it.'
    : `The nearest line where it can is ${only}.`
}

/** Asks PHP about the stops of one file, and refuses the first one at whose line it cannot pause. */
async function checkStopLines(
  stops: readonly CheckedRustStop[],
  input: PhpTestPlanInput,
  installation: PhpInstallation,
): Promise<void> {
  const [first] = stops
  if (!first) return
  const { php, version, xdebug, opcacheFile, readingSettings } = installation
  const read = await input
    .readCodeLines(
      {
        php,
        environment: input.environment,
        xdebugFile: xdebug.file,
        ...(opcacheFile === undefined ? {} : { opcacheFile }),
        readingSettings,
      },
      { realPath: first.realPath, lines: stops.map(({ line }) => line) },
      input.signal,
    )
    .catch((error: unknown) => {
      input.signal.throwIfAborted()
      throw missingPrerequisite(
        `PHP ${version} (${php}) did not say which lines of a known file hold code, so Codebook cannot check the stops.`,
        error,
      )
    })
  if ('syntaxError' in read)
    throw syntaxErrorIn(first.citedPath, read.syntaxError)
  const codeLines = [...read.codeLines].sort((left, right) => left - right)
  for (const { index, line, citedPath } of stops)
    if (!codeLines.includes(line))
      throw phpTestRefusal(
        'stop-line',
        `Stop ${index} cannot pause: PHP cannot pause at the start of "${citedPath}" line ${line}. ${nearestSentence(line, codeLines)}`,
        { path: citedPath, line, stopIndex: index },
      )
}

/**
 * Finds the real file of every stop and compares its bytes with the cited ones: they can change while the learner is asked.
 * Called by {@link planPhpTestExecution}, and by {@link OwnedPhpTestRun} right before the test starts.
 * @param root - The repository's real root.
 * @param configuration - The declaration.
 * @param signal - Ends the checks.
 * @returns The stops in declared order.
 * @throws `SOURCE_CHANGED` for other bytes, and `PHP_TEST_SOURCE_REFUSED` with `stop-file` for a file that is not there.
 * @example (await readPhpTestStops('/repo', configuration, signal))[0]?.line // => 33
 */
export function readPhpTestStops(
  root: string,
  configuration: PhpTestConfiguration,
  signal: AbortSignal,
): Promise<CheckedRustStop[]> {
  return checkDeclaredStops(root, configuration, signal, (message, details) =>
    phpTestRefusal('stop-file', message, details),
  )
}

/** Checks that every stop is a cited line PHP pauses on, one question for each file. */
async function checkStops(
  root: string,
  input: PhpTestPlanInput,
  installation: PhpInstallation,
): Promise<CheckedRustStop[]> {
  const stops = await readPhpTestStops(root, input.configuration, input.signal)
  for (const realPath of new Set(stops.map((stop) => stop.realPath)))
    await checkStopLines(
      stops.filter((stop) => stop.realPath === realPath),
      input,
      installation,
    )
  return stops
}

function missingPrerequisite(sentence: string, cause?: unknown): StudyError {
  return new StudyError(
    'PREREQUISITE_MISSING',
    `${sentence} Nothing of the project was run.`,
    undefined,
    undefined,
    cause,
    { sideEffects: 'none' },
  )
}

/**
 * Refuses a project whose Laravel configuration is cached: the test would take the application's database instead of its own, and the password in the cache is none that Codebook knows.
 * Called by {@link readPhpProjectSettings}. Laravel looks at the place that {@link LARAVEL_CACHED_CONFIG_SETTING} names and else at its usual one; which of the project's files sets it for this test is decided by names that the program can set anywhere, so a cache at any of these places counts.
 * @param cwd - The application's folder, below which Laravel takes a path without a slash before it.
 * @param settings - What the project's settings files set.
 * @throws `PHP_TEST_SOURCE_REFUSED` (`config-cached`). The sentence names the setting and not its value, which the run's mask hides.
 */
async function refuseCachedConfiguration(
  { realPath, declaredPath }: CheckedRustBinCwd,
  settings: readonly NamedValue[],
): Promise<void> {
  const refusal = (place: string, consequence: string, remedy: string) =>
    phpTestRefusal(
      'config-cached',
      `Laravel's configuration is cached ${place}, so the test would ${consequence}: it could change the database of the application instead of its own, and Codebook could not hide its password. ${remedy}, then start again.`,
      { packageRoot: declaredPath },
    )
  if (await isFile(resolve(realPath, LARAVEL_CACHED_CONFIG)))
    throw refusal(
      `(\`${LARAVEL_CACHED_CONFIG}\`)`,
      'read neither the .env files nor phpunit.xml',
      `Run \`php artisan config:clear\` in "${declaredPath}"`,
    )
  for (const { name, value } of settings)
    if (
      name === LARAVEL_CACHED_CONFIG_SETTING &&
      (await isFile(resolve(realPath, withoutQuotes(value))))
    )
      throw refusal(
        `in the file that \`${name}\` names in the PHPUnit configuration or an .env file`,
        'take its settings from there',
        'Delete that file',
      )
}

/**
 * Reads what a test of this project may not show, and which PHPUnit it would start: both can change while the learner is asked.
 * Called by {@link planPhpTestExecution}, and by {@link OwnedPhpTestRun} right before the test starts.
 * @param checker - The PHP of the run.
 * @param plan - The repository's real root and the checked folder.
 * @param secrets - Gets what is new in the project's settings files.
 * @returns The PHPUnit in force now.
 * @throws `PHP_TEST_SOURCE_REFUSED` for a cached Laravel configuration, for settings that cannot be read, and for a PHPUnit that is missing or unknown.
 * @example const phpunit = await readPhpProjectSettings(checker, plan, secrets)
 */
export async function readPhpProjectSettings(
  checker: PhpChecker,
  { workspace, cwd }: Pick<PhpTestPlan, 'workspace' | 'cwd'>,
  secrets: PhpRunSecrets,
): Promise<PhpunitInstallation> {
  const settings = await readPhpunitSettings(checker, cwd.realPath)
  await refuseCachedConfiguration(
    cwd,
    await secrets.read({
      root: workspace,
      packageRoot: cwd.realPath,
      settings,
    }),
  )
  return findPhpunit(
    checker,
    { realPath: cwd.realPath, path: cwd.declaredPath },
    settings,
  )
}

/**
 * Checks a `php-test` declaration against the repository and this machine before the learner is asked.
 *
 * Why it exists: everything that would make the test run without a pause, install something, or show a secret is refused here, with what to do, before a dialog opens. PHP reads the project's files for it and runs none of them. The secrets are read first, so that every sentence after them can hide them.
 * Called by {@link OwnedPhpTestRun}.
 *
 * @param input - The opened repository's root, the parsed declaration, the environment PHP will get, the run's secrets, the question to PHP about its lines, and the signal that ends the checks.
 * @returns The checked plan; its `phpunit` and its `stops` are read again right before the start ({@link readPhpProjectSettings}, {@link readPhpTestStops}).
 * @throws `PREREQUISITE_MISSING`, `PHP_TEST_SOURCE_REFUSED` with the reason, or `SOURCE_CHANGED`.
 * @example (await planPhpTestExecution(input)).test.testClass // => 'Illuminate\\Tests\\Pipeline\\PipelineTest'
 */
export async function planPhpTestExecution(
  input: PhpTestPlanInput,
): Promise<PhpTestPlan> {
  const { configuration, environment, signal } = input
  signal.throwIfAborted()
  const workspace = await realpath(input.workspace)
  const cwd = await verifyRustBinCwd(
    workspace,
    configuration.packageRoot,
    'PHP_TEST_SOURCE_REFUSED',
  )
  const installation = await readPhpInstallation(
    environment,
    cwd.realPath,
    signal,
  )
  if ('missing' in installation) throw missingPrerequisite(installation.missing)
  const checker = {
    php: installation.php,
    environment,
    folder: cwd.realPath,
    signal,
  }
  const phpunit = await readPhpProjectSettings(
    checker,
    { workspace, cwd },
    input.secrets,
  )
  const test = await checkTest(workspace, configuration, checker)
  const stops = await checkStops(workspace, input, installation)
  return {
    workspace,
    cwd,
    installation,
    phpunit,
    test,
    stops,
    target: {
      phpVersion: installation.version,
      xdebugVersion: installation.xdebug.version,
      phpunitVersion: phpunit.version,
      runner: phpunit.runner,
      testClass: test.testClass,
    },
  }
}
