import type { BashScriptEndEntry } from '../bashScriptHistorySchemas'

import { describeBashStopDoubt } from './describeBashStopDoubt'
import {
  describeRustEndFailureHeadline,
  rustStopsNotReachedNote,
} from './rustHistoryShared'

/** Why a stop of a Bash script can stay unreached although the script ran to its end; said wherever one did. */
export const BASH_STOP_NOT_REACHED_NOTE =
  'The line did not run, or it ran in another Bash process or as the text of an eval: Codebook pauses the script it starts and the files that script sources, not a script that one starts by its path or with bash. Or the line stands in a background job that still ran when the script ended: Codebook ends such jobs with the script.'

/**
 * Words the exit code of a Bash script beside the one the article expects.
 * Called by {@link describeBashScriptEndHeadline}, the status item and the Saved studies row.
 * @param result - Both codes.
 * @returns The code, and the expected one when it differs.
 * @example describeBashExitCode({ exitCode: 2, expectedExitCode: 0 }) // => 'exit code 2 (0 expected)'
 */
export function describeBashExitCode({
  exitCode,
  expectedExitCode,
}: {
  exitCode: number
  expectedExitCode: number
}): string {
  return exitCode === expectedExitCode
    ? `exit code ${exitCode}`
    : `exit code ${exitCode} (${expectedExitCode} expected)`
}

/**
 * Words how a recorded Bash script run ended, in one line.
 * Called through {@link describeRunEndHeadline} and by {@link describeBashScriptEndRegion}.
 * @param end - The run's `end` entry.
 * @returns The headline.
 * @example describeBashScriptEndHeadline({ kind: 'exited', result: { exitCode: 0, expectedExitCode: 0 } }) // => 'Script ended with exit code 0'
 */
export function describeBashScriptEndHeadline(
  end: Pick<BashScriptEndEntry, 'kind' | 'result' | 'failure' | 'stoppedBy'>,
): string {
  if (end.kind === 'failed') return describeRustEndFailureHeadline(end.failure)
  if (end.result) return `Script ended with ${describeBashExitCode(end.result)}`
  return end.stoppedBy === 'learner'
    ? 'Stopped in the debugger before the script ended'
    : 'Stopped by Codebook before the script ended'
}

/**
 * Says of each stop that was not reached why: it could not be shown for certain, or its line did not run.
 * Called by {@link describeBashScriptEndRegion}.
 * @param end - The run's `end` entry.
 * @returns One sentence per reason; none when every stop was reached.
 */
function stopNotes(
  end: Pick<BashScriptEndEntry, 'kind' | 'stopsNotReached' | 'stopsDeclined'>,
): string[] {
  const { stopsDeclined = [] } = end
  const declined = new Set(stopsDeclined.map(({ stopIndex }) => stopIndex))
  const missed = rustStopsNotReachedNote(
    end.stopsNotReached.filter((index) => !declined.has(index)),
  )
  return [
    ...stopsDeclined.map(({ stopIndex, doubt }) =>
      describeBashStopDoubt(`Stop ${stopIndex + 1}`, doubt),
    ),
    ...(missed === undefined ? [] : [missed]),
    // A run that was stopped or failed had no chance to reach them.
    ...(missed !== undefined && end.kind === 'exited'
      ? [BASH_STOP_NOT_REACHED_NOTE]
      : []),
  ]
}

/**
 * Words what the Application pane says at the end of a Bash script replay: the headline, and the stops not reached with why that happens.
 * Called through {@link describeRunEndRegion}.
 * @param end - The run's `end` entry.
 * @returns The state line and the note under it, absent when every stop was reached.
 * @example describeBashScriptEndRegion(end).state // => 'Script ended with exit code 0'
 */
export function describeBashScriptEndRegion(
  end: Omit<
    BashScriptEndEntry,
    'type' | 'sequence' | 'elapsedMs' | 'stopsReached'
  >,
): { state: string; note?: string } {
  const notes = stopNotes(end)
  return {
    state: describeBashScriptEndHeadline(end),
    ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
  }
}
