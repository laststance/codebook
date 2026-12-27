import type { z } from 'zod'

import type { BashScriptHistoryEntry } from '../bashScriptHistorySchemas'
import type { BashScriptHistorySummary } from '../bashScriptHistoryTypes'
import type {
  NODE_SCRIPT_PROFILE,
  NODE_SERVER_PROFILE,
  RUST_BIN_PROFILE,
  RUST_TEST_PROFILE,
  SWIFT_TEST_PROFILE,
  BASH_SCRIPT_PROFILE,
  PHP_TEST_PROFILE,
} from '../constants'
import type { StudyId } from '../domainTypes'
import { StudyError } from '../errors'
import type { HistorySealBase, HistoryTypes } from '../historyStorageDescriptor'
import type { NodeScriptHistoryEntry } from '../nodeScriptHistorySchemas'
import type { NodeScriptHistorySummary } from '../nodeScriptHistoryTypes'
import type {
  nodeRunOutputEntrySchema,
  nodeRunStopEntrySchema,
} from '../nodeServerHistorySchemas'
import type { NodeServerHistorySummary } from '../nodeServerHistoryTypes'
import type { NodeHistoryStore } from '../nodeTestHistoryStore'
import type {
  PhpTestHistoryEntry,
  PhpTestStopEntry,
} from '../phpTestHistorySchemas'
import type { PhpTestHistorySummary } from '../phpTestHistoryTypes'
import { citationsOfHistory } from '../replayFigures/citationsOfHistory'
import type { ResourceContent } from '../resources'
import type { RustBinHistoryEntry } from '../rustBinHistorySchemas'
import type { RustBinHistorySummary } from '../rustBinHistoryTypes'
import type { RustTestHistoryEntry } from '../rustTestHistorySchemas'
import type { RustTestHistorySummary } from '../rustTestHistoryTypes'
import type { StudyService } from '../service'
import type { SwiftTestHistoryEntry } from '../swiftTestHistorySchemas'
import type { SwiftTestHistorySummary } from '../swiftTestHistoryTypes'

import { answerUnreadableHistoryEntry } from './answerUnreadableHistoryEntry'
import { maskSavedFacts } from './maskSavedFacts'
import { readHistoryResourceTail } from './readHistoryResourceTail'
import { readJsonPage } from './readJsonPage'
import type { HistoryJsonPager } from './readLearningMaterialResource'
import { readMaskedJsonPage } from './readMaskedJsonPage'
import { readStopDetail } from './readStopDetail'
import { rehydrateMaskedEntries } from './rehydrateServerStopSnapshot'
import { withKnownNodeHistory } from './withKnownNodeHistory'

/** Creates a pager bound to `service`'s learner-secret snapshot captured before store I/O, or falls back to unmasked {@link readJsonPage} when called directly without a service. */
export function createHistoryJsonPager(
  service: StudyService | undefined,
): HistoryJsonPager {
  if (!service) return readJsonPage
  const secretSnapshot =
    typeof (service as Partial<StudyService>).snapshotLearnerSecrets ===
    'function'
      ? service.snapshotLearnerSecrets()
      : undefined
  return (baseUri, value, page) =>
    readMaskedJsonPage(
      service,
      baseUri,
      value,
      page,
      secretSnapshot ? { secretSnapshot } : undefined,
    )
}

/** The entries of a node run's history an agent may cite, in the lean form the events list returns: never the executed source text or a whole snapshot. */
export type LeanRunEvent = Record<string, unknown> & {
  sequence: number
  type: string
  elapsedMs: number
}

/**
 * Reduces a stop or an output of any node run's journal to its lean, citable form; a stop's facts are masked again by {@link maskSavedFacts}, so a history saved before the shape rules serves no Cookie, Authorization or secret URL query value.
 * Called by the server's and the script's lean reducers for the entries they share.
 * @param entry - A stop or an output entry, whose output was masked again.
 * @returns The lean event.
 * @example leanEvidenceEvent(outputEntry) // => { sequence: 2, type: 'output', elapsedMs: 5, channel: 'stdout', text: 'hi\n' }
 */
