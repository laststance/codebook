import { mkdtemp, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import {
  MILLISECONDS_PER_SECOND,
  RUST_TOOLCHAIN_PROBE_MAX_LINE_BYTES,
  RUST_TOOLCHAIN_PROBE_MAX_STDOUT_BYTES,
  RUST_TOOLCHAIN_PROBE_TIMEOUT_MS,
  RUST_TOOLCHAIN_VERSION_LINE_MAX_CHARS,
} from '../constants'
import type {
  MacDeveloperModeState,
  RustToolchainStatus,
} from '../rustTestRuntimeTypes'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import {
  buildRustEnvironment,
  resolveRustPrettyPrinterCommands,
  type RustPrettyPrinterCommands,
} from './buildRustEnvironment'
import { findProgramOnPath } from './findProgramOnPath'
import { runRustCommand } from './runRustCommand'

/** Injectable probe runner for testing toolchain detection without spawning real OS binaries. `timedOut` says the program ran but did not finish in time, which is not the same as a missing program. */
export type RustToolProbe = (
  program: string,
  args: readonly string[],
  cwd: string,
) => Promise<{ ok: boolean; stdout: string; timedOut?: boolean }>

/** What the version probes of one tool found: the tool at the absolute path whose version answered, or why none of its candidate paths answered. */
type RustToolLookup =
  | { status: 'found'; executable: string; version: string }
  | { status: 'missing' }
  | { status: 'timed-out' }

/** Finds a program's bare name on `PATH` as an absolute path ({@link findProgramOnPath}), or `undefined` when no absolute `PATH` folder holds it. */
type ProgramLocator = (programName: string) => Promise<string | undefined>

/** Dependencies injectable into {@link probeRustToolchain}. */
export type ResolveRustToolchainDependencies = {
  probe?: RustToolProbe
  platform?: NodeJS.Platform
  home?: string
  env?: NodeJS.ProcessEnv
  fileExists?: (path: string) => Promise<boolean>
  /** Says whether a `PATH` candidate is a program file this user may start; {@link isProgramFile} by default. */
  isProgramFile?: (path: string) => Promise<boolean>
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
      maxLineBytes: RUST_TOOLCHAIN_PROBE_MAX_LINE_BYTES,
      maxStdoutBytes: RUST_TOOLCHAIN_PROBE_MAX_STDOUT_BYTES,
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

/**
 * Lists where a Cargo or rustup program may be: its bare name, found on `PATH` before its probe, then `$CARGO_HOME/bin` and `~/.cargo/bin`.
 * Called by {@link probeTools} for `cargo` and `rustc`; Windows never gets here ({@link statusWithoutProbing}).
 * @param name - The program's bare name.
 * @param home - The learner's home folder.
 * @param env - The editor's environment, for `CARGO_HOME`.
 * @returns The candidates in order, without a repeated path.
 * @example cargoBinaryCandidates('cargo', '/Users/u', {}) // => ['cargo', '/Users/u/.cargo/bin/cargo']
 */
function cargoBinaryCandidates(
  name: string,
  home: string,
  env: NodeJS.ProcessEnv,
): string[] {
  const cargoHome = env.CARGO_HOME || join(home, '.cargo')
  const candidates = [name, join(cargoHome, 'bin', name)]
  const fallback = join(home, '.cargo', 'bin', name)
  if (!candidates.includes(fallback)) candidates.push(fallback)
  return candidates
}

/**
 * Reads the version of a tool that prints it on one line (`cargo --version`, `rustc --version`): the first line.
 * Called by {@link findToolByVersion} by default, and by {@link lldbDapVersionOf} when no line names a version.
 * @param stdout - The trimmed output of `--version`.
 * @returns The first line, trimmed; empty for an empty output.
 * @example firstLineOf('cargo 1.100.0 (8f1c2a3b4 2026-11-14)') // => 'cargo 1.100.0 (8f1c2a3b4 2026-11-14)'
 */
function firstLineOf(stdout: string): string {
  return stdout.split('\n')[0]?.trim() ?? ''
}

/**
 * Reads the version of `lldb-dap --version`, whose first line is only a header (`lldb-dap: LLVM (http://llvm.org/):`); called by {@link findLldbDap} through {@link findToolByVersion}.
 * @param stdout - The trimmed output of `lldb-dap --version`.
 * @returns
 * - The first line that holds `version`, trimmed, followed by the `liblldb:` line's value in parentheses when there is one
 * - The first line ({@link firstLineOf}) when no line holds `version`
 * @example
 * lldbDapVersionOf('lldb-dap: LLVM (http://llvm.org/):\n  LLVM version 21.0.0\n  Optimized build.\nliblldb: lldb-2100.0.17.203\nApple Swift version 6.3.3') // => 'LLVM version 21.0.0 (lldb-2100.0.17.203)'
 * lldbDapVersionOf('lldb-dap 21.0.0') // => 'lldb-dap 21.0.0'
 */
function lldbDapVersionOf(stdout: string): string {
  const lines = stdout.split('\n').map((line) => line.trim())
  const versionLine = lines.find((line) => line.includes('version'))
  if (!versionLine) return firstLineOf(stdout)
  const liblldb = lines
    .find((line) => line.startsWith('liblldb:'))
    ?.slice('liblldb:'.length)
    .trim()
  return liblldb ? `${versionLine} (${liblldb})` : versionLine
}

/** How {@link findToolByVersion} probes candidates: the probe, the folder it runs them in, and how it finds a bare name on `PATH`. */
type ToolSearch = {
  probe: RustToolProbe
  /** The folder every probe runs in. */
  cwd: string
  locate: ProgramLocator
}

/**
 * Finds the first candidate whose `--version` succeeds, and keeps the absolute path that answered: a bare name is first found on `PATH` ({@link ProgramLocator}), so the later Cargo, rustc and `lldb-dap` calls of the run start that same file whatever folder they run in.
 * Called by {@link probeTools} for `cargo` and `rustc`, and by {@link findLldbDap}.
 * @param candidates - The programs to try, in order: absolute paths, or bare names to find on `PATH`.
 * @param search - The probe, its folder and the `PATH` lookup.
 * @param readVersion - Reads the version from the output: {@link firstLineOf} unless the tool prints a header first ({@link lldbDapVersionOf}).
 * @returns The tool at its absolute path; `timed-out` when a candidate ran but did not answer in time (a busy machine, not a missing tool); `missing` otherwise, also when no `PATH` folder holds a bare name.
 * @example await findToolByVersion(['cargo'], search, firstLineOf) // => { status: 'found', executable: '/Users/u/.cargo/bin/cargo', version: 'cargo 1.100.0 (…)' }
 */
async function findToolByVersion(
  candidates: readonly string[],
  search: ToolSearch,
  readVersion: (stdout: string) => string = firstLineOf,
): Promise<RustToolLookup> {
  let didAnyTimeOut = false
  for (const candidate of candidates) {
    const program = isAbsolute(candidate)
      ? candidate
      : await search.locate(candidate)
    // A bare name no absolute PATH folder holds is never started by that name.
    if (!program) continue
    const result = await search.probe(program, ['--version'], search.cwd)
    const version = readVersion(result.stdout)
    if (
      result.ok &&
      version.length > 0 &&
      version.length <= RUST_TOOLCHAIN_VERSION_LINE_MAX_CHARS
    )
      return { status: 'found', executable: program, version }
    if (result.timedOut) didAnyTimeOut = true
  }
  return { status: didAnyTimeOut ? 'timed-out' : 'missing' }
}

/** The sentence for a tool whose version probe ran out of time: the tool may be installed, so no install advice. */
function toolTimedOutSentence(tool: string): string {
  return `\`${tool} --version\` did not answer within ${RUST_TOOLCHAIN_PROBE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s; the machine may be busy. Start the run again.`
}

/** What the version probes found for each tool. */
type ProbedTools = {
  cargo: RustToolLookup
  rustc: RustToolLookup
  lldbDap: RustToolLookup
}

/** Why a Windows editor reads `rust-test` not ready: this version neither captures Cargo's environment nor debugs there. */
const WINDOWS_UNSUPPORTED_SENTENCE =
  'Rust test runs are not available on Windows in this version of Codebook.'

/** What `DevToolsSecurity -status` reporting disabled asks of the learner. */
const DEVELOPER_MODE_DISABLED_SENTENCE =
  'macOS Developer Mode is disabled (`DevToolsSecurity -status`). Run `sudo DevToolsSecurity -enable` or authorize Developer Tools so `lldb-dap` can pause Rust processes without hanging.'

/**
 * The sentence for one tool the probe did not find (its install step) or that did not answer in time (no install step).
 * @returns The sentence, or `undefined` when the tool was found.
 * @example missingToolSentence({ status: 'missing' }, 'cargo', 'Install Cargo.') // => 'Install Cargo.'
 */
function missingToolSentence(
  lookup: RustToolLookup,
  tool: string,
  installSentence: string,
): string | undefined {
  if (lookup.status === 'timed-out') return toolTimedOutSentence(tool)
  if (lookup.status === 'missing') return installSentence
  return undefined
}

/**
 * Lists what the machine lacks for `rust-test` in a Cargo workspace, one sentence each, in a fixed order: cargo, rustc, lldb-dap, Developer Mode.
 * Called by {@link probeRustToolchain}.
 * @returns The sentences; empty when everything is ready.
 * @example missingPrerequisites({ cargo, rustc, lldbDap: { status: 'missing' } }, 'linux', undefined) // => ['Install LLVM `lldb-dap` on PATH so Codebook can debug Rust tests.']
 */
function missingPrerequisites(
  tools: ProbedTools,
  platform: NodeJS.Platform,
  developerMode: MacDeveloperModeState | undefined,
): string[] {
  const sentences = [
    missingToolSentence(
      tools.cargo,
      'cargo',
      'Install Cargo (https://rustup.rs) so `cargo` is on PATH or in ~/.cargo/bin.',
    ),
    missingToolSentence(
      tools.rustc,
      'rustc',
      'Install rustc (https://rustup.rs) so `rustc` is on PATH or in ~/.cargo/bin.',
    ),
    missingToolSentence(
      tools.lldbDap,
      'lldb-dap',
      platform === 'darwin'
        ? 'Install Xcode Command Line Tools (`xcode-select --install`) so `lldb-dap` is available.'
        : 'Install LLVM `lldb-dap` on PATH so Codebook can debug Rust tests.',
    ),
    developerMode === 'disabled' ? DEVELOPER_MODE_DISABLED_SENTENCE : undefined,
  ]
  return sentences.filter((sentence) => sentence !== undefined)
}

/**
 * Assembles the toolchain status of a Cargo workspace: each found tool's version and program, never a program of a tool that was not found.
 * Called by {@link probeRustToolchain}.
 * @example toolchainStatus(tools, [], 'enabled').executables // => { cargo: '/Users/u/.cargo/bin/cargo', rustc: '/Users/u/.cargo/bin/rustc', lldbDap: '/Library/…/lldb-dap' }
 */
function toolchainStatus(
  tools: ProbedTools,
  missing: string[],
  developerMode: MacDeveloperModeState | undefined,
): RustToolchainStatus {
  const status: RustToolchainStatus = {
    ready: missing.length === 0,
    missing,
    hasCargoManifest: true,
    executables: {},
  }
  if (tools.cargo.status === 'found') {
    status.cargoVersion = tools.cargo.version
    status.executables.cargo = tools.cargo.executable
  }
  if (tools.rustc.status === 'found') {
    status.rustcVersion = tools.rustc.version
    status.executables.rustc = tools.rustc.executable
  }
  if (tools.lldbDap.status === 'found') {
    status.lldbDapVersion = tools.lldbDap.version
    status.executables.lldbDap = tools.lldbDap.executable
  }
  if (developerMode !== undefined) status.developerMode = developerMode
  return status
}

/** The `lldb-dap` names a Linux distribution installs on `PATH`, newest first, then the adapter's old name. */
const LINUX_LLDB_DAP_NAMES = [
  'lldb-dap',
  'lldb-dap-21',
  'lldb-dap-20',
  'lldb-dap-19',
  'lldb-dap-18',
  'lldb-vscode',
]

/**
 * Resolves `lldb-dap` on macOS (xcrun, Command Line Tools, Xcode, then `PATH`) and on Linux (its names on `PATH`); Windows never gets here ({@link statusWithoutProbing}).
 * Called by {@link probeTools}.
 * @param search - The probe, its folder and the `PATH` lookup.
 * @param platform - The editor host's system.
 * @returns The adapter at the absolute path whose version answered, or why none did.
 * @example await findLldbDap(search, 'darwin') // => { status: 'found', executable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap', version: '…' }
 */
async function findLldbDap(
  search: ToolSearch,
  platform: NodeJS.Platform,
): Promise<RustToolLookup> {
  if (platform !== 'darwin')
    return findToolByVersion(LINUX_LLDB_DAP_NAMES, search, lldbDapVersionOf)
  const candidates: string[] = []
  const xcrun = await search.probe(
    '/usr/bin/xcrun',
    ['--find', 'lldb-dap'],
    search.cwd,
  )
  const found = xcrun.stdout.split('\n')[0]?.trim()
  if (xcrun.ok && found && isAbsolute(found)) candidates.push(found)
  candidates.push(
    '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    '/Applications/Xcode.app/Contents/Developer/usr/bin/lldb-dap',
    'lldb-dap',
  )
  return findToolByVersion(candidates, search, lldbDapVersionOf)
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
 * Probes passive Rust toolchain prerequisites (`cargo`, `rustc`, `lldb-dap`, macOS `DevToolsSecurity`, and root `Cargo.toml` presence) without running any repository build or `cargo metadata` command. Windows is answered not ready with no file read, and a workspace without a root `Cargo.toml` from that one `stat`, both with no process and no folder ({@link statusWithoutProbing}).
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
  const answered = await statusWithoutProbing(
    workspace,
    platform,
    deps.fileExists ?? defaultFileExists,
  )
  if (answered) return answered
  const probeFolder = deps.probe
    ? tmpdir()
    : await mkdtemp(join(tmpdir(), 'codebook-rust-probe-'))
  const probe =
    deps.probe ??
    createDefaultProbe(
      buildRustEnvironment(deps.env ?? process.env),
      signal,
      deps.spawner,
      deps.clock,
    )
  try {
    return await probeTools(probe, probeFolder, platform, deps)
  } finally {
    if (!deps.probe)
      await rm(probeFolder, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Answers the toolchain status of a workspace that needs no tool probe, before any process or folder: Windows, where this version does not run Rust tests, and a workspace with no root `Cargo.toml`.
 * Called by {@link probeRustToolchain} first.
 * @param workspace - Opened repository root.
 * @param platform - The editor host's system.
 * @param fileExists - Whether a path is a regular file.
 * @returns
 * - On Windows: not ready with {@link WINDOWS_UNSUPPORTED_SENTENCE}, with no file read and so no `hasCargoManifest`
 * - Without a root `Cargo.toml`: not ready, `hasCargoManifest: false`, from that one `stat`
 * - `undefined` when the tools must be probed
 * @example await statusWithoutProbing('/repo', 'win32', fileExists) // => { ready: false, missing: ['Rust test runs are not available on Windows in this version of Codebook.'], executables: {} }
 */
async function statusWithoutProbing(
  workspace: string,
  platform: NodeJS.Platform,
  fileExists: (path: string) => Promise<boolean>,
): Promise<RustToolchainStatus | undefined> {
  // This version records Cargo's environment with a recorder built on Unix interfaces and debugs only on macOS and Linux: Windows is refused before any file or process, so it states no manifest fact.
  if (platform === 'win32')
    return {
      ready: false,
      missing: [WINDOWS_UNSUPPORTED_SENTENCE],
      executables: {},
    }
  // A workspace that is no Cargo workspace (every JavaScript repository `codebook_status` reads) costs no process and no folder.
  if (await fileExists(join(workspace, 'Cargo.toml'))) return undefined
  return {
    ready: false,
    missing: ['The opened workspace has no root Cargo.toml.'],
    hasCargoManifest: false,
    executables: {},
  }
}

/**
 * Probes `cargo`, `rustc`, `lldb-dap` and, on macOS, Developer Mode, and words what is missing; each tool found keeps the absolute path whose version answered.
 * Called by {@link probeRustToolchain} once a probe folder exists.
 * @param probe - The tool probe.
 * @param probeFolder - The folder every probe runs in.
 * @param platform - The editor host's system.
 * @param deps - The home folder, the editor environment (its `PATH` finds each bare program name) and the program check, when a test gives them.
 * @returns The toolchain status of a Cargo workspace.
 * @example await probeTools(probe, '/tmp/codebook-rust-probe-x', 'darwin', {}) // => { ready: true, missing: [], hasCargoManifest: true, … }
 */
async function probeTools(
  probe: RustToolProbe,
  probeFolder: string,
  platform: NodeJS.Platform,
  deps: Pick<
    ResolveRustToolchainDependencies,
    'home' | 'env' | 'isProgramFile'
  >,
): Promise<RustToolchainStatus> {
  const home = deps.home ?? homedir()
  const inheritedEnv = deps.env ?? process.env
  // The PATH the probes and the run's commands start with: buildRustEnvironment passes it on unchanged.
  const search: ToolSearch = {
    probe,
    cwd: probeFolder,
    locate: (programName) =>
      findProgramOnPath(programName, {
        platform,
        environment: inheritedEnv,
        isProgramFile: deps.isProgramFile,
      }),
  }
  const [cargo, rustc, lldbDap, developerMode] = await Promise.all([
    findToolByVersion(
      cargoBinaryCandidates('cargo', home, inheritedEnv),
      search,
    ),
    findToolByVersion(
      cargoBinaryCandidates('rustc', home, inheritedEnv),
      search,
    ),
    findLldbDap(search, platform),
    platform === 'darwin'
      ? checkMacDeveloperMode(probe, probeFolder)
      : Promise.resolve(undefined),
  ])
  const tools = { cargo, rustc, lldbDap }
  const missing = missingPrerequisites(tools, platform, developerMode)
  return toolchainStatus(tools, missing, developerMode)
}

/**
 * Resolves the active workspace toolchain's `rustc --print sysroot` and verifies its Rust formatters.
 *
 * Why it exists: running `rustc --print sysroot` inside the trusted workspace honors `rust-toolchain.toml` so pretty-printers match the exact Rust compiler used by `cargo test`.
 * Called by {@link OwnedRustTestRun} during trusted run preparation before launching `codebook-lldb`.
 *
 * @param rustcExecutable - Verified `rustc` path from {@link probeRustToolchain}.
 * @param workspace - Trusted opened repository root.
 * @param signal - Run cancellation signal.
 * @param deps - Injectable spawner/clock/env for tests.
 * @returns Verified script path and safe `initCommands` ({@link resolveRustPrettyPrinterCommands}), or `undefined` when unavailable.
 *
 * @example
 * ```ts
 * await resolveWorkspaceRustPrettyPrinter('/Users/u/.cargo/bin/rustc', '/repo', signal)
 * // => { scriptPath: '.../lldb_lookup.py', initCommands: ['command script import "..."'] }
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
): Promise<RustPrettyPrinterCommands | undefined> {
  if (signal.aborted) return undefined
  const env = buildRustEnvironment(deps.env ?? process.env)
  const probe =
    deps.probe ?? createDefaultProbe(env, signal, deps.spawner, deps.clock)
  const result = await probe(rustcExecutable, ['--print', 'sysroot'], workspace)
  const sysroot = result.stdout.split('\n')[0]?.trim()
  if (!result.ok || !sysroot) return undefined
  return resolveRustPrettyPrinterCommands(sysroot, deps.platform)
}
