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
import type {
  BunTestExecutionPlan,
  BunTestExecutionSummary,
} from './planBunTestExecution'
import { repositoryPosixPath } from './repositoryPosixPath'
import { requireNodeTestTitles } from './requireNodeTestTitles'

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
 * Compares the plan made before the run's history began with the repository right before the launch: the walk still stops in the same working folder, and that folder still holds a `bunfig.toml` exactly when it did.
 * @param root - The repository's real root.
 * @param testFile - The cited test's real path.
 * @param plan - The plan of the run's pre-history check.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} naming what changed.
 * @example await verifyBunTestPlan('/repo', '/repo/packages/app/test/slug.test.ts', plan) // resolves while nothing changed
 */
async function verifyBunTestPlan(
  root: string,
  testFile: string,
  plan: BunTestExecutionPlan,
): Promise<void> {
  const now = await findBunTestWorkingFolder(root, testFile)
  const planned = plan.summary.workingFolder
  const changed = (what: string) =>
    new StudyError(
      'INVALID_CONFIGURATION',
      `node-test's plan for ${repositoryPosixPath(root, testFile)} changed while the run was preparing (${what}); start the test again.`,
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
}

/**
 * Seals one `bun test` command that runs exactly the cited test under the native debugger, after checking every cited source again and the plan's working folder.
 *
 * Bun selects the file by its `./` path, relative to the working folder, and the test by a regular expression over its titles joined by one space, so the command passes the literal title path anchored at both ends. Bun has no listing, so a pattern that matches two tests (titles that differ only in how they nest) runs both; the JUnit report shows it after the run, and the run is then refused ({@link verifyBunTestResult}).
 * The command preloads Codebook's test bootstrap ({@link BUN_TEST_BOOTSTRAP}), which opens the inspector and holds the tests until the run's first stop is armed, and gives every test {@link REPOSITORY_RUN_TIMEOUT_MS} (Bun's default 5 s would fail a test paused at a stop); `--no-install` keeps Bun from installing missing packages.
 * Called by the owned Node test run during preparation, before any test code executes.
 * @param workspace - Opened repository root.
 * @param configuration - Validated test intent of a new `adapter: "bun-test"` run.
 * @param plan - The plan of the run's pre-history check ({@link planBunTestExecution}).
 * @returns The Bun program, its arguments, the working folder, the checked stops, the cited title path, the plan's facts, the private report location the caller must remove, and the run's hold token.
 * @throws The typed refusal of {@link checkNodeTestFiles}, the refusal of a retired or missing title path, and a changed plan's `INVALID_CONFIGURATION`.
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
): Promise<PreparedBunTestLaunch> {
  const testTitles = requireNodeTestTitles(configuration)
  const { root, testFile, stops } = await checkNodeTestFiles(
    workspace,
    configuration,
  )
  await verifyBunTestPlan(root, testFile, plan)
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
