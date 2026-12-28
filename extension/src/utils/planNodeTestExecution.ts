import { dirname, sep } from 'node:path'

import { StudyError } from '../errors'
import { isValidVitestProjectName } from '../nodeTestConfigSchemas'

import type { NodeTestRootClaim } from './decideNodeTestRootClaim'
import { decideRootClaimFromListing } from './decideRootClaimFromListing'
import { isInsideFolder } from './isInsideFolder'
import type { RootClaimListing } from './listVitestForRootClaim'
import type { ListVitestTestFilesRequest } from './listVitestTestFiles'
import type { BunTestExecutionPlan } from './planBunTestExecution'
import type { NodeNativeTestExecutionPlan } from './planNodeNativeTestExecution'
import type { PackageTestExecutionPlan } from './planPackageTestExecution'
import { readRootClaimBasis, type RootClaimBasis } from './readRootClaimBasis'
import {
  readEffectiveVitestConfigEntries,
  readVitestWorkspaceBasis,
  resolveExplicitVitestConfig,
  resolveExplicitVitestPackageRoot,
  type ExplicitVitestConfig,
  type ExplicitVitestPackageRoot,
  type VitestConfigEntries,
  type VitestWorkspaceBasis,
} from './readVitestConfigEntries'
import { repositoryPosixPath } from './repositoryPosixPath'
import { requireOwnedVitest, type OwnedVitest } from './requireOwnedVitest'
import {
  resolveNodeTestVitestRoot,
  type NodeTestConfigWalk,
} from './resolveNodeTestVitestRoot'
import { assertVitestProjectSupportedForVersion } from './vitestProjectOption'

/** Why a node-test run uses its Vitest root, as the run manifest names it (`vitestRootReason`). */
type NodeTestVitestRootReason =
  | 'no-config'
  | 'root-config'
  | 'root-claim'
  | 'nearest-config'
  | 'explicit-config'
  | 'explicit-project'
/** The plan's facts the node-test run manifest adds beside its configuration; every path is relative to the opened root, POSIX form. */
export type NodeTestExecutionSummary = {
  /** The Vitest root, `.` in root mode. */
  vitestRoot: string
  vitestRootReason: NodeTestVitestRootReason
  rootClaim: NodeTestRootClaim
  /** The config file names in the Vitest root; empty when it holds none. */
  vitestConfigFiles: string[]
  /** Config-named entries the walk passed over below the Vitest root. */
  skippedConfigFiles: string[]
  /** Declared repository-relative config path when explicit `config` was requested. */
  explicitConfig?: string
  /** Declared literal Vitest project name when explicit `project` was requested. */
  explicitProject?: string
}
/** How one cited test runs, computed once before the run's history begins and compared again right before the launch ({@link prepareNodeTestLaunch}). */
export type NodeTestExecutionPlan = {
  /** The runner the plan is for: Vitest, whether named or not; `bun-test` uses {@link BunTestExecutionPlan} and `node-native` uses {@link NodeNativeTestExecutionPlan}. */
  runner?: 'vitest-node'
  /** The canonical Vitest root: the listing's and the launch's working directory. */
  vitestRoot: string
  /** Where the config walk stopped; equals `vitestRoot` for explicit config/project plans and differs only when a root claim kept the run at the opened root. */
  nearestConfigDirectory: string
  vitest: OwnedVitest
  /** The cited test relative to the Vitest root, or its normalized canonical absolute path when `vitestRoot` is not `root` and `testFile` lies outside `vitestRoot` (POSIX separators). */
  filter: string
  summary: NodeTestExecutionSummary
  /** What the root claim was decided from, whenever the walk stopped below the opened root; absent when it stopped at the root or when explicit `config`/`project` bypassed `claimFromRoot`. */
  rootClaimBasis?: RootClaimBasis
  /** Frozen explicit Vitest config realpath and file identity when `config` was specified. */
  explicitConfig?: ExplicitVitestConfig
  /** Frozen literal Vitest project name when `project` was specified. */
  explicitProject?: string
  /** Frozen explicit `packageRoot` realpath and directory identity when specified alongside `config` or `project`. */
  explicitPackageRoot?: ExplicitVitestPackageRoot
  /** Frozen Vitest 3 workspace file snapshot (`vitest.workspace.*`, `vitest.projects.*`) beside explicit `config`/`project`, re-verified before every listing and spawn. */
  explicitWorkspaceBasis?: VitestWorkspaceBasis
  /** Directory where `requireOwnedVitest` started searching during planning when it differs from `vitestRoot` (for example configless or package-local Vitest 3 fallback with hoisted/mixed manifests). */
  vitestSearchDirectory?: string
  /** True when a discovered root plan fell back to searching from `dirname(testFile)` to resolve Vitest 3 and then discovered root `vitest.workspace.*` files, so launch verification also detects if the root later gains its own Vitest 3. */
  packageLocalRootFallback?: boolean
}

