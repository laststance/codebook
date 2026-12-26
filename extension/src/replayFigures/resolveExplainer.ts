import { formatEventSeconds } from '../utils/formatEventSeconds'

import type {
  CarryRecord,
  ExplainerRecord,
  TraceTableRecord,
} from './explainerRecords'
import { excerptOf } from './explainerRecords'
import {
  isOtherValue,
  namesHeldBy,
  recordedFactAt,
  type FactReadings,
  type RecordedFact,
} from './recordedFact'
import type { RecordedStop } from './recordedStops'

/** What stands where a stop does not hold a value. */
export const NOT_RECORDED = 'Not recorded at this moment'
/** A value as a figure shows it, or a gap: a fact its stop does not hold. */
export type FigureCell =
  | {
      text: string
      /** Set when the figure shows only the start of the text. */
      isCut?: true
      /** Set when the recording proves another value than in the row above ({@link isOtherValue}). */
      isChanged?: true
      type?: string
      scope: string
    }
  | { isGap: true }
/** The recorded moment a row or a step stands for. */
export type FigureMoment = {
  /** The stop as the record cites it. */
  stop: number
  /** The event the shared playhead selects for it. */
  moment: number
  /** The time of that event, as every surface of the replay writes it: `7.76 s`. */
  time: string
  /** The file's name with the line, `casing.ts:31`. */
  place: string
  /** The stopped function with the whole path and line, `getColumnCasing · src/casing.ts:31`. */
  wholePlace: string
}
/** A figure of a saved replay with the values Codebook read for it from the history; the words are the author's, the values, their order and their moments never are. */
export type SavedFigure =
  | (Pick<TraceTableRecord, 'kind' | 'id' | 'title' | 'point' | 'columns'> & {
      rows: (FigureMoment & { label?: string; cells: FigureCell[] })[]
    })
  | (Pick<CarryRecord, 'kind' | 'id' | 'title' | 'point'> & {
      steps: (FigureMoment & {
        label: string
        note?: string
        fact: string
        cell: FigureCell
      })[]
    })
  | {
      kind: 'notice'
      id: string
      title: string
      point?: string
      notice: string
    }

/** The most characters a figure shows of one value, less in the narrow columns of a table; the native debugger holds the whole text at that moment. */
const SHOWN_VALUE_CHARS = { 'trace-table': 80, carry: 200 }
/** The most characters a figure shows of a type's name. */
const SHOWN_TYPE_CHARS = 60
/** How many stops a refusal names. */
const NAMED_STOPS = 40

/** A cell as it is read, before it is cut for its figure. */
type ReadCell =
  | (Extract<FigureCell, { text: string }> & { readings: FactReadings })
  | Extract<FigureCell, { isGap: true }>
/** Collects what is wrong with a record. */
type Report = {
  /** Notes a problem at a place. @example report.add('rows[0].stop', 'is no stop.') */
  add: (place: string, sentence: string) => void
  /** Gives a sentence the first time and nothing after it, so the names a stop holds stand once in a refusal. @example report.once('Stop 2 holds a, b.') */
  once: (sentence: string) => string
}
/** Every stop of the history by the sequence a record cites. */
type StopsBySequence = ReadonlyMap<number, RecordedStop>

/** Cuts a text for a figure. @example cutTo('abc', 2) // => 'a…' */
const cutTo = (text: string, most: number): string =>
  text.length > most ? `${text.slice(0, most - 1)}…` : text
/** Names where a stop ran. @example momentOf(stop) // => { stop: 3, moment: 3, time: '0.42 s', place: 'casing.ts:31', wholePlace: 'getColumnCasing · src/casing.ts:31' } */
const momentOf = (stop: RecordedStop): FigureMoment => {
  const place = `${stop.path}:${stop.line}`
  return {
    stop: stop.sequence,
    moment: stop.moment,
    time: `${formatEventSeconds(stop.elapsedMs)} s`,
    place: place.slice(place.lastIndexOf('/') + 1),
    wholePlace: stop.functionName ? `${stop.functionName} · ${place}` : place,
  }
}

/** The name a debugger gives a function that has none: `<anonymous>` for JavaScript, also behind an object's name, `{{closure}}` for Rust. */
const NO_NAME = /^$|(?:^|[.\s<(])anonymous(?:$|[\s>)])|\{\{closure\}\}/
/**
 * Says whether two stops prove to stand in one function, where a name stands for the same variable; the same name in another function is another variable, which changed nothing.
 * Called by {@link resolveTraceTable} before it marks a change. Two functions without a name in one file cannot be told apart, so only the same line proves theirs.
 * @example isOneFunction(stopIn('poll', 'src/poll.ts', 9), stopIn('poll', 'src/poll.ts', 12)) // => true
 * @example isOneFunction(stopIn('<anonymous>', 'src/poll.ts', 9), stopIn('<anonymous>', 'src/poll.ts', 12)) // => false
 */
