import { realpath } from 'node:fs/promises'
import { basename, relative, resolve } from 'node:path'

import {
  PHP_REFUSAL_LISTED_NAMES,
  PHP_TOO_NEW_FOR_PEST_ONE,
} from '../constants'
import { compiledViewFolders } from '../livewireClassCopies'
import type { ReadPhpCodeLines } from '../phpDebugTypes'
import type { PhpRunSecrets } from '../phpRunSecrets'
import type { PhpTestConfiguration } from '../phpTestConfigSchemas'
import type { PhpTestTargetFacts } from '../phpTestRuntimeTypes'

import type { PhpChecker } from './askPhpCheck'
import { checkDeclaredStops } from './checkDeclaredStops'
import { checkPhpStopLines, phpSyntaxError } from './checkPhpStopLines'
import { findCachedLaravelConfig } from './findCachedLaravelConfig'
import { findPest, hasPest } from './findPest'
import { findPestTest } from './findPestTest'
import { findPhpProject, type PhpProject } from './findPhpProject'
import {
  findPhpunit,
  isLower,
  type PestInstallation,
  type PhpunitInstallation,
} from './findPhpunit'
import { missingPhpPrerequisite } from './missingPhpPrerequisite'
import { pestMethodName } from './pestMethodName'
import { phpTestRefusal } from './phpTestRefusal'
import { phpunitProgramsIn } from './phpunitProgramsIn'
import type { CheckedRustStop } from './planRustTestExecution'
import { type FileIdentity, readFileIdentity } from './readFileIdentity'
import type { NamedValue } from './readPhpEnvFileValues'
import {
  type PhpInstallation,
  readPhpInstallation,
} from './readPhpInstallation'
import {
  type PestTest,
  type PhpTestClass,
  readPhpTestFile,
} from './readPhpTestFile'
import { readPhpunitSettings } from './readPhpunitSettings'
import { resolveOwnedRepositoryFile } from './resolveOwnedRepositoryFile'
import { type CheckedRustBinCwd, verifyRustBinCwd } from './verifyRustBinCwd'

