import type { DEBUGGED_RUN_STOPPERS } from './constants'
import type {
  OneBasedColumn,
  OneBasedLine,
  OutputChannel,
  StopIndex,
} from './domainTypes'
import type { StudyError } from './errors'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import type { NodeTestFact } from './utils/inspectNodeTestVariables'

/**
 * The states of a `codebook-lldb` run the learner confirms first:
 * `preparing` → `confirming` → `building` → `running` ⇄ `paused` / `learner-paused` → `ended` (the program exited by itself), `failed` or `stopped`.
 */
export type ConfirmedLldbRunState =
  | 'preparing'
  | 'confirming'
  | 'building'
  | 'running'
  | 'paused'
  | 'learner-paused'
  | 'ended'
  | 'stopped'
  | 'failed'

/** The declared stops a run reached, in the order reached, and those it did not. */
export type LldbRunEndStops = {
  stopsReached: number[]
  stopsNotReached: number[]
}

/** One declared stop of the run, in declared order, as the run resource lists it. */
export type LldbRunStop = {
  /** Zero-based index in the declaration: `source` is 0, `additionalStops[n]` is n + 1. */
  index: StopIndex
  /** Repository-relative path of the source file. */
  path: string
  line: OneBasedLine
}

/** What Codebook read when the test paused at a declared stop. */
export type LldbRunCapture = {
  /** Zero-based index of the declared stop that was reached. */
  stopIndex: StopIndex
  /** The declared file with the line and column the debugger reported for the paused frame. */
  source: {
    path: string
    hash: string
    line: OneBasedLine
    column: OneBasedColumn
  }
  /** The paused function, with secrets masked. */
  frame: { name: string; line: OneBasedLine; column: OneBasedColumn }
  facts: NodeTestFact[]
  /** The required inspections that could not be read, as `<mode>:<path>`. */
  unavailableFacts: string[]
  /** Those of {@link LldbRunCapture.unavailableFacts} that were only not set; absent for a debugger that cannot tell (every one but Bash's). */
  factsNotSet?: string[]
  /** Why required inspections could not be read, as sentences: no value of the stop was recorded (the debugger did not answer in time; {@link LldbRunCapture.facts} is empty then), or, for a Bash stop, why Codebook cannot read a declared path. Absent when the values were read or were only not set. */
  unavailableReason?: string
  /** The data set of the test this stop was reached in, as the test runner names it: `"one tea"` or `#0`; absent for a test without a data provider and for every program that has none. */
  dataSet?: string
  capturedAtMs: number
  /** The stop's stack and its Locals with the verified executed source, built only from what the stop already read ({@link buildRustStopSnapshot}); absent when no history records the run or the source text could not be verified. The run hands it to its history and never keeps it in its view's captures. */
  replaySnapshot?: ReplayDebugSnapshot
}

/** The pause at a declared stop that Codebook can continue: its identity and where its capture is. */
export type LldbRunPause = PauseIdentity & {
  /** Zero-based index of the declared stop the test is paused at. */
  stopIndex: StopIndex
  /** Index of this pause's capture in the captures of the run's view. */
  captureIndex: number
}

/** A pause Codebook did not cause (the learner's step, their own breakpoint, a signal) and never resumes. */
export type LldbRunHeldPause = {
  /** Why the debugger stopped, in a sentence. */
  reason: string
}

/** The code a program ended with by itself, beside the one its declaration expects; another code fails nothing. */
export type ObservedExitCode = {
  exitCode: number
  expectedExitCode: number
}

/** Who stopped a run before its program ended by itself. */
export type DebuggedRunStopper = (typeof DEBUGGED_RUN_STOPPERS)[number]

/**
 * How a run under a debugger of Codebook's own ended, as it tells its history.
 * @example const end: DebuggedRunEnd<LldbRunEndStops> = { kind: 'stopped', stoppedBy: 'learner', stopsReached: [0], stopsNotReached: [] }
 */
export type DebuggedRunEnd<Stops extends LldbRunEndStops> =
  | (Stops & { kind: 'exited'; result: ObservedExitCode })
  | (Stops & { kind: 'failed'; failure: { code: string; reason?: string } })
  | (Stops & { kind: 'stopped'; stoppedBy: DebuggedRunStopper })

/** Through which a run under a debugger of Codebook's own feeds its history; started after the learner confirmed. */
export interface DebuggedRunHistorySink<TargetFacts, End> {
  output(elapsedMs: number, channel: OutputChannel, text: string): void
  /** What ran the program, told once the program reached the debugger. */
  target(elapsedMs: number, facts: TargetFacts): void
  stop(
    elapsedMs: number,
    generation: number,
    capture: LldbRunCapture,
    snapshot: ReplayDebugSnapshot | undefined,
  ): void
  end(elapsedMs: number, end: End): void
}

/** What every live run under a debugger of Codebook's own shows the service about its stops, its output and its end; a plain snapshot. */
export type DebuggedRunViewFields<State> = {
  state: State
  stops: LldbRunStop[]
  stopsReached: number[]
  pauseGeneration: number
  pause?: LldbRunPause
  heldPause?: LldbRunHeldPause
  captures: LldbRunCapture[]
  /** Set once the program ended by itself. */
  result?: ObservedExitCode
  /** Set once the run was stopped: the learner did so in the debugger, or Codebook. */
  stoppedBy?: DebuggedRunStopper
  /** The run's own failure, never the program's exit code. */
  runFailure?: StudyError
  outputTail: string[]
  outputTruncated: boolean
  cleanupConfirmed?: boolean
  cleanupUnconfirmable?: string[]
}

/** A run under a debugger of Codebook's own as the service drives it. */
export interface DebuggedRunRuntime<View> {
  readonly id: string
  /** Checks the declaration, asks the learner, and starts the program under its debugger. */
  prepare(): Promise<void>
  view(): View
  onDidChange(listener: () => void): { dispose(): void }
  continue(pause: PauseIdentity): Promise<void>
  stop(): Promise<void>
}
