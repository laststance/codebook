import type { OneBasedLine } from '../domainTypes'

/**
 * Gives the line a stop was declared on where it stood on another one, as the field that answers and records show beside `line`.
 *
 * Why it exists: the debugger can put a stop on a later line of the same statement, and the chat and the learner then need both lines; a stop that stood where it was declared says nothing.
 * Called for a test's stop by {@link StudyService} (`nodeTest.stops`), {@link readNodeStopResource}, {@link OwnedNodeTestRun}'s journal, {@link readTestEventsPage} and {@link testReplayHistoryOf}, and for the stops of servers and scripts by {@link adaptServerReplay}.
 *
 * @param declared - Where the stop was declared; `undefined` when nothing is known of it.
 * @param stood - Where it stood.
 * @returns `{ declaredLine }` for a moved stop, else an empty object.
 * @example declaredLineIfMoved({ line: 46 }, { line: 47 }) // => { declaredLine: 46 }
 * @example declaredLineIfMoved({ line: 46 }, { line: 46 }) // => {}
 */
export function declaredLineIfMoved(
  declared: { line: OneBasedLine } | undefined,
  stood: { line: OneBasedLine },
): { declaredLine?: OneBasedLine } {
  return declared === undefined || declared.line === stood.line
    ? {}
    : { declaredLine: declared.line }
}