export function leanEvidenceEvent(
  entry:
    | (z.infer<typeof nodeRunStopEntrySchema> &
        Pick<PhpTestStopEntry, 'dataSet'>)
    | z.infer<typeof nodeRunOutputEntrySchema>,
): LeanRunEvent {
  const head = {
    sequence: entry.sequence,
    type: entry.type,
    elapsedMs: entry.elapsedMs,
  }
  if (entry.type === 'output')
    return { ...head, channel: entry.channel, text: entry.text }
  return {
    ...head,
    declaredStopIndex: entry.declaredStopIndex,
    hit: entry.hit,
    path: entry.source.path,
    line: entry.source.line,
    sourceHash: entry.source.hash,
    facts: maskSavedFacts(entry.facts),
    unavailable: entry.unavailable,
    ...(entry.dataSet === undefined ? {} : { dataSet: entry.dataSet }),
  }
}

/**
 * Reduces one entry of a journal an `end` closes (a script's or a Rust test's) to its lean, citable form: a stop or an output as {@link leanEvidenceEvent} gives it, the end whole; any other entry (a source, an output cut, a script's library entries, a Rust `target`) is storage-only.
 * Called by {@link readScriptHistoryResource} and {@link readRustTestHistoryResource} as their profile's `lean`.
 * @param entry - A journal entry whose output was masked again.
 * @returns The lean event, or `undefined` for a storage-only entry.
 * @example leanEndClosedRunEvent(endEntry) // => { sequence: 6, type: 'end', elapsedMs: 900, kind: 'exited', verdict, stopsReached: [0], stopsNotReached: [] }
 */
export function leanEndClosedRunEvent(
  entry:
    | NodeScriptHistoryEntry
    | RustTestHistoryEntry
    | RustBinHistoryEntry
    | SwiftTestHistoryEntry
    | BashScriptHistoryEntry
    | PhpTestHistoryEntry,
): LeanRunEvent | undefined {
  switch (entry.type) {
    case 'stop':
    case 'output':
      return leanEvidenceEvent(entry)
    case 'end': {
      const { type, sequence, elapsedMs, ...end } = entry
      return { sequence, type, elapsedMs, ...end }
    }
    default:
      return undefined
  }
}

/** What differs between the server's and the script's history resource: how a saved entry is masked, reduced to its lean form and restored, what other entries tell about it, how the header is masked and how the verdicts are stated. */
export type NodeRunResourceProfile<Types extends HistoryTypes> = {
  /** Masks the output (and, for a server, the request path and redirect) a history saved before the shape rules kept. */
  mask(entries: readonly Types['Entry'][]): Types['Entry'][]
  /** Reduces a masked entry to its lean, citable form, or to nothing for a storage-only entry. */
  lean(entry: Types['Entry']): LeanRunEvent | undefined
  /** Gives what another entry of the journal tells about this one, for its lean form and its detail; a profile whose entries stand alone has none. */
  toldElsewhere?(
    entry: Types['Entry'],
    entries: readonly Types['Entry'][],
  ): Readonly<Record<string, unknown>>
  /** Restores every stop's whole snapshot and masks the entries again. */
  rehydrate(entries: readonly Types['Entry'][]): Types['Entry'][]
  /** Masks the header again where it declares anything secret-shaped. */
  maskHeader(header: Types['Header']): Types['Header']
}

/**
 * The page a node run history's events list reads: every page of one read is pinned to the prefix that existed at its first page, so a history still recording reads consistently; the first read pins the last sequence it sees and returns `through` in its `nextUri`.
 * @param baseUri - `codebook://node-history/<id>`.
 * @param entries - The journal's entries as stored; the pinned prefix is masked again before it is served, so a history saved before the shape rules serves no Cookie line, Authorization value or `?code=` URL in its output, request path or stops.
 * @param through - The pinned last sequence, or `undefined` for a first read, which pins the journal's current end.
 * @param page - The returned page cursor, `pages/<hash>/<offset>`, absent for the first page.
 * @returns One page of the lean list of events with sequence up to `through`.
 * @param profile - How the profile masks and reduces its entries.
 * @example readEventsPage('codebook://node-history/a_b', history.entries, undefined, undefined)
 */
