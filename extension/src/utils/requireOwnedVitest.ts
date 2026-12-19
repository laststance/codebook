import { lstat } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'

import { z } from 'zod'

import {
  NODE_TEST_MINIMUM_VITEST_MAJOR,
  VITE_PLUS_PACKAGE_DIRECTORY,
  VITE_PLUS_PACKAGE_NAME,
  VITEST_PACKAGE_DIRECTORY,
} from '../constants'
import { StudyError } from '../errors'

import { isMissingEntryError } from './isMissingEntryError'
import { manifestDeclaresPackage } from './manifestDeclaresPackage'
import { isVitePlusTestCommand } from './parseViteDevScript'
import {
  readVitestPrerequisite,
  readVitestViaVitePlusPrerequisite,
} from './readVitestPrerequisite'
import { readWikiRegularFile } from './readWikiRegularFile'
import { repositoryPosixPath } from './repositoryPosixPath'
import { isFolderOrInside } from './resolveNextPackage'
import { resolveOwnedRepositoryFile } from './resolveOwnedRepositoryFile'
import { unreadableFolderRefusal } from './unreadableFolderRefusal'

const testScriptSchema = z.object({
  scripts: z.object({ test: z.string().optional() }).optional(),
})

/** Same 1 MiB manifest cap used by repository package manifest readers so large monorepo root manifests are not skipped. */
const MANIFEST_PREFERENCE_LIMIT_BYTES = 1_048_576

/** How an owned Vitest installation was reached inside the repository. */
export type OwnedVitestSource = 'vitest' | 'vite-plus'

/** The Vitest a node-test run launches for one cited test: the one Node resolves from its Vitest root (direct `vitest` or bundled through `vite-plus`). */
export type OwnedVitest = {
  /** The Vitest major version, which words the title separator of the name filter. */
  major: number
  /** The printable version, compared again right before the launch. */
  version: string
  /** The real path of its `vitest.mjs` inside the opened repository. */
  program: string
  /** The real path of its package folder, compared again right before the launch. */
  packageDirectory: string
  /** The real directory whose `node_modules/vitest` or `node_modules/vite-plus` it is: the Vitest root or the nearest ancestor that has one. */
  directory: string
  /** Whether the Vitest installation came from direct `node_modules/vitest` or `node_modules/vite-plus`. */
  source?: OwnedVitestSource
}

type FoundVitestEntry = {
  directory: string
  source: OwnedVitestSource
}

/** Classifies a parsed `package.json` into `'vite-plus'`, `'vitest'`, or `undefined`. */
function classifyManifestVitestPreference(
  parsed: unknown,
): OwnedVitestSource | undefined {
  const declaresVitest = manifestDeclaresPackage(parsed, 'vitest')
  const declaresVitePlus = manifestDeclaresPackage(
    parsed,
    VITE_PLUS_PACKAGE_NAME,
  )
  if (!declaresVitest && !declaresVitePlus) return undefined
  if (!declaresVitest) return 'vite-plus'
  if (!declaresVitePlus) return 'vitest'
  const scripts = testScriptSchema.safeParse(parsed)
  const testScript = scripts.success ? scripts.data.scripts?.test : undefined
  return typeof testScript === 'string' && isVitePlusTestCommand(testScript)
    ? 'vite-plus'
    : 'vitest'
}

/**
 * Reads one contained `package.json` via a bounded `O_NOFOLLOW` regular-file read and reports which Vitest source it prefers:
 * - `'vite-plus'` when it declares `vite-plus` alone, OR declares both `vite-plus` and `vitest` with `scripts.test` invoking `vp test`;
 * - `'vitest'` when it declares `vitest` (without `scripts.test` invoking `vp test`);
 * - `undefined` when it declares neither (or cannot be read inside `root`).
 * Shared by {@link prefersVitePlusAt} and {@link searchRepositoryVitest} so status readiness and start resolution obey one precedence rule.
 * @param root - Canonical repository root.
 * @param directory - Candidate directory whose `package.json` is checked.
 * @returns Preferred Vitest source, or `undefined` when unspecified.
 * @example await manifestVitestPreference('/repo', '/repo') // => 'vite-plus'
 */
