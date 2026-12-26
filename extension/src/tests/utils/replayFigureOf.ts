import assert from 'node:assert/strict'

import { StudyError } from '../../errors'
import {
  projectReplayFigures,
  type ReplayFigureState,
  type ReplayFigureView,
} from '../../replayFigures/projectReplayFigures'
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

/**
 * Shows a record as the page gets it, with the playhead at an event of a replay whose events are 1 to 12; used by the tests of what a figure draws.
 * @param selected - The selected event: at one of the stops the debugger shows its values, at another event nothing is recorded.
 * @example shownAt(record, stops, 3).state.now // => 'At step 1 of 2'
 */
export function shownAt(
  record: SavedRecord,
  stops: readonly RecordedStopEntry[],
  selected: number,
): { figure: ReplayFigureView; state: ReplayFigureState } {
  const { replayFigures } = projectReplayFigures([figureFrom(record, stops)], {
    events: Array.from({ length: 12 }, (_, index) => ({ sequence: index + 1 })),
    selected,
    shownStop: stops.some(({ sequence }) => sequence === selected)
      ? selected
      : undefined,
    isPending: false,
  })
  const [figure] = replayFigures?.figures ?? [],
    [state] = replayFigures?.states ?? []
  assert.ok(figure && state)
  return { figure, state }
}
