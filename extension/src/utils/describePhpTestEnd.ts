import type { OneBasedLine } from '../domainTypes'
import type { PhpTestEndEntry } from '../phpTestHistorySchemas'
import type { PhpPassedStop } from '../phpTestRuntimeTypes'

import { describeObservedExitCode } from './describeObservedExitCode'
import {
  describeRustEndFailureHeadline,
  rustStopsNotReachedNote,
} from './rustHistoryShared'

/** Why a stop of a PHP test can stay unreached although PHPUnit ran to its end; said wherever one did. */
export const PHP_STOP_NOT_REACHED_NOTE =
  "The line did not run in the chosen test, or it ran in code given to `php -r`, where Xdebug does not pause, or Codebook let it pass because the file had changed or nobody could tell which test was running, which the Debug Console says. PHPUnit's report says whether the test ran at all."

/** What is added when nobody saw PHP end. */
const PHP_END_UNSEEN_NOTE =
  'PHP ended without telling its debugger, so a stop may have been run over unseen.'

/** The stops of a run at its end, as the history's `end` and the run's view both hold them. */
type EndedStops = Pick<
  PhpTestEndEntry,
  'stopsReached' | 'stopsPassed' | 'isEndUnseen'
>

/**
 * Says why a declared stop can have stayed unreached in a test that PHPUnit ran to its end.
 * Called by {@link projectPhpTestState} for the run resource and by {@link describePhpTestEndRegion} for the replay, for a run that missed a stop.
 * @param end - Whether PHP ended without telling its debugger.
 * @returns The reasons.
 * @example describePhpStopsNotReached({ isEndUnseen: true }) // => 'The line did not run in the chosen test, … unseen.'
 */
export function describePhpStopsNotReached({
  isEndUnseen,
}: Pick<EndedStops, 'isEndUnseen'>): string {
  return isEndUnseen
    ? `${PHP_STOP_NOT_REACHED_NOTE} ${PHP_END_UNSEEN_NOTE}`
    : PHP_STOP_NOT_REACHED_NOTE
}

/**
 * Says how often the program ran over a declared stop outside the chosen test, where Codebook does not pause.
 *
 * Why it exists: a stop that was run over in a data provider or a fork and never in the test would else look like a line that never ran.
 * Called by {@link projectPhpTestState} and {@link describePhpTestEndRegion}.
 * @param stops - The stops that were run over, the ones the chosen test reached, and where the declared stops stand. The run resource counts stops from 0 and a replay from 1, so the resource gives the places, and the sentence names them.
 * @returns The sentences, or `undefined` when none was run over.
 * @example describePhpStopsPassed({ stopsPassed: [{ stopIndex: 0, count: 3 }], stopsReached: [0] }) // => 'Stop 1 was also run over 3 times outside the chosen test: …'
 */
export function describePhpStopsPassed({
  stopsPassed = [],
  stopsReached,
  stops = [],
}: {
  stopsPassed?: readonly PhpPassedStop[]
  stopsReached: readonly number[]
  stops?: ReadonlyArray<{ path: string; line: OneBasedLine }>
}): string | undefined {
  if (stopsPassed.length === 0) return undefined
  const reached = new Set(stopsReached)
  const sentences = stopsPassed.map(({ stopIndex, count }) => {
    const times = count === 1 ? 'once' : `${count} times`
    // "Also" is true only of a stop that was shown.
    const verb = reached.has(stopIndex) ? 'was also run over' : 'was run over'
    const place = stops[stopIndex]
    const named = place
      ? `${place.path} line ${place.line}`
      : `Stop ${stopIndex + 1}`
    return `${named} ${verb} ${times} outside the chosen test`
  })
  return `${sentences.join('. ')}: in a bootstrap file, a data provider, or a forked or another PHP process. Codebook went on there.`
}

/**
 * Words how a recorded PHP test run ended, in one line; PHPUnit's exit code is quoted and not judged.
 * Called through {@link describeRunEndHeadline} and by {@link describePhpTestEndRegion}.
 * @param end - The run's `end` entry.
 * @returns The headline.
 * @example describePhpTestEndHeadline({ kind: 'exited', result: { exitCode: 1, expectedExitCode: 0 } }) // => 'PHPUnit ended with exit code 1 (0 expected)'
 */
export function describePhpTestEndHeadline(
  end: Pick<PhpTestEndEntry, 'kind' | 'result' | 'failure' | 'stoppedBy'>,
): string {
  if (end.kind === 'failed') return describeRustEndFailureHeadline(end.failure)
  if (end.result)
    return `PHPUnit ended with ${describeObservedExitCode(end.result)}`
  return end.stoppedBy === 'learner'
    ? 'Stopped in the debugger before PHPUnit ended'
    : 'Stopped by Codebook before PHPUnit ended'
}

/**
 * Words what the Application pane says at the end of a PHP test replay: the headline, the stops not reached with why that happens, and those run over outside the test.
 * Called through {@link describeRunEndRegion}.
 * @param end - The run's `end` entry.
 * @returns The state line and the note under it, absent when every stop was reached and none run over.
 * @example describePhpTestEndRegion(end).state // => 'PHPUnit ended with exit code 0'
 */
export function describePhpTestEndRegion(
  end: Omit<PhpTestEndEntry, 'type' | 'sequence' | 'elapsedMs'>,
): { state: string; note?: string } {
  const missed = rustStopsNotReachedNote(end.stopsNotReached)
  const notes = [
    missed,
    // A run that was stopped or failed had no chance to reach them.
    missed !== undefined && end.kind === 'exited'
      ? describePhpStopsNotReached(end)
      : undefined,
    describePhpStopsPassed(end),
  ].filter((note) => note !== undefined)
  return {
    state: describePhpTestEndHeadline(end),
    ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
  }
}
