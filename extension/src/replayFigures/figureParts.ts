import { REDACTION_MASK } from '../constants'
import { formatEventSeconds } from '../utils/formatEventSeconds'

import {
  isOtherValue,
  namesHeldBy,
  recordedFactAt,
  type FactReadings,
  type RecordedFact,
} from './recordedFact'
import type { RecordedStop } from './recordedStops'
import { excerptOf } from './recordFields'

/** What stands where a stop does not hold a value. */
export const NOT_RECORDED = 'Not recorded at this moment'
/** A value of a figure, or a gap: a fact its stop does not hold. */
export type FigureCell =
  | {
      /** The whole recorded text. Its reader's form is cut where it leaves for the page or the chat ({@link startOfText}), after every mask. */
      text: string
      /** Set when the recording proves that the variable ({@link createVariableCheck}) has another value than in the row above ({@link isOtherValue}). */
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

/** How many stops a refusal names. */
const NAMED_STOPS = 40

/** A cell as it is read, with what a comparison with the cell above needs. */
export type ReadCell =
  | (Extract<FigureCell, { text: string }> & { readings: FactReadings })
  | Extract<FigureCell, { isGap: true }>
/** A value that stands for itself, as {@link shortValueOf} gives it. */
export type ShortValue = { text: string; readings: FactReadings }
/** Collects what is wrong with a record. */
export type Report = {
  /** Notes a problem at a place. @example report.add('rows[0].stop', 'is no stop.') */
  add: (place: string, sentence: string) => void
  /** Gives a sentence the first time and nothing after it, so the names a stop holds stand once in a refusal. @example report.once('Stop 2 holds a, b.') */
  once: (sentence: string) => string
}
/** Every stop of the history by the sequence a record cites. */
export type StopsBySequence = ReadonlyMap<number, RecordedStop>

/** Names where a stop ran. @example momentOf(stop) // => { stop: 3, moment: 3, time: '0.42 s', place: 'casing.ts:31', wholePlace: 'getColumnCasing · src/casing.ts:31' } */
export const momentOf = (stop: RecordedStop): FigureMoment => {
  const place = `${stop.path}:${stop.line}`
  return {
    stop: stop.sequence,
    moment: stop.moment,
    time: `${formatEventSeconds(stop.elapsedMs)} s`,
    place: place.slice(place.lastIndexOf('/') + 1),
    wholePlace: stop.functionName ? `${stop.functionName} · ${place}` : place,
  }
}

/**
 * Finds the stop a row or a step cites. Called for every kind of figure.
 * @param place - The part of the record the stop stands in; empty for a stop of the record itself.
 * @returns The stop, or undefined after noting why it cannot be cited.
 * @example stopAt(7, 'rows[0]', stops, report) // notes “rows[0].stop: 7 is no stop of this recording. Its stops are 2 (src/a.ts:3), 5 (src/a.ts:9).”
 */
export function stopAt(
  sequence: number,
  place: string,
  stops: StopsBySequence,
  report: Report,
): RecordedStop | undefined {
  const stopPlace = place === '' ? 'stop' : `${place}.stop`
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
      stopPlace,
      `${sequence} is no stop of this recording. ${report.once(known)}`.trimEnd(),
    )
    return undefined
  }
  if (stop.withdrawal === undefined) return stop
  report.add(
    stopPlace,
    `stop ${sequence} ${stop.withdrawal}, so no figure may cite it.`,
  )
  return undefined
}
/**
 * Refuses rows or steps in another order than the recording's: a figure shows what happened first above what happened later. Called for every kind of figure.
 * @param stops - The cited stops, undefined where one could not be found.
 * @example checkOrder([stop6, stop3], 'steps', report) // notes “steps[1].stop: stop 3 comes before stop 6 in the recording. …”
 */
