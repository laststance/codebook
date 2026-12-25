import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  NODE_TEST_EXCLUDED_FILE_LIMIT,
  NODE_TEST_LISTED_PROJECT_LIMIT,
  REPOSITORY_RUN_TIMEOUT_MS,
} from '../constants'
import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'

import {
  checkNodeTestFiles,
  type CheckedNodeTestStop,
} from './checkNodeTestFiles'
import { decideRootClaimFromListing } from './decideRootClaimFromListing'
import { escapeRegExp } from './escapeRegExp'
import { isPackageRootClaim } from './isPackageRootClaim'
import type { RootClaimListing } from './listVitestForRootClaim'
import {
  VitestListingFailedError,
  type ListVitestTestFilesRequest,
  type VitestListedFile,
} from './listVitestTestFiles'
import { nodeTestPlanChangedText } from './nodeTestPlanChangedText'
import { partitionListedTestFiles } from './partitionListedTestFiles'
import type {
  NodeTestExecutionPlan,
  NodeTestExecutionSummary,
} from './planNodeTestExecution'
import { readRootClaimBasis } from './readRootClaimBasis'
import {
  readEffectiveVitestConfigEntries,
  readVitestWorkspaceBasis,
  resolveExplicitVitestConfig,
  resolveExplicitVitestPackageRoot,
  type ExplicitVitestConfig,
  type ExplicitVitestPackageRoot,
  type VitestWorkspaceBasis,
  type VitestWorkspaceDirectoryBasis,
} from './readVitestConfigEntries'
import { repositoryPosixPath } from './repositoryPosixPath'
import { requireNodeTestTitles } from './requireNodeTestTitles'
import {
  ownedVitestEntryPath,
  requireOwnedVitest,
  type OwnedVitest,
} from './requireOwnedVitest'
import { resolveNodeTestVitestRoot } from './resolveNodeTestVitestRoot'
import {
  assertVitestProjectSupportedForVersion,
  formatVitestProjectOption,
} from './vitestProjectOption'
import { hasVitestWorkerCallDeadlines } from './vitestWorkerCallDeadlines'

type PreparedNodeTestStop = CheckedNodeTestStop
/** A private folder owned by one run; `file` is where Vitest writes the JSON report that proves which test ran. */
type NodeTestReportLocation = { directory: string; file: string }
export type PreparedNodeTestLaunch = {
  /** The runner the launch is for: Vitest, whether named or not; `bun-test` launches `PreparedBunTestLaunch` and `node-native` launches `PreparedNodeNativeTestLaunch`. */
  runner?: 'vitest-node'
  /** The opened repository's real root: source checks, citations, the debugger's attach, history and replay stay bound to it. */
  workspace: string
  /** The canonical Vitest root the listing and the launch run in: the cited test's nearest config folder, explicit invocation cwd, or {@link PreparedNodeTestLaunch.workspace} in root mode. */
  vitestRoot: string
  /** The execution plan's facts, journaled when the test starts. */
  execution: NodeTestExecutionSummary
  /** Frozen explicit config identity when `config` was declared; re-verified right before spawn. */
  explicitConfig?: ExplicitVitestConfig
  /** Frozen explicit `packageRoot` directory identity when `packageRoot` was declared; re-verified right before spawn. */
  explicitPackageRoot?: ExplicitVitestPackageRoot
  /** Frozen Vitest 3 sibling workspace file basis (`vitest.workspace.*`, `vitest.projects.*`); re-verified right before spawn. */
  explicitWorkspaceBasis?: VitestWorkspaceBasis
  testFile: string
  testTitles: string[]
  sourceFile: string
  stops: PreparedNodeTestStop[]
  program: string
  args: string[]
  report: NodeTestReportLocation
  /** Present when this Vitest limits its worker's calls to 60 seconds ({@link hasVitestWorkerCallDeadlines}), which each pause then ends. */
  hasWorkerCallDeadlines?: true
}
/** Asks the owned Vitest which files a run would select; see {@link listVitestTestFiles}. */
type ListVitestTestFiles = (
  request: ListVitestTestFilesRequest,
) => Promise<VitestListedFile[]>

/** Vitest applies `--exclude` as a glob; escaping keeps the path naming only itself. @example literalGlob('/r/app/[id]/a.test.ts') // => '/r/app/\\[id\\]/a.test.ts' */
const literalGlob = (path: string) => path.replace(/[\\*?[\]{}()!+@]/g, '\\$&')

/**
 * Builds an `INVALID_CONFIGURATION` changed-plan error naming the cited test and what drifted.
 * Called by execution-plan verification helpers.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical test file path.
 * @param what - Clause describing what changed.
 * @returns Typed {@link StudyError}.
 * @example changedPlanError('/repo', '/repo/a.test.ts', 'explicit config changed')
 */
