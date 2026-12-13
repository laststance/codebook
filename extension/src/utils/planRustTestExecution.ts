import { readFile, realpath } from 'node:fs/promises'
import { dirname, relative } from 'node:path'

import { z } from 'zod'

import {
  MILLISECONDS_PER_SECOND,
  RUST_TEST_MANIFEST_MAX_BYTES,
  RUST_TEST_MAX_AVAILABLE_PACKAGES,
  RUST_TEST_METADATA_MAX_BYTES,
  RUST_TEST_METADATA_TIMEOUT_MS,
} from '../constants'
import { StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'
import {
  CARGO_NAME_PATTERN,
  type RustTargetSelector,
  type RustTestConfiguration,
} from '../rustTestConfigSchemas'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import { buildRustEnvironment } from './buildRustEnvironment'
import { isInsideFolder } from './isInsideFolder'
import {
  type CargoManifestFailure,
  readCargoTargetHarness,
} from './readCargoTargetHarness'
import { repositoryPosixPath } from './repositoryPosixPath'
import { resolveOwnedRepositoryFile } from './resolveOwnedRepositoryFile'
import { runRustCommand, type RustCommandEnd } from './runRustCommand'

/** Lines rustup writes while it installs a toolchain a repository pins (`info: syncing channel updates…`, `info: downloading component…`). */
const RUSTUP_INSTALL_LINE =
  /\b(?:syncing channel|downloading|installing component)\b/i

const cargoTargetSchema = z.object({
  name: z.string().min(1),
  kind: z.array(z.string()),
  src_path: z.string().min(1),
})

const cargoPackageSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  manifest_path: z.string().min(1),
  targets: z.array(cargoTargetSchema),
})

const cargoMetadataSchema = z.object({
  packages: z.array(cargoPackageSchema),
  workspace_members: z.array(z.string()),
  target_directory: z.string().min(1),
  workspace_root: z.string().min(1),
})

/** One verified Rust stop location bound to its canonical realpath and checked SHA-256 hash. */
export type CheckedRustStop = {
  index: number
  /** Repository-relative POSIX path of {@link CheckedRustStop.realPath}: the one name every spelling of the file resolves to, which the planner's refusals about where the file lies use (two stops on one line, a stop outside every member). */
  declaredPath: string
  /** The path as the declaration and the article's cited sources spell it (a symlink inside the repository keeps its own name): the key of the stop's cited source, and what its capture, its replay snapshot and a `breakpoint-unbound` refusal name, so the history's stop and its header's declared stop are one path. */
  citedPath: string
  /** Canonical filesystem realpath verified inside the opened workspace. */
  realPath: string
  hash: string
  line: number
  column: number
  inspections: RustTestConfiguration['inspections']
}

/** Resolved Cargo workspace target and verified `.rs` sources ready for `cargo test --no-run`. */
export type RustTestExecutionPlan = {
  workspace: string
  packageId: string
  packageName: string
  packageRoot: string
  /** Canonical path of the package's `Cargo.toml`, which {@link assertTargetRunsLibtest} reads before the build, after the build and again before the binary's `--list`. */
  manifestPath: string
  targetDirectory: string
  target: {
    kind: 'lib' | 'bin' | 'test'
    name: string
    srcRealPath: string
  }
  testFile: {
    declaredPath: string
    realPath: string
    hash: string
  }
  testName: string
  stops: CheckedRustStop[]
  /** Names of the workspace packages that own the test file or a declared stop. Cargo compiles each with full debug information, so a project that turns debug information off (`[profile.test] debug = false`) still binds its stops. */
  debugInfoPackages: string[]
}

/** Dependencies injectable into {@link planRustTestExecution}. */
type PlanRustTestDependencies = {
  spawner?: BuildSpawner
  clock?: BuildClock
  env?: NodeJS.ProcessEnv
}

