import { realpath } from 'node:fs/promises'
import { join } from 'node:path'

import { z } from 'zod'

import { RUST_TEST_MAX_AVAILABLE_PACKAGES } from '../constants'
import { StudyError } from '../errors'
import {
  CARGO_BIN_NAME_PATTERN,
  type RustBinConfiguration,
} from '../rustBinConfigSchemas'
import {
  type CargoFeatureSelection,
  pickCargoFeatures,
} from '../rustCargoOptionSchemas'

import {
  assertSafeRustBinCargoConfig,
  probeRustHostTriple,
} from './checkRustBinCargoConfig'
import { isRustupInstalling } from './firstRustCommandLimits'
import { formatRustBinArgsForModal } from './formatRustBinArgsForModal'
import { hashFileSha256 } from './hashFileSha256'
import { isInsideFolder } from './isInsideFolder'
import {
  type CargoFeatureTable,
  missingCargoFeatures,
} from './missingCargoFeatures'
import type { CheckedRustStop } from './planRustTestExecution'
import { resolveCargoFolder } from './resolveCargoFolder'
import { resolveOwnedRepositoryFile } from './resolveOwnedRepositoryFile'
import type { RustCommandEnd } from './runRustCommand'
import {
  type CargoCommandDependencies,
  cargoMetadataSchemaOf,
  collectCargoWorkspaceMembers,
  resolvePackageFolder,
  metadataTimeoutSentence,
  resolveRustDeclaredStops,
  runCargoMetadataCommand,
} from './rustCargoShared'
import {
  cargoFolderAdvice,
  findRustStopOwners,
  ownerOfRustFile,
  type RustCargoWorkspace,
  type RustPackageFolder,
  type RustStopDependency,
  suggestCargoFolder,
} from './rustFileOwners'
import { sealCargoFolder, type SealedCargoFolder } from './sealCargoFolder'
import { type CheckedRustBinCwd, verifyRustBinCwd } from './verifyRustBinCwd'

const cargoBinTargetSchema = z.object({
  name: z.string().min(1),
  kind: z.array(z.string()),
  crate_types: z.array(z.string()).optional(),
  src_path: z.string().min(1),
  'required-features': z.array(z.string()).optional(),
})

const cargoBinMetadataSchema = cargoMetadataSchemaOf(cargoBinTargetSchema)

/** One package of the answer. */
type CargoBinPackage = z.infer<
  typeof cargoBinMetadataSchema
>['packages'][number]

/** What a run executes: a `[[bin]]` target, or an example, which Cargo names in a space of its own. */
type RustProgramKind = 'bin' | 'example'

/** One resolved `[[bin]]` or example target inside a workspace member. */
type ResolvedBinTarget = {
  kind: RustProgramKind
  name: string
  srcRealPath: string
  requiredFeatures: string[]
}

/** One resolved Cargo workspace member with the programs it builds. */
type ResolvedBinPackage = RustPackageFolder & {
  id: string
  /** Its `Cargo.toml` as Cargo names it. */
  manifestPath: string
  featureTable: CargoFeatureTable
  bins: ResolvedBinTarget[]
  examples: ResolvedBinTarget[]
}

/** Sealed Cargo binary execution plan ready for learner confirmation, `cargo build --bin`, and `codebook-lldb` launch. */
export type RustBinExecutionPlan = {
  workspace: string
  /** The canonical folder every Cargo and rustc command of the run works in: the repository root, or the declared `cargoFolder`. */
  cargoRoot: string
  /** The features the declaration asks for; empty without one. */
  cargoFeatures: CargoFeatureSelection
  /** That folder and its manifests as they were when the learner was asked. */
  cargoFolderSeal: SealedCargoFolder
  hostTriple: string
  packageId: string
  packageName: string
  packageRoot: string
  /** The package's `Cargo.toml` as Cargo names it. */
  manifestPath: string
  targetDirectory: string
  bin: {
    kind: RustProgramKind
    name: string
    srcRealPath: string
  }
  cwd: CheckedRustBinCwd
  args: readonly string[]
  /** Full redacted modal preview clause verified within `RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS` before confirmation. */
  argsPreview: string
  stops: CheckedRustStop[]
  /** Packages owning the binary or any declared stop, compiled with full unstripped dev debuginfo. */
  debugInfoPackages: string[]
  /** The packages outside the workspace that hold stops, compiled without optimization too, as a member is; the build tells whether the program compiles them at all. */
  stopDependencies: RustStopDependency[]
}

