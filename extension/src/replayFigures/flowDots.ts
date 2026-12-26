import { z } from 'zod'

import {
  cellOf,
  momentOf,
  shortValueOf,
  stopAt,
  type FigureMoment,
  type Report,
  type StopsBySequence,
} from './figureParts'
import {
  momentViewOf,
  shownWords,
  type FigureMomentView,
  type FigurePositions,
} from './figureViews'
import { isOneValueAt } from './recordedFact'
import {
  commonFields,
  excerptOf,
  factPath,
  plainText,
  stopSequence,
  TEXT_LIMITS,
} from './recordFields'

/** The most dots one line holds in a narrow summary; the way with the largest count sets what a dot stands for. */
const MOST_DOTS = 20
/** The most characters of a part's name, which stands at both ends of a line. */
const PART_CHARS = 24

/** Flow Dots: how much goes which way, by counts one stop recorded. */
export const flowDotsSchema = z.strictObject({
  ...commonFields,
  kind: z.literal('flow-dots'),
  stop: stopSequence,
  /** What the counts count, as the page says it after a number: `requests`. */
  unit: plainText(PART_CHARS),
  ways: z
    .array(
      z.strictObject({
        from: plainText(PART_CHARS),
        to: plainText(PART_CHARS),
        label: plainText(TEXT_LIMITS.label).optional(),
        fact: factPath,
      }),
    )
    .min(2)
    .max(6),
})
type FlowDotsRecord = z.infer<typeof flowDotsSchema>
/** What one way shows besides its moment. */
type Way = FlowDotsRecord['ways'][number] & {
  /** The recorded count, as the recording writes it. */
  count: string
  /** Its dots. None although something went this way means less than half a dot's worth. */
  dots: number
}
/** A Flow Dots figure with its recorded counts. */
export type FlowDotsFigure = Pick<
  FlowDotsRecord,
  'kind' | 'id' | 'title' | 'point' | 'unit'
> & {
  /** How many of the unit one dot stands for. */
  perDot: number
  ways: (FigureMoment & Way)[]
}
/** A Flow Dots figure as the page draws it. */
export type FlowDotsView = Omit<FlowDotsFigure, 'ways'> & {
  ways: (FigureMomentView & Way)[]
}

/** Reads the count of each way, or notes a value that is none. Called by {@link resolveFlowDots}. @example countsOf(record, stops, report) // => [8, 2] */
function countsOf(
  { stop, ways }: FlowDotsRecord,
  stops: StopsBySequence,
  report: Report,
): number[] {
  const cited = stopAt(stop, '', stops, report)
  if (!cited) return []
  return ways.flatMap(({ fact }, way) => {
    const place = `ways[${way}].fact`
    const cell = cellOf({ fact, isGap: false, stop: cited }, place, report)
    const value = cell && shortValueOf(cell, { fact, stop, place }, report)
    if (!value) return []
    const count = Number(value.text)
    // An inspection can write a text without its quotation marks; the variable beside it still has them.
    const { inspected, variables } = value.readings
    const isCount =
      [inspected, variables].every(
        (text) => text === undefined || /^\d+$/.test(text),
      ) && Number.isSafeInteger(count)
    if (isCount) return [count]
    report.add(
      place,
      `“${excerptOf(fact)}” is no count at stop ${stop}. Take a whole number of 0 or more that the code counted.`,
    )
    return []
  })
}
/** Reads the counts of a Flow Dots figure. Called by {@link resolveExplainer}. @example resolveFlowDots(record, stops, report)?.ways[0]?.dots // => 8 */
export function resolveFlowDots(
  record: FlowDotsRecord,
  stops: StopsBySequence,
  report: Report,
): FlowDotsFigure | undefined {
  const { kind, id, title, point, stop, unit, ways } = record
  const cited = stops.get(stop)
  const counts = countsOf(record, stops, report)
  ways.forEach(({ fact }, way) => {
    const first = ways.findIndex(
      (other) =>
        other.fact === fact || (cited && isOneValueAt(cited, other.fact, fact)),
    )
    if (first < way)
      report.add(
        `ways[${way}].fact`,
        `is the count of ways[${first}] already; each way has its own.`,
      )
  })
  const largest = Math.max(0, ...counts)
  if (counts.length === ways.length && largest === 0)
    report.add(
      'ways',
      'are all 0 at this stop, so nothing flows. Take a later stop.',
    )
  if (!cited || counts.length < ways.length) return undefined
  const perDot = Math.max(1, Math.ceil(largest / MOST_DOTS))
  return {
    ...{ kind, id, title, point, unit, perDot },
    ways: ways.map((way, index) => {
      const count = counts[index] ?? 0
      return {
        ...momentOf(cited),
        ...way,
        count: String(count),
        dots: Math.round(count / perDot),
      }
    }),
  }
}

/** Gives a Flow Dots figure its form for the page. Called by {@link figureViewOf}. @example viewOfFlowDots(figure, positions).ways[0]?.when // => '0.42 s · cache.ts:31' */
export const viewOfFlowDots = (
  { kind, id, title, point, unit, perDot, ways }: FlowDotsFigure,
  positions: FigurePositions,
): FlowDotsView => ({
  ...{ kind, id, perDot },
  ...shownWords({ title, point, unit }),
  ways: ways.map(({ from, to, label, fact, count, dots, ...moment }) => ({
    ...momentViewOf(moment, positions),
    ...{ count, dots },
    ...shownWords({ from, to, fact }),
    ...(label === undefined ? {} : shownWords({ label })),
  })),
})
/** Tells a Flow Dots figure way by way. Called by {@link drawnFigureOf}. @example tellFlowDots(figure)[0] // => 'stop 12: app → cache (hit): stats.hits = 80 (requests), 20 dots' */
export const tellFlowDots = ({ unit, ways }: FlowDotsFigure): string[] =>
  ways.map(
    ({ stop, from, to, label, fact, count, dots }) =>
      `stop ${stop}: ${from} → ${to}${label === undefined ? '' : ` (${label})`}: ${fact} = ${count} (${unit}), ${dots} ${dots === 1 ? 'dot' : 'dots'}`,
  )
