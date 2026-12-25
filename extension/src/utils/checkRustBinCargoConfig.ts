import { constants as fsConstants } from 'node:fs'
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
import type { CargoBuildListener } from './createCargoBuildReader'
import {
  firstRustCommandLimits,
  isRustupInstalling,
} from './firstRustCommandLimits'
import { readUpToLimit } from './readUpToLimit'
import { type RustCommandEnd, runRustCommand } from './runRustCommand'
import { systemErrorCode } from './systemErrorCode'

// smol-toml ships a CommonJS build beside its ESM one; `require` loads that build, and the VSIX build bundles it.
const { parse }: typeof SmolToml = require('smol-toml')

/** Strict host target triple pattern from `rustc -vV` (e.g. `aarch64-apple-darwin`, `x86_64-unknown-linux-gnu`). */
const HOST_TRIPLE_PATTERN = /^[A-Za-z0-9_]+(?:-[A-Za-z0-9_.]+){1,4}$/

/** Stage at which Cargo configuration is verified so refusal copy and `sideEffects` reflect whether Cargo already compiled. */
type CargoConfigCheckStage = 'pre-build' | 'post-build'

/** Dependencies injectable into {@link probeRustHostTriple} and {@link inspectRustBinCargoConfig}. */
type CargoConfigCheckDependencies = {
  spawner?: BuildSpawner
  clock?: BuildClock
  env?: NodeJS.ProcessEnv
  /** Hears rustup while it installs the toolchain the repository pins. */
  onBuild?: CargoBuildListener
  /** Overrides `os.homedir()` for Cargo home lookup in tests. */
  homeDirectory?: string
  /** Set `'post-build'` after `cargo build` has already run so refusals report `sideEffects: 'partial'`. */
  stage?: CargoConfigCheckStage
}

/** Adds what `rustc` or rustup said to the refusal of a host triple that could not be read, and what to do when a pinned toolchain is not installed. */
function hostTripleAdvice(end: RustCommandEnd): string {
  const line =
    end.stderrTail.find((entry) => entry.startsWith('error')) ??
    end.stderrTail.at(-1)
  const said = line ? ` It answered: ${line}.` : ''
  return isRustupInstalling(end.stderrTail) || /toolchain/.test(said)
    ? `${said} Ask the learner to run \`rustup show\` once in the repository's terminal so rustup installs the toolchain it pins, then start the run again.`
    : said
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
    ...firstRustCommandLimits(RUST_TOOLCHAIN_PROBE_TIMEOUT_MS, deps.onBuild),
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
  }).finally(() => deps.onBuild?.onEnd())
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
      `Codebook could not read the host target triple from \`rustc -vV\`, so nothing was built or run.${hostTripleAdvice(end)}`,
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
 * Lists every Cargo configuration directory Cargo checks when invoked in `workspace`: `<dir>/.cargo` walking up to the filesystem root, then `$CARGO_HOME` (deduplicated in Cargo precedence order, highest first).
 *
 * @param workspace - Canonical repository root.
 * @param env - Process environment (for `CARGO_HOME`).
 * @param homeDirectory - User home directory fallback when `CARGO_HOME` is unset.
 * @returns Ordered, deduplicated `.cargo` directory paths from highest to lowest Cargo precedence.
 */
