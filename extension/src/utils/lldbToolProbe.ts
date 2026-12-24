import {
  MILLISECONDS_PER_SECOND,
  RUST_TOOLCHAIN_PROBE_MAX_LINE_BYTES,
  RUST_TOOLCHAIN_PROBE_MAX_STDOUT_BYTES,
  RUST_TOOLCHAIN_PROBE_TIMEOUT_MS,
} from '../constants'
import type { MacDeveloperModeState } from '../rustTestRuntimeTypes'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import { runRustCommand } from './runRustCommand'

/** Injectable probe runner for testing toolchain detection without spawning real OS binaries. `timedOut` says the program ran but did not finish in time, which is not the same as a missing program. */
export type ToolProbe = (
  program: string,
  args: readonly string[],
  cwd: string,
) => Promise<{ ok: boolean; stdout: string; timedOut?: boolean }>

/**
 * Makes the probe that runs one short tool question (`--version`, `xcrun --find`) in its own process group, bounded in time and output.
 * Called by {@link probeRustToolchain}, {@link resolveWorkspaceRustPrettyPrinter} and {@link probeSwiftToolchain} when a test injects none.
 * @param env - The probe's whole environment.
 * @param signal - Ends a running probe.
 * @param spawner - Starts the process.
 * @param clock - Times the probe.
 * @returns The probe.
 * @example await createToolProbe({ PATH: '/usr/bin' }, signal)('/usr/bin/xcrun', ['--find', 'swiftc'], '/tmp') // => { ok: true, stdout: '/…/swiftc', timedOut: false }
 */
export function createToolProbe(
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  spawner?: BuildSpawner,
  clock?: BuildClock,
): ToolProbe {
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
 * Reads the version of a tool that prints it on one line (`cargo --version`, `rustc --version`): the first line.
 * Called by {@link findToolByVersion} by default, and by {@link lldbDapVersionOf} when no line names a version.
 * @param stdout - The trimmed output of `--version`.
 * @returns The first line, trimmed; empty for an empty output.
 * @example firstLineOf('cargo 1.100.0 (8f1c2a3b4 2026-11-14)') // => 'cargo 1.100.0 (8f1c2a3b4 2026-11-14)'
 */
export function firstLineOf(stdout: string): string {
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
export function lldbDapVersionOf(stdout: string): string {
  const lines = stdout.split('\n').map((line) => line.trim())
  const versionLine = lines.find((line) => line.includes('version'))
  if (!versionLine) return firstLineOf(stdout)
  const liblldb = lines
    .find((line) => line.startsWith('liblldb:'))
    ?.slice('liblldb:'.length)
    .trim()
  return liblldb ? `${versionLine} (${liblldb})` : versionLine
}

/** The sentence for a tool whose version probe ran out of time: the tool may be installed, so no install advice. */
export function toolTimedOutSentence(tool: string): string {
  return `\`${tool} --version\` did not answer within ${RUST_TOOLCHAIN_PROBE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s; the machine may be busy. Start the run again.`
}

/**
 * What `DevToolsSecurity -status` reporting disabled asks of the learner.
 * Called by {@link probeRustToolchain} and {@link probeSwiftToolchain}.
 * @param language - The language of the processes the debugger would pause.
 * @returns The sentence.
 * @example developerModeDisabledSentence('Swift') // => 'macOS Developer Mode is disabled (`DevToolsSecurity -status`). Run … so `lldb-dap` can pause Swift processes without hanging.'
 */
export function developerModeDisabledSentence(
  language: 'Rust' | 'Swift',
): string {
  return `macOS Developer Mode is disabled (\`DevToolsSecurity -status\`). Run \`sudo DevToolsSecurity -enable\` or authorize Developer Tools so \`lldb-dap\` can pause ${language} processes without hanging.`
}

/** Checks macOS Developer Mode (`DevToolsSecurity -status`) so disabled Developer Mode fails fast instead of hanging `lldb-dap`. */
export async function checkMacDeveloperMode(
  probe: ToolProbe,
  cwd: string,
): Promise<MacDeveloperModeState> {
  const res = await probe('/usr/sbin/DevToolsSecurity', ['-status'], cwd)
  if (!res.ok) return 'unknown'
  const lower = res.stdout.toLowerCase()
  if (lower.includes('currently enabled')) return 'enabled'
  if (lower.includes('currently disabled')) return 'disabled'
  return 'unknown'
}
