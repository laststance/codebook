import { realpath } from 'node:fs/promises'
import { dirname } from 'node:path'

import { z } from 'zod'

import {
  MILLISECONDS_PER_SECOND,
  RUST_BUILD_SILENCE_TIMEOUT_MS,
  RUST_BUILD_TIMEOUT_MS,
  RUST_CARGO_PROGRESS_ARGUMENTS,
  RUST_TEST_BUILD_FAILURE_STDERR_LINES,
  RUST_TEST_CARGO_JSON_MAX_LINE_BYTES,
  RUST_TEST_CARGO_JSON_MAX_STDOUT_BYTES,
  RUST_TEST_METADATA_MAX_BYTES,
  RUST_TEST_METADATA_TIMEOUT_MS,
} from '../constants'
import type { OneBasedColumn, OneBasedLine } from '../domainTypes'
import type { StudyError } from '../errors'
import type { CargoFeatureSelection } from '../rustCargoOptionSchemas'
import {
  CARGO_NAME_PATTERN,
  type RustTestConfiguration,
} from '../rustTestConfigSchemas'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import { buildRustEnvironment } from './buildRustEnvironment'
import {
  type CargoBuildListener,
  createCargoBuildReader,
} from './createCargoBuildReader'
import { cutTextToLength } from './cutTextToLength'
import { firstRustCommandLimits } from './firstRustCommandLimits'
import { isInsideFolder } from './isInsideFolder'
import type { CheckedRustStop } from './planRustTestExecution'
import { redactSecretText } from './redactSecretText'
import { repositoryPosixPath } from './repositoryPosixPath'
import { runRustCommand, type RustCommandEnd } from './runRustCommand'
import { stripTerminalControls } from './stripTerminalControls'

/** Cargo `--message-format=json` `compiler-artifact` line shape shared by `rust-test` and `rust-bin` builders. */
const cargoCompilerArtifactSchema = z.object({
  reason: z.literal('compiler-artifact'),
  package_id: z.string(),
  manifest_path: z.string(),
  target: z.object({
    kind: z.array(z.string()),
    name: z.string(),
    src_path: z.string(),
  }),
  profile: z.object({
    test: z.boolean(),
  }),
  executable: z.string().nullable().optional(),
})

/**
 * The schema of a `cargo metadata` answer whose packages have the targets one planner reads.
 * Called by {@link planRustTestExecution} and {@link planRustBinExecution}.
 * @param targetSchema - One target of a package.
 * @returns The schema: every member with its targets, and the workspace's root and target directory.
 * @example cargoMetadataSchemaOf(cargoTargetSchema).parse(JSON.parse(stdout)).workspace_root // => '/repo'
 */
export function cargoMetadataSchemaOf<Target extends z.ZodType>(
  targetSchema: Target,
) {
  return z.object({
    packages: z.array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        manifest_path: z.string().min(1),
        targets: z.array(targetSchema),
        features: z.record(z.string(), z.array(z.string())).optional(),
        dependencies: z
          .array(
            z.object({
              kind: z.string().nullable().optional(),
              path: z.string().nullable().optional(),
            }),
          )
          .optional(),
      }),
    ),
    workspace_members: z.array(z.string()),
    target_directory: z.string().min(1),
    workspace_root: z.string().min(1),
  })
}

/** Validated Cargo `compiler-artifact` JSON entry. */
type CargoCompilerArtifact = z.infer<typeof cargoCompilerArtifactSchema>

/** Declared stop input before workspace verification. */
type DeclaredRustStop = {
  path: string
  hash: string
  line: OneBasedLine
  column: OneBasedColumn
  inspections: RustTestConfiguration['inspections']
}

/** Words one planner's refusal: its reason word, its sentence and more details; nothing was built or run. */
export type RustRefusal = (
  reason: string,
  message: string,
  extra?: Record<string, unknown>,
) => StudyError

/** Injectable dependencies for {@link runCargoMetadataCommand} and {@link runCargoArtifactBuild}. */
export type CargoCommandDependencies = {
  spawner?: BuildSpawner
  clock?: BuildClock
  env?: NodeJS.ProcessEnv
  /** Hears Cargo while it builds, and rustup while it installs the toolchain the repository pins. */
  onBuild?: CargoBuildListener
}

/** The kinds of targets whose code runs in the compiler, never in the program that is built. */
const COMPILER_SIDE_KINDS: ReadonlySet<string> = new Set([
  'custom-build',
  'proc-macro',
])

