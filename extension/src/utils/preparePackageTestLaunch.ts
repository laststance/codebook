import { randomUUID } from 'node:crypto'

import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import {
  PACKAGE_TEST_RUNNER_BOOTSTRAPS,
  PACKAGE_TEST_RUNNER_SETUP_VARIABLE,
  type PackageTestRunner,
  type PackageTestRunnerSetup,
} from '../packageTestRunnerConstants'
import { BASELINE_TIER_OFF_PRELOAD } from '../runtimeSupport/baselineTierOffPath'

import { checkNodeTestFiles } from './checkNodeTestFiles'
import { nodeTestPlanChangedText } from './nodeTestPlanChangedText'
import {
  hashesOf,
  type PackageTestExecutionPlan,
  type PackageTestExecutionSummary,
} from './planPackageTestExecution'
import {
  createPrivateReportLocation,
  verifyNodeNativeTestFile,
  type PreparedNodeNativeTestLaunch,
} from './prepareNodeNativeTestLaunch'
import { repositoryPosixPath } from './repositoryPosixPath'
import { requireNodeTestTitles } from './requireNodeTestTitles'

/** One sealed Jest or Mocha launch: what a `node-native` launch holds, with the variables of the package's script and the files its plan was read from. */
export type PreparedPackageTestLaunch = Omit<
  PreparedNodeNativeTestLaunch,
  'runner' | 'execution'
> & {
  runner: PackageTestRunner
  execution: PackageTestExecutionSummary
  /** Added to the fixed environment of a test. */
  environment: Record<string, string>
  readFiles: PackageTestExecutionPlan['readFiles']
}

/** A launch whose Node process Codebook follows with a preload that keeps the test window and writes a private report. */
export type PreparedFollowedTestLaunch =
  PreparedNodeNativeTestLaunch | PreparedPackageTestLaunch

/**
 * Checks right before the start that the test file and the files the plan was read from are still the same.
 * Called by {@link preparePackageTestLaunch} and again by {@link OwnedNodeTestRun} right before the process starts.
 *
 * @param launch - The sealed launch, or as much of it as the check needs.
 * @param configuration - The declared `testFile` and `testHash`.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} naming the changed file.
 * @example await verifyPackageTestFiles(launch, configuration)
 */
export async function verifyPackageTestFiles(
  launch: Pick<
    PreparedPackageTestLaunch,
    'workspace' | 'workingFolder' | 'execution' | 'testFile' | 'readFiles'
  >,
  configuration: Pick<NodeTestConfiguration, 'testFile' | 'testHash'>,
): Promise<void> {
  await verifyNodeNativeTestFile(launch, configuration)
  const now = await hashesOf(launch.readFiles.map(({ path }) => path))
  for (const { path, hash } of launch.readFiles)
    if (now.find((file) => file.path === path)?.hash !== hash)
      throw new StudyError(
        'INVALID_CONFIGURATION',
        nodeTestPlanChangedText(
          repositoryPosixPath(launch.workspace, launch.testFile),
          `${repositoryPosixPath(launch.workspace, path)} changed`,
        ),
      )
}

/** Builds what the run tells its preload, as the one variable the preload reads and deletes. Called by {@link preparePackageTestLaunch}. @example setupVariable({ report: '/tmp/r/report.ndjson', runnerModule: '/repo/node_modules/mocha' }) */
function setupVariable(setup: PackageTestRunnerSetup): Record<string, string> {
  return { [PACKAGE_TEST_RUNNER_SETUP_VARIABLE]: JSON.stringify(setup) }
}

/**
 * Seals the command of a Jest or Mocha run after checking the cited sources, the test file and the plan's own files again.
 * Called by {@link OwnedNodeTestRun} during its preparation.
 *
 * @param workspace - The opened repository's root.
 * @param configuration - The validated configuration.
 * @param plan - The plan made before the run's history began.
 * @returns The sealed launch.
 * @throws The refusals of {@link checkNodeTestFiles} and of a changed plan.
 * @example await preparePackageTestLaunch('/repo', configuration, plan) // => { runner: 'jest', args: ['--inspect-brk=127.0.0.1:0', …], … }
 */
export async function preparePackageTestLaunch(
  workspace: string,
  configuration: NodeTestConfiguration,
  plan: PackageTestExecutionPlan,
): Promise<PreparedPackageTestLaunch> {
  const testTitles = requireNodeTestTitles(configuration)
  const { root, stops } = await checkNodeTestFiles(workspace, configuration)
  const target = {
    workspace: root,
    workingFolder: plan.workingFolder,
    execution: plan.summary,
    testFile: plan.testFile,
    readFiles: plan.readFiles,
  }
  await verifyPackageTestFiles(target, configuration)
  // Created last, so a refused preparation leaves no folder behind; the run removes it on release.
  const report = await createPrivateReportLocation()
  const bootstrap = PACKAGE_TEST_RUNNER_BOOTSTRAPS[plan.runner]
  return {
    ...target,
    runner: plan.runner,
    testTitles,
    stops,
    args: [
      '--inspect-brk=127.0.0.1:0',
      '--require',
      BASELINE_TIER_OFF_PRELOAD,
      '--require',
      bootstrap,
      ...plan.nodeArguments,
      ...plan.command,
      plan.runner === 'jest'
        ? `--testRunner=${bootstrap}`
        : `--reporter=${bootstrap}`,
    ],
    environment: {
      ...plan.environment,
      ...setupVariable({
        report: report.file,
        runnerModule: plan.runnerModule,
      }),
    },
    report,
    windowToken: randomUUID().replaceAll('-', ''),
  }
}
