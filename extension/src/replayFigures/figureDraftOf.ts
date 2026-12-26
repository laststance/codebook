import type { HistoryEntryBase } from '../historyStorageDescriptor'
import type { CitableEvent } from '../utils/recordingJournalScan'

import type { TraceTableRecord } from './explainerRecords'
import { isOtherValue, recordedFactAt } from './recordedFact'
import { recordedStopsOf, type RecordedStop } from './recordedStops'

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
/** What one inspected value reads at each stop; `undefined` where the stop does not hold it. */
type ValueCourse = {
  fact: string
  readings: (ReturnType<typeof readingsAt> | undefined)[]
}

/** Reads a value at a stop for a comparison with the others. Called by {@link figureDraftOf}. @example readingsAt(stop, 'delay') // => { inspected: '200' } */
function readingsAt(stop: RecordedStop, fact: string) {
  const read = recordedFactAt(stop, fact)
  return read.status === 'recorded' ? read.readings : undefined
}
/** Says whether the recording proves that a value changed between two stops that follow each other in its course. Called by {@link figureDraftOf}. @example hasChanged({ fact: 'i', readings: [{ variables: '1' }, undefined, { variables: '2' }] }) // => true */
function hasChanged({ readings }: ValueCourse): boolean {
  const held = readings.filter((reading) => reading !== undefined)
  return held.some((here, index) => {
    const above = held[index - 1]
    return above !== undefined && isOtherValue(above, here)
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
      readings: stops.map((stop) => readingsAt(stop, fact)),
    }))
    .filter(
      ({ readings }) =>
        readings.filter((reading) => reading !== undefined).length > 1,
    )
  const changing = courses.filter(hasChanged)
  if (changing.length === 0) return {}
  const columns = [
    ...changing,
    ...courses.filter((course) => !changing.includes(course)),
  ].slice(0, DRAFT_LIMITS.columns)
  const rows = stops.flatMap(({ sequence }, index) => {
    const gaps = columns
      .filter(({ readings }) => readings[index] === undefined)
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
