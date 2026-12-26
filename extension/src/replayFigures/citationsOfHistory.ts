import type { HistoryEntryBase } from '../historyStorageDescriptor'
import { listCitableEvents } from '../utils/listCitableEvents'
import type { CitableEvent } from '../utils/recordingJournalScan'

import { figureDraftOf } from './figureDraftOf'

/**
 * Gathers what a chat needs right before it saves an explanation of a history: the events its steps cite, and a draft of the figure the recorded values can be explained with.
 * Called for the own page of every saved history ({@link readResource}, {@link readNodeRunHistoryResource}, {@link readExtensionHistoryResource}).
 * @param entries - The history's journal entries.
 * @param citable - What a step may cite, by sequence.
 * @param eventsUri - Where the whole list of events is read.
 * @returns The members of {@link listCitableEvents}, then those of {@link figureDraftOf}.
 * @example Object.keys(citationsOfHistory(history.entries, store.citableEventsOf(history), eventsUri)) // => ['citableEvents', 'figureDraft', 'figureNote']
 */
export function citationsOfHistory(
  entries: readonly HistoryEntryBase[],
  citable: ReadonlyMap<number, CitableEvent>,
  eventsUri: string,
) {
  return {
    ...listCitableEvents(entries, citable, eventsUri),
    ...figureDraftOf(entries, citable),
  }
}
