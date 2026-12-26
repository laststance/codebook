import { viewOfCarry, type CarryView } from './carry'
import { NOT_RECORDED } from './figureParts'
import { shownWords, type FigurePositions } from './figureViews'
import { viewOfFlowDots, type FlowDotsView } from './flowDots'
import {
  viewOfOperationStateChain,
  type OperationStateChainView,
} from './operationStateChain'
import { viewOfPlaceYourBets, type PlaceYourBetsView } from './placeYourBets'
import {
  momentsOf,
  PART_NAMES,
  partNameOf,
  type DrawnFigure,
  type SavedFigure,
} from './resolveExplainer'
import { viewOfScenarioSwitch, type ScenarioSwitchView } from './scenarioSwitch'
import {
  viewOfStateMachineReplay,
  type StateMachineReplayView,
} from './stateMachineReplay'
import { viewOfTraceTable, type TraceTableView } from './traceTable'

/** A drawn figure of any kind as the page draws it. */
type DrawnView =
  | CarryView
  | FlowDotsView
  | OperationStateChainView
  | PlaceYourBetsView
  | ScenarioSwitchView
  | StateMachineReplayView
  | TraceTableView
/** A figure as the page draws it once; what follows the playhead is its {@link ReplayFigureState}. */
export type ReplayFigureView =
  | (DrawnView & {
      /** What a press moves the replay to, in the words of the page: `row`. */
      part: string
    })
  | Extract<SavedFigure, { kind: 'notice' }>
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

/** Gives a drawn figure its form for the page, by its kind. Called by {@link figureViewOf}. @example drawnViewOf(figure, positions).kind // => 'carry' */
function drawnViewOf(
  figure: DrawnFigure,
  positions: FigurePositions,
): DrawnView {
  switch (figure.kind) {
    case 'trace-table':
      return viewOfTraceTable(figure, positions)
    case 'carry':
      return viewOfCarry(figure, positions)
    case 'state-machine-replay':
      return viewOfStateMachineReplay(figure, positions)
    case 'place-your-bets':
      return viewOfPlaceYourBets(figure, positions)
    case 'scenario-switch':
      return viewOfScenarioSwitch(figure, positions)
    case 'operation-state-chain':
      return viewOfOperationStateChain(figure, positions)
    case 'flow-dots':
      return viewOfFlowDots(figure, positions)
  }
}
/** Gives a figure, or what stands in its place, its form for the page; the words of the author lose terminal and bidirectional controls, as every text of the summary does. Called by {@link projectReplayFigures}. @example figureViewOf(figure, positions).title // => 'How long each try waits' */
function figureViewOf(
  figure: SavedFigure,
  positions: FigurePositions,
): ReplayFigureView {
  if (figure.kind !== 'notice')
    return {
      ...drawnViewOf(figure, positions),
      part: PART_NAMES[figure.kind],
    }
  const { point, title } = figure
  return {
    ...figure,
    ...shownWords({ title, ...(point === undefined ? {} : { point }) }),
  }
}

/** Writes several numbers in a sentence: `1, 2 and 3`. */
const NUMBERS = new Intl.ListFormat('en-GB')
/** Names the parts of a figure the playhead stands at: by their number, or by their name in a figure whose parts have no one order. Called by {@link nowOf}. @example partsAt(figure, [1], 5) // => 'At row 2 of 5' */
function partsAt(
  figure: DrawnFigure,
  current: readonly number[],
  count: number,
): string {
  if (figure.kind === 'scenario-switch')
    return `At ${current.map((index) => partNameOf(figure, index)).join(' and ')}`
  const part = `${PART_NAMES[figure.kind]}${current.length > 1 ? 's' : ''}`
  return `At ${part} ${NUMBERS.format(current.map((index) => String(index + 1)))} of ${count}`
}
/** Says in words where the playhead stands in a figure. Called by {@link stateOf}. @example nowOf(figure, { count: 5, current: [], reached: 2 }, timeline) // => 'Not recorded at this moment · after row 2' */
function nowOf(
  figure: DrawnFigure,
  {
    count,
    current,
    reached,
  }: Pick<ReplayFigureState, 'current' | 'reached'> & { count: number },
  { isPending, selected, shownStop }: FigureTimeline,
): string {
  if (selected === undefined) return ''
  if (isPending) return 'Loading…'
  if (current.length > 0) return partsAt(figure, current, count)
  const what =
    shownStop === undefined
      ? NOT_RECORDED
      : `This stop has no ${PART_NAMES[figure.kind]} here`
  return `${what} · ${reached === 0 ? `before ${partNameOf(figure, 0)}` : `after ${partNameOf(figure, reached - 1)}`}`
}
/** Reads where the shared playhead stands in a figure. Called by {@link projectReplayFigures} at every Study message. @example stateOf(figure, timeline, positions).current // => [1] */
function stateOf(
  figure: SavedFigure,
  timeline: FigureTimeline,
  positions: FigurePositions,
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
    now:
      figure.kind === 'notice'
        ? ''
        : nowOf(figure, { count: moments.length, current, reached }, timeline),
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
 * @example projectReplayFigures(figures, timeline).replayFigures?.states[0]?.now // => 'At row 2 of 5'
 */
export function projectReplayFigures(
  figures: readonly SavedFigure[] | undefined,
  timeline: FigureTimeline,
): { replayFigures?: ReplayFiguresView } {
  if (!figures || figures.length === 0) return {}
  const positions = new Map(
    timeline.events.map(({ sequence }, index) => [sequence, index]),
  )
  return {
    replayFigures: {
      figures: figures.map((figure) => figureViewOf(figure, positions)),
      states: figures.map((figure) => stateOf(figure, timeline, positions)),
    },
  }
}