/** Builds a structured `RUST_TEST_SOURCE_REFUSED` error with `details.reason` and `sideEffects: 'none'`. */
function rustSourceRefusal(
  reason: string,
  message: string,
  extra?: Record<string, unknown>,
): StudyError {
  return new StudyError(
    'RUST_TEST_SOURCE_REFUSED',
    message,
    message,
    undefined,
    undefined,
    {
      reason,
      sideEffects: 'none',
      ...extra,
    },
  )
}

/**
 * Words a `cargo metadata` call that ran out of time: the first Cargo call of a repository that pins a toolchain rustup has not installed is the one that downloads it, and the time limit ends it.
 * Called by {@link readWorkspacePackages}.
 * @param stderrTail - Cargo's masked stderr tail; it goes into the details when it shows rustup installing.
 * @param cleanupConfirmed - Whether the call's process tree is known to be gone.
 * @returns `RUST_TEST_BUILD_FAILED` with `reason: 'timeout'` and `stage: 'metadata'`.
 * @example metadataTimeout(['info: downloading component \'cargo\''], true).details // => { reason: 'timeout', stage: 'metadata', cleanupConfirmed: true, rustupOutput: [...] }
 */
function metadataTimeout(
  stderrTail: readonly string[],
  cleanupConfirmed: boolean,
): StudyError {
  const isInstalling = stderrTail.some((line) => RUSTUP_INSTALL_LINE.test(line))
  return new StudyError(
    'RUST_TEST_BUILD_FAILED',
    `cargo metadata did not finish within ${RUST_TEST_METADATA_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s, so nothing was built or run. When the repository pins a Rust toolchain (rust-toolchain.toml) that rustup has not installed yet, rustup downloads it during this first Cargo call. Ask the learner to run \`cargo metadata\` (or \`rustup show\`) once in the repository's terminal so rustup installs the pinned toolchain, then start the run again.`,
    undefined,
    undefined,
    undefined,
    {
      reason: 'timeout',
      stage: 'metadata',
      cleanupConfirmed,
      ...(isInstalling ? { rustupOutput: [...stderrTail] } : {}),
    },
  )
}

/** Verifies one repository-relative `.rs` file resolves inside `workspaceRoot` and matches its expected SHA-256 hash. */
async function checkRustSourceFile(
  workspaceRoot: string,
  declaredPath: string,
  expectedHash: string,
  label: string,
): Promise<{ declaredPath: string; realPath: string; hash: string }> {
  const realPath = await resolveOwnedRepositoryFile(workspaceRoot, declaredPath)
  if (!realPath)
    throw rustSourceRefusal(
      'stop-file',
      `${label} "${declaredPath}" does not resolve inside the opened repository.`,
      { path: declaredPath },
    )
  const bytes = await readFile(realPath).catch(() => undefined)
  if (!bytes)
    throw rustSourceRefusal(
      'stop-file',
      `${label} "${declaredPath}" could not be read.`,
      { path: declaredPath },
    )
  const actualHash = sha256(bytes)
  if (actualHash !== expectedHash)
    throw new StudyError(
      'SOURCE_CHANGED',
      `${label} "${declaredPath}" has SHA-256 ${actualHash}, not declared ${expectedHash}.`,
      undefined,
      undefined,
      undefined,
      { path: declaredPath },
    )
  return { declaredPath, realPath, hash: actualHash }
}

/**
 * Refuses a declaration with two stops on one line of one file, judged by canonical path, so two spellings of a file meet the same check: a line binds one breakpoint, so the second stop would take the first one's pause and leave it listed as never reached.
 * Called by {@link planRustTestExecution} once every stop's real path is known, before any Cargo command runs.
 * @param stops - The checked stops, in declared order.
 * @throws `RUST_TEST_SOURCE_REFUSED` with `stop-file`, naming both stops by index and their line.
 * @example assertOneStopPerLine([stopAt('src/lib.rs', 18, 0), stopAt('src/lib.rs', 18, 1)]) // throws 'Stops 0 and 1 both pause at line 18 of "src/lib.rs". A line holds one stop: …'
 */
