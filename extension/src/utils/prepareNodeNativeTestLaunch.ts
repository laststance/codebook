import { randomUUID } from 'node:crypto'
import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import {
  NODE_NATIVE_TEST_BOOTSTRAP_URL,
  NODE_NATIVE_TEST_REPORTER_URL,
} from '../nodeTestNativeConstants'
import { BASELINE_TIER_OFF_PRELOAD } from '../runtimeSupport/baselineTierOffPath'
import { sha256 } from '../runtimeSupport/utils/sha256'

import {
  checkNodeTestFiles,
  type CheckedNodeTestStop,
} from './checkNodeTestFiles'
import { escapeRegExp } from './escapeRegExp'
import { nodeTestPlanChangedText } from './nodeTestPlanChangedText'
import {
  assertLiteralNodeNativeTestPath,
  findNodeNativeTestWorkingFolder,
  type NodeNativeTestExecutionPlan,
  type NodeNativeTestExecutionSummary,
} from './planNodeNativeTestExecution'
import { repositoryPosixPath } from './repositoryPosixPath'
import { requireNodeTestTitles } from './requireNodeTestTitles'
import type { ResolvedNodeOptions } from './resolveNodeOptions'
import { resolveOwnedRepositoryFile } from './resolveOwnedRepositoryFile'

/** One sealed `node --test` launch prepared for `adapter: "node-native"`, with its private `0700` NDJSON report location and per-run random window token. */
export type PreparedNodeNativeTestLaunch = {
  runner: 'node-native'
  /** Opened repository's canonical real root. */
  workspace: string
  /** Canonical real working folder `node --test` runs in. */
  workingFolder: string
  /** Manifest facts journaled when the run starts. */
  execution: NodeNativeTestExecutionSummary
  testFile: string
  testTitles: string[]
  stops: CheckedNodeTestStop[]
  /** Full Node argv vector using `--inspect-brk=127.0.0.1:0` placeholder bound to a reserved port by {@link launchNodeTest}. */
  args: string[]
  /** Private `0700` directory owned by this run; `file` receives the structured NDJSON report. */
  report: { directory: string; file: string }
  /** Per-run 128-bit lowercase hex token passed via env to `nodeNativeTestBootstrap.ts`, deleted on load, and masked from output. */
  windowToken: string
}

/**
 * Re-verifies that the nearest `package.json` working folder for a `node-native` launch still matches the frozen plan.
 * Called by {@link prepareNodeNativeTestLaunch} and again by {@link OwnedNodeTestRun} right before spawn.
 *
 * @param launch - Workspace root, planned working folder, summary, and real test file.
 * @param signal - Optional cancellation signal.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} worded by {@link nodeTestPlanChangedText} when the working folder moved.
 * @example await verifyNodeNativeTestWorkingFolder(launch, signal)
 */
export async function verifyNodeNativeTestWorkingFolder(
  launch: Pick<
    PreparedNodeNativeTestLaunch,
    'workspace' | 'workingFolder' | 'execution' | 'testFile'
  >,
  signal?: AbortSignal,
): Promise<void> {
  const now = await findNodeNativeTestWorkingFolder(
    launch.workspace,
    launch.testFile,
    signal,
  )
  if (now === launch.workingFolder) return
  throw planChangedError(
    launch.workspace,
    launch.testFile,
    `the nearest package.json is now in ${repositoryPosixPath(launch.workspace, now)}, not ${launch.execution.workingFolder}`,
  )
}

/**
 * Constructs a changed-plan `INVALID_CONFIGURATION` error for a `node-native` pre-spawn verification failure.
 * Called by {@link verifyNodeNativeTestWorkingFolder} and {@link verifyNodeNativeTestFile}.
 *
 * @param workspace - Canonical repository root.
 * @param testFile - Canonical planned test file.
 * @param detail - Clause naming what drifted.
 * @returns Typed {@link StudyError}.
 * @example planChangedError('/repo', '/repo/scripts/a.test.mts', 'test hash changed')
 */