function changedPlanError(
  root: string,
  testFile: string,
  what: string,
): StudyError {
  return new StudyError(
    'INVALID_CONFIGURATION',
    nodeTestPlanChangedText(repositoryPosixPath(root, testFile), what),
  )
}

/**
 * Re-verifies an explicit Vitest `config` file's canonical realpath and content/inode identity against the frozen plan before any Vitest invocation.
 * Called by {@link verifyExplicitPlan}, {@link excludeOtherTestFiles} (before every listing), and {@link OwnedNodeTestRun} right before spawn.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical test file path.
 * @param explicitConfig - Frozen explicit config from planning.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} when the config path moved, changed content/inode, became unreadable/a directory, or left the repository.
 * @example await verifyExplicitVitestConfigIdentity('/repo', '/repo/src/a.test.ts', plan.explicitConfig)
 */
export async function verifyExplicitVitestConfigIdentity(
  root: string,
  testFile: string,
  explicitConfig: ExplicitVitestConfig,
): Promise<void> {
  let current: ExplicitVitestConfig | undefined
  let exceededLimit = false
  try {
    current = await resolveExplicitVitestConfig(
      root,
      explicitConfig.declaredPath,
    )
  } catch (error) {
    exceededLimit =
      error instanceof StudyError &&
      error.message.includes('verification limit')
  }
  if (exceededLimit)
    throw changedPlanError(
      root,
      testFile,
      `the explicit Vitest config ${explicitConfig.declaredPath} exceeded the 1 MiB verification limit after planning`,
    )
  if (!current)
    throw changedPlanError(
      root,
      testFile,
      `the explicit Vitest config ${explicitConfig.declaredPath} is no longer a readable regular file inside the repository`,
    )
  if (
    current.realPath !== explicitConfig.realPath ||
    current.identity !== explicitConfig.identity
  )
    throw changedPlanError(
      root,
      testFile,
      `the explicit Vitest config ${explicitConfig.declaredPath} changed after planning`,
    )
}

/**
 * Re-verifies an explicit Vitest `packageRoot` directory's canonical real path and `dev:ino` identity against the frozen plan before any Vitest invocation.
 * Called by {@link verifyExplicitPlan} (before first listing and after listings), {@link confirmExcludedTestFiles} (before confirmation listing), and {@link OwnedNodeTestRun} right before spawn.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical test file path.
 * @param explicitPackageRoot - Frozen explicit `packageRoot` from planning.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} when the directory moved, was replaced with a different inode, became unreadable/non-directory, or left the repository.
 * @example await verifyExplicitVitestPackageRootIdentity('/repo', '/repo/src/a.test.ts', plan.explicitPackageRoot)
 */
export async function verifyExplicitVitestPackageRootIdentity(
  root: string,
  testFile: string,
  explicitPackageRoot: ExplicitVitestPackageRoot,
): Promise<void> {
  const current = await resolveExplicitVitestPackageRoot(
    root,
    explicitPackageRoot.declaredPath,
  ).catch(() => undefined)
  if (
    !current ||
    current.realPath !== explicitPackageRoot.realPath ||
    current.identity !== explicitPackageRoot.identity
  )
    throw changedPlanError(
      root,
      testFile,
      `the explicit packageRoot ${explicitPackageRoot.declaredPath} changed after planning`,
    )
}

/** Formats a single Vitest 3 workspace basis directory entry for exact comparison. */
function serializeWorkspaceDirectoryBasis(
  entry: VitestWorkspaceDirectoryBasis,
): string {
  return entry.files
    .map((file) => `${file.name}\0${file.realPath}\0${file.identity}`)
    .join('\n')
}

/**
 * Re-verifies every frozen Vitest 3 workspace file (`vitest.workspace.*`, `vitest.projects.*`) in `basis` before each Vitest listing and right before spawn, rejecting added, removed, edited, oversized, or refused workspace entries.
 * Called by {@link verifyFrozenExplicitVitestInputs}.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical cited test file path.
 * @param basis - Frozen Vitest 3 workspace basis from planning.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} when any watched directory's workspace entries drifted after planning.
 * @example await verifyVitestWorkspaceBasis('/repo', '/repo/a.test.ts', plan.explicitWorkspaceBasis)
 */
