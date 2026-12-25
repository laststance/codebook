import { StudyError } from '../errors'
import type { PauseIdentity } from '../runtimeSupport/pauseGate'
import type { RustTestPause, RustTestStop } from '../rustTestRuntimeTypes'
import type { RustDebuggerStop } from '../vscodeRustLldbDebugger'

import type { BuildSpawner } from './buildProcessTypes'
import {
  probeRustToolchain,
  type ResolveRustToolchainDependencies,
} from './resolveRustToolchain'
import type { RunClock } from './runningTimeLimit'

/** Fallback stop outcome when `debugger.stop()` itself throws unexpectedly. */
export const UNREADABLE_RUST_DEBUGGER_STOP: RustDebuggerStop = {
  cleanupConfirmed: false,
  remainingProcesses: ['the debug session did not confirm its end'],
}

/**
 * Says whether a Rust run stop may complete: no remaining controllable groups/tasks, and either cleanup is confirmed or the debugger reported only unconfirmable exited-adapter target evidence.
 * Called by {@link OwnedRustTestRun} and {@link OwnedRustBinRun}.
 *
 * @param debuggerStop - Outcome returned by `debugger.stop()`.
 * @param remaining - Remaining active process groups or unsettled preparation/release tasks.
 * @returns `true` when the stop can finish, `false` when it must fail `cleanup-unconfirmed`.
 * @example isRustStopFinished({ cleanupConfirmed: true, remainingProcesses: [] }, []) // => true
 */
export function isRustStopFinished(
  debuggerStop: RustDebuggerStop,
  remaining: readonly string[],
): boolean {
  if (remaining.length > 0) return false
  return (
    debuggerStop.cleanupConfirmed ||
    (debuggerStop.unconfirmableProcesses ?? []).length > 0
  )
}

/**
 * Resolves `true` if `work` settles before `deadlineAtMs` on `runClock`, or `false` if the deadline fires first (without rejecting).
 * Called by {@link OwnedRustTestRun} and {@link OwnedRustBinRun} during bounded teardown.
 *
 * @param work - Optional promise to bound.
 * @param deadlineAtMs - Absolute deadline on `runClock`.
 * @param runClock - Monotonic run clock.
 * @returns `true` if settled in time (or `work` is `undefined`), `false` on timeout.
 * @example await settlesBeforeOnClock(undefined, 1000, clock) // => true
 */
export function settlesBeforeOnClock(
  work: Promise<void> | undefined,
  deadlineAtMs: number,
  runClock: RunClock,
): Promise<boolean> {
  if (!work) return Promise.resolve(true)
  return new Promise((resolve) => {
    const cancelTimer = runClock.set(
      () => resolve(false),
      Math.max(0, deadlineAtMs - runClock.now()),
    )
    const settle = (): void => {
      cancelTimer()
      resolve(true)
    }
    void work.then(settle, settle)
  })
}

/**
 * Checks whether a requested continuation pause matches the run's active declared pause.
 * Called by {@link OwnedRustTestRun.continue} and {@link OwnedRustBinRun.continue}.
 *
 * @param current - Active pause, or `undefined`.
 * @param requested - Requested continuation identity.
 * @returns `true` when session, thread, and generation match.
 * @example isSameRustPause(undefined, { sessionId: 's', threadId: 1, generation: 1 }) // => false
 */
export function isSameRustPause(
  current: RustTestPause | undefined,
  requested: PauseIdentity,
): boolean {
  return (
    current !== undefined &&
    current.sessionId === requested.sessionId &&
    current.threadId === requested.threadId &&
    current.generation === requested.generation
  )
}

/**
 * Computes `stopsReached` (in hit order) and `stopsNotReached` (in declared order) for a Rust history `end` entry.
 * Called by {@link OwnedRustTestRun} and {@link OwnedRustBinRun}.
 *
 * @param stops - Declared stops.
 * @param stopsReached - Reached stop indices.
 * @returns `{ stopsReached, stopsNotReached }`.
 * @example computeRustEndStops([{ index: 0, path: 'a.rs', line: 1 }], []) // => { stopsReached: [], stopsNotReached: [0] }
 */
export function computeRustEndStops(
  stops: readonly RustTestStop[],
  stopsReached: readonly number[],
): { stopsReached: number[]; stopsNotReached: number[] } {
  return {
    stopsReached: [...stopsReached],
    stopsNotReached: stops
      .map((stop) => stop.index)
      .filter((index) => !stopsReached.includes(index)),
  }
}

/**
 * Probes `cargo`, `rustc`, `lldb-dap`, and macOS Developer Mode via the run's recording spawner, returning verified executables and version strings.
 * Called by {@link OwnedRustTestRun} and {@link OwnedRustBinRun} before Cargo metadata or build.
 *
 * @param input - Workspace, abort signal, recording spawner, optional probe deps, and profile-specific failure code for disabled Developer Mode.
 * @returns Verified `cargo`, `rustc`, `lldbDap` paths and version strings.
 * @throws `PREREQUISITE_MISSING` or `RUST_TEST_FAILED` / `RUST_BIN_FAILED` (`developer-mode-disabled`).
 * @example await checkProbedRustToolchain({ workspace, signal, spawner, developerModeCode: 'RUST_BIN_FAILED' })
 */
export async function checkProbedRustToolchain(input: {
  workspace: string
  /** The declared folder Cargo runs in, whose `Cargo.toml` counts instead of the root's. */
  cargoFolder?: string
  signal: AbortSignal
  spawner: BuildSpawner
  toolchainDeps?: ResolveRustToolchainDependencies
  developerModeCode: 'RUST_TEST_FAILED' | 'RUST_BIN_FAILED'
}): Promise<{
  cargo: string
  rustc: string
  lldbDap: string
  versions: {
    cargoVersion?: string
    rustcVersion?: string
    lldbDapVersion?: string
  }
}> {
  const toolchain = await probeRustToolchain(input.workspace, input.signal, {
    ...input.toolchainDeps,
    cargoFolder: input.cargoFolder,
    spawner: input.spawner,
  })
  if (toolchain.developerMode === 'disabled')
    throw new StudyError(
      input.developerModeCode,
      'macOS Developer Mode is disabled (`DevToolsSecurity -status`). Run `sudo DevToolsSecurity -enable` or authorize Developer Tools so `lldb-dap` can pause Rust processes.',
      undefined,
      undefined,
      undefined,
      { reason: 'developer-mode-disabled' },
    )
  const { cargo, rustc, lldbDap } = toolchain.executables
  if (!toolchain.ready || !cargo || !rustc || !lldbDap)
    throw new StudyError('PREREQUISITE_MISSING', toolchain.missing.join(' '))
  return {
    cargo,
    rustc,
    lldbDap,
    versions: {
      cargoVersion: toolchain.cargoVersion,
      rustcVersion: toolchain.rustcVersion,
      lldbDapVersion: toolchain.lldbDapVersion,
    },
  }
}