function assertOneStopPerLine(stops: readonly CheckedRustStop[]): void {
  const firstStopByLine = new Map<string, CheckedRustStop>()
  for (const stop of stops) {
    const lineKey = `${stop.line}:${stop.realPath}`
    const earlier = firstStopByLine.get(lineKey)
    if (earlier)
      throw rustSourceRefusal(
        'stop-file',
        `Stops ${earlier.index} and ${stop.index} both pause at line ${stop.line} of "${stop.declaredPath}". A line holds one stop: declare the line once and put the inspections of both stops in that stop. Nothing was built or run.`,
        { path: stop.declaredPath, line: stop.line },
      )
    firstStopByLine.set(lineKey, stop)
  }
}

/** Canonicalizes a Cargo target's kind array into the supported `'lib' | 'bin' | 'test'` kind, or `undefined` for unsupported kinds (`example`, `bench`, `custom-build`). */
function supportedTargetKind(
  kinds: readonly string[],
): 'lib' | 'bin' | 'test' | undefined {
  if (kinds.includes('test')) return 'test'
  if (kinds.includes('bin')) return 'bin'
  if (
    kinds.includes('lib') ||
    kinds.includes('rlib') ||
    kinds.includes('dylib') ||
    kinds.includes('cdylib') ||
    kinds.includes('staticlib') ||
    kinds.includes('proc-macro')
  )
    return 'lib'
  return undefined
}

type ResolvedPackage = {
  id: string
  name: string
  root: string
  /** Canonical path of the package's `Cargo.toml`, inside the workspace. */
  manifestPath: string
  targets: Array<{
    kind: 'lib' | 'bin' | 'test'
    name: string
    srcRealPath: string
  }>
}

/**
 * Throws unless `cargo metadata` exited 0 and its process tree is gone, so its stdout is whole before it is parsed.
 * Called by {@link readCargoMetadata}.
 * @param end - How `cargo metadata` ended.
 * @throws `RUST_TEST_BUILD_FAILED` (`cancelled`; `timeout` with `stage: 'metadata'`, {@link metadataTimeout}) or `RUST_TEST_SOURCE_REFUSED` (`metadata-failed`, naming Cargo's last stderr line).
 * @example assertMetadataExited({ ending: 'exited', exit: { code: 101 }, treeEnded: true, stderrTail: ['error: no Cargo.toml'] }) // throws 'cargo metadata failed (exited: error: no Cargo.toml).'
 */
function assertMetadataExited(end: RustCommandEnd): void {
  if (end.ending === 'cancelled')
    throw new StudyError(
      'RUST_TEST_BUILD_FAILED',
      'Rust test planning was cancelled while reading Cargo metadata.',
      undefined,
      undefined,
      undefined,
      { reason: 'cancelled', cleanupConfirmed: end.treeEnded },
    )
  if (end.ending === 'timeout')
    throw metadataTimeout(end.stderrTail, end.treeEnded)
  if (end.ending !== 'exited' || end.exit?.code !== 0 || !end.treeEnded)
    throw rustSourceRefusal(
      'metadata-failed',
      `cargo metadata failed (${end.ending}${end.stderrTail.length ? `: ${end.stderrTail.at(-1)}` : ''}).`,
      { cleanupConfirmed: end.treeEnded },
    )
}

/**
 * Runs `cargo metadata --no-deps --format-version 1` in the workspace and parses its JSON.
 * @returns The parsed metadata.
 * @throws `RUST_TEST_BUILD_FAILED` (`cancelled`; `timeout` with `stage: 'metadata'`, {@link metadataTimeout}) or `RUST_TEST_SOURCE_REFUSED` (`metadata-failed`, naming Cargo's last stderr line).
 * @example (await readCargoMetadata('/repo', 'cargo', signal, deps)).workspace_members // => ['path+file:///repo/crates/types#fallow-types@0.1.0']
 */