/** The plan of one node-test run across all supported runners (`vitest-node`, `bun-test`, `node-native`, `jest` and `mocha`). */
export type NodeTestRunPlan = NodeTestAnyRunPlan

/** Full union of all node-test execution plans including `adapter: "node-native"` ({@link NodeNativeTestExecutionPlan}), `"jest"` and `"mocha"` ({@link PackageTestExecutionPlan}), accepted by {@link OwnedNodeTestRun}. */
export type NodeTestAnyRunPlan =
  | NodeTestExecutionPlan
  | BunTestExecutionPlan
  | NodeNativeTestExecutionPlan
  | PackageTestExecutionPlan

/** What {@link planNodeTestExecution} plans from: the repository, the cited test, optional explicit Vitest `config`/`project`/`packageRoot`, and the root claim's listing. */
type NodeTestPlanInput = {
  /** The opened repository's real root. */
  root: string
  /** The cited test's real path, checked inside the root. */
  testFile: string
  /** The configuration's repository-relative test file, the root-mode filter. */
  declaredTestFile: string
  /** Optional explicit repository-relative Vitest config file; bypasses `claimFromRoot`. */
  config?: string
  /** Optional strict literal Vitest project name; bypasses `claimFromRoot`. */
  project?: string
  /** Optional explicit invocation cwd (`"."` or repository-relative folder) when `config` or `project` is specified. */
  packageRoot?: string
  /** Lists the cited test from the root with the root's Vitest ({@link listVitestForRootClaim}); called only when a claim applies. */
  listRootClaim: (
    request: ListVitestTestFilesRequest,
  ) => Promise<RootClaimListing>
}
/** Where a test runs once a root claim, when one applies, has answered. */
type ChosenVitestRoot = {
  vitestRoot: string
  entries: VitestConfigEntries
  rootClaim: NodeTestRootClaim
  /** The root's own Vitest, kept when a claim keeps the run at the root. */
  rootVitest?: OwnedVitest
  /** What the claim was decided from; absent when the walk stopped at the root. */
  rootClaimBasis?: RootClaimBasis
}

/**
 * Throws a `PREREQUISITE_MISSING` refusal when a chosen Vitest directory holds a config-named folder or outside symlink.
 * Called by {@link planNodeTestExecution} and {@link resolveImplicitProjectRoot}.
 *
 * @param root - Canonical repository root.
 * @param directory - Candidate Vitest working directory.
 * @param testFile - Canonical test file path.
 * @param entries - Config entries of `directory`.
 * @throws `PREREQUISITE_MISSING` when `entries.refusedEntries` is non-empty.
 * @example assertNoRefusedConfigEntries(root, vitestRoot, testFile, entries)
 */
function assertNoRefusedConfigEntries(
  root: string,
  directory: string,
  testFile: string,
  entries: VitestConfigEntries,
): void {
  const refusedEntry = entries.refusedEntries[0]
  if (refusedEntry === undefined) return
  const testPath = repositoryPosixPath(root, testFile)
  const rootPath = repositoryPosixPath(root, directory)
  throw new StudyError(
    'PREREQUISITE_MISSING',
    `node-test does not start Vitest in ${rootPath} for ${testPath}: ${refusedEntry} there is a folder or a link that leaves the repository, and Vitest could load it as its config. Ask the learner to remove or replace it, then start the test again.`,
  )
}

/**
 * Computes and validates the Vitest file filter: uses `declaredTestFile` at the repository root, `repositoryPosixPath(vitestRoot, testFile)` when `testFile` lies inside `vitestRoot`, and the normalized canonical absolute path of `testFile` when `vitestRoot` is a subdirectory outside `testFile`'s ancestors (so Vitest matches even when `test.dir` points outside `cwd`).
 * Called by {@link planNodeTestExecution} and {@link planExplicitVitestExecution}.
 *
 * @param root - Canonical repository root.
 * @param vitestRoot - Canonical invocation working directory.
 * @param testFile - Canonical test file path.
 * @param declaredTestFile - Repository-relative declared test path.
 * @returns Non-dash-prefixed filter string for Vitest.
 * @throws `INVALID_CONFIGURATION` if the resulting filter begins with `-`.
 * @example computeVitestFilter('/repo', '/repo/packages/core', '/repo/packages/core/src/a.test.ts', 'packages/core/src/a.test.ts') // => 'src/a.test.ts'
 */
