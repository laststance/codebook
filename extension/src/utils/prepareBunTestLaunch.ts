import { randomUUID } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { BUN_TEST_BOOTSTRAP } from '../bunTestBootstrapPath'
import { REPOSITORY_RUN_TIMEOUT_MS } from '../constants'
import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'

import {
  checkNodeTestFiles,
  type CheckedNodeTestStop,
} from './checkNodeTestFiles'
import { escapeRegExp } from './escapeRegExp'
import { findBunTestWorkingFolder } from './findBunTestWorkingFolder'
import { nodeTestPlanChangedText } from './nodeTestPlanChangedText'
import type {
  BunTestExecutionPlan,
  BunTestExecutionSummary,
} from './planBunTestExecution'
import { repositoryPosixPath } from './repositoryPosixPath'
import { requireBunTestRuntime } from './requireBunTestRuntime'
import { requireNodeTestTitles } from './requireNodeTestTitles'
import type { ResolvedBunRuntime } from './resolveBunRuntime'

/** One `bun test` command of an `adapter: "bun-test"` run, sealed right before the launch, with the private report folder the run removes on release. */
export type PreparedBunTestLaunch = {
  runner: 'bun-test'
  /** The opened repository's real root: source checks, citations, the debugger's attach, history and replay stay bound to it. */
  workspace: string
  /** The real folder `bun test` runs in ({@link findBunTestWorkingFolder}). */
  workingFolder: string
  /** The plan's facts, journaled when the test starts. */
  execution: BunTestExecutionSummary
  testFile: string
  testTitles: string[]
  stops: CheckedNodeTestStop[]
  /** The learner's Bun executable. */
  program: string
  args: string[]
  /** A private folder owned by the run; `file` is where Bun writes the JUnit report that tells which test ran. */
  report: { directory: string; file: string }
  /** The run's random hold token, which the launch hands the test bootstrap in its environment and the run releases the hold by. */
  holdToken: string
}

/**
 * Compares the plan made before the run's history began with the repository and the learner's Bun right before the launch: the walk still stops in the same working folder, that folder still holds a `bunfig.toml` exactly when it did, with the same bytes (their SHA-256; a file it preloads is not compared), the cited test still resolves to the file the plan's `./` path names, and the Bun lookup still finds the same Bun.
 * @param root - The repository's real root.
 * @param testFile - The cited test's real path, as the launch's checks just verified it.
 * @param plan - The plan of the run's pre-history check.
 * @param resolveBun - Looks the learner's Bun up again ({@link requireBunTestRuntime}), refusing one that is missing, unanswering, unreadable or older than the minimum.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} naming what changed (never the Bun's path, which can name the learner's home), and the lookup's `PREREQUISITE_MISSING` when no usable Bun is found now.
 * @example await verifyBunTestPlan('/repo', '/repo/packages/app/test/slug.test.ts', plan, requireBunTestRuntime) // resolves while nothing changed
 */
async function verifyBunTestPlan(
  root: string,
  testFile: string,
  plan: BunTestExecutionPlan,
  resolveBun: () => Promise<ResolvedBunRuntime>,
): Promise<void> {
  const now = await findBunTestWorkingFolder(root, testFile)
  const planned = plan.summary.workingFolder
  const changed = (what: string) =>
    new StudyError(
      'INVALID_CONFIGURATION',
      nodeTestPlanChangedText(repositoryPosixPath(root, testFile), what),
    )
  if (now.folder !== plan.workingFolder)
    throw changed(
      `the nearest package.json is now in ${repositoryPosixPath(root, now.folder)}, not ${planned}`,
    )
  if (now.hasBunfig !== plan.summary.workingFolderHasBunfig)
    throw changed(
      now.hasBunfig
        ? `a bunfig.toml appeared in ${planned}`
        : `the bunfig.toml of ${planned} is gone`,
    )
  // Bun reads the bunfig.toml's test preload and options when it starts: one edited since the plan would set the test up otherwise than planned.
  if (now.bunfigIdentity !== plan.bunfigIdentity)
    throw changed(`the bunfig.toml of ${planned} now has other content`)
  // The checks verified the file the cited path resolves to now; a link moved since the plan would make Bun run another file than the one checked.
  const testPath = `./${repositoryPosixPath(now.folder, testFile)}`
  if (testPath !== plan.testPath)
    throw changed(
      `the test file is now ${testPath} from ${planned}, not ${plan.testPath}`,
    )
  // Bun is asked again, so the release the manifest names is the one that runs, and a Bun replaced by an older one is refused as at the start.
  const bun = await resolveBun()
  if (bun.version !== plan.bun.version)
    throw changed(
      `the Bun found is now ${bun.version}, not ${plan.bun.version}`,
    )
  if (bun.executable !== plan.bun.executable)
    throw changed(`the Bun found is now another executable of ${bun.version}`)
}

