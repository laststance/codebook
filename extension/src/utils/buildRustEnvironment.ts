import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'

import { INHERITED_VARIABLES } from './buildNodeTestEnvironment'

/** Certificate settings Cargo or a Rust test may need to reach local TLS services; they name files, never secrets. */
const RUST_CERTIFICATE_VARIABLES = [
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
] as const

/** Rust toolchain, macOS SDK and Windows system locator variables allowed into owned Cargo and `lldb-dap` processes; arbitrary editor secrets stay out. */
const RUST_TOOLCHAIN_VARIABLES = [
  'CARGO_HOME',
  'RUSTUP_HOME',
  'RUSTUP_TOOLCHAIN',
  'CARGO_TARGET_DIR',
  'DEVELOPER_DIR',
  'SDKROOT',
  'USERPROFILE',
  'LOCALAPPDATA',
  'SYSTEMROOT',
  'TEMP',
  'TMP',
] as const

/** Safe characters allowed in a sysroot file path quoted into an LLDB command: letters, marks and digits of any script (a rustup home under `~/開発`) and `_./ @+-`; quotes, backslashes on POSIX, backticks, semicolons, control characters and format characters such as text-direction marks are refused. */
const SAFE_POSIX_LLDB_PATH = /^[\p{L}\p{M}\p{N}_./ @+-]+$/u
const SAFE_WIN32_LLDB_PATH = /^[A-Za-z0-9_.:\\/ @+-]+$/

/** The LLDB commands that load one of the toolchain's formatter files: the Python module, and the command file older toolchains ship beside it. */
type LldbFileCommand = 'command script import' | 'command source -s 0'

/** The toolchain's Rust formatters as `lldb-dap` loads them. */
export type RustPrettyPrinterCommands = {
  /** Canonical path of `lldb_lookup.py`. */
  scriptPath: string
  /** The `initCommands` that load it: the import, then `lldb_commands` when the toolchain ships that file. */
  initCommands: string[]
}

/**
 * Builds the restricted environment for owned Cargo builds, Rust test listings, and `lldb-dap` sessions.
 *
 * Why it exists: `buildNodeServerEnvironment` strips `CARGO_HOME`, `RUSTUP_HOME`, `RUSTUP_TOOLCHAIN`, `CARGO_TARGET_DIR`, `DEVELOPER_DIR`, and `SDKROOT`, which Cargo and Xcode's `lldb-dap` rely on, while inheriting the whole editor environment would expose arbitrary account tokens and API keys. Note that a user's `CARGO_HOME` directory on disk remains readable to Cargo itself (filesystem boundary, not an injected secret variable).
 * Called by {@link probeRustToolchain}, {@link planRustTestExecution}, {@link buildAndVerifyRustTestBinary} and {@link captureRustTestEnvironment}.
 *
 * @param inherited - The editor host environment to filter.
 * @returns An environment containing only the allowlisted basic, certificate, and Rust toolchain variables that are set in `inherited`.
 *
 * @example
 * ```ts
 * buildRustEnvironment({ PATH: '/usr/bin', CARGO_HOME: '/home/u/.cargo', OPENAI_API_KEY: 'sk-secret' })
 * // => { PATH: '/usr/bin', CARGO_HOME: '/home/u/.cargo' }
 * ```
 */
export function buildRustEnvironment(
  inherited: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const environment: Record<string, string> = {}
  const allowed = [
    ...INHERITED_VARIABLES,
    ...RUST_CERTIFICATE_VARIABLES,
    ...RUST_TOOLCHAIN_VARIABLES,
  ]
  for (const name of allowed) {
    const value = inherited[name]
    if (value) environment[name] = value
  }
  return environment
}

/**
 * Formats an LLDB command that loads one verified toolchain file, or returns `undefined` when the path cannot be quoted without LLDB string injection.
 *
 * Why it exists: LLDB `initCommands` executes command text verbatim; restricting characters and escaping Windows backslashes prevents any quote, semicolon, newline, or control-character injection.
 * Called by {@link resolveRustPrettyPrinterCommands}.
 *
 * @param command - The LLDB command that loads the file.
 * @param canonicalPath - The canonical absolute path of the file.
 * @param platform - Target OS platform.
 * @returns The LLDB command string, or `undefined` when unsafe.
 *
 * @example
 * ```ts
 * formatLldbFileCommand('command script import', '/Users/u/.rustup/toolchains/stable/lib/rustlib/etc/lldb_lookup.py', 'darwin')
 * // => 'command script import "/Users/u/.rustup/toolchains/stable/lib/rustlib/etc/lldb_lookup.py"'
 * ```
 */
