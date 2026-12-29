import { z } from 'zod'

import { pagesWhereChanged } from '../utils/pagesWhereChanged'

import { createVariableCheck } from './createVariableCheck'
import {
  cellOf,
  checkOneEach,
  checkOrder,
  isOtherCell,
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
  excerptOf,
  factPath,
  plainText,
  stopSequence,
  TEXT_LIMITS,
} from './recordFields'
import { SHOWN_VALUE_CHARS } from './startOfText'

/** Trace Table: one row for each stop, one column for each fact. */
export const traceTableSchema = z.strictObject({
  ...commonFields,
  kind: z.literal('trace-table'),
  columns: z
    .array(
      z.strictObject({ label: plainText(TEXT_LIMITS.name), fact: factPath }),
    )
    .min(1),
  rows: z
    .array(
      z.strictObject({
        stop: stopSequence,
        label: plainText(TEXT_LIMITS.name).optional(),
        gaps: z.array(factPath).optional(),
      }),
    )
    .min(2),
})
export type TraceTableRecord = z.infer<typeof traceTableSchema>
/** A Trace Table with its recorded values. */
export type TraceTableFigure = Pick<
  TraceTableRecord,
  'kind' | 'id' | 'title' | 'point' | 'columns'
> & { rows: (FigureMoment & { label?: string; cells: FigureCell[] })[] }
/** A Trace Table as the page draws it. */
export type TraceTableView = Pick<
  TraceTableRecord,
  'kind' | 'id' | 'title' | 'point' | 'columns'
> & {
  rows: (FigureMomentView & { label?: string; cells: FigureCellView[] })[]
}

/** Checks the gaps of a Trace Table's rows against its columns, and that no column is a gap in every row. Called by {@link resolveTraceTable}. @example checkGaps(record, report) // notes “rows[0].gaps[0]: “x” is the fact of no column.” */
function checkGaps({ columns, rows }: TraceTableRecord, report: Report): void {
  const facts = new Set(columns.map(({ fact }) => fact))
  rows.forEach(({ gaps = [] }, row) =>
    gaps.forEach((gap, index) => {
      if (!facts.has(gap))
        report.add(
          `rows[${row}].gaps[${index}]`,
          `“${excerptOf(gap)}” is the fact of no column; the columns have ${[...facts].map(excerptOf).join(', ')}.`,
        )
    }),
  )
  columns.forEach(({ fact }, index) => {
    if (rows.every(({ gaps }) => gaps?.includes(fact)))
      report.add(
        `columns[${index}].fact`,
        `“${excerptOf(fact)}” is a gap in every row. Take the column out.`,
      )
  })
}
/** Reads the values of a Trace Table. Called by {@link resolveExplainer}. @example resolveTraceTable(record, stops, report)?.kind // => 'trace-table' */
export function resolveTraceTable(
  record: TraceTableRecord,
  stops: StopsBySequence,
  report: Report,
): TraceTableFigure {
  const { kind, id, title, point, columns, rows } = record
  checkGaps(record, report)
  const cited = rows.map(({ stop }, row) =>
    stopAt(stop, `rows[${row}]`, stops, report),
  )
  checkOrder(cited, 'rows', report)
  checkOneEach(rows, 'rows', report)
  const cells = rows.map(({ gaps }, row) =>
    columns.map(({ fact }) => {
      const stop = cited[row]
      return (
        stop &&
        cellOf(
          { fact, isGap: gaps?.includes(fact) ?? false, stop },
          `rows[${row}]`,
          report,
        )
      )
    }),
  )
  const isOneVariable = createVariableCheck()
  return {
    ...{ kind, id, title, point, columns },
    rows: rows.flatMap(({ label }, row) => {
      const stop = cited[row]
      if (!stop) return []
      return [
        {
          ...momentOf(stop),
          ...(label === undefined ? {} : { label }),
          cells: columns.flatMap(({ fact }, column) => {
            const cell = cells[row]?.[column]
            if (!cell) return []
            const stopAbove = cited[row - 1]
            const isChanged =
              stopAbove !== undefined &&
              isOtherCell(cells[row - 1]?.[column], cell) &&
              isOneVariable(stopAbove, stop, fact)
            return [shownCellOf(cell, isChanged)]
          }),
        },
      ]
    }),
  }
}

/** Gives a Trace Table its form for the page; the head of a row names the application's page where it is another one than in the rows above. Called by {@link figureViewOf}. @example viewOfTraceTable(figure, positions).rows[0]?.when // => '0.42 s · casing.ts:31' */
export function viewOfTraceTable(
  { kind, id, title, point, columns, rows }: TraceTableFigure,
  positions: FigurePositions,
): TraceTableView {
  const newPages = pagesWhereChanged(rows.map(({ page }) => page))
  return {
    ...{ kind, id },
    ...shownWords({ title, point }),
    columns: columns.map((column) => shownWords(column)),
    rows: rows.map((row, index) => ({
      ...momentViewOf(row, positions, newPages[index]),
      ...(row.label === undefined ? {} : shownWords({ label: row.label })),
      cells: row.cells.map((cell) =>
        cellViewOf(cell, SHOWN_VALUE_CHARS['trace-table']),
      ),
    })),
  }
}
/** Tells a Trace Table row by row. Called by {@link drawnFigureOf}. @example tellTraceTable(figure, maskText) // => ['stop 18 (called): text x = 820; card x = Not recorded at this moment'] */
export const tellTraceTable = (
  { columns, rows }: TraceTableFigure,
  maskText: MaskText,
): string[] =>
  rows.map(({ stop, label, cells }) => {
    const values = cells.map((cell, index) =>
      tellCell(columns[index]?.label ?? '', cell, {
        most: SHOWN_VALUE_CHARS['trace-table'],
        maskText,
      }),
    )
    return `stop ${stop}${label === undefined ? '' : ` (${label})`}: ${values.join('; ')}`
  })