/**
 * Seals one `bun test` command that runs exactly the cited test under the native debugger, after checking every cited source again, the plan's working folder and test path, and the learner's Bun.
 *
 * Bun selects the file by its `./` path, relative to the working folder, and the test by a regular expression over its titles joined by one space, so the command passes the literal title path anchored at both ends. Bun has no listing, so a pattern that matches two tests (titles that differ only in how they nest) runs both; the JUnit report shows it after the run, and the run is then refused ({@link verifyBunTestResult}).
 * The command preloads Codebook's test bootstrap ({@link BUN_TEST_BOOTSTRAP}), which opens the inspector and holds the tests until the run's first stop is armed, and gives every test {@link REPOSITORY_RUN_TIMEOUT_MS} (Bun's default 5 s would fail a test paused at a stop); `--no-install` keeps Bun from installing missing packages.
 * Called by the owned Node test run during preparation, before any test code executes.
 * @param workspace - Opened repository root.
 * @param configuration - Validated test intent of a new `adapter: "bun-test"` run.
 * @param plan - The plan of the run's pre-history check ({@link planBunTestExecution}).
 * @param resolveBun - Looks the learner's Bun up again; the real lookup ({@link requireBunTestRuntime}) unless a test replaces it.
 * @returns The Bun program, its arguments, the working folder, the checked stops, the cited title path, the plan's facts, the private report location the caller must remove, and the run's hold token.
 * @throws The typed refusal of {@link checkNodeTestFiles}, the refusal of a retired or missing title path, a changed plan's `INVALID_CONFIGURATION` (another working folder, a `bunfig.toml` that appeared, is gone or has other bytes, another test file or Bun than planned), and the lookup's `PREREQUISITE_MISSING` when no usable Bun is found now.
 * @example
 * ```ts
 * await prepareBunTestLaunch('/repo', configuration, plan)
 * // => { runner: 'bun-test', workingFolder: '/repo/packages/app', program: '/Users/learner/.bun/bin/bun', args: ['test', '--no-install', '--preload', '…/dist/bunTestBootstrap.js', '--timeout=600000', '--reporter=junit', '--reporter-outfile=/tmp/codebook-bun-test-report-x/bun-report.xml', '--test-name-pattern=^slug joins lowercase words$', './test/slug.test.ts'], … }
 * ```
 */
export async function prepareBunTestLaunch(
  workspace: string,
  configuration: NodeTestConfiguration,
  plan: BunTestExecutionPlan,
  resolveBun: () => Promise<ResolvedBunRuntime> = requireBunTestRuntime,
): Promise<PreparedBunTestLaunch> {
  const testTitles = requireNodeTestTitles(configuration)
  const { root, testFile, stops } = await checkNodeTestFiles(
    workspace,
    configuration,
  )
  await verifyBunTestPlan(root, testFile, plan, resolveBun)
  // Created last so a refused preparation leaves nothing behind; the run removes it on release.
  const reportDirectory = await mkdtemp(
    join(tmpdir(), 'codebook-bun-test-report-'),
  )
  const report = {
    directory: reportDirectory,
    file: join(reportDirectory, 'bun-report.xml'),
  }
  // Every option keeps its value in one token, so a title or a path is never read as an option of its own.
  const args = [
    'test',
    '--no-install',
    '--preload',
    BUN_TEST_BOOTSTRAP,
    `--timeout=${REPOSITORY_RUN_TIMEOUT_MS}`,
    '--reporter=junit',
    `--reporter-outfile=${report.file}`,
    `--test-name-pattern=^${testTitles.map(escapeRegExp).join(' ')}$`,
    plan.testPath,
  ]
  return {
    runner: 'bun-test',
    workspace: root,
    workingFolder: plan.workingFolder,
    execution: plan.summary,
    testFile,
    testTitles,
    stops,
    program: plan.bun.executable,
    args,
    report,
    holdToken: randomUUID().replaceAll('-', ''),
  }
}
