import { mkdtemp, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import { RUST_TOOLCHAIN_PROBE_TIMEOUT_MS } from '../constants'
import type {
  MacDeveloperModeState,
  RustToolchainStatus,
} from '../rustTestRuntimeTypes'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import {
  buildRustEnvironment,
  resolveRustPrettyPrinterImport,
} from './buildRustEnvironment'
import { runRustCommand } from './runRustCommand'

/** Maximum bytes accepted from a single tool version or path probe line. */
const PROBE_MAX_LINE_BYTES = 16_384
const PROBE_MAX_STDOUT_BYTES = 65_536

/** Injectable probe runner for testing toolchain detection without spawning real OS binaries. `timedOut` says the program ran but did not finish in time, which is not the same as a missing program. */
export type RustToolProbe = (
  program: string,
  args: readonly string[],
  cwd: string,
) => Promise<{ ok: boolean; stdout: string; timedOut?: boolean }>

/** What the version probes of one tool found: the tool, or why none of its candidate paths answered. */
type RustToolLookup =
  | { status: 'found'; executable: string; version: string }
  | { status: 'missing' }
  | { status: 'timed-out' }

/** Dependencies injectable into {@link probeRustToolchain}. */
export type ResolveRustToolchainDependencies = {
  probe?: RustToolProbe
  platform?: NodeJS.Platform
  home?: string
  env?: NodeJS.ProcessEnv
  fileExists?: (path: string) => Promise<boolean>
  spawner?: BuildSpawner
  clock?: BuildClock
}

/** Checks whether a filesystem path exists as a regular file. */
async function defaultFileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

/** Runs one short isolated tool probe using `runRustCommand` with restricted Rust environment. */
function createDefaultProbe(
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  spawner?: BuildSpawner,
  clock?: BuildClock,
): RustToolProbe {
  return async (program, args, cwd) => {
    const lines: string[] = []
    const end = await runRustCommand({
      executable: program,
      arguments: args,
      cwd,
      environment: env,
      timeoutMs: RUST_TOOLCHAIN_PROBE_TIMEOUT_MS,
      signal,
      maxLineBytes: PROBE_MAX_LINE_BYTES,
      maxStdoutBytes: PROBE_MAX_STDOUT_BYTES,
      onStdoutLine(line) {
        lines.push(line)
      },
      spawner,
      clock,
    })
    return {
      ok: end.ending === 'exited' && end.exit?.code === 0 && end.treeEnded,
      stdout: lines.join('\n').trim(),
      timedOut: end.ending === 'timeout',
    }
  }
}

/** Returns candidate executable paths for a Cargo/Rustup binary (PATH first, then `~/.cargo/bin`). */
function cargoBinaryCandidates(
  name: string,
  home: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): string[] {
  const exe = platform === 'win32' ? `${name}.exe` : name
  const cargoHome = env.CARGO_HOME || join(home, '.cargo')
  const candidates = [exe, join(cargoHome, 'bin', exe)]
  const fallback = join(home, '.cargo', 'bin', exe)
  if (!candidates.includes(fallback)) candidates.push(fallback)
  return candidates
}

/**
 * Finds the first executable candidate whose `--version` succeeds.
 * @returns The tool; `timed-out` when a candidate ran but did not answer in time (a busy machine, not a missing tool); `missing` otherwise.
 * @example await findToolByVersion(['cargo'], probe, '/tmp/probe') // => { status: 'found', executable: 'cargo', version: 'cargo 1.100.0 (…)' }
 */
async function findToolByVersion(
  candidates: readonly string[],
  probe: RustToolProbe,
  cwd: string,
): Promise<RustToolLookup> {
  let didAnyTimeOut = false
  for (const candidate of candidates) {
    const result = await probe(candidate, ['--version'], cwd)
    const firstLine = result.stdout.split('\n')[0]?.trim() ?? ''
    if (result.ok && firstLine.length > 0 && firstLine.length <= 200)
      return { status: 'found', executable: candidate, version: firstLine }
    if (result.timedOut) didAnyTimeOut = true
  }
  return { status: didAnyTimeOut ? 'timed-out' : 'missing' }
}

/** The sentence for a tool whose version probe ran out of time: the tool may be installed, so no install advice. */
function toolTimedOutSentence(tool: string): string {
  return `\`${tool} --version\` did not answer within ${RUST_TOOLCHAIN_PROBE_TIMEOUT_MS / 1000} s; the machine may be busy. Start the run again.`
}

/** Resolves `lldb-dap` across macOS (xcrun / Command Line Tools / Xcode / PATH), Linux, and Windows. */
async function findLldbDap(
  probe: RustToolProbe,
  cwd: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Promise<RustToolLookup> {
  const candidates: string[] = []
  if (platform === 'darwin') {
    const xcrun = await probe('/usr/bin/xcrun', ['--find', 'lldb-dap'], cwd)
    const found = xcrun.stdout.split('\n')[0]?.trim()
    if (xcrun.ok && found && isAbsolute(found)) candidates.push(found)
    candidates.push(
      '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
      '/Applications/Xcode.app/Contents/Developer/usr/bin/lldb-dap',
      'lldb-dap',
    )
  } else if (platform === 'win32') {
    candidates.push('lldb-dap.exe')
    const programFiles = env.ProgramFiles || 'C:\\Program Files'
    candidates.push(join(programFiles, 'LLVM', 'bin', 'lldb-dap.exe'))
  } else {
    candidates.push(
      'lldb-dap',
      'lldb-dap-21',
      'lldb-dap-20',
      'lldb-dap-19',
      'lldb-dap-18',
      'lldb-vscode',
    )
  }
  return findToolByVersion(candidates, probe, cwd)
}

/** Checks macOS Developer Mode (`DevToolsSecurity -status`) so disabled Developer Mode fails fast instead of hanging `lldb-dap`. */
async function checkMacDeveloperMode(
  probe: RustToolProbe,
  cwd: string,
): Promise<MacDeveloperModeState> {
  const res = await probe('/usr/sbin/DevToolsSecurity', ['-status'], cwd)
  if (!res.ok) return 'unknown'
  const lower = res.stdout.toLowerCase()
  if (lower.includes('currently enabled')) return 'enabled'
  if (lower.includes('currently disabled')) return 'disabled'
  return 'unknown'
}

/**
 * Probes passive Rust toolchain prerequisites (`cargo`, `rustc`, `lldb-dap`, macOS `DevToolsSecurity`, and root `Cargo.toml` presence) without running any repository build or `cargo metadata` command.
 *
 * Why it exists: `codebook_status` must report whether `rust-test` can run on this machine without executing workspace-controlled Cargo hooks or untrusted `Cargo.toml` code.
 * Called by `StudyEnvironment` for `codebook_status` and by `OwnedRustTestRun` before preparing a run.
 *
 * @param workspace - Opened repository root (used only for a passive `stat` of `Cargo.toml`).
 * @param signal - Aborts probes if the caller cancels.
 * @param deps - Injectable dependencies for deterministic tests.
 * @returns Structured {@link RustToolchainStatus}.
 *
 * @example
 * ```ts
 * const status = await probeRustToolchain('/repo', controller.signal)
 * // => { ready: true, missing: [], cargoVersion: 'cargo 1.100.1 ...', ... }
 * ```
 */
export async function probeRustToolchain(
  workspace: string,
  signal: AbortSignal = new AbortController().signal,
  deps: ResolveRustToolchainDependencies = {},
): Promise<RustToolchainStatus> {
  const platform = deps.platform ?? process.platform
  const home = deps.home ?? homedir()
  const inheritedEnv = deps.env ?? process.env
  const restrictedEnv = buildRustEnvironment(inheritedEnv)
  const fileExists = deps.fileExists ?? defaultFileExists
  const hasCargoManifest = await fileExists(join(workspace, 'Cargo.toml'))
  const probeFolder = deps.probe
    ? tmpdir()
    : await mkdtemp(join(tmpdir(), 'codebook-rust-probe-'))
  const probe =
    deps.probe ??
    createDefaultProbe(restrictedEnv, signal, deps.spawner, deps.clock)
  try {
    const [cargo, rustc, lldbDap, developerMode] = await Promise.all([
      findToolByVersion(
        cargoBinaryCandidates('cargo', home, platform, inheritedEnv),
        probe,
        probeFolder,
      ),
      findToolByVersion(
        cargoBinaryCandidates('rustc', home, platform, inheritedEnv),
        probe,
        probeFolder,
      ),
      findLldbDap(probe, probeFolder, platform, inheritedEnv),
      platform === 'darwin'
        ? checkMacDeveloperMode(probe, probeFolder)
        : Promise.resolve(undefined),
    ])
    const missing: string[] = []
    if (cargo.status === 'timed-out')
      missing.push(toolTimedOutSentence('cargo'))
    else if (cargo.status === 'missing')
      missing.push(
        'Install Cargo (https://rustup.rs) so `cargo` is on PATH or in ~/.cargo/bin.',
      )
    if (rustc.status === 'timed-out')
      missing.push(toolTimedOutSentence('rustc'))
    else if (rustc.status === 'missing')
      missing.push(
        'Install rustc (https://rustup.rs) so `rustc` is on PATH or in ~/.cargo/bin.',
      )
    if (lldbDap.status === 'timed-out')
      missing.push(toolTimedOutSentence('lldb-dap'))
    else if (lldbDap.status === 'missing')
      missing.push(
        platform === 'darwin'
          ? 'Install Xcode Command Line Tools (`xcode-select --install`) so `lldb-dap` is available.'
          : 'Install LLVM `lldb-dap` on PATH so Codebook can debug Rust tests.',
      )
    if (developerMode === 'disabled')
      missing.push(
        'macOS Developer Mode is disabled (`DevToolsSecurity -status`). Run `sudo DevToolsSecurity -enable` or authorize Developer Tools so `lldb-dap` can pause Rust processes without hanging.',
      )
    if (!hasCargoManifest)
      missing.push('The opened workspace has no root Cargo.toml.')
    return {
      ready: missing.length === 0,
      missing,
      ...(cargo.status === 'found' ? { cargoVersion: cargo.version } : {}),
      ...(rustc.status === 'found' ? { rustcVersion: rustc.version } : {}),
      ...(lldbDap.status === 'found'
        ? { lldbDapVersion: lldbDap.version }
        : {}),
      hasCargoManifest,
      ...(developerMode !== undefined ? { developerMode } : {}),
      executables: {
        ...(cargo.status === 'found' ? { cargo: cargo.executable } : {}),
        ...(rustc.status === 'found' ? { rustc: rustc.executable } : {}),
        ...(lldbDap.status === 'found' ? { lldbDap: lldbDap.executable } : {}),
      },
    }
  } finally {
    if (!deps.probe)
      await rm(probeFolder, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Resolves the active workspace toolchain's `rustc --print sysroot` and verifies its `lldb_lookup.py` pretty-printer script.
 *
 * Why it exists: running `rustc --print sysroot` inside the trusted workspace honors `rust-toolchain.toml` so pretty-printers match the exact Rust compiler used by `cargo test`.
 * Called by {@link OwnedRustTestRun} during trusted run preparation before launching `codebook-lldb`.
 *
 * @param rustcExecutable - Verified `rustc` path from {@link probeRustToolchain}.
 * @param workspace - Trusted opened repository root.
 * @param signal - Run cancellation signal.
 * @param deps - Injectable spawner/clock/env for tests.
 * @returns Verified script path and safe `initCommand`, or `undefined` when unavailable.
 *
 * @example
 * ```ts
 * await resolveWorkspaceRustPrettyPrinter('/Users/u/.cargo/bin/rustc', '/repo', signal)
 * // => { scriptPath: '.../lldb_lookup.py', initCommand: 'command script import "..."' }
 * ```
 */
export async function resolveWorkspaceRustPrettyPrinter(
  rustcExecutable: string,
  workspace: string,
  signal: AbortSignal,
  deps: Pick<
    ResolveRustToolchainDependencies,
    'platform' | 'env' | 'spawner' | 'clock' | 'probe'
  > = {},
): Promise<{ scriptPath: string; initCommand: string } | undefined> {
  if (signal.aborted) return undefined
  const env = buildRustEnvironment(deps.env ?? process.env)
  const probe =
    deps.probe ?? createDefaultProbe(env, signal, deps.spawner, deps.clock)
  const result = await probe(rustcExecutable, ['--print', 'sysroot'], workspace)
  const sysroot = result.stdout.split('\n')[0]?.trim()
  if (!result.ok || !sysroot) return undefined
  return resolveRustPrettyPrinterImport(sysroot, deps.platform)
}
