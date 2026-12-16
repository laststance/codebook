import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import type * as SmolToml from 'smol-toml' with { 'resolution-mode': 'import' }

import {
  RUST_BIN_CARGO_CONFIG_MAX_BYTES,
  RUST_HOST_TRIPLE_MAX_CHARS,
  RUST_TOOLCHAIN_PROBE_MAX_LINE_BYTES,
  RUST_TOOLCHAIN_PROBE_MAX_STDOUT_BYTES,
  RUST_TOOLCHAIN_PROBE_TIMEOUT_MS,
} from '../constants'
import { EvidenceIntegrityError, StudyError } from '../errors'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import { buildRustEnvironment } from './buildRustEnvironment'
import { runRustCommand } from './runRustCommand'
import { systemErrorCode } from './systemErrorCode'

// smol-toml ships a CommonJS build beside its ESM one; `require` loads that build, and the VSIX build bundles it.
const { parse }: typeof SmolToml = require('smol-toml')

/** Strict host target triple pattern from `rustc -vV` (e.g. `aarch64-apple-darwin`, `x86_64-unknown-linux-gnu`). */
const HOST_TRIPLE_PATTERN = /^[A-Za-z0-9_]+(?:-[A-Za-z0-9_.]+){1,4}$/

/** Dependencies injectable into {@link probeRustHostTriple} and {@link inspectRustBinCargoConfig}. */
export type CargoConfigCheckDependencies = {
  spawner?: BuildSpawner
  clock?: BuildClock
  env?: NodeJS.ProcessEnv
  /** Overrides `os.homedir()` for Cargo home lookup in tests. */
  homeDirectory?: string
}

/**
 * Probes `rustc -vV` in `workspace` to read the host target triple (`host: <triple>`) of the active toolchain.
 *
 * Why it exists: knowing the exact host triple lets `rust-bin` reject cross-target `build.target` configurations before building and address `target.<hostTriple>.runner` specifically during environment capture.
 * Called by {@link buildAndVerifyRustBinBinary} and {@link planRustBinExecution}.
 *
 * @param rustcExecutable - Verified `rustc` path.
 * @param workspace - Canonical repository root.
 * @param signal - Cancellation signal.
 * @param deps - Injectable spawner/clock/env.
 * @returns The verified host target triple (for example `aarch64-apple-darwin`).
 * @throws `RUST_BIN_BUILD_FAILED` (`cancelled` or `environment-capture-failed` with `step: 'host-triple'`).
 * @example await probeRustHostTriple('/usr/bin/rustc', '/repo', signal) // => 'aarch64-apple-darwin'
 */
export async function probeRustHostTriple(
  rustcExecutable: string,
  workspace: string,
  signal: AbortSignal,
  deps: CargoConfigCheckDependencies = {},
): Promise<string> {
  let hostTriple: string | undefined
  const end = await runRustCommand({
    executable: rustcExecutable,
    arguments: ['-vV'],
    cwd: workspace,
    environment: buildRustEnvironment(deps.env ?? process.env),
    timeoutMs: RUST_TOOLCHAIN_PROBE_TIMEOUT_MS,
    signal,
    maxLineBytes: RUST_TOOLCHAIN_PROBE_MAX_LINE_BYTES,
    maxStdoutBytes: RUST_TOOLCHAIN_PROBE_MAX_STDOUT_BYTES,
    onStdoutLine(line) {
      if (!line.startsWith('host:')) return
      const candidate = line.slice('host:'.length).trim()
      if (
        candidate.length > 0 &&
        candidate.length <= RUST_HOST_TRIPLE_MAX_CHARS &&
        HOST_TRIPLE_PATTERN.test(candidate)
      )
        hostTriple = candidate
    },
    spawner: deps.spawner,
    clock: deps.clock,
  })
  if (end.ending === 'cancelled')
    throw new StudyError(
      'RUST_BIN_BUILD_FAILED',
      'Rust binary preparation was cancelled while probing the host Rust target.',
      undefined,
      undefined,
      undefined,
      { reason: 'cancelled', cleanupConfirmed: end.treeEnded },
    )
  if (
    end.ending !== 'exited' ||
    end.exit?.code !== 0 ||
    !end.treeEnded ||
    !hostTriple
  )
    throw new StudyError(
      'RUST_BIN_BUILD_FAILED',
      'Codebook could not read the host target triple from `rustc -vV`, so nothing was built or run.',
      undefined,
      undefined,
      undefined,
      {
        reason: 'environment-capture-failed',
        step: 'host-triple',
        sideEffects: 'none',
        cleanupConfirmed: end.treeEnded,
      },
    )
  return hostTriple
}

