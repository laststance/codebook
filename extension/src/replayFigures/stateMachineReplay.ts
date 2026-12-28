import { z } from 'zod'

import { compareReadings, type FactReadings } from './compareValues'
import { createVariableCheck } from './createVariableCheck'
import {
  cellOf,
  checkOneEach,
  checkOrder,
  momentOf,
  NOT_RECORDED,
  shortValueOf,
  STATE_VALUE,
  stopAt,
  type FigureMoment,
  type Report,
  type ShortValue,
  type StopsBySequence,
} from './figureParts'
import {
  momentViewOf,
  shownWords,
  type FigureMomentView,
  type FigurePositions,
  type MaskText,
} from './figureViews'
import { recordedFactAt } from './recordedFact'
import type { RecordedStop } from './recordedStops'
import {
  commonFields,
  excerptOf,
  factPath,
  plainText,
  stopSequence,
  TEXT_LIMITS,
} from './recordFields'
import { SHOWN_VALUE_CHARS, startOfText } from './startOfText'
import { EMPTY_TEXT, stateLabelsOf } from './stateLabels'

/** How many different values one figure draws as states. Their arrows run in a strip of 52 px on each side; with more states, arrows of different length lie on each other there and nobody can tell which state one leads to. A record with more is refused with this number. */
const MOST_STATES = 16
/** How many left-out stops a refusal names; more would hide its advice. */
const NAMED_STOPS = 24

/** State Machine Replay: one variable whose value is a state, and what happened before each stop. It has one path for all stops: that another name stands for the same variable is nothing a recording proves. */
export const stateMachineReplaySchema = z.strictObject({
  ...commonFields,
  kind: z.literal('state-machine-replay'),
  fact: factPath,
  events: z
    .array(
      z.strictObject({
        stop: stopSequence,
        label: plainText(TEXT_LIMITS.name),
        gap: z.boolean().optional(),
      }),
    )
    .min(2),
})
type StateMachineReplayRecord = z.infer<typeof stateMachineReplaySchema>
/** A State Machine Replay with its recorded states, in the order in which the run first had them. */
export type StateMachineReplayFigure = Pick<
  StateMachineReplayRecord,
  'kind' | 'id' | 'title' | 'point' | 'fact'
> & {
  states: string[]
  /** `state` is the place of the event's state among the states; absent where the stop does not hold it. */
  events: (FigureMoment & { label: string; state?: number })[]
}
/** A State Machine Replay as the page draws it. */
export type StateMachineReplayView = Pick<
  StateMachineReplayRecord,
  'kind' | 'id' | 'title' | 'point' | 'fact'
> & {
  /** The label of each state, and its whole value where the label shows only a part of it. */
  states: { label: string; whole?: string }[]
  events: (FigureMomentView & {
    label: string
    state?: number
    /** What the event did to the state, in words: `open → closed`, `stays open`. */
    change: string
  })[]
  /** The arrows: each change from the state of one stop to that of the next, with the events that made it. */
  moves: { from: number; to: number; events: number[] }[]
}

/** Finds the place of a state among those met so far, or gives it the next one. Called by {@link resolveStateMachineReplay}. @returns Nothing when the recording cannot tell the value from one of them. @example placeAmong([open], open) // => 0 */
function placeAmong(
  states: ShortValue[],
  value: ShortValue,
): number | undefined {
  const proofs = states.map((state) =>
    compareReadings(state.readings, value.readings),
  )
  const place = proofs.indexOf('same')
  const known = states[place]
  if (!known)
    return proofs.includes('unknown') ? undefined : states.push(value) - 1
  // A state that both records of a stop write is told from the next ones by either.
  known.readings = { ...value.readings, ...known.readings }
  return place
}
/** Notes when the recorded values make no figure: none, one state, or too many. Called by {@link resolveStateMachineReplay} once every value could be read. @example checkStates(1, 'status', report) // notes “fact: “status” has one value at these stops, …” */
function checkStates(count: number, fact: string, report: Report): void {
  const name = `“${excerptOf(fact)}”`
  if (count === 0)
    report.add('fact', `${name} is a gap at every stop. Take another variable.`)
  if (count === 1)
    report.add(
      'fact',
      `${name} has one value at these stops, so no change of state is recorded. Cite a stop with another one, or say it in a sentence.`,
    )
  if (count > MOST_STATES)
    report.add(
      'fact',
      `${name} has ${count} different values at these stops; at most ${MOST_STATES} states fit. Choose a variable with few values, or a Trace Table.`,
    )
}
/**
 * Refuses a stop that does not prove to read the variable of the stop before it: a drawing with one box for equal texts and arrows between them says that one thing went from state to state, which two variables of one name never did.
 * Called by {@link resolveStateMachineReplay}.
 * @param cited - The stop of each event that has a state; undefined for a gap, over which the stops around it are compared.
 * @example checkOneVariable([stop5, stop9], 'status', report) // notes “events[1]: “status” at stop 9 is not shown to be the variable that stop 5 read. …”
 */
