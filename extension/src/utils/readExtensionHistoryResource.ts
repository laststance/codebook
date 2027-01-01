import type { ExtensionHistoryEntry } from '../chromeExtensionHistorySchemas'
import type { ExtensionHistoryTypes } from '../chromeExtensionHistoryTypes'
import { CHROME_EXTENSION_PROFILE } from '../constants'
import type { StudyId } from '../domainTypes'
import { StudyError } from '../errors'
import type { NodeHistoryStore } from '../nodeTestHistoryStore'
import { citationsOfHistory } from '../replayFigures/citationsOfHistory'
import type { ResourceContent } from '../resources'
import type { StudyService } from '../service'

import { maskSavedDebugSnapshot } from './maskSavedDebugSnapshot'
import { maskSavedFacts } from './maskSavedFacts'
import { readHistoryResourceTail } from './readHistoryResourceTail'
import type { HistoryJsonPager } from './readLearningMaterialResource'
import { createHistoryJsonPager } from './readNodeRunHistoryResource'
import { readStopDetail } from './readStopDetail'
import { withKnownNodeHistory } from './withKnownNodeHistory'

/**
 * Masks again the free text of an entry that has some ({@link maskExtensionResult}, the title of an operation); any other entry is answered as stored.
 * Called by {@link leanExtensionEvent} and {@link maskExtensionEntryDetail}.
 * @param entry - An entry as stored.
 * @returns The entry with its text masked.
 * @example maskExtensionText(operationEntry).title // => 'Save'
 */
function maskExtensionText(
  entry: ExtensionHistoryEntry,
): ExtensionHistoryEntry {
  if (entry.type === 'operation')
    return { ...entry, title: maskSavedFacts(entry.title) }
  if (entry.type === 'operation-end' && entry.title !== undefined)
    return { ...entry, title: maskSavedFacts(entry.title) }
  return entry.type === 'result' ? maskExtensionResult(entry) : entry
}

/**
 * Masks again the observed values and the cause a result entry holds ({@link maskSavedFacts}), so a history saved before the shape rules serves no Cookie, Authorization or secret URL query value an observed storage key, cookie or page value held.
 * Called by {@link maskExtensionText} for a `result` entry.
 * @param entry - A result entry as stored.
 * @returns The entry with its `before`, `after` and `cause` masked; a member the entry does not hold stays absent.
 * @example maskExtensionResult(resultEntry).after // => { value: '[masked]' } for a stored { value: 'sid=abc; theme=dark' }
 */
function maskExtensionResult(
  entry: Extract<ExtensionHistoryEntry, { type: 'result' }>,
): ExtensionHistoryEntry {
  return {
    ...entry,
    ...(entry.before === undefined
      ? {}
      : { before: maskSavedFacts(entry.before) }),
    ...(entry.after === undefined
      ? {}
      : { after: maskSavedFacts(entry.after) }),
    ...(entry.cause === undefined
      ? {}
      : { cause: maskSavedFacts(entry.cause) }),
    ...(entry.valueNotes && { valueNotes: maskSavedFacts(entry.valueNotes) }),
  }
}

/**
 * Masks again what one entry holds before its detail is served: a capture's facts and debugger snapshot, a result's observed values.
 * Called by {@link readEntryDetail}.
 * @param entry - An extension journal entry as stored.
 * @returns The whole entry with those members masked; any other entry as stored.
 * @example maskExtensionEntryDetail(captureEntry).facts // => { 'value:cookie': '[masked]' } for a stored Cookie-shaped fact
 */
function maskExtensionEntryDetail(
  entry: ExtensionHistoryEntry,
): ExtensionHistoryEntry {
  if (entry.type === 'capture')
    return {
      ...entry,
      facts: maskSavedFacts(entry.facts),
      debuggerSnapshot: maskSavedDebugSnapshot(entry.debuggerSnapshot),
    }
  return maskExtensionText(entry)
}

/**
 * Reduces one journal entry to the lean form the events list returns: never a snapshot, the executed source text or frame bytes (a frame is named by its hash).
 * Called by {@link readExtensionHistoryResource} for the events list; the whole entry is its own detail resource. A capture's facts and a result's observed values are masked again by {@link maskSavedFacts}, so a history saved before the shape rules serves no Cookie, Authorization or secret URL query value.
 * @param entry - An extension journal entry as stored.
 * @returns The lean event.
 * @example leanExtensionEvent(captureEntry) // => { sequence: 4, type: 'capture', elapsedMs: 60, pauseId, path: 'popup.js', line: 3, sourceHash: '…', sourceBytes: 812 }
 */
function leanExtensionEvent(
  entry: ExtensionHistoryEntry,
): Record<string, unknown> {
  if (entry.type === 'capture') {
    const { debuggerSnapshot: _snapshot, ...lean } = entry
    return { ...lean, facts: maskSavedFacts(lean.facts) }
  }
  return maskExtensionText(entry)
}

