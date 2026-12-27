import type { BashStopDoubt } from './bashSourceReads'
import type { RunId, StopIndex } from './domainTypes'
import type {
  ConfirmedLldbRunState,
  DebuggedRunEnd,
  DebuggedRunHistorySink,
  DebuggedRunRuntime,
  DebuggedRunViewFields,
  LldbRunEndStops,
} from './lldbRunTypes'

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
  runId: RunId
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

/** A declared stop that may have been reached, without certain evidence for its command and its text; it was not shown. */
export type BashDeclinedStop = {
  /** Zero-based index of the declared stop. */
  stopIndex: StopIndex
  doubt: BashStopDoubt
}

/** The declared stops of a run at its end, with the reached and the declined ones named. */
type BashScriptEndStops = LldbRunEndStops & {
  /** The stops among those not reached whose line did run. */
  stopsDeclined?: BashDeclinedStop[]
}

/** How a run ended, as it tells its history. */
export type BashScriptEnd = DebuggedRunEnd<BashScriptEndStops>

/** Through which a live run feeds its history; started after the learner confirmed. */
export interface BashScriptHistorySink extends DebuggedRunHistorySink<
  BashScriptTargetFacts,
  BashScriptEnd
> {}

/** What a live `bash-script` run shows the service; a plain snapshot. */
export type BashScriptView = DebuggedRunViewFields<BashScriptState> & {
  script: string
  cwd: string
  argCount: number
  /** Known once Bash reached the debugger. */
  bashVersion?: string
  /** After a stop: whether Bash ended by itself, which runs the script's `EXIT` trap to its end, or was killed, and nobody saw how far the trap came. */
  exitTrap?: 'ran' | 'unconfirmed'
  /** The stops that could not be shown for certain so far; until the script ended, one of them can still be shown. */
  stopsDeclined: BashDeclinedStop[]
}

/** The `bash-script` run the service drives; created by `StudyEnvironment.createBashScriptRun`. */
export type BashScriptRuntime = DebuggedRunRuntime<BashScriptView>
