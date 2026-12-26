import assert from 'node:assert/strict'

import { StudyError } from '../../errors'
import { recordedStopsOf } from '../../replayFigures/recordedStops'
import type { SavedFigure } from '../../replayFigures/resolveExplainer'
import {
  checkedExplainers,
  figureOfSavedRecord,
  type SavedExplainers,
  type SavedRecord,
} from '../../replayFigures/savedExplainers'
import { maskStopInspections } from '../../utils/maskStopInspections'

import { citableEventsOf, type RecordedStopEntry } from './recordedStopEntry'

/** What a replay without figures has. */
export const NO_FIGURES: SavedExplainers = { version: 1, records: [] }

/** Reads the stops of a history as the store does, which masks what they inspected when it reads the journal; used by {@link figureFrom} and {@link refusalOf}. @example stopsOf([recordedStopEntry(3, {})]).length // => 1 */
export const stopsOf = (
  stops: readonly RecordedStopEntry[],
): ReturnType<typeof recordedStopsOf> =>
  recordedStopsOf(stops.map(maskStopInspections), citableEventsOf(stops))

/** Draws one record from the given stops, as an opened replay does; used by the tests of every kind of figure. @example figureFrom(record, stops).kind // => 'carry' */
export const figureFrom = (
  record: SavedRecord,
  stops: readonly RecordedStopEntry[],
  version = 1,
): SavedFigure => figureOfSavedRecord(record, version, stopsOf(stops))

/** Gives the refusal of a save with the given records, or 'saved'; used by the tests of every kind of figure. @example refusalOf([record], stops) // => 'saved' */
export function refusalOf(
  records: readonly SavedRecord[],
  stops: readonly RecordedStopEntry[],
  kept = NO_FIGURES,
): string {
  try {
    checkedExplainers(records, stopsOf(stops), kept)
    return 'saved'
  } catch (error) {
    assert.ok(error instanceof StudyError)
    return error.message
  }
}
