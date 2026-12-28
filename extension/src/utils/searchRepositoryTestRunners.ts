import { readFile, realpath } from 'node:fs/promises'
import { join, posix } from 'node:path'

import {
  NEXT_PACKAGE_DISCOVERY_APP_LIMIT,
  NEXT_PACKAGE_DISCOVERY_CONCURRENCY,
  NEXT_PACKAGE_DISCOVERY_GIT_BYTES,
  NODE_TEST_READINESS_TIMEOUT_MS,
} from '../constants'
import {
  AVA_TEST_REFUSAL,
  PACKAGE_TEST_RUNNER_CONFIG_FILES,
  PACKAGE_TEST_RUNNERS,
  type PackageTestRunner,
} from '../packageTestRunnerConstants'

import { readRunnerFolder } from './findPackageTestFolder'
import { isInsideFolder } from './isInsideFolder'
import { listRepositoryFiles } from './listRepositoryFiles'
import { manifestDeclaresPackage } from './manifestDeclaresPackage'
import { parseJsonText } from './parseJsonText'
import { readInstalledPackageManifest } from './readInstalledPackageManifest'

/** One folder whose tests a runner runs, as `codebook_status` lists it. */
type TestRunnerPackage = {
  /** The folder, `.` for the repository root. */
  packageRoot: string
  ready: boolean
  missing: string[]
  /** The script of `package.json` that calls the runner. */
  script?: string
  /** The runner's configuration file in the folder. */
  config?: string
  /** Under `otherRunners`: the runner's package. */
  runner?: string
}

/** What `codebook_status` says about one kind of test runner: whether a test of it can start, and where such tests are. */
type TestRunnerReadiness = {
  ready: boolean
  missing: string[]
  packages: TestRunnerPackage[]
}

/** The kinds of runner `codebook_status` names apart: each that has an adapter, and the rest together. */
export type TestRunnerKind = PackageTestRunner | 'otherRunners'

/** The test runners found in a repository beside Vitest and Bun's: a kind is absent where the repository has none of it. */
export type RepositoryTestRunners = Partial<
  Record<TestRunnerKind, TestRunnerReadiness>
> & {
  /** Says that folders are missing from the lists; absent when the search saw every folder and lists all it found. */
  testRunnersNote?: string
}

/** Runners without an adapter of their own, and what keeps a test of theirs from the profile `node-script`, if anything. */
const OTHER_RUNNERS: Readonly<Record<string, string[]>> = {
  tape: [],
  uvu: [],
  tap: [],
  jasmine: [],
  ava: [AVA_TEST_REFUSAL],
}

/** The entries found for each kind of runner. */
type FolderRunners = Record<TestRunnerKind, TestRunnerPackage[]>

/**
 * Says whether a runner's package is installed for a folder, inside the opened repository.
 * Called by {@link runnersIn} and {@link otherRunnersIn}.
 *
 * @param root - The repository's real root.
 * @param folder - The folder.
 * @param name - The package.
 * @returns Nothing, or the sentence that names what is missing.
 * @example await missingPackageOf('/repo', '/repo/packages/a', 'mocha') // => [] with /repo/node_modules/mocha
 */
async function missingPackageOf(
  root: string,
  folder: string,
  name: string,
): Promise<string[]> {
  const installed = await readInstalledPackageManifest(folder, name)
  if (
    installed &&
    isInsideFolder(
      root,
      await realpath(installed.manifestPath).catch(() => root),
    )
  )
    return []
  return [
    `${name} is not installed in a node_modules folder of the opened repository. Ask the learner to install the repository's dependencies, then call codebook_status again.`,
  ]
}

/**
 * Lists the runners without an adapter of their own that a folder's `package.json` names; nothing else tells of them.
 * Called by {@link runnersIn}.
 *
 * @param root - The repository's real root.
 * @param packageRoot - The folder, relative to the root.
 * @param manifest - Its parsed `package.json`.
 * @returns An entry for each.
 * @example await otherRunnersIn('/repo', '.', { devDependencies: { uvu: '^0.5.6' } }) // => [{ packageRoot: '.', runner: 'uvu', ready: true, missing: [] }]
 */
async function otherRunnersIn(
  root: string,
  packageRoot: string,
  manifest: unknown,
): Promise<TestRunnerPackage[]> {
  const found: TestRunnerPackage[] = []
  for (const [runner, refusal] of Object.entries(OTHER_RUNNERS)) {
    if (!manifestDeclaresPackage(manifest, runner)) continue
    const missing = [
      ...refusal,
      ...(await missingPackageOf(root, join(root, packageRoot), runner)),
    ]
    found.push({ packageRoot, runner, ready: missing.length === 0, missing })
  }
  return found
}

/**
 * Reads which test runners one folder of the repository uses.
 * Called by {@link searchRepositoryTestRunners} for each folder with a `package.json` or a runner's configuration.
 *
 * @param root - The repository's real root.
 * @param packageRoot - The folder, relative to the root.
 * @returns The folder's entries for each kind of runner.
 * @example await runnersIn('/repo', 'packages/a') // => { jest: [{ packageRoot: 'packages/a', ready: true, missing: [], config: 'jest.config.js' }], mocha: [], otherRunners: [] }
 */