async function readCargoMetadata(
  workspaceRoot: string,
  cargoExecutable: string,
  signal: AbortSignal,
  deps: PlanRustTestDependencies,
): Promise<z.infer<typeof cargoMetadataSchema>> {
  const stdoutLines: string[] = []
  const end = await runRustCommand({
    executable: cargoExecutable,
    arguments: ['metadata', '--no-deps', '--format-version', '1'],
    cwd: workspaceRoot,
    environment: buildRustEnvironment(deps.env ?? process.env),
    timeoutMs: RUST_TEST_METADATA_TIMEOUT_MS,
    signal,
    maxLineBytes: RUST_TEST_METADATA_MAX_BYTES,
    maxStdoutBytes: RUST_TEST_METADATA_MAX_BYTES,
    onStdoutLine(line) {
      if (line.trim()) stdoutLines.push(line)
    },
    spawner: deps.spawner,
    clock: deps.clock,
  })
  assertMetadataExited(end)
  let rawJson: unknown
  try {
    rawJson = JSON.parse(stdoutLines.join('\n'))
  } catch {
    throw rustSourceRefusal(
      'metadata-failed',
      'cargo metadata returned unreadable JSON.',
    )
  }
  const parsed = cargoMetadataSchema.safeParse(rawJson)
  if (!parsed.success)
    throw rustSourceRefusal(
      'metadata-failed',
      'cargo metadata output did not match the expected workspace shape.',
    )
  return parsed.data
}

/**
 * Resolves one workspace member: its canonical folder and the supported targets whose canonical `src_path` lies inside the workspace.
 * @returns The member, or `undefined` for a name Cargo flags could not carry or a manifest outside the workspace.
 * @example (await resolveMember(pkg, '/repo'))?.root // => '/repo/crates/types'
 */
async function resolveMember(
  pkg: z.infer<typeof cargoPackageSchema>,
  workspaceRoot: string,
): Promise<ResolvedPackage | undefined> {
  if (!CARGO_NAME_PATTERN.test(pkg.name)) return undefined
  const manifestReal = await realpath(pkg.manifest_path).catch(() => undefined)
  if (!manifestReal || !isInsideFolder(workspaceRoot, manifestReal))
    return undefined
  const targets: ResolvedPackage['targets'] = []
  // Examples, benches and build scripts are no test targets; a target outside the workspace is never compiled for a stop.
  for (const target of pkg.targets) {
    const kind = supportedTargetKind(target.kind)
    if (!kind || !CARGO_NAME_PATTERN.test(target.name)) continue
    const srcRealPath = await realpath(target.src_path).catch(() => undefined)
    if (!srcRealPath || !isInsideFolder(workspaceRoot, srcRealPath)) continue
    targets.push({ kind, name: target.name, srcRealPath })
  }
  return {
    id: pkg.id,
    name: pkg.name,
    root: dirname(manifestReal),
    manifestPath: manifestReal,
    targets,
  }
}

/** Parses workspace packages from `cargo metadata` and canonicalizes their manifest folders and target `src_path` entries. */
async function readWorkspacePackages(
  workspaceRoot: string,
  cargoExecutable: string,
  signal: AbortSignal,
  deps: PlanRustTestDependencies,
): Promise<{ packages: ResolvedPackage[]; targetDirectory: string }> {
  const metadata = await readCargoMetadata(
    workspaceRoot,
    cargoExecutable,
    signal,
    deps,
  )
  const memberSet = new Set(metadata.workspace_members)
  const targetDirectory = await realpath(metadata.target_directory).catch(
    () => metadata.target_directory,
  )
  const packages: ResolvedPackage[] = []
  // Only workspace members are planned; `--no-deps` lists nothing else, and a member that cannot be resolved is left out.
  for (const pkg of metadata.packages) {
    const member = memberSet.has(pkg.id)
      ? await resolveMember(pkg, workspaceRoot)
      : undefined
    if (member) packages.push(member)
  }
  return { packages, targetDirectory }
}

