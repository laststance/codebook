import type { NodeServerStopEntry } from '../nodeServerHistorySchemas'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'

import type { NodeTestFact } from './inspectNodeTestVariables'
import { maskInspections } from './maskInspections'
import { maskedStateOf } from './maskSavedDebugSnapshot'

/** A stop entry of any history: a test history lists its facts, every other keeps them by `<mode>:<path>`. */
type StopWithInspections = {
  facts: readonly NodeTestFact[] | NodeServerStopEntry['facts']
  debuggerSnapshot: ReplayDebugSnapshot
}

/** Says whether a journal entry holds inspections with the debugger state of their stop. Called by {@link maskStopInspections}. @example holdsInspections({ type: 'output' }) // => false */
const holdsInspections = <Entry extends object>(
  entry: Entry,
): entry is Entry & StopWithInspections =>
  'facts' in entry && 'debuggerSnapshot' in entry

/**
 * Masks the inspections of a journal's entry by the debugger state it holds ({@link maskInspections}).
 *
 * Why it exists: every history of a run, whichever profile, is written by one writer and read by one store. Both call this for each entry, so no kind of run and no surface has to remember it.
 * Called by {@link NodeHistoryJournalWriter} before an entry is written, and by {@link NodeHistoryStore.read} for each entry of a verified journal, after its hash was checked; the file is never written again.
 * @param entry - An entry of any profile.
 * @returns A stop with its facts masked; any other entry as it is.
 * @example maskStopInspections(stopEntry).facts // => { 'value:entry.value.id': '[masked]', 'value:card.id': '7' }
 */
export function maskStopInspections<Entry extends object>(entry: Entry): Entry {
  if (!holdsInspections(entry)) return entry
  return {
    ...entry,
    facts: maskInspections(entry.facts, maskedStateOf(entry.debuggerSnapshot)),
  }
}