async function runnersIn(
  root: string,
  packageRoot: string,
): Promise<FolderRunners> {
  const folder = join(root, packageRoot)
  const manifest = parseJsonText(
    await readFile(join(folder, 'package.json'), 'utf8').catch(() => ''),
  )
  const found: FolderRunners = {
    jest: [],
    mocha: [],
    otherRunners: await otherRunnersIn(root, packageRoot, manifest),
  }
  for (const runner of PACKAGE_TEST_RUNNERS) {
    const {
      isRunnerFolder,
      commands: [command],
      configFiles,
    } = await readRunnerFolder(folder, runner)
    if (!isRunnerFolder && !manifestDeclaresPackage(manifest, runner)) continue
    const missing = await missingPackageOf(
      root,
      folder,
      command?.program ?? runner,
    )
    found[runner].push({
      packageRoot,
      ready: missing.length === 0,
      missing,
      ...(command ? { script: command.script } : {}),
      ...(configFiles[0] === undefined ? {} : { config: configFiles[0] }),
    })
  }
  return found
}

/**
 * Puts the entries of one kind of runner into the shape of `codebook_status`: at most as many as other lists of folders hold, the nearest to the root first.
 * Called by {@link searchRepositoryTestRunners}.
 *
 * @param packages - All entries found, in that order.
 * @returns The readiness.
 * @example readinessOf([{ packageRoot: '.', ready: true, missing: [] }]) // => { ready: true, missing: [], packages: [{ packageRoot: '.', ready: true, missing: [] }] }
 */
function readinessOf(
  packages: readonly TestRunnerPackage[],
): TestRunnerReadiness {
  const ready = packages.some((entry) => entry.ready)
  return {
    ready,
    missing: ready ? [] : [...new Set(packages.flatMap((one) => one.missing))],
    packages: packages.slice(0, NEXT_PACKAGE_DISCOVERY_APP_LIMIT),
  }
}

/**
 * Finds which test runners beside Vitest and Bun's a repository uses, from its `package.json` files and the runners' configuration files at any depth.
 *
 * Why it exists: `node-test` runs no test without the runner's name, and a chat that knows only the missing Vitest would ask the learner to install one.
 * Called for `codebook_status` alone; a start reads the cited test's own folder.
 *
 * @param workspace - The opened repository's root.
 * @param now - The clock of the time limit; tests replace it.
 * @returns The readiness of each kind of runner that the repository has.
 * @example await searchRepositoryTestRunners('/repo') // => { mocha: { ready: true, missing: [], packages: [{ packageRoot: '.', ready: true, missing: [], script: 'test' }] } }
 */
export async function searchRepositoryTestRunners(
  workspace: string,
  now: () => number = Date.now,
): Promise<RepositoryTestRunners> {
  const root = await realpath(workspace)
  const deadlineAt = now() + NODE_TEST_READINESS_TIMEOUT_MS
  const isPastDeadline = (): boolean => now() >= deadlineAt
  const listed = await listRepositoryFiles(
    root,
    ['package.json', ...Object.values(PACKAGE_TEST_RUNNER_CONFIG_FILES).flat()],
    {
      timeoutMs: NODE_TEST_READINESS_TIMEOUT_MS,
      maxBuffer: NEXT_PACKAGE_DISCOVERY_GIT_BYTES,
      isPastDeadline,
    },
  )
  const folders = [...new Set(listed.paths.map((path) => posix.dirname(path)))]
  const found: FolderRunners = { jest: [], mocha: [], otherRunners: [] }
  let looked = 0
  let hasUnreadFolder = false
  while (looked < folders.length && !isPastDeadline()) {
    const chunk = folders.slice(
      looked,
      looked + NEXT_PACKAGE_DISCOVERY_CONCURRENCY,
    )
    for (const runners of await Promise.all(
      chunk.map((folder) => runnersIn(root, folder).catch(() => undefined)),
    )) {
      // A folder that cannot be read hides no other one; the list then says that it is incomplete.
      if (!runners) {
        hasUnreadFolder = true
        continue
      }
      found.jest.push(...runners.jest)
      found.mocha.push(...runners.mocha)
      found.otherRunners.push(...runners.otherRunners)
    }
    looked += chunk.length
  }
  const lists = Object.values(found)
  const isIncomplete =
    listed.cut !== undefined ||
    looked < folders.length ||
    hasUnreadFolder ||
    lists.some((packages) => packages.length > NEXT_PACKAGE_DISCOVERY_APP_LIMIT)
  const { jest, mocha, otherRunners } = found
  return {
    ...(jest.length > 0 ? { jest: readinessOf(jest) } : {}),
    ...(mocha.length > 0 ? { mocha: readinessOf(mocha) } : {}),
    ...(otherRunners.length > 0
      ? { otherRunners: readinessOf(otherRunners) }
      : {}),
    ...(isIncomplete
      ? {
          testRunnersNote:
            'The search for Jest, Mocha and other test runners did not list every folder. A start finds the runner of the cited test by itself, whether its folder is listed or not.',
        }
      : {}),
  }
}
