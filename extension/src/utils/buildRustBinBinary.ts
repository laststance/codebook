import { access, constants as fsConstants, realpath } from 'node:fs/promises'
import { join } from 'node:path'

import { RUST_TEST_BUILD_FAILURE_STDERR_LINES } from '../constants'
import { StudyError } from '../errors'

import { assertStopDependenciesCompiled } from './assertStopDependenciesCompiled'
import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import {
  captureRustBinEnvironment,
  type RustBinCapturedEnvironment,
} from './captureRustBinEnvironment'
import { cargoBinSelectionArgs } from './cargoBinSelectionArgs'
import { assertSafeRustBinCargoConfig } from './checkRustBinCargoConfig'
import type { CargoBuildListener } from './createCargoBuildReader'
import { hashFileSha256 } from './hashFileSha256'
import { isInsideFolder } from './isInsideFolder'
import type { RustBinExecutionPlan } from './planRustBinExecution'
import type { RustCommandEnd } from './runRustCommand'
import {
  canonicalizeTargetExecutable,
  describeBuildTimeout,
  explainCargoFailure,
  runCargoArtifactBuild,
} from './rustCargoShared'
import { assertCargoFolderUnchanged } from './sealCargoFolder'

/** Compiled and verified Rust binary ready for `codebook-lldb` launch. */
type BuiltRustBinBinary = {
  /** Canonical path to the compiled binary inside Cargo's host debug target directory. */
  executable: string
  /** SHA-256 recorded after build and rechecked after environment capture and before launch. */
  executableSha256: string
  /** Exact Cargo argv executed for audit transparency. */
  cargoArgs: string[]
  /** Captured Cargo runtime environment plus private-folder cleanup status. */
  captured: RustBinCapturedEnvironment
}

/** Injectable dependencies for {@link buildAndVerifyRustBinBinary}. */
type BuildRustBinDependencies = {
  spawner?: BuildSpawner
  clock?: BuildClock
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  homeDirectory?: string
  onCaptureFolderCreated?: (cleanup: () => Promise<boolean>) => void
  /** Hears Cargo while it builds. */
  onBuild?: CargoBuildListener
}

/** Names the planned program in a sentence. @example plannedProgram(plan) // => 'fallow-cli (bin:fallow)' */
function plannedProgram(plan: RustBinExecutionPlan): string {
  return `${plan.packageName} (${plan.bin.kind}:${plan.bin.name})`
}

/** Re-verifies every planned stop `.rs` file still matches its declared SHA-256 hash after Cargo compilation via streaming hashing. */
async function recheckBinStopHashes(plan: RustBinExecutionPlan): Promise<void> {
  const seen = new Set<string>()
  for (const stop of plan.stops) {
    if (seen.has(stop.realPath)) continue
    seen.add(stop.realPath)
    const digest = await hashFileSha256(stop.realPath).catch(() => undefined)
    if (digest !== stop.hash)
      throw new StudyError(
        'RUST_BIN_BUILD_FAILED',
        `Source file "${stop.declaredPath}" changed while Cargo compiled the binary; start a new run.`,
        undefined,
        undefined,
        undefined,
        { reason: 'source-changed', path: stop.declaredPath },
      )
  }
}

/** Verifies the compiled binary lies inside Cargo's host `debug` target directory (refusing foreign cross-target subdirs) and is executable, returning its canonical path and SHA-256. */
async function verifyCompiledBinExecutable(
  rawExecutable: string,
  targetDirectory: string,
  hostTriple: string,
  platform: NodeJS.Platform,
): Promise<{ executable: string; executableSha256: string }> {
  const contained = await canonicalizeTargetExecutable(
    rawExecutable,
    targetDirectory,
  )
  if (!contained)
    throw new StudyError(
      'RUST_BIN_SOURCE_REFUSED',
      'Compiled Rust binary resolved outside Cargo target_directory.',
      undefined,
      undefined,
      undefined,
      { reason: 'binary-outside-target' },
    )
  const { canonicalTarget, canonicalExe } = contained
  // Host dev builds land in `<target_dir>/debug/` or `<target_dir>/<hostTriple>/debug/`; any other subdir indicates a cross-target binary local LLDB cannot run.
  const hostDebugDir = join(canonicalTarget, 'debug')
  const hostTripleDebugDir = join(canonicalTarget, hostTriple, 'debug')
  if (
    !isInsideFolder(hostDebugDir, canonicalExe) &&
    !isInsideFolder(hostTripleDebugDir, canonicalExe)
  )
    throw new StudyError(
      'RUST_BIN_SOURCE_REFUSED',
      `Compiled Rust binary resolved outside the host debug directory (host "${hostTriple}"), indicating a cross-target build local LLDB cannot execute.`,
      undefined,
      undefined,
      undefined,
      { reason: 'cross-target', host: hostTriple },
    )
  const mode = platform === 'win32' ? fsConstants.R_OK : fsConstants.X_OK
  await access(canonicalExe, mode).catch(() => {
    throw new StudyError(
      'RUST_BIN_BUILD_FAILED',
      'Compiled Rust binary is not executable.',
      undefined,
      undefined,
      undefined,
      { reason: 'artifact-missing' },
    )
  })
  return {
    executable: canonicalExe,
    executableSha256: await hashFileSha256(canonicalExe),
  }
}