function cargoConfigDirectories(
  workspace: string,
  env: NodeJS.ProcessEnv,
  homeDirectory: string,
): string[] {
  const dirs: string[] = []
  const seen = new Set<string>()
  const addDir = (cargoDir: string): void => {
    if (seen.has(cargoDir)) return
    seen.add(cargoDir)
    dirs.push(cargoDir)
  }
  let current = workspace
  for (;;) {
    addDir(join(current, '.cargo'))
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  const cargoHome = env.CARGO_HOME
    ? resolve(workspace, env.CARGO_HOME)
    : join(homeDirectory, '.cargo')
  addDir(cargoHome)
  return dirs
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

/** Parsed `build.target` declaration from one Cargo config file before hierarchy merging. */
type ParsedBuildTarget =
  | { kind: 'string'; value: string }
  | { kind: 'array'; values: string[] }
  | { kind: 'invalid'; label: string }

/** Extracts the raw `build.target` declaration from one parsed Cargo config, or `undefined` when absent. */
function extractBuildTarget(
  parsed: Record<string, unknown>,
): ParsedBuildTarget | undefined {
  const buildSection = parsed.build
  if (typeof buildSection !== 'object' || buildSection === null)
    return undefined
  const rawTarget = (buildSection as Record<string, unknown>).target
  if (rawTarget === undefined) return undefined
  if (typeof rawTarget === 'string') return { kind: 'string', value: rawTarget }
  if (Array.isArray(rawTarget)) {
    const strings = rawTarget.filter(
      (entry): entry is string => typeof entry === 'string',
    )
    return strings.length === rawTarget.length
      ? { kind: 'array', values: strings }
      : { kind: 'invalid', label: 'unrecognized build.target' }
  }
  return { kind: 'invalid', label: 'unrecognized build.target' }
}

/** Merges a lower-precedence `build.target` entry into the effective nearer value following Cargo's hierarchy rules (nearest scalar wins; arrays concatenate; mismatched scalar/array fails closed). */
function mergeBuildTarget(
  higher: ParsedBuildTarget | undefined,
  lower: ParsedBuildTarget | undefined,
): ParsedBuildTarget | undefined {
  if (!lower) return higher
  if (!higher) return lower
  if (higher.kind === 'invalid' || lower.kind === 'invalid')
    return { kind: 'invalid', label: 'unrecognized build.target' }
  if (higher.kind === 'string' && lower.kind === 'string') return higher
  if (higher.kind === 'array' && lower.kind === 'array')
    return { kind: 'array', values: [...higher.values, ...lower.values] }
  return { kind: 'invalid', label: 'mismatched build.target types' }
}

/** Normalizes Cargo's special `"host-tuple"` shorthand to `hostTriple`. */
function normalizeBuildTargetEntry(value: string, hostTriple: string): string {
  return value === 'host-tuple' ? hostTriple : value
}

/** Returns an unsupported target label when the merged effective `build.target` does not resolve solely to `hostTriple`. */
function unsupportedEffectiveBuildTarget(
  effective: ParsedBuildTarget | undefined,
  hostTriple: string,
): string | undefined {
  if (!effective) return undefined
  if (effective.kind === 'string') {
    const resolved = normalizeBuildTargetEntry(effective.value, hostTriple)
    return resolved === hostTriple ? undefined : effective.value
  }
  if (effective.kind === 'invalid') return effective.label
  const unique = [
    ...new Set(
      effective.values.map((entry) =>
        normalizeBuildTargetEntry(entry, hostTriple),
      ),
    ),
  ]
  if (unique.length === 1 && unique[0] === hostTriple) return undefined
  return unique.join(', ') || 'multiple targets'
}

/** Open flags that prevent blocking on a POSIX FIFO before `fstat()` can reject non-regular files. */
const NONBLOCK_READ_FLAGS =
  typeof fsConstants.O_NONBLOCK === 'number' && fsConstants.O_NONBLOCK !== 0
    ? fsConstants.O_RDONLY | fsConstants.O_NONBLOCK
    : 'r'

/** Reads an optional regular file within `limit` bytes without blocking on FIFOs, returning `undefined` when it does not exist. */
async function readOptionalBoundedUtf8(
  filePath: string,
  limit: number,
): Promise<string | undefined> {
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(filePath, NONBLOCK_READ_FLAGS)
  } catch (error) {
    const code = systemErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined
    if (code === 'ENXIO')
      throw new EvidenceIntegrityError(
        'Cargo configuration is not a regular file.',
      )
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
    // Read in a loop via `readUpToLimit` so legitimate POSIX short reads do not fail as concurrent changes while growth past `limit` still fails closed.
    const bytes = await readUpToLimit(handle, stats.size, limit)
    if (bytes === undefined)
      throw new EvidenceIntegrityError(
        `Cargo configuration exceeds ${limit} bytes.`,
      )
    return bytes.toString('utf8')
  } finally {
    await handle.close()
  }
}

/** Formats the stage-accurate side-effect sentence and metadata for Cargo config refusals. */
function configRefusalStageMeta(stage: CargoConfigCheckStage): {
  sentence: string
  sideEffects: 'none' | 'partial'
} {
  return stage === 'post-build'
    ? {
        sentence:
          'Cargo already compiled the binary (build scripts may have run), so debugger launch was refused and the binary did not run.',
        sideEffects: 'partial',
      }
    : { sentence: 'Nothing was built or run.', sideEffects: 'none' }
}

/** Parses one existing Cargo config file safely, refusing oversized, unreadable, malformed, or `include`-delegating config files fail-closed. */
async function parseExistingCargoConfig(
  filePath: string,
  stage: CargoConfigCheckStage,
): Promise<Record<string, unknown> | undefined> {
  const { sentence, sideEffects } = configRefusalStageMeta(stage)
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
      `A Cargo configuration file could not be verified safely (${detail}). ${sentence}`,
      undefined,
      undefined,
      undefined,
      { reason: 'cargo-config-unreadable', sideEffects },
    )
  }
  if (text === undefined) return undefined
  let parsed: Record<string, unknown>
  try {
    parsed = parse(text, { integersAsBigInt: 'asNeeded' })
  } catch {
    throw new StudyError(
      'RUST_BIN_SOURCE_REFUSED',
      `A Cargo configuration file does not parse as valid TOML, so Codebook could not verify its runner and build.target settings safely. ${sentence}`,
      undefined,
      undefined,
      undefined,
      { reason: 'cargo-config-unreadable', sideEffects },
    )
  }
  if (parsed.include !== undefined)
    throw new StudyError(
      'RUST_BIN_SOURCE_REFUSED',
      `A Cargo configuration file uses \`include\`, which Codebook cannot verify safely for runner and build.target settings in this version. ${sentence}`,
      undefined,
      undefined,
      undefined,
      { reason: 'cargo-config-unreadable', sideEffects },
    )
  return parsed
}