export async function manifestVitestPreference(
  root: string,
  directory: string,
): Promise<OwnedVitestSource | undefined> {
  const manifestPath = join(directory, 'package.json')
  const manifestFile = await resolveOwnedRepositoryFile(
    root,
    relative(root, manifestPath),
  )
  if (manifestFile === undefined) return undefined
  const regular = await readWikiRegularFile(
    manifestFile,
    undefined,
    MANIFEST_PREFERENCE_LIMIT_BYTES,
  )
  if (!regular) return undefined
  try {
    return classifyManifestVitestPreference(
      JSON.parse(regular.bytes.toString('utf8')),
    )
  } catch {
    return undefined
  }
}

/**
 * Checks whether the nearest declaring `package.json` from `vitestRoot` up to `root` declares `vite-plus` without declaring `vitest`, so `vp test` resolves Vite+'s bundled Vitest before any unrelated hoisted `node_modules/vitest`.
 * Called by {@link requireOwnedVitest}.
 * @param root - Canonical repository root.
 * @param vitestRoot - Real directory of the test's Vitest root.
 * @returns `true` when the nearest manifest declaring either package declares `vite-plus` alone.
 * @example
 * await prefersVitePlusAt('/repo', '/repo/packages/core') // => true when root package.json declares vite-plus without vitest
 */
async function prefersVitePlusAt(
  root: string,
  vitestRoot: string,
): Promise<boolean> {
  for (let current = vitestRoot; ; current = dirname(current)) {
    if (!isFolderOrInside(root, current)) return false
    const preference = await manifestVitestPreference(root, current)
    if (preference !== undefined) return preference === 'vite-plus'
    if (current === root) return false
    const parent = dirname(current)
    if (parent === current) return false
  }
}

/** Checks whether one `node_modules/<pkg>` entry exists at `directory`, throwing {@link unreadableFolderRefusal} on non-ENOENT errors. */
async function hasModuleEntry(
  root: string,
  directory: string,
  relativeDirectory: string,
  testFile: string,
): Promise<boolean> {
  const entry = join(directory, relativeDirectory)
  return lstat(entry).then(
    () => true,
    (error: unknown) => {
      if (isMissingEntryError(error)) return false
      throw unreadableFolderRefusal(root, entry, testFile, error)
    },
  )
}

/** Walks from `vitestRoot` up to `root` looking for one Vitest source (`vitest` or `vite-plus`). */
async function walkVitestSource(
  root: string,
  vitestRoot: string,
  testFile: string,
  source: OwnedVitestSource,
): Promise<FoundVitestEntry | undefined> {
  const relativeDirectory =
    source === 'vite-plus'
      ? VITE_PLUS_PACKAGE_DIRECTORY
      : VITEST_PACKAGE_DIRECTORY
  for (let directory = vitestRoot; ;) {
    if (await hasModuleEntry(root, directory, relativeDirectory, testFile))
      return { directory, source }
    if (directory === root) return undefined
    const parent = dirname(directory)
    // Defensive: every caller passes a folder inside the canonical root, so the walk meets the root before the file system's.
    if (parent === directory)
      throw new Error(
        'node-test looked for Vitest above a folder outside the opened repository.',
      )
    directory = parent
  }
}

/**
 * Finds the nearest directory from `vitestRoot` up to `root` holding `node_modules/vitest` or `node_modules/vite-plus`, completing the upward walk for the preferred source before falling back to the other.
 * Called by {@link requireOwnedVitest}.
 * @param root - Canonical repository root.
 * @param vitestRoot - Real Vitest root inside `root`.
 * @param testFile - Cited test's real path, named in unreadable-folder refusals.
 * @param preferVitePlus - Whether to search `node_modules/vite-plus` across the upward walk before `node_modules/vitest`.
 * @returns The found directory and source, or `undefined` when neither exists up to `root`.
 * @example await findVitestDirectory('/repo', '/repo/packages/core', '/repo/packages/core/a.test.ts', true)
 */
async function findVitestDirectory(
  root: string,
  vitestRoot: string,
  testFile: string,
  preferVitePlus: boolean,
): Promise<FoundVitestEntry | undefined> {
  const order: readonly OwnedVitestSource[] = preferVitePlus
    ? ['vite-plus', 'vitest']
    : ['vitest', 'vite-plus']
  for (const source of order) {
    const found = await walkVitestSource(root, vitestRoot, testFile, source)
    if (found) return found
  }
  return undefined
}

/** Formats the repository-relative path of the `node_modules` entry (`vitest` or `vite-plus`) for truthful refusal messages. */
export function ownedVitestEntryPath(
  root: string,
  directory: string,
  source: OwnedVitestSource = 'vitest',
): string {
  const at = repositoryPosixPath(root, directory)
  const suffix =
    source === 'vite-plus'
      ? VITE_PLUS_PACKAGE_DIRECTORY
      : VITEST_PACKAGE_DIRECTORY
  return `${at}/${suffix}`
}