/** A checked `php-test` declaration: a PHP that can be paused, an installed PHPUnit, a test that is there, and lines PHP can pause on. */
export type PhpTestPlan = {
  workspace: string
  cwd: CheckedRustBinCwd
  installation: PhpInstallation
  phpunit: PhpunitInstallation
  /** Other folders than Laravel's own that the settings name for compiled views ({@link compiledViewFolders}). */
  compiledViews: readonly string[]
  test: {
    /** With its namespace; absent for a test of Pest, which makes a class of its own for the file while it runs. */
    testClass?: string
    /** The method PHPUnit runs. */
    methodName: string
    /** The method, or the name by which Pest reports a test of its own: `` `a closed till` → it keeps its money ``. */
    reportedName: string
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
  declared: { classes: PhpTestClass[]; pestTests: PestTest[] },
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
  // With `adapter: "pest"` its tests were looked at before its classes.
  if (declared.pestTests.length > 0)
    throw phpTestRefusal(
      'pest',
      `"${testFile}" holds tests of Pest, which PHPUnit does not run by itself. Declare \`adapter: "pest"\` and the title of the test as \`testName\`.`,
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

/** How PHPUnit is given a test and how its report names it. */
type NamedPhpTest = Omit<PhpTestPlan['test'], 'file' | 'relativePath'>

/** Finds the declared test among a file's tests of Pest, and the method Pest runs it in. */
function namePestTest(
  { testFile, testName }: PhpTestConfiguration,
  tests: PestTest[],
  { doesNameAllBlocks, hasOneMethod }: PestInstallation,
): NamedPhpTest {
  const reportedName = findPestTest(
    { path: testFile, tests, doesNameAllBlocks },
    testName,
  )
  return {
    methodName: hasOneMethod ? reportedName : pestMethodName(reportedName),
    reportedName,
  }
}

/** Finds the class PHPUnit runs for a file, and the declared method in it. */
function nameClassTest(
  { testFile, testName }: PhpTestConfiguration,
  declared: { classes: PhpTestClass[]; pestTests: PestTest[] },
): NamedPhpTest {
  const { name, methods, mayInheritTests } = findTestClass(testFile, declared)
  // One that can inherit tests is left to PHPUnit: only running code would tell its methods.
  if (!mayInheritTests && !methods.includes(testName))
    throw phpTestRefusal(
      'test-name',
      `${name} has no method "${testName}". ${methods.length > 0 ? `Its methods are ${listed(methods)}.` : 'It has no methods.'}`,
      { path: testFile, methods: methods.slice(0, PHP_REFUSAL_LISTED_NAMES) },
    )
  return { testClass: name, methodName: testName, reportedName: testName }
}

/** Checks the test's file, and its class and method or its title. */
async function checkTest(
  root: string,
  configuration: PhpTestConfiguration,
  checker: PhpChecker,
  phpunit: PhpunitInstallation,
): Promise<PhpTestPlan['test']> {
  const { testFile } = configuration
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
    throw phpSyntaxError(testFile, declared.syntaxError, phpTestRefusal)
  // Pest also runs the classes of PHPUnit, so a file without tests of its own is read as one of those.
  const named =
    phpunit.pest && declared.pestTests.length > 0
      ? namePestTest(configuration, declared.pestTests, phpunit.pest)
      : nameClassTest(configuration, declared)
  return {
    ...named,
    file: { path: realPath, identity },
    relativePath: relative(checker.folder, realPath),
  }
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

/**
 * Refuses a project whose Laravel configuration is cached: the test would take the application's database instead of its own, and the password in the cache is none that Codebook knows.
 * Called by {@link readPhpProjectSettings}.
 * @param folders - The folder the test starts in, and those above it up to the one with its packages: any can be the application, below which Laravel takes a path without a slash before it.
 * @param settings - What the project's settings files set.
 * @throws `PHP_TEST_SOURCE_REFUSED` (`config-cached`). The sentence names the setting and not its value, which the run's mask hides.
 */
async function refuseCachedConfiguration(
  folders: PhpProject['folders'],
  settings: readonly NamedValue[],
): Promise<void> {
  for (const { path, shown } of folders) {
    const cached = await findCachedLaravelConfig(path, settings)
    if (!cached) continue
    const [place, consequence, remedy] =
      'setting' in cached
        ? [
            `in the file that \`${cached.setting}\` names in the PHPUnit configuration or an .env file`,
            'take its settings from there',
            'Delete that file',
          ]
        : [
            `(\`${cached.path}\`)`,
            'read neither the .env files nor phpunit.xml',
            `Run \`php artisan config:clear\` in "${shown}"`,
          ]
    throw phpTestRefusal(
      'config-cached',
      `Laravel's configuration is cached ${place}, so the test would ${consequence}: it could change the database of the application instead of its own, and Codebook could not hide its password. ${remedy}, then start again.`,
      { packageRoot: shown },
    )
  }
}

/**
 * Reads what a test of this project may not show, and which PHPUnit it would start: both can change while the learner is asked.
 * Called by {@link planPhpTestExecution}, and by {@link OwnedPhpTestRun} right before the test starts.
 * @param checker - The PHP of the run.
 * @param plan - The repository's real root, the checked folder and the declaration.
 * @param secrets - Gets what is new in the project's settings files.
 * @returns The PHPUnit in force now, and the folders that these settings name for compiled views.
 * @throws `PHP_TEST_SOURCE_REFUSED` for a cached Laravel configuration, for settings that cannot be read, and for a PHPUnit or a Pest that is missing or unknown.
 * @example const { phpunit } = await readPhpProjectSettings(checker, plan, secrets)
 */
export async function readPhpProjectSettings(
  checker: PhpChecker,
  {
    workspace,
    cwd,
    configuration,
  }: Pick<PhpTestPlan, 'workspace' | 'cwd'> &
    Pick<PhpTestPlanInput, 'configuration'>,
  secrets: PhpRunSecrets,
): Promise<Pick<PhpTestPlan, 'phpunit' | 'compiledViews'>> {
  const isPest = configuration.adapter === 'pest'
  const testFile = resolve(workspace, configuration.testFile)
  const place = { packageRoot: cwd.realPath, repository: workspace }
  const project = await findPhpProject(place, async (folder) =>
    isPest
      ? hasPest(folder)
      : (await phpunitProgramsIn(folder, workspace)).length > 0,
  )
  const settings = await readPhpunitSettings(checker, project, testFile)
  const everySetting = await secrets.read({
    root: workspace,
    packageRoot: cwd.realPath,
    settings: settings.settings,
  })
  await refuseCachedConfiguration(project.folders, everySetting)
  return {
    phpunit: await (isPest
      ? findPest(project, settings, testFile)
      : findPhpunit(checker, project, settings)),
    compiledViews: compiledViewFolders(everySetting),
  }
}

/**
 * Refuses Pest 1 on a PHP that would end it before its first test: from 8.4 on PHP reports the way it declares its optional arguments as deprecated, and Pest 1 takes every report for an error. With an `error_reporting` that leaves deprecations out it runs.
 * Called by {@link planPhpTestExecution}.
 * @throws `PHP_TEST_SOURCE_REFUSED` (`pest`) with the versions that fit together.
 */
function refusePhpTooNewForPest(
  { version, reportsDeprecations }: PhpInstallation,
  { pest }: PhpunitInstallation,
  packageRoot: string,
): void {
  if (
    pest?.hasOneMethod &&
    reportsDeprecations &&
    !isLower(version, PHP_TOO_NEW_FOR_PEST_ONE)
  )
    throw phpTestRefusal(
      'pest',
      `Pest ${pest.version} cannot run on PHP ${version}: PHP ${PHP_TOO_NEW_FOR_PEST_ONE} and later report the way Pest 1 declares its arguments as deprecated, and Pest 1 ends at the first such report. Use PHP 8.3 or earlier in "${packageRoot}", or Pest 3 or later.`,
      { packageRoot },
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
 * @example (await planPhpTestExecution(input)).test.testClass // => 'Shop\\Tests\\CartTest'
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
  if ('missing' in installation)
    throw missingPhpPrerequisite(installation.missing)
  const checker = {
    php: installation.php,
    environment,
    folder: cwd.realPath,
    signal,
  }
  const { phpunit, compiledViews } = await readPhpProjectSettings(
    checker,
    { workspace, cwd, configuration },
    input.secrets,
  )
  refusePhpTooNewForPest(installation, phpunit, configuration.packageRoot)
  const test = await checkTest(workspace, configuration, checker, phpunit)
  const stops = await readPhpTestStops(workspace, configuration, signal)
  await checkPhpStopLines(stops, {
    installation,
    environment,
    readCodeLines: input.readCodeLines,
    signal,
    refuse: phpTestRefusal,
  })
  return {
    workspace,
    cwd,
    installation,
    phpunit,
    compiledViews,
    test,
    stops,
    target: {
      phpVersion: installation.version,
      xdebugVersion: installation.xdebug.version,
      phpunitVersion: phpunit.version,
      ...(phpunit.pest ? { pestVersion: phpunit.pest.version } : {}),
      runner: phpunit.runner,
      ...(test.testClass === undefined ? {} : { testClass: test.testClass }),
    },
  }
}
