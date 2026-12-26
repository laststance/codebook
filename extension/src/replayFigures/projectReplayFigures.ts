import { stripTerminalControls } from '../utils/stripTerminalControls'

import {
  NOT_RECORDED,
  type FigureCell,
  type FigureMoment,
  type SavedFigure,
} from './resolveExplainer'
import { SHOWN_TYPE_CHARS, SHOWN_VALUE_CHARS, startOfText } from './startOfText'

/** A value in a figure as the page draws it. */
type FigureCellView = {
  text: string
  isGap?: true
  isChanged?: true
  /** Where the value was read, and that the figure shows only its start; the page shows it on hover. */
  hint?: string
}
/** The moment of a row or a step as the page draws it: pressing it moves the shared playhead there. */
type FigureMomentView = {
  /** The event the press selects; absent when the replay's timeline lacks it. */
  sequence?: number
  /** The time, as the replay's position line writes it, and the line: `7.76 s · casing.ts:31`. The number of a stop is left out: it counts the declared stops, whose order need not be the recording's. */
  when: string
  wholePlace: string
}
/** A figure as the page draws it once; what follows the playhead is its {@link ReplayFigureState}. */
export type ReplayFigureView =
  | {
      kind: 'trace-table'
      id: string
      title: string
      point: string
      columns: { label: string; fact: string }[]
      rows: (FigureMomentView & { label?: string; cells: FigureCellView[] })[]
    }
  | {
      kind: 'carry'
      id: string
      title: string
      point: string
      steps: (FigureMomentView & {
        label: string
        note?: string
        /** The path with the type, where one is recorded: `columnName · string`. */
        fact: string
        cell: FigureCellView
      })[]
    }
  | {
      kind: 'notice'
      id: string
      title: string
      point?: string
      notice: string
    }
/** What a figure shows of the shared playhead: it has no moment of its own. */
export type ReplayFigureState = {
  /** The rows or steps of the stop whose values the replay shows now; none in a gap, at another stop and while a moment loads. */
  current: number[]
  /** How many rows or steps the playhead has reached. */
  reached: number
  now: string
  /** The events that Back and Next select: the nearest rows or steps before and after the playhead. */
  previous?: number
  next?: number
  /** The selected event, whose own press sends nothing. */
  selected?: number
}
/** The figures of the shown replay for the Study message, each with its state at the same place. */
export type ReplayFiguresView = {
  figures: ReplayFigureView[]
  states: ReplayFigureState[]
}
/** The replay's timeline as {@link projectReplayFigures} reads it. */
export type FigureTimeline = {
  /** The replay's events in the order of its playhead. */
  events: readonly { sequence: number }[]
  /** The selected event. */
  selected: number | undefined
  /** The event of the stop whose values the native debugger shows at the selected one; absent in a gap. */
  shownStop: number | undefined
  /** Whether the replay is still on its way to the selected event. */
  isPending: boolean
}

/** Words a cell for the page, a long value by its start. Called by {@link figureViewOf}. @param most - The most characters the figure shows of a value ({@link SHOWN_VALUE_CHARS}). @example cellViewOf({ isGap: true }, 80) // => { text: 'Not recorded at this moment', isGap: true } */
function cellViewOf(cell: FigureCell, most: number): FigureCellView {
  if ('isGap' in cell) return { text: NOT_RECORDED, isGap: true }
  const { text, scope, isChanged } = cell
  return {
    text: startOfText(text, most),
    ...(isChanged ? { isChanged } : {}),
    hint:
      text.length > most
        ? `${scope} · cut here; the debugger holds more at this moment`
        : scope,
  }
}
/** Words the moment of a row or a step, and names its event when the timeline has it. @example momentViewOf(row, positions) // => { sequence: 4, when: '0.42 s · a.ts:9', wholePlace: 'poll · src/a.ts:9' } */
const momentViewOf = (
  { moment, time, place, wholePlace }: FigureMoment,
  positions: ReadonlyMap<number, number>,
): FigureMomentView => ({
  ...(positions.has(moment) ? { sequence: moment } : {}),
  when: `${time} · ${stripTerminalControls(place)}`,
  wholePlace: stripTerminalControls(wholePlace),
})
/** Gives a figure its form for the page; the words of the author lose terminal and bidirectional controls, as every text of the summary does. Called by {@link projectReplayFigures}. @example figureViewOf(figure, positions).kind // => 'carry' */
function figureViewOf(
  figure: SavedFigure,
  positions: ReadonlyMap<number, number>,
): ReplayFigureView {
  const { id } = figure,
    title = stripTerminalControls(figure.title)
  if (figure.kind === 'notice')
    return {
      ...figure,
      title,
      ...(figure.point === undefined
        ? {}
        : { point: stripTerminalControls(figure.point) }),
    }
  const point = stripTerminalControls(figure.point)
  if (figure.kind === 'trace-table')
    return {
      ...{ kind: figure.kind, id, title, point },
      columns: figure.columns.map(({ label, fact }) => ({
        label: stripTerminalControls(label),
        fact: stripTerminalControls(fact),
      })),
      rows: figure.rows.map((row) => ({
        ...momentViewOf(row, positions),
        ...(row.label === undefined
          ? {}
          : { label: stripTerminalControls(row.label) }),
        cells: row.cells.map((cell) =>
          cellViewOf(cell, SHOWN_VALUE_CHARS['trace-table']),
        ),
      })),
    }
  return {
    ...{ kind: figure.kind, id, title, point },
    steps: figure.steps.map((step) => ({
      ...momentViewOf(step, positions),
      label: stripTerminalControls(step.label),
      ...(step.note === undefined
        ? {}
        : { note: stripTerminalControls(step.note) }),
      fact: [
        stripTerminalControls(step.fact),
        ...('type' in step.cell && step.cell.type
          ? [startOfText(step.cell.type, SHOWN_TYPE_CHARS)]
          : []),
      ].join(' · '),
      cell: cellViewOf(step.cell, SHOWN_VALUE_CHARS.carry),
    })),
  }
}