export async function verifyVitestWorkspaceBasis(
  root: string,
  testFile: string,
  basis: VitestWorkspaceBasis,
): Promise<void> {
  const targets = basis.map((entry) => ({
    directory: entry.directory,
    refuseInvalidEntries: entry.refuseInvalidEntries,
  }))
  let current: VitestWorkspaceBasis
  try {
    current = await readVitestWorkspaceBasis(root, testFile, targets)
  } catch (error) {
    const detail =
      error instanceof StudyError &&
      error.message.includes('verification limit')
        ? 'a Vitest 3 workspace file exceeded the 1 MiB verification limit after planning'
        : 'a Vitest 3 workspace entry became unreadable, a folder, or a link leaving the repository after planning'
    throw changedPlanError(root, testFile, detail)
  }
  for (let index = 0; index < basis.length; index++) {
    const planned = basis[index]!
    const now = current[index]!
    if (
      serializeWorkspaceDirectoryBasis(now) !==
      serializeWorkspaceDirectoryBasis(planned)
    ) {
      const dirPath = repositoryPosixPath(root, planned.directory)
      const nowNames = now.files.map((file) => file.name).join(', ') || 'none'
      const plannedNames =
        planned.files.map((file) => file.name).join(', ') || 'none'
      throw changedPlanError(
        root,
        testFile,
        `the Vitest 3 workspace files in ${dirPath} changed after planning (now ${nowNames}, planned ${plannedNames})`,
      )
    }
  }
}

/**
 * Re-verifies that `plan.vitestRoot` still holds the planned config entries and zero refused config-named folders or outside symlinks.
 * Called by {@link verifyExplicitPlan} and {@link verifyDiscoveredPlan}.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical test file path.
 * @param plan - Execution plan.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} on any drift.
 * @example await verifyVitestRootEntries('/repo', '/repo/a.test.ts', plan)
 */
async function verifyVitestRootEntries(
  root: string,
  testFile: string,
  plan: NodeTestExecutionPlan,
): Promise<void> {
  const rootPath = plan.summary.vitestRoot
  // When planning fell back from root to package-local Vitest 3 for root workspace discovery, check whether the root itself now independently discovers a Vitest 3 workspace (for example after installing Vitest 3 at the root).
  if (plan.packageLocalRootFallback) {
    const rootOwnEntries = await readEffectiveVitestConfigEntries(
      root,
      plan.vitestRoot,
      testFile,
    )
    if (
      rootOwnEntries.configFiles.length > 0 ||
      rootOwnEntries.refusedEntries.length > 0
    )
      throw changedPlanError(
        root,
        testFile,
        `the repository root now independently resolves Vitest 3 workspace entries (${[...rootOwnEntries.configFiles, ...rootOwnEntries.refusedEntries].join(', ')})`,
      )
  }
  // Evaluate entries against the plan's actual Vitest major so configless package-local Vitest 3 runs still detect root vitest.workspace.* additions and refusals.
  const entries = await readEffectiveVitestConfigEntries(
    root,
    plan.vitestRoot,
    testFile,
    plan.vitest,
  )
  const refusedEntry = entries.refusedEntries[0]
  if (refusedEntry !== undefined)
    throw changedPlanError(
      root,
      testFile,
      `${refusedEntry} in ${rootPath} is now a folder or a link that leaves the repository`,
    )
  if (
    entries.configFiles.join('\n') !== plan.summary.vitestConfigFiles.join('\n')
  )
    throw changedPlanError(
      root,
      testFile,
      `the config files in ${rootPath} are now ${entries.configFiles.join(', ') || 'none'}, not ${plan.summary.vitestConfigFiles.join(', ') || 'none'}`,
    )
}

/**
 * Re-verifies that the owned Vitest resolved from `plan.vitestRoot` still matches the frozen package directory and version.
 * Called by {@link verifyExecutionPlan}.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical test file path.
 * @param plan - Execution plan.
 * @returns Re-resolved {@link OwnedVitest}.
 * @throws `INVALID_CONFIGURATION` when Vitest changed; `PREREQUISITE_MISSING` when unusable.
 * @example await verifyOwnedVitestUnchanged('/repo', '/repo/a.test.ts', plan)
 */
async function verifyOwnedVitestUnchanged(
  root: string,
  testFile: string,
  plan: NodeTestExecutionPlan,
): Promise<OwnedVitest> {
  const searchDirectory =
    plan.vitestSearchDirectory ??
    (plan.summary.vitestRootReason === 'no-config'
      ? dirname(testFile)
      : plan.vitestRoot)
  const vitest = await requireOwnedVitest(
    root,
    plan.vitestRoot,
    testFile,
    searchDirectory,
  )
  const currentSource = vitest.source ?? 'vitest'
  const plannedSource = plan.vitest.source ?? 'vitest'
  if (
    vitest.packageDirectory !== plan.vitest.packageDirectory ||
    vitest.version !== plan.vitest.version ||
    vitest.directory !== plan.vitest.directory ||
    currentSource !== plannedSource
  )
    throw changedPlanError(
      root,
      testFile,
      `the Vitest for it is now ${ownedVitestEntryPath(root, vitest.directory, currentSource)} ${vitest.version}, not ${ownedVitestEntryPath(root, plan.vitest.directory, plannedSource)} ${plan.vitest.version}`,
    )
  if (vitest.program !== plan.vitest.program)
    throw changedPlanError(
      root,
      testFile,
      `the Vitest program for ${ownedVitestEntryPath(root, vitest.directory, currentSource)} changed after planning`,
    )
  return vitest
}

