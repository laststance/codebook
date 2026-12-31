import { StudyError } from '../errors'
import type {
  NodeTestHistoryEntry,
  NodeTestHistoryIndex,
} from '../nodeTestHistorySchemas'
import type { ResourceContent } from '../resources'

import { declaredLineIfMoved } from './declaredLineIfMoved'
import { declaredTestStops } from './declaredTestStops'
import { stopWithdrawalOf } from './listMissingNodeLearning'
import { maskSavedDebugSnapshot } from './maskSavedDebugSnapshot'
import { maskSavedFacts } from './maskSavedFacts'
import { maskSavedOutputEntries } from './maskSavedOutputEntries'
import type { HistoryJsonPager } from './readLearningMaterialResource'
import { readStopDetail } from './readStopDetail'
import { testStopNotesOf } from './testStopNotesOf'
import { unreadNodeTestFacts } from './unreadNodeTestFacts'

/** One test-history entry an agent may cite, in the lean form the events list returns: never the executed source text or a debugger snapshot. */
type LeanTestEvent = Record<string, unknown> & {
  sequence: number
  type: string
  elapsedMs: number
}

/**
 * Reduces one test journal entry to the lean form a learning step cites: a stop keeps its sequence, index, source path, line (with the declared one where the debugger moved the stop) and hash, the attribution of one that counts by its timing ({@link testStopNotesOf}) and its facts, masked again by {@link maskSavedFacts} so a history saved before the shape rules serves no Cookie, Authorization or secret URL query value; an output keeps its channel and text (the journal bounds one output entry); the result keeps its exit code and signal, and the `reportStatus: 'failed'` a Bun run's entry holds when its report showed the cited test failed although Bun exited with code 0; both name the declared stops the run went on without right before them (`stopsNotReached`).
 * Called by {@link readTestEventsPage}; the whole entry (snapshot, frame, output tail) is {@link readTestEntryDetail}'s answer.
 * @param entry - A test journal entry whose output was masked again ({@link maskSavedOutputEntries}).
 * @param declared - The declared stops in their order ({@link declaredTestStops}).
 * @returns The lean event; `undefined` for the storage-only `stops-unattributed` entry, which no step cites (the history's `nodeTest.captureMissing` names the withdrawal).
 * @example
 * leanTestEvent(stopEntry, declared) // => { sequence: 2, type: 'stop', elapsedMs: 5, index: 0, path: 'src/theme.ts', line: 1, sourceHash: '…', facts: [...] }
 * leanTestEvent(failedAtExitZeroResult, declared) // => { sequence: 3, type: 'result', elapsedMs: 400, exitCode: 0, signal: null, reportStatus: 'failed' }
 * leanTestEvent(stopsUnattributedEntry, declared) // => undefined
 */
function leanTestEvent(
  entry: NodeTestHistoryEntry,
  declared: ReturnType<typeof declaredTestStops>,
): LeanTestEvent | undefined {
  const head = {
    sequence: entry.sequence,
    type: entry.type,
    elapsedMs: entry.elapsedMs,
  }
  switch (entry.type) {
    case 'stop':
      return {
        ...head,
        index: entry.index,
        path: entry.source.path,
        line: entry.source.line,
        ...declaredLineIfMoved(declared[entry.index], entry.source),
        sourceHash: entry.source.hash,
        ...testStopNotesOf(entry),
        ...(entry.stopsNotReached && {
          stopsNotReached: entry.stopsNotReached,
        }),
        facts: maskSavedFacts(entry.facts),
      }
    case 'output':
      return { ...head, channel: entry.channel, text: entry.text }
    case 'result':
      return {
        ...head,
        exitCode: entry.exitCode,
        signal: entry.signal,
        // A Bun run's failed verdict stays beside its exit code 0, so the lean list never reads it as a pass.
        ...(entry.reportStatus === undefined
          ? {}
          : { reportStatus: entry.reportStatus }),
        ...(entry.stopsNotReached && {
          stopsNotReached: entry.stopsNotReached,
        }),
      }
    case 'stops-unattributed':
      // The run's withdrawal of its stops is no moment a step cites, as a server history's storage-only entries are not.
      return undefined
  }
}

/**
 * Answers a test history's events list: every entry a learning step may cite, lean, in pages (a Bun run's storage-only `stops-unattributed` entry is left out); the output is masked again as one stream per channel ({@link maskSavedOutputEntries}) so a history saved before the shape rules serves no Cookie line, Authorization value or `rawHeaders` list its test logged.
 * Called by {@link readTestHistory} for `codebook://node-history/<studyId>/events` of a test history, with the cursor of a later page when one is asked.
 * @param baseUri - `codebook://node-history/<studyId>`.
 * @param history - The verified history: its entries as stored, and its header's declaration of the stops.
 * @param page - The page cursor `pages/<hash>/<offset>`, absent for the first page.
 * @param pageJson - The service's pager, which masks the learner's secrets before it cuts and hashes a page.
 * @returns One page of the lean list.
 * @example readTestEventsPage('codebook://node-history/a_b', history, undefined, pageJson)
 */
