import { realpath } from 'node:fs/promises'
import { dirname } from 'node:path'

import { z } from 'zod'

import {
  MILLISECONDS_PER_SECOND,
  RUST_TEST_MAX_AVAILABLE_PACKAGES,
  RUST_TEST_METADATA_TIMEOUT_MS,
} from '../constants'
import { StudyError } from '../errors'
import type { RustBinConfiguration } from '../rustBinConfigSchemas'
import { CARGO_NAME_PATTERN } from '../rustTestConfigSchemas'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import {
  assertSafeRustBinCargoConfig,
  probeRustHostTriple,
} from './checkRustBinCargoConfig'
import { formatRustBinArgsForModal } from './formatRustBinArgsForModal'
import { hashFileSha256 } from './hashFileSha256'
import { isInsideFolder } from './isInsideFolder'
import type { CheckedRustStop } from './planRustTestExecution'
import { resolveOwnedRepositoryFile } from './resolveOwnedRepositoryFile'
import type { RustCommandEnd } from './runRustCommand'
import {
  collectCargoWorkspaceMembers,
  resolveCanonicalWorkspaceManifest,
  resolveRustDeclaredStops,
  runCargoMetadataCommand,
} from './rustCargoShared'
import { type CheckedRustBinCwd, verifyRustBinCwd } from './verifyRustBinCwd'

/** Lines rustup writes while installing a pinned toolchain. */
const RUSTUP_INSTALL_LINE =
  /\b(?:syncing channel|downloading|installing component)\b/i

const cargoBinTargetSchema = z.object({
  name: z.string().min(1),
  kind: z.array(z.string()),
  src_path: z.string().min(1),
  'required-features': z.array(z.string()).optional(),
})

const cargoBinDependencySchema = z.object({
  name: z.string().min(1),
  rename: z.string().min(1).nullable().optional(),
  optional: z.boolean().optional(),
  features: z.array(z.string()).optional(),
})

const cargoBinPackageSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  manifest_path: z.string().min(1),
  features: z.record(z.string(), z.array(z.string())).optional(),
  dependencies: z.array(cargoBinDependencySchema).optional(),
  targets: z.array(cargoBinTargetSchema),
})

const cargoBinMetadataSchema = z.object({
  packages: z.array(cargoBinPackageSchema),
  workspace_members: z.array(z.string()),
  target_directory: z.string().min(1),
  workspace_root: z.string().min(1),
})

/** One resolved `[[bin]]` target inside a workspace member. */
type ResolvedBinTarget = {
  name: string
  srcRealPath: string
  requiredFeatures: string[]
}

/** One resolved Cargo workspace member with its `[[bin]]` targets, dependencies, and feature table. */
type ResolvedBinPackage = {
  id: string
  name: string
  root: string
  manifestPath: string
  features: Record<string, string[]>
  dependencies: ReadonlyArray<z.infer<typeof cargoBinDependencySchema>>
  bins: ResolvedBinTarget[]
}

/** Sealed Cargo binary execution plan ready for learner confirmation, `cargo build --bin`, and `codebook-lldb` launch. */
export type RustBinExecutionPlan = {
  workspace: string
  hostTriple: string
  packageId: string
  packageName: string
  packageRoot: string
  manifestPath: string
  targetDirectory: string
  bin: {
    name: string
    srcRealPath: string
  }
  cwd: CheckedRustBinCwd
  args: readonly string[]
  /** Full redacted modal preview clause verified within `RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS` before confirmation. */
  argsPreview: string
  stops: CheckedRustStop[]
  /** Workspace packages owning the binary or any declared stop, compiled with full unstripped dev debuginfo. */
  debugInfoPackages: string[]
}

/** Injectable dependencies for {@link planRustBinExecution}. */
type PlanRustBinDependencies = {
  spawner?: BuildSpawner
  clock?: BuildClock
  env?: NodeJS.ProcessEnv
  homeDirectory?: string
  hideRoots?: (text: string) => string
}