/**
 * Re-verifies the frozen root-claim basis when a discovered plan stopped below the opened root.
 * Called by {@link verifyDiscoveredPlan}.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical test file path.
 * @param plan - Discovered execution plan.
 * @throws `INVALID_CONFIGURATION` when root config files, refused entries, or root Vitest changed.
 * @example await verifyRootClaimBasisUnchanged('/repo', '/repo/packages/a/a.test.ts', plan)
 */
async function verifyRootClaimBasisUnchanged(
  root: string,
  testFile: string,
  plan: NodeTestExecutionPlan,
): Promise<void> {
  if (!plan.rootClaimBasis) return
  const { basis } = await readRootClaimBasis(root, testFile)
  if (
    basis.configFiles.join('\n') !==
      plan.rootClaimBasis.configFiles.join('\n') ||
    basis.refusedEntries.join('\n') !==
      plan.rootClaimBasis.refusedEntries.join('\n')
  )
    throw changedPlanError(
      root,
      testFile,
      'the Vitest or Vite config files at the repository root changed after the root claim was decided',
    )
  if (
    basis.vitest !== plan.rootClaimBasis.vitest ||
    basis.vitestSource !== plan.rootClaimBasis.vitestSource ||
    basis.vitestProgram !== plan.rootClaimBasis.vitestProgram
  )
    throw changedPlanError(
      root,
      testFile,
      'the Vitest at the repository root changed after the root claim was decided',
    )
}

/**
 * Re-verifies an implicit-root `project` plan (where neither `config` nor `packageRoot` was declared): checks repository-root config entries for newly added refused entries or root configs, and re-runs `resolveNodeTestVitestRoot` whenever the plan fell back below root or had no root config files.
 * Called by {@link verifyExplicitPlan}.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical test file path.
 * @param plan - Explicit `project` plan with no explicit `config` or `packageRoot`.
 * @throws `INVALID_CONFIGURATION` when root config entries or nearest-config discovery drifted after planning.
 * @example await verifyImplicitProjectRoot('/repo', '/repo/packages/eve/src/a.test.ts', plan)
 */
async function verifyImplicitProjectRoot(
  root: string,
  testFile: string,
  plan: NodeTestExecutionPlan,
): Promise<void> {
  const rootEntries = await readEffectiveVitestConfigEntries(
    root,
    root,
    testFile,
  )
  const refusedRootEntry = rootEntries.refusedEntries[0]
  if (refusedRootEntry !== undefined)
    throw changedPlanError(
      root,
      testFile,
      `${refusedRootEntry} in . is now a folder or a link that leaves the repository`,
    )
  if (plan.vitestRoot !== root && rootEntries.configFiles.length > 0)
    throw changedPlanError(
      root,
      testFile,
      `the repository root now has Vitest or Vite config files (${rootEntries.configFiles.join(', ')})`,
    )
  if (plan.vitestRoot !== root || plan.summary.vitestConfigFiles.length === 0) {
    const walk = await resolveNodeTestVitestRoot(root, testFile)
    if (walk.directory !== plan.vitestRoot)
      throw changedPlanError(
        root,
        testFile,
        `the nearest Vitest config is now in ${repositoryPosixPath(root, walk.directory)}, not ${repositoryPosixPath(root, plan.vitestRoot)}`,
      )
  }
}

/**
 * Re-verifies every frozen explicit Vitest input (`config`, `packageRoot`, and Vitest 3 sibling workspace basis) before a listing or process spawn.
 * Called by {@link verifyExplicitPlan}, {@link confirmExcludedTestFiles}, and {@link OwnedNodeTestRun.verifyLaunchBeforeSpawn}.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical cited test file path.
 * @param frozen - Frozen explicit `config`, `packageRoot`, and/or Vitest 3 workspace basis from planning.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} when any frozen explicit input changed after planning.
 * @example await verifyFrozenExplicitVitestInputs('/repo', '/repo/a.test.ts', plan)
 */
