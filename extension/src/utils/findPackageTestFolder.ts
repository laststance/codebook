import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { z } from 'zod'

import {
  PACKAGE_TEST_RUNNER_CONFIG_FILES,
  type PackageTestRunner,
} from '../packageTestRunnerConstants'

import { buildNodeTestEnvironment } from './buildNodeTestEnvironment'
import { parseJsonText } from './parseJsonText'
import { readRunnerCommands, type ScriptCommand } from './readRunnerCommands'
import { runUnderAbortSignal } from './runUnderAbortSignal'

const manifestSchema = z.looseObject({
  scripts: z.record(z.string(), z.unknown()).optional(),
})

/** Where a package's own command would run a test, and what it would run it with. */
export type PackageTestFolder = {
  /** The real folder. */
  folder: string
  /** The runner's configuration files in it, by name; empty when `package.json` or nothing configures the runner. */
  configFiles: string[]
  /** How the folder's own scripts call the runner, the script `test` first. */
  commands: ScriptCommand[]
}

/** What one folder says about a runner. */
type FolderFindings = Omit<PackageTestFolder, 'folder'> & {
  hasManifest: boolean
  /** Whether the runner is configured or called here. */
  isRunnerFolder: boolean
}

/**
 * Reads what one folder says about a runner: its configuration files, the runner's key in `package.json` and the scripts that call it.
 * Called by {@link findPackageTestFolder} for each folder above the test, and by {@link searchRepositoryTestRunners} for each package.
 *
 * @param folder - The folder.
 * @param runner - The runner.
 * @returns The findings; a folder without a readable `package.json` has none of its own.
 * @example await readRunnerFolder('/repo', 'jest') // => { hasManifest: true, isRunnerFolder: true, configFiles: ['jest.config.ts'], commands: [] }
 */
export async function readRunnerFolder(
  folder: string,
  runner: PackageTestRunner,
): Promise<FolderFindings> {
  const names = new Set(await readdir(folder))
  const configFiles = PACKAGE_TEST_RUNNER_CONFIG_FILES[runner].filter((name) =>
    names.has(name),
  )
  const text = names.has('package.json')
    ? await readFile(join(folder, 'package.json'), 'utf8')
    : undefined
  const manifest = manifestSchema.safeParse(
    text === undefined ? undefined : parseJsonText(text),
  ).data
  const scripts = Object.fromEntries(
    Object.entries(manifest?.scripts ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  )
  // A shell knows the folder it runs in as PWD.
  const commands = readRunnerCommands(scripts, runner, {
    ...buildNodeTestEnvironment(),
    PWD: folder,
  })
  return {
    hasManifest: text !== undefined,
    configFiles,
    commands,
    isRunnerFolder:
      configFiles.length > 0 ||
      commands.length > 0 ||
      (manifest !== undefined && runner in manifest),
  }
}

/**
 * Finds the folder a package's own `jest` or `mocha` would run the cited test in: the nearest one, from the test's folder up to the opened root, that configures the runner or calls it in a script; else the nearest one with a `package.json`; else the root.
 *
 * Why it exists: both runners read their configuration, and Mocha every relative path in it, from the folder they start in.
 * Called by {@link planPackageTestExecution} before the run's history begins.
 *
 * @param root - The opened repository's real root.
 * @param testFile - The cited test's real path inside `root`.
 * @param runner - The runner.
 * @param signal - The start's cancellation.
 * @returns The folder with what it says about the runner.
 * @throws When a folder on the way cannot be read, or when `signal` aborts.
 * @example await findPackageTestFolder('/repo', '/repo/packages/a/test/add.test.ts', 'jest', signal) // => { folder: '/repo/packages/a', configFiles: ['jest.config.js'], commands: [] }
 */
export async function findPackageTestFolder(
  root: string,
  testFile: string,
  runner: PackageTestRunner,
  signal: AbortSignal,
): Promise<PackageTestFolder> {
  let nearestPackage: PackageTestFolder | undefined
  for (let folder = dirname(testFile); ; folder = dirname(folder)) {
    const { hasManifest, isRunnerFolder, ...findings } =
      await runUnderAbortSignal(() => readRunnerFolder(folder, runner), signal)
    if (isRunnerFolder) return { folder, ...findings }
    if (hasManifest) nearestPackage ??= { folder, ...findings }
    if (folder === root)
      return nearestPackage ?? { folder: root, configFiles: [], commands: [] }
    if (folder === dirname(folder))
      throw new Error(
        'node-test looked for a package above a test file outside the opened repository.',
      )
  }
}
