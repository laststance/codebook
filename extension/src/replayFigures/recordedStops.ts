import type { ExtensionHistoryEntryOf } from '../chromeExtensionHistorySchemas'
import type { ObservedPage } from '../configuredStudySchemas'
import { EXTENSION_WORKER_CONTEXT } from '../constants'
import type { OneBasedColumn, OneBasedLine } from '../domainTypes'
import type { HistoryEntryBase } from '../historyStorageDescriptor'
import type {
  NodeServerSourceEntry,
  NodeServerStopEntry,
} from '../nodeServerHistorySchemas'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import type { NodeTestFact } from '../utils/inspectNodeTestVariables'
import { maskSavedDebugSnapshot } from '../utils/maskSavedDebugSnapshot'
import { maskSavedFacts } from '../utils/maskSavedFacts'
import { nodeServerSourceKey } from '../utils/nodeServerJournalRules'
import type { CitableEvent } from '../utils/recordingJournalScan'
import { stripTerminalControls } from '../utils/stripTerminalControls'
import { toTestShapedFacts } from '../utils/toTestShapedFacts'

/** A stop entry of any history profile: a test history lists its facts, every other keeps them by `<mode>:<path>`, and a Chrome extension's capture belongs to a pause. */
type StopEntry = HistoryEntryBase & {
  facts: readonly NodeTestFact[] | NodeServerStopEntry['facts']
  debuggerSnapshot: ReplayDebugSnapshot
  pauseId?: string
}

/** A recorded stop as a figure reads it: where it stands in the replay, and its values, masked. */
export type RecordedStop = {
  /** The sequence a record cites it by. */
  sequence: number
  /** The event the shared playhead selects for it: the stop itself, or the pause a Chrome extension's capture belongs to. A replay's order is the order of these. */
  moment: number
  /** When that event happened, in milliseconds of the run. */
  elapsedMs: number
  path: string
  line: OneBasedLine
  column: OneBasedColumn
  /** The executed text of the stopped file, where the recording holds it. */
  sourceText?: string
  /** The page, content script or worker an extension's stop ran in, told apart from the same one loaded or started again; absent for a run of one program. */
  context?: string
  /** The page of the application the stop belongs to; absent for a run that names no pages. */
  page?: ObservedPage
  /** The stopped function, as the debugger named it. */
  functionName: string
  facts: readonly NodeTestFact[]
  /** The debugger's state; its first frame is the stopped one. */
  snapshot: ReplayDebugSnapshot
  /** Why no figure may cite this stop, in words that follow its name: `is attributed to no test (…)`. */
  withdrawal?: string
}

/** Says whether an entry of a verified history is a stop with its recorded values. @example isStopEntry({ type: 'output', sequence: 1, elapsedMs: 0 }) // => false */
const isStopEntry = (entry: HistoryEntryBase): entry is StopEntry =>
  'debuggerSnapshot' in entry && 'facts' in entry

/** The event that opened a pause of a Chrome extension history. */
type PauseOpening = ExtensionHistoryEntryOf<'pause-open'>
/** Says whether an entry of a verified history opened a pause. @example isPauseOpening({ type: 'output', sequence: 1, elapsedMs: 0 }) // => false */
const isPauseOpening = (entry: HistoryEntryBase): entry is PauseOpening =>
  entry.type === 'pause-open' && 'pauseId' in entry
/** Finds the event that opened each pause of a Chrome extension history. @example openingsOf(entries).get('p1')?.sequence // => 3 */
const openingsOf = (
  entries: readonly HistoryEntryBase[],
): ReadonlyMap<string | undefined, PauseOpening> =>
  new Map(entries.filter(isPauseOpening).map((entry) => [entry.pauseId, entry]))
/** Names the program an extension's stop ran in, and nothing for a stop without a pause, whose run has one program. A pause whose opening is not known is a context of its own. Called by {@link recordedStopsOf}. @example contextOf('p1', opening) // => { context: '["page","chrome-extension://id/popup.html",1]' } */
function contextOf(
  pauseId: string | undefined,
  opening: PauseOpening | undefined,
): Pick<RecordedStop, 'context'> {
  if (pauseId === undefined) return {}
  if (!opening) return { context: JSON.stringify([pauseId]) }
  const { context, targetUrl, workerGeneration, documentGeneration } = opening
  // A pause of the worker carries the page's document too, which a reload changes while the worker runs on; the page and its content script live as long as the document.
  const life =
    context === EXTENSION_WORKER_CONTEXT ? workerGeneration : documentGeneration
  return { context: JSON.stringify([context, targetUrl, life ?? null]) }
}