const isOneFunction = (above: RecordedStop, here: RecordedStop): boolean =>
  above.functionName === here.functionName &&
  above.path === here.path &&
  (above.line === here.line || !NO_NAME.test(here.functionName))

/**
 * Finds the stop a row or a step cites. Called by {@link resolveTraceTable} and {@link resolveCarry}.
 * @returns The stop, or undefined after noting why it cannot be cited.
 * @example stopAt(7, 'rows[0]', stops, report) // notes “rows[0].stop: 7 is no stop of this recording. Its stops are 2 (src/a.ts:3), 5 (src/a.ts:9).”
 */
function stopAt(
  sequence: number,
  place: string,
  stops: StopsBySequence,
  report: Report,
): RecordedStop | undefined {
  const stop = stops.get(sequence)
  if (!stop) {
    const named = [...stops.values()]
      .filter(({ withdrawal }) => withdrawal === undefined)
      .slice(0, NAMED_STOPS)
      .map((known) => `${known.sequence} (${known.path}:${known.line})`)
    const known =
      named.length > 0
        ? `Its stops are ${named.join(', ')}.`
        : 'It has none a figure may cite.'
    report.add(
      `${place}.stop`,
      `${sequence} is no stop of this recording. ${report.once(known)}`.trimEnd(),
    )
    return undefined
  }
  if (stop.withdrawal === undefined) return stop
  report.add(
    `${place}.stop`,
    `stop ${sequence} is attributed to no test, so no figure may cite it (${stop.withdrawal.replace(/\.$/, '')}).`,
  )
  return undefined
}
/**
 * Refuses rows or steps in another order than the recording's: a figure shows what happened first above what happened later. Called by {@link resolveTraceTable} and {@link resolveCarry}.
 * @param stops - The cited stops, undefined where one could not be found.
 * @example checkOrder([stop6, stop3], 'steps', report) // notes “steps[1].stop: stop 3 comes before stop 6 in the recording. …”
 */
function checkOrder(
  stops: readonly (RecordedStop | undefined)[],
  list: 'rows' | 'steps',
  report: Report,
): void {
  stops.forEach((stop, index) => {
    const before = stops[index - 1]
    if (stop && before && stop.moment < before.moment)
      report.add(
        `${list}[${index}].stop`,
        `stop ${stop.sequence} comes before stop ${before.sequence} in the recording. Write the ${list} in the order of the recording.`,
      )
  })
}

/** Says why a value cannot be drawn, without repeating any value. Called by {@link cellOf}. @example problemOf({ status: 'missing' }, 'card.x', stop, report) // => 'stop 18 does not hold “card.x”. Stop 18 holds userPlaced, reading.' */
function problemOf(
  fact: Exclude<RecordedFact, { status: 'recorded' }>,
  path: string,
  stop: RecordedStop,
  report: Report,
): string {
  if (fact.status === 'missing' && fact.isNamed)
    return `the value of “${excerptOf(path)}” was not recorded at stop ${stop.sequence}. Mark it as a gap.`
  if (fact.status === 'missing')
    return `stop ${stop.sequence} does not hold “${excerptOf(path)}”. ${report.once(namesHeldBy(stop, path))}`.trimEnd()
  return fact.names.length > 1
    ? `“${excerptOf(path)}” is the name of ${fact.names.length} values at stop ${stop.sequence}. Name one of them: ${fact.names.join(', ')}.`
    : `“${excerptOf(path)}” has several values at stop ${stop.sequence} that no name tells apart. Leave it out.`
}
/**
 * Reads one value of a figure, or checks its gap: a missing value that the record does not mark is refused, and so is a gap for a value that is recorded.
 * Called for each cell of a Trace Table and each step of a 運搬型 figure.
 * @param cited - The path, whether the record marks it as a gap, and the stop.
 * @param place - Where the path stands in the record.
 * @returns The cell with the text as it is recorded, or undefined after noting what is wrong.
 * @example cellOf({ fact: 'frame.origin.x', isGap: true, stop }, 'rows[0]', report) // => { isGap: true }
 */