function computeVitestFilter(
  root: string,
  vitestRoot: string,
  testFile: string,
  declaredTestFile: string,
): string {
  // When cwd is not repo root and testFile is outside cwd (e.g. configs/vitest.config.ts with test.dir pointing to packages/core), pass normalized canonical absolute path so Vitest matches regardless of cwd vs test.dir.
  const filter =
    vitestRoot === root
      ? declaredTestFile
      : isInsideFolder(vitestRoot, testFile)
        ? repositoryPosixPath(vitestRoot, testFile)
        : testFile.split(sep).join('/')
  if (filter.startsWith('-'))
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test cannot pass ${repositoryPosixPath(root, testFile)} to Vitest from ${repositoryPosixPath(root, vitestRoot)}: its path there starts with "-", which Vitest would read as an option. Ask the learner to rename that file or folder, then start the test again.`,
    )
  return filter
}

/**
 * Picks the invocation directory and discovered config files when `project` is specified without `config` or `packageRoot`: prefers a clean root config (workspace projects), otherwise falls back to the nearest config above `testFile`.
 * Called by {@link planExplicitVitestExecution}.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical test file path.
 * @returns Chosen `vitestRoot`, config file names, and skipped config entries.
 * @example await resolveImplicitProjectRoot('/repo', '/repo/packages/core/tests/unit/test.ts')
 */
async function resolveImplicitProjectRoot(
  root: string,
  testFile: string,
): Promise<{
  vitestRoot: string
  configFiles: string[]
  skippedConfigFiles: string[]
}> {
  const rootEntries = await readEffectiveVitestConfigEntries(
    root,
    root,
    testFile,
  )
  assertNoRefusedConfigEntries(root, root, testFile, rootEntries)
  if (rootEntries.configFiles.length > 0)
    return {
      vitestRoot: root,
      configFiles: rootEntries.configFiles,
      skippedConfigFiles: rootEntries.skippedEntries,
    }
  const walk = await resolveNodeTestVitestRoot(root, testFile)
  assertNoRefusedConfigEntries(root, walk.directory, testFile, walk.entries)
  return {
    vitestRoot: walk.directory,
    configFiles: walk.entries.configFiles,
    skippedConfigFiles: walk.skippedConfigFiles,
  }
}

/**
 * Resolves the explicit invocation `cwd` and config file list for an explicit `config`/`project` plan.
 * Called by {@link planExplicitVitestExecution}.
 *
 * @param input - Plan input with at least one of `config`, `project`, or `packageRoot`.
 * @param explicitConfig - Already-frozen explicit config, if `input.config` was given.
 * @returns Invocation directory (`vitestRoot`), config file list, and skipped config entries.
 * @example await resolveExplicitInvocationRoot(input, explicitConfig)
 */
async function resolveExplicitInvocationRoot(
  input: NodeTestPlanInput,
  explicitConfig: ExplicitVitestConfig | undefined,
): Promise<{
  vitestRoot: string
  explicitPackageRoot?: ExplicitVitestPackageRoot
  configFiles: string[]
  skippedConfigFiles: string[]
}> {
  const { root, testFile } = input
  if (input.packageRoot !== undefined) {
    const explicitPackageRoot = await resolveExplicitVitestPackageRoot(
      root,
      input.packageRoot,
    )
    const vitestRoot = explicitPackageRoot.realPath
    if (explicitConfig !== undefined)
      return {
        vitestRoot,
        explicitPackageRoot,
        configFiles: [repositoryPosixPath(root, explicitConfig.realPath)],
        skippedConfigFiles: [],
      }
    const entries = await readEffectiveVitestConfigEntries(
      root,
      vitestRoot,
      testFile,
    )
    assertNoRefusedConfigEntries(root, vitestRoot, testFile, entries)
    return {
      vitestRoot,
      explicitPackageRoot,
      configFiles: entries.configFiles,
      skippedConfigFiles: entries.skippedEntries,
    }
  }
  if (explicitConfig !== undefined)
    return {
      vitestRoot: dirname(explicitConfig.realPath),
      configFiles: [repositoryPosixPath(root, explicitConfig.realPath)],
      skippedConfigFiles: [],
    }
  return resolveImplicitProjectRoot(root, testFile)
}

/**
 * Builds the manifest summary for an explicit `config`/`project` Vitest execution plan.
 * Called by {@link planExplicitVitestExecution}.
 *
 * @param input - Plan input.
 * @param vitestRoot - Resolved canonical invocation cwd.
 * @param explicitConfig - Frozen explicit config, if declared.
 * @param configFiles - Config files in `vitestRoot` (or `[explicitConfig]`).
 * @param skippedConfigFiles - Config-named entries passed over.
 * @returns Summary object for the run manifest.
 * @example buildExplicitPlanSummary(input, vitestRoot, explicitConfig, configFiles, [])
 */
function buildExplicitPlanSummary(
  input: Pick<NodeTestPlanInput, 'root' | 'config' | 'project'>,
  vitestRoot: string,
  explicitConfig: ExplicitVitestConfig | undefined,
  configFiles: string[],
  skippedConfigFiles: string[],
): NodeTestExecutionSummary {
  return {
    vitestRoot: repositoryPosixPath(input.root, vitestRoot),
    vitestRootReason:
      explicitConfig !== undefined ? 'explicit-config' : 'explicit-project',
    rootClaim: 'not-applicable',
    vitestConfigFiles: configFiles,
    skippedConfigFiles,
    ...(input.config !== undefined ? { explicitConfig: input.config } : {}),
    ...(input.project !== undefined ? { explicitProject: input.project } : {}),
  }
}

/**
 * Validates explicit Vitest planning options as defense in depth matching `nodeTestConfigSchema`: refuses `packageRoot` without `config` or `project`, and enforces literal Vitest `project` grammar.
 * Called by {@link planExplicitVitestExecution}.
 *
 * @param input - Explicit plan input.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} when `packageRoot` lacks `config`/`project` or `project` violates literal grammar.
 * @example assertExplicitVitestInput(input)
 */
function assertExplicitVitestInput(input: NodeTestPlanInput): void {
  if (input.config === undefined && input.project === undefined)
    throw new StudyError(
      'INVALID_CONFIGURATION',
      'node-test preparation refused: packageRoot requires config or project to be declared.',
    )
  if (input.project !== undefined && !isValidVitestProjectName(input.project))
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test preparation refused: project "${input.project}" is not a literal Vitest project name.`,
    )
}

