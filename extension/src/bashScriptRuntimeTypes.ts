import type { BashStopDoubt } from './bashSourceReads'
import type { BASH_SCRIPT_STOPPERS } from './constants'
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

/** The states of a `bash-script` run; nothing is built, so none is `building`. */
export type BashScriptState = Exclude<ConfirmedLldbRunState, 'building'>

/** The states in which a `bash-script` run is over, for Save and the seal of its history. */
export const BASH_SCRIPT_ENDED_STATES: ReadonlySet<BashScriptState> = new Set([
  'ended',
  'stopped',
  'failed',
])

/** What the learner is asked before the script starts. */
export type BashScriptRunQuestion = {
  runId: string
  /** Repository-relative path of the script. */
  script: string
  cwd: string
  /** The arguments with secrets masked, from {@link formatCliArgsForModal}; empty without any. */
  argsPreview: string
}

/** Opens the editor's confirmation dialog; resolves `true` only when the learner confirms while the run still waits. */
export type BashScriptRunAsker = (
  question: BashScriptRunQuestion,
  signal: AbortSignal,
) => Promise<boolean>

/** What the run used, told to its history once Bash reached the debugger. */
export type BashScriptTargetFacts = {
  /** As Bash names itself: `3.2.57(1)-release`. */
  bashVersion: string
  /** The script's first line. */
  firstLine: string
}

/** What was observed once the script ended by itself. */
export type BashScriptResult = {
  exitCode: number
  /** The code the declaration expects; another one fails nothing. */
  expectedExitCode: number
}

/** A declared stop that may have been reached, without certain evidence for its command and its text; it was not shown. */
export type BashDeclinedStop = {
  /** Zero-based index of the declared stop. */
  stopIndex: number
  doubt: BashStopDoubt
}

/** The declared stops of a run at its end, with the reached and the declined ones named. */
type BashScriptEndStops = LldbRunEndStops & {
  /** The stops among those not reached whose line did run. */
  stopsDeclined?: BashDeclinedStop[]
}

/** Who stopped a run before its script ended by itself. */
export type BashScriptStopper = (typeof BASH_SCRIPT_STOPPERS)[number]

/** How a run ended, as it tells its history. */
export type BashScriptEnd =
  | (BashScriptEndStops & { kind: 'exited'; result: BashScriptResult })
  | (BashScriptEndStops & {
      kind: 'failed'
      failure: { code: string; reason?: string }
    })
  | (BashScriptEndStops & { kind: 'stopped'; stoppedBy: BashScriptStopper })

/** Through which a live run feeds its history; started after the learner confirmed. */
export interface BashScriptHistorySink {
  output(elapsedMs: number, channel: 'stdout' | 'stderr', text: string): void
  target(elapsedMs: number, facts: BashScriptTargetFacts): void
  stop(
    elapsedMs: number,
    generation: number,
    capture: LldbRunCapture,
    snapshot: ReplayDebugSnapshot | undefined,
  ): void
  end(elapsedMs: number, end: BashScriptEnd): void
}

/** What a live `bash-script` run shows the service; a plain snapshot. */
export type BashScriptView = {
  state: BashScriptState
  script: string
  cwd: string
  argCount: number
  /** Known once Bash reached the debugger. */
  bashVersion?: string
  stops: LldbRunStop[]
  stopsReached: number[]
  pauseGeneration: number
  pause?: LldbRunPause
  heldPause?: LldbRunHeldPause
  captures: LldbRunCapture[]
  /** Set once the script ended by itself. */
  result?: BashScriptResult
  /** Set once the run was stopped: the learner did so in the debugger, or Codebook. */
  stoppedBy?: BashScriptStopper
  /** After a stop: whether Bash ended by itself, which runs the script's `EXIT` trap to its end, or was killed, and nobody saw how far the trap came. */
  exitTrap?: 'ran' | 'unconfirmed'
  /** The stops that could not be shown for certain so far; until the script ended, one of them can still be shown. */
  stopsDeclined: BashDeclinedStop[]
  /** The run's own failure, never the script's exit code. */
  runFailure?: StudyError
  outputTail: string[]
  outputTruncated: boolean
  cleanupConfirmed?: boolean
  cleanupUnconfirmable?: string[]
}

/** The `bash-script` run the service drives; created by `StudyEnvironment.createBashScriptRun`. */
export interface BashScriptRuntime {
  readonly id: string
  /** Checks the script and its stops, asks the learner, and starts the script under Codebook's Bash debugger. */
  prepare(): Promise<void>
  view(): BashScriptView
  onDidChange(listener: () => void): { dispose(): void }
  continue(pause: PauseIdentity): Promise<void>
  stop(): Promise<void>
}
