import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { BUN_TEST_BOOTSTRAP } from '../bunTestBootstrapPath'
import { REPOSITORY_RUN_TIMEOUT_MS } from '../constants'
import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'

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
import { resolveOwnedRepositoryFile } from './resolveOwnedRepositoryFile'

/** One `bun test` command of an `adapter: "bun-test"` run, sealed right before the launch, with the private report folder the run removes on release. */
export type PreparedBunTestLaunch = {
  runner: 'bun-test'
  /** The opened repository's real root: source checks, citations, the debugger's attach, history and replay stay bound to it. */
  workspace: string
  /** The real folder `bun test` runs in ({@link findBunTestWorkingFolder}). */
  workingFolder: string
  /** The plan's facts, journaled when the test starts. */
  execution: BunTestExecutionSummary
  /** The content identity of the working folder's `bunfig.toml` as the plan read it (the SHA-256 of its bytes, its size, modification time and file id for one larger than {@link BUN_TEST_BUNFIG_HASH_LIMIT_BYTES}, or `unreadable`); absent when the folder holds none. The run compares it once more right before it starts Bun ({@link verifyBunTestWorkingFolder}); like the plan's, it reaches neither the journal nor the manifest. */
  bunfigIdentity?: string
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
 * Compares the folder a `bun test` launch starts Bun in, and that folder's `bunfig.toml`, with the plan: the walk from the test file still stops in the same working folder, which still holds a `bunfig.toml` exactly when it did, with the same bytes (their SHA-256; a file it preloads is not compared).
 *
 * Why it exists: Bun reads the working folder's `bunfig.toml` (its test preload and options) once, when it starts, so the last look at it has to come right before; one saved after the launch's first look, while Bun is looked up again or the output terminal opens, would otherwise set the test up differently than the plan the run keeps.
 * Called by {@link verifyBunTestPlan} among the launch's checks, before Bun is looked up again, and by the owned Node test run ({@link OwnedNodeTestRun}) once more right before it starts Bun, after that lookup and the output terminal's wait, with the run's cancellation and attach budget.
 * @param launch - The repository's real root, the planned working folder (real, and repository-relative in `execution` beside `workingFolderHasBunfig`), the content identity of its `bunfig.toml` the plan read, and the real test file the walk starts from.
 * @param signal - Ends the walk's looks for a `package.json` and a `bunfig.toml` and the read of the working folder's `bunfig.toml` when it fires ({@link findBunTestWorkingFolder}); none by default.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} with the changed-plan sentence ({@link nodeTestPlanChangedText}) naming the test file and what changed: the nearest `package.json` now in another folder, or a `bunfig.toml` that appeared, is gone or has other content; the signal's reason when it fired while the `bunfig.toml` was read.
 * @example
 * await verifyBunTestWorkingFolder(launch, signal) // resolves while the working folder and its bunfig.toml are as planned
 * // a bunfig.toml saved with another preload since rejects: "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the bunfig.toml of packages/app now has other content); start the test again."
 */
export async function verifyBunTestWorkingFolder(
  launch: Pick<
    PreparedBunTestLaunch,
    'workspace' | 'workingFolder' | 'execution' | 'bunfigIdentity' | 'testFile'
  >,
  signal?: AbortSignal,
): Promise<void> {
  const now = await findBunTestWorkingFolder(
    launch.workspace,
    launch.testFile,
    signal,
  )
  const planned = launch.execution.workingFolder
  const changed = (what: string) =>
    new StudyError(
      'INVALID_CONFIGURATION',
      nodeTestPlanChangedText(
        repositoryPosixPath(launch.workspace, launch.testFile),
        what,
      ),
    )
  if (now.folder !== launch.workingFolder)
    throw changed(
      `the nearest package.json is now in ${repositoryPosixPath(launch.workspace, now.folder)}, not ${planned}`,
    )
  if (now.hasBunfig !== launch.execution.workingFolderHasBunfig)
    throw changed(
      now.hasBunfig
        ? `a bunfig.toml appeared in ${planned}`
        : `the bunfig.toml of ${planned} is gone`,
    )
  // Bun reads the bunfig.toml's test preload and options when it starts: one edited since the plan would set the test up otherwise than planned.
  if (now.bunfigIdentity !== launch.bunfigIdentity)
    throw changed(`the bunfig.toml of ${planned} now has other content`)
}

