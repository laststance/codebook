import type { HistoryEntryBase } from '../historyStorageDescriptor'
import type { NodeServerStopEntry } from '../nodeServerHistorySchemas'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import type { NodeTestFact } from '../utils/inspectNodeTestVariables'
import { maskSavedDebugSnapshot } from '../utils/maskSavedDebugSnapshot'
import { maskSavedFacts } from '../utils/maskSavedFacts'
import type { CitableEvent } from '../utils/recordingJournalScan'
import { stripTerminalControls } from '../utils/stripTerminalControls'
import { toTestShapedFacts } from '../utils/toTestShapedFacts'

/** A stop entry of any history profile: a test history lists its facts, every other keeps them by `<mode>:<path>`, and a Chrome extension's capture belongs to a pause. */
type StopEntry = HistoryEntryBase & {
  facts: readonly NodeTestFact[] | NodeServerStopEntry['facts']
  debuggerSnapshot: ReplayDebugSnapshot
  pauseId?: string
}

/** A recorded stop as a figure reads it: where it stands in the replay, and its values, masked. */
export type RecordedStop = {
  /** The sequence a record cites it by. */
  sequence: number
  /** The event the shared playhead selects for it: the stop itself, or the pause a Chrome extension's capture belongs to. A replay's order is the order of these. */
  moment: number
  /** When that event happened, in milliseconds of the run. */
  elapsedMs: number
  path: string
  line: number
  /** The stopped function, as the debugger named it. */
  functionName: string
  facts: readonly NodeTestFact[]
  /** The debugger's state; its first frame is the stopped one. */
  snapshot: ReplayDebugSnapshot
  /** Why the run attributes this stop to no test, when it does: no figure may cite it. */
  withdrawal?: string
}

/** Says whether an entry of a verified history is a stop with its recorded values. @example isStopEntry({ type: 'output', sequence: 1, elapsedMs: 0 }) // => false */
const isStopEntry = (entry: HistoryEntryBase): entry is StopEntry =>
  'debuggerSnapshot' in entry && 'facts' in entry

/** Finds the event that opened each pause of a Chrome extension history. @example openingsOf(entries).get('p1')?.sequence // => 3 */
const openingsOf = (
  entries: readonly HistoryEntryBase[],
): ReadonlyMap<unknown, HistoryEntryBase> =>
  new Map(
    entries.flatMap((entry) =>
      entry.type === 'pause-open' && 'pauseId' in entry
        ? [[entry.pauseId, entry] as const]
        : [],
    ),
  )

/**
 * Reads the stops of a verified history as figures need them, every value masked again and free of terminal controls, as each other surface of a replay reads them.
 * Called by {@link NodeHistoryStore} when a chat saves figures and when a replay draws them, so both read the same values.
 * @param entries - The history's entries in journal order.
 * @param citable - The events a learning step may cite ({@link NodeHistoryStore.citableEventsOf}); only a stop among them counts.
 * @returns The stops in the order in which the replay shows them.
 * @example recordedStopsOf(history.entries, store.citableEventsOf(history)).map(({ sequence }) => sequence) // => [2, 3, 6]
 */
export function recordedStopsOf(
  entries: readonly HistoryEntryBase[],
  citable: ReadonlyMap<number, CitableEvent>,
): RecordedStop[] {
  const openings = openingsOf(entries)
  return entries
    .flatMap((entry): RecordedStop[] => {
      const event = citable.get(entry.sequence)
      if (!isStopEntry(entry) || event?.type !== 'stop') return []
      const snapshot = maskSavedDebugSnapshot(entry.debuggerSnapshot)
      const shownAt = openings.get(entry.pauseId) ?? entry
      return [
        {
          sequence: entry.sequence,
          moment: shownAt.sequence,
          elapsedMs: shownAt.elapsedMs,
          path: stripTerminalControls(event.path),
          line: event.line,
          functionName: stripTerminalControls(snapshot.frames[0]?.name ?? ''),
          facts: shownFactsOf(entry.facts),
          snapshot,
          ...(event.unattributed === undefined
            ? {}
            : { withdrawal: event.unattributed }),
        },
      ]
    })
    .sort((one, other) => one.moment - other.moment)
}

/** Gives a stop's facts one form, whichever profile saved them, and masks them after the controls are gone, so none can hide a credential from the mask. @example shownFactsOf({ 'value:page': '2' }) // => [{ path: 'page', mode: 'value', display: '2' }] */
function shownFactsOf(facts: StopEntry['facts']): readonly NodeTestFact[] {
  const listed = isFactList(facts)
    ? facts.map((fact) => ({
        ...fact,
        path: stripTerminalControls(fact.path),
        display: stripTerminalControls(fact.display),
      }))
    : toTestShapedFacts(maskSavedFacts(facts))
  return maskSavedFacts(listed)
}
/** Says whether a stop's facts are a test history's list. @example isFactList([]) // => true */
const isFactList = (
  facts: StopEntry['facts'],
): facts is readonly NodeTestFact[] => Array.isArray(facts)
