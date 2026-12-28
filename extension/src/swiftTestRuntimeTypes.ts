import type { OutputChannel, RunId, StopIndex } from './domainTypes'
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
import type { SwiftUnattributedHits } from './swiftTestHistorySchemas'

/** The states of a `swift-test` run ({@link ConfirmedLldbRunState}). */
export type SwiftTestState = ConfirmedLldbRunState

/** The states in which a `swift-test` run is over: the service seals its history then, and Save asks no question about stopping it. */
export const SWIFT_TEST_ENDED_STATES: ReadonlySet<SwiftTestState> = new Set([
  'ended',
  'failed',
  'stopped',
])

/** Which test a run is about and how it is built: the fields of its declaration that the learner, the run resource and the saved replay name. */
export type SwiftTestIdentity =
  | {
      adapter: 'swift-package'
      /** The folder that holds the `Package.swift`, repository-relative; `.` for the root. */
      packageRoot: string
      /** The test's name as `swift test list` prints it. */
      testName: string
    }
  | {
      adapter: 'swiftc-command'
      /** Repository-relative path of the project's command. */
      command: string
      testFile: string
      testName: string
      testLine: number
    }

/** What the learner is asked before anything of the project runs. */
export type SwiftTestRunQuestion = SwiftTestIdentity & { runId: RunId }

/** Opens the editor's confirmation dialog; resolves `true` only when the learner confirms while the run still waits. */
export type SwiftTestRunAsker = (
  question: SwiftTestRunQuestion,
  signal: AbortSignal,
) => Promise<boolean>

/** What the run used, told to its history right before the program starts. */
export type SwiftTestTargetFacts = {
  toolchain: { swiftVersion?: string; lldbDapVersion?: string }
  /** How many Swift files the program was compiled from; unknown for a package, which SwiftPM builds. */
  sourceFileCount?: number
}

/** What was observed once the program exited by itself. A program that holds its own tests runs every one of them, so its exit code speaks for all; a package's runner runs the declared test alone. Codebook gives no verdict of its own. */
export type SwiftTestResult = {
  /** Whether the program reached the declared test: its first statement, or the runner's own word that it started. */
  testReached: boolean
  /** The function that holds the test's body, as the debugger names it; not known for a package's test. */
  testFunction?: string
  exitCode: number | null
  /** The output lines that speak of the test, as shown. */
  testLines: string[]
}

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
  output(elapsedMs: number, channel: OutputChannel, text: string): void
  target(elapsedMs: number, facts: SwiftTestTargetFacts): void
  /** A declared stop was hit where nothing says whose work it was ({@link SwiftUnattributedHits}). */
  unattributedHit(stopIndex: StopIndex): void
  stop(
    elapsedMs: number,
    generation: number,
    capture: LldbRunCapture,
    snapshot: ReplayDebugSnapshot | undefined,
  ): void
  end(elapsedMs: number, end: SwiftTestEnd): void
}

/** What a live `swift-test` run shows the service; a plain snapshot. */
export type SwiftTestView = SwiftTestIdentity & {
  state: SwiftTestState
  /** The function that holds the test's body, once the program reached it. */
  testFunction?: string
  stops: LldbRunStop[]
  stopsReached: number[]
  pauseGeneration: number
  pause?: LldbRunPause
  heldPause?: LldbRunHeldPause
  captures: LldbRunCapture[]
  /** The hits so far of declared stops that Codebook could not call the test's; absent without one. */
  unattributedHits?: SwiftUnattributedHits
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
  /** Checks the tools and the declaration, asks the learner, builds the way the project does, and starts the test under `codebook-lldb`. */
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
  /** The `usr` folder of the toolchain whose `swiftc` was found; it holds SwiftPM's own helpers too. */
  toolchain: string
  lldbDap: string
}