/**
 * Finds the workspace package a source file belongs to: the member whose folder holds the file, the deepest one when members nest.
 * @param packages - The workspace members read from `cargo metadata`.
 * @param fileRealPath - Canonical path of a `.rs` file inside the workspace.
 * @returns The owning member, or `undefined` when no member's folder holds the file.
 * @example owningPackage(packages, '/repo/crates/types/src/lib.rs')?.name // => 'fallow-types'
 */
function owningPackage(
  packages: readonly ResolvedPackage[],
  fileRealPath: string,
): ResolvedPackage | undefined {
  return packages
    .filter((pkg) => isInsideFolder(pkg.root, fileRealPath))
    .toSorted((first, second) => second.root.length - first.root.length)[0]
}

/** Selects the owning Cargo workspace package for `testFileRealPath`, honoring an explicit `package` field when provided. */
function selectPackage(
  packages: readonly ResolvedPackage[],
  testFileRealPath: string,
  declaredPackage: string | undefined,
  declaredTestFile: string,
): ResolvedPackage {
  if (declaredPackage !== undefined) {
    const named = packages.find((pkg) => pkg.name === declaredPackage)
    if (!named)
      throw rustSourceRefusal(
        'package-not-found',
        `Cargo workspace has no member package named "${declaredPackage}".`,
        {
          package: declaredPackage,
          availablePackages: packages
            .map((pkg) => pkg.name)
            .slice(0, RUST_TEST_MAX_AVAILABLE_PACKAGES),
        },
      )
    if (!isInsideFolder(named.root, testFileRealPath))
      throw rustSourceRefusal(
        'outside-package',
        `Test file "${declaredTestFile}" does not lie inside package "${declaredPackage}".`,
        { package: declaredPackage, path: declaredTestFile },
      )
    return named
  }
  const deepest = owningPackage(packages, testFileRealPath)
  if (!deepest)
    throw rustSourceRefusal(
      'outside-package',
      `Test file "${declaredTestFile}" does not belong to any Cargo workspace member.`,
      { path: declaredTestFile },
    )
  return deepest
}

/**
 * Selects the Cargo target the configuration names, refusing it only for what `cargo metadata` states: the package has no such target, or the test file is the root file (`src_path`) of another target, which then defines the file's tests at its root.
 * Cargo's module tree is not read, and a target can compile a file anywhere in its package (`#[path]`, `include!`, a `[[test]]` root under `src/`), so in every other case the declared target is taken as given: the compiled binary's own test list confirms the test name, and a stop in code that binary does not hold refuses the run before the test starts.
 * Called by {@link selectTarget} when the configuration declares `target`.
 * @param pkg - The owning workspace package.
 * @param declaredTarget - The declared target kind and optional name.
 * @param roots - The package's targets whose root file is the test file.
 * @param declaredTestFile - The test file as declared, for the refusal.
 * @returns
 * - The declared target whose root file is the test file, when one is
 * - Otherwise the first target of the declared kind, with the declared name when one is given, when the test file is no target's root
 * @throws `RUST_TEST_SOURCE_REFUSED` with `target-not-found`: listing the package's targets when none matches the declaration; listing the targets whose root file the test file is when it is another target's root.
 * @example selectDeclaredTarget(core, { kind: 'test', name: 'api' }, [], 'crates/core/src/shared_tests.rs').name // => 'api'
 */