function cellOf(
  { fact, isGap, stop }: { fact: string; isGap: boolean; stop: RecordedStop },
  place: string,
  report: Report,
): ReadCell | undefined {
  const recorded = recordedFactAt(stop, fact)
  if (isGap) {
    if (recorded.status === 'missing') return { isGap: true }
    report.add(
      place,
      `“${excerptOf(fact)}” is recorded at stop ${stop.sequence}, so it is no gap. Take the gap out.`,
    )
    return undefined
  }
  if (recorded.status !== 'recorded') {
    report.add(place, problemOf(recorded, fact, stop, report))
    return undefined
  }
  const { text, type, scope, readings } = recorded
  return {
    ...{ text, scope, readings },
    ...(type === undefined ? {} : { type: cutTo(type, SHOWN_TYPE_CHARS) }),
  }
}
/** Gives a cell its shown form: the start of a long text, and the mark of a change since the cell above. Called by {@link resolveTraceTable} and {@link resolveCarry}. @example shownCellOf({ text: '2', scope: 'Locals', readings: { variables: '2' } }, 'trace-table', { text: '1', scope: 'Locals', readings: { variables: '1' } }) // => { text: '2', scope: 'Locals', isChanged: true } */
function shownCellOf(
  cell: ReadCell,
  kind: SavedFigure['kind'] & keyof typeof SHOWN_VALUE_CHARS,
  above?: ReadCell,
): FigureCell {
  if ('isGap' in cell) return { isGap: true }
  const { readings, text, ...rest } = cell
  const isChanged =
    above !== undefined &&
    !('isGap' in above) &&
    isOtherValue(above.readings, readings)
  const most = SHOWN_VALUE_CHARS[kind]
  return {
    ...rest,
    text: cutTo(text, most),
    ...(text.length > most ? { isCut: true } : {}),
    ...(isChanged ? { isChanged } : {}),
  }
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
function resolveTraceTable(
  record: TraceTableRecord,
  stops: StopsBySequence,
  report: Report,
): SavedFigure {
  const { kind, id, title, point, columns, rows } = record
  checkGaps(record, report)
  const cited = rows.map(({ stop }, row) =>
    stopAt(stop, `rows[${row}]`, stops, report),
  )
  checkOrder(cited, 'rows', report)
  rows.forEach(({ stop }, row) => {
    const first = rows.findIndex((other) => other.stop === stop)
    if (first < row)
      report.add(
        `rows[${row}].stop`,
        `stop ${stop} has rows[${first}] already; a stop has one row.`,
      )
  })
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
  return {
    ...{ kind, id, title, point, columns },
    rows: rows.flatMap(({ label }, row) => {
      const stop = cited[row]
      if (!stop) return []
      return [
        {
          ...momentOf(stop),
          ...(label === undefined ? {} : { label }),
          cells: columns.flatMap((_, column) => {
            const cell = cells[row]?.[column]
            const stopAbove = cited[row - 1]
            const above =
              stopAbove && isOneFunction(stopAbove, stop)
                ? cells[row - 1]?.[column]
                : undefined
            return cell ? [shownCellOf(cell, kind, above)] : []
          }),
        },
      ]
    }),
  }
}
/** Reads the values of a 運搬型 figure. Called by {@link resolveExplainer}. @example resolveCarry(record, stops, report)?.kind // => 'carry' */
function resolveCarry(
  { kind, id, title, point, steps }: CarryRecord,
  stops: StopsBySequence,
  report: Report,
): SavedFigure {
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
          cell: shownCellOf(cell, kind),
        },
      ]
    }),
  }
}

/**
 * Reads the values a record names from the recording, or says everything that is wrong with it.
 * Called for each record at the save ({@link checkedExplainers}) and at each opening of the replay ({@link figureOfSavedRecord}), so a figure is drawn by the check that let it in.
 * @param record - A record whose fields have their form ({@link readExplainerRecord}).
 * @param stops - The history's stops in the order of the replay ({@link recordedStopsOf}).
 * @returns The figure, or the problems, each with its place and what the recording does hold.
 * @example resolveExplainer(record, stops) // => { problems: ['rows[0]: stop 18 does not hold “card.x”. “card” holds origin, size.'] }
 */
export function resolveExplainer(
  record: ExplainerRecord,
  stops: readonly RecordedStop[],
): { figure: SavedFigure } | { problems: string[] } {
  const problems: string[] = []
  const told = new Set<string>()
  const report: Report = {
    add: (place, sentence) => problems.push(`${place}: ${sentence}`),
    once: (sentence) => {
      if (told.has(sentence)) return ''
      told.add(sentence)
      return sentence
    },
  }
  const bySequence = new Map(stops.map((stop) => [stop.sequence, stop]))
  const figure =
    record.kind === 'trace-table'
      ? resolveTraceTable(record, bySequence, report)
      : resolveCarry(record, bySequence, report)
  return problems.length > 0 ? { problems } : { figure }
}

/** Counts the values and gaps of a figure, for the bound of a replay. @example cellCountOf(figure) // => 6 */
export function cellCountOf(figure: SavedFigure): number {
  if (figure.kind === 'trace-table')
    return figure.rows.length * figure.columns.length
  return figure.kind === 'carry' ? figure.steps.length : 0
}
