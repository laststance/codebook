import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import type { RustProcessControl } from './rustCommandSpawner'

/** How long finding or running the real compiler may take before a test treats it as missing or failed. */
const REAL_RUSTC_TIMEOUT_MS = 60_000

/**
 * The installed toolchain's own `rustc` (not rustup's proxy, which needs the learner's home folder), found through the `rustc` on this test process's `PATH`; `undefined` when none answers, so a test can skip with that reason. Starting `rustc` is allowed in tests where it is installed; it is never installed for them.
 * @returns `<sysroot>/bin/rustc`, or `undefined` on Windows or without a working `rustc`.
 * @example findRealRustc() // => '/Users/u/.rustup/toolchains/1.100.1-aarch64-apple-darwin/bin/rustc'
 */
export function findRealRustc(): string | undefined {
  if (process.platform === 'win32') return undefined
  const answer = spawnSync('rustc', ['--print', 'sysroot'], {
    encoding: 'utf8',
    timeout: REAL_RUSTC_TIMEOUT_MS,
  })
  const sysroot = answer.status === 0 ? answer.stdout.trim() : ''
  const rustc = join(sysroot, 'bin', 'rustc')
  return sysroot && existsSync(rustc) ? rustc : undefined
}

/**
 * A script for the fake spawner's `recorder` kind that runs the real compiler with the request's arguments, folder and environment, as the product's spawner would start the probed `rustc`.
 * @param rustc - The real compiler ({@link findRealRustc}).
 * @returns The script; it forwards rustc's stderr and exit code.
 * @example createRustSpawner(workspace, { recorder: compileWithRealRustc(rustc) })
 */
export function compileWithRealRustc(
  rustc: string,
): (control: RustProcessControl) => void {
  return (control): void => {
    const environment: Record<string, string> = {}
    for (const [name, value] of Object.entries(control.request.environment))
      if (value !== undefined) environment[name] = value
    const result = spawnSync(rustc, [...control.request.arguments], {
      cwd: control.request.cwd,
      env: environment,
      encoding: 'utf8',
      timeout: REAL_RUSTC_TIMEOUT_MS,
    })
    if (result.stderr) control.stderr(result.stderr)
    control.exit(result.status)
  }
}
