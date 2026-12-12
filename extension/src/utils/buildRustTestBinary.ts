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
import { isInsideFolder } from './isInsideFolder'
import type { RustTestExecutionPlan } from './planRustTestExecution'
import { runRustCommand } from './runRustCommand'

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
}

/** Injectable dependencies for {@link buildAndVerifyRustTestBinary}. */
export type BuildRustBinaryDependencies = {
  spawner?: BuildSpawner
  clock?: BuildClock
  env?: NodeJS.ProcessEnv
}

/**
 * Constructs the strict shell-free Cargo argv for compiling one planned Rust test target.
 * Each package that owns the test file or a stop gets `--config profile.test.package.<name>.debug=true`: a repository may turn debug information off for its tests (`[profile.test] debug = false`, as `fallow-rs/fallow` does), and a binary without it binds no source breakpoint. The override names those packages only, so Cargo keeps every dependency it already compiled.
 * @param plan - The sealed plan; its package names passed {@link CARGO_NAME_PATTERN}, so each is a bare TOML key.
 * @returns The argv after `cargo`.
 * @example cargoTestBuildArgs(plan) // => ['test', '--no-run', '--message-format=json', '--package', 'fallow-types', '--lib', '--config', 'profile.test.package.fallow-types.debug=true']
 */
function cargoTestBuildArgs(plan: RustTestExecutionPlan): string[] {
  const targetArgs =
    plan.target.kind === 'lib'
      ? ['--lib']
      : plan.target.kind === 'bin'
        ? ['--bin', plan.target.name]
        : ['--test', plan.target.name]
  return [
    'test',
    '--no-run',
    '--message-format=json',
    '--package',
    plan.packageName,
    ...targetArgs,
    ...plan.debugInfoPackages.flatMap((packageName) => [
      '--config',
      `profile.test.package.${packageName}.debug=true`,
    ]),
  ]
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

/** Runs `<executable> --list --format terse` to prove the exact declared `testName` exists in the compiled test binary. */
async function verifyTestListed(
  executable: string,
  plan: RustTestExecutionPlan,
  signal: AbortSignal,
  deps: BuildRustBinaryDependencies,
): Promise<void> {
  const listedTests: string[] = []
  let exactMatch = false
  const expectedLine = `${plan.testName}: test`
  const end = await runRustCommand({
    executable,
    arguments: ['--list', '--format', 'terse'],
    cwd: plan.packageRoot,
    environment: buildRustEnvironment(deps.env ?? process.env),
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
 * Compiles the planned Cargo test target via `cargo test --no-run --message-format=json`, selects the exact matching test executable, re-verifies source hashes, and confirms `testName` via `<exe> --list --format terse`.
 *
 * Why it exists: channel-separated streaming JSON parsing handles arbitrarily chunked Cargo output without memory bloat, distinguishes identically named targets across workspace packages via `package_id` and canonical `src_path`, and prevents launching LLDB against missing tests or stale binaries.
 * Called by {@link OwnedRustTestRun} during preparation.
 *
 * @param cargoExecutable - Verified `cargo` executable path.
 * @param plan - Sealed {@link RustTestExecutionPlan}.
 * @param signal - Run cancellation signal.
 * @param deps - Injectable spawner/clock/env for tests.
 * @returns Canonical executable path, SHA-256 identity, and Cargo argv.
 *
 * @example
 * ```ts
 * const built = await buildAndVerifyRustTestBinary('/usr/bin/cargo', plan, signal)
 * ```
 */
export async function buildAndVerifyRustTestBinary(
  cargoExecutable: string,
  plan: RustTestExecutionPlan,
  signal: AbortSignal,
  deps: BuildRustBinaryDependencies = {},
): Promise<BuiltRustTestBinary> {
  const cargoArgs = cargoTestBuildArgs(plan)
  const candidates: Array<{ srcPath: string; executable: string }> = []
  const end = await runRustCommand({
    executable: cargoExecutable,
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
  if (end.ending === 'cancelled')
    throw new StudyError(
      'RUST_TEST_BUILD_FAILED',
      'Cargo test compilation was cancelled.',
      undefined,
      undefined,
      undefined,
      { reason: 'cancelled', cleanupConfirmed: end.treeEnded },
    )
  if (end.ending === 'timeout')
    throw new StudyError(
      'RUST_TEST_BUILD_FAILED',
      `Cargo test compilation timed out after ${RUST_TEST_BUILD_TIMEOUT_MS / 1000} s.`,
      undefined,
      undefined,
      undefined,
      { reason: 'timeout', cleanupConfirmed: end.treeEnded },
    )
  if (end.ending !== 'exited' || end.exit?.code !== 0 || !end.treeEnded) {
    const tail = end.stderrTail.slice(-6).join(' | ')
    throw new StudyError(
      'RUST_TEST_BUILD_FAILED',
      `Cargo failed to compile ${plan.packageName} (${plan.target.kind}:${plan.target.name})${tail ? `: ${tail}` : '.'}`,
      undefined,
      undefined,
      undefined,
      {
        reason: !end.treeEnded ? 'cleanup-unconfirmed' : 'build-error',
        exitCode: end.exit?.code ?? null,
        cleanupConfirmed: end.treeEnded,
      },
    )
  }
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
  await verifyTestListed(executable, plan, signal, deps)
  return { executable, executableSha256, cargoArgs }
}
