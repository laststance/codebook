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

/** Safe characters allowed in a sysroot `lldb_lookup.py` path interpolated into an LLDB `command script import` string; quotes, backslashes on POSIX, semicolons and control characters are refused. */
const SAFE_POSIX_LLDB_IMPORT_PATH = /^[A-Za-z0-9_./ @+-]+$/
const SAFE_WIN32_LLDB_IMPORT_PATH = /^[A-Za-z0-9_.:\\/ @+-]+$/

/**
 * Builds the restricted environment for owned Cargo builds, Rust test listings, and `lldb-dap` sessions.
 *
 * Why it exists: `buildNodeServerEnvironment` strips `CARGO_HOME`, `RUSTUP_HOME`, `RUSTUP_TOOLCHAIN`, `CARGO_TARGET_DIR`, `DEVELOPER_DIR`, and `SDKROOT`, which Cargo and Xcode's `lldb-dap` rely on, while inheriting the whole editor environment would expose arbitrary account tokens and API keys. Note that a user's `CARGO_HOME` directory on disk remains readable to Cargo itself (filesystem boundary, not an injected secret variable).
 * Called by {@link resolveRustToolchain}, {@link planRustTestExecution}, {@link buildRustTestBinary}, and {@link VscodeRustLldbDebugger}.
 *
 * @param inherited - The editor host environment to filter.
 * @returns An environment containing only the allowlisted basic, certificate, and Rust toolchain variables present in `inherited`.
 *
 * @example
 * ```ts
 * buildRustEnvironment({ PATH: '/usr/bin', CARGO_HOME: '/home/u/.cargo', OPENAI_API_KEY: 'sk-secret' })
 * // => { PATH: '/usr/bin', CARGO_HOME: '/home/u/.cargo' }
 * ```
 */
export function buildRustEnvironment(
  inherited: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {}
  const allowed = [
    ...INHERITED_VARIABLES,
    ...RUST_CERTIFICATE_VARIABLES,
    ...RUST_TOOLCHAIN_VARIABLES,
  ]
  for (const name of allowed)
    if (inherited[name]) environment[name] = inherited[name]
  return environment
}

/**
 * Formats an LLDB `command script import` command for a verified `lldb_lookup.py` path, or returns `undefined` when the path cannot be safely represented without shell or LLDB string injection.
 *
 * Why it exists: LLDB `initCommands` executes command text verbatim; restricting characters and escaping Windows backslashes prevents any quote, semicolon, newline, or control-character injection.
 * Called by {@link resolveRustPrettyPrinterImport} and {@link VscodeRustLldbDebugger}.
 *
 * @param canonicalPath - The canonical absolute path to `lldb_lookup.py`.
 * @param platform - Target OS platform (`process.platform` by default).
 * @returns The single LLDB command string, or `undefined` when unsafe.
 *
 * @example
 * ```ts
 * formatLldbScriptImportCommand('/Users/u/.rustup/toolchains/stable/lib/rustlib/etc/lldb_lookup.py', 'darwin')
 * // => 'command script import "/Users/u/.rustup/toolchains/stable/lib/rustlib/etc/lldb_lookup.py"'
 * ```
 */
export function formatLldbScriptImportCommand(
  canonicalPath: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (!canonicalPath) return undefined
  if (platform === 'win32') {
    if (!SAFE_WIN32_LLDB_IMPORT_PATH.test(canonicalPath)) return undefined
    const escaped = canonicalPath.replaceAll('\\', '\\\\')
    return `command script import "${escaped}"`
  }
  if (!SAFE_POSIX_LLDB_IMPORT_PATH.test(canonicalPath)) return undefined
  return `command script import "${canonicalPath}"`
}

/**
 * Resolves and verifies `<sysroot>/lib/rustlib/etc/lldb_lookup.py` inside a trusted `rustc` sysroot and returns its single safe LLDB `initCommands` entry.
 *
 * Why it exists: Rust pretty-printers make LLDB display `String`, `Vec`, and `Option` values instead of raw pointers, but importing an untrusted or symlink-escaped Python script into `lldb-dap` would execute arbitrary code.
 * Called by {@link resolveRustToolchain} and before launching `codebook-lldb`.
 *
 * @param sysroot - Absolute path reported by `rustc --print sysroot`.
 * @param platform - Target OS platform (`process.platform` by default).
 * @returns The canonical path and formatted LLDB `initCommand`, or `undefined` if missing, symlink-escaped, non-file, or unsafe to quote.
 *
 * @example
 * ```ts
 * await resolveRustPrettyPrinterImport('/Users/u/.rustup/toolchains/stable')
 * // => { scriptPath: '.../lib/rustlib/etc/lldb_lookup.py', initCommand: 'command script import "..."' }
 * ```
 */
export async function resolveRustPrettyPrinterImport(
  sysroot: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{ scriptPath: string; initCommand: string } | undefined> {
  if (!isAbsolute(sysroot)) return undefined
  let canonicalSysroot: string
  let canonicalScript: string
  try {
    canonicalSysroot = await realpath(sysroot)
    const candidate = join(
      canonicalSysroot,
      'lib',
      'rustlib',
      'etc',
      'lldb_lookup.py',
    )
    const stats = await lstat(candidate)
    if (!stats.isFile() || stats.isSymbolicLink()) return undefined
    canonicalScript = await realpath(candidate)
  } catch {
    return undefined
  }
  // Ensure the canonical script remains strictly inside the canonical toolchain sysroot.
  const rel = relative(canonicalSysroot, canonicalScript)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return undefined
  const initCommand = formatLldbScriptImportCommand(canonicalScript, platform)
  if (!initCommand) return undefined
  return { scriptPath: canonicalScript, initCommand }
}
