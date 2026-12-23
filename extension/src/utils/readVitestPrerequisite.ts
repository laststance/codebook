import { realpath, stat } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'

import { z } from 'zod'

import {
  NODE_TEST_MINIMUM_VITEST_MAJOR,
  PRINTABLE_VITEST_VERSION,
  VITEST_PACKAGE_DIRECTORY,
  VITEST_PACKAGE_JSON_LIMIT_BYTES,
} from '../constants'

import { isInsideFolder } from './isInsideFolder'
import { readWikiRegularFile } from './readWikiRegularFile'
import { resolveOwnedRepositoryFile } from './resolveOwnedRepositoryFile'
import { resolveVitePlusBundledPackage } from './resolveVitePlusBundledPackage'

const vitestPackageSchema = z.object({
  name: z.literal('vitest'),
  version: z.string(),
})

/** What one Vitest installation, a directory's `node_modules/vitest`, offers node-test: a usable Vitest, or why it is not one. */
export type VitestInstallation =
  | {
      state: 'usable'
      version: string
      major: number
      /** The real path of its `vitest.mjs` inside the opened repository. */
      program: string
      /** The real path of its package folder. */
      packageDirectory: string
    }
  | { state: 'too-old'; version: string }
  | { state: 'unreadable-version' }
  | { state: 'links-outside' }
  | { state: 'program-missing' }

/**
 * Reads the version a Vitest package file names, printing it only as a short semantic version.
 * @param file - The package file's real path.
 * @returns The version, or `undefined` for a file above {@link VITEST_PACKAGE_JSON_LIMIT_BYTES}, one that cannot be read or does not parse, and a version that is no short semantic version.
 * @example await printableVersion('/repo/node_modules/vitest/package.json') // => '4.1.11'
 */
async function printableVersion(file: string): Promise<string | undefined> {
  const regular = await readWikiRegularFile(
    file,
    undefined,
    VITEST_PACKAGE_JSON_LIMIT_BYTES,
  )
  if (!regular) return undefined
  let decoded: unknown
  try {
    decoded = JSON.parse(regular.bytes.toString('utf8'))
  } catch {
    return undefined
  }
  const parsed = vitestPackageSchema.safeParse(decoded)
  return parsed.success && PRINTABLE_VITEST_VERSION.test(parsed.data.version)
    ? parsed.data.version
    : undefined
}

/**
 * Validates one Vitest package directory inside `root` (its `package.json` identity/version and regular-file `vitest.mjs` entry).
 * Shared by {@link readVitestPrerequisite} and {@link readVitestViaVitePlusPrerequisite} so direct `node_modules/vitest` and `vite-plus`-bundled Vitest obey one contract.
 * @param root - Canonical real path of the repository root.
 * @param packagePath - Absolute path of the Vitest package directory (symlink or canonical).
 * @returns The validated {@link VitestInstallation} state.
 * @example
 * await readVitestPackageAt('/repo', '/repo/node_modules/vitest')
 */
async function readVitestPackageAt(
  root: string,
  packagePath: string,
): Promise<VitestInstallation> {
  if (await leavesRepository(root, packagePath))
    return { state: 'links-outside' }
  const packageJsonPath = join(packagePath, 'package.json')
  const packageFile = await resolveOwnedRepositoryFile(
    root,
    relative(root, packageJsonPath),
  )
  if (!packageFile)
    return (await leavesRepository(root, packageJsonPath))
      ? { state: 'links-outside' }
      : { state: 'unreadable-version' }
  const version = await printableVersion(packageFile)
  if (version === undefined) return { state: 'unreadable-version' }
  const major = Number.parseInt(version, 10)
  if (major < NODE_TEST_MINIMUM_VITEST_MAJOR)
    return { state: 'too-old', version }
  const programEntryPath = join(packagePath, 'vitest.mjs')
  const program = await resolveOwnedRepositoryFile(
    root,
    relative(root, programEntryPath),
  )
  if (!program)
    return (await leavesRepository(root, programEntryPath))
      ? { state: 'links-outside' }
      : { state: 'program-missing' }
  const programStat = await stat(program).catch(() => undefined)
  if (!programStat?.isFile()) return { state: 'program-missing' }
  return {
    state: 'usable',
    version,
    major,
    program,
    packageDirectory: dirname(packageFile),
  }
}