/**
 * Dedicated planning branch for explicit Vitest `config` and/or `project`, completely bypassing `claimFromRoot` so no unconfigured root listing runs before the declared config/project.
 * Freezes canonical config realpath + file identity, explicit invocation `cwd` (`packageRoot` or `dirname(config)`), Vitest executable, file filter, and strict literal `project` before the first listing.
 * Called by {@link planNodeTestExecution} when `config`, `project`, or `packageRoot` is provided.
 *
 * @param input - Plan input carrying explicit `config`, `project`, and/or `packageRoot`.
 * @returns Frozen {@link NodeTestExecutionPlan} with `rootClaim: 'not-applicable'`.
 * @throws `INVALID_CONFIGURATION` for `packageRoot` without `config`/`project`, invalid `project` grammar, missing/outside/directory `config` or `packageRoot`, or dash-prefixed filter; `PREREQUISITE_MISSING` for missing/unusable Vitest.
 * @example await planExplicitVitestExecution({ root, testFile, declaredTestFile, config: 'packages/core/vitest.unit.config.ts', listRootClaim })
 */
async function planExplicitVitestExecution(
  input: NodeTestPlanInput,
): Promise<NodeTestExecutionPlan> {
  assertExplicitVitestInput(input)
  const explicitConfig =
    input.config !== undefined
      ? await resolveExplicitVitestConfig(input.root, input.config)
      : undefined
  const { vitestRoot, explicitPackageRoot, configFiles, skippedConfigFiles } =
    await resolveExplicitInvocationRoot(input, explicitConfig)
  const vitest = await requireOwnedVitest(
    input.root,
    vitestRoot,
    input.testFile,
  )
  if (input.project !== undefined)
    assertVitestProjectSupportedForVersion(input.project, vitest.version)
  // Vitest 3's resolveWorkspaceConfigPath() auto-discovers workspaces in dirname(configFile) (refuse invalid entries there), while an explicit test.workspace path in the config may still point to a workspace file in a distinct packageRoot (watch regular files there without refusing unrelated directories).
  const explicitWorkspaceBasis =
    vitest.major === 3
      ? await readVitestWorkspaceBasis(
          input.root,
          input.testFile,
          explicitConfig !== undefined
            ? [
                {
                  directory: dirname(explicitConfig.realPath),
                  refuseInvalidEntries: true,
                },
                ...(dirname(explicitConfig.realPath) !== vitestRoot
                  ? [{ directory: vitestRoot, refuseInvalidEntries: false }]
                  : []),
              ]
            : [{ directory: vitestRoot, refuseInvalidEntries: true }],
        )
      : undefined
  const filter = computeVitestFilter(
    input.root,
    vitestRoot,
    input.testFile,
    input.declaredTestFile,
  )
  return {
    vitestRoot,
    nearestConfigDirectory: vitestRoot,
    vitest,
    filter,
    ...(explicitConfig !== undefined ? { explicitConfig } : {}),
    ...(input.project !== undefined ? { explicitProject: input.project } : {}),
    ...(explicitPackageRoot !== undefined ? { explicitPackageRoot } : {}),
    ...(explicitWorkspaceBasis !== undefined ? { explicitWorkspaceBasis } : {}),
    summary: buildExplicitPlanSummary(
      input,
      vitestRoot,
      explicitConfig,
      configFiles,
      skippedConfigFiles,
    ),
  }
}

