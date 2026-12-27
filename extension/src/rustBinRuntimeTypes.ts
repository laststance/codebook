import type { OutputChannel, RunId } from './domainTypes'
import type { StudyError } from './errors'
import type { ConfirmedLldbRunState } from './lldbRunTypes'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import type { CargoFeatureSelection } from './rustCargoOptionSchemas'
import type {
  RustTestCapture,
  RustTestHeldPause,
  RustTestPause,
  RustTestStop,
} from './rustTestRuntimeTypes'

/**
 * States of a live `rust-bin` run:
 * `preparing` → `confirming` → `building` → `running` ⇄ `paused` / `learner-paused` → `ended` (binary exited naturally via DAP `exited`), `failed`, or `stopped`.
 */
export type RustBinState = ConfirmedLldbRunState

/** Terminal states where a `rust-bin` run has finished (used by history sealing and Save). */
export const RUST_BIN_ENDED_STATES: ReadonlySet<RustBinState> = new Set([
  'ended',
  'failed',
  'stopped',
])

/** Observed natural exit of a `rust-bin` process strictly from DAP `exited` (`exitCode: number | null`). */
export type RustBinOutcome = {
  exitCode: number | null
}

/** Question shown to the learner in the native confirmation dialog before `cargo build` or binary launch. */
export type RustBinRunQuestion = {
  runId: RunId
  packageName: string
  /** Whether {@link RustBinRunQuestion.binName} is a binary or an example. */
  kind: 'bin' | 'example'
  binName: string
  /** The declared folder Cargo runs in, when it is not the repository root. */
  cargoFolder?: string
  /** The declared features. */
  cargoFeatures: CargoFeatureSelection
  /** Verified repository-relative working directory (`"."` or relative folder path). */
  cwd: string
  /** Redacted, boundary-preserving modal preview clause from {@link formatRustBinArgsForModal}. */
  argsPreview: string
}

/** Native confirmation prompt callback; resolves `true` only when the learner explicitly confirms while the run is still waiting. */
export type RustBinRunAsker = (
  question: RustBinRunQuestion,
  signal: AbortSignal,
) => Promise<boolean>

/** Toolchain and target metadata emitted to the `rust-bin` history right before debugger launch. */
export type RustBinTargetFacts = {
  packageName: string
  binName: string
  cwd: string
  toolchain: {
    cargoVersion?: string
    rustcVersion?: string
    lldbDapVersion?: string
  }
  prettyPrintersLoaded: boolean
}

/** Failure summary reported by a `rust-bin` run to its history sink (error code + optional reason word, never free text). */
export type RustBinFailureReport = {
  code: string
  reason?: string
}

/** End event emitted by a live `rust-bin` run to its history sink. */
export type RustBinEnd =
  | {
      kind: 'exited'
      exitCode: number | null
      stopsReached: number[]
      stopsNotReached: number[]
    }
  | {
      kind: 'failed'
      failure: RustBinFailureReport
      stopsReached: number[]
      stopsNotReached: number[]
    }
  | {
      kind: 'stopped'
      stopsReached: number[]
      stopsNotReached: number[]
    }

/**
 * Synchronous fire-and-forget sink through which {@link OwnedRustBinRun} feeds its durable `rust-bins.v1/` history after learner confirmation.
 * Implemented by `RustBinHistorySinkImpl`; created lazily via `onConfirmed` so declined or timed-out confirmations never touch learning storage on disk.
 */
export interface RustBinHistorySink {
  output(elapsedMs: number, channel: OutputChannel, text: string): void
  target(elapsedMs: number, facts: RustBinTargetFacts): void
  stop(
    elapsedMs: number,
    generation: number,
    capture: RustTestCapture,
    snapshot: ReplayDebugSnapshot | undefined,
  ): void
  end(elapsedMs: number, end: RustBinEnd): void
  flush(): void
}

/** Plain snapshot of a live `rust-bin` run read by the service and UI (zero raw CLI argument values). */
export type RustBinView = {
  state: RustBinState
  /** Resolved Cargo package name once planning completes. */
  packageName?: string
  /** Resolved Cargo `[[bin]]` or example target name once planning completes. */
  binName?: string
  /** Set for a run of an example. */
  targetKind?: 'example'
  /** Where the Cargo build stands while it runs, such as `Compiling 143 of 390`. */
  buildState?: string
  /** Repository-relative working directory (`"."` or subpath). */
  cwd: string
  /** Number of CLI arguments passed in memory (raw values are never persisted or exposed in replay headers). */
  argCount: number
  /** Whether the toolchain's Rust formatters were loaded into `lldb-dap`. */
  prettyPrintersLoaded: boolean
  stops: RustTestStop[]
  stopsReached: number[]
  pauseGeneration: number
  pause?: RustTestPause
  heldPause?: RustTestHeldPause
  captures: RustTestCapture[]
  /** Set once the binary exited naturally via DAP `exited`. */
  outcome?: RustBinOutcome
  /** Run-level failure (refused config, declined confirmation, build error, debugger failure, cwd drift, timeout). */
  runFailure?: StudyError
  outputTail: string[]
  outputTruncated: boolean
  cleanupConfirmed?: boolean
  cleanupUnconfirmable?: string[]
}

/** Live `rust-bin` runtime handle driven by `StudyService`. */
export interface RustBinRuntime {
  readonly id: string
  /** Plans the target, asks the learner to confirm, invokes `onConfirmed`, builds with Cargo, verifies binary/cwd identity, and launches `codebook-lldb`. */
  prepare(): Promise<void>
  view(): RustBinView
  onDidChange(listener: () => void): { dispose(): void }
  continue(pause: PauseIdentity): Promise<void>
  stop(): Promise<void>
}
