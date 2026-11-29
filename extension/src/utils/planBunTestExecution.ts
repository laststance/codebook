import { findBunTestWorkingFolder } from './findBunTestWorkingFolder'
import { repositoryPosixPath } from './repositoryPosixPath'
import { requireBunTestRuntime } from './requireBunTestRuntime'
import type { ResolvedBunRuntime } from './resolveBunRuntime'

/** The plan's facts the node-test run manifest adds beside the configuration of an `adapter: "bun-test"` run; the folder is relative to the opened root, POSIX form. */
export type BunTestExecutionSummary = {
  runner: 'bun-test'
  /** The folder `bun test` runs in, `.` at the opened root. */
  workingFolder: string
  /** Whether that folder holds the `bunfig.toml` Bun reads. */
  workingFolderHasBunfig: boolean
  /** The Bun the run launches: its absolute path, as the lookup found it. */
  bunExecutable: string
  bunVersion: string
}

/** How one cited test of an `adapter: "bun-test"` run runs, computed once before the run's history begins and compared again right before the launch (`prepareBunTestLaunch`). */
export type BunTestExecutionPlan = {
  runner: 'bun-test'
  /** The real folder `bun test` runs in. */
  workingFolder: string
  /** The cited test relative to the working folder, POSIX form, with a leading `./`, so Bun selects exactly that file. */
  testPath: string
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
}

/**
 * Plans how one cited test of an `adapter: "bun-test"` run runs the way its package's own `bun test` would: in the nearest folder at or above the test that holds a `package.json` (the opened root when none does), with the `bunfig.toml` of that folder, on the learner's Bun ({@link requireBunTestRuntime}, 1.4.4 or later).
 * There is no Vitest search, root claim or listing for this runner: Bun selects the file by its `./` path and the test by an anchored title pattern.
 * Called by the study environment's check before the run's history begins, so a missing Bun is refused before the history; `prepareBunTestLaunch` compares the working folder again right before the launch.
 * @param input - The repository's real root, the cited test's real path and the Bun lookup.
 * @returns The working folder, the test's path from it, the Bun and the manifest's facts.
 * @throws `PREREQUISITE_MISSING` naming Bun when no usable Bun is found.
 * @example
 * await planBunTestExecution({ root: '/repo', testFile: '/repo/packages/app/test/slug.test.ts' })
 * // => { runner: 'bun-test', workingFolder: '/repo/packages/app', testPath: './test/slug.test.ts', bun, summary: { runner: 'bun-test', workingFolder: 'packages/app', workingFolderHasBunfig: false, bunExecutable: '/Users/learner/.bun/bin/bun', bunVersion: '1.4.5' } }
 */
export async function planBunTestExecution(
  input: BunTestPlanInput,
): Promise<BunTestExecutionPlan> {
  const { folder, hasBunfig } = await findBunTestWorkingFolder(
    input.root,
    input.testFile,
  )
  const bun = await (input.resolveBun ?? requireBunTestRuntime)()
  return {
    runner: 'bun-test',
    workingFolder: folder,
    testPath: `./${repositoryPosixPath(folder, input.testFile)}`,
    bun,
    summary: {
      runner: 'bun-test',
      workingFolder: repositoryPosixPath(input.root, folder),
      workingFolderHasBunfig: hasBunfig,
      bunExecutable: bun.executable,
      bunVersion: bun.version,
    },
  }
}