function planChangedError(
  workspace: string,
  testFile: string,
  detail: string,
): StudyError {
  return new StudyError(
    'INVALID_CONFIGURATION',
    nodeTestPlanChangedText(repositoryPosixPath(workspace, testFile), detail),
  )
}

/**
 * Re-verifies that the declared `testFile` still resolves to the exact canonical file inside the repository and still matches `testHash`.
 * Called by {@link prepareNodeNativeTestLaunch} and again by {@link OwnedNodeTestRun} right before spawn so a file swap or edit between preparation and spawn never executes unverified bytes.
 *
 * @param launch - Workspace root, working folder, summary, and verified real `testFile`.
 * @param configuration - Declared `testFile` and `testHash`.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} worded by {@link nodeTestPlanChangedText} when the path moved, became unreadable, or its bytes changed.
 * @example await verifyNodeNativeTestFile(launch, configuration)
 */
export async function verifyNodeNativeTestFile(
  launch: Pick<
    PreparedNodeNativeTestLaunch,
    'workspace' | 'workingFolder' | 'testFile'
  > & { execution: { workingFolder: string } },
  configuration: Pick<NodeTestConfiguration, 'testFile' | 'testHash'>,
): Promise<void> {
  const currentPath = await resolveOwnedRepositoryFile(
    launch.workspace,
    configuration.testFile,
  )
  if (currentPath !== launch.testFile)
    throw planChangedError(
      launch.workspace,
      launch.testFile,
      `the test file path ${configuration.testFile} no longer leads to ${repositoryPosixPath(launch.workingFolder, launch.testFile)} from ${launch.execution.workingFolder}`,
    )
  const content = await readFile(currentPath).catch(() => undefined)
  if (content === undefined)
    throw planChangedError(
      launch.workspace,
      launch.testFile,
      `the test file ${configuration.testFile} is no longer readable`,
    )
  const digest = sha256(content)
  if (digest !== configuration.testHash)
    throw planChangedError(
      launch.workspace,
      launch.testFile,
      `the test file now has SHA-256 ${digest}, not its testHash ${configuration.testHash}`,
    )
}

/**
 * Builds the exact Node 24 CLI argv vector for an `adapter: "node-native"` run using ONLY the space-joined anchored `--test-name-pattern=^<escaped titles>$`, dual reporters (`spec` to `stdout`, bundled zero-dep NDJSON reporter to the private `0700` report file), a working-folder-relative `./` POSIX test path verified free of glob metacharacters, and the declared Node options, whose imports load after Codebook's own bootstrap, so a module of the project that loads `node:test` gets the watched one.
 * Called by {@link prepareNodeNativeTestLaunch}.
 *
 * @param testPath - Working-folder-relative POSIX path of the verified test file (for example `./scripts/rate.test.mts`).
 * @param testTitles - Enclosing suite titles followed by the leaf test title.
 * @param reportFile - Absolute path inside the run's private `0700` report folder.
 * @param nodeOptions - The checked Node options of the plan, if any.
 * @returns Node argv vector starting with `--inspect-brk=127.0.0.1:0`.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} when `testPath` contains Node glob metacharacters.
 * @example buildNodeNativeTestArgs('./scripts/a.test.mts', ['A', 'B'], '/tmp/r/node-native-report.ndjson')
 */
export function buildNodeNativeTestArgs(
  testPath: string,
  testTitles: readonly string[],
  reportFile: string,
  nodeOptions?: ResolvedNodeOptions,
): string[] {
  assertLiteralNodeNativeTestPath(testPath)
  // Use ONLY space-joined `^A B$` (never union `^(?:A|A B)$`, which would run sibling tests inside describe('A')).
  const pattern = `^${testTitles.map(escapeRegExp).join(' ')}$`
  return [
    '--inspect-brk=127.0.0.1:0',
    '--require',
    BASELINE_TIER_OFF_PRELOAD,
    ...(nodeOptions?.flags ?? []),
    '--import',
    NODE_NATIVE_TEST_BOOTSTRAP_URL,
    ...(nodeOptions?.imports ?? []).flatMap(({ url }) => ['--import', url]),
    '--test',
    '--test-isolation=none',
    `--test-name-pattern=${pattern}`,
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    `--test-reporter=${NODE_NATIVE_TEST_REPORTER_URL}`,
    `--test-reporter-destination=${reportFile}`,
    testPath,
  ]
}