/**
 * Requires the Vitest a node-test run launches for the cited test: direct `node_modules/vitest` or bundled under `node_modules/vite-plus`, inside the repository, version 4 or later, with its regular-file `vitest.mjs` program.
 * Called by {@link planNodeTestExecution} and {@link prepareNodeTestLaunch}.
 * @param root - The opened repository's real root.
 * @param vitestRoot - The real Vitest root of the cited test.
 * @param testFile - The cited test's real path, named in each refusal.
 * @returns The Vitest's major and printable version, its program, its package folder, the directory that holds it, and its source (`vitest` or `vite-plus`).
 * @throws A `PREREQUISITE_MISSING` {@link StudyError} whose sentence names the test file, the folder and the fix, ending "then start the test again".
 * @example
 * await requireOwnedVitest('/repo', '/repo/packages/query-core', '/repo/packages/query-core/src/query.test.ts')
 * // => { major: 5, version: '5.0.5', program: '/repo/node_modules/vitest/vitest.mjs', packageDirectory: '/repo/node_modules/vitest', directory: '/repo', source: 'vitest' }
 */
export async function requireOwnedVitest(
  root: string,
  vitestRoot: string,
  testFile: string,
  searchDirectory: string = vitestRoot,
): Promise<OwnedVitest> {
  const testPath = repositoryPosixPath(root, testFile)
  const preferVitePlus = await prefersVitePlusAt(root, searchDirectory)
  const entry = await findVitestDirectory(
    root,
    searchDirectory,
    testFile,
    preferVitePlus,
  )
  if (!entry)
    throw new StudyError(
      'PREREQUISITE_MISSING',
      `node-test needs Vitest ${NODE_TEST_MINIMUM_VITEST_MAJOR} or later for ${testPath}; none was found in ${repositoryPosixPath(root, vitestRoot)}/node_modules/vitest (or node_modules/vite-plus) or above it inside the repository. Ask the learner to install Vitest in that package or at the repository root, then start the test again.`,
    )
  const installation =
    entry.source === 'vite-plus'
      ? await readVitestViaVitePlusPrerequisite(root, entry.directory)
      : await readVitestPrerequisite(root, entry.directory)
  const entryPath = ownedVitestEntryPath(root, entry.directory, entry.source)
  const fromVitePlus = entry.source === 'vite-plus'
  // Older Vitest lacks the verified file listing, exclusion and report behavior this exact selection relies on.
  switch (installation.state) {
    case 'usable':
      return {
        major: installation.major,
        version: installation.version,
        program: installation.program,
        packageDirectory: installation.packageDirectory,
        directory: entry.directory,
        source: entry.source,
      }
    case 'too-old':
      throw new StudyError(
        'PREREQUISITE_MISSING',
        `node-test needs Vitest ${NODE_TEST_MINIMUM_VITEST_MAJOR} or later for ${testPath}; ${fromVitePlus ? `Vitest bundled with ${entryPath}` : entryPath} is ${installation.version}. Ask the learner to upgrade it, then start the test again.`,
      )
    case 'unreadable-version':
      throw new StudyError(
        'PREREQUISITE_MISSING',
        `node-test cannot read the version of ${entryPath} for ${testPath}: its package.json is missing, unreadable or not a ${fromVitePlus ? 'valid vite-plus/Vitest' : 'Vitest'} package file. Ask the learner to reinstall the dependencies, then start the test again.`,
      )
    case 'program-missing':
      throw new StudyError(
        'PREREQUISITE_MISSING',
        fromVitePlus
          ? `node-test needs Vitest's vitest.mjs program bundled with ${entryPath} for ${testPath}; reinstall dependencies there, then start the test again.`
          : `node-test needs the Vitest program ${entryPath}/vitest.mjs for ${testPath}; reinstall Vitest there, then start the test again.`,
      )
    case 'links-outside':
      throw new StudyError(
        'PREREQUISITE_MISSING',
        `node-test needs Vitest ${NODE_TEST_MINIMUM_VITEST_MAJOR} or later inside the repository for ${testPath}; ${entryPath} links outside it (for example to a package store outside the repository), which Codebook does not run. Ask the learner to install the dependencies so that Vitest lies inside the repository, then start the test again.`,
      )
  }
}
