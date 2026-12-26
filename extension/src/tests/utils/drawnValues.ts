import { recordedStopsOf } from '../../replayFigures/recordedStops'
import type { SavedFigure } from '../../replayFigures/resolveExplainer'
import { figureOfSavedRecord } from '../../replayFigures/savedExplainers'
import { maskStopInspections } from '../../utils/maskStopInspections'

import { citableEventsOf, type RecordedStopEntry } from './recordedStopEntry'

/** Reads the stops of a journal as an opened replay gets them: the store masks their inspections when it reads the file. */
const readStops = (stops: readonly RecordedStopEntry[]) =>
  recordedStopsOf(stops.map(maskStopInspections), citableEventsOf(stops))

/** Lists what a figure shows of its values: the text, `·` for a gap, and `*` behind a changed one. */
function shownValuesOf(figure: SavedFigure): string[] {
  if (figure.kind === 'notice') return [figure.notice]
  if (figure.kind !== 'carry' && figure.kind !== 'trace-table')
    throw new Error(`A ${figure.kind} has no values side by side.`)
  const cells =
    figure.kind === 'carry'
      ? figure.steps.map(({ cell }) => cell)
      : figure.rows.flatMap((row) => row.cells)
  return cells.map((cell) =>
    'isGap' in cell ? '·' : `${cell.text}${cell.isChanged ? '*' : ''}`,
  )
}

/**
 * Draws a Trace Table of one value over all given stops, as an opened replay does.
 * Used by the figure tests that ask which value reads as changed.
 * @example columnOver('i', stops) // => ['0', '1*']
 */
export function columnOver(
  fact: string,
  stops: readonly RecordedStopEntry[],
): string[] {
  const record = {
    id: 'course',
    kind: 'trace-table',
    title: 'Course',
    point: 'It changes.',
    columns: [{ label: fact, fact }],
    rows: stops.map(({ sequence }) => ({ stop: sequence })),
  }
  return shownValuesOf(figureOfSavedRecord(record, 1, readStops(stops)))
}

/**
 * Draws several values of one stop in a carry figure, as an opened replay does.
 * Used by the figure tests that ask which values are masked.
 * @example carriedAt(stop, ['card.x', 'entry.value.id']) // => ['900', '[masked]']
 */
export function carriedAt(
  stop: RecordedStopEntry,
  facts: readonly string[],
): string[] {
  const record = {
    id: 'values',
    kind: 'carry',
    title: 'Values',
    point: 'What the stop holds.',
    steps: facts.map((fact) => ({ stop: stop.sequence, fact, label: 'here' })),
  }
  return shownValuesOf(figureOfSavedRecord(record, 1, readStops([stop])))
}
