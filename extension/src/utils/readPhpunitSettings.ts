import { stat } from 'node:fs/promises'
import { basename, join, matchesGlob, relative, resolve } from 'node:path'

import { z } from 'zod'

import {
  PHPUNIT_CONFIGURATION_FILES,
  PHPUNIT_CONFIGURATION_LIMIT_BYTES,
} from '../constants'

import { askPhpCheck, type PhpChecker } from './askPhpCheck'
import type { PhpProject } from './findPhpProject'
import { isAtOrInsideFolder } from './isAtOrInsideFolder'
import { phpTestRefusal, unreadablePhpSettings } from './phpTestRefusal'
import { type PhpunitCall, readPhpunitCalls } from './readPhpunitCalls'
import { repositoryPosixPath } from './repositoryPosixPath'

/** One named element of `<php>` in a PHPUnit configuration. */
export type PhpunitSetting = {
  /** `env`, `server`, `ini`, `const`, `var`, `get`, `post`, `cookie`, `files` or `request`. */
  element: string
  name: string
  value: string
  /** The file it is written in, which can be one that the configuration includes. */
  file: string
}

/** What decides how a project's tests are loaded: the settings, the configuration and the bootstrap file. */
export type PhpunitSettings = {
  /** Every named element of `<php>` in each configuration of the project, in the order of the files. */
  settings: PhpunitSetting[]
  /** The configuration in force. PHPUnit is given its path unless it finds it by itself. */
  configuration?: { path: string; isFoundByItself: boolean }
  /** The bootstrap file that the project's own command names; one in the configuration is PHPUnit's to read. */
  bootstrap?: string
}

/** One way the project starts its tests. */
type PhpunitStart = {
  /** The configuration's path; absent where PHPUnit starts without one. */
  file?: string
  bootstrap?: string
  /** What a command names as its configuration and is not there. */
  missing?: string
  /** Whether a command without a configuration runs the test all the same. */
  runsWithout?: boolean
}

const settingsAnswerSchema = z.union([
  z.object({
    settings: z.array(
      z.object({
        element: z.string(),
        name: z.string(),
        value: z.string(),
        file: z.string(),
      }),
    ),
    /** The configurations whose test suites hold the test's file, or that name no suite. */
    holding: z.array(z.string()),
  }),
  z.object({ unreadable: z.string(), why: z.string() }),
])

/** Lists the configurations that lie in a folder under a name PHPUnit looks for, the first one in force there. */
async function configurationsIn(folder: string): Promise<string[]> {
  const found: string[] = []
  for (const name of PHPUNIT_CONFIGURATION_FILES) {
    const path = join(folder, name)
    if (await stat(path).catch(() => undefined)) found.push(path)
  }
  return found
}

/** Gives the configuration a path leads to: the file itself, or the one in force in a folder. */
async function configurationAt(path: string): Promise<string | undefined> {
  const entry = await stat(path).catch(() => undefined)
  if (!entry) return undefined
  return entry.isDirectory() ? (await configurationsIn(path))[0] : path
}

/**
 * Says whether a word of a command names the test's file or a folder above it, as it stands or as a pattern that the shell fills in (`tests/*\/PriceTest.php`).
 * Called by {@link startOf}.
 * @example isNamedBy('tests/*', '/repo', '/repo/tests/Unit/PriceTest.php') // => true
 */
function isNamedBy(word: string, folder: string, testFile: string): boolean {
  if (word === '') return false
  const named = resolve(folder, word)
  if (isAtOrInsideFolder(named, testFile)) return true
  const pattern = repositoryPosixPath(folder, named)
  const parts = repositoryPosixPath(folder, testFile).split('/')
  return parts.some((_, index) =>
    matchesGlob(parts.slice(0, index + 1).join('/'), pattern),
  )
}

/** Says with which configuration and bootstrap file one command of a project starts its tests, and whether the test is among them where it has no configuration. */
async function startOf(
  { program, folder: start, configuration, bootstrap, given }: PhpunitCall,
  composerFolder: string,
  repository: string,
  testFile: string,
): Promise<PhpunitStart> {
  const folder = resolve(composerFolder, start)
  const file = await configurationAt(resolve(folder, configuration ?? ''))
  const isThere = file !== undefined && isAtOrInsideFolder(repository, file)
  if (configuration !== undefined && !isThere) return { missing: configuration }
  return {
    file,
    bootstrap: bootstrap && resolve(folder, bootstrap),
    // Without a configuration PHPUnit runs only what its words name, and Pest the folder it looks in by itself.
    runsWithout:
      file === undefined &&
      (basename(program) === 'pest' ||
        given.some((word) => isNamedBy(word, folder, testFile))),
  }
}