/** Builds a structured `RUST_BIN_SOURCE_REFUSED` error with `sideEffects: 'none'`. */
function rustBinSourceRefusal(
  reason: string,
  message: string,
  extra?: Record<string, unknown>,
): StudyError {
  return new StudyError(
    'RUST_BIN_SOURCE_REFUSED',
    message,
    message,
    undefined,
    undefined,
    { reason, sideEffects: 'none', ...extra },
  )
}

/** Verifies one stop `.rs` file resolves inside `workspaceRoot` and matches its declared SHA-256 hash. */
async function checkStopSourceFile(
  workspaceRoot: string,
  declaredPath: string,
  expectedHash: string,
  index: number,
): Promise<{ declaredPath: string; realPath: string; hash: string }> {
  const realPath = await resolveOwnedRepositoryFile(workspaceRoot, declaredPath)
  if (!realPath)
    throw rustBinSourceRefusal(
      'stop-file',
      `Stop ${index} source "${declaredPath}" does not resolve inside the opened repository.`,
      { path: declaredPath },
    )
  const actualHash = await hashFileSha256(realPath).catch(() => undefined)
  if (!actualHash)
    throw rustBinSourceRefusal(
      'stop-file',
      `Stop ${index} source "${declaredPath}" could not be read.`,
      { path: declaredPath },
    )
  if (actualHash !== expectedHash)
    throw new StudyError(
      'SOURCE_CHANGED',
      `Stop ${index} source "${declaredPath}" has SHA-256 ${actualHash}, not declared ${expectedHash}.`,
      undefined,
      undefined,
      undefined,
      { path: declaredPath },
    )
  return { declaredPath, realPath, hash: actualHash }
}

/** Refuses two stops declared on the same line of the same canonical `.rs` file. */
function assertOneBinStopPerLine(stops: readonly CheckedRustStop[]): void {
  const seenByLine = new Map<string, CheckedRustStop>()
  for (const stop of stops) {
    const key = `${stop.line}:${stop.realPath}`
    const earlier = seenByLine.get(key)
    if (earlier)
      throw rustBinSourceRefusal(
        'stop-file',
        `Stops ${earlier.index} and ${stop.index} both pause at line ${stop.line} of "${stop.declaredPath}". A line holds one stop: declare the line once and put the inspections of both stops in that stop. Nothing was built or run.`,
        { path: stop.declaredPath, line: stop.line },
      )
    seenByLine.set(key, stop)
  }
}

/** Throws unless `cargo metadata` exited 0 with its process tree gone. */
function assertBinMetadataExited(end: RustCommandEnd): void {
  if (end.ending === 'cancelled')
    throw new StudyError(
      'RUST_BIN_BUILD_FAILED',
      'Rust binary planning was cancelled while reading Cargo metadata.',
      undefined,
      undefined,
      undefined,
      { reason: 'cancelled', cleanupConfirmed: end.treeEnded },
    )
  if (end.ending === 'timeout') {
    const isInstalling = end.stderrTail.some((line) =>
      RUSTUP_INSTALL_LINE.test(line),
    )
    throw new StudyError(
      'RUST_BIN_BUILD_FAILED',
      `cargo metadata did not finish within ${RUST_TEST_METADATA_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s, so nothing was built or run. Ask the learner to run \`cargo metadata\` (or \`rustup show\`) once in the repository's terminal so rustup installs any pinned toolchain, then start the run again.`,
      undefined,
      undefined,
      undefined,
      {
        reason: 'timeout',
        stage: 'metadata',
        cleanupConfirmed: end.treeEnded,
        ...(isInstalling ? { rustupOutput: [...end.stderrTail] } : {}),
      },
    )
  }
  if (end.ending !== 'exited' || end.exit?.code !== 0 || !end.treeEnded)
    throw rustBinSourceRefusal(
      'metadata-failed',
      `cargo metadata failed (${end.ending}${end.stderrTail.length ? `: ${end.stderrTail.at(-1)}` : ''}).`,
      { cleanupConfirmed: end.treeEnded },
    )
}