function checkOneVariable(
  cited: readonly (RecordedStop | undefined)[],
  fact: string,
  report: Report,
): void {
  const isOneVariable = createVariableCheck()
  let before: RecordedStop | undefined
  cited.forEach((stop, event) => {
    if (!stop) return
    if (before && !isOneVariable(before, stop, fact))
      report.add(
        `events[${event}]`,
        `“${excerptOf(fact)}” at stop ${stop.sequence} is not shown to be the variable that stop ${before.sequence} read; it can be another one of that name, as in another function, block, page or worker. Cite stops that read one variable, or take a Trace Table.`,
      )
    before = stop
  })
}
/** An event with a recorded state, for the look at what stands between two of them. */
type ReadEvent = { event: number; stop: RecordedStop; readings: FactReadings }
/**
 * Finds the stops between two events that a figure cannot leave out: at each the variable has another state than right before, and the page says that none is recorded there.
 * Called by {@link checkPassedStates}. The last change is the event's own when it leads to its state: it was only seen earlier than the event cites it.
 * @param between - The stops the recording holds there, in its order, that read the variable of both events.
 * @example passedStatesOf(open, open, [failedStop], 'status') // => [failedStop]
 */
function passedStatesOf(
  above: FactReadings,
  here: FactReadings,
  between: readonly RecordedStop[],
  fact: string,
): RecordedStop[] {
  let last = above
  const changes = between.filter((stop) => {
    const held = recordedFactAt(stop, fact)
    const isChange =
      held.status === 'recorded' &&
      compareReadings(last, held.readings) === 'other'
    if (isChange) last = held.readings
    return isChange
  })
  return compareReadings(last, here) === 'other'
    ? changes
    : changes.slice(0, -1)
}
/**
 * Refuses events that leave out a stop with another state, so that no arrow and no “stays” denies what the recording holds. Called by {@link resolveStateMachineReplay}.
 * @param read - The events with a state, in the order of the recording.
 * @example checkPassedStates(read, 'status', stops, report) // notes “events[1]: between stop 2 and stop 4, “status” has another state at stop 3. …”
 */
function checkPassedStates(
  read: readonly ReadEvent[],
  fact: string,
  stops: StopsBySequence,
  report: Report,
): void {
  const isOneVariable = createVariableCheck()
  read.forEach(({ event, stop: here, readings }, index) => {
    const above = read[index - 1]
    if (!above) return
    const between = [...stops.values()].filter(
      (stop) =>
        stop.withdrawal === undefined &&
        stop.moment > above.stop.moment &&
        stop.moment < here.moment &&
        isOneVariable(above.stop, stop, fact),
    )
    const passed = passedStatesOf(above.readings, readings, between, fact)
    if (passed.length > 0)
      report.add(
        `events[${event}]`,
        `between stop ${above.stop.sequence} and stop ${here.sequence}, “${excerptOf(fact)}” has another state at ${passed.length === 1 ? 'stop' : 'stops'} ${passed
          .slice(0, NAMED_STOPS)
          .map(({ sequence }) => sequence)
          .join(
            ', ',
          )}. Add what is left out, so that the figure does not deny it, or take a Trace Table.`,
      )
  })
}
/** Reads the states of a State Machine Replay. Called by {@link resolveExplainer}. @example resolveStateMachineReplay(record, stops, report).states // => ['"connecting"', '"open"'] */
export function resolveStateMachineReplay(
  { kind, id, title, point, fact, events }: StateMachineReplayRecord,
  stops: StopsBySequence,
  report: Report,
): StateMachineReplayFigure {
  const cited = events.map(({ stop }, event) =>
    stopAt(stop, `events[${event}]`, stops, report),
  )
  checkOrder(cited, 'events', report)
  checkOneEach(events, 'events', report)
  const values = events.map(({ gap }, event) => {
    const stop = cited[event]
    const place = `events[${event}]`
    const cell =
      stop && cellOf({ fact, isGap: gap ?? false, stop }, place, report)
    return (
      cell &&
      shortValueOf(
        cell,
        { fact, stop: stop.sequence, place },
        report,
        STATE_VALUE,
      )
    )
  })
  checkOneVariable(
    cited.map((stop, event) => (values[event] ? stop : undefined)),
    fact,
    report,
  )
  checkPassedStates(
    cited.flatMap((stop, event) => {
      const readings = values[event]?.readings
      return stop && readings ? [{ event, stop, readings }] : []
    }),
    fact,
    stops,
    report,
  )
  const states: ShortValue[] = []
  const drawn = events.flatMap(({ label, gap }, event) => {
    const stop = cited[event]
    const value = values[event]
    if (!stop || (!value && !gap)) return []
    const state = value && placeAmong(states, value)
    if (value && state === undefined)
      report.add(
        `events[${event}]`,
        `the recording does not tell whether “${excerptOf(fact)}” at stop ${stop.sequence} is a state of an earlier event or another one. Leave this stop out.`,
      )
    return [
      {
        ...momentOf(stop),
        label,
        ...(state === undefined ? {} : { state }),
      },
    ]
  })
  // A stop that is refused already says nothing about the number of states.
  if (drawn.length === events.length) checkStates(states.length, fact, report)
  return {
    ...{ kind, id, title, point, fact },
    states: states.map(({ text }) => text),
    events: drawn,
  }
}