/** Re-verifies the compiled binary still holds the exact SHA-256 recorded at build completion. */
export async function verifyRustBinBinaryIdentity(
  executable: string,
  expectedSha256: string,
): Promise<void> {
  const digest = await hashFileSha256(executable).catch(() => undefined)
  if (digest !== expectedSha256)
    throw new StudyError(
      'RUST_BIN_FAILED',
      'Compiled Rust binary changed before launch; start a new run.',
      undefined,
      undefined,
      undefined,
      { reason: 'binary-changed' },
    )
}

/** Builds one `RUST_BIN_BUILD_FAILED` error carrying `cleanupConfirmed`. */
function binBuildError(
  end: RustCommandEnd,
  message: string,
  details: Record<string, unknown>,
): StudyError {
  return new StudyError(
    'RUST_BIN_BUILD_FAILED',
    message,
    undefined,
    undefined,
    undefined,
    { ...details, cleanupConfirmed: end.treeEnded },
  )
}

/** Converts a non-zero exit or unconfirmed cleanup from `cargo build` into `RUST_BIN_BUILD_FAILED`, surfacing rendered compiler diagnostics ahead of Cargo's stderr summary. */
function binCargoExitFailureOf(
  end: RustCommandEnd,
  plan: RustBinExecutionPlan,
  compilerErrors: readonly string[],
): StudyError | undefined {
  if (end.exit?.code === 0 && end.treeEnded) return undefined
  const detailLines =
    compilerErrors.length > 0
      ? compilerErrors
      : end.stderrTail.slice(-RUST_TEST_BUILD_FAILURE_STDERR_LINES)
  const tail = detailLines.join(' | ')
  const { advice, details } = explainCargoFailure(end, plan.cargoFeatures)
  return binBuildError(
    end,
    `Cargo failed to compile ${plannedProgram(plan)}${tail ? `: ${tail}` : '.'}${advice}`,
    details,
  )
}

/** Converts a non-clean `cargo build` ending into a structured `RUST_BIN_BUILD_FAILED`. */
function binBuildFailureOf(
  end: RustCommandEnd,
  plan: RustBinExecutionPlan,
  compilerErrors: readonly string[],
  buildState: string | undefined,
): StudyError | undefined {
  const target = plannedProgram(plan)
  if (end.ending === 'cancelled')
    return binBuildError(end, 'Cargo binary compilation was cancelled.', {
      reason: 'cancelled',
    })
  const timeout = describeBuildTimeout(
    end,
    'Cargo binary compilation',
    buildState,
  )
  if (timeout)
    return binBuildError(
      end,
      `${timeout.sentence} The binary did not run.`,
      timeout.details,
    )
  if (end.ending === 'stdout-limit')
    return binBuildError(
      end,
      `Cargo wrote more build messages for ${target} than Codebook reads, so Codebook ended the build; the binary did not run.`,
      { reason: end.treeEnded ? 'build-error' : 'cleanup-unconfirmed' },
    )
  return binCargoExitFailureOf(end, plan, compilerErrors)
}

