import { z } from 'zod'

import {
  cellOf,
  checkOrder,
  momentOf,
  shownCellOf,
  stopAt,
  type FigureCell,
  type FigureMoment,
  type Report,
  type StopsBySequence,
} from './figureParts'
import {
  cellViewOf,
  momentViewOf,
  shownWords,
  tellCell,
  type FigureCellView,
  type FigureMomentView,
  type FigurePositions,
  type MaskText,
} from './figureViews'
import {
  commonFields,
  factPath,
  plainText,
  stopSequence,
  TEXT_LIMITS,
} from './recordFields'
import { SHOWN_TYPE_CHARS, SHOWN_VALUE_CHARS, startOfText } from './startOfText'

/** 運搬型: one value on its way through several steps, and its form at each. */
export const carrySchema = z.strictObject({
  ...commonFields,
  kind: z.literal('carry'),
  steps: z
    .array(
      z.strictObject({
        stop: stopSequence,
        fact: factPath,
        label: plainText(TEXT_LIMITS.label),
        note: plainText(TEXT_LIMITS.note).optional(),
        gap: z.boolean().optional(),
      }),
    )
    .min(2)
    .max(12),
})
type CarryRecord = z.infer<typeof carrySchema>
/** A 運搬型 figure with its recorded values. */
export type CarryFigure = Pick<
  CarryRecord,
  'kind' | 'id' | 'title' | 'point'
> & {
  steps: (FigureMoment & {
    label: string
    note?: string
    fact: string
    cell: FigureCell
  })[]
}
/** A 運搬型 figure as the page draws it. */
export type CarryView = Pick<CarryRecord, 'kind' | 'id' | 'title' | 'point'> & {
  steps: (FigureMomentView & {
    label: string
    note?: string
    /** The path with the type, where one is recorded: `columnName · string`. */
    fact: string
    cell: FigureCellView
  })[]
}

/** Reads the values of a 運搬型 figure. Called by {@link resolveExplainer}. @example resolveCarry(record, stops, report)?.kind // => 'carry' */
export function resolveCarry(
  { kind, id, title, point, steps }: CarryRecord,
  stops: StopsBySequence,
  report: Report,
): CarryFigure {
  const cited = steps.map(({ stop }, step) =>
    stopAt(stop, `steps[${step}]`, stops, report),
  )
  checkOrder(cited, 'steps', report)
  if (steps.filter(({ gap }) => !gap).length < 2)
    report.add(
      'steps',
      'at least two steps need a recorded value, so that the reader sees it change.',
    )
  return {
    ...{ kind, id, title, point },
    steps: steps.flatMap(({ stop: sequence, fact, label, note, gap }, step) => {
      const place = `steps[${step}]`
      const first = steps.findIndex(
        (other) => other.stop === sequence && other.fact === fact,
      )
      if (first < step)
        report.add(place, `repeats the stop and the fact of steps[${first}].`)
      const stop = cited[step]
      const cell =
        stop && cellOf({ fact, isGap: gap ?? false, stop }, place, report)
      if (!stop || !cell) return []
      return [
        {
          ...momentOf(stop),
          ...{ label, fact },
          ...(note === undefined ? {} : { note }),
          cell: shownCellOf(cell, false),
        },
      ]
    }),
  }
}

/** Gives a 運搬型 figure its form for the page. Called by {@link figureViewOf}. @example viewOfCarry(figure, positions).steps[0]?.fact // => 'columnName · string' */
export const viewOfCarry = (
  { kind, id, title, point, steps }: CarryFigure,
  positions: FigurePositions,
): CarryView => ({
  ...{ kind, id },
  ...shownWords({ title, point }),
  steps: steps.map(({ label, note, fact, cell, ...moment }) => ({
    ...momentViewOf(moment, positions),
    ...shownWords({ label, ...(note === undefined ? {} : { note }) }),
    ...shownWords({
      fact:
        'type' in cell && cell.type
          ? `${fact} · ${startOfText(cell.type, SHOWN_TYPE_CHARS)}`
          : fact,
    }),
    cell: cellViewOf(cell, SHOWN_VALUE_CHARS.carry),
  })),
})
/** Tells a 運搬型 figure step by step. Called by {@link drawnFigureOf}. @example tellCarry(figure, maskText) // => ['stop 3 (Typed): form.price = "120"'] */
export const tellCarry = (
  { steps }: CarryFigure,
  maskText: MaskText,
): string[] =>
  steps.map(
    ({ stop, label, fact, cell }) =>
      `stop ${stop} (${label}): ${tellCell(fact, cell, { most: SHOWN_VALUE_CHARS.carry, maskText })}`,
  )