export async function verifyFrozenExplicitVitestInputs(
  root: string,
  testFile: string,
  frozen: Pick<
    NodeTestExecutionPlan,
    'explicitConfig' | 'explicitPackageRoot' | 'explicitWorkspaceBasis'
  >,
): Promise<void> {
  if (frozen.explicitConfig !== undefined)
    await verifyExplicitVitestConfigIdentity(
      root,
      testFile,
      frozen.explicitConfig,
    )
  if (frozen.explicitPackageRoot !== undefined)
    await verifyExplicitVitestPackageRootIdentity(
      root,
      testFile,
      frozen.explicitPackageRoot,
    )
  if (frozen.explicitWorkspaceBasis !== undefined)
    await verifyVitestWorkspaceBasis(
      root,
      testFile,
      frozen.explicitWorkspaceBasis,
    )
}

/**
 * Re-verifies an explicit `config`/`project` plan without invoking `readRootClaimBasis`; when neither `config` nor `packageRoot` was declared, also re-verifies repository-root config entries and implicit root discovery ({@link verifyImplicitProjectRoot}).
 * Called by {@link verifyExecutionPlan}.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical test file path.
 * @param plan - Explicit execution plan.
 * @returns Re-resolved {@link OwnedVitest}.
 * @throws `INVALID_CONFIGURATION` when explicit config, packageRoot, implicit project root, config entries, or Vitest changed.
 * @example await verifyExplicitPlan('/repo', '/repo/packages/eve/src/a.test.ts', plan)
 */
async function verifyExplicitPlan(
  root: string,
  testFile: string,
  plan: NodeTestExecutionPlan,
): Promise<OwnedVitest> {
  await verifyFrozenExplicitVitestInputs(root, testFile, plan)
  if (
    plan.explicitConfig === undefined &&
    plan.explicitPackageRoot === undefined
  )
    await verifyImplicitProjectRoot(root, testFile, plan)
  if (plan.explicitConfig === undefined)
    await verifyVitestRootEntries(root, testFile, plan)
  return verifyOwnedVitestUnchanged(root, testFile, plan)
}

/**
 * Re-verifies a discovered (non-explicit) Vitest execution plan against the repository right before listing and launch.
 * Called by {@link verifyExecutionPlan}.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical test file path.
 * @param plan - Discovered execution plan.
 * @returns Re-resolved {@link OwnedVitest}.
 * @throws `INVALID_CONFIGURATION` when config walk, root claim basis, Vitest root entries, or Vitest changed.
 * @example await verifyDiscoveredPlan('/repo', '/repo/packages/a/src/a.test.ts', plan)
 */
async function verifyDiscoveredPlan(
  root: string,
  testFile: string,
  plan: NodeTestExecutionPlan,
): Promise<OwnedVitest> {
  const walk = await resolveNodeTestVitestRoot(root, testFile)
  if (walk.directory !== plan.nearestConfigDirectory)
    throw changedPlanError(
      root,
      testFile,
      `the nearest Vitest config is now in ${repositoryPosixPath(root, walk.directory)}, not ${repositoryPosixPath(root, plan.nearestConfigDirectory)}`,
    )
  await verifyRootClaimBasisUnchanged(root, testFile, plan)
  await verifyVitestRootEntries(root, testFile, plan)
  return verifyOwnedVitestUnchanged(root, testFile, plan)
}

/**
 * Compares the execution plan made before the run's history began with the repository right before each listing and before the launch.
 * @param root - The repository's real root.
 * @param testFile - The cited test's real path.
 * @param plan - The plan of the run's pre-history check.
 * @returns The Vitest the launch runs, resolved again.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} naming what changed; the refusals of {@link requireOwnedVitest} for a Vitest that is no longer usable.
 * @example await verifyExecutionPlan('/repo', '/repo/packages/a/src/a.test.ts', plan)
 */
async function verifyExecutionPlan(
  root: string,
  testFile: string,
  plan: NodeTestExecutionPlan,
): Promise<OwnedVitest> {
  if (
    plan.explicitConfig !== undefined ||
    plan.explicitProject !== undefined ||
    plan.explicitPackageRoot !== undefined
  )
    return verifyExplicitPlan(root, testFile, plan)
  return verifyDiscoveredPlan(root, testFile, plan)
}

/**
 * Asks the opened root again, right before a package run's launch, how its own Vitest answers the root claim the plan decided, and refuses the launch when the answer changed.
 * Skipped automatically for explicit `config`/`project` plans (`rootClaim === 'not-applicable'`).
 * Called by {@link prepareNodeTestLaunch} after its first plan check and before its package listing.
 * @param root - The repository's real root.
 * @param testFile - The cited test's real path.
 * @param declaredTestFile - The configuration's repository-relative test file, the root listing's filter.
 * @param plan - The plan of the run's pre-history check.
 * @param listTestFiles - The owned Vitest file listing, bound to the run's Node, cancellation and listing deadline.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} naming the new and the planned answer; the error of a root listing that did not end with a list or a clean failure.
 * @example await reaskRootClaim('/repo', '/repo/packages/a/src/a.test.ts', 'packages/a/src/a.test.ts', plan, listTestFiles)
 */