/**
 * Compares the plan made before the run's history began with the repository and the learner's Bun right before the launch: the working folder and its `bunfig.toml` ({@link verifyBunTestWorkingFolder}), the cited test still resolves to the file the plan's `./` path names, and the Bun lookup still finds the same Bun.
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
  await verifyBunTestWorkingFolder({
    workspace: root,
    workingFolder: plan.workingFolder,
    execution: plan.summary,
    bunfigIdentity: plan.bunfigIdentity,
    testFile,
  })
  const planned = plan.summary.workingFolder
  const changed = (what: string) =>
    new StudyError(
      'INVALID_CONFIGURATION',
      nodeTestPlanChangedText(repositoryPosixPath(root, testFile), what),
    )
  // The checks verified the file the cited path resolves to now; a link moved since the plan would make Bun run another file than the one checked.
  const testPath = `./${repositoryPosixPath(plan.workingFolder, testFile)}`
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
 * Compares the cited test file once more with what the launch's checks verified: the cited path still leads to the same real file, and that file still has the declared `testHash`.
 *
 * Why it exists: Bun reads the test file only once it runs, and the launch's first check of it ({@link checkNodeTestFiles}) comes before the second Bun lookup, the output terminal, the spawn and the debugger's attach; a test saved meanwhile keeps its path and titles but not what it asserts, and the history would name a `testHash` Bun never ran.
 * Called by {@link prepareBunTestLaunch} as its last check, after Bun was looked up again; by the owned Node test run right before it starts Bun, after the output terminal's wait, so a folder of the cited path replaced by a link meanwhile never has Bun load another file; and by the run at the test bootstrap's hold (`prepareFirstBunStop`), once Bun has loaded the file and no pause of the learner's holds the test (after any pause the learner continued, which no budget bounds), right before the hold is released.
 * @param launch - The repository's real root, the working folder (real, and repository-relative in `execution`) and the real test file the launch's checks verified.
 * @param configuration - The cited test path and its declared hash.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} with the changed-plan sentence ({@link nodeTestPlanChangedText}) naming the test file and what changed: a cited path that now leads to another file, to none or to one that can no longer be read, or other bytes than the `testHash`.
 * @example
 * await verifyBunTestFile(launch, configuration) // resolves while the test file is as checked
 * // a test saved since rejects: "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the test file now has SHA-256 c7b3…6c1f, not its testHash b923…69f5); start the test again."
 */
export async function verifyBunTestFile(
  launch: Pick<
    PreparedBunTestLaunch,
    'workspace' | 'workingFolder' | 'execution' | 'testFile'
  >,
  configuration: Pick<NodeTestConfiguration, 'testFile' | 'testHash'>,
): Promise<void> {
  const changed = (what: string) =>
    new StudyError(
      'INVALID_CONFIGURATION',
      nodeTestPlanChangedText(
        repositoryPosixPath(launch.workspace, launch.testFile),
        what,
      ),
    )
  const now = await resolveOwnedRepositoryFile(
    launch.workspace,
    configuration.testFile,
  )
  // A link moved since the checks would leave the cited path naming another file than the one Bun runs; a file gone or unreadable since is refused alike, never with the file system's own words, which name the learner's folders.
  const bytes =
    now === launch.testFile
      ? await readFile(now).catch(() => undefined)
      : undefined
  if (bytes === undefined)
    throw changed(
      `the test file path ${configuration.testFile} no longer leads to ./${repositoryPosixPath(launch.workingFolder, launch.testFile)} from ${launch.execution.workingFolder}`,
    )
  const hash = sha256(bytes)
  if (hash !== configuration.testHash)
    throw changed(
      `the test file now has SHA-256 ${hash}, not its testHash ${configuration.testHash}`,
    )
}

/**
 * Seals one `bun test` command that runs exactly the cited test under the native debugger, after checking every cited source again, the plan's working folder and test path, and the learner's Bun, then the test file's path and hash once more, last. The sealed launch keeps the plan's content identity of the working folder's `bunfig.toml`, so the run compares that folder and file ({@link verifyBunTestWorkingFolder}), then the test file's path and hash ({@link verifyBunTestFile}), once more right before it starts Bun.
 *
 * Bun selects the file by its `./` path, relative to the working folder, and the test by a regular expression over its titles joined by one space, so the command passes the literal title path anchored at both ends. Bun has no listing, so a pattern that matches two tests (titles that differ only in how they nest) runs both; the JUnit report shows it after the run, and the run is then refused ({@link verifyBunTestResult}).
 * The command preloads Codebook's test bootstrap ({@link BUN_TEST_BOOTSTRAP}), which opens the inspector and holds the tests until the run's first stop is armed, and gives every test {@link REPOSITORY_RUN_TIMEOUT_MS} (Bun's default 5 s would fail a test paused at a stop); `--no-install` keeps Bun from installing missing packages.
 * Called by the owned Node test run during preparation, before any test code executes.
 * @param workspace - Opened repository root.
 * @param configuration - Validated test intent of a new `adapter: "bun-test"` run.
 * @param plan - The plan of the run's pre-history check ({@link planBunTestExecution}).
 * @param resolveBun - Looks the learner's Bun up again; the real lookup ({@link requireBunTestRuntime}) unless a test replaces it.
 * @returns The Bun program, its arguments, the working folder, the checked stops, the cited title path, the plan's facts and its content identity of the working folder's `bunfig.toml`, the private report location the caller must remove, and the run's hold token.
 * @throws The typed refusal of {@link checkNodeTestFiles}, the refusal of a retired or missing title path, a changed plan's `INVALID_CONFIGURATION` (another working folder, a `bunfig.toml` that appeared, is gone or has other bytes, another test file or Bun than planned, or a test file whose path or bytes changed while Bun was looked up again: {@link verifyBunTestFile}), and the lookup's `PREREQUISITE_MISSING` when no usable Bun is found now.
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
  // Asking Bun again runs a Bun process, so the test file is compared once more after it, the sealing's last check; the run compares the working folder, its bunfig.toml and the test file once more right before it starts Bun.
  await verifyBunTestFile(
    {
      workspace: root,
      workingFolder: plan.workingFolder,
      execution: plan.summary,
      testFile,
    },
    configuration,
  )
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
    bunfigIdentity: plan.bunfigIdentity,
    testFile,
    testTitles,
    stops,
    program: plan.bun.executable,
    args,
    report,
    holdToken: randomUUID().replaceAll('-', ''),
  }
}