/**
 * Makes the root claim for a test whose config walk stopped below the opened root: where the root holds a config file (and no config-named folder or outside link), its own Vitest is usable and the declared path does not start with `-`, the root's listing of the cited test decides ({@link decideRootClaimFromListing}).
 * @param input - The plan's input.
 * @param walk - Where the config walk stopped.
 * @returns
 * - The opened root, with `selected-once` and the root's Vitest, when the root listing selects the test exactly once.
 * - The walk's folder with the claim's result (`not-selected`, `several-projects`, `listing-failed`), or with `not-applicable` when no claim applies.
 * - Below the root, either way, the {@link RootClaimBasis} the decision was made from.
 * @throws The listing's error for a cancelled, timed-out or unconfirmed root listing.
 * @example await claimFromRoot(input, walk) // => { vitestRoot: '/repo/browser-extension', entries, rootClaim: 'not-selected' }
 */
async function claimFromRoot(
  input: NodeTestPlanInput,
  walk: NodeTestConfigWalk,
): Promise<ChosenVitestRoot> {
  const { root, testFile } = input
  const atWalk: ChosenVitestRoot = {
    vitestRoot: walk.directory,
    entries: walk.entries,
    rootClaim: 'not-applicable',
  }
  if (walk.directory === root) return atWalk
  const {
    basis: rootClaimBasis,
    entries: rootEntries,
    vitest: rootVitest,
  } = await readRootClaimBasis(root, testFile)
  const unclaimed = { ...atWalk, rootClaimBasis }
  // A claim lists from the root only where a root config exists with no folder or outside link beside it, and the root's own Vitest is usable: a missing, older or broken one skips it.
  if (!rootVitest) return unclaimed
  // A declared path that Vitest would read as an option is never passed to a root listing.
  if (input.declaredTestFile.startsWith('-')) return unclaimed
  const listing = await input.listRootClaim({
    program: rootVitest.program,
    vitestRoot: root,
    filter: input.declaredTestFile,
    excludes: [],
  })
  const decision = await decideRootClaimFromListing(listing, testFile)
  if (decision.mode === 'refused') throw decision.refusal
  return decision.mode === 'root'
    ? {
        vitestRoot: root,
        entries: rootEntries,
        rootClaim: decision.rootClaim,
        rootVitest,
        rootClaimBasis,
      }
    : { ...unclaimed, rootClaim: decision.rootClaim }
}

/**
 * Names why a test runs in its Vitest root, for the run manifest.
 * @param root - The repository's real root.
 * @param chosen - The chosen Vitest root.
 * @returns `nearest-config` below the root; at the root, `root-claim`, `root-config` or `no-config`.
 * @example vitestRootReasonOf('/repo', { vitestRoot: '/repo', entries, rootClaim: 'not-applicable' }) // => 'root-config'
 */
function vitestRootReasonOf(
  root: string,
  chosen: ChosenVitestRoot,
): NodeTestVitestRootReason {
  if (chosen.vitestRoot !== root) return 'nearest-config'
  if (chosen.rootClaim === 'selected-once') return 'root-claim'
  return chosen.entries.configFiles.length ? 'root-config' : 'no-config'
}

