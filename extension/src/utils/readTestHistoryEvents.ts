import { StudyError } from '../errors'
import type {
  NodeTestHistoryEntry,
  NodeTestHistoryIndex,
} from '../nodeTestHistorySchemas'
import type { ResourceContent } from '../resources'

import { maskSavedDebugSnapshot } from './maskSavedDebugSnapshot'
import { maskSavedFacts } from './maskSavedFacts'
import { maskSavedOutputEntries } from './maskSavedOutputEntries'
import { readJsonPage } from './readJsonPage'
import { stopDetailOf } from './stopDetailOf'
import { unreadNodeTestFacts } from './unreadNodeTestFacts'

/** One test-history entry an agent may cite, in the lean form the events list returns: never the executed source text or a debugger snapshot. */
type LeanTestEvent = Record<string, unknown> & {
  sequence: number
  type: string
  elapsedMs: number
}

/**
 * Reduces one test journal entry to the lean form a learning step cites: a stop keeps its sequence, index, source path, line and hash and its facts, masked again by {@link maskSavedFacts} so a history saved before the shape rules serves no Cookie, Authorization or secret URL query value; an output keeps its channel and text (the journal bounds one output entry); the result keeps its exit code and signal, and the `reportStatus: 'failed'` a Bun run's entry holds when its report showed the cited test failed although Bun exited with code 0.
 * Called by {@link readTestEventsPage}; the whole entry (snapshot, frame, output tail) is {@link readTestEntryDetail}'s answer.
 * @param entry - A test journal entry whose output was masked again ({@link maskSavedOutputEntries}).
 * @returns The lean event; `undefined` for the storage-only `stops-unattributed` entry, which no step cites (the history's `nodeTest.captureMissing` names the withdrawal).
 * @example
 * leanTestEvent(stopEntry) // => { sequence: 2, type: 'stop', elapsedMs: 5, index: 0, path: 'src/theme.ts', line: 1, sourceHash: '…', facts: [...] }
 * leanTestEvent(failedAtExitZeroResult) // => { sequence: 3, type: 'result', elapsedMs: 400, exitCode: 0, signal: null, reportStatus: 'failed' }
 * leanTestEvent(stopsUnattributedEntry) // => undefined
 */
function leanTestEvent(entry: NodeTestHistoryEntry): LeanTestEvent | undefined {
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
        sourceHash: entry.source.hash,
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
      }
    case 'stops-unattributed':
      // The run's withdrawal of its stops is no moment a step cites, as a server history's storage-only entries are not.
      return undefined
  }
}

/**
 * Answers a test history's events list: every entry a learning step may cite, lean, in pages (a Bun run's storage-only `stops-unattributed` entry is left out); the output is masked again as one stream per channel ({@link maskSavedOutputEntries}) so a history saved before the shape rules serves no Cookie line, Authorization value or `rawHeaders` list its test logged.
 * Called by {@link readResource} for `codebook://node-history/<studyId>/events` of a test history, with the cursor of a later page when one is asked.
 * @param baseUri - `codebook://node-history/<studyId>`.
 * @param entries - The journal entries as stored.
 * @param page - The page cursor `pages/<hash>/<offset>`, absent for the first page.
 * @returns One page of the lean list.
 * @example readTestEventsPage('codebook://node-history/a_b', history.entries, undefined)
 */
export function readTestEventsPage(
  baseUri: string,
  entries: readonly NodeTestHistoryEntry[],
  page: string | undefined,
): ResourceContent {
  return readJsonPage(
    `${baseUri}/events`,
    maskSavedOutputEntries(entries).flatMap(
      (entry) => leanTestEvent(entry) ?? [],
    ),
    page,
  )
}

/**
 * Answers one test-history entry: a stop by its frame, its facts, the declared inspections without a fact ({@link unreadNodeTestFacts}) and its names, or by its whole debugger snapshot at the address its first answer gives ({@link stopDetailOf}), masked again by {@link maskSavedFacts} and {@link maskSavedDebugSnapshot}; an output and the result's output tail in full, masked again by {@link maskSavedOutputEntries}; so a history saved before the shape rules serves no cookie or credential value.
 * Called by {@link readResource} for `events/<sequence>` and `events/<sequence>/debugger-snapshot`.
 * @param baseUri - `codebook://node-history/<studyId>`.
 * @param history - The verified history, whose header holds the run's declaration.
 * @param sequence - The entry asked for.
 * @param wantsSnapshot - Whether the address of the stop's whole debugger state was read.
 * @param page - The page cursor, when the entry spans pages.
 * @returns The entry's first or requested page.
 * @throws `NOT_FOUND` when no entry has the sequence, or the entry has no debugger snapshot.
 * @example readTestEntryDetail('codebook://node-history/a_b', history, 2, false, undefined)
 */
export function readTestEntryDetail(
  baseUri: string,
  history: Pick<NodeTestHistoryIndex, 'header' | 'entries'>,
  sequence: number,
  wantsSnapshot: boolean,
  page: string | undefined,
): ResourceContent {
  const { header, entries } = history
  const stored = entries.find((candidate) => candidate.sequence === sequence)
  if (!stored)
    throw new StudyError(
      'NOT_FOUND',
      `The history ${header.studyId} has no entry with sequence ${sequence}. Read ${baseUri}/events for the sequences it holds.`,
    )
  const detail = stopDetailOf(
    maskedTestEntry(stored, header.configuration, entries),
    `${baseUri}/events/${sequence}`,
    wantsSnapshot,
  )
  return readJsonPage(detail.uri, detail.value, page)
}

/**
 * Masks one stored test entry again before its detail is served: a stop by its own facts and snapshot, an output as part of its channel's stream, a result's tail on its own.
 * Called by {@link readTestEntryDetail}.
 * @param stored - The entry as stored.
 * @param configuration - The run's declaration, which names the inspections a stop should have.
 * @param entries - The whole journal, whose output is masked as one stream per channel.
 * @returns The masked entry, a stop with the list of its unread inspections.
 * @example maskedTestEntry(stopEntry, configuration, entries) // => { type: 'stop', …, unavailable: [] }
 */
function maskedTestEntry(
  stored: NodeTestHistoryEntry,
  configuration: NodeTestHistoryIndex['header']['configuration'],
  entries: readonly NodeTestHistoryEntry[],
) {
  if (stored.type !== 'stop')
    return (
      maskSavedOutputEntries(entries).find(
        (candidate) => candidate.sequence === stored.sequence,
      ) ?? stored
    )
  const masked = {
    ...stored,
    facts: maskSavedFacts(stored.facts),
    debuggerSnapshot: maskSavedDebugSnapshot(stored.debuggerSnapshot),
  }
  return { ...masked, unavailable: unreadNodeTestFacts(configuration, masked) }
}