function readEventsPage<Types extends HistoryTypes>(
  baseUri: string,
  entries: readonly Types['Entry'][],
  through: number | undefined,
  page: string | undefined,
  profile: NodeRunResourceProfile<Types>,
  pageJson: HistoryJsonPager,
): ResourceContent {
  // A pin past the journal's end (or beyond the safe integers) is the journal's own end: the pin never names what does not exist.
  const end = entries.at(-1)?.sequence ?? 0
  const last = Math.min(through ?? end, end)
  // The mask reads the pinned prefix as one stream, so every page of one read sees the same texts however far the journal has grown.
  const events = profile
    .mask(entries.filter((entry) => entry.sequence <= last))
    .flatMap((entry, _index, pinned) => {
      const event = profile.lean(entry)
      return event
        ? [{ ...event, ...profile.toldElsewhere?.(entry, pinned) }]
        : []
    })
  return pageJson(`${baseUri}/events/through/${last}`, events, page)
}

/** The three verdicts and their capped lists as the history resource and the run resource state them, for a server, a script or a rust-test history. */
export function nodeRunVerdicts(
  profile:
    | typeof NODE_SERVER_PROFILE
    | typeof NODE_SCRIPT_PROFILE
    | typeof RUST_TEST_PROFILE
    | typeof RUST_BIN_PROFILE
    | typeof SWIFT_TEST_PROFILE
    | typeof BASH_SCRIPT_PROFILE
    | typeof PHP_TEST_PROFILE,
  summary:
    | Pick<
        NodeServerHistorySummary,
        | 'captureComplete'
        | 'captureMissing'
        | 'captureMissingCount'
        | 'learningCoverage'
        | 'learningMissing'
        | 'learningMissingCount'
        | 'materialRevision'
      >
    | NodeScriptHistorySummary
    | RustTestHistorySummary
    | RustBinHistorySummary
    | SwiftTestHistorySummary
    | BashScriptHistorySummary
    | PhpTestHistorySummary
    | undefined,
  sealed: boolean,
) {
  return {
    profile,
    // Saved: the history is sealed. Capture complete: no partial reason. Learning complete: the material cites the request, a hit of every reached stop and the terminal entry.
    saved: sealed,
    captureComplete: summary?.captureComplete ?? false,
    captureMissing: summary?.captureMissing ?? [],
    captureMissingCount: summary?.captureMissingCount ?? 0,
    learningCoverage: summary?.learningCoverage ?? 'none',
    learningMissing: summary?.learningMissing ?? [],
    learningMissingCount: summary?.learningMissingCount ?? 0,
    materialRevision: summary?.materialRevision ?? 0,
  }
}

/**
 * Answers one entry's detail page: a stop by its facts and names, or by its whole restored snapshot at the address its first answer gives ({@link readStopDetail}), or another entry in full; output, request path and redirect location are masked again ({@link maskSavedServerEntries}) so a history saved before the shape rules serves no credential in them.
 * Called by {@link readNodeRunHistoryResource} for `events/<sequence>` and `events/<sequence>/debugger-snapshot`; only the restoration of the entries is turned into the coded answer, so another failure keeps its own cause.
 * @param baseUri - The history's resource address.
 * @param studyId - The history's study id.
 * @param entries - The verified journal entries.
 * @param sequence - The entry asked for.
 * @param wantsSnapshot - Whether the address of the stop's whole debugger state was read.
 * @param page - The page cursor, when the content spans pages.
 * @returns The entry's first or requested page.
 * @throws `EVIDENCE_UNAVAILABLE` when a stop cannot be restored; `NOT_FOUND` when no entry has the sequence, or the entry has no debugger snapshot.
 * @param profile - How the profile restores its entries.
 * @example readEntryDetail('codebook://node-history/a_b', 'a_b', entries, 4, false, undefined)
 */
function readEntryDetail<Types extends HistoryTypes>(
  baseUri: string,
  studyId: StudyId,
  entries: readonly Types['Entry'][],
  sequence: number,
  wantsSnapshot: boolean,
  page: string | undefined,
  profile: NodeRunResourceProfile<Types>,
  pageJson: HistoryJsonPager,
): ResourceContent {
  let entry: Types['Entry'] | undefined
  try {
    // The stored stop keeps its top frame's source by hash; the detail restores the whole snapshot.
    entry = profile
      .rehydrate(entries)
      .find((candidate) => candidate.sequence === sequence)
  } catch (error) {
    // Only a stop that cannot be restored answers a coded error, never a raw schema dump.
    throw answerUnreadableHistoryEntry(error, studyId, baseUri)
  }
  if (!entry)
    throw new StudyError(
      'NOT_FOUND',
      `The history ${studyId} has no entry with sequence ${sequence}. Read ${baseUri}/events for the sequences it holds.`,
    )
  return readStopDetail(
    pageJson,
    { ...entry, ...profile.toldElsewhere?.(entry, entries) },
    `${baseUri}/events/${sequence}`,
    wantsSnapshot,
    page,
  )
}

