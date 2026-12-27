import type { StudyError } from './errors'
import type {
  LldbRunCapture,
  LldbRunHeldPause,
  LldbRunPause,
  LldbRunStop,
} from './lldbRunTypes'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import type { RustLibtestVerdict } from './utils/parseRustTestOutput'

/**
 * The words a live `rust-test` run's state reads as.
 * `preparing` → `building` → `running` ⇄ `paused` / `learner-paused` → `ended` (the test process exited by itself) or `failed` (the run's own failure); `stopped` from any of them once {@link RustTestRuntime.stop} ended the run before the test exited.
 */
export type RustTestState =
  | 'preparing'
  | 'building'
  | 'running'
  | 'paused'
  | 'learner-paused'
  | 'ended'
  | 'stopped'
  | 'failed'

/**
 * The states in which a Rust test run has ended: the test exited, the run failed or it was stopped. The service seals the run's history at them ({@link StudyService.sealRustTestHistoryAtEnd}), and Save asks no stop question at them because it joins that seal ({@link RustTestLearningSave}), so both read this one list.
 * @example RUST_TEST_ENDED_STATES.has(run.view().state) // => true once the test exited
 */
export const RUST_TEST_ENDED_STATES: ReadonlySet<RustTestState> = new Set([
  'ended',
  'failed',
  'stopped',
])

/**
 * The kind of a Cargo target whose tests a run can start: the library, a binary or an integration test.
 * Made by {@link planRustTestExecution} from the target's kinds in `cargo metadata`; an example, a benchmark and a build script have none.
 * @example 'test' // `tests/health.rs`
 */
export type CargoTargetKind = 'lib' | 'bin' | 'test'

/** One declared stop of the run ({@link LldbRunStop}). */
export type RustTestStop = LldbRunStop

/** What Codebook read when the test paused at a declared stop ({@link LldbRunCapture}). */
export type RustTestCapture = LldbRunCapture

/** The pause at a declared stop that Codebook can continue ({@link LldbRunPause}). */
export type RustTestPause = LldbRunPause

/** A pause Codebook did not cause and never resumes ({@link LldbRunHeldPause}). */
export type RustTestHeldPause = LldbRunHeldPause

/** What a `rust-test` run shows the service; a plain snapshot with no editor types. */
export type RustTestView = {
  state: RustTestState
  /** The Cargo package and target, once the plan resolved them. */
  packageName?: string
  target?: { kind: CargoTargetKind; name: string }
  testFile: string
  testName: string
  /** Where the Cargo build stands while it runs, such as `Compiling 143 of 390`; Cargo's own last line before it counts, and its line about a lock while it waits for another Cargo. Private folders are hidden and secrets masked. */
  buildState?: string
  /** Whether the toolchain's Rust formatters were loaded into the debugger, so `String`, `Vec` and `Option` read as values. */
  prettyPrintersLoaded: boolean
  stops: RustTestStop[]
  /** Zero-based indices of the declared stops reached, in the order reached. */
  stopsReached: number[]
  /** The run-wide pause generation; it grows with every pause, the learner's included. */
  pauseGeneration: number
  /** Set while the test is paused at a declared stop. */
  pause?: RustTestPause
  /** Set while the learner holds a pause. */
  heldPause?: RustTestHeldPause
  captures: RustTestCapture[]
  /** Set once the test process exited by itself: what libtest reported and the exit code. */
  verdict?: RustLibtestVerdict
  /** The run's own failure (a refused source, a failed build, an unbound stop, a debugger failure); never the test's own failing result, which is its {@link RustTestView.verdict}. */
  runFailure?: StudyError
  /** The last lines the test wrote, as it wrote them except that secrets are masked (also one split across output events), color and other terminal sequences left out, private roots hidden, no line cut (a line longer than 4,096 characters, or one the run was stopped or failed in, reads as one marker line), and backslashes, control and bidirectional formatting characters written as Rust escapes them (`\\`, `\t`, `\u{202e}`). */
  outputTail: string[]
  outputTruncated: boolean
  /**
   * After the run ended: whether its cleanup is confirmed. `true` means: the test ended (the debugger reported its exit with an exit code, or no test was launched), the `lldb-dap` Codebook started is gone, and every Cargo and probe command of the run ended.
   * Not checked: the debugger's own helper (`debugserver` on macOS), which serves one debug connection and exits with it (no `debugserver` remained in any measured run), and processes the test itself started. Codebook reads no process it did not spawn.
   */
  cleanupConfirmed?: boolean
  /** After the run ended: set when `lldb-dap` is gone and the debugger did not confirm the test's exit (it ended before reporting it, it refused the launch, or a command typed in the Debug Console reached it): one sentence naming the test binary by file name and path. The stop completed anyway, and {@link RustTestView.cleanupConfirmed} reads `false`. Absent otherwise. */
  cleanupUnconfirmable?: string[]
}

/**
 * The `rust-test` run the service drives: it resolves the Cargo target, compiles the test binary, starts it under Codebook's `codebook-lldb` debugger with every declared stop bound, captures each stop and ends with the test's own exit, a failure or a stop.
 * Created by `StudyEnvironment.createRustTestRun`; the service reads {@link RustTestRuntime.view} for state and answers, as it does for a node-script run.
 */
export interface RustTestRuntime {
  readonly id: string
  /** Checks the toolchain, plans, compiles, verifies the test exists, launches the debugger and releases the test once every declared stop is bound. Resolves when the test runs; rejects with the run's typed {@link StudyError} (`PREREQUISITE_MISSING`, `RUST_TEST_SOURCE_REFUSED`, `SOURCE_CHANGED`, `RUST_TEST_BUILD_FAILED`, `RUST_TEST_NOT_FOUND`, `RUST_TEST_FAILED`). */
  prepare(): Promise<void>
  view(): RustTestView
  /** Calls the listener after every change of {@link RustTestRuntime.view}. */
  onDidChange(listener: () => void): { dispose(): void }
  /** Continues the current pause at a declared stop: disarms that stop, then resumes. Throws `STALE_PAUSE` for another pause and `LEARNER_PAUSED` while the learner holds one. */
  continue(pause: PauseIdentity): Promise<void>
  /** Ends the run: the debug session, the `lldb-dap` and Cargo and probe processes it started and the output terminal, within one stop deadline. Idempotent; throws `RUST_TEST_FAILED` (`reason: 'cleanup-unconfirmed'`) while one of those process groups may still be alive (a later stop signals it again), and can then be called again. A test whose exit the debugger did not confirm is named in {@link RustTestView.cleanupUnconfirmable} and never makes it throw; what {@link RustTestView.cleanupConfirmed} covers is stated there. */
  stop(): Promise<void>
}

/** macOS `DevToolsSecurity -status`: `disabled` blocks `lldb-dap` at its first pause, `unknown` allows a bounded launch attempt. */
export type MacDeveloperModeState = 'enabled' | 'disabled' | 'unknown'

/** What the machine offers for `rust-test`, read for `codebook_status` without running a Cargo command of the workspace. */
export type RustToolchainStatus = {
  ready: boolean
  missing: string[]
  cargoVersion?: string
  rustcVersion?: string
  lldbDapVersion?: string
  /** Whether the workspace has a root `Cargo.toml`; absent when the probe could not run, so the fact is unknown. */
  hasCargoManifest?: boolean
  developerMode?: MacDeveloperModeState
  /** The resolved programs, kept for the run and never written into the public status. */
  executables: {
    cargo?: string
    rustc?: string
    lldbDap?: string
  }
}
