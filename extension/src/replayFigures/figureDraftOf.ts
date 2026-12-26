import type { HistoryEntryBase } from '../historyStorageDescriptor'
import type { CitableEvent } from '../utils/recordingJournalScan'

import { compareReadings } from './compareValues'
import { createVariableCheck, type VariableCheck } from './createVariableCheck'
import { recordedFactAt, type RecordedFact } from './recordedFact'
import { recordedStopsOf, type RecordedStop } from './recordedStops'
import type { TraceTableRecord } from './traceTable'

/** How many columns and rows a draft has at most: what still reads at a glance beside an explanation. The chat may take others. */
const DRAFT_LIMITS = { columns: 4, rows: 32 }
/** What the chat does with the draft; a figure nobody asked for helps no learner. */
const DRAFT_NOTE =
  'These values changed from stop to stop. When your answer is about how they change, save this record in explainers with your explanation: add title and point (the answer) in the learner’s language, give each column a label, and drop what the answer does not need. references/explainer-recorded.md of the skill says more.'

/** A Trace Table without its words: what the recording alone can say. */
type TraceTableDraft = Pick<TraceTableRecord, 'id' | 'kind'> & {
  columns: { fact: string }[]
  rows: { stop: number; gaps?: string[] }[]
}
/** What each stop holds of one inspected value. */
type ValueCourse = { fact: string; held: readonly RecordedFact[] }

/** Counts the stops that hold a value. Called by {@link figureDraftOf}. @example heldOften({ fact: 'delay', held }) // => 2 */
const heldOften = ({ held }: ValueCourse): number =>
  held.filter(({ status }) => status === 'recorded').length
/** Says whether the recording proves that the value changed from one stop that holds it to the next, both of one variable; the same name in another function or block is another one. Called by {@link figureDraftOf}. @example hasChanged({ fact: 'tries', held }, stops, createVariableCheck()) // => true */
function hasChanged(
  { fact, held }: ValueCourse,
  stops: readonly RecordedStop[],
  isOneVariable: VariableCheck,
): boolean {
  const readings = held.flatMap((value, index) =>
    value.status === 'recorded'
      ? [{ stop: stops[index]!, readings: value.readings }]
      : [],
  )
  return readings.some((here, index) => {
    const above = readings[index - 1]
    return (
      above !== undefined &&
      compareReadings(above.readings, here.readings) === 'other' &&
      isOneVariable(above.stop, here.stop, fact)
    )
  })
}

/**
 * Drafts the Trace Table a recorded run can be explained with: the values the run inspected that several stops hold, the changing ones first, with the gaps of each stop.
 *
 * Why it exists: a chat has to build the record from the stops, their facts and their gaps, and a chat that does not (Devin Local, 2026-12-26) leaves the learner with sentences about numbers. The recording knows all but the words.
 * Called by {@link citationsOfHistory} for a history's own page, which a chat reads right before it saves.
 *
 * @param entries - The history's entries in journal order.
 * @param citable - The events a step may cite; only a stop among them can stand in a figure.
 * @returns `figureDraft` and `figureNote`; nothing when no inspected value changed.
 * @example figureDraftOf(history.entries, store.citableEventsOf(history)).figureDraft?.rows // => [{ stop: 3, gaps: ['delay'] }, { stop: 5 }]
 */
export function figureDraftOf(
  entries: readonly HistoryEntryBase[],
  citable: ReadonlyMap<number, CitableEvent>,
): { figureDraft?: TraceTableDraft; figureNote?: string } {
  const stops = recordedStopsOf(entries, citable)
    .filter(({ withdrawal }) => withdrawal === undefined)
    .slice(0, DRAFT_LIMITS.rows)
  const inspected = stops.flatMap(({ facts }) =>
    facts.filter(({ mode }) => mode === 'value').map(({ path }) => path),
  )
  const courses = [...new Set(inspected)]
    .map((fact) => ({
      fact,
      held: stops.map((stop) => recordedFactAt(stop, fact)),
    }))
    // A name that stands for several values at a stop is neither a value nor a gap there, and the save would refuse it.
    .filter(
      (course) =>
        heldOften(course) > 1 &&
        course.held.every(({ status }) => status !== 'ambiguous'),
    )
  const isOneVariable = createVariableCheck()
  const changing = courses.filter((course) =>
    hasChanged(course, stops, isOneVariable),
  )
  if (changing.length === 0) return {}
  const columns = [
    ...changing,
    ...courses.filter((course) => !changing.includes(course)),
  ].slice(0, DRAFT_LIMITS.columns)
  const rows = stops.flatMap(({ sequence }, index) => {
    const gaps = columns
      .filter(({ held }) => held[index]?.status !== 'recorded')
      .map(({ fact }) => fact)
    // A stop that holds none of the values says nothing here.
    if (gaps.length === columns.length) return []
    return [{ stop: sequence, ...(gaps.length > 0 ? { gaps } : {}) }]
  })
  return {
    figureDraft: {
      id: 'values',
      kind: 'trace-table',
      columns: columns.map(({ fact }) => ({ fact })),
      rows,
    },
    figureNote: DRAFT_NOTE,
  }
}