function formatLldbFileCommand(
  command: LldbFileCommand,
  canonicalPath: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform === 'win32') {
    if (!SAFE_WIN32_LLDB_PATH.test(canonicalPath)) return undefined
    return `${command} "${canonicalPath.replaceAll('\\', '\\\\')}"`
  }
  if (!SAFE_POSIX_LLDB_PATH.test(canonicalPath)) return undefined
  return `${command} "${canonicalPath}"`
}

/**
 * Resolves one file of `<sysroot>/lib/rustlib/etc` to its canonical path, or `undefined` when it is missing, a symbolic link, not a regular file, or outside the sysroot.
 * Called by {@link resolveRustPrettyPrinterCommands} for `lldb_lookup.py` and `lldb_commands`.
 * @param canonicalSysroot - The canonical sysroot folder.
 * @param fileName - The file's name in the `etc` folder.
 * @returns The canonical path inside the sysroot, or `undefined`.
 * @example await resolveSysrootEtcFile('/Users/u/.rustup/toolchains/1.95-aarch64-apple-darwin', 'lldb_commands') // => '/Users/u/.rustup/toolchains/1.95-aarch64-apple-darwin/lib/rustlib/etc/lldb_commands'
 */
async function resolveSysrootEtcFile(
  canonicalSysroot: string,
  fileName: string,
): Promise<string | undefined> {
  const candidate = join(canonicalSysroot, 'lib', 'rustlib', 'etc', fileName)
  try {
    // `lstat` does not follow the file's own link, so a link reads as no regular file here.
    if (!(await lstat(candidate)).isFile()) return undefined
    const canonicalFile = await realpath(candidate)
    // The canonical file must stay strictly inside the canonical toolchain sysroot.
    const relativePath = relative(canonicalSysroot, canonicalFile)
    if (
      !relativePath ||
      relativePath.startsWith('..') ||
      isAbsolute(relativePath)
    )
      return undefined
    return canonicalFile
  } catch {
    return undefined
  }
}

/**
 * Resolves and verifies the Rust formatters inside a trusted `rustc` sysroot and returns the safe LLDB `initCommands` that load them, the way `rust-lldb` does.
 *
 * Why it exists: Rust pretty-printers make LLDB display `String`, `Vec`, and `Option` values instead of raw pointers, but importing an untrusted or symlink-escaped Python script into `lldb-dap` would execute arbitrary code. Toolchain 1.100 registers everything from `lldb_lookup.py`; older toolchains also need their `lldb_commands` file sourced.
 * Called by {@link resolveWorkspaceRustPrettyPrinter} before launching `codebook-lldb`.
 *
 * @param sysroot - Absolute path reported by `rustc --print sysroot`.
 * @param platform - Target OS platform (`process.platform` by default).
 * @returns The canonical `lldb_lookup.py` path and its `initCommands` (the import, then `command source -s 0` of `lldb_commands` when that file is a verified regular file of the same sysroot whose path can be quoted); `undefined` when `lldb_lookup.py` is missing, symlink-escaped, not a file, or unsafe to quote.
 *
 * @example
 * ```ts
 * await resolveRustPrettyPrinterCommands('/Users/u/.rustup/toolchains/1.95-aarch64-apple-darwin')
 * // => { scriptPath: '.../etc/lldb_lookup.py', initCommands: ['command script import ".../etc/lldb_lookup.py"', 'command source -s 0 ".../etc/lldb_commands"'] }
 * ```
 */
export async function resolveRustPrettyPrinterCommands(
  sysroot: string,
  platform: NodeJS.Platform = process.platform,
): Promise<RustPrettyPrinterCommands | undefined> {
  if (!isAbsolute(sysroot)) return undefined
  const canonicalSysroot = await realpath(sysroot).catch(() => undefined)
  if (!canonicalSysroot) return undefined
  const scriptPath = await resolveSysrootEtcFile(
    canonicalSysroot,
    'lldb_lookup.py',
  )
  const importCommand =
    scriptPath &&
    formatLldbFileCommand('command script import', scriptPath, platform)
  if (!scriptPath || !importCommand) return undefined
  const commandsPath = await resolveSysrootEtcFile(
    canonicalSysroot,
    'lldb_commands',
  )
  const sourceCommand =
    commandsPath &&
    formatLldbFileCommand('command source -s 0', commandsPath, platform)
  return {
    scriptPath,
    initCommands: sourceCommand
      ? [importCommand, sourceCommand]
      : [importCommand],
  }
}
