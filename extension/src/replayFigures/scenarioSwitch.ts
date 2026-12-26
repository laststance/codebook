import { z } from 'zod'

import { createVariableCheck, type VariableCheck } from './createVariableCheck'
import {
  cellOf,
  isOtherCell,
  momentOf,
  shownCellOf,
  stopAt,
  type FigureCell,
  type FigureMoment,
  type ReadCell,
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
import type { RecordedStop } from './recordedStops'
import {
  commonFields,
  excerptOf,
  factPath,
  plainText,
  stopSequence,
  TEXT_LIMITS,
} from './recordFields'
import { SHOWN_VALUE_CHARS } from './startOfText'

/** What stands where a scenario has no stop at a line another one passed; it says what the recording holds, and not that the line did not run. */
const NO_STOP_HERE = 'No stop was recorded here'

/** Scenario Switch: the same lines of code under conditions that differ, and where the ways and the values part. */
export const scenarioSwitchSchema = z.strictObject({
  ...commonFields,
  kind: z.literal('scenario-switch'),
  /** `given` is the recorded value that is the condition of the scenario. */
  scenarios: z
    .array(
      z.strictObject({
        label: plainText(TEXT_LIMITS.label),
        given: z.strictObject({ stop: stopSequence, fact: factPath }),
      }),
    )
    .min(2)
    .max(4),
  /** `stops` holds the stop of each scenario at this line, in the order of the scenarios, and null where it has none; `gaps` the stops that do not hold `fact`. */
  lines: z
    .array(
      z.strictObject({
        label: plainText(TEXT_LIMITS.label),
        stops: z.array(stopSequence.nullable()).min(2).max(4),
        fact: factPath.optional(),
        gaps: z.array(stopSequence).max(4).optional(),
      }),
    )
    .min(2)
    .max(12),
})
type ScenarioSwitchRecord = z.infer<typeof scenarioSwitchSchema>
/** One line a scenario passed, `line` being its place among the figure's lines. */
type Pass = FigureMoment & { line: number; cell?: FigureCell }
/** A Scenario Switch with its recorded stops and values. */
export type ScenarioSwitchFigure = Pick<
  ScenarioSwitchRecord,
  'kind' | 'id' | 'title' | 'point'
> & {
  lines: { label: string; fact?: string; place: string }[]
  scenarios: {
    label: string
    given: { stop: number; fact: string; cell: FigureCell }
    passes: Pass[]
  }[]
}
/** A Scenario Switch as the page draws it. */
export type ScenarioSwitchView = Pick<
  ScenarioSwitchFigure,
  'kind' | 'id' | 'title' | 'point' | 'lines'
> & {
  /** What stands at a line a scenario has no stop at. */
  noStop: string
  scenarios: {
    label: string
    /** The condition with its recorded value: `user = null`. */
    given: string
    passes: (FigureMomentView & { line: number; cell?: FigureCellView })[]
  }[]
}

/** The stops a record cites, by scenario and line; undefined where a scenario has none or it could not be found. */
type CitedStops = readonly (readonly (RecordedStop | undefined)[])[]
/** A value of a scenario with the stop that holds it; either is missing where the record cites none, or what it cites could not be read. */
type HeldValue = {
  stop: RecordedStop | undefined
  cell: ReadCell | undefined
}
/** Says whether the recording proves that a variable had another value in one scenario than in another ({@link differenceBy}). */
type Difference = (fact: string, one: HeldValue, other: HeldValue) => boolean
/**
 * Makes the comparison of two scenarios' values: two texts that differ, read from one variable. The page and the worker of an extension can stop at one line, each with a variable of its own, and what differs there is no difference between the scenarios.
 * Called by {@link resolveScenarioSwitch}, once for all its comparisons.
 * @example differenceBy(createVariableCheck())('found', held, otherHeld) // => true
 */
const differenceBy =
  (isOneVariable: VariableCheck): Difference =>
  (fact, one, other) =>
    one.stop !== undefined &&
    other.stop !== undefined &&
    other.cell !== undefined &&
    isOtherCell(one.cell, other.cell) &&
    isOneVariable(one.stop, other.stop, fact)
/** Says whether two stops stand at one line of one file. @example isSamePlace(stop, stop) // => true */
const isSamePlace = (one: RecordedStop, other: RecordedStop): boolean =>
  one.path === other.path && one.line === other.line
/** Finds the stops a record cites. Called by {@link resolveScenarioSwitch}. @example citedStopsOf(record, stops, report)[1]?.[0]?.sequence // => 7 */
const citedStopsOf = (
  { scenarios, lines }: ScenarioSwitchRecord,
  stops: StopsBySequence,
  report: Report,
): CitedStops =>
  scenarios.map((_, scenario) =>
    lines.map((line, index) => {
      const sequence = line.stops[scenario]
      return typeof sequence === 'number'
        ? stopAt(sequence, `lines[${index}].stops[${scenario}]`, stops, report)
        : undefined
    }),
  )
/** Notes a line that has too few or too many stops, none at all, stops at two places in the code, or a gap that belongs to none of them. Called by {@link resolveScenarioSwitch}. @example checkLines(record, cited, report) // notes “lines[1].stops: stop 3 stands at src/a.ts:9 and stop 8 at src/a.ts:14. …” */
function checkLines(
  { scenarios, lines }: ScenarioSwitchRecord,
  cited: CitedStops,
  report: Report,
): void {
  lines.forEach(({ stops, fact, gaps = [] }, line) => {
    gaps.forEach((gap, index) => {
      if (fact === undefined || !stops.includes(gap))
        report.add(
          `lines[${line}].gaps[${index}]`,
          fact === undefined
            ? 'belongs to no value: the line has no fact. Take it out.'
            : `stop ${gap} is no stop of this line. Take it out.`,
        )
    })
    if (stops.length !== scenarios.length)
      report.add(
        `lines[${line}].stops`,
        `has ${stops.length} items, and there are ${scenarios.length} scenarios. Write one stop or null for each, in their order.`,
      )
    if (stops.every((stop) => stop === null))
      report.add(`lines[${line}].stops`, 'has no stop. Take the line out.')
    const [first, ...others] = cited.flatMap((passed) => passed[line] ?? [])
    const elsewhere = first && others.find((stop) => !isSamePlace(first, stop))
    if (first && elsewhere)
      report.add(
        `lines[${line}].stops`,
        `stop ${first.sequence} stands at ${first.path}:${first.line} and stop ${elsewhere.sequence} at ${elsewhere.path}:${elsewhere.line}. A line is one place in the code; give each place its own.`,
      )
  })
}
/** Refuses scenarios that did not run one after the other, and lines in another order than a scenario passed them. Called by {@link resolveScenarioSwitch}. @example checkTurns(cited, report) // notes “lines[1].stops[0]: stop 2 does not come after stop 3 in the recording. …” */
function checkTurns(cited: CitedStops, report: Report): void {
  let last: RecordedStop | undefined
  cited.forEach((passed, scenario) =>
    passed.forEach((stop, line) => {
      if (!stop) return
      if (last && (stop.moment < last.moment || stop === last))
        report.add(
          `lines[${line}].stops[${scenario}]`,
          `stop ${stop.sequence} does not come after stop ${last.sequence} in the recording. Write the lines in the order the run passed them, and scenarios that ran one after the other.`,
        )
      last = stop
    }),
  )
}
/** Finds when a scenario is over: when the next one starts, or when its own first line is reached again. Called by {@link checkMissing}. @example endOf(0, cited, uncited) // => 7 */
function endOf(
  scenario: number,
  cited: CitedStops,
  uncited: readonly RecordedStop[],
): number {
  const first = cited[scenario]?.find((stop) => stop !== undefined)
  const next = cited
    .slice(scenario + 1)
    .flat()
    .find((stop) => stop !== undefined)
  const again =
    first &&
    uncited.find(
      (stop) => stop.moment > first.moment && isSamePlace(stop, first),
    )
  return Math.min(next?.moment ?? Infinity, again?.moment ?? Infinity)
}
/** Finds from when on a stop can belong to a scenario although its first cited stop comes later: after the scenario before it, and after the code reached the line of that first stop for the last time before. Called by {@link checkMissing}. @example beginningOf(1, cited, uncited) // => 5 */
function beginningOf(
  scenario: number,
  cited: CitedStops,
  uncited: readonly RecordedStop[],
): number {
  const first = cited[scenario]?.find((stop) => stop !== undefined)
  const before = cited
    .slice(0, scenario)
    .flat()
    .findLast((stop) => stop !== undefined)
  const earlier =
    first &&
    uncited.findLast(
      (stop) => stop.moment < first.moment && isSamePlace(stop, first),
    )
  return Math.max(before?.moment ?? -Infinity, earlier?.moment ?? -Infinity)
}
/**
 * Refuses a null where the recording does hold a stop of that scenario at the line, so that no way looks shorter than it was: at its end, between its stops, and in front of the first one the record cites. Called by {@link resolveScenarioSwitch}.
 * @example checkMissing(record, cited, stops, report) // notes “lines[2].stops[1]: stop 9 was recorded at this line in this scenario. Write it instead of null.”
 */
function checkMissing(
  { lines }: ScenarioSwitchRecord,
  cited: CitedStops,
  stops: StopsBySequence,
  report: Report,
): void {
  const known = new Set(cited.flat())
  const uncited = [...stops.values()].filter(
    (stop) => !known.has(stop) && stop.withdrawal === undefined,
  )
  cited.forEach((passed, scenario) => {
    const firstLine = passed.findIndex((stop) => stop !== undefined)
    const start = passed[firstLine]
    if (!start) return
    const beginning = beginningOf(scenario, cited, uncited)
    const end = endOf(scenario, cited, uncited)
    const own = uncited.filter(
      ({ moment }) => moment > beginning && moment < end,
    )
    lines.forEach((line, index) => {
      const place = cited.flatMap((other) => other[index] ?? [])[0]
      if (line.stops[scenario] !== null || !place) return
      const missed = own.find(
        (stop) =>
          isSamePlace(stop, place) &&
          // Only a line above the first cited one can have been passed before it.
          (index < firstLine || stop.moment > start.moment),
      )
      if (missed)
        report.add(
          `lines[${index}].stops[${scenario}]`,
          `stop ${missed.sequence} was recorded at this line ${missed.moment < start.moment ? `right before stop ${start.sequence} of this scenario` : 'in this scenario'}. Write it instead of null.`,
        )
    })
  })
}
/** Reads the condition of each scenario, and refuses one that does not tell two scenarios apart. Called by {@link resolveScenarioSwitch}. @example givensOf(record, cited, stops, differs, report)[0] // => { text: 'null', scope: 'Local', readings: { variables: 'null' } } */
function givensOf(
  { scenarios }: ScenarioSwitchRecord,
  cited: CitedStops,
  stops: StopsBySequence,
  differs: Difference,
  report: Report,
): (ReadCell | undefined)[] {
  const givens = scenarios.map(({ given: { stop, fact } }, scenario) => {
    const place = `scenarios[${scenario}].given`
    const found = stopAt(stop, place, stops, report)
    if (found && !cited[scenario]?.includes(found))
      report.add(
        `${place}.stop`,
        `stop ${stop} is no stop of this scenario. Take one its lines have.`,
      )
    return {
      fact,
      stop: found,
      cell: found && cellOf({ fact, isGap: false, stop: found }, place, report),
    }
  })
  givens.forEach((given, scenario) => {
    const same = givens.findIndex(
      (other, index) =>
        index < scenario &&
        other.fact === given.fact &&
        other.cell !== undefined &&
        !differs(given.fact, other, given),
    )
    if (given.cell && same >= 0)
      report.add(
        `scenarios[${scenario}].given`,
        `“${excerptOf(given.fact)}” is not shown to differ from scenarios[${same}]. Take a value that makes the difference, from stops that read one variable, as at one line of one function.`,
      )
  })
  return givens.map(({ cell }) => cell)
}
/** Reads the value of every line in every scenario. Called by {@link resolveScenarioSwitch}. @example cellsOf(record, cited, report)[0]?.[1] // => { isGap: true } */
const cellsOf = (
  { lines }: ScenarioSwitchRecord,
  cited: CitedStops,
  report: Report,
): (ReadCell | undefined)[][] =>
  cited.map((passed, scenario) =>
    lines.map(({ fact, gaps }, line) => {
      const stop = passed[line]
      return stop && fact !== undefined
        ? cellOf(
            { fact, isGap: gaps?.includes(stop.sequence) ?? false, stop },
            `lines[${line}].stops[${scenario}]`,
            report,
          )
        : undefined
    }),
  )
/** Finds the line's values that prove to differ, by the scenarios that hold them. Called by {@link resolveScenarioSwitch}. @example otherAmong('found', held, differs) // => [true, true] */
const otherAmong = (
  fact: string | undefined,
  held: readonly HeldValue[],
  differs: Difference,
): boolean[] =>
  held.map((one) =>
    held.some((other) => fact !== undefined && differs(fact, other, one)),
  )
/** Notes scenarios between which there is nothing to see, or nothing to compare. Called by {@link resolveScenarioSwitch}. @param held - The stop and the value of each scenario, by line. @param isOther - Whether each of them proves to differ from another scenario's ({@link otherAmong}). @example checkDifference(record, held, isOther, report) // notes “lines: no line and no value is shown to differ between the scenarios. …” */
function checkDifference(
  { lines }: ScenarioSwitchRecord,
  held: readonly (readonly HeldValue[])[],
  isOther: readonly (readonly boolean[])[],
  report: Report,
): void {
  const isRead = lines.every(({ stops, fact }, line) =>
    stops.every((stop, scenario) => {
      const value = held[line]?.[scenario]
      return (
        stop === null ||
        (fact === undefined ? value?.stop : value?.cell) !== undefined
      )
    }),
  )
  // What could not be read is refused already and says nothing about a difference.
  if (!isRead) return
  if (lines.every(({ stops }) => stops.includes(null)))
    report.add(
      'lines',
      'have none that every scenario passes. Start with a line they share.',
    )
  const isDifferent = lines.some(
    ({ stops }, line) =>
      stops.includes(null) || isOther[line]?.some((one) => one),
  )
  if (!isDifferent)
    report.add(
      'lines',
      'no line and no value is shown to differ between the scenarios. Add the line or the value where they part, or write a sentence.',
    )
}
/** Reads the stops and values of a Scenario Switch. Called by {@link resolveExplainer}. @example resolveScenarioSwitch(record, stops, report).scenarios[1]?.passes.length // => 2 */
export function resolveScenarioSwitch(
  record: ScenarioSwitchRecord,
  stops: StopsBySequence,
  report: Report,
): ScenarioSwitchFigure {
  const { kind, id, title, point, scenarios, lines } = record
  const cited = citedStopsOf(record, stops, report)
  checkLines(record, cited, report)
  checkTurns(cited, report)
  checkMissing(record, cited, stops, report)
  const differs = differenceBy(createVariableCheck())
  const givens = givensOf(record, cited, stops, differs, report)
  const cells = cellsOf(record, cited, report)
  const held = lines.map((_, line) =>
    scenarios.map((_scenario, scenario) => ({
      stop: cited[scenario]?.[line],
      cell: cells[scenario]?.[line],
    })),
  )
  const isOther = lines.map(({ fact }, line) =>
    otherAmong(fact, held[line] ?? [], differs),
  )
  checkDifference(record, held, isOther, report)
  return {
    ...{ kind, id, title, point },
    lines: lines.map(({ label, fact }, line) => {
      const stop = cited.flatMap((passed) => passed[line] ?? [])[0]
      return {
        label,
        ...(fact === undefined ? {} : { fact }),
        place: stop ? momentOf(stop).place : '',
      }
    }),
    scenarios: scenarios.map(({ label, given }, scenario) => ({
      label,
      given: {
        ...given,
        cell: shownCellOf(givens[scenario] ?? { isGap: true }, false),
      },
      passes: lines.flatMap((_, line) => {
        const stop = cited[scenario]?.[line]
        if (!stop) return []
        const cell = cells[scenario]?.[line]
        return [
          {
            ...momentOf(stop),
            line,
            ...(cell
              ? {
                  cell: shownCellOf(cell, isOther[line]?.[scenario] ?? false),
                }
              : {}),
          },
        ]
      }),
    })),
  }
}

/** Lists the lines each scenario passed one after the other, as Back and Next go through them. Called by {@link momentsOf}. @example passesOf(figure).map(({ moment }) => moment) // => [2, 3, 5, 7, 8] */
export const passesOf = ({ scenarios }: ScenarioSwitchFigure): Pass[] =>
  scenarios.flatMap(({ passes }) => passes)
/** Names a passed line for the sentence about the playhead: the number it has in its scenario's list, and the scenario. Called by {@link partNameOf}. @example nameOfPass(figure, 3) // => 'line 1 of “wrong password”' */
export function nameOfPass(
  { scenarios }: ScenarioSwitchFigure,
  index: number,
): string {
  const [named] = scenarios
    .flatMap(({ label, passes }) =>
      passes.map(({ line }) => `line ${line + 1} of “${label}”`),
    )
    .slice(index)
  return named ?? ''
}
/** Writes a scenario's condition with its recorded value. @example conditionOf(scenario.given, maskText) // => 'user = null' */
const conditionOf = (
  { fact, cell }: ScenarioSwitchFigure['scenarios'][number]['given'],
  maskText: MaskText,
): string =>
  tellCell(fact, cell, { most: SHOWN_VALUE_CHARS.condition, maskText })
/** Gives a Scenario Switch its form for the page. Called by {@link figureViewOf}. @example viewOfScenarioSwitch(figure, positions).scenarios[1]?.given // => 'user = null' */
export const viewOfScenarioSwitch = (
  { kind, id, title, point, lines, scenarios }: ScenarioSwitchFigure,
  positions: FigurePositions,
): ScenarioSwitchView => ({
  ...{ kind, id, noStop: NO_STOP_HERE },
  ...shownWords({ title, point }),
  lines: lines.map((line) => shownWords(line)),
  scenarios: scenarios.map(({ label, given, passes }) => ({
    // The page's own values are masked where the recording was read; only the answer to a chat is masked again.
    ...shownWords({ label, given: conditionOf(given, (text) => text) }),
    passes: passes.map(({ line, cell, ...moment }) => ({
      ...momentViewOf(moment, positions),
      line,
      ...(cell
        ? { cell: cellViewOf(cell, SHOWN_VALUE_CHARS['scenario-switch']) }
        : {}),
    })),
  })),
})
/** Tells a Scenario Switch scenario by scenario, line by line. Called by {@link drawnFigureOf}. @example tellScenarioSwitch(figure, maskText)[0] // => 'scenario “wrong password”: stop 7 has user = null' */
export const tellScenarioSwitch = (
  { lines, scenarios }: ScenarioSwitchFigure,
  maskText: MaskText,
): string[] =>
  scenarios.flatMap(({ label, given, passes }) => [
    `scenario “${label}”: stop ${given.stop} has ${conditionOf(given, maskText)}`,
    ...lines.map(({ label: what, fact }, line) => {
      const pass = passes.find((passed) => passed.line === line)
      if (!pass) return `${NO_STOP_HERE} (${what})`
      const value = pass.cell
        ? `: ${tellCell(fact ?? '', pass.cell, { most: SHOWN_VALUE_CHARS['scenario-switch'], maskText })}`
        : ''
      return `stop ${pass.stop} (${what})${value}`
    }),
  ])
