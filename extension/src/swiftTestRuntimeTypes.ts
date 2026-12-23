import type { StudyError } from './errors'
import type {
  ConfirmedLldbRunState,
  LldbRunCapture,
  LldbRunEndStops,
  LldbRunHeldPause,
  LldbRunPause,
  LldbRunStop,
} from './lldbRunTypes'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import type { MacDeveloperModeState } from './rustTestRuntimeTypes'

/** The states of a `swift-test` run ({@link ConfirmedLldbRunState}). */
export type SwiftTestState = ConfirmedLldbRunState

/** The states in which a `swift-test` run is over: the service seals its history then, and Save asks no question about stopping it. */
export const SWIFT_TEST_ENDED_STATES: ReadonlySet<SwiftTestState> = new Set([
  'ended',
  'failed',
  'stopped',
])

/** What the learner is asked before the project's command starts. */
export type SwiftTestRunQuestion = {
  runId: string
  /** Repository-relative path of the project's command. */
  command: string
  testName: string
  testFile: string
}

/** Opens the editor's confirmation dialog; resolves `true` only when the learner confirms while the run still waits. */
export type SwiftTestRunAsker = (
  question: SwiftTestRunQuestion,
  signal: AbortSignal,
) => Promise<boolean>

/** What the run used, told to its history right before the program starts. */
export type SwiftTestTargetFacts = {
  toolchain: { swiftVersion?: string; lldbDapVersion?: string }
  /** How many Swift files the program was compiled from. */
  sourceFileCount: number
}

/** What was observed once the program exited by itself. The program runs every test it holds, so its exit code speaks for all of them, and Codebook gives no verdict of its own. */
export type SwiftTestResult = {
  /** Whether the program reached the declared test's first statement. */
  testReached: boolean
  /** The function that holds the test's body, as the debugger names it. */
  testFunction?: string
  exitCode: number | null
  /** The output lines that hold the test's name, as shown. */
  testLines: string[]
  /** The hits of declared stops that Codebook could not call the test's ({@link SwiftUnattributedHits}); absent without one. */
  unattributedHits?: SwiftUnattributedHits[]
}

/** How often a declared stop was hit on a thread that did not hold the test's body, while another thread did: work the test handed on, or another test that ran at the same time. Such a hit is no pause and records no value. */
type SwiftUnattributedHits = { stopIndex: number; hits: number }

/** How a run ended, as it tells its history. */
export type SwiftTestEnd =
  | (LldbRunEndStops & { kind: 'exited'; result: SwiftTestResult })
  | (LldbRunEndStops & {
      kind: 'failed'
      failure: { code: string; reason?: string }
    })
  | (LldbRunEndStops & { kind: 'stopped' })

/** Through which a live run feeds its history; started after the learner confirmed. */
export interface SwiftTestHistorySink {
  output(elapsedMs: number, channel: 'stdout' | 'stderr', text: string): void
  target(elapsedMs: number, facts: SwiftTestTargetFacts): void
  stop(
    elapsedMs: number,
    generation: number,
    capture: LldbRunCapture,
    snapshot: ReplayDebugSnapshot | undefined,
  ): void
  end(elapsedMs: number, end: SwiftTestEnd): void
}

/** What a live `swift-test` run shows the service; a plain snapshot. */
export type SwiftTestView = {
  state: SwiftTestState
  command: string
  testFile: string
  testName: string
  testLine: number
  /** The function that holds the test's body, once the program reached it. */
  testFunction?: string
  stops: LldbRunStop[]
  stopsReached: number[]
  pauseGeneration: number
  pause?: LldbRunPause
  heldPause?: LldbRunHeldPause
  captures: LldbRunCapture[]
  /** The hits so far of declared stops that Codebook could not call the test's; absent without one. */
  unattributedHits?: SwiftUnattributedHits[]
  /** Set once the program exited by itself. */
  result?: SwiftTestResult
  /** The run's own failure, never a failing test. */
  runFailure?: StudyError
  outputTail: string[]
  outputTruncated: boolean
  cleanupConfirmed?: boolean
  cleanupUnconfirmable?: string[]
}

/** The `swift-test` run the service drives; created by `StudyEnvironment.createSwiftTestRun`. */
export interface SwiftTestRuntime {
  readonly id: string
  /** Checks the tools and the declaration, asks the learner, reads and repeats the project's build, and starts the program under `codebook-lldb`. */
  prepare(): Promise<void>
  view(): SwiftTestView
  onDidChange(listener: () => void): { dispose(): void }
  continue(pause: PauseIdentity): Promise<void>
  stop(): Promise<void>
}

/** What the machine and the workspace offer for `swift-test`, read for `codebook_status` without running anything of the repository. */
export type SwiftToolchainStatus = {
  ready: boolean
  missing: string[]
  /** The compiler's version, as `Apple Swift version …` names it. */
  swiftVersion?: string
  lldbDapVersion?: string
  /** Whether the workspace tracks a `.swift` file; absent when it was not looked for. */
  hasSwiftSources?: boolean
  developerMode?: MacDeveloperModeState
  /** The resolved tools, kept for the run and never written into the public status. */
  tools?: SwiftTools
}

/** The developer tools one swift-test run uses, all from one developer directory. */
export type SwiftTools = {
  /** The canonical folder `xcode-select -p` names: Xcode's `Contents/Developer`, or the Command Line Tools. */
  developerDirectory: string
  lldbDap: string
}