/**
 * Creates a private `0700` temporary report directory for one `node-native` run, removing it if tightening permissions fails so no orphaned folder remains.
 * Called by {@link prepareNodeNativeTestLaunch}.
 *
 * @returns Absolute paths for the private report directory and its NDJSON report file.
 * @throws Any filesystem error from `mkdtemp` or `chmod`.
 * @example await createPrivateReportLocation()
 */
export async function createPrivateReportLocation(): Promise<{
  directory: string
  file: string
}> {
  const reportDirectory = await mkdtemp(
    join(tmpdir(), 'codebook-node-test-report-'),
  )
  try {
    await chmod(reportDirectory, 0o700)
  } catch (error) {
    // Best-effort cleanup so a failed chmod never leaves an orphaned temporary folder behind.
    await rm(reportDirectory, { recursive: true, force: true }).catch(
      () => undefined,
    )
    throw error
  }
  return {
    directory: reportDirectory,
    file: join(reportDirectory, 'node-native-report.ndjson'),
  }
}

/**
 * Seals one `node --test` command for `adapter: "node-native"` after re-verifying cited sources, test hash, adapter compatibility, and execution plan, and creating an extension-owned private `0700` report directory.
 *
 * Why it exists: keeps pre-launch verification, private report directory creation, random window token generation, and exact Node 24 CLI argument assembly in one auditable module before spawn.
 * Called by {@link OwnedNodeTestRun} during preparation.
 *
 * @param workspace - Opened repository root.
 * @param configuration - Validated `adapter: "node-native"` configuration.
 * @param plan - Pre-history execution plan from {@link planNodeNativeTestExecution}.
 * @returns The sealed {@link PreparedNodeNativeTestLaunch}.
 * @throws Typed refusals from {@link checkNodeTestFiles}, {@link requireNodeTestTitles}, or changed-plan checks.
 * @example await prepareNodeNativeTestLaunch('/repo', configuration, plan)
 */
export async function prepareNodeNativeTestLaunch(
  workspace: string,
  configuration: NodeTestConfiguration,
  plan: NodeNativeTestExecutionPlan,
): Promise<PreparedNodeNativeTestLaunch> {
  const testTitles = requireNodeTestTitles(configuration)
  const { root, testFile, stops } = await checkNodeTestFiles(
    workspace,
    configuration,
  )
  if (testFile !== plan.testFile)
    throw planChangedError(
      root,
      plan.testFile,
      `the test file path ${configuration.testFile} now leads to ${repositoryPosixPath(root, testFile)}`,
    )
  const testPath = `./${repositoryPosixPath(plan.workingFolder, testFile)}`
  if (testPath !== plan.testPath)
    throw planChangedError(
      root,
      testFile,
      `the test file is now ${testPath} from ${plan.summary.workingFolder}, not ${plan.testPath}`,
    )
  assertLiteralNodeNativeTestPath(testPath)
  const checkTarget = {
    workspace: root,
    workingFolder: plan.workingFolder,
    execution: plan.summary,
    testFile,
  }
  await verifyNodeNativeTestWorkingFolder(checkTarget)
  await verifyNodeNativeTestFile(checkTarget, configuration)
  // Created last so a refused preparation leaves no temporary folder behind; OwnedNodeTestRun removes it on release.
  const report = await createPrivateReportLocation()
  return {
    runner: 'node-native',
    workspace: root,
    workingFolder: plan.workingFolder,
    execution: plan.summary,
    testFile,
    testTitles,
    stops,
    args: buildNodeNativeTestArgs(
      testPath,
      testTitles,
      report.file,
      plan.nodeOptions,
    ),
    report,
    windowToken: randomUUID().replaceAll('-', ''),
  }
}