/** Lists the ways a project starts its tests: the commands of the nearest `composer.json` first, then PHPUnit by itself there. */
async function startsOf(
  { folders, repository }: PhpProject,
  testFile: string,
): Promise<PhpunitStart[]> {
  const starts: PhpunitStart[] = []
  for (const { path, composer } of folders) {
    for (const call of composer.commands.flatMap(readPhpunitCalls))
      starts.push(await startOf(call, path, repository, testFile))
    const [file] = await configurationsIn(path)
    if (file !== undefined) starts.push({ file })
  }
  return starts
}

/** Refuses a configuration that is no ordinary file of a reasonable size before PHP opens it. */
async function assertReadable(path: string, shown: string): Promise<void> {
  const entry = await stat(path)
  if (!entry.isFile())
    throw unreadablePhpSettings(shown, 'it is not a regular file')
  if (entry.size > PHPUNIT_CONFIGURATION_LIMIT_BYTES)
    throw unreadablePhpSettings(
      shown,
      `it is over ${PHPUNIT_CONFIGURATION_LIMIT_BYTES} bytes`,
    )
}

/** Has PHP read the configurations; without any, nothing is asked. */
async function askForSettings(
  checker: PhpChecker,
  files: readonly string[],
  testFile: string,
): Promise<{ settings: PhpunitSetting[]; holding: string[] }> {
  const [first] = files
  if (first === undefined) return { settings: [], holding: [] }
  const shown = (file: string): string => relative(checker.folder, file)
  for (const file of files) await assertReadable(file, shown(file))
  const asked = await askPhpCheck(
    checker,
    { ask: 'settings', files: [testFile, ...files] },
    settingsAnswerSchema,
  )
  if ('failure' in asked)
    throw unreadablePhpSettings(
      shown(first),
      asked.failure === 'timeout'
        ? 'PHP did not read it in time'
        : 'PHP could not read it, perhaps because its extension `dom` is missing',
    )
  const { answer } = asked
  if ('unreadable' in answer)
    throw unreadablePhpSettings(shown(answer.unreadable), answer.why)
  return answer
}

/**
 * Reads what a project's PHPUnit configurations set for PHP, and which one its test runs with. PHP's own DOM reads the files, with their XInclude, as PHPUnit does.
 *
 * Why it exists: a project whose configuration lies elsewhere names it in its script alone (`phpunit -c tests/phpunit.xml`); without it a test lacks its bootstrap file, and could reach the application's database instead of its own. A password that `<env>` or `<server>` gives a test comes back in an exception or in the name of a data set, and a mask that did not know it would not say so: so every configuration of the project is read, also those that are not in force.
 * Called by {@link readPhpProjectSettings}, for the plan and once more right before the test starts.
 *
 * @param checker - The PHP of the run, in the folder the test starts in.
 * @param project - The folders whose commands and configurations count.
 * @param testFile - The test's absolute path: of several starts the first one in the project's order counts whose configuration's test suites hold it, or that names it without a configuration, else the first with a configuration or bootstrap file.
 * @returns The settings, the configuration in force and the bootstrap file of the project's command.
 * @throws `PHP_TEST_SOURCE_REFUSED` (`settings-unreadable`) for a file that is there and cannot be read whole, and for one that the project's command names and is not there. The refusal names a line at most: PHP's own sentence can quote a value.
 * @example await readPhpunitSettings(checker, project, '/repo/tests/CartTest.php')
 * // => { settings: [{ element: 'env', name: 'DB_CONNECTION', value: 'testing', file: '/repo/phpunit.xml' }], configuration: { path: '/repo/phpunit.xml', isFoundByItself: true } }
 */
export async function readPhpunitSettings(
  checker: PhpChecker,
  project: PhpProject,
  testFile: string,
): Promise<PhpunitSettings> {
  const starts = await startsOf(project, testFile)
  const files = new Set(starts.flatMap(({ file }) => file ?? []))
  for (const { path } of project.folders)
    for (const file of await configurationsIn(path)) files.add(file)
  const { settings, holding } = await askForSettings(
    checker,
    [...files],
    testFile,
  )
  const start =
    starts.find(({ file, missing, runsWithout }) =>
      file === undefined
        ? missing !== undefined || runsWithout
        : holding.includes(file),
    ) ??
    // A command that names nothing says nothing about the test.
    starts.find(({ file, bootstrap }) => (file ?? bootstrap) !== undefined)
  if (start?.missing !== undefined)
    throw phpTestRefusal(
      'settings-unreadable',
      `A script of composer.json starts the tests with the configuration "${start.missing}", and the opened repository has no such file. A test without it could reach another database than its own. Create the file as the project's guide says, then start again.`,
      { path: start.missing },
    )
  const [ownFile] = await configurationsIn(project.start.path)
  return {
    settings,
    ...(start?.file === undefined
      ? {}
      : {
          configuration: {
            path: start.file,
            isFoundByItself: start.file === ownFile,
          },
        }),
    ...(start?.bootstrap === undefined ? {} : { bootstrap: start.bootstrap }),
  }
}