/** Says in words what an event did to the state. Called by {@link viewOfStateMachineReplay} and {@link tellStateMachineReplay}. @example changeOf(['"open"', '"closed"'], 1, 0) // => '"open" → "closed"' */
function changeOf(
  states: readonly string[],
  state: number | undefined,
  before: number | undefined,
): string {
  if (state === undefined) return NOT_RECORDED
  if (before === undefined) return `is ${states[state]}`
  return state === before
    ? `stays ${states[state]}`
    : `${states[before]} → ${states[state]}`
}
/** Collects the arrows between the states of neighbouring stops; none leads over a stop without a recorded state. Called by {@link viewOfStateMachineReplay}. @example movesOf([{ state: 0 }, { state: 1 }]) // => [{ from: 0, to: 1, events: [1] }] */
function movesOf(
  events: readonly { state?: number }[],
): StateMachineReplayView['moves'] {
  const moves: StateMachineReplayView['moves'] = []
  events.forEach(({ state: to }, event) => {
    const from = events[event - 1]?.state
    if (from === undefined || to === undefined || from === to) return
    const known = moves.find((move) => move.from === from && move.to === to)
    if (known) known.events.push(event)
    else moves.push({ from, to, events: [event] })
  })
  return moves
}
/** Gives a State Machine Replay its form for the page. Called by {@link figureViewOf}. @example viewOfStateMachineReplay(figure, positions).events[1]?.change // => '"connecting" → "open"' */
export function viewOfStateMachineReplay(
  { kind, id, title, point, fact, states, events }: StateMachineReplayFigure,
  positions: FigurePositions,
): StateMachineReplayView {
  const labels = stateLabelsOf(states)
  return {
    ...{ kind, id },
    ...shownWords({ title, point, fact }),
    states: states.map((whole, state) => {
      const label = labels[state] ?? whole
      return label.includes('…') && label !== whole
        ? { label, whole }
        : { label }
    }),
    events: events.map(({ label, state, ...moment }, event) => ({
      ...momentViewOf(moment, positions),
      ...shownWords({ label }),
      ...(state === undefined ? {} : { state }),
      change: changeOf(labels, state, events[event - 1]?.state),
    })),
    moves: movesOf(events),
  }
}
/** Tells a State Machine Replay event by event, each state by its value, a long one by its start. Called by {@link drawnFigureOf}. @example tellStateMachineReplay(figure, maskText) // => ['stop 2 (dials): status is "connecting"', 'stop 5 (answered): status "connecting" → "open"'] */
export function tellStateMachineReplay(
  { fact, states, events }: StateMachineReplayFigure,
  maskText: MaskText,
): string[] {
  // Masked whole before it is cut: the mask of the finished line would not find a secret that lies across the cut.
  const told = states.map((state) =>
    state === ''
      ? EMPTY_TEXT
      : startOfText(maskText(state), SHOWN_VALUE_CHARS['state-machine-replay']),
  )
  return events.map(
    ({ stop, label, state }, event) =>
      `stop ${stop} (${label}): ${fact} ${changeOf(told, state, events[event - 1]?.state)}`,
  )
}