/**
 * Says whether a path exists and its real path lies outside the repository, so a link into a package store outside it is named as such instead of as missing.
 * @param root - The repository's real root.
 * @param path - The path to resolve.
 * @returns `true` only for a path that resolves outside the root.
 * @example await leavesRepository('/repo', '/repo/node_modules/vitest') // => true for a link into ~/.pnpm-store
 */
async function leavesRepository(root: string, path: string): Promise<boolean> {
  const real = await realpath(path).catch(() => undefined)
  return real !== undefined && real !== root && !isInsideFolder(root, real)
}

/**
 * Tells what the Vitest installed in one directory's `node_modules/vitest` offers node-test; called for the cited test's Vitest by {@link requireOwnedVitest} and for each candidate of `codebook_status`'s readiness search by {@link searchRepositoryVitest}, which word its state into their own sentences.
 * Its files are read through realpath containment ({@link resolveOwnedRepositoryFile}), so a link that leaves the repository is not run and is named as such, and the version is kept only as a short semantic version ({@link PRINTABLE_VITEST_VERSION}), so a package's `version` field cannot carry other text into the agent's answer.
 * @param root - The opened repository's real root.
 * @param directory - The real directory whose `node_modules/vitest` exists, the root or a folder inside it.
 * @returns
 * - `usable`: version 3 or later with its program, both inside the repository.
 * - `links-outside`: the package folder, its package file or its program resolves outside the repository.
 * - `unreadable-version`: the package file is missing, unreadable, too large or names no short semantic version.
 * - `too-old`: a version below 3.
 * - `program-missing`: a supported version without `vitest.mjs`.
 * @example
 * await readVitestPrerequisite('/repo', '/repo/packages/query-core')
 * // => { state: 'usable', version: '5.0.5', major: 5, program: '/repo/node_modules/.pnpm/vitest@5.0.5/node_modules/vitest/vitest.mjs', packageDirectory: '/repo/node_modules/.pnpm/vitest@5.0.5/node_modules/vitest' }
 * await readVitestPrerequisite('/repo', '/repo') // => { state: 'too-old', version: '2.1.8' }
 */
export async function readVitestPrerequisite(
  root: string,
  directory: string,
): Promise<VitestInstallation> {
  return readVitestPackageAt(root, join(directory, VITEST_PACKAGE_DIRECTORY))
}

/**
 * Tells what the Vitest bundled under one directory's `node_modules/vite-plus` offers node-test, enforcing the same containment, manifest identity, version floor, and regular-file entry checks as {@link readVitestPrerequisite}.
 * Called by {@link requireOwnedVitest} and {@link searchRepositoryVitest} when a workspace installs `vite-plus` (`vp test`).
 * @param root - The opened repository's real root.
 * @param directory - The real directory whose `node_modules/vite-plus` exists, the root or a folder inside it.
 * @returns The validated {@link VitestInstallation} state.
 * @example
 * await readVitestViaVitePlusPrerequisite('/repo', '/repo')
 * // => { state: 'usable', version: '5.1.2', major: 5, program: '/repo/node_modules/.pnpm/vitest@5.1.2.../node_modules/vitest/vitest.mjs', packageDirectory: '...' }
 */
export async function readVitestViaVitePlusPrerequisite(
  root: string,
  directory: string,
): Promise<VitestInstallation> {
  const bundled = await resolveVitePlusBundledPackage(root, directory, 'vitest')
  if (bundled.state === 'found')
    return readVitestPackageAt(root, bundled.directory)
  if (bundled.state === 'outside-repository') return { state: 'links-outside' }
  if (bundled.state === 'target-missing') return { state: 'program-missing' }
  return { state: 'unreadable-version' }
}
