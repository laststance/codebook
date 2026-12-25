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
  index: number
  /** Repository-relative path of the source file. */
  path: string
  line: number
}

/** What Codebook read when the test paused at a declared stop. */
export type LldbRunCapture = {
  /** Zero-based index of the declared stop that was reached. */
  stopIndex: number
  /** The declared file with the line and column the debugger reported for the paused frame. */
  source: { path: string; hash: string; line: number; column: number }
  /** The paused function, with secrets masked. */
  frame: { name: string; line: number; column: number }
  facts: NodeTestFact[]
  /** The required inspections that could not be read, as `<mode>:<path>`. */
  unavailableFacts: string[]
  /** Those of {@link LldbRunCapture.unavailableFacts} that were only not set; absent for a debugger that cannot tell (every one but Bash's). */
  factsNotSet?: string[]
  /** Why required inspections could not be read, as sentences: no value of the stop was recorded (the debugger did not answer in time; {@link LldbRunCapture.facts} is empty then), or, for a Bash stop, why Codebook cannot read a declared path. Absent when the values were read or were only not set. */
  unavailableReason?: string
  capturedAtMs: number
  /** The stop's stack and its Locals with the verified executed source, built only from what the stop already read ({@link buildRustStopSnapshot}); absent when no history records the run or the source text could not be verified. The run hands it to its history and never keeps it in its view's captures. */
  replaySnapshot?: ReplayDebugSnapshot
}

/** The pause at a declared stop that Codebook can continue: its identity and where its capture is. */
export type LldbRunPause = PauseIdentity & {
  /** Zero-based index of the declared stop the test is paused at. */
  stopIndex: number
  /** Index of this pause's capture in the captures of the run's view. */
  captureIndex: number
}

/** A pause Codebook did not cause (the learner's step, their own breakpoint, a signal) and never resumes. */
export type LldbRunHeldPause = {
  /** Why the debugger stopped, in a sentence. */
  reason: string
}
