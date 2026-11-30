import { findBunTestWorkingFolder } from './findBunTestWorkingFolder'
import { repositoryPosixPath } from './repositoryPosixPath'
import { requireBunTestRuntime } from './requireBunTestRuntime'
import type { ResolvedBunRuntime } from './resolveBunRuntime'

/** The plan's facts the node-test run manifest adds beside the configuration of an `adapter: "bun-test"` run, which the chat reads: the folder is relative to the opened root, POSIX form, and no fact names a path outside the repository. */
export type BunTestExecutionSummary = {
  runner: 'bun-test'
  /** The folder `bun test` runs in, `.` at the opened root. */
  workingFolder: string
  /** Whether that folder holds the `bunfig.toml` Bun reads. */
  workingFolderHasBunfig: boolean
  /** The release of the Bun the run launches, as it reported it. Its absolute path stays in the plan ({@link BunTestExecutionPlan}'s `bun`): a path in the learner's home names the learner. */
  bunVersion: string
}

/** How one cited test of an `adapter: "bun-test"` run runs, computed once before the run's history begins and compared again right before the launch (`prepareBunTestLaunch`). */
export type BunTestExecutionPlan = {
  runner: 'bun-test'
  /** The real folder `bun test` runs in. */
  workingFolder: string
  /** The cited test relative to the working folder, POSIX form, with a leading `./`, so Bun selects exactly that file. */
  testPath: string
  /** The content identity of the working folder's `bunfig.toml` as the plan read it: the SHA-256 of its bytes, its size, modification time and file id for one larger than {@link BUN_TEST_BUNFIG_HASH_LIMIT_BYTES}, or `unreadable`; absent when the folder holds none. The launch compares it again, so a `bunfig.toml` edited since (another test preload, for example) is refused instead of setting the test up unnoticed. It stays out of the manifest's {@link BunTestExecutionSummary}, which names only `workingFolderHasBunfig`. */
  bunfigIdentity?: string
  bun: ResolvedBunRuntime
  summary: BunTestExecutionSummary
}

/** What {@link planBunTestExecution} plans from: the repository, the cited test and the Bun lookup. */
type BunTestPlanInput = {
  /** The opened repository's real root. */
  root: string
  /** The cited test's real path, checked inside the root. */
  testFile: string
  /** Finds the learner's Bun; the real lookup of a test start unless a test replaces it. */
  resolveBun?: () => Promise<ResolvedBunRuntime>
  /** The start's cancellation: a Stop ends the walk's looks for the working folder and the read of its `bunfig.toml` at once, also a look or read the file system still holds, and the plan then rejects with its reason, before Bun is looked for. */
  signal?: AbortSignal
}

/**
 * Plans how one cited test of an `adapter: "bun-test"` run runs the way its package's own `bun test` would: in the nearest folder at or above the test that holds a `package.json` (the opened root when none does), with the `bunfig.toml` of that folder, on the learner's Bun ({@link requireBunTestRuntime}, 1.4.4 or later).
 * There is no Vitest search, root claim or listing for this runner: Bun selects the file by its `./` path and the test by an anchored title pattern.
 * Called by the study environment's check before the run's history begins, so a missing Bun is refused before the history; `prepareBunTestLaunch` compares the working folder, its `bunfig.toml`, the test's path from it and the Bun again right before the launch.
 * @param input - The repository's real root, the cited test's real path, the Bun lookup and the start's cancellation.
 * @returns The working folder, the test's path from it, the content identity of the folder's `bunfig.toml` when it holds one, the Bun and the manifest's facts.
 * @throws `PREREQUISITE_MISSING` naming Bun when no usable Bun is found; the cancellation's reason when the start was stopped while the walk looked for the working folder or read its `bunfig.toml`, and then no Bun is looked for.
 * @example
 * await planBunTestExecution({ root: '/repo', testFile: '/repo/packages/app/test/slug.test.ts' })
 * // => { runner: 'bun-test', workingFolder: '/repo/packages/app', testPath: './test/slug.test.ts', bun: { executable: '/Users/learner/.bun/bin/bun', version: '1.4.5' }, summary: { runner: 'bun-test', workingFolder: 'packages/app', workingFolderHasBunfig: false, bunVersion: '1.4.5' } }
 * // with packages/app/bunfig.toml holding "[test]\n", also bunfigIdentity: '6755…8ad5', and workingFolderHasBunfig: true
 */
export async function planBunTestExecution(
  input: BunTestPlanInput,
): Promise<BunTestExecutionPlan> {
  const { folder, hasBunfig, bunfigIdentity } = await findBunTestWorkingFolder(
    input.root,
    input.testFile,
    input.signal,
  )
  // The walk's every look ends with the cancellation's check, its last look included, so a Stop during the walk starts no Bun lookup.
  const bun = await (input.resolveBun ?? requireBunTestRuntime)()
  return {
    runner: 'bun-test',
    workingFolder: folder,
    testPath: `./${repositoryPosixPath(folder, input.testFile)}`,
    // Absent, not undefined, for a folder without a bunfig.toml.
    ...(bunfigIdentity !== undefined && { bunfigIdentity }),
    bun,
    summary: {
      runner: 'bun-test',
      workingFolder: repositoryPosixPath(input.root, folder),
      workingFolderHasBunfig: hasBunfig,
      bunVersion: bun.version,
    },
  }
}