async function reaskRootClaim(
  root: string,
  testFile: string,
  declaredTestFile: string,
  plan: NodeTestExecutionPlan,
  listTestFiles: ListVitestTestFiles,
): Promise<void> {
  const planned = plan.summary.rootClaim
  if (!isPackageRootClaim(planned)) return
  const rootVitest = await requireOwnedVitest(root, root, testFile)
  let releaseFailed = false
  const listing: RootClaimListing = await listTestFiles({
    program: rootVitest.program,
    vitestRoot: root,
    filter: declaredTestFile,
    excludes: [],
    onReleaseFailed: () => {
      releaseFailed = true
    },
  }).then(
    (files) => ({ outcome: 'listed', files }),
    (error: unknown) => {
      // Only a failure Vitest itself reported, whose process group ended, answers the claim again; any other end refuses with the listing's own error, as the package listings below do.
      if (releaseFailed || !(error instanceof VitestListingFailedError))
        throw error
      return { outcome: 'failed', error }
    },
  )
  const decision = await decideRootClaimFromListing(listing, testFile)
  if (decision.mode === 'refused') throw decision.refusal
  if (decision.rootClaim !== planned)
    throw changedPlanError(
      root,
      testFile,
      `the repository root's Vitest now answers rootClaim ${decision.rootClaim}, not ${planned}`,
    )
}

/**
 * Seals one repository-local Vitest command that runs exactly the cited test, after checking every cited source, re-verifying explicit config identity before every invocation, and asking Vitest which files it would run with identical `--config=` and `--project=` flags.
 *
 * Called by the owned Node test run during preparation, before any test code executes.
 *
 * @param workspace - Opened repository root.
 * @param configuration - Validated test intent of a new run.
 * @param listTestFiles - Runs the owned `vitest list --filesOnly` with the run's Node and cancellation.
 * @param plan - The execution plan of the run's pre-history check ({@link planNodeTestExecution}).
 * @returns The checked program, argv, Vitest root, stops, cited title path, the plan's facts and the private report location the caller must remove.
 * @throws The typed refusal of {@link checkNodeTestFiles}, a changed plan's `INVALID_CONFIGURATION`, the Vitest's `PREREQUISITE_MISSING`, or a listing refusal when Vitest cannot select exactly the cited file (and exact `projectName` when declared).
 * @example await prepareNodeTestLaunch('/repo', config, listTestFiles, plan)
 */
export async function prepareNodeTestLaunch(
  workspace: string,
  configuration: NodeTestConfiguration,
  listTestFiles: ListVitestTestFiles,
  plan: NodeTestExecutionPlan,
): Promise<PreparedNodeTestLaunch> {
  const testTitles = requireNodeTestTitles(configuration)
  const { root, testFile, stops } = await checkNodeTestFiles(
    workspace,
    configuration,
  )
  const { major, program, version } = await verifyExecutionPlan(
    root,
    testFile,
    plan,
  )
  if (plan.explicitProject !== undefined)
    assertVitestProjectSupportedForVersion(plan.explicitProject, version)
  await reaskRootClaim(
    root,
    testFile,
    configuration.testFile,
    plan,
    listTestFiles,
  )
  const excludes = await excludeOtherTestFiles(
    root,
    testFile,
    plan,
    program,
    listTestFiles,
  )
  // The listings take seconds: re-verify config realpath + file identity and Vitest again before launch.
  await verifyExecutionPlan(root, testFile, plan)
  const separator = major >= 5 ? ' > ' : ' '
  // Created last so a refused preparation leaves nothing behind; the run removes it on release.
  const reportDirectory = await mkdtemp(
    join(tmpdir(), 'codebook-vitest-report-'),
  )
  const report = {
    directory: reportDirectory,
    file: join(reportDirectory, 'vitest-report.json'),
  }
  // Every option keeps its value in one token: Vitest's parser reads a separate value that begins with "-" as a new option.
  const args = [
    'run',
    ...(plan.explicitConfig !== undefined
      ? [`--config=${plan.explicitConfig.realPath}`]
      : []),
    ...(plan.explicitProject !== undefined
      ? [formatVitestProjectOption(plan.explicitProject)]
      : []),
    plan.filter,
    '--inspect-brk',
    '--no-file-parallelism',
    `--testTimeout=${REPOSITORY_RUN_TIMEOUT_MS}`,
    ...excludes.map((exclude) => `--exclude=${exclude}`),
    `--testNamePattern=^${testTitles.map(escapeRegExp).join(separator)}$`,
    '--reporter=default',
    '--reporter=json',
    `--outputFile.json=${report.file}`,
  ]
  return {
    workspace: root,
    vitestRoot: plan.vitestRoot,
    execution: plan.summary,
    ...(plan.explicitConfig !== undefined
      ? { explicitConfig: plan.explicitConfig }
      : {}),
    ...(plan.explicitPackageRoot !== undefined
      ? { explicitPackageRoot: plan.explicitPackageRoot }
      : {}),
    ...(plan.explicitWorkspaceBasis !== undefined
      ? { explicitWorkspaceBasis: plan.explicitWorkspaceBasis }
      : {}),
    testFile,
    testTitles,
    sourceFile: stops[0]!.file,
    stops,
    program,
    args,
    report,
    ...(hasVitestWorkerCallDeadlines(major)
      ? { hasWorkerCallDeadlines: true as const }
      : {}),
  }
}

