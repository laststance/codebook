import type { StudyError } from './errors'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import type { NodeTestFact } from './utils/inspectNodeTestVariables'
import type { RustLibtestVerdict } from './utils/parseRustTestOutput'

/** Lifecycle phase of a live `rust-test` run. */
export type RustTestState =
  | 'preparing'
  | 'building'
  | 'running'
  | 'paused'
  | 'learner-paused'
  | 'ended'
  | 'stopped'
  | 'failed'

/** One captured pause of a `rust-test` run at a declared `.rs` stop. */
export type RustTestCapture = {
  stopIndex: number
  source: { path: string; hash: string; line: number; column: number }
  frame: { name: string; line: number; column: number }
  facts: NodeTestFact[]
  unavailableFacts: string[]
  capturedAtMs: number
}

/** Active pause details surfaced in the run resource while the Rust test is paused. */
export type RustTestPause = {
  kind: 'declared-stop' | 'learner-pause'
  identity: PauseIdentity
  stopIndex?: number
  source?: { path: string; hash: string; line: number; column: number }
  frame?: { name: string; line: number; column: number }
  facts: NodeTestFact[]
  unavailableFacts: string[]
  reason: string
  /** Continuation arguments populated only for a Codebook-owned `declared-stop`; absent on a `learner-pause` (which Codebook never resumes). */
  continueArguments?: {
    participant: 'rust'
    sessionId: string
    threadId: number
    generation: number
    answer: 'next'
  }
}

/** Snapshot view of an owned `rust-test` run read by `StudyService` and MCP resources (no `vscode` imports). */
export type RustTestView = {
  state: RustTestState
  packageName?: string
  target?: { kind: 'lib' | 'bin' | 'test'; name: string }
  testFile: string
  testName: string
  prettyPrintersLoaded: boolean
  captures: RustTestCapture[]
  pause?: RustTestPause
  verdict?: RustLibtestVerdict
  outputTail: string[]
  outputTruncated: boolean
  cleanupConfirmed?: boolean
  error?: StudyError
}

/** Outcome of `RustTestRuntime.continuePause`. */
export type RustTestContinueResult =
  | { outcome: 'paused'; pause: RustTestPause }
  | { outcome: 'learner-paused'; pause: RustTestPause }
  | { outcome: 'ended'; verdict: RustLibtestVerdict }
  | { outcome: 'stopped' }
  | { outcome: 'failure'; error: StudyError }

/** Public control interface of one live `rust-test` run consumed by `StudyService`. */
export interface RustTestRuntime {
  readonly id: string
  view(): RustTestView
  prepare(): Promise<void>
  continuePause(input: PauseIdentity): Promise<RustTestContinueResult>
  stop(): Promise<{ cleanupConfirmed: boolean }>
  onDidChange(listener: () => void): { dispose(): void }
}

/** macOS `DevToolsSecurity -status` state: disabled blocks `lldb-dap` upfront, unknown allows a bounded launch attempt. */
export type MacDeveloperModeState = 'enabled' | 'disabled' | 'unknown'

/** Passive toolchain readiness reported in `codebook_status` without running workspace Cargo commands. */
export type RustToolchainStatus = {
  ready: boolean
  missing: string[]
  cargoVersion?: string
  rustcVersion?: string
  lldbDapVersion?: string
  hasCargoManifest: boolean
  developerMode?: MacDeveloperModeState
  /** Resolved absolute paths kept internal for run creation (never serialized directly into public status). */
  executables: {
    cargo?: string
    rustc?: string
    lldbDap?: string
  }
}