/** Cargo's refusal of a target whose `required-features` are off, which it gives before it compiles anything; it lists all of them. */
const REQUIRED_FEATURES_LINE =
  /^error: target `[^`]+` in package `[^`]+` requires the features: (.+)$/

/** Maximum characters retained per rendered Cargo compiler diagnostic line. */
const COMPILER_ERROR_LINE_MAX_CHARS = 240

/** Maximum lines kept from each rendered `compiler-message` diagnostic (headline + source span line). */
const COMPILER_ERROR_LINES_PER_DIAGNOSTIC = 2

/** Cargo `--message-format=json` `compiler-message` line shape used to surface real rustc error diagnostics on build failure. */
const cargoCompilerMessageSchema = z.object({
  reason: z.literal('compiler-message'),
  message: z.object({
    level: z.string(),
    rendered: z.string().nullable().optional(),
  }),
})

/** Parses one JSON stdout line emitted by `cargo ... --message-format=json` once, or `undefined` for non-JSON lines. */
function parseCargoJsonLine(line: string): unknown {
  if (!line.startsWith('{')) return undefined
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

/** Extracts bounded, secret-redacted error lines from a Cargo `compiler-message` JSON entry, redacting multi-line secrets (such as PEM blocks) before splitting by newline. */
function extractCompilerErrorLines(parsedJson: unknown): string[] {
  const message = cargoCompilerMessageSchema.safeParse(parsedJson)
  if (!message.success) return []
  const { level, rendered } = message.data.message
  if (!level.startsWith('error') || !rendered) return []
  return redactSecretText(rendered)
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .slice(0, COMPILER_ERROR_LINES_PER_DIAGNOSTIC)
    .map((entry) => cutTextToLength(entry, COMPILER_ERROR_LINE_MAX_CHARS))
}

/**
 * Runs a Cargo JSON build (`cargo test --no-run` or `cargo build`) in `cargoRoot`, collects every matching compiled executable artifact, and retains a bounded masked tail of rendered rustc compiler error lines.
 *
 * Why it exists: keeps bounded JSON streaming, allowlisted Rust environment, the two time limits, the build's progress, compiler diagnostic retention, and artifact collection identical across `rust-test` and `rust-bin`.
 * Called by {@link buildAndVerifyRustTestBinary} and {@link buildAndVerifyRustBinBinary}.
 *
 * @param input - Cargo executable, arguments ({@link RUST_CARGO_PROGRESS_ARGUMENTS} are added), the folder Cargo runs in, cancellation signal, and artifact filter predicate.
 * @param deps - Injectable spawner, clock, and environment, and who hears the build.
 * @returns Cargo command completion state, matched `{ srcPath, executable }` candidates, the `Cargo.toml` of every package compiled now or before, without the build scripts and proc macros themselves, which run in the compiler, bounded masked compiler error lines, and where the build stood when it ended.
 * @example await runCargoArtifactBuild({ cargoExecutable, cargoArgs, cargoRoot, signal, accept }, deps)
 */
export async function runCargoArtifactBuild(
  input: {
    cargoExecutable: string
    cargoArgs: readonly string[]
    cargoRoot: string
    signal: AbortSignal
    accept: (artifact: CargoCompilerArtifact) => boolean
  },
  deps: CargoCommandDependencies,
): Promise<{
  end: RustCommandEnd
  candidates: Array<{ srcPath: string; executable: string }>
  compiledManifests: Set<string>
  compilerErrors: string[]
  buildState: string | undefined
}> {
  const candidates: Array<{ srcPath: string; executable: string }> = []
  const compiledManifests = new Set<string>()
  const compilerErrors: string[] = []
  const reader = createCargoBuildReader(deps.onBuild)
  const end = await runRustCommand({
    executable: input.cargoExecutable,
    arguments: [...input.cargoArgs, ...RUST_CARGO_PROGRESS_ARGUMENTS],
    cwd: input.cargoRoot,
    environment: buildRustEnvironment(deps.env ?? process.env),
    timeoutMs: RUST_BUILD_TIMEOUT_MS,
    silenceLimitMs: () => RUST_BUILD_SILENCE_TIMEOUT_MS,
    stderrReader: reader,
    signal: input.signal,
    maxLineBytes: RUST_TEST_CARGO_JSON_MAX_LINE_BYTES,
    maxStdoutBytes: RUST_TEST_CARGO_JSON_MAX_STDOUT_BYTES,
    onStdoutLine(line) {
      const parsedJson = parseCargoJsonLine(line)
      if (parsedJson === undefined) return
      const artifact = cargoCompilerArtifactSchema.safeParse(parsedJson)
      if (artifact.success) {
        const { target, manifest_path } = artifact.data
        if (!target.kind.some((kind) => COMPILER_SIDE_KINDS.has(kind)))
          compiledManifests.add(manifest_path)
        if (artifact.data.executable && input.accept(artifact.data))
          candidates.push({
            srcPath: artifact.data.target.src_path,
            executable: artifact.data.executable,
          })
        return
      }
      for (const errorLine of extractCompilerErrorLines(parsedJson)) {
        compilerErrors.push(errorLine)
        if (compilerErrors.length > RUST_TEST_BUILD_FAILURE_STDERR_LINES)
          compilerErrors.shift()
      }
    },
    spawner: deps.spawner,
    clock: deps.clock,
  }).finally(() => deps.onBuild?.onEnd())
  return {
    end,
    candidates,
    compiledManifests,
    compilerErrors,
    buildState: reader.state(),
  }
}

/**
 * Says why a build that reached one of its two time limits was ended, and how far it had come.
 * Called by both builders for a build that ended `timeout` or `silent`.
 * @param end - How Cargo ended.
 * @param work - What was built, for the sentence: `Cargo test compilation`.
 * @param buildState - Where the build stood ({@link runCargoArtifactBuild}).
 * @returns The sentence without its consequence for the program, and the details; `undefined` for a build that ended otherwise.
 * @example describeBuildTimeout({ ending: 'silent', … }, 'Cargo test compilation', 'Compiling 143 of 390')?.details // => { reason: 'timeout', limit: 'silence', buildState: 'Compiling 143 of 390' }
 */
export function describeBuildTimeout(
  end: RustCommandEnd,
  work: string,
  buildState: string | undefined,
): { sentence: string; details: Record<string, unknown> } | undefined {
  if (end.ending !== 'timeout' && end.ending !== 'silent') return undefined
  const isSilent = end.ending === 'silent'
  const limitSeconds =
    (isSilent ? RUST_BUILD_SILENCE_TIMEOUT_MS : RUST_BUILD_TIMEOUT_MS) /
    MILLISECONDS_PER_SECOND
  const stood = buildState ? ` It stood at: ${buildState}.` : ''
  return {
    sentence: isSilent
      ? `${work} was ended because Cargo wrote nothing for ${limitSeconds} s.${stood}`
      : `${work} timed out after ${limitSeconds} s.${stood}`,
    details: {
      reason: 'timeout',
      limit: isSilent ? 'silence' : 'whole-build',
      ...(buildState ? { buildState } : {}),
    },
  }
}

/**
 * Reads which features a target needs out of Cargo's own refusal. Cargo alone judges what is on: defaults, features that enable others, and those a dependency turns on.
 * @returns The list to declare, which keeps the features already declared; `undefined` for any other error.
 */
function readRequiredFeatures(
  stderrTail: readonly string[],
  declared: readonly string[],
): string[] | undefined {
  const listed = stderrTail
    .map(
      (line) => REQUIRED_FEATURES_LINE.exec(stripTerminalControls(line))?.[1],
    )
    .find((list) => list !== undefined)
  if (listed === undefined) return undefined
  const required = [...listed.matchAll(/`([^`]+)`/g)].map(
    ([, name = '']) => name,
  )
  return [...new Set([...declared, ...required])]
}

/**
 * Says why a build that Cargo itself ended failed, and what the chat can declare against it.
 * Called by both builders for a build with an exit code other than 0, or with a process that may still run.
 * @param end - How Cargo ended.
 * @param selection - The declared features.
 * @returns The advice after Cargo's own words, empty without one, and the details.
 * @example explainCargoFailure({ …, stderrTail: ['error: target `api` in package `core` requires the features: `runtime`'] }, { features: ['viz'] }).advice // => ' Declare features: ["viz","runtime"].'
 */
export function explainCargoFailure(
  end: RustCommandEnd,
  selection: CargoFeatureSelection,
): { advice: string; details: Record<string, unknown> } {
  const exitCode = end.exit?.code ?? null
  if (!end.treeEnded)
    return { advice: '', details: { reason: 'cleanup-unconfirmed', exitCode } }
  const features = readRequiredFeatures(
    end.stderrTail,
    selection.features ?? [],
  )
  if (!features)
    return { advice: '', details: { reason: 'build-error', exitCode } }
  return {
    advice: ` Declare features: ${JSON.stringify(features)}.`,
    details: { reason: 'required-features', exitCode, features },
  }
}

/**
 * Canonicalizes a compiled Rust executable and Cargo's `target_directory`, returning both paths only when the executable stays strictly inside `target_directory`.
 *
 * Why it exists: prevents launching an executable outside Cargo's target directory via crafted symlinks or external paths.
 * Called by {@link buildAndVerifyRustTestBinary} and {@link buildAndVerifyRustBinBinary}.
 *
 * @param rawExecutable - Executable path reported by Cargo.
 * @param targetDirectory - Workspace `target_directory` reported by `cargo metadata`.
 * @returns Canonical paths when contained, or `undefined` when missing or outside `target_directory`.
 * @example await canonicalizeTargetExecutable('/repo/target/debug/app', '/repo/target') // => { canonicalTarget, canonicalExe }
 */
export async function canonicalizeTargetExecutable(
  rawExecutable: string,
  targetDirectory: string,
): Promise<{ canonicalTarget: string; canonicalExe: string } | undefined> {
  const canonicalTarget = await realpath(targetDirectory).catch(() => undefined)
  const canonicalExe = await realpath(rawExecutable).catch(() => undefined)
  if (
    !canonicalTarget ||
    !canonicalExe ||
    !isInsideFolder(canonicalTarget, canonicalExe)
  )
    return undefined
  return { canonicalTarget, canonicalExe }
}

/**
 * Runs `cargo metadata --no-deps --format-version 1` in `cargoRoot` with bounded stdout/stderr capture. With `--no-deps` Cargo resolves nothing: it reads manifests only, needs no network and writes no `Cargo.lock`.
 *
 * Why it exists: both `rust-test` and `rust-bin` planners query workspace members and `target_directory` from the same canonical invocation.
 * Called by {@link planRustTestExecution} and {@link planRustBinExecution}.
 *
 * @param cargoRoot - The folder Cargo runs in.
 * @param cargoExecutable - Verified `cargo` path.
 * @param signal - Cancellation signal.
 * @param deps - Injectable spawner, clock, and environment.
 * @param manifestPath - A `Cargo.toml` to ask about instead of the one Cargo finds from its folder.
 * @returns Command completion state and non-empty stdout lines.
 * @example await runCargoMetadataCommand('/repo', '/usr/bin/cargo', signal, {})
 */
export async function runCargoMetadataCommand(
  cargoRoot: string,
  cargoExecutable: string,
  signal: AbortSignal,
  deps: CargoCommandDependencies,
  manifestPath?: string,
): Promise<{ end: RustCommandEnd; stdoutLines: string[] }> {
  const stdoutLines: string[] = []
  const end = await runRustCommand({
    executable: cargoExecutable,
    arguments: [
      'metadata',
      '--no-deps',
      '--format-version',
      '1',
      ...(manifestPath ? ['--manifest-path', manifestPath] : []),
    ],
    cwd: cargoRoot,
    environment: buildRustEnvironment(deps.env ?? process.env),
    ...firstRustCommandLimits(RUST_TEST_METADATA_TIMEOUT_MS, deps.onBuild),
    signal,
    maxLineBytes: RUST_TEST_METADATA_MAX_BYTES,
    maxStdoutBytes: RUST_TEST_METADATA_MAX_BYTES,
    onStdoutLine(line) {
      if (line.trim()) stdoutLines.push(line)
    },
    spawner: deps.spawner,
    clock: deps.clock,
  }).finally(() => deps.onBuild?.onEnd())
  return { end, stdoutLines }
}

/**
 * Words why a `cargo metadata` call was ended: it takes milliseconds, unless rustup first installs the toolchain the repository pins.
 * Called by both planners.
 * @param isInstalling - Whether rustup was installing one.
 * @example metadataTimeoutSentence(false) // => 'cargo metadata did not finish within 15 s, so nothing was built or run.'
 */
export function metadataTimeoutSentence(isInstalling: boolean): string {
  return isInstalling
    ? 'rustup did not finish installing the Rust toolchain this repository pins, so nothing was built or run.'
    : `cargo metadata did not finish within ${RUST_TEST_METADATA_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s, so nothing was built or run.`
}

/**
 * Validates one workspace package's Cargo name and finds its canonical folder inside `workspaceRoot`.
 *
 * Why it exists: filters out packages with names Cargo flags cannot carry, and folders or manifests that lie outside the opened repository, also through a link.
 * Called by {@link planRustTestExecution} and {@link planRustBinExecution}.
 *
 * @param packageName - Package name from `cargo metadata`.
 * @param manifestPath - Raw `manifest_path` from `cargo metadata`.
 * @param workspaceRoot - Canonical workspace root.
 * @returns The canonical folder, which says whose file a file is, and the `Cargo.toml` as Cargo names it, or `undefined`. A member behind a link keeps the link's path: started on the canonical one, Cargo finds no member there and builds the folder as a workspace of its own.
 * @example await resolvePackageFolder('fallow-cli', '/repo/crates/cli/Cargo.toml', '/repo') // => { root: '/repo/crates/cli', manifestPath: '/repo/crates/cli/Cargo.toml' }
 */
export async function resolvePackageFolder(
  packageName: string,
  manifestPath: string,
  workspaceRoot: string,
): Promise<{ root: string; manifestPath: string } | undefined> {
  if (!CARGO_NAME_PATTERN.test(packageName)) return undefined
  const [manifestReal, root] = await Promise.all(
    [manifestPath, dirname(manifestPath)].map((path) =>
      realpath(path).catch(() => undefined),
    ),
  )
  if (!manifestReal || !isInsideFolder(workspaceRoot, manifestReal))
    return undefined
  if (!root || (root !== workspaceRoot && !isInsideFolder(workspaceRoot, root)))
    return undefined
  return { root, manifestPath }
}

/**
 * Filters `cargo metadata` packages to workspace members, canonicalizes `target_directory`, and resolves each member through `resolveMember`.
 *
 * Why it exists: avoids duplicating member filtering and target-directory canonicalization between `rust-test` and `rust-bin` planners.
 * Called by {@link planRustTestExecution} and {@link planRustBinExecution}.
 *
 * @param metadata - Parsed metadata fields (`workspace_members`, `target_directory`, `packages`).
 * @param workspaceRoot - Canonical workspace root.
 * @param resolveMember - Profile-specific member canonicalizer.
 * @returns Resolved workspace packages and canonical target directory.
 * @example await collectCargoWorkspaceMembers(metadata, '/repo', resolveMember)
 */
export async function collectCargoWorkspaceMembers<
  TRaw extends { id: string },
  TResolved,
>(
  metadata: {
    workspace_members: readonly string[]
    target_directory: string
    packages: readonly TRaw[]
  },
  workspaceRoot: string,
  resolveMember: (
    pkg: TRaw,
    workspaceRoot: string,
  ) => Promise<TResolved | undefined>,
): Promise<{ packages: TResolved[]; targetDirectory: string }> {
  const memberSet = new Set(metadata.workspace_members)
  const targetDirectory = await realpath(metadata.target_directory).catch(
    () => metadata.target_directory,
  )
  const packages: TResolved[] = []
  for (const pkg of metadata.packages) {
    if (!memberSet.has(pkg.id)) continue
    const member = await resolveMember(pkg, workspaceRoot)
    if (member) packages.push(member)
  }
  return { packages, targetDirectory }
}

/**
 * Verifies every declared Rust stop file against `workspaceRoot` using caller-provided hash/containment checking and returns sealed {@link CheckedRustStop} entries.
 *
 * Why it exists: keeps stop ordering, abort checking, and repository-relative POSIX path recording identical across `rust-test` and `rust-bin`.
 * Called by {@link planRustTestExecution} and {@link planRustBinExecution}.
 *
 * @param workspaceRoot - Canonical workspace root.
 * @param declaredStops - Primary stop followed by any additional stops.
 * @param signal - Cancellation signal checked before each stop file read.
 * @param checkStopFile - Profile-specific verifier returning canonical path and SHA-256 hash.
 * @returns Verified stops in declared order.
 * @example await resolveRustDeclaredStops('/repo', stops, signal, checkFile)
 */
export async function resolveRustDeclaredStops(
  workspaceRoot: string,
  declaredStops: readonly DeclaredRustStop[],
  signal: AbortSignal,
  checkStopFile: (
    workspaceRoot: string,
    declaredPath: string,
    expectedHash: string,
    index: number,
  ) => Promise<{ realPath: string; hash: string }>,
): Promise<CheckedRustStop[]> {
  const stops: CheckedRustStop[] = []
  for (const [index, stop] of declaredStops.entries()) {
    signal.throwIfAborted()
    const checked = await checkStopFile(
      workspaceRoot,
      stop.path,
      stop.hash,
      index,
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
  return stops
}
