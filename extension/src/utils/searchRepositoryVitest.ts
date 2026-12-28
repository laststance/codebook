import { lstat, realpath } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'

import {
  MILLISECONDS_PER_SECOND,
  NEXT_PACKAGE_DISCOVERY_CONCURRENCY,
  NEXT_PACKAGE_DISCOVERY_GIT_BYTES,
  NODE_TEST_MINIMUM_VITEST_MAJOR,
  NODE_TEST_READINESS_TIMEOUT_MS,
  VITE_PLUS_PACKAGE_DIRECTORY,
  VITEST_PACKAGE_DIRECTORY,
} from '../constants'

import { isMissingEntryError } from './isMissingEntryError'
import {
  listRepositoryFiles,
  type RepositoryFileList,
} from './listRepositoryFiles'
import {
  readVitestPrerequisite,
  readVitestViaVitePlusPrerequisite,
  type VitestInstallation,
} from './readVitestPrerequisite'
import {
  manifestVitestPreference,
  type OwnedVitestSource,
} from './requireOwnedVitest'

/** What `codebook_status`'s readiness search found, as `profiles['node-test'].vitestSearch` names it. */
export type NodeTestVitestSearch = 'usable' | 'none' | 'unusable' | 'incomplete'
/** The readiness search's answer: the state, with the sentence that `missing` holds where a Vitest was found or can still be there. */
type RepositoryVitestSearch =
  | { vitestSearch: 'usable' | 'none' }
  | { vitestSearch: 'unusable' | 'incomplete'; missing: string }

/** What every sentence about a missing Vitest ends with: the search decides nothing about a start. */
const START_LOOKS_ITSELF =
  "A start looks for Vitest in the cited test's own package, whatever this search found."

type DirectoryVitestProbe = {
  source: OwnedVitestSource
  installation: VitestInstallation
}

/** Probes one `node_modules` directory entry (`vitest` or `vite-plus`) in `absolute`. */
async function probeVitestEntryAt(
  root: string,
  absolute: string,
  source: OwnedVitestSource,
): Promise<DirectoryVitestProbe | undefined> {
  const relativeDir =
    source === 'vite-plus'
      ? VITE_PLUS_PACKAGE_DIRECTORY
      : VITEST_PACKAGE_DIRECTORY
  const entry = await lstat(join(absolute, relativeDir)).then(
    () => 'present' as const,
    (error: unknown) =>
      isMissingEntryError(error) ? undefined : ('unreadable' as const),
  )
  if (!entry) return undefined
  if (entry === 'unreadable')
    return { source, installation: { state: 'unreadable-version' } }
  const installation =
    source === 'vite-plus'
      ? await readVitestViaVitePlusPrerequisite(root, absolute)
      : await readVitestPrerequisite(root, absolute)
  return { source, installation }
}

/** Probes `source` in ancestor folders from `dirname(absolute)` up to `root`, stopping at the first entry found. */
async function probeAncestorVitestEntry(
  root: string,
  absolute: string,
  source: OwnedVitestSource,
): Promise<DirectoryVitestProbe | undefined> {
  if (absolute === root) return undefined
  for (let current = dirname(absolute); ; current = dirname(current)) {
    const probe = await probeVitestEntryAt(root, current, source)
    if (probe !== undefined) return probe
    if (current === root) return undefined
    const parent = dirname(current)
    if (parent === current) return undefined
  }
}

/**
 * Looks at one folder's `node_modules/vitest` and `node_modules/vite-plus` following the same manifest preference as {@link requireOwnedVitest} (including hoisted ancestor `vite-plus` when a nested package prefers `vite-plus`), so `codebook_status` and `codebook_start` agree.
 * Called by {@link searchRepositoryVitest} for every folder it looks at.
 * @param root - The repository's real root.
 * @param absolute - The folder's absolute path.
 * @returns The selected probe, or `undefined` when neither entry exists.
 * @example await installationIn('/repo', '/repo/packages/a') // => { source: 'vitest', installation: { state: 'too-old', version: '2.1.8' } }
 */
