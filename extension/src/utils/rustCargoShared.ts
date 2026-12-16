import { realpath } from 'node:fs/promises'

import { z } from 'zod'

import {
  RUST_TEST_CARGO_JSON_MAX_LINE_BYTES,
  RUST_TEST_CARGO_JSON_MAX_STDOUT_BYTES,
  RUST_TEST_METADATA_MAX_BYTES,
  RUST_TEST_METADATA_TIMEOUT_MS,
} from '../constants'
import {
  CARGO_NAME_PATTERN,
  type RustTestConfiguration,
} from '../rustTestConfigSchemas'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import { buildRustEnvironment } from './buildRustEnvironment'
import { isInsideFolder } from './isInsideFolder'
import type { CheckedRustStop } from './planRustTestExecution'
import { repositoryPosixPath } from './repositoryPosixPath'
import { runRustCommand, type RustCommandEnd } from './runRustCommand'

/** Cargo `--message-format=json` `compiler-artifact` line shape shared by `rust-test` and `rust-bin` builders. */
export const cargoCompilerArtifactSchema = z.object({
  reason: z.literal('compiler-artifact'),
  package_id: z.string(),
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

/** Validated Cargo `compiler-artifact` JSON entry. */
export type CargoCompilerArtifact = z.infer<typeof cargoCompilerArtifactSchema>

/** Declared stop input before workspace verification. */
export type DeclaredRustStop = {
  path: string
  hash: string
  line: number
  column: number
  inspections: RustTestConfiguration['inspections']
}

/** Injectable dependencies for {@link runCargoMetadataCommand} and {@link runCargoArtifactBuild}. */
export type CargoCommandDependencies = {
  spawner?: BuildSpawner
  clock?: BuildClock
  env?: NodeJS.ProcessEnv
}

/**
 * Parses one stdout line from `cargo ... --message-format=json` into a validated `compiler-artifact` entry, or `undefined` for non-artifact lines.
 *
 * Why it exists: both `rust-test` and `rust-bin` builders stream Cargo's JSON lines and select artifacts by `package_id`, `target`, and `profile.test`.
 * Called by {@link runCargoArtifactBuild}.
 *
 * @param line - One raw stdout line emitted by Cargo.
 * @returns The validated artifact entry, or `undefined` when the line is not a `compiler-artifact` JSON message.
 * @example parseCargoCompilerArtifactLine('{"reason":"compiler-artifact",...}') // => CargoCompilerArtifact
 */
export function parseCargoCompilerArtifactLine(
  line: string,
): CargoCompilerArtifact | undefined {
  if (!line.startsWith('{')) return undefined
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(line)
  } catch {
    return undefined
  }
  const artifact = cargoCompilerArtifactSchema.safeParse(parsedJson)
  return artifact.success ? artifact.data : undefined
}

/**
 * Runs a Cargo JSON build (`cargo test --no-run` or `cargo build`) in `workspace` and collects every matching compiled executable artifact.
 *
 * Why it exists: keeps bounded JSON streaming, allowlisted Rust environment, and artifact collection identical across `rust-test` and `rust-bin`.
 * Called by {@link buildAndVerifyRustTestBinary} and {@link buildAndVerifyRustBinBinary}.
 *
 * @param input - Cargo executable, arguments, workspace root, timeout, cancellation signal, and artifact filter predicate.
 * @param deps - Injectable spawner, clock, and environment.
 * @returns Cargo command completion state and matched `{ srcPath, executable }` candidates.
 * @example await runCargoArtifactBuild({ cargoExecutable, cargoArgs, workspace, timeoutMs, signal, accept }, deps)
 */
export async function runCargoArtifactBuild(
  input: {
    cargoExecutable: string
    cargoArgs: readonly string[]
    workspace: string
    timeoutMs: number
    signal: AbortSignal
    accept: (artifact: CargoCompilerArtifact) => boolean
  },
  deps: CargoCommandDependencies,
): Promise<{
  end: RustCommandEnd
  candidates: Array<{ srcPath: string; executable: string }>
}> {
  const candidates: Array<{ srcPath: string; executable: string }> = []
  const end = await runRustCommand({
    executable: input.cargoExecutable,
    arguments: [...input.cargoArgs],
    cwd: input.workspace,
    environment: buildRustEnvironment(deps.env ?? process.env),
    timeoutMs: input.timeoutMs,
    signal: input.signal,
    maxLineBytes: RUST_TEST_CARGO_JSON_MAX_LINE_BYTES,
    maxStdoutBytes: RUST_TEST_CARGO_JSON_MAX_STDOUT_BYTES,
    onStdoutLine(line) {
      const artifact = parseCargoCompilerArtifactLine(line)
      if (!artifact || !artifact.executable || !input.accept(artifact)) return
      candidates.push({
        srcPath: artifact.target.src_path,
        executable: artifact.executable,
      })
    },
    spawner: deps.spawner,
    clock: deps.clock,
  })
  return { end, candidates }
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
 * Runs `cargo metadata --no-deps --format-version 1` in `workspaceRoot` with bounded stdout/stderr capture.
 *
 * Why it exists: both `rust-test` and `rust-bin` planners query workspace members and `target_directory` from the same canonical invocation.
 * Called by {@link planRustTestExecution} and {@link planRustBinExecution}.
 *
 * @param workspaceRoot - Canonical repository root.
 * @param cargoExecutable - Verified `cargo` path.
 * @param signal - Cancellation signal.
 * @param deps - Injectable spawner, clock, and environment.
 * @returns Command completion state and non-empty stdout lines.
 * @example await runCargoMetadataCommand('/repo', '/usr/bin/cargo', signal, {})
 */
export async function runCargoMetadataCommand(
  workspaceRoot: string,
  cargoExecutable: string,
  signal: AbortSignal,
  deps: CargoCommandDependencies,
): Promise<{ end: RustCommandEnd; stdoutLines: string[] }> {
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
  return { end, stdoutLines }
}

/**
 * Validates one workspace package's Cargo name and canonicalizes its `Cargo.toml` manifest inside `workspaceRoot`.
 *
 * Why it exists: filters out packages with names Cargo flags cannot carry or manifests resolving outside the opened workspace.
 * Called by {@link planRustTestExecution} and {@link planRustBinExecution}.
 *
 * @param packageName - Package name from `cargo metadata`.
 * @param manifestPath - Raw `manifest_path` from `cargo metadata`.
 * @param workspaceRoot - Canonical workspace root.
 * @returns Canonical manifest path when valid and inside `workspaceRoot`, or `undefined`.
 * @example await resolveCanonicalWorkspaceManifest('fallow-cli', '/repo/crates/cli/Cargo.toml', '/repo')
 */
export async function resolveCanonicalWorkspaceManifest(
  packageName: string,
  manifestPath: string,
  workspaceRoot: string,
): Promise<string | undefined> {
  if (!CARGO_NAME_PATTERN.test(packageName)) return undefined
  const manifestReal = await realpath(manifestPath).catch(() => undefined)
  if (!manifestReal || !isInsideFolder(workspaceRoot, manifestReal))
    return undefined
  return manifestReal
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
