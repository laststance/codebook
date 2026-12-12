import {
  access,
  constants as fsConstants,
  readFile,
  realpath,
} from 'node:fs/promises'

import { z } from 'zod'

import {
  RUST_TEST_BUILD_TIMEOUT_MS,
  RUST_TEST_LIST_TIMEOUT_MS,
} from '../constants'
import { StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import { buildRustEnvironment } from './buildRustEnvironment'
import {
  captureRustTestEnvironment,
  type RustTestLaunchEnvironment,
} from './captureRustTestEnvironment'
import { cargoTestSelectionArgs } from './cargoTestSelectionArgs'
import { isInsideFolder } from './isInsideFolder'
import type { RustTestExecutionPlan } from './planRustTestExecution'
import { runRustCommand, type RustCommandEnd } from './runRustCommand'

/** Maximum bytes for one Cargo JSON message line and total Cargo JSON stream. */
const CARGO_JSON_MAX_LINE_BYTES = 1024 * 1024
const CARGO_JSON_MAX_STDOUT_BYTES = 32 * 1024 * 1024

/** Maximum bytes for `<exe> --list --format terse` output. */
const LIST_MAX_LINE_BYTES = 16_384
const LIST_MAX_STDOUT_BYTES = 4 * 1024 * 1024

/** Maximum candidate test names suggested in `RUST_TEST_NOT_FOUND`. */
const MAX_SUGGESTED_TESTS = 8

const cargoArtifactSchema = z.object({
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

/** Compiled and verified Rust test executable ready for `codebook-lldb` launch. */
export type BuiltRustTestBinary = {
  /** Canonical path to the compiled test executable inside Cargo's target directory. */
  executable: string
  /** SHA-256 of the executable bytes recorded at build completion and rechecked right before launch. */
  executableSha256: string
  /** Exact Cargo argv executed for audit transparency. */
  cargoArgs: string[]
  /** The environment and folder the debugger starts the test with: what `cargo test` gives it, or on Windows the allowlisted environment and the package folder. */
  launch: RustTestLaunchEnvironment
}

/** Injectable dependencies for {@link buildAndVerifyRustTestBinary}. */
type BuildRustBinaryDependencies = {
  spawner?: BuildSpawner
  clock?: BuildClock
  env?: NodeJS.ProcessEnv
  /** The system whose capture route is taken ({@link captureRustTestEnvironment}). */
  platform?: NodeJS.Platform
}

/** Checks whether a Cargo artifact's target kinds match the planned `'lib' | 'bin' | 'test'` kind. */
function artifactMatchesTargetKind(
  kinds: readonly string[],
  planned: RustTestExecutionPlan['target']['kind'],
): boolean {
  if (planned === 'test') return kinds.includes('test')
  if (planned === 'bin') return kinds.includes('bin')
  return (
    kinds.includes('lib') ||
    kinds.includes('rlib') ||
    kinds.includes('dylib') ||
    kinds.includes('cdylib') ||
    kinds.includes('staticlib') ||
    kinds.includes('proc-macro')
  )
}

/** Re-verifies every planned `.rs` file still has the exact declared SHA-256 hash after Cargo compilation finishes. */
async function recheckPlannedSourceHashes(
  plan: RustTestExecutionPlan,
): Promise<void> {
  const checks = [
    {
      path: plan.testFile.declaredPath,
      real: plan.testFile.realPath,
      hash: plan.testFile.hash,
    },
    ...plan.stops.map((stop) => ({
      path: stop.declaredPath,
      real: stop.realPath,
      hash: stop.hash,
    })),
  ]
  const seen = new Set<string>()
  for (const item of checks) {
    if (seen.has(item.real)) continue
    seen.add(item.real)
    const bytes = await readFile(item.real).catch(() => undefined)
    if (!bytes || sha256(bytes) !== item.hash)
      throw new StudyError(
        'RUST_TEST_BUILD_FAILED',
        `Source file "${item.path}" changed while Cargo compiled the test binary; start a new run.`,
        undefined,
        undefined,
        undefined,
        { reason: 'source-changed', path: item.path },
      )
  }
}

/** Resolves and verifies that a compiled executable lies strictly inside Cargo's target directory and is readable/executable. */
async function verifyCompiledExecutable(
  rawExecutable: string,
  targetDirectory: string,
): Promise<{ executable: string; executableSha256: string }> {
  const canonicalTarget = await realpath(targetDirectory).catch(() => undefined)
  const canonicalExe = await realpath(rawExecutable).catch(() => undefined)
  if (
    !canonicalTarget ||
    !canonicalExe ||
    !isInsideFolder(canonicalTarget, canonicalExe)
  )
    throw new StudyError(
      'RUST_TEST_SOURCE_REFUSED',
      'Compiled Rust test executable resolved outside Cargo target_directory.',
      undefined,
      undefined,
      undefined,
      { reason: 'binary-outside-target' },
    )
  const mode =
    process.platform === 'win32' ? fsConstants.R_OK : fsConstants.X_OK
  await access(canonicalExe, mode).catch(() => {
    throw new StudyError(
      'RUST_TEST_BUILD_FAILED',
      'Compiled Rust test binary is not executable.',
      undefined,
      undefined,
      undefined,
      { reason: 'artifact-missing' },
    )
  })
  const bytes = await readFile(canonicalExe)
  return { executable: canonicalExe, executableSha256: sha256(bytes) }
}

/**
 * Re-verifies that the compiled Rust test executable has not changed on disk between `--list` verification and `codebook-lldb` launch.
 *
 * Why it exists: another build running concurrently could overwrite or remove the test binary between test listing and debugger launch.
 * Called by {@link OwnedRustTestRun} immediately before launching `codebook-lldb`.
 *
 * @param executable - Canonical path returned by {@link buildAndVerifyRustTestBinary}.
 * @param expectedSha256 - SHA-256 recorded after build.
 * @throws `RUST_TEST_FAILED` (`reason: 'binary-changed'`) when bytes differ or the binary vanished.
 */
export async function verifyRustBinaryIdentity(
  executable: string,
  expectedSha256: string,
): Promise<void> {
  const bytes = await readFile(executable).catch(() => undefined)
  if (!bytes || sha256(bytes) !== expectedSha256)
    throw new StudyError(
      'RUST_TEST_FAILED',
      'Compiled Rust test binary changed before launch; start a new run.',
      undefined,
      undefined,
      undefined,
      { reason: 'binary-changed' },
    )
}

/** Ranks up to 8 candidate test names sharing tokens with `testName` for `RUST_TEST_NOT_FOUND` guidance. */
function suggestClosestTests(
  allTests: readonly string[],
  testName: string,
): string[] {
  const needle =
    testName.split('::').at(-1)?.toLowerCase() ?? testName.toLowerCase()
  const matching = allTests.filter((name) =>
    name.toLowerCase().includes(needle),
  )
  return (matching.length > 0 ? matching : allTests).slice(
    0,
    MAX_SUGGESTED_TESTS,
  )
}

/** Runs `<executable> --list --format terse` with the test's own environment and folder (a binary linked to a Rust dynamic library starts only with Cargo's library path) to prove the exact declared `testName` exists in the compiled test binary. */
async function verifyTestListed(
  executable: string,
  plan: RustTestExecutionPlan,
  launch: RustTestLaunchEnvironment,
  signal: AbortSignal,
  deps: BuildRustBinaryDependencies,
): Promise<void> {
  const listedTests: string[] = []
  let exactMatch = false
  const expectedLine = `${plan.testName}: test`
  const end = await runRustCommand({
    executable,
    arguments: ['--list', '--format', 'terse'],
    cwd: launch.cwd,
    environment: launch.environment,
    timeoutMs: RUST_TEST_LIST_TIMEOUT_MS,
    signal,
    maxLineBytes: LIST_MAX_LINE_BYTES,
    maxStdoutBytes: LIST_MAX_STDOUT_BYTES,
    onStdoutLine(line) {
      if (line === expectedLine) exactMatch = true
      if (line.endsWith(': test'))
        listedTests.push(line.slice(0, -': test'.length))
    },
    spawner: deps.spawner,
    clock: deps.clock,
  })
  if (end.ending === 'cancelled')
    throw new StudyError(
      'RUST_TEST_BUILD_FAILED',
      'Rust test listing was cancelled.',
      undefined,
      undefined,
      undefined,
      { reason: 'cancelled', cleanupConfirmed: end.treeEnded },
    )
  if (end.ending !== 'exited' || end.exit?.code !== 0 || !end.treeEnded)
    throw new StudyError(
      'RUST_TEST_BUILD_FAILED',
      `Failed to list tests from compiled Rust binary (${end.ending}).`,
      undefined,
      undefined,
      undefined,
      {
        reason: end.treeEnded ? 'build-error' : 'cleanup-unconfirmed',
        cleanupConfirmed: end.treeEnded,
      },
    )
  if (!exactMatch)
    throw new StudyError(
      'RUST_TEST_NOT_FOUND',
      `Rust test "${plan.testName}" was not found in target ${plan.packageName} (${plan.target.kind}:${plan.target.name}).`,
      undefined,
      undefined,
      undefined,
      {
        testName: plan.testName,
        candidates: suggestClosestTests(listedTests, plan.testName),
      },
    )
}

/**
 * Turns a build that did not exit cleanly into its `RUST_TEST_BUILD_FAILED`: cancelled, timed out, stopped for output over its bounds, or Cargo's own failure with its last stderr lines.
 * Called by {@link buildAndVerifyRustTestBinary}.
 * @param end - How `cargo test --no-run` ended.
 * @param plan - The sealed plan the sentence names.
 * @returns The error, or `undefined` when Cargo exited 0 and its tree is gone.
 * @example buildFailureOf({ ending: 'timeout', exit: undefined, treeEnded: true, stderrTail: [] }, plan)?.details // => { reason: 'timeout', cleanupConfirmed: true }
 */
function buildFailureOf(
  end: RustCommandEnd,
  plan: RustTestExecutionPlan,
): StudyError | undefined {
  const target = `${plan.packageName} (${plan.target.kind}:${plan.target.name})`
  if (end.ending === 'cancelled')
    return buildFailed(end, 'Cargo test compilation was cancelled.', {
      reason: 'cancelled',
    })
  if (end.ending === 'timeout')
    return buildFailed(
      end,
      `Cargo test compilation timed out after ${RUST_TEST_BUILD_TIMEOUT_MS / 1000} s; the test did not run.`,
      { reason: 'timeout' },
    )
  if (end.ending === 'stdout-limit')
    return buildFailed(
      end,
      `Cargo wrote more build messages for ${target} than Codebook reads (one message over ${CARGO_JSON_MAX_LINE_BYTES} bytes or ${CARGO_JSON_MAX_STDOUT_BYTES} bytes in all), so Codebook ended the build; the test did not run.`,
      { reason: end.treeEnded ? 'build-error' : 'cleanup-unconfirmed' },
    )
  return cargoExitFailureOf(end, target)
}

/**
 * Turns a build Cargo itself ended into its `RUST_TEST_BUILD_FAILED` with Cargo's last stderr lines, or nothing for a clean exit.
 * Called by {@link buildFailureOf} once the build was neither cancelled, timed out nor stopped for its output.
 * @param end - How `cargo test --no-run` ended.
 * @param target - The package and target the sentence names, as `fallow-types (lib:fallow_types)`.
 * @returns The error with `exitCode` (`null` without one), or `undefined` when Cargo exited 0 and its tree is gone.
 * @example cargoExitFailureOf({ ending: 'exited', exit: { code: 101 }, treeEnded: true, stderrTail: ['error[E0425]'] }, target)?.message // => 'Cargo failed to compile fallow-types (lib:fallow_types): error[E0425]'
 */
function cargoExitFailureOf(
  end: RustCommandEnd,
  target: string,
): StudyError | undefined {
  if (end.exit?.code === 0 && end.treeEnded) return undefined
  const tail = end.stderrTail.slice(-6).join(' | ')
  return buildFailed(
    end,
    `Cargo failed to compile ${target}${tail ? `: ${tail}` : '.'}`,
    {
      reason: end.treeEnded ? 'build-error' : 'cleanup-unconfirmed',
      exitCode: end.exit?.code ?? null,
    },
  )
}

/**
 * Builds one `RUST_TEST_BUILD_FAILED` of a build that did not exit cleanly, its details closed by whether the build's process tree is gone.
 * Called by {@link buildFailureOf} and {@link cargoExitFailureOf}.
 * @param end - How `cargo test --no-run` ended.
 * @param message - The sentence the learner reads.
 * @param details - The failure's own details, as `{ reason: 'timeout' }`.
 * @returns The error, with `cleanupConfirmed` after the given details.
 * @example buildFailed(end, 'Cargo test compilation was cancelled.', { reason: 'cancelled' }).details // => { reason: 'cancelled', cleanupConfirmed: true }
 */
function buildFailed(
  end: RustCommandEnd,
  message: string,
  details: Record<string, unknown>,
): StudyError {
  return new StudyError(
    'RUST_TEST_BUILD_FAILED',
    message,
    undefined,
    undefined,
    undefined,
    { ...details, cleanupConfirmed: end.treeEnded },
  )
}

/**
 * Compiles the planned Cargo test target via `cargo test --no-run --message-format=json`, selects the exact matching test executable, re-verifies source hashes, asks Cargo for the test's own environment ({@link captureRustTestEnvironment}), and confirms `testName` via `<exe> --list --format terse`.
 *
 * Why it exists: channel-separated streaming JSON parsing handles arbitrarily chunked Cargo output without memory bloat, distinguishes identically named targets across workspace packages via `package_id` and canonical `src_path`, and prevents launching LLDB against missing tests or stale binaries.
 * Called by {@link OwnedRustTestRun} during preparation.
 *
 * @param toolchain - Verified `cargo` and `rustc` executable paths.
 * @param plan - Sealed {@link RustTestExecutionPlan}.
 * @param signal - Run cancellation signal.
 * @param deps - Injectable spawner/clock/env/platform for tests.
 * @returns Canonical executable path, SHA-256 identity, Cargo argv, and the environment and folder the debugger starts the test with.
 *
 * @example
 * ```ts
 * const built = await buildAndVerifyRustTestBinary({ cargo: '/usr/bin/cargo', rustc: '/usr/bin/rustc' }, plan, signal)
 * built.launch.cwd // => '/repo/crates/types'
 * ```
 */
export async function buildAndVerifyRustTestBinary(
  toolchain: { cargo: string; rustc: string },
  plan: RustTestExecutionPlan,
  signal: AbortSignal,
  deps: BuildRustBinaryDependencies = {},
): Promise<BuiltRustTestBinary> {
  const cargoArgs = [
    'test',
    '--no-run',
    '--message-format=json',
    ...cargoTestSelectionArgs(plan),
  ]
  const candidates: Array<{ srcPath: string; executable: string }> = []
  const end = await runRustCommand({
    executable: toolchain.cargo,
    arguments: cargoArgs,
    cwd: plan.workspace,
    environment: buildRustEnvironment(deps.env ?? process.env),
    timeoutMs: RUST_TEST_BUILD_TIMEOUT_MS,
    signal,
    maxLineBytes: CARGO_JSON_MAX_LINE_BYTES,
    maxStdoutBytes: CARGO_JSON_MAX_STDOUT_BYTES,
    onStdoutLine(line) {
      if (!line.startsWith('{')) return
      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(line)
      } catch {
        return
      }
      const artifact = cargoArtifactSchema.safeParse(parsedJson)
      if (
        !artifact.success ||
        !artifact.data.profile.test ||
        !artifact.data.executable
      )
        return
      if (artifact.data.package_id !== plan.packageId) return
      if (artifact.data.target.name !== plan.target.name) return
      if (
        !artifactMatchesTargetKind(artifact.data.target.kind, plan.target.kind)
      )
        return
      candidates.push({
        srcPath: artifact.data.target.src_path,
        executable: artifact.data.executable,
      })
    },
    spawner: deps.spawner,
    clock: deps.clock,
  })
  const failure = buildFailureOf(end, plan)
  if (failure) throw failure
  const matched: string[] = []
  for (const candidate of candidates) {
    const realSrc = await realpath(candidate.srcPath).catch(() => undefined)
    if (realSrc === plan.target.srcRealPath) matched.push(candidate.executable)
  }
  const uniqueExecutables = [...new Set(matched)]
  if (uniqueExecutables.length === 0)
    throw new StudyError(
      'RUST_TEST_BUILD_FAILED',
      `Cargo succeeded but emitted no matching test binary for ${plan.packageName} (${plan.target.kind}:${plan.target.name}).`,
      undefined,
      undefined,
      undefined,
      { reason: 'artifact-missing' },
    )
  if (uniqueExecutables.length > 1 || !uniqueExecutables[0])
    throw new StudyError(
      'RUST_TEST_BUILD_FAILED',
      `Cargo emitted multiple matching test binaries for ${plan.packageName} (${plan.target.kind}:${plan.target.name}).`,
      undefined,
      undefined,
      undefined,
      { reason: 'artifact-ambiguous' },
    )
  const { executable, executableSha256 } = await verifyCompiledExecutable(
    uniqueExecutables[0],
    plan.targetDirectory,
  )
  await recheckPlannedSourceHashes(plan)
  const captured = await captureRustTestEnvironment(
    {
      cargoExecutable: toolchain.cargo,
      rustcExecutable: toolchain.rustc,
      plan,
      executable,
      signal,
    },
    deps,
  )
  // Without a capture (Windows) the test starts as before: the allowlisted environment in its package folder.
  const launch = captured ?? {
    environment: buildRustEnvironment(deps.env ?? process.env),
    cwd: plan.packageRoot,
  }
  await verifyTestListed(executable, plan, launch, signal, deps)
  return { executable, executableSha256, cargoArgs, launch }
}