/** Runs `cargo metadata --no-deps --format-version 1` in `workspaceRoot` and parses its JSON. */
async function readBinCargoMetadata(
  workspaceRoot: string,
  cargoExecutable: string,
  signal: AbortSignal,
  deps: PlanRustBinDependencies,
): Promise<z.infer<typeof cargoBinMetadataSchema>> {
  const { end, stdoutLines } = await runCargoMetadataCommand(
    workspaceRoot,
    cargoExecutable,
    signal,
    deps,
  )
  assertBinMetadataExited(end)
  let rawJson: unknown
  try {
    rawJson = JSON.parse(stdoutLines.join('\n'))
  } catch {
    throw rustBinSourceRefusal(
      'metadata-failed',
      'cargo metadata returned unreadable JSON.',
    )
  }
  const parsed = cargoBinMetadataSchema.safeParse(rawJson)
  if (!parsed.success)
    throw rustBinSourceRefusal(
      'metadata-failed',
      'cargo metadata output did not match the expected workspace shape.',
    )
  return parsed.data
}

/** Resolves one `[[bin]]` target whose root file stays inside `workspaceRoot`. */
async function resolveBinTarget(
  target: z.infer<typeof cargoBinTargetSchema>,
  workspaceRoot: string,
): Promise<ResolvedBinTarget | undefined> {
  if (!target.kind.includes('bin') || !CARGO_NAME_PATTERN.test(target.name))
    return undefined
  const srcRealPath = await realpath(target.src_path).catch(() => undefined)
  if (!srcRealPath || !isInsideFolder(workspaceRoot, srcRealPath))
    return undefined
  return {
    name: target.name,
    srcRealPath,
    requiredFeatures: target['required-features'] ?? [],
  }
}

/** Canonicalizes one workspace member and its `[[bin]]` targets inside `workspaceRoot`. */
async function resolveBinMember(
  pkg: z.infer<typeof cargoBinPackageSchema>,
  workspaceRoot: string,
): Promise<ResolvedBinPackage | undefined> {
  const manifestReal = await resolveCanonicalWorkspaceManifest(
    pkg.name,
    pkg.manifest_path,
    workspaceRoot,
  )
  if (!manifestReal) return undefined
  const bins: ResolvedBinTarget[] = []
  for (const target of pkg.targets) {
    const resolved = await resolveBinTarget(target, workspaceRoot)
    if (resolved) bins.push(resolved)
  }
  return {
    id: pkg.id,
    name: pkg.name,
    root: dirname(manifestReal),
    manifestPath: manifestReal,
    features: pkg.features ?? {},
    dependencies: pkg.dependencies ?? [],
    bins,
  }
}

/** Collects workspace member packages and canonical target directory from `cargo metadata`. */
async function readWorkspaceBinPackages(
  workspaceRoot: string,
  cargoExecutable: string,
  signal: AbortSignal,
  deps: PlanRustBinDependencies,
): Promise<{ packages: ResolvedBinPackage[]; targetDirectory: string }> {
  const metadata = await readBinCargoMetadata(
    workspaceRoot,
    cargoExecutable,
    signal,
    deps,
  )
  return collectCargoWorkspaceMembers(metadata, workspaceRoot, resolveBinMember)
}

/** Computes the set of feature names enabled transitively by `[features] default` in one package (including `'default'` itself when declared). */
function defaultEnabledFeatures(
  features: Readonly<Record<string, readonly string[]>>,
): Set<string> {
  const enabled = new Set<string>()
  if (!Object.prototype.hasOwnProperty.call(features, 'default')) return enabled
  const queue: string[] = ['default']
  while (queue.length > 0) {
    const entry = queue.pop()
    if (!entry || enabled.has(entry)) continue
    enabled.add(entry)
    // Only local feature names expand recursively; `dep:foo` or `crate/feat` stay leaf tokens.
    const children = features[entry]
    if (children) {
      for (const child of children) if (!enabled.has(child)) queue.push(child)
    }
  }
  return enabled
}