export function checkOrder(
  stops: readonly (RecordedStop | undefined)[],
  list: string,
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

/** Refuses a stop that stands twice in a list where each stop has one place. Called for the rows of a Trace Table and the events of a State Machine Replay. @example checkOneEach([{ stop: 2 }, { stop: 2 }], 'rows', report) // notes “rows[1].stop: stop 2 has rows[0] already; a stop has one row.” */
export function checkOneEach(
  parts: readonly { stop: number }[],
  list: string,
  report: Report,
): void {
  parts.forEach(({ stop }, index) => {
    const first = parts.findIndex((other) => other.stop === stop)
    if (first < index)
      report.add(
        `${list}[${index}].stop`,
        `stop ${stop} has ${list}[${first}] already; a stop has one ${list.replace(/s$/, '')}.`,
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
 * Called for every value of every kind of figure.
 * @param cited - The path, whether the record marks it as a gap, and the stop.
 * @param place - Where the path stands in the record.
 * @returns The cell with the text as it is recorded, or undefined after noting what is wrong.
 * @example cellOf({ fact: 'frame.origin.x', isGap: true, stop }, 'rows[0]', report) // => { isGap: true }
 */
export function cellOf(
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
  const { status: _status, ...cell } = recorded
  return cell
}
/** Says whether two cells of a column hold values that prove to differ. Called by {@link resolveTraceTable}. @example isOtherCell({ isGap: true }, cell) // => false */
export const isOtherCell = (
  above: ReadCell | undefined,
  cell: ReadCell,
): boolean =>
  above !== undefined &&
  !('isGap' in above) &&
  !('isGap' in cell) &&
  isOtherValue(above.readings, cell.readings)
/** Gives a cell as a figure shows it. Called for every kind of figure. @param isChanged - Whether the recording proves that the variable changed since the row above. @example shownCellOf({ text: '2', scope: 'Locals', readings: { variables: '2' } }, true) // => { text: '2', scope: 'Locals', isChanged: true } */
export function shownCellOf(cell: ReadCell, isChanged: boolean): FigureCell {
  if ('isGap' in cell) return { isGap: true }
  const { readings: _readings, ...shown } = cell
  return isChanged ? { ...shown, isChanged } : shown
}

/** How long a value may be that stands for itself, and why no longer, for the refusal. */
type ValueLimit = { chars: number; why: string }
/** An answer to choose from, and a count. */
const SHORT_VALUE: ValueLimit = { chars: 40, why: 'that read at one look' }
/** A state, which can be a sentence: its box shows a label ({@link stateLabelsOf}), its stop the whole. No recording cuts a text as short as this. */
export const STATE_VALUE: ValueLimit = { chars: 1000, why: 'a state may have' }
/** A text in quotation marks, which is a whole value whatever stands in it. */
const QUOTED = /^(["'`]).*\1$/s
/** A number or a name with a meaning of its own, which is no text without its quotation marks. */
const LITERAL =
  /^(?:-?[\d._]+(?:e[+-]?\d+)?n?|-?Infinity|NaN|true|false|null|undefined|nil|None)$/i
/** Says whether a text is a number or a name with a meaning of its own. @example isLiteral('120') // => true */
export const isLiteral = (text: string): boolean => LITERAL.test(text)
/** Says whether a value has nothing inside it: a number, such a name or a quoted text. @example isPlainValue("'open'") // => true */
export const isPlainValue = (text: string): boolean =>
  isLiteral(text) || QUOTED.test(text)
/** How a debugger or an inspection writes an object, a list, a function or an address: `{a: 1}`, `Cart {…}`, `Map(2) {…}`, `(2) [1, 2]`, `(3)`, `([0]="a")`, `Array(3)`, `2 values`, `size=2`, `ƒ open()`, `0x00006000`. Two of them can read alike and differ. */
const PREVIEW =
  /^\{|^[\w.$:<>]+(?:\(\d+\))? ?\{|^(?:\(\d+\) ?)?\[(?!not set\]$)|^\((?:\d+\)$|\[)|^\w*(?:Array|List|Map|Set)\(\d+\)|^\d+ (?:values?|elements?|key\/value pairs?)$|^size=\d+|^(?:ƒ|function|class)\b|^0x[\da-f]+/i
/** What a debugger writes for no value at all, with a type of the same name. */
const NO_VALUE = /^(?:undefined|null|nil|None)$/
/** Says why a value cannot stand for itself, or nothing; a text that is only the name of its type stands for an object whose content the recording keeps back. Called by {@link shortValueOf}. @example problemOfShort('{a: 1}', undefined) // => 'is an object, a list or a function' */
function problemOfShort(
  text: string,
  type: string | undefined,
): string | undefined {
  if (text.includes(REDACTION_MASK)) return 'is hidden'
  const isTypeName = text === type && !NO_VALUE.test(text)
  if (isTypeName || (!QUOTED.test(text) && PREVIEW.test(text)))
    return 'is an object, a list or a function'
  return undefined
}
/** Says that a value is too long for its figure, or nothing. Called by {@link shortValueOf}. @example problemOfLength('x'.repeat(41), SHORT_VALUE) // => 'has 41 characters, more than the 40 that read at one look,' */
const problemOfLength = (
  { length }: string,
  { chars, why }: ValueLimit,
): string | undefined =>
  length > chars
    ? `has ${length} characters, more than the ${chars} ${why},`
    : undefined
/**
 * Gives a value that stands for itself: a number, a name or a short text. A hidden value, a long one and the preview of an object can hide a difference, so no two of them may be called the same, or different.
 * Called for each state of a State Machine Replay and for the answer of a Place Your Bets figure.
 * @param cell - The value as {@link cellOf} read it.
 * @param cited - The path, the stop and the place of both in the record, for the refusal.
 * @param limit - How long the value may be; as long as it reads at one look, where it is left out.
 * @returns The value; undefined for a gap, and after noting why it cannot stand for itself.
 * @example shortValueOf(cell, { fact: 'status', stop: 4, place: 'events[1]' }, report)?.text // => '"open"'
 */
export function shortValueOf(
  cell: ReadCell,
  { fact, stop, place }: { fact: string; stop: number; place: string },
  report: Report,
  limit = SHORT_VALUE,
): ShortValue | undefined {
  if ('isGap' in cell) return undefined
  const { text, type, readings } = cell
  const problem = problemOfShort(text, type) ?? problemOfLength(text, limit)
  if (problem === undefined) return { text, readings }
  report.add(
    place,
    `“${excerptOf(fact)}” ${problem} at stop ${stop}. Name a field inside it or another value, or leave this stop out.`,
  )
  return undefined
}