/**
 * Words the refusal of a cited file that several Vitest projects include, with the projects' own names, so the chat can declare one without reading the config.
 * Called by {@link excludeOtherTestFiles}.
 *
 * @param entries - The listed entries of the cited file, one per project.
 * @returns The refusal sentence, naming at most {@link NODE_TEST_LISTED_PROJECT_LIMIT} projects.
 * @example severalProjectsText([{ file: '/repo/test.ts', projectName: 'runtime-runes (1/4)' }, { file: '/repo/test.ts', projectName: 'runtime-runes (2/4)' }])
 * // => 'The cited test file belongs to 2 Vitest projects, so it would run more than once: "runtime-runes (1/4)", "runtime-runes (2/4)". Declare the one that runs the cited test as project, exactly as written here.'
 */
function severalProjectsText(entries: readonly VitestListedFile[]): string {
  const names = entries.flatMap(({ projectName }) =>
    projectName === undefined ? [] : [JSON.stringify(projectName)],
  )
  const belongs = `The cited test file belongs to ${entries.length} Vitest projects, so it would run more than once`
  // Projects without a name cannot be told apart by --project.
  if (names.length === 0) return `${belongs}.`
  const shown = names.slice(0, NODE_TEST_LISTED_PROJECT_LIMIT)
  const more = names.length - shown.length
  return `${belongs}: ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}. Declare the one that runs the cited test as project, exactly as written here.`
}

/**
 * Verifies that the single listed entry for the cited file reports the exact declared `projectName` when `explicitProject` was specified.
 * Called by {@link excludeOtherTestFiles} after both the initial listing and any exclusion confirmation listing.
 *
 * @param entry - The single listed entry matching canonical `testFile`.
 * @param explicitProject - Declared literal Vitest project name, if any.
 * @param refusal - Factory constructing the typed refusal error with diagnostic cause.
 * @throws `INVALID_CONFIGURATION` when `explicitProject` is set and `entry.projectName !== explicitProject`.
 * @example assertListedProjectMatches({ file: '/repo/test.ts', projectName: 'unit' }, 'unit', refusal)
 */
function assertListedProjectMatches(
  entry: VitestListedFile,
  explicitProject: string | undefined,
  refusal: (message: string) => StudyError,
): void {
  if (explicitProject === undefined) return
  if (entry.projectName === explicitProject) return
  const reported =
    entry.projectName === undefined
      ? 'no projectName'
      : `project "${entry.projectName}"`
  throw refusal(
    `Vitest listed the cited test file under ${reported}, not the declared project "${explicitProject}".`,
  )
}

/**
 * Formats diagnostic context attached as the `cause` of Vitest file-listing refusals, including any explicit `config` or `project`.
 * Called by {@link excludeOtherTestFiles}.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical test file path.
 * @param plan - Execution plan.
 * @returns Diagnostic sentence naming test, Vitest root, root claim, optional config/project, and filter.
 * @example listingDiagnosis('/repo', '/repo/a.test.ts', plan)
 */
function listingDiagnosis(
  root: string,
  testFile: string,
  plan: NodeTestExecutionPlan,
): string {
  const extras = [
    ...(plan.explicitConfig !== undefined
      ? [`config: ${plan.explicitConfig.declaredPath}`]
      : []),
    ...(plan.explicitProject !== undefined
      ? [`project: ${plan.explicitProject}`]
      : []),
  ]
  const details = [`root claim: ${plan.summary.rootClaim}`, ...extras].join(
    ', ',
  )
  return `node-test listed ${repositoryPosixPath(root, testFile)} from the Vitest root ${plan.summary.vitestRoot} (${details}) with the filter ${plan.filter}. The config's own root, dir or include may exclude the file.`
}

