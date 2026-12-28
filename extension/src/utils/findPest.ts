import { readFile, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'

import { PEST_MINIMUM_VERSION } from '../constants'

import type { PhpProject } from './findPhpProject'
import {
  installCommandOf,
  isLower,
  loadingOptions,
  missingDependencies,
  type PhpunitInstallation,
  versionOf,
} from './findPhpunit'
import { isFile } from './isFile'
import { isInsideFolder } from './isInsideFolder'
import { phpTestRefusal } from './phpTestRefusal'
import type { PhpunitSettings } from './readPhpunitSettings'

/** Where Pest looks for `Pest.php`, helpers and datasets unless it is told another folder. */
const USUAL_TEST_DIRECTORY = 'tests'
/** Where every release of Pest says its version. */
const VERSION_IN_SOURCE =
  /function version\(\): string\s*\{\s*return '(\d+(?:\.\d+)*)[^']*'/

const readText = (path: string): Promise<string> =>
  readFile(path, 'utf8').catch(() => '')

/** Finds the folder to name to Pest when the project's `Pest.php` is not in the usual one: the nearest above the test's file that holds one. Without any `Pest.php` the usual folder serves, but Pest ends at once when it does not exist: then the topmost folder of the test's file does. Pest counts from the folder that holds its packages, also when the test starts in a package below. */
async function testDirectoryOf(
  { start, home }: PhpProject,
  testFile: string,
): Promise<string | undefined> {
  const packageRoot = start.path
  const usual = join(home.path, USUAL_TEST_DIRECTORY)
  const hasUsualFile = await isFile(join(usual, 'Pest.php'))
  if (hasUsualFile && home.path === packageRoot) return undefined
  for (
    let folder = dirname(testFile);
    isInsideFolder(packageRoot, folder);
    folder = dirname(folder)
  )
    if (await isFile(join(folder, 'Pest.php')))
      return relative(home.path, folder)
  const [topmost] = relative(packageRoot, dirname(testFile)).split(sep)
  const hasUsual = await stat(usual).then(
    (entry) => entry.isDirectory(),
    () => false,
  )
  return hasUsual || !topmost
    ? undefined
    : relative(home.path, join(packageRoot, topmost))
}

/** Gives Pest what a project without a configuration needs, where this release brings one of its own: its path, and the file it loads the packages by. Pest would else write a copy into the project, which a stopped run leaves there. */
async function ownConfigurationOf(
  vendor: string,
  settings: PhpunitSettings,
): Promise<PhpunitSettings> {
  const path = join(vendor, 'pestphp/pest/resources/base-phpunit.xml')
  return settings.configuration === undefined && (await isFile(path))
    ? {
        bootstrap: join(vendor, 'autoload.php'),
        ...settings,
        configuration: { path, isFoundByItself: false },
      }
    : settings
}

/** Says whether a folder has a Pest that Composer installed. Called by {@link readPhpProjectSettings}. @example await hasPest(project.home) // => true */
export const hasPest = ({ path, composer }: PhpProject['home']) =>
  isFile(resolve(path, composer.bin, 'pest'))

/**
 * Finds the Pest of a project where Composer put it, without starting, installing or changing anything.
 *
 * Why it exists: Pest is a program of its own around PHPUnit, and each release names a test and takes options a little differently; its own source says which one is there.
 * Called by {@link readPhpProjectSettings} for a declaration with `adapter: "pest"`.
 *
 * @param project - Where the test starts, and the folder whose packages bring Pest.
 * @param settings - The configuration in force.
 * @param testFile - The absolute path of the test's file.
 * @returns The PHPUnit that Pest starts, with the Pest itself.
 * @throws `PHP_TEST_SOURCE_REFUSED`: `dependencies-missing` when Pest is not installed, `pest` when the project does not use it, when it is a Pest 2 older than {@link PEST_MINIMUM_VERSION}, and for a Pest 1 whose packages lie above the folder the test starts in.
 * @example await findPest(project, settings, '/repo/tests/TillTest.php')
 * // => { runner: 'pest', script: 'vendor/bin/pest', version: '12.5.33', pest: { version: '4.7.8', … } }
 */
export async function findPest(
  project: PhpProject,
  settings: PhpunitSettings,
  testFile: string,
): Promise<PhpunitInstallation> {
  const { start, home } = project
  const { path: folder, shown, composer } = home
  const program = resolve(folder, composer.bin, 'pest')
  const vendor = resolve(folder, composer.vendor)
  if (!(await hasPest(home))) {
    const script = join(composer.bin, 'pest')
    if (!project.folders.some((own) => own.composer.asksFor('pestphp/pest')))
      throw phpTestRefusal(
        'pest',
        `The composer.json of "${shown}" does not ask for pestphp/pest, and \`${script}\` is not there. Declare \`adapter: "phpunit"\` for a test class, or the \`packageRoot\` whose composer.json asks for Pest.`,
        { packageRoot: shown },
      )
    if (!(await isFile(join(vendor, 'autoload.php'))))
      throw await missingDependencies(home, script)
    throw phpTestRefusal(
      'dependencies-missing',
      `The packages of "${shown}" are installed, but \`${script}\` is not there. If the development packages were left out, run \`${await installCommandOf(folder)}\` in that folder, then start again.`,
      { packageRoot: shown },
    )
  }
  const script = relative(start.path, program)
  const source = join(vendor, 'pestphp/pest/src')
  const version = VERSION_IN_SOURCE.exec(
    await readText(join(source, 'Pest.php')),
  )?.[1]
  const isFirst = version !== undefined && isLower(version, '2')
  if (
    version === undefined ||
    (!isFirst && isLower(version, PEST_MINIMUM_VERSION))
  )
    throw phpTestRefusal(
      'pest',
      `Codebook runs Pest 1, and Pest ${PEST_MINIMUM_VERSION} or later; "${shown}" has ${version === undefined ? 'one whose source does not name its version' : `Pest ${version}`}.`,
      { packageRoot: shown },
    )
  // It looks for PHPUnit's files from the folder it is started in.
  if (isFirst && folder !== start.path)
    throw phpTestRefusal(
      'pest',
      `Pest ${version} runs only in the folder that holds its packages. Declare \`packageRoot: "${shown}"\` for this test.`,
      { packageRoot: shown },
    )
  const testDirectory = await testDirectoryOf(project, testFile)
  return {
    runner: 'pest',
    script,
    version: await versionOf(join(vendor, 'phpunit/phpunit'), script),
    options: loadingOptions(await ownConfigurationOf(vendor, settings)),
    pest: {
      version,
      hasOneMethod: isFirst,
      doesNameAllBlocks: (
        await readText(join(source, 'Support/Str.php'))
      ).includes('function describe(array '),
      canSkipUnchanged: (
        await readText(join(source, 'Plugins/Tia.php'))
      ).includes("'--no-tia'"),
      ...(testDirectory === undefined ? {} : { testDirectory }),
    },
  }
}