function selectDeclaredTarget(
  pkg: ResolvedPackage,
  declaredTarget: RustTargetSelector,
  roots: ResolvedPackage['targets'],
  declaredTestFile: string,
): ResolvedPackage['targets'][number] {
  const declared = pkg.targets.filter(
    (candidate) =>
      candidate.kind === declaredTarget.kind &&
      (declaredTarget.name === undefined ||
        candidate.name === declaredTarget.name),
  )
  const namedTarget = `${declaredTarget.kind} target${declaredTarget.name ? ` named "${declaredTarget.name}"` : ''}`
  const [firstDeclared] = declared
  if (!firstDeclared)
    throw rustSourceRefusal(
      'target-not-found',
      `Package "${pkg.name}" has no ${namedTarget}.`,
      {
        package: pkg.name,
        candidates: pkg.targets.map(({ kind, name }) => ({ kind, name })),
      },
    )
  const declaredRoot = declared.find((candidate) => roots.includes(candidate))
  if (declaredRoot) return declaredRoot
  // The test file is the root of a target other than the declared one: that target defines its tests.
  if (roots.length > 0)
    throw rustSourceRefusal(
      'target-not-found',
      `Test file "${declaredTestFile}" is the root file of another target of package "${pkg.name}", not of its ${namedTarget}; declare target as one of details.candidates.`,
      {
        package: pkg.name,
        path: declaredTestFile,
        candidates: roots.map(({ kind, name }) => ({ kind, name })),
      },
    )
  return firstDeclared
}

/**
 * The refusal of a test file that more than one target of its package could compile, when the configuration declares no target.
 * Called by {@link selectTarget}.
 * @param pkg - The owning workspace package.
 * @param declaredTestFile - The test file as declared, for the sentence.
 * @param candidates - The targets that could compile it.
 * @returns `RUST_TEST_SOURCE_REFUSED` with `target-ambiguous`, the package, the path and the candidates by kind and name.
 * @example ambiguousTarget(core, 'crates/core/src/shared_tests.rs', roots).details?.candidates // => [{ kind: 'test', name: 'api' }, { kind: 'test', name: 'smoke' }]
 */
function ambiguousTarget(
  pkg: ResolvedPackage,
  declaredTestFile: string,
  candidates: ResolvedPackage['targets'],
): StudyError {
  return rustSourceRefusal(
    'target-ambiguous',
    `Multiple Cargo targets in "${pkg.name}" could compile "${declaredTestFile}"; declare target explicitly.`,
    {
      package: pkg.name,
      path: declaredTestFile,
      candidates: candidates.map(({ kind, name }) => ({ kind, name })),
    },
  )
}

/** Selects the exact Cargo target (`lib`, `bin`, or integration `test`) for `testFileRealPath` inside `pkg`: the declared one unless the file is another target's root ({@link selectDeclaredTarget}), else the one target whose root the file is, else the one target the file's place names. */
function selectTarget(
  pkg: ResolvedPackage,
  testFileRealPath: string,
  declaredTarget: RustTargetSelector | undefined,
  declaredTestFile: string,
): ResolvedPackage['targets'][number] {
  const roots = pkg.targets.filter(
    (candidate) => candidate.srcRealPath === testFileRealPath,
  )
  if (declaredTarget)
    return selectDeclaredTarget(pkg, declaredTarget, roots, declaredTestFile)
  // Exact src_path match wins immediately (handles integration tests `tests/*.rs`, `src/lib.rs`, `src/main.rs`, `src/bin/*.rs`).
  if (roots.length === 1 && roots[0]) return roots[0]
  // Several targets share the file as their root (two `[[test]]` entries naming one path): only a declared target says which one runs it.
  if (roots.length > 1) throw ambiguousTarget(pkg, declaredTestFile, roots)
  // Non-root module inside `src/` (e.g. `src/parser.rs`) belongs to `lib` or `bin` targets of this package.
  const relFromPkg = relative(pkg.root, testFileRealPath).replaceAll('\\', '/')
  const inSrc = relFromPkg.startsWith('src/')
  const candidates = inSrc
    ? pkg.targets.filter(
        (candidate) => candidate.kind === 'lib' || candidate.kind === 'bin',
      )
    : pkg.targets
  if (candidates.length === 1 && candidates[0]) return candidates[0]
  if (candidates.length === 0)
    throw rustSourceRefusal(
      'target-not-found',
      `Package "${pkg.name}" has no testable Cargo target for "${declaredTestFile}".`,
      { package: pkg.name, path: declaredTestFile },
    )
  throw ambiguousTarget(pkg, declaredTestFile, candidates)
}