/**
 * Builds the shared Vitest listing request base carrying identical `--config=` and `--project=` options for both listing passes.
 * Called by {@link excludeOtherTestFiles}.
 *
 * @param program - Owned Vitest CLI.
 * @param plan - Execution plan.
 * @returns Request base without `excludes`.
 * @example buildListingRequestBase(program, plan)
 */
function buildListingRequestBase(
  program: string,
  plan: NodeTestExecutionPlan,
): Omit<ListVitestTestFilesRequest, 'excludes'> {
  return {
    program,
    vitestRoot: plan.vitestRoot,
    filter: plan.filter,
    ...(plan.explicitConfig !== undefined
      ? { config: plan.explicitConfig.realPath }
      : {}),
    ...(plan.explicitProject !== undefined
      ? { project: plan.explicitProject }
      : {}),
  }
}

/**
 * Runs the confirmation Vitest listing with `excludes` after re-verifying explicit `config` identity, requiring exactly 1 matching canonical file with exact `projectName` and zero other files.
 * Called by {@link excludeOtherTestFiles} when the first listing returned extra files.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical test file path.
 * @param plan - Execution plan.
 * @param requestBase - Shared listing parameters.
 * @param excludes - Escaped exclusion globs.
 * @param listTestFiles - Owned Vitest listing function.
 * @param refusal - Typed refusal factory.
 * @example await confirmExcludedTestFiles(root, testFile, plan, requestBase, excludes, listTestFiles, refusal)
 */
async function confirmExcludedTestFiles(
  root: string,
  testFile: string,
  plan: NodeTestExecutionPlan,
  requestBase: Omit<ListVitestTestFilesRequest, 'excludes'>,
  excludes: string[],
  listTestFiles: ListVitestTestFiles,
  refusal: (message: string) => StudyError,
): Promise<void> {
  // Re-verify explicit config, packageRoot, and Vitest 3 workspace identities before the confirmation listing invocation as well.
  await verifyFrozenExplicitVitestInputs(root, testFile, plan)
  // Exclusion globs apply per Vitest project; only Vitest can confirm the cited file now runs alone.
  const confirmed = await partitionListedTestFiles(
    await listTestFiles({ ...requestBase, excludes }),
    testFile,
  )
  if (confirmed.cited.length !== 1 || confirmed.others.length > 0)
    throw refusal(
      'Vitest still selects other test files after Codebook excluded them, so it cannot run only the cited file.',
    )
  assertListedProjectMatches(confirmed.cited[0]!, plan.explicitProject, refusal)
}

/**
 * Returns escaped `--exclude` globs for every other file Vitest's substring filter would add, after Vitest confirms the cited file (and exact `projectName` when declared) then runs alone.
 * Re-verifies `plan.explicitConfig` before each listing invocation and passes identical `--config=` and `--project=` flags to every listing.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical absolute path of the cited test file.
 * @param plan - The execution plan.
 * @param program - Owned Vitest CLI.
 * @param listTestFiles - The owned Vitest file listing.
 * @throws When Vitest omits the cited file, lists it under a different project or several projects, adds too many files, or still selects another file after exclusion.
 * @example await excludeOtherTestFiles('/repo', '/repo/src/a.test.ts', plan, program, list)
 */
async function excludeOtherTestFiles(
  root: string,
  testFile: string,
  plan: NodeTestExecutionPlan,
  program: string,
  listTestFiles: ListVitestTestFiles,
): Promise<string[]> {
  const diagnosis = listingDiagnosis(root, testFile, plan)
  const refusal = (message: string) =>
    new StudyError('INVALID_CONFIGURATION', message, diagnosis)
  const requestBase = buildListingRequestBase(program, plan)
  const first = await partitionListedTestFiles(
    await listTestFiles({ ...requestBase, excludes: [] }),
    testFile,
  )
  if (first.cited.length === 0)
    throw refusal(
      "Vitest does not select the cited test file under this repository's Vitest configuration.",
    )
  if (first.cited.length > 1) throw refusal(severalProjectsText(first.cited))
  assertListedProjectMatches(first.cited[0]!, plan.explicitProject, refusal)
  const otherFiles = [...new Set(first.others.map((entry) => entry.file))]
  if (otherFiles.length > NODE_TEST_EXCLUDED_FILE_LIMIT)
    throw refusal(
      `Vitest's file filter also selects ${otherFiles.length} other test files; Codebook excludes at most ${NODE_TEST_EXCLUDED_FILE_LIMIT}.`,
    )
  const excludes = otherFiles.map(literalGlob)
  if (excludes.length > 0)
    await confirmExcludedTestFiles(
      root,
      testFile,
      plan,
      requestBase,
      excludes,
      listTestFiles,
      refusal,
    )
  return excludes
}