/**
 * Answers a `codebook://node-history/<id>` resource for a node run history (server or script): the history with its three verdicts, the lean events list, one entry's detail, or the learning material.
 * Called by {@link readServerHistoryResource} and {@link readScriptHistoryResource} for an id the history repository resolves to their profile.
 * @param store - The workspace's store of the profile.
 * @param studyId - The history's study id.
 * @param suffix - What follows the id in the URI: `events`, `events/through/<n>` with an optional `/pages/…`, `events/<sequence>` with an optional `/debugger-snapshot` and `/pages/…`, `learning-material`, a `pages/…` cursor, or nothing.
 * @param profile - How the profile masks, reduces and restores its entries.
 * @param verdicts - States the profile's verdicts from the store's summary and whether the history is sealed.
 * @returns The resource's first or requested page.
 * @throws `NOT_FOUND` for an id without a history folder or an entry the history does not hold; `INVALID_REFERENCE` for a page cursor the content does not match.
 * @example await readNodeRunHistoryResource(store, studyId, 'events/4', profile, verdicts)
 */
export async function readNodeRunHistoryResource<
  Types extends HistoryTypes & {
    Seal: HistorySealBase & { capture: string }
    Summary: Parameters<typeof nodeRunVerdicts>[1]
  },
>(
  store: NodeHistoryStore<Types>,
  studyId: StudyId,
  suffix: string | undefined,
  profile: NodeRunResourceProfile<Types>,
  verdicts: (
    summary: Types['Summary'] | undefined,
    sealed: boolean,
  ) => Record<string, unknown>,
  service?: StudyService,
): Promise<ResourceContent> {
  // Capture the learner-secret snapshot before disk I/O so `maskedEpoch` covers the entire build and pagination cannot split a secret across pages.
  const pageJson = createHistoryJsonPager(service)
  const baseUri = `codebook://node-history/${studyId}`
  const history = await withKnownNodeHistory(store, studyId, () =>
    store.read(studyId),
  )
  const events =
    /^events(?:\/through\/(\d+))?(\/pages\/[a-f0-9]{64}\/\d+)?$/.exec(
      suffix ?? '',
    )
  if (events)
    return readEventsPage(
      baseUri,
      history.entries,
      events[1] === undefined ? undefined : Number(events[1]),
      events[2]?.slice(1),
      profile,
      pageJson,
    )
  const detail =
    /^events\/(\d+)(\/debugger-snapshot)?(\/pages\/[a-f0-9]{64}\/\d+)?$/.exec(
      suffix ?? '',
    )
  if (detail) {
    return readEntryDetail(
      baseUri,
      studyId,
      history.entries,
      Number(detail[1]),
      detail[2] !== undefined,
      detail[3]?.slice(1),
      profile,
      pageJson,
    )
  }
  return readHistoryResourceTail({
    store,
    studyId,
    history: { ...history, header: profile.maskHeader(history.header) },
    suffix,
    verdicts: (summary) => verdicts(summary, history.seal !== undefined),
    citations: (eventsUri) =>
      citationsOfHistory(
        history.entries,
        store.citableEventsOf(history),
        eventsUri,
      ),
    pageJson,
  })
}

/**
 * Says how the resources of a run closed by one `end` are read: output masked again, long texts left out of the list, and each stop's source put back for its detail.
 * Called by {@link readSwiftTestHistoryResource}, {@link readBashScriptHistoryResource} and {@link readPhpTestHistoryResource}.
 * @param mask - The masking of saved output for the profile's entries ({@link maskSavedOutputEntries}).
 * @returns The rules for {@link readNodeRunHistoryResource}.
 * @example endClosedReading<BashScriptHistoryTypes>(maskSavedOutputEntries)
 */
export function endClosedReading<
  Types extends HistoryTypes & {
    Entry: SwiftTestHistoryEntry | BashScriptHistoryEntry | PhpTestHistoryEntry
  },
>(
  mask: (entries: readonly Types['Entry'][]) => Types['Entry'][],
): NodeRunResourceProfile<Types> {
  return {
    mask,
    lean: leanEndClosedRunEvent,
    rehydrate: (entries) => rehydrateMaskedEntries(mask(entries)),
    maskHeader: (header) => header,
  }
}