async function installationIn(
  root: string,
  absolute: string,
): Promise<DirectoryVitestProbe | undefined> {
  const preference = await manifestVitestPreference(root, absolute)
  if (preference !== undefined) {
    const primary = await probeVitestEntryAt(root, absolute, preference)
    if (primary !== undefined) return primary
    if (preference === 'vite-plus') {
      const hoisted = await probeAncestorVitestEntry(
        root,
        absolute,
        'vite-plus',
      )
      if (hoisted?.installation.state === 'usable') return hoisted
    }
    const fallback: OwnedVitestSource =
      preference === 'vite-plus' ? 'vitest' : 'vite-plus'
    return probeVitestEntryAt(root, absolute, fallback)
  }
  const direct = await probeVitestEntryAt(root, absolute, 'vitest')
  // Match requireOwnedVitest: an existing direct node_modules/vitest wins over vite-plus even when unusable.
  if (direct !== undefined) return direct
  return probeVitestEntryAt(root, absolute, 'vite-plus')
}

/**
 * Words the state of the first Vitest found when none is usable, in the `missing` sentence's place for it.
 * @param installation - The first found installation's state.
 * @returns The words after "<path>/node_modules/vitest,".
 * @example unusableWords({ state: 'too-old', version: '2.1.8' }) // => 'is 2.1.8'
 */
function unusableWords(
  installation: Exclude<VitestInstallation, { state: 'usable' }>,
  source: OwnedVitestSource = 'vitest',
): string {
  const fromVitePlus = source === 'vite-plus'
  switch (installation.state) {
    case 'too-old':
      return fromVitePlus
        ? `bundles Vitest ${installation.version}`
        : `is ${installation.version}`
    case 'unreadable-version':
      return fromVitePlus
        ? 'has an unreadable vite-plus or Vitest version'
        : 'is an unreadable version'
    case 'links-outside':
      return 'links outside the repository'
    case 'program-missing':
      return fromVitePlus
        ? 'is missing its bundled Vitest program vitest.mjs'
        : 'is missing its program vitest.mjs'
  }
}

/** Why a search ended before it looked at every folder: {@link listRepositoryFiles}'s reason, or its own time. */
type SearchCut = NonNullable<RepositoryFileList['cut']>

/** The words of each {@link SearchCut} behind the folders the search looked at. */
const CUT_WORDS: Record<SearchCut, string> = {
  deadline: `and its ${NODE_TEST_READINESS_TIMEOUT_MS / MILLISECONDS_PER_SECOND} seconds were over before it had looked at the others`,
  'git-failed': 'and Git could not list the others',
  'skipped-path': 'and could not read every folder of the repository',
}

/**
 * Words the readiness search's answer when no candidate was usable: `incomplete` when it did not look everywhere, so it asks for no install; else `unusable` naming the first Vitest found; else `none`.
 * Called by {@link searchRepositoryVitest} once it looked at its folders.
 * @param ending - How many folders it looked at, why it did not look at more, and the first Vitest found.
 * @returns The state, with the sentence `missing` holds; none for `none`, which {@link missingVitestOf} words by the repository's other runners.
 * @example unfinishedSearchAnswer({ looked: 256, cut: 'deadline' }) // => { vitestSearch: 'incomplete', missing: 'node-test found no usable Vitest in the folders it looked at (256: …' }
 */