/** Collects non-optional dependency names and any explicit `dep/feat` entries declared on non-optional dependencies in `Cargo.toml`. */
function collectNonOptionalDependencyFeatures(
  dependencies: ResolvedBinPackage['dependencies'],
): { nonOptionalDeps: Set<string>; depFeatures: Set<string> } {
  const nonOptionalDeps = new Set<string>()
  const depFeatures = new Set<string>()
  for (const dep of dependencies) {
    if (dep.optional) continue
    const depKey = dep.rename ?? dep.name
    nonOptionalDeps.add(depKey)
    for (const feat of dep.features ?? []) depFeatures.add(`${depKey}/${feat}`)
  }
  return { nonOptionalDeps, depFeatures }
}

/** Checks whether an optional dependency `depKey` is activated by default features directly, via `dep:<depKey>`, or via a strong `<depKey>/<feature>` entry. */
function isDependencyActivatedByDefault(
  depKey: string,
  enabled: ReadonlySet<string>,
): boolean {
  if (enabled.has(depKey) || enabled.has(`dep:${depKey}`)) return true
  const strongPrefix = `${depKey}/`
  for (const entry of enabled) if (entry.startsWith(strongPrefix)) return true
  return false
}

/** Checks whether one `required-features` entry is decidably absent under default features (deferring non-optional or default-activated `dep/feat` expressions that `--no-deps` cannot resolve to Cargo). */
function isRequiredFeatureMissing(
  feature: string,
  enabled: ReadonlySet<string>,
  nonOptionalDeps: ReadonlySet<string>,
  depFeatures: ReadonlySet<string>,
): boolean {
  if (enabled.has(feature) || depFeatures.has(feature)) return false
  const slashIndex = feature.indexOf('/')
  if (slashIndex <= 0) return true
  const rawDep = feature.slice(0, slashIndex)
  const depKey = rawDep.endsWith('?') ? rawDep.slice(0, -1) : rawDep
  const normalized = `${depKey}/${feature.slice(slashIndex + 1)}`
  if (enabled.has(normalized) || depFeatures.has(normalized)) return false
  // Non-optional or default-activated dependencies (including `dep:<key>` or strong `<key>/<feat>`) may satisfy `dep/feat` via their own default features or workspace unification, which `--no-deps` does not resolve: defer to Cargo rather than falsely refusing.
  if (
    nonOptionalDeps.has(depKey) ||
    isDependencyActivatedByDefault(depKey, enabled)
  )
    return false
  return true
}

/** Refuses a binary target whose `required-features` are decidably not enabled by the package's default features. */
function assertRequiredFeaturesSatisfied(
  pkg: ResolvedBinPackage,
  bin: ResolvedBinTarget,
): void {
  if (bin.requiredFeatures.length === 0) return
  const enabled = defaultEnabledFeatures(pkg.features)
  const { nonOptionalDeps, depFeatures } = collectNonOptionalDependencyFeatures(
    pkg.dependencies,
  )
  const missingFeatures = bin.requiredFeatures.filter((feature) =>
    isRequiredFeatureMissing(feature, enabled, nonOptionalDeps, depFeatures),
  )
  if (missingFeatures.length === 0) return
  throw rustBinSourceRefusal(
    'required-features',
    `Binary target "${bin.name}" of package "${pkg.name}" requires Cargo features (${missingFeatures.join(', ')}) not enabled by default; this version of Codebook builds with default features only. Nothing was built or run.`,
    {
      package: pkg.name,
      bin: bin.name,
      requiredFeatures: bin.requiredFeatures,
      missingFeatures,
    },
  )
}