/** How a `manifest-unreadable` refusal says why the package's `Cargo.toml` gave no answer, after the manifest's name. */
const MANIFEST_FAILURE_WORDS: Record<CargoManifestFailure, string> = {
  unreadable: 'could not be read',
  'over-limit': `is larger than ${RUST_TEST_MANIFEST_MAX_BYTES.toLocaleString('en-US')} bytes or changed while Codebook read it`,
  'not-a-manifest': 'does not parse as a Cargo manifest',
}

/**
 * When the harness check reads the manifest:
 * - `before-build`: the planner, once the target is selected; nothing of the target was built
 * - `after-build`: the builder, after `cargo test --no-run` and again after the environment capture (the two Cargo commands that read the manifest again and can rebuild), before the binary's `--list`; Cargo built the target
 */
type HarnessCheckMoment = 'before-build' | 'after-build'

/** What a refusal at each {@link HarnessCheckMoment} says ran, as its last sentence and as `details.sideEffects`. */
const HARNESS_CHECK_OUTCOMES: Record<
  HarnessCheckMoment,
  { ran: string; sideEffects: 'none' | 'partial' }
> = {
  'before-build': {
    ran: 'Nothing of the target was built or run.',
    sideEffects: 'none',
  },
  'after-build': {
    ran: 'The target was built; nothing of it was run.',
    sideEffects: 'partial',
  },
}

/**
 * Refuses the selected target when its package's `Cargo.toml` sets `harness = false` for it, or gives no answer: such a target's test binary is its own `main`, which the binary's `--list` would run once outside the debugger.
 * Called by {@link planRustTestExecution} once the target is selected, and by {@link buildAndVerifyRustTestBinary} after the build and again before `--list`, because Cargo reads the manifest again at the build and at the environment capture.
 * @param plan - The canonical workspace (for the manifest's name in the sentence), the package's name and manifest, and the selected target.
 * @param moment - When the check runs; it decides what the refusal says ran ({@link HARNESS_CHECK_OUTCOMES}).
 * @throws `RUST_TEST_SOURCE_REFUSED` with `harness-false`, or `manifest-unreadable` when the manifest could not be read, is over {@link RUST_TEST_MANIFEST_MAX_BYTES} or does not parse; both name the package, the target and the manifest (`details.path`, repository-relative), and `details.sideEffects` is `none` before the build and `partial` after it.
 * @example await assertTargetRunsLibtest({ workspace: '/repo', packageName: 'fallow-core', manifestPath: '/repo/crates/core/Cargo.toml', target: { kind: 'test', name: 'bench_main', srcRealPath } }, 'before-build') // throws 'The target "bench_main" (test) of package "fallow-core" sets `harness = false` in "crates/core/Cargo.toml": …'
 */
export async function assertTargetRunsLibtest(
  plan: Pick<
    RustTestExecutionPlan,
    'workspace' | 'packageName' | 'manifestPath' | 'target'
  >,
  moment: HarnessCheckMoment,
): Promise<void> {
  const { target } = plan
  const harness = await readCargoTargetHarness(plan.manifestPath, target)
  if (harness.outcome === 'libtest') return
  const manifest = repositoryPosixPath(plan.workspace, plan.manifestPath)
  const { ran, sideEffects } = HARNESS_CHECK_OUTCOMES[moment]
  const details = {
    package: plan.packageName,
    target: { kind: target.kind, name: target.name },
    path: manifest,
    sideEffects,
  }
  const namedTarget = `target "${target.name}" (${target.kind})`
  if (harness.outcome === 'harness-false')
    throw rustSourceRefusal(
      'harness-false',
      `The ${namedTarget} of package "${plan.packageName}" sets \`harness = false\` in "${manifest}": it runs its own \`main\` instead of libtest, so Codebook cannot run one test of it or pause in it by name. ${ran}`,
      details,
    )
  throw rustSourceRefusal(
    'manifest-unreadable',
    `The package manifest "${manifest}" ${MANIFEST_FAILURE_WORDS[harness.cause]}, so Codebook cannot tell whether the ${namedTarget} runs libtest or its own \`main\`; finding out would mean running that unknown \`main\`. ${ran}`,
    details,
  )
}