/** Reads the single active Cargo config file in one `.cargo` directory following Cargo's own precedence (extensionless `config` wins over `config.toml` when both exist). */
async function parseActiveDirectoryCargoConfig(
  cargoDir: string,
  stage: CargoConfigCheckStage,
): Promise<Record<string, unknown> | undefined> {
  const legacyConfig = await parseExistingCargoConfig(
    join(cargoDir, 'config'),
    stage,
  )
  if (legacyConfig !== undefined) return legacyConfig
  return parseExistingCargoConfig(join(cargoDir, 'config.toml'), stage)
}

/**
 * Inspects Cargo's effective configuration hierarchy from `workspace` (walking up ancestors and `$CARGO_HOME`, applying per-directory `config` over `config.toml` precedence and Cargo's `build.target` hierarchy merge) BEFORE building or running `cargo run`.
 *
 * Why it exists: prevents two critical hazards: (1) a workspace or user `[target.<triple>].runner` taking precedence during `cargo run` environment capture and executing the binary outside `codebook-lldb`; (2) an effective non-host `[build].target` compiling a cross-target binary that local `lldb-dap` cannot execute.
 * Called by {@link planRustBinExecution} (`pre-build`), {@link buildAndVerifyRustBinBinary} (`pre-build` and `post-build`), and {@link captureRustBinEnvironment} (`post-build` right before `cargo run`).
 *
 * @param workspace - Canonical repository root.
 * @param hostTriple - Verified host target triple from {@link probeRustHostTriple}.
 * @param deps - Optional environment/home overrides and check stage (`'pre-build'` or `'post-build'`).
 * @throws
 * - `RUST_BIN_BUILD_FAILED` (`reason: 'workspace-runner'`) when any active Cargo config defines `target.*.runner`
 * - `RUST_BIN_SOURCE_REFUSED` (`reason: 'cross-target'`) when the merged effective `build.target` is non-host
 * - `RUST_BIN_SOURCE_REFUSED` (`reason: 'cargo-config-unreadable'`) when an active Cargo config exists but cannot be read or parsed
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
  const stage = deps.stage ?? 'pre-build'
  const { sentence, sideEffects } = configRefusalStageMeta(stage)
  let effectiveTarget: ParsedBuildTarget | undefined
  for (const cargoDir of cargoConfigDirectories(workspace, env, home)) {
    const parsed = await parseActiveDirectoryCargoConfig(cargoDir, stage)
    if (!parsed) continue
    const runnerKey = findConfiguredRunnerKey(parsed)
    if (runnerKey !== undefined)
      throw new StudyError(
        'RUST_BIN_BUILD_FAILED',
        `Cargo configuration sets a custom target runner (\`target.${runnerKey}.runner\`), which this version of Codebook does not run. ${sentence}`,
        undefined,
        undefined,
        undefined,
        {
          reason: 'workspace-runner',
          stage: 'cargo-config',
          sideEffects,
        },
      )
    effectiveTarget = mergeBuildTarget(
      effectiveTarget,
      extractBuildTarget(parsed),
    )
  }
  const crossTarget = unsupportedEffectiveBuildTarget(
    effectiveTarget,
    hostTriple,
  )
  if (crossTarget !== undefined)
    throw new StudyError(
      'RUST_BIN_SOURCE_REFUSED',
      `Cargo configuration sets \`build.target\` to "${crossTarget}" (host is "${hostTriple}"), which local LLDB cannot execute in this version. ${sentence}`,
      undefined,
      undefined,
      undefined,
      {
        reason: 'cross-target',
        target: crossTarget,
        host: hostTriple,
        sideEffects,
      },
    )
}