function unfinishedSearchAnswer(ending: {
  looked: number
  cut?: SearchCut
  firstFound?: {
    path: string
    source: OwnedVitestSource
    installation: Exclude<VitestInstallation, { state: 'usable' }>
  }
}): RepositoryVitestSearch {
  if (ending.cut)
    return {
      vitestSearch: 'incomplete',
      missing: `node-test found no usable Vitest in the folders it looked at (${ending.looked}: the repository root, then those with a package.json, nearest to the root first), ${CUT_WORDS[ending.cut]}. ${START_LOOKS_ITSELF}`,
    }
  if (ending.firstFound) {
    const entryDir =
      ending.firstFound.source === 'vite-plus'
        ? VITE_PLUS_PACKAGE_DIRECTORY
        : VITEST_PACKAGE_DIRECTORY
    return {
      vitestSearch: 'unusable',
      missing: `node-test needs Vitest ${NODE_TEST_MINIMUM_VITEST_MAJOR} or later at the repository root or in one of its packages; the first one found, ${ending.firstFound.path}/${entryDir}, ${unusableWords(ending.firstFound.installation, ending.firstFound.source)}. Ask the learner to install or upgrade it, then call codebook_status again. ${START_LOOKS_ITSELF}`,
    }
  }
  return { vitestSearch: 'none' }
}

/**
 * Looks for a usable Vitest (3 or later, inside the repository, with its program) in `node_modules/vitest` at the repository root and beside every `package.json` of the repository, at any depth, for `codebook_status`'s node-test readiness; a start does not wait on it, since the start checks the cited test's own Vitest.
 * The root comes first, then the packages nearest to it; the search is ready as soon as one candidate is usable and stops after {@link NODE_TEST_READINESS_TIMEOUT_MS}. Called by the study environment's prerequisites.
 * @param workspace - The opened repository's root.
 * @param now - The clock the time limit is read on; tests replace it.
 * @returns
 * - `usable` once one candidate is usable.
 * - `incomplete` when the time was over first or not every folder could be listed or read, with a sentence that names how many folders it looked at and asks for no install.
 * - `unusable` naming the first Vitest found and its state, when one was found but none is usable.
 * - `none` when no folder it looked at has one.
 * @example
 * await searchRepositoryVitest('/repo') // => { vitestSearch: 'usable' } for /repo/libs/shared/parser/node_modules/vitest 5.0.0
 * await searchRepositoryVitest('/old')  // => { vitestSearch: 'unusable', missing: 'node-test needs Vitest 3 or later at the repository root or in one of its packages; the first one found, ./node_modules/vitest, is 2.1.8. …' }
 */
export async function searchRepositoryVitest(
  workspace: string,
  now: () => number = Date.now,
): Promise<RepositoryVitestSearch> {
  const root = await realpath(workspace)
  const deadlineAt = now() + NODE_TEST_READINESS_TIMEOUT_MS
  const isPastDeadline = (): boolean => now() >= deadlineAt
  const listed = await listRepositoryFiles(root, ['package.json'], {
    timeoutMs: NODE_TEST_READINESS_TIMEOUT_MS,
    maxBuffer: NEXT_PACKAGE_DISCOVERY_GIT_BYTES,
    isPastDeadline,
  })
  // The root counts also without a package.json of its own.
  const folders = [
    ...new Set(['.', ...listed.paths.map((path) => posix.dirname(path))]),
  ]
  let firstFound: Parameters<typeof unfinishedSearchAnswer>[0]['firstFound']
  let looked = 0
  while (looked < folders.length) {
    const chunk = folders.slice(
      looked,
      looked + NEXT_PACKAGE_DISCOVERY_CONCURRENCY,
    )
    const probes = await Promise.all(
      chunk.map((folder) => installationIn(root, join(root, folder))),
    )
    looked += chunk.length
    for (const [index, found] of probes.entries()) {
      if (found?.installation.state === 'usable')
        return { vitestSearch: 'usable' }
      if (found)
        firstFound ??= {
          path: chunk[index] ?? '.',
          source: found.source,
          installation: found.installation,
        }
    }
    if (looked < folders.length && isPastDeadline())
      return unfinishedSearchAnswer({ looked, cut: 'deadline' })
  }
  return unfinishedSearchAnswer({ looked, cut: listed.cut, firstFound })
}
