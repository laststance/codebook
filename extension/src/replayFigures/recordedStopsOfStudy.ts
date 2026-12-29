import type {
  ConfiguredObservation,
  ConfiguredStudy,
} from '../configuredStudySchemas'
import type {
  CdpScriptId,
  DebugSessionId,
  OneBasedColumn,
  OneBasedLine,
} from '../domainTypes'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { declaredStopOfSnapshot } from '../utils/declaredStopOfSnapshot'
import type { NodeTestFact } from '../utils/inspectNodeTestVariables'
import { maskInspections } from '../utils/maskInspections'
import { maskedStateOf } from '../utils/maskSavedDebugSnapshot'
import { maskSavedFacts } from '../utils/maskSavedFacts'
import { pagePlaceOf } from '../utils/pagePlaceOf'
import { shownFactValue } from '../utils/shownFactValue'
import { stripTerminalControls } from '../utils/stripTerminalControls'

import type { RecordedStop } from './recordedStops'

/** What a figure reads of one stop of a browser run: the committed snapshot of a live run and the observation of a saved study both have it. */
type BrowserStop = Pick<
  ConfiguredObservation,
  | 'id'
  | 'participant'
  | 'elapsedMs'
  | 'values'
  | 'debugger'
  | 'declaredIndex'
  | 'apiRequest'
  | 'page'
  | 'execution'
> & {
  pause: { sessionId: DebugSessionId }
  /** `scriptId` is absent and `language` told at a pause in PHP, which runs the file itself. */
  source: {
    text: string
    line: OneBasedLine
    column: OneBasedColumn
    scriptId?: CdpScriptId
    language?: 'php'
  }
}

/** The debugger's state of a stop that recorded none: its inspected values stay readable. */
const NO_DEBUGGER_STATE: ReplayDebugSnapshot = {
  version: 1,
  frames: [],
  variables: [],
  limitations: [],
}

/**
 * Lists what the run inspected at a stop as a test history lists it. A key without a mode names a path that is hidden (`inspection:0`), so no figure can read it.
 * Called by {@link recordedStopsOfStudy}.
 * @example inspectedFactsOf({ values: { 'value:amount': 120 }, source }) // => [{ path: 'amount', mode: 'value', display: '120' }]
 */
const inspectedFactsOf = ({
  values,
  source,
}: Pick<BrowserStop, 'values' | 'source'>): NodeTestFact[] =>
  Object.entries(values).flatMap(([key, value]) => {
    const [, mode, path] = /^(value|type):(.+)$/s.exec(key) ?? []
    if ((mode !== 'value' && mode !== 'type') || path === undefined) return []
    const display =
      mode === 'type' && typeof value === 'string'
        ? value
        : shownFactValue(value, source.language === 'php')
    return display === undefined
      ? []
      : [
          {
            mode,
            path: stripTerminalControls(path),
            display: stripTerminalControls(display),
          },
        ]
  })

/**
 * Names the request that a pause in PHP belongs to. PHP begins every request anew, so two requests are two programs, each with variables of its own, also in one method of one file.
 * Called by {@link contextOf}.
 * @returns The operation and the request's number after it; the stop's own id where the pause names no request.
 * @example requestOf(stop) // => ['2', '1']
 */
const requestOf = ({
  id,
  apiRequest,
}: Pick<BrowserStop, 'id' | 'apiRequest'>): readonly string[] =>
  apiRequest?.state !== 'attributed' || apiRequest.requestNumber === undefined
    ? [id]
    : [String(apiRequest.operation), String(apiRequest.requestNumber)]

/** Names the running program a stop belongs to: the page or the server, by its debug session, and the script as it was loaded. A page that is loaded again gives its script a new id, and its variables are other ones; a pause in PHP has no script, and the request it serves stands for it ({@link requestOf}). Called by {@link recordedStopsOfStudy}. @example contextOf(stop) // => '["browser","session-1","7"]' */
const contextOf = (stop: BrowserStop): string =>
  JSON.stringify([
    stop.participant,
    stop.pause.sessionId,
    ...(stop.source.scriptId === undefined
      ? requestOf(stop)
      : [stop.source.scriptId]),
  ])

/**
 * Reads the stops of a browser run as figures need them, in the form {@link recordedStopsOf} gives those of every other history: masked again and free of terminal controls.
 * Called by {@link StudyService.explain} for a live run, whose figures are checked before they are saved, and by {@link LearningLibrary.readFigures} for a saved study.
 * @param configuration - The run's configuration, which names the file of each stop.
 * @param stops - The run's committed snapshots, or the saved study's observations, in commit order.
 * @returns The stops in the order of the recording. A record cites them by number, 1 for the first: the run's identifiers are long, and a chat counts the pauses it went through. Of two stops at one time the replay shows the later one only, so no figure may cite the other.
 * @example recordedStopsOfStudy(study.configuration, study.observations).map(({ sequence }) => sequence) // => [1, 2, 3]
 */
export function recordedStopsOfStudy(
  configuration: ConfiguredStudy['configuration'],
  stops: readonly BrowserStop[],
): RecordedStop[] {
  return stops
    .map((stop): Omit<RecordedStop, 'sequence'> => {
      const state = maskedStateOf(stop.debugger ?? NO_DEBUGGER_STATE)
      const { snapshot } = state
      const declared = declaredStopOfSnapshot(configuration, stops, stop.id)
      return {
        // The one playhead of a browser recording is its time.
        moment: stop.elapsedMs,
        elapsedMs: stop.elapsedMs,
        path: stripTerminalControls(
          declared?.stop.source.path ?? 'unknown source',
        ),
        line: stop.source.line,
        column: stop.source.column,
        sourceText: stop.source.text,
        context: contextOf(stop),
        ...(stop.page === undefined ? {} : { page: pagePlaceOf(stop) }),
        functionName: stripTerminalControls(snapshot.frames[0]?.name ?? ''),
        facts: maskInspections(maskSavedFacts(inspectedFactsOf(stop)), state),
        snapshot,
      }
    })
    .sort((one, other) => one.moment - other.moment)
    .map((stop, index, all) => ({
      ...stop,
      sequence: index + 1,
      ...(all[index + 1]?.moment === stop.moment
        ? {
            withdrawal: `was recorded at the same time as stop ${index + 2}, and the replay shows only that one`,
          }
        : {}),
    }))
}
