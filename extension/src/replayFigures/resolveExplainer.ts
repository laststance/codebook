import { resolveCarry, type CarryFigure } from './carry'
import type { ExplainerRecord } from './explainerRecords'
import type { Report, StopsBySequence } from './figureParts'
import { resolveFlowDots, type FlowDotsFigure } from './flowDots'
import {
  resolveOperationStateChain,
  type OperationStateChainFigure,
} from './operationStateChain'
import { resolvePlaceYourBets, type PlaceYourBetsFigure } from './placeYourBets'
import type { RecordedStop } from './recordedStops'
import {
  nameOfPass,
  passesOf,
  resolveScenarioSwitch,
  type ScenarioSwitchFigure,
} from './scenarioSwitch'
import {
  resolveStateMachineReplay,
  type StateMachineReplayFigure,
} from './stateMachineReplay'
import { resolveTraceTable, type TraceTableFigure } from './traceTable'

/** A figure of a saved replay with the values Codebook read for it from the history; the words are the author's, the values, their order and their moments never are. */
export type DrawnFigure =
  | CarryFigure
  | FlowDotsFigure
  | OperationStateChainFigure
  | PlaceYourBetsFigure
  | ScenarioSwitchFigure
  | StateMachineReplayFigure
  | TraceTableFigure
/** What one part of a figure is called in its sentences. */
export const PART_NAMES = {
  'trace-table': 'row',
  carry: 'step',
  'state-machine-replay': 'event',
  'place-your-bets': 'answer',
  'scenario-switch': 'line',
  'operation-state-chain': 'state',
  'flow-dots': 'way',
} as const satisfies Record<DrawnFigure['kind'], string>
/** A figure of a saved replay, or what stands in its place. */
export type SavedFigure =
  | DrawnFigure
  | {
      kind: 'notice'
      id: string
      title: string
      point?: string
      notice: string
    }

/** Reads the values of a record by its kind; undefined only after noting a problem. Called by {@link resolveExplainer}. @example figureOf(record, stops, report).kind // => 'carry' */
function figureOf(
  record: ExplainerRecord,
  stops: StopsBySequence,
  report: Report,
): DrawnFigure | undefined {
  switch (record.kind) {
    case 'trace-table':
      return resolveTraceTable(record, stops, report)
    case 'carry':
      return resolveCarry(record, stops, report)
    case 'state-machine-replay':
      return resolveStateMachineReplay(record, stops, report)
    case 'place-your-bets':
      return resolvePlaceYourBets(record, stops, report)
    case 'scenario-switch':
      return resolveScenarioSwitch(record, stops, report)
    case 'operation-state-chain':
      return resolveOperationStateChain(record, stops, report)
    case 'flow-dots':
      return resolveFlowDots(record, stops, report)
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
  const figure = figureOf(record, bySequence, report)
  return problems.length > 0 || !figure ? { problems } : { figure }
}

/** Lists the recorded moments of a figure in the order its page shows them, one for each part a press or the playhead can stand at. @example momentsOf(figure) // => [2, 3, 6] */
export function momentsOf(figure: SavedFigure): number[] {
  switch (figure.kind) {
    case 'notice':
      return []
    case 'trace-table':
      return figure.rows.map(({ moment }) => moment)
    case 'carry':
      return figure.steps.map(({ moment }) => moment)
    case 'state-machine-replay':
      return figure.events.map(({ moment }) => moment)
    case 'place-your-bets':
      return [figure.answer.moment]
    case 'scenario-switch':
      return passesOf(figure).map(({ moment }) => moment)
    case 'operation-state-chain':
      return figure.states.map(({ moment }) => moment)
    case 'flow-dots':
      return figure.ways.map(({ moment }) => moment)
  }
}
/** Names one part of a figure for the sentence about the playhead. Called by {@link projectReplayFigures}. @example partNameOf(figure, 0) // => 'row 1' */
export const partNameOf = (figure: DrawnFigure, index: number): string =>
  figure.kind === 'scenario-switch'
    ? nameOfPass(figure, index)
    : `${PART_NAMES[figure.kind]} ${index + 1}`
/** Counts the values and gaps of a figure, for the bound of a replay. @example cellCountOf(figure) // => 6 */
export function cellCountOf(figure: SavedFigure): number {
  if (figure.kind === 'trace-table')
    return figure.rows.length * figure.columns.length
  if (figure.kind === 'operation-state-chain')
    return figure.states.reduce(
      (sum, { members }) => sum + Math.max(1, members?.length ?? 0),
      0,
    )
  return momentsOf(figure).length
}