/** Selects the single compiled binary matching `plan.bin.srcRealPath` from Cargo's JSON artifacts. */
async function selectBuiltBinExecutable(
  candidates: ReadonlyArray<{ srcPath: string; executable: string }>,
  plan: RustBinExecutionPlan,
): Promise<string> {
  const matched = new Set<string>()
  for (const candidate of candidates) {
    const srcReal = await realpath(candidate.srcPath).catch(() => undefined)
    if (srcReal === plan.bin.srcRealPath) matched.add(candidate.executable)
  }
  const unique = [...matched]
  if (unique.length === 0)
    throw new StudyError(
      'RUST_BIN_BUILD_FAILED',
      `Cargo compiled ${plannedProgram(plan)} but emitted no matching binary executable.`,
      undefined,
      undefined,
      undefined,
      { reason: 'artifact-missing' },
    )
  if (unique.length > 1 || !unique[0])
    throw new StudyError(
      'RUST_BIN_BUILD_FAILED',
      `Cargo emitted multiple matching binary executables for ${plannedProgram(plan)}.`,
      undefined,
      undefined,
      undefined,
      { reason: 'artifact-ambiguous' },
    )
  return unique[0]
}

/**
 * Compiles the planned Cargo binary target via `cargo build --message-format=json`, verifies the host binary artifact and stop source hashes, captures Cargo's runtime environment safely from `plan.cargoRoot`, and re-verifies the binary's SHA-256 before returning.
 *
 * Why it exists: keeps build and environment capture on one canonical Cargo invocation directory and selection, enforces the build's time limits, guards against cross-target outputs and workspace runners, and prevents launching a stale or substituted binary.
 * Called by {@link OwnedRustBinRun} after learner confirmation.
 *
 * @param toolchain - Verified `cargo` and `rustc` executables.
 * @param plan - Sealed {@link RustBinExecutionPlan}.
 * @param signal - Cancellation signal.
 * @param deps - Injectable spawner/clock/env/platform for tests.
 * @returns Canonical executable path, SHA-256, Cargo argv, and captured runtime environment.
 * @example
 * const built = await buildAndVerifyRustBinBinary({ cargo, rustc }, plan, signal)
 */
export async function buildAndVerifyRustBinBinary(
  toolchain: { cargo: string; rustc: string },
  plan: RustBinExecutionPlan,
  signal: AbortSignal,
  deps: BuildRustBinDependencies = {},
): Promise<BuiltRustBinBinary> {
  // Re-verify the approved Cargo folder and its config before invoking Cargo after the confirmation pause.
  await assertCargoFolderUnchanged(
    plan.workspace,
    plan.cargoFolderSeal,
    'pre-build',
  )
  await assertSafeRustBinCargoConfig(plan.cargoRoot, plan.hostTriple, deps)
  const platform = deps.platform ?? process.platform
  const selectionArgs = cargoBinSelectionArgs(plan, platform)
  const cargoArgs = ['build', '--message-format=json', ...selectionArgs]
  const { end, candidates, compiledManifests, compilerErrors, buildState } =
    await runCargoArtifactBuild(
      {
        cargoExecutable: toolchain.cargo,
        cargoArgs,
        cargoRoot: plan.cargoRoot,
        signal,
        accept: (artifact) =>
          !artifact.profile.test &&
          artifact.package_id === plan.packageId &&
          artifact.target.name === plan.bin.name &&
          artifact.target.kind.includes(plan.bin.kind),
      },
      deps,
    )
  const buildFailure = binBuildFailureOf(end, plan, compilerErrors, buildState)
  if (buildFailure) throw buildFailure
  await assertStopDependenciesCompiled(
    plan.stopDependencies,
    compiledManifests,
    'rust-bin',
  )
  const selectedExecutable = await selectBuiltBinExecutable(candidates, plan)
  const verified = await verifyCompiledBinExecutable(
    selectedExecutable,
    plan.targetDirectory,
    plan.hostTriple,
    platform,
  )
  await recheckBinStopHashes(plan)
  // Re-verify Cargo config right before `cargo run` capture in case `.cargo/config.toml` changed during compilation (`sideEffects: 'partial'`).
  await assertSafeRustBinCargoConfig(plan.cargoRoot, plan.hostTriple, {
    ...deps,
    stage: 'post-build',
  })
  const captured = await captureRustBinEnvironment(
    {
      cargoExecutable: toolchain.cargo,
      rustcExecutable: toolchain.rustc,
      plan,
      selectionArgs,
      executable: verified.executable,
      signal,
      onCaptureFolderCreated: deps.onCaptureFolderCreated,
    },
    deps,
  )
  await verifyRustBinBinaryIdentity(
    verified.executable,
    verified.executableSha256,
  )
  return {
    executable: verified.executable,
    executableSha256: verified.executableSha256,
    cargoArgs,
    captured,
  }
}