/**
 * Lists every Cargo configuration file path Cargo itself checks when invoked in `workspace`: `<dir>/.cargo/config.toml` and `<dir>/.cargo/config` walking up to the filesystem root, plus `$CARGO_HOME/config.toml` and `$CARGO_HOME/config`.
 *
 * @param workspace - Canonical repository root.
 * @param env - Process environment (for `CARGO_HOME`).
 * @param homeDirectory - User home directory fallback when `CARGO_HOME` is unset.
 * @returns Ordered, deduplicated config file paths from highest to lowest Cargo precedence.
 */
function cargoConfigCandidatePaths(
  workspace: string,
  env: NodeJS.ProcessEnv,
  homeDirectory: string,
): string[] {
  const candidates: string[] = []
  const seen = new Set<string>()
  const addPair = (cargoDir: string): void => {
    for (const fileName of ['config.toml', 'config']) {
      const fullPath = join(cargoDir, fileName)
      if (!seen.has(fullPath)) {
        seen.add(fullPath)
        candidates.push(fullPath)
      }
    }
  }
  let current = workspace
  for (;;) {
    addPair(join(current, '.cargo'))
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  const cargoHome = env.CARGO_HOME
    ? resolve(workspace, env.CARGO_HOME)
    : join(homeDirectory, '.cargo')
  addPair(cargoHome)
  return candidates
}

/** Checks whether a parsed Cargo config object declares any `target.*.runner` entry. */
function findConfiguredRunnerKey(
  parsed: Record<string, unknown>,
): string | undefined {
  const targetSection = parsed.target
  if (typeof targetSection !== 'object' || targetSection === null)
    return undefined
  for (const [key, value] of Object.entries(targetSection)) {
    if (
      typeof value === 'object' &&
      value !== null &&
      'runner' in value &&
      value.runner !== undefined
    )
      return key
  }
  return undefined
}

/** Checks an array `build.target` value against `hostTriple`. */
function findUnsupportedBuildTargetArray(
  rawTarget: readonly unknown[],
  hostTriple: string,
): string | undefined {
  const targets = rawTarget.filter(
    (entry): entry is string => typeof entry === 'string',
  )
  if (targets.length === 1 && targets[0] === hostTriple) return undefined
  return targets.join(', ') || 'multiple targets'
}

/** Extracts a configured non-host `build.target` description from a parsed Cargo config, or `undefined` when absent or matching `hostTriple`. */
function findUnsupportedBuildTarget(
  parsed: Record<string, unknown>,
  hostTriple: string,
): string | undefined {
  const buildSection = parsed.build
  if (typeof buildSection !== 'object' || buildSection === null)
    return undefined
  const rawTarget = (buildSection as Record<string, unknown>).target
  if (rawTarget === undefined) return undefined
  if (typeof rawTarget === 'string')
    return rawTarget === hostTriple ? undefined : rawTarget
  if (Array.isArray(rawTarget))
    return findUnsupportedBuildTargetArray(rawTarget, hostTriple)
  return 'unrecognized build.target'
}

/** Reads an optional file within `limit` bytes, returning `undefined` when it does not exist. */
async function readOptionalBoundedUtf8(
  filePath: string,
  limit: number,
): Promise<string | undefined> {
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(filePath, 'r')
  } catch (error) {
    const code = systemErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined
    throw error
  }
  try {
    const stats = await handle.stat()
    if (!stats.isFile())
      throw new EvidenceIntegrityError(
        'Cargo configuration is not a regular file.',
      )
    if (stats.size > limit)
      throw new EvidenceIntegrityError(
        `Cargo configuration exceeds ${limit} bytes.`,
      )
    const bytes = Buffer.alloc(Math.min(stats.size, limit) + 1)
    const result = await handle.read(bytes, 0, bytes.length, 0)
    if (result.bytesRead > limit || result.bytesRead !== stats.size)
      throw new EvidenceIntegrityError(
        'Cargo configuration changed while reading.',
      )
    return bytes.subarray(0, result.bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

/** Parses one existing Cargo config file safely, refusing oversized, unreadable, malformed, or `include`-delegating config files fail-closed. */
async function parseExistingCargoConfig(
  filePath: string,
): Promise<Record<string, unknown> | undefined> {
  let text: string | undefined
  try {
    text = await readOptionalBoundedUtf8(
      filePath,
      RUST_BIN_CARGO_CONFIG_MAX_BYTES,
    )
  } catch (error) {
    const detail =
      error instanceof EvidenceIntegrityError
        ? error.message
        : `could not be read (${systemErrorCode(error) || 'unknown error'})`
    throw new StudyError(
      'RUST_BIN_SOURCE_REFUSED',
      `A Cargo configuration file could not be verified safely (${detail}). Nothing was built or run.`,
      undefined,
      undefined,
      undefined,
      { reason: 'cargo-config-unreadable', sideEffects: 'none' },
    )
  }
  if (text === undefined) return undefined
  let parsed: Record<string, unknown>
  try {
    parsed = parse(text, { integersAsBigInt: 'asNeeded' })
  } catch {
    throw new StudyError(
      'RUST_BIN_SOURCE_REFUSED',
      'A Cargo configuration file does not parse as valid TOML, so Codebook could not verify its runner and build.target settings safely. Nothing was built or run.',
      undefined,
      undefined,
      undefined,
      { reason: 'cargo-config-unreadable', sideEffects: 'none' },
    )
  }
  if (parsed.include !== undefined)
    throw new StudyError(
      'RUST_BIN_SOURCE_REFUSED',
      'A Cargo configuration file uses `include`, which Codebook cannot verify safely for runner and build.target settings in this version. Nothing was built or run.',
      undefined,
      undefined,
      undefined,
      { reason: 'cargo-config-unreadable', sideEffects: 'none' },
    )
  return parsed
}

/**
 * Inspects every Cargo configuration file Cargo discovers from `workspace` (walking up ancestors and `$CARGO_HOME`) BEFORE building or running `cargo run`.
 *
 * Why it exists: prevents two critical hazards before any side effect occurs: (1) a workspace or user `[target.<triple>].runner` taking precedence during `cargo run` environment capture and executing the binary outside `codebook-lldb`; (2) a non-host `[build].target` compiling a cross-target binary that local `lldb-dap` cannot execute.
 * Called by {@link planRustBinExecution} (before confirmation) and again by {@link buildAndVerifyRustBinBinary} (before building/capturing).
 *
 * @param workspace - Canonical repository root.
 * @param hostTriple - Verified host target triple from {@link probeRustHostTriple}.
 * @param deps - Optional environment/home overrides for tests.
 * @throws
 * - `RUST_BIN_BUILD_FAILED` (`reason: 'workspace-runner'`, `sideEffects: 'none'`) when any Cargo config defines `target.*.runner`
 * - `RUST_BIN_SOURCE_REFUSED` (`reason: 'cross-target'`, `sideEffects: 'none'`) when any Cargo config defines a non-host `build.target`
 * - `RUST_BIN_SOURCE_REFUSED` (`reason: 'cargo-config-unreadable'`, `sideEffects: 'none'`) when a Cargo config exists but cannot be read or parsed
 * @example
 * await assertSafeRustBinCargoConfig('/repo', 'aarch64-apple-darwin')
 */
export async function assertSafeRustBinCargoConfig(
  workspace: string,
  hostTriple: string,
  deps: CargoConfigCheckDependencies = {},
): Promise<void> {
  const env = deps.env ?? process.env
  const home = deps.homeDirectory ?? homedir()
  const candidates = cargoConfigCandidatePaths(workspace, env, home)
  for (const filePath of candidates) {
    const parsed = await parseExistingCargoConfig(filePath)
    if (!parsed) continue
    const runnerKey = findConfiguredRunnerKey(parsed)
    if (runnerKey !== undefined)
      throw new StudyError(
        'RUST_BIN_BUILD_FAILED',
        `Cargo configuration sets a custom target runner (\`target.${runnerKey}.runner\`), which this version of Codebook does not run. Nothing was built or run.`,
        undefined,
        undefined,
        undefined,
        {
          reason: 'workspace-runner',
          stage: 'cargo-config',
          sideEffects: 'none',
        },
      )
    const crossTarget = findUnsupportedBuildTarget(parsed, hostTriple)
    if (crossTarget !== undefined)
      throw new StudyError(
        'RUST_BIN_SOURCE_REFUSED',
        `Cargo configuration sets \`build.target\` to "${crossTarget}" (host is "${hostTriple}"), which local LLDB cannot execute in this version. Nothing was built or run.`,
        undefined,
        undefined,
        undefined,
        {
          reason: 'cross-target',
          target: crossTarget,
          host: hostTriple,
          sideEffects: 'none',
        },
      )
  }
}