/** Says whether an entry of a verified history holds the text of an executed file. @example isSourceEntry({ type: 'output', sequence: 1, elapsedMs: 0 }) // => false */
const isSourceEntry = (
  entry: HistoryEntryBase,
): entry is NodeServerSourceEntry => entry.type === 'source' && 'hash' in entry
/** Finds the text of each executed file that a journal keeps in an entry of its own, beside the stops that name it by its hash. Called by {@link recordedStopsOf}. @example sourceTextsOf(entries).get(nodeServerSourceKey('src/a.ts', hash)) // => 'export …' */
const sourceTextsOf = (
  entries: readonly HistoryEntryBase[],
): ReadonlyMap<string, string | undefined> =>
  new Map(
    entries
      .filter(isSourceEntry)
      .map(({ path, hash, text }) => [nodeServerSourceKey(path, hash), text]),
  )
/** Reads where in its code a stop stands, from its frame. Called by {@link recordedStopsOf}. @param path - The stopped file as the journal names it. @param sourceTexts - The texts beside the stops ({@link sourceTextsOf}). @example frameOf(snapshot, 'src/a.ts', sourceTexts) // => { functionName: 'poll', column: 5, sourceText: 'export …' } */
function frameOf(
  { frames: [top] }: ReplayDebugSnapshot,
  path: string,
  sourceTexts: ReturnType<typeof sourceTextsOf>,
): Pick<RecordedStop, 'functionName' | 'column' | 'sourceText'> {
  if (!top) return { functionName: '', column: 1 }
  const { name, column, source } = top
  const sourceText =
    source &&
    (source.text || sourceTexts.get(nodeServerSourceKey(path, source.hash)))
  return {
    functionName: stripTerminalControls(name),
    column,
    ...(sourceText ? { sourceText } : {}),
  }
}

/**
 * Reads the stops of a verified history as figures need them, every value masked again and free of terminal controls, as each other surface of a replay reads them.
 * Called by {@link NodeHistoryStore} when a chat saves figures and when a replay draws them, so both read the same values.
 * @param entries - The history's entries in journal order.
 * @param citable - The events a learning step may cite ({@link NodeHistoryStore.citableEventsOf}); only a stop among them counts.
 * @returns The stops in the order in which the replay shows them.
 * @example recordedStopsOf(history.entries, store.citableEventsOf(history)).map(({ sequence }) => sequence) // => [2, 3, 6]
 */
export function recordedStopsOf(
  entries: readonly HistoryEntryBase[],
  citable: ReadonlyMap<number, CitableEvent>,
): RecordedStop[] {
  const openings = openingsOf(entries)
  const sourceTexts = sourceTextsOf(entries)
  return entries
    .flatMap((entry): RecordedStop[] => {
      const event = citable.get(entry.sequence)
      if (!isStopEntry(entry) || event?.type !== 'stop') return []
      const snapshot = maskSavedDebugSnapshot(entry.debuggerSnapshot)
      const opening = openings.get(entry.pauseId)
      const shownAt = opening ?? entry
      return [
        {
          sequence: entry.sequence,
          moment: shownAt.sequence,
          elapsedMs: shownAt.elapsedMs,
          path: stripTerminalControls(event.path),
          line: event.line,
          ...frameOf(snapshot, event.path, sourceTexts),
          ...contextOf(entry.pauseId, opening),
          facts: shownFactsOf(entry.facts),
          snapshot,
          ...(event.unattributed === undefined
            ? {}
            : {
                withdrawal: `is attributed to no test (${event.unattributed.replace(/\.$/, '')})`,
              }),
        },
      ]
    })
    .sort((one, other) => one.moment - other.moment)
}

/** Gives a stop's facts one form, whichever profile saved them, and masks them after the controls are gone, so none can hide a credential from the mask. @example shownFactsOf({ 'value:page': '2' }) // => [{ path: 'page', mode: 'value', display: '2' }] */
function shownFactsOf(facts: StopEntry['facts']): readonly NodeTestFact[] {
  const listed = isFactList(facts)
    ? facts.map((fact) => ({
        ...fact,
        path: stripTerminalControls(fact.path),
        display: stripTerminalControls(fact.display),
      }))
    : toTestShapedFacts(maskSavedFacts(facts))
  return maskSavedFacts(listed)
}
/** Says whether a stop's facts are a test history's list. @example isFactList([]) // => true */
const isFactList = (
  facts: StopEntry['facts'],
): facts is readonly NodeTestFact[] => Array.isArray(facts)