/**
 * Resolves a validated `rust-test` configuration against the trusted repository's Cargo workspace metadata and verifies every `.rs` source file and SHA-256 hash before compiling anything.
 *
 * Why it exists: Cargo workspaces such as `fallow` and `oxc` hold dozens of crates with identically named targets; pinning `packageId`, `target.kind`, `target.name`, and canonical `.rs` realpaths before compilation guarantees deterministic artifact selection and prevents symlink or flag escapes.
 * Called by {@link OwnedRustTestRun} during preparation after workspace trust is confirmed.
 *
 * @param workspace - Opened repository root.
 * @param cargoExecutable - Verified `cargo` executable path.
 * @param configuration - Parsed `rust-test` configuration.
 * @param signal - Run cancellation signal.
 * @param deps - Injectable spawner/clock/env for tests.
 * @returns Sealed {@link RustTestExecutionPlan}.
 *
 * @example
 * ```ts
 * const plan = await planRustTestExecution('/repo', '/usr/bin/cargo', config, signal)
 * ```
 */
export async function planRustTestExecution(
  workspace: string,
  cargoExecutable: string,
  configuration: RustTestConfiguration,
  signal: AbortSignal,
  deps: PlanRustTestDependencies = {},
): Promise<RustTestExecutionPlan> {
  signal.throwIfAborted()
  const workspaceRoot = await realpath(workspace)
  const testFile = await checkRustSourceFile(
    workspaceRoot,
    configuration.testFile,
    configuration.testHash,
    'Test file',
  )
  // The first stop is the configuration's own source; the rest are its additional stops, in declared order.
  const declaredStops = [
    { ...configuration.source, inspections: configuration.inspections },
    ...(configuration.additionalStops ?? []),
  ]
  const stops: CheckedRustStop[] = []
  for (const [index, stop] of declaredStops.entries()) {
    signal.throwIfAborted()
    const checked = await checkRustSourceFile(
      workspaceRoot,
      stop.path,
      stop.hash,
      `Stop ${index} source`,
    )
    stops.push({
      index,
      declaredPath: repositoryPosixPath(workspaceRoot, checked.realPath),
      citedPath: stop.path,
      realPath: checked.realPath,
      hash: checked.hash,
      line: stop.line,
      column: stop.column,
      inspections: stop.inspections,
    })
  }
  assertOneStopPerLine(stops)
  const { packages, targetDirectory } = await readWorkspacePackages(
    workspaceRoot,
    cargoExecutable,
    signal,
    deps,
  )
  const pkg = selectPackage(
    packages,
    testFile.realPath,
    configuration.package,
    configuration.testFile,
  )
  const target = selectTarget(
    pkg,
    testFile.realPath,
    configuration.target,
    configuration.testFile,
  )
  await assertTargetRunsLibtest(
    {
      workspace: workspaceRoot,
      packageName: pkg.name,
      manifestPath: pkg.manifestPath,
      target,
    },
    'before-build',
  )
  const debugInfoPackages = new Set([pkg.name])
  for (const stop of stops) {
    const owner = owningPackage(packages, stop.realPath)
    // A stop outside every workspace member is code Cargo does not compile for this workspace, so its line could never bind.
    if (!owner)
      throw rustSourceRefusal(
        'outside-package',
        `Stop ${stop.index} source "${stop.declaredPath}" does not belong to any Cargo workspace member.`,
        { path: stop.declaredPath },
      )
    debugInfoPackages.add(owner.name)
  }
  return {
    workspace: workspaceRoot,
    packageId: pkg.id,
    packageName: pkg.name,
    packageRoot: pkg.root,
    manifestPath: pkg.manifestPath,
    targetDirectory,
    target,
    testFile,
    testName: configuration.testName,
    stops,
    debugInfoPackages: [...debugInfoPackages],
  }
}