/** Formats candidate `{ package, bin, requiredFeatures? }` entries for ambiguity/not-found refusals. */
function formatBinCandidates(
  entries: ReadonlyArray<{ pkg: ResolvedBinPackage; bin: ResolvedBinTarget }>,
) {
  return entries
    .slice(0, RUST_TEST_MAX_AVAILABLE_PACKAGES)
    .map(({ pkg, bin }) => ({
      package: pkg.name,
      bin: bin.name,
      ...(bin.requiredFeatures.length > 0
        ? { requiredFeatures: bin.requiredFeatures }
        : {}),
    }))
}

/** Selects the `(package, bin)` target from an explicit `package` declaration. */
function selectFromDeclaredPackage(
  packages: readonly ResolvedBinPackage[],
  declaredPackage: string,
  declaredBin: string | undefined,
): { pkg: ResolvedBinPackage; bin: ResolvedBinTarget } {
  const pkg = packages.find((candidate) => candidate.name === declaredPackage)
  if (!pkg)
    throw rustBinSourceRefusal(
      'package-not-found',
      `Cargo workspace has no member package named "${declaredPackage}".`,
      {
        package: declaredPackage,
        availablePackages: packages
          .map((item) => item.name)
          .slice(0, RUST_TEST_MAX_AVAILABLE_PACKAGES),
      },
    )
  if (declaredBin !== undefined) {
    const matched = pkg.bins.find((candidate) => candidate.name === declaredBin)
    if (!matched)
      throw rustBinSourceRefusal(
        'bin-not-found',
        `Package "${pkg.name}" has no binary target named "${declaredBin}".`,
        {
          package: pkg.name,
          bin: declaredBin,
          candidates: formatBinCandidates(
            pkg.bins.map((bin) => ({ pkg, bin })),
          ),
        },
      )
    return { pkg, bin: matched }
  }
  if (pkg.bins.length === 1 && pkg.bins[0]) return { pkg, bin: pkg.bins[0] }
  if (pkg.bins.length === 0)
    throw rustBinSourceRefusal(
      'bin-not-found',
      `Package "${pkg.name}" declares no binary targets.`,
      { package: pkg.name, candidates: [] },
    )
  throw rustBinSourceRefusal(
    'bin-ambiguous',
    `Package "${pkg.name}" declares multiple binary targets; declare \`bin\` explicitly.`,
    {
      package: pkg.name,
      candidates: formatBinCandidates(pkg.bins.map((bin) => ({ pkg, bin }))),
    },
  )
}

/** Selects the exact `(package, bin)` target when `package` is omitted. */
function selectAcrossWorkspace(
  packages: readonly ResolvedBinPackage[],
  declaredBin: string | undefined,
): { pkg: ResolvedBinPackage; bin: ResolvedBinTarget } {
  const allBins = packages.flatMap((pkg) =>
    pkg.bins.map((bin) => ({ pkg, bin })),
  )
  const matching =
    declaredBin !== undefined
      ? allBins.filter(({ bin }) => bin.name === declaredBin)
      : allBins
  if (matching.length === 1 && matching[0]) return matching[0]
  if (matching.length === 0)
    throw rustBinSourceRefusal(
      'bin-not-found',
      declaredBin
        ? `No workspace package declares a binary target named "${declaredBin}".`
        : 'Cargo workspace declares no binary targets.',
      {
        ...(declaredBin ? { bin: declaredBin } : {}),
        candidates: formatBinCandidates(allBins),
      },
    )
  throw rustBinSourceRefusal(
    'bin-ambiguous',
    declaredBin
      ? `Multiple workspace packages declare a binary target named "${declaredBin}"; declare \`package\` explicitly.`
      : 'Cargo workspace declares multiple binary targets; declare `package` and `bin` explicitly.',
    { candidates: formatBinCandidates(matching) },
  )
}