/** Lists the moments of a figure's rows or steps. @example momentsOf(figure) // => [2, 3, 6] */
function momentsOf(figure: SavedFigure): number[] {
  if (figure.kind === 'notice') return []
  const parts = figure.kind === 'trace-table' ? figure.rows : figure.steps
  return parts.map(({ moment }) => moment)
}
/** Says in words where the playhead stands in a figure. Called by {@link stateOf}. @example nowOf({ part: 'row', count: 5, current: [], reached: 2 }, timeline) // => 'Not recorded at this moment · after row 2' */
function nowOf(
  {
    part,
    count,
    current,
    reached,
  }: Pick<ReplayFigureState, 'current' | 'reached'> & {
    part: 'row' | 'step'
    count: number
  },
  { isPending, selected, shownStop }: FigureTimeline,
): string {
  if (selected === undefined) return ''
  if (isPending) return 'Loading…'
  if (current.length > 0)
    return `At ${part}${current.length > 1 ? 's' : ''} ${current.map((index) => index + 1).join(' and ')} of ${count}`
  const what =
    shownStop === undefined ? NOT_RECORDED : `This stop has no ${part} here`
  return `${what} · ${reached === 0 ? `before ${part} 1` : `after ${part} ${reached}`}`
}
/** Reads where the shared playhead stands in a figure. Called by {@link projectReplayFigures} at every Study message. @example stateOf(figure, timeline, positions).current // => [1] */
function stateOf(
  figure: SavedFigure,
  timeline: FigureTimeline,
  positions: ReadonlyMap<number, number>,
): ReplayFigureState {
  const { selected, shownStop, isPending } = timeline
  const moments = momentsOf(figure)
  const positionOf = (moment: number | undefined): number =>
    (moment === undefined ? undefined : positions.get(moment)) ?? -1
  const here = positionOf(selected)
  const current = isPending
    ? []
    : moments.flatMap((moment, index) => (moment === shownStop ? [index] : []))
  // Before a moment is selected nothing is said to lie ahead.
  const reached =
    selected === undefined
      ? moments.length
      : moments.filter(
          (moment) => positions.has(moment) && positionOf(moment) <= here,
        ).length
  // Both are sought from the playhead, so that Next never goes back over a pause that opened inside a longer one. Inside a pause that lasts over several events its own row is where the reader stands, also while the replay is on its way there, so Back leads to the one before.
  const previous = moments.findLast(
    (moment) =>
      moment !== shownStop &&
      positions.has(moment) &&
      positionOf(moment) < here,
  )
  const next = moments.find((moment) => positionOf(moment) > here)
  return {
    current,
    reached,
    now: nowOf(
      {
        part: figure.kind === 'trace-table' ? 'row' : 'step',
        count: moments.length,
        current,
        reached,
      },
      timeline,
    ),
    ...(previous === undefined ? {} : { previous }),
    ...(next === undefined ? {} : { next }),
    ...(selected === undefined ? {} : { selected }),
  }
}

/**
 * Projects the figures of a saved replay for the Study message: what the page draws once, and where the replay's one playhead stands in each.
 * Called by the Study workspace for each Study message while a replay with figures is shown ({@link projectServerReplayViews}, {@link projectExtensionReplayViews} and the test replay's own projection).
 * @param figures - The figures {@link NodeHistoryStore.readFigures} drew from the history.
 * @param timeline - The replay's events and the selected moment.
 * @returns The part of the message that holds the figures with their states; nothing for a replay without figures.
 * @example projectReplayFigures(figures, timeline).nodeHistoryFigures?.states[0]?.now // => 'At row 2 of 5'
 */
export function projectReplayFigures(
  figures: readonly SavedFigure[] | undefined,
  timeline: FigureTimeline,
): { nodeHistoryFigures?: ReplayFiguresView } {
  if (!figures || figures.length === 0) return {}
  const positions = new Map(
    timeline.events.map(({ sequence }, index) => [sequence, index]),
  )
  return {
    nodeHistoryFigures: {
      figures: figures.map((figure) => figureViewOf(figure, positions)),
      states: figures.map((figure) => stateOf(figure, timeline, positions)),
    },
  }
}