export function readTestEventsPage(
  baseUri: string,
  { header, entries }: Pick<NodeTestHistoryIndex, 'header' | 'entries'>,
  page: string | undefined,
  pageJson: HistoryJsonPager,
): ResourceContent {
  const declared = declaredTestStops(header.configuration)
  return pageJson(
    `${baseUri}/events`,
    maskSavedOutputEntries(entries).flatMap(
      (entry) => leanTestEvent(entry, declared) ?? [],
    ),
    page,
  )
}

/**
 * Answers one test-history entry: a stop by its frame, its facts, the declared inspections without a fact ({@link unreadNodeTestFacts}) and its names, or by its whole debugger snapshot at the address its first answer gives ({@link readStopDetail}), masked again by {@link maskSavedFacts} and {@link maskSavedDebugSnapshot}; an output and the result's output tail in full, masked again by {@link maskSavedOutputEntries}; so a history saved before the shape rules serves no cookie or credential value.
 * Called by {@link readTestHistory} for `events/<sequence>` and `events/<sequence>/debugger-snapshot`.
 * @param baseUri - `codebook://node-history/<studyId>`.
 * @param history - The verified history, whose header holds the run's declaration and whose seal or journal says whether its stops are the cited test's.
 * @param sequence - The entry asked for.
 * @param wantsSnapshot - Whether the address of the stop's whole debugger state was read.
 * @param page - The page cursor, when the entry spans pages.
 * @param pageJson - The service's pager, which masks the learner's secrets before it cuts and hashes a page.
 * @returns The entry's first or requested page.
 * @throws `NOT_FOUND` when no entry has the sequence, or the entry has no debugger snapshot.
 * @example readTestEntryDetail('codebook://node-history/a_b', history, 2, false, undefined, pageJson)
 */
export function readTestEntryDetail(
  baseUri: string,
  history: Pick<NodeTestHistoryIndex, 'header' | 'entries' | 'seal'>,
  sequence: number,
  wantsSnapshot: boolean,
  page: string | undefined,
  pageJson: HistoryJsonPager,
): ResourceContent {
  const stored = history.entries.find(
    (candidate) => candidate.sequence === sequence,
  )
  if (!stored)
    throw new StudyError(
      'NOT_FOUND',
      `The history ${history.header.studyId} has no entry with sequence ${sequence}. Read ${baseUri}/events for the sequences it holds.`,
    )
  return readStopDetail(
    pageJson,
    maskedTestEntry(stored, history),
    `${baseUri}/events/${sequence}`,
    wantsSnapshot,
    page,
  )
}

/**
 * Masks one stored test entry again before its detail is served: a stop by its own facts and snapshot, an output as part of its channel's stream, a result's tail on its own.
 * Called by {@link readTestEntryDetail}.
 * @param stored - The entry as stored.
 * @param history - The history: its declaration names the inspections a stop should have, its journal holds the output that is masked as one stream per channel, and its seal, or its journal before the seal, says whether its stops are the cited test's ({@link stopWithdrawalOf}).
 * @returns The masked entry, a stop with the list of its unread inspections and, when the history attributes its stops to no test, that sentence as `unattributed`.
 * @example maskedTestEntry(stopEntry, history) // => { type: 'stop', …, unavailable: [] }
 */
function maskedTestEntry(
  stored: NodeTestHistoryEntry,
  history: Pick<NodeTestHistoryIndex, 'header' | 'entries' | 'seal'>,
) {
  if (stored.type !== 'stop')
    return (
      maskSavedOutputEntries(history.entries).find(
        (candidate) => candidate.sequence === stored.sequence,
      ) ?? stored
    )
  // The history's own word on its stops stands for what one stop was journaled with: a seal can confirm the test later.
  const { unattributed: _journaled, ...stop } = stored
  const withdrawal = stopWithdrawalOf(history)
  const masked = {
    ...stop,
    ...declaredLineIfMoved(
      declaredTestStops(history.header.configuration)[stop.index],
      stop.source,
    ),
    ...testStopNotesOf(stop),
    ...(withdrawal !== undefined && { unattributed: { reason: withdrawal } }),
    facts: maskSavedFacts(stored.facts),
    debuggerSnapshot: maskSavedDebugSnapshot(stored.debuggerSnapshot),
  }
  return {
    ...masked,
    unavailable: unreadNodeTestFacts(history.header.configuration, masked),
  }
}