/** Finds the deepest workspace member folder containing `fileRealPath`. */
function owningBinWorkspacePackage(
  packages: readonly ResolvedBinPackage[],
  fileRealPath: string,
): ResolvedBinPackage | undefined {
  return packages
    .filter((pkg) => isInsideFolder(pkg.root, fileRealPath))
    .toSorted((first, second) => second.root.length - first.root.length)[0]
}

/**
 * Resolves a validated `rust-bin` configuration against the trusted Cargo workspace BEFORE asking the learner to confirm or building anything.
 *
 * Why it exists: verifies working directory containment and identity, `.rs` stop hashes, single-stop-per-line rule, host target triple, safe Cargo config (no custom runner or cross-target `build.target`), exact `(package, bin)` resolution, and `required-features` with zero build or binary execution side effects.
 * Called by {@link OwnedRustBinRun} during preparation before the learner confirmation dialog.
 *
 * @param workspace - Opened repository root.
 * @param toolchain - Verified `cargo` and `rustc` executables.
 * @param configuration - Strictly parsed `rust-bin` configuration.
 * @param signal - Cancellation signal.
 * @param deps - Injectable spawner/clock/env/home for tests.
 * @returns Sealed {@link RustBinExecutionPlan}.
 * @example
 * const plan = await planRustBinExecution('/repo', { cargo, rustc }, config, signal)
 */
export async function planRustBinExecution(
  workspace: string,
  toolchain: { cargo: string; rustc: string },
  configuration: RustBinConfiguration,
  signal: AbortSignal,
  deps: PlanRustBinDependencies = {},
): Promise<RustBinExecutionPlan> {
  signal.throwIfAborted()
  const workspaceRoot = await realpath(workspace)
  // Verify the confirmation modal can render every redacted argument in full before probing Cargo or showing the dialog.
  const argsPreview = formatRustBinArgsForModal(
    configuration.args,
    deps.hideRoots ?? ((text: string) => text),
  )
  const cwd = await verifyRustBinCwd(workspaceRoot, configuration.cwd)
  const declaredStops = [
    { ...configuration.source, inspections: configuration.inspections },
    ...(configuration.additionalStops ?? []),
  ]
  const stops = await resolveRustDeclaredStops(
    workspaceRoot,
    declaredStops,
    signal,
    checkStopSourceFile,
  )
  assertOneBinStopPerLine(stops)
  const hostTriple = await probeRustHostTriple(
    toolchain.rustc,
    workspaceRoot,
    signal,
    deps,
  )
  await assertSafeRustBinCargoConfig(workspaceRoot, hostTriple, deps)
  const { packages, targetDirectory } = await readWorkspaceBinPackages(
    workspaceRoot,
    toolchain.cargo,
    signal,
    deps,
  )
  const selected =
    configuration.package !== undefined
      ? selectFromDeclaredPackage(
          packages,
          configuration.package,
          configuration.bin,
        )
      : selectAcrossWorkspace(packages, configuration.bin)
  assertRequiredFeaturesSatisfied(selected.pkg, selected.bin)
  const debugInfoPackages = new Set([selected.pkg.name])
  for (const stop of stops) {
    const owner = owningBinWorkspacePackage(packages, stop.realPath)
    if (!owner)
      throw rustBinSourceRefusal(
        'outside-package',
        `Stop ${stop.index} source "${stop.declaredPath}" does not belong to any Cargo workspace member.`,
        { path: stop.declaredPath },
      )
    debugInfoPackages.add(owner.name)
  }
  return {
    workspace: workspaceRoot,
    hostTriple,
    packageId: selected.pkg.id,
    packageName: selected.pkg.name,
    packageRoot: selected.pkg.root,
    manifestPath: selected.pkg.manifestPath,
    targetDirectory,
    bin: {
      name: selected.bin.name,
      srcRealPath: selected.bin.srcRealPath,
    },
    cwd,
    args: [...configuration.args],
    argsPreview,
    stops,
    debugInfoPackages: [...debugInfoPackages],
  }
}