/** Injectable dependencies for {@link planRustBinExecution}. */
type PlanRustBinDependencies = CargoCommandDependencies & {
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

/** Words a `cargo metadata` call that ran out of time, mostly because rustup installs the toolchain the repository pins during it. */
function binMetadataTimeout(end: RustCommandEnd): StudyError {
  const isInstalling = isRustupInstalling(end.stderrTail)
  return new StudyError(
    'RUST_BIN_BUILD_FAILED',
    `${metadataTimeoutSentence(isInstalling)} Ask the learner to run \`cargo metadata\` (or \`rustup show\`) once in the repository's terminal so rustup installs any pinned toolchain, then start the run again.`,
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
  if (end.ending === 'timeout' || end.ending === 'silent')
    throw binMetadataTimeout(end)
  if (end.ending !== 'exited' || end.exit?.code !== 0 || !end.treeEnded)
    throw rustBinSourceRefusal(
      'metadata-failed',
      `cargo metadata failed (${end.ending}${end.stderrTail.length ? `: ${end.stderrTail.at(-1)}` : ''}).`,
      { cleanupConfirmed: end.treeEnded },
    )
}

/** Runs `cargo metadata --no-deps --format-version 1` in `cargoRoot` and parses its JSON. */
async function readBinCargoMetadata(
  cargoRoot: string,
  cargoExecutable: string,
  signal: AbortSignal,
  deps: PlanRustBinDependencies,
): Promise<z.infer<typeof cargoBinMetadataSchema>> {
  const { end, stdoutLines } = await runCargoMetadataCommand(
    cargoRoot,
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

/** Says which kind of program a target is; an example built as a library (`crate-type`) is none. */
function programKindOf(
  target: z.infer<typeof cargoBinTargetSchema>,
): RustProgramKind | undefined {
  if (target.kind.includes('bin')) return 'bin'
  const isProgram = target.crate_types?.includes('bin') ?? true
  return target.kind.includes('example') && isProgram ? 'example' : undefined
}

/** Resolves one program whose root file stays inside `workspaceRoot`. */
async function resolveBinTarget(
  target: z.infer<typeof cargoBinTargetSchema>,
  workspaceRoot: string,
): Promise<ResolvedBinTarget | undefined> {
  const kind = programKindOf(target)
  if (!kind || !CARGO_BIN_NAME_PATTERN.test(target.name)) return undefined
  const srcRealPath = await realpath(target.src_path).catch(() => undefined)
  if (!srcRealPath || !isInsideFolder(workspaceRoot, srcRealPath))
    return undefined
  return {
    kind,
    name: target.name,
    srcRealPath,
    requiredFeatures: target['required-features'] ?? [],
  }
}

/** Canonicalizes one workspace member and its programs inside `workspaceRoot`. */
async function resolveBinMember(
  pkg: CargoBinPackage,
  workspaceRoot: string,
): Promise<ResolvedBinPackage | undefined> {
  const place = await resolvePackageFolder(
    pkg.name,
    pkg.manifest_path,
    workspaceRoot,
  )
  if (!place) return undefined
  const programs: ResolvedBinTarget[] = []
  for (const target of pkg.targets) {
    const resolved = await resolveBinTarget(target, workspaceRoot)
    if (resolved) programs.push(resolved)
  }
  return {
    id: pkg.id,
    name: pkg.name,
    ...place,
    featureTable: pkg,
    bins: programs.filter(({ kind }) => kind === 'bin'),
    examples: programs.filter(({ kind }) => kind === 'example'),
  }
}

/** Collects workspace member packages, the canonical target directory and the workspace's root from `cargo metadata`. */
async function readWorkspaceBinPackages(
  workspaceRoot: string,
  cargoRoot: string,
  cargoExecutable: string,
  signal: AbortSignal,
  deps: PlanRustBinDependencies,
): Promise<{
  packages: ResolvedBinPackage[]
  targetDirectory: string
  cargoWorkspaceRoot: string
}> {
  const metadata = await readBinCargoMetadata(
    cargoRoot,
    cargoExecutable,
    signal,
    deps,
  )
  const members = await collectCargoWorkspaceMembers(
    metadata,
    workspaceRoot,
    resolveBinMember,
  )
  return { ...members, cargoWorkspaceRoot: metadata.workspace_root }
}

/** How the declaration names the program, and the words of each kind. */
type ProgramChoice = {
  kind: RustProgramKind
  /** The declared `bin` or `example`. */
  name: string | undefined
}

/** One package with one of its programs. */
type PackagedProgram = { pkg: ResolvedBinPackage; bin: ResolvedBinTarget }

/** What a sentence calls each kind of program. */
const PROGRAM_NOUNS: Record<RustProgramKind, string> = {
  bin: 'binary',
  example: 'example',
}

/** Names a kind of program with its article. @example articledNoun('example') // => 'an example' */
function articledNoun(kind: RustProgramKind): string {
  return `${kind === 'bin' ? 'a' : 'an'} ${PROGRAM_NOUNS[kind]}`
}

/** The programs of one package that a declaration of this kind can mean. */
function programsOf(
  pkg: ResolvedBinPackage,
  kind: RustProgramKind,
): PackagedProgram[] {
  const programs = kind === 'bin' ? pkg.bins : pkg.examples
  return programs.map((bin) => ({ pkg, bin }))
}

/** Formats candidate `{ package, bin or example, requiredFeatures? }` entries for ambiguity/not-found refusals, by the names a declaration takes. */
function formatBinCandidates(entries: readonly PackagedProgram[]) {
  return entries
    .slice(0, RUST_TEST_MAX_AVAILABLE_PACKAGES)
    .map(({ pkg, bin }) => ({
      package: pkg.name,
      [bin.kind]: bin.name,
      ...(bin.requiredFeatures.length > 0
        ? { requiredFeatures: bin.requiredFeatures }
        : {}),
    }))
}

/** Lists what can be declared where the declared program does not exist: the programs of its kind, or, where there are no binaries at all, the examples. */
function programCandidates(
  packages: readonly ResolvedBinPackage[],
  kind: RustProgramKind,
) {
  const own = packages.flatMap((pkg) => programsOf(pkg, kind))
  return formatBinCandidates(
    own.length > 0 || kind === 'example'
      ? own
      : packages.flatMap((pkg) => programsOf(pkg, 'example')),
  )
}

/** Selects the program from an explicit `package` declaration. */
function selectFromDeclaredPackage(
  pkg: ResolvedBinPackage,
  { kind, name }: ProgramChoice,
): PackagedProgram {
  const programs = programsOf(pkg, kind)
  const noun = PROGRAM_NOUNS[kind]
  if (name !== undefined) {
    const matched = programs.find(({ bin }) => bin.name === name)
    if (matched) return matched
    throw rustBinSourceRefusal(
      'bin-not-found',
      `Package "${pkg.name}" has no ${noun} target named "${name}".`,
      {
        package: pkg.name,
        [kind]: name,
        candidates: programCandidates([pkg], kind),
      },
    )
  }
  if (programs.length === 1 && programs[0]) return programs[0]
  if (programs.length === 0)
    throw rustBinSourceRefusal(
      'bin-not-found',
      `Package "${pkg.name}" declares no binary targets.${examplesAdvice([pkg])}`,
      { package: pkg.name, candidates: programCandidates([pkg], kind) },
    )
  throw rustBinSourceRefusal(
    'bin-ambiguous',
    `Package "${pkg.name}" declares multiple binary targets; declare \`bin\` explicitly.`,
    { package: pkg.name, candidates: formatBinCandidates(programs) },
  )
}

/** Points to the examples where a declaration without `bin` found no binary; an example is never taken by itself. */
function examplesAdvice(packages: readonly ResolvedBinPackage[]): string {
  return packages.some(({ examples }) => examples.length > 0)
    ? ' Declare `example` to run one of its examples.'
    : ''
}

/** Refuses a program no package of the workspace has, with what could be declared instead. */
function programNotFound(
  packages: readonly ResolvedBinPackage[],
  { kind, name }: ProgramChoice,
  other: OtherWorkspace,
): StudyError {
  const candidates = programCandidates(packages, kind)
  if (name === undefined)
    return rustBinSourceRefusal(
      'bin-not-found',
      `Cargo workspace declares no binary targets.${examplesAdvice(packages)}${other.advice}`,
      { candidates, ...other.details },
    )
  return rustBinSourceRefusal(
    'bin-not-found',
    `No workspace package declares ${articledNoun(kind)} target named "${name}".${other.advice}`,
    { [kind]: name, candidates, ...other.details },
  )
}

/** Selects the exact program when `package` is omitted. */
function selectAcrossWorkspace(
  packages: readonly ResolvedBinPackage[],
  choice: ProgramChoice,
  other: OtherWorkspace,
): PackagedProgram {
  const { kind, name } = choice
  const programs = packages.flatMap((pkg) => programsOf(pkg, kind))
  const matching =
    name === undefined
      ? programs
      : programs.filter(({ bin }) => bin.name === name)
  if (matching.length === 1 && matching[0]) return matching[0]
  if (matching.length === 0) throw programNotFound(packages, choice, other)
  throw rustBinSourceRefusal(
    'bin-ambiguous',
    name === undefined
      ? 'Cargo workspace declares multiple binary targets; declare `package` and `bin` explicitly.'
      : `Multiple workspace packages declare ${articledNoun(kind)} target named "${name}"; declare \`package\` explicitly.`,
    { candidates: formatBinCandidates(matching) },
  )
}

/** What a refusal adds when the first stop stands in another Cargo workspace of the repository. */
type OtherWorkspace = { advice: string; details: { cargoFolder?: string } }

/** Finds the `cargoFolder` to declare when no member of the run's workspace holds the first stop: the package or program the declaration names is then most likely there. */
async function otherWorkspaceOf(
  cargoWorkspace: RustCargoWorkspace,
  firstStop: CheckedRustStop | undefined,
): Promise<OtherWorkspace> {
  if (!firstStop) return { advice: '', details: {} }
  const { workspaceRoot, members } = cargoWorkspace
  const cargoFolder = (await ownerOfRustFile(
    workspaceRoot,
    members,
    firstStop.realPath,
  ))
    ? undefined
    : await suggestCargoFolder(cargoWorkspace, firstStop.realPath)
  return cargoFolder === undefined
    ? { advice: '', details: {} }
    : {
        advice: ` The first stop stands elsewhere.${cargoFolderAdvice(cargoFolder)}`,
        details: { cargoFolder },
      }
}

/** Selects the package and program a declaration means, without a guess. */
function selectProgram(
  packages: readonly ResolvedBinPackage[],
  configuration: RustBinConfiguration,
  other: OtherWorkspace,
): PackagedProgram {
  const choice: ProgramChoice =
    configuration.example === undefined
      ? { kind: 'bin', name: configuration.bin }
      : { kind: 'example', name: configuration.example }
  if (configuration.package === undefined)
    return selectAcrossWorkspace(packages, choice, other)
  const pkg = packages.find(({ name }) => name === configuration.package)
  if (!pkg)
    throw rustBinSourceRefusal(
      'package-not-found',
      `Cargo workspace has no member package named "${configuration.package}".${other.advice}`,
      {
        package: configuration.package,
        availablePackages: packages
          .map((item) => item.name)
          .slice(0, RUST_TEST_MAX_AVAILABLE_PACKAGES),
        ...other.details,
      },
    )
  return selectFromDeclaredPackage(pkg, choice)
}

/** Refuses a program whose `required-features` are certainly off, before the learner is asked to agree to a build Cargo would refuse. */
function assertRequiredFeatures(
  { pkg, bin }: PackagedProgram,
  selection: CargoFeatureSelection,
): void {
  const missing = missingCargoFeatures(
    pkg.featureTable,
    bin.requiredFeatures,
    selection,
  )
  if (missing.length === 0) return
  const features = [
    ...new Set([...(selection.features ?? []), ...bin.requiredFeatures]),
  ]
  throw rustBinSourceRefusal(
    'required-features',
    `The ${PROGRAM_NOUNS[bin.kind]} "${bin.name}" of package "${pkg.name}" requires Cargo features that are off: ${missing.join(', ')}. Declare features: ${JSON.stringify(features)}. Nothing was built or run.`,
    { package: pkg.name, [bin.kind]: bin.name, features },
  )
}

/**
 * Resolves a validated `rust-bin` configuration against the trusted Cargo workspace BEFORE asking the learner to confirm or building anything.
 *
 * Why it exists: verifies working directory containment and identity, `.rs` stop hashes, single-stop-per-line rule, the folder Cargo runs in, host target triple, safe Cargo config (no custom runner or cross-target `build.target`), exact resolution of the package and its binary or example, the features that program requires, and the package that holds each stop. Of the project's files it reads manifests and Cargo configuration, and the only Cargo command is `cargo metadata --no-deps`, so nothing of the project is executed.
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
  const cargoRoot = await resolveCargoFolder(
    workspaceRoot,
    configuration.cargoFolder,
    rustBinSourceRefusal,
  )
  const hostTriple = await probeRustHostTriple(
    toolchain.rustc,
    cargoRoot,
    signal,
    deps,
  )
  await assertSafeRustBinCargoConfig(cargoRoot, hostTriple, deps)
  const { packages, targetDirectory, cargoWorkspaceRoot } =
    await readWorkspaceBinPackages(
      workspaceRoot,
      cargoRoot,
      toolchain.cargo,
      signal,
      deps,
    )
  const cargoWorkspace: RustCargoWorkspace = {
    workspaceRoot,
    cargoRoot,
    members: packages,
    cargoExecutable: toolchain.cargo,
    signal,
    deps,
    refuse: rustBinSourceRefusal,
  }
  const selected = selectProgram(
    packages,
    configuration,
    await otherWorkspaceOf(cargoWorkspace, stops[0]),
  )
  assertRequiredFeatures(selected, configuration)
  const { kind, name, srcRealPath } = selected.bin
  const owners = await findRustStopOwners(
    cargoWorkspace,
    selected.pkg.name,
    stops,
  )
  return {
    workspace: workspaceRoot,
    cargoRoot,
    cargoFeatures: pickCargoFeatures(configuration),
    cargoFolderSeal: await sealCargoFolder({
      repositoryRoot: workspaceRoot,
      refuse: rustBinSourceRefusal,
      declaredFolder: configuration.cargoFolder ?? '.',
      cargoRoot,
      cargoWorkspaceRoot,
      packageManifests: [
        selected.pkg.manifestPath,
        ...owners.stopDependencies.map(({ root }) => join(root, 'Cargo.toml')),
      ],
    }),
    hostTriple,
    packageId: selected.pkg.id,
    packageName: selected.pkg.name,
    packageRoot: selected.pkg.root,
    manifestPath: selected.pkg.manifestPath,
    targetDirectory,
    bin: { kind, name, srcRealPath },
    cwd,
    args: [...configuration.args],
    argsPreview,
    stops,
    ...owners,
  }
}