/**
 * Answers one entry's detail page: a capture by its facts and names, or by its whole debugger snapshot at the address its first answer gives ({@link readStopDetail}), and any other entry as stored, with a capture's facts and debugger snapshot masked again by {@link maskSavedFacts} and {@link maskSavedDebugSnapshot}, and a result's observed values by {@link maskSavedFacts}, so a history saved before the shape rules serves no cookie or credential value.
 * Called by {@link readExtensionHistoryResource} for `events/<sequence>` and `events/<sequence>/debugger-snapshot`.
 * @param baseUri - The history's resource address.
 * @param entries - The verified journal entries.
 * @param sequence - The entry asked for.
 * @param wantsSnapshot - Whether the address of the capture's whole debugger state was read.
 * @param page - The page cursor, when the content spans pages.
 * @returns The entry's first or requested page.
 * @throws `NOT_FOUND` when no entry has the sequence, or the entry has no debugger snapshot.
 * @example readEntryDetail('codebook://node-history/a_b', entries, 4, false, undefined, pageJson)
 */
function readEntryDetail(
  baseUri: string,
  entries: readonly ExtensionHistoryEntry[],
  sequence: number,
  wantsSnapshot: boolean,
  page: string | undefined,
  pageJson: HistoryJsonPager,
): ResourceContent {
  const entry = entries.find((value) => value.sequence === sequence)
  if (!entry)
    throw new StudyError(
      'NOT_FOUND',
      `The history has no entry with sequence ${sequence}. Read ${baseUri}/events for the sequences it holds.`,
    )
  return readStopDetail(
    pageJson,
    maskExtensionEntryDetail(entry),
    `${baseUri}/events/${sequence}`,
    wantsSnapshot,
    page,
  )
}

/**
 * Answers a `codebook://node-history/<id>` resource for a chrome-extension history: the history with its capture codes, the lean events list, or one entry in full.
 * Called by {@link readResource} for an id the history repository resolves to the chrome-extension profile. The replies carry masked values only and never absolute paths; frames are named by hash.
 * @param store - The workspace's extension history store.
 * @param studyId - The history's study id.
 * @param suffix - What follows the id in the URI: `events` with an optional `/pages/…`, `events/<sequence>` with an optional `/debugger-snapshot` and `/pages/…`, `learning-material`, a `pages/…` cursor, or nothing.
 * @returns The resource's first or requested page.
 * @throws `NOT_FOUND` for an id without a history folder or an entry the history does not hold.
 * @example await readExtensionHistoryResource(store, studyId, 'events/4')
 */
/** Projects the Chrome extension history overview verdicts in one early-return branch so cyclomatic complexity stays minimal. */
function extensionHistoryVerdicts(
  summary: ExtensionHistoryTypes['Summary'] | undefined,
  baseUri: string,
) {
  const learningMaterialUri = `${baseUri}/learning-material`
  if (!summary)
    return {
      profile: CHROME_EXTENSION_PROFILE,
      captureComplete: false,
      captureMissing: [] as string[],
      learningCoverage: 'none' as const,
      learningMissing: [] as string[],
      materialRevision: 0,
      learningMaterialUri,
    }
  return {
    profile: CHROME_EXTENSION_PROFILE,
    captureComplete: summary.captureComplete,
    captureMissing: summary.captureMissing.map((reason) => reason.code),
    learningCoverage: summary.learningCoverage,
    learningMissing: summary.learningMissing,
    materialRevision: summary.materialRevision,
    learningMaterialUri,
  }
}

export async function readExtensionHistoryResource(
  store: NodeHistoryStore<ExtensionHistoryTypes>,
  studyId: StudyId,
  suffix: string | undefined,
  service?: StudyService,
): Promise<ResourceContent> {
  const pageJson = createHistoryJsonPager(service)
  const baseUri = `codebook://node-history/${studyId}`
  const history = await withKnownNodeHistory(store, studyId, () =>
    store.read(studyId),
  )
  const route =
    /^events(?:\/(\d+)(\/debugger-snapshot)?)?(\/pages\/[a-f0-9]{64}\/\d+)?$/.exec(
      suffix ?? '',
    )
  if (route && route[1] === undefined)
    return pageJson(
      `${baseUri}/events`,
      history.entries.map(leanExtensionEvent),
      route[3]?.slice(1),
    )
  if (route?.[1] !== undefined)
    return readEntryDetail(
      baseUri,
      history.entries,
      Number(route[1]),
      route[2] !== undefined,
      route[3]?.slice(1),
      pageJson,
    )
  return readHistoryResourceTail({
    store,
    studyId,
    history,
    suffix,
    verdicts: (summary) => ({
      // Beside the verdicts: at which size the page ran, when the run declared one.
      ...(history.header.viewport && { viewport: history.header.viewport }),
      ...extensionHistoryVerdicts(summary, baseUri),
    }),
    citations: (eventsUri) =>
      citationsOfHistory(
        history.entries,
        store.citableEventsOf(history),
        eventsUri,
      ),
    pageJson,
  })
}