/**
 * Plans how one cited Vitest test runs: when explicit `config` or `project` is specified, runs {@link planExplicitVitestExecution} bypassing `claimFromRoot`; otherwise discovers the nearest folder above the test holding a Vitest or Vite config unless the opened root's own config already selects the test exactly once (the root claim).
 * Called by the study environment's check before the run's history begins, so every refusal of these rules comes before the history; {@link prepareNodeTestLaunch} compares the plan again right before each listing and before the launch.
 * @param input - The repository's real root, the cited test's real path, its declared repository-relative path, optional explicit `config`/`project`/`packageRoot`, and the root claim's listing.
 * @returns The Vitest root, the walk's stop, the Vitest, the filter, any frozen explicit config/project, and the manifest's facts.
 * @throws
 * - The listing's error when a root claim's listing was cancelled, passed its deadline or could not confirm its process group ended.
 * - A `PREREQUISITE_MISSING` {@link StudyError} when the Vitest root holds a config-named folder or a link that leaves the repository, and every refusal of {@link requireOwnedVitest}.
 * - An `INVALID_CONFIGURATION` {@link StudyError} when an explicit `config`/`project`/`packageRoot` is invalid or the Vitest-root-relative filter starts with `-`.
 * @example
 * await planNodeTestExecution({ root: '/repo', testFile: '/repo/packages/widgets/src/__tests__/list.test.tsx', declaredTestFile: 'packages/widgets/src/__tests__/list.test.tsx', listRootClaim })
 */
export async function planNodeTestExecution(
  input: NodeTestPlanInput,
): Promise<NodeTestExecutionPlan> {
  // Explicit config/project bypasses claimFromRoot completely so no unconfigured root listing runs.
  if (
    input.config !== undefined ||
    input.project !== undefined ||
    input.packageRoot !== undefined
  )
    return planExplicitVitestExecution(input)
  const { root, testFile } = input
  const walk = await resolveNodeTestVitestRoot(root, testFile)
  const chosen = await claimFromRoot(input, walk)
  // Vitest's own config search could load a folder's or an outside link's target from the folder it starts in.
  assertNoRefusedConfigEntries(
    root,
    chosen.vitestRoot,
    testFile,
    chosen.entries,
  )
  let chosenEntries = chosen.entries
  let vitestRootReason = vitestRootReasonOf(root, chosen)
  // In a configless workspace (`no-config`), the working directory stays at the repository root while package-local `vite-plus`/`vitest` above `testFile` is still resolved.
  const vitestSearchDirectory =
    vitestRootReason === 'no-config' ? dirname(testFile) : chosen.vitestRoot
  const vitest =
    chosen.rootVitest ??
    (await requireOwnedVitest(
      root,
      chosen.vitestRoot,
      testFile,
      vitestSearchDirectory,
    ))
  let packageLocalRootFallback = false
  // When the configless fallback resolved a package-local Vitest 3 while running from the repository root, re-evaluate root workspace entries against that actual Vitest 3 executable so root vitest.workspace.* / vitest.projects.* files and refused entries are honored.
  if (
    vitestRootReason === 'no-config' &&
    vitestSearchDirectory !== chosen.vitestRoot &&
    vitest.major === 3
  ) {
    chosenEntries = await readEffectiveVitestConfigEntries(
      root,
      chosen.vitestRoot,
      testFile,
      vitest,
    )
    assertNoRefusedConfigEntries(
      root,
      chosen.vitestRoot,
      testFile,
      chosenEntries,
    )
    vitestRootReason = vitestRootReasonOf(root, {
      ...chosen,
      entries: chosenEntries,
    })
    packageLocalRootFallback = chosenEntries.configFiles.length > 0
  }
  const filter = computeVitestFilter(
    root,
    chosen.vitestRoot,
    testFile,
    input.declaredTestFile,
  )
  return {
    vitestRoot: chosen.vitestRoot,
    nearestConfigDirectory: walk.directory,
    vitest,
    filter,
    ...(vitestSearchDirectory !== chosen.vitestRoot
      ? { vitestSearchDirectory }
      : {}),
    ...(packageLocalRootFallback ? { packageLocalRootFallback: true } : {}),
    summary: {
      vitestRoot: repositoryPosixPath(root, chosen.vitestRoot),
      vitestRootReason,
      rootClaim: chosen.rootClaim,
      vitestConfigFiles: chosenEntries.configFiles,
      skippedConfigFiles: walk.skippedConfigFiles,
    },
    ...(chosen.rootClaimBasis && { rootClaimBasis: chosen.rootClaimBasis }),
  }
}
