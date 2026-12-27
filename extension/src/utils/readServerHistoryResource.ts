import { NODE_SERVER_PROFILE } from '../constants'
import type { StudyId } from '../domainTypes'
import type {
  NodeServerHistoryEntry,
  NodeServerStopHold,
} from '../nodeServerHistorySchemas'
import type { NodeServerHistoryTypes } from '../nodeServerHistoryTypes'
import type { NodeHistoryStore } from '../nodeTestHistoryStore'
import type { ResourceContent } from '../resources'
import type { StudyService } from '../service'

import { isResponseStillOpen } from './isResponseStillOpen'
import { maskSavedServerEntries } from './maskSavedServerEntries'
import { maskSavedServerHeader } from './maskSavedServerHeader'
import {
  leanEvidenceEvent,
  nodeRunVerdicts,
  readNodeRunHistoryResource,
  type LeanRunEvent,
  type NodeRunResourceProfile,
} from './readNodeRunHistoryResource'
import { rehydrateNodeServerEntries } from './rehydrateServerStopSnapshot'

/** The request an entry names, in a history that names them. */
function requestNumberField(entry: { requestNumber?: number }): {
  requestNumber?: number
} {
  return entry.requestNumber === undefined
    ? {}
    : { requestNumber: entry.requestNumber }
}

/** How long stops held the server while the request was out, in a history that tells it. */
function heldField({ heldMs }: { heldMs?: number }): { heldMs?: number } {
  return heldMs === undefined ? {} : { heldMs }
}

/** What a request took from earlier answers, in a history that says so. */
function carriedFields({
  carried,
  carriedValues,
}: Extract<NodeServerHistoryEntry, { type: 'request' }>): Pick<
  Extract<NodeServerHistoryEntry, { type: 'request' }>,
  'carried' | 'carriedValues'
> {
  return {
    ...(carried ? { carried } : {}),
    ...(carriedValues ? { carriedValues } : {}),
  }
}

/** A response in its lean form; a stream reads as one in every saved format. */
function leanResponse(
  entry: Extract<NodeServerHistoryEntry, { type: 'response' }>,
): LeanRunEvent {
  return {
    sequence: entry.sequence,
    type: entry.type,
    elapsedMs: entry.elapsedMs,
    ...requestNumberField(entry),
    status: entry.status,
    contentType: entry.contentType,
    ...(entry.headers ? { headers: entry.headers } : {}),
    bodyBytes: entry.bodyBytes,
    readCut: entry.readCut,
    ...(isResponseStillOpen(entry) ? { stillOpen: true } : {}),
    ...heldField(entry),
  }
}

/** A stop in its lean form, with the request it belongs to or the ones that were out. */
function leanStop(
  entry: Extract<NodeServerHistoryEntry, { type: 'stop' }>,
): LeanRunEvent {
  return {
    ...leanEvidenceEvent(entry),
    ...(entry.attribution ? { attribution: entry.attribution } : {}),
    ...requestNumberField(entry),
    ...(entry.openRequests ? { openRequests: entry.openRequests } : {}),
  }
}

/**
 * Gives how long a stop held the server and what ended that, which the journal keeps in an entry of its own behind the stop.
 *
 * Why it exists: a chat that explains a saved run has to know that the server did not wait at a stop, and the learner's replay says so too. Called by {@link readNodeRunHistoryResource} for each event of the list and for an entry's detail.
 * @param entry - A journal entry.
 * @param entries - The entries read with it: a list pinned before the hold ended does not tell it.
 * @returns The two fields for a stop whose hold is told; nothing for any other entry, and for a history that tells none.
 * @example holdOf(stop, entries) // => { heldMs: 130, until: 'went-on' }
 */
function holdOf(
  entry: NodeServerHistoryEntry,
  entries: readonly NodeServerHistoryEntry[],
): Partial<Omit<NodeServerStopHold, 'generation'>> {
  if (entry.type !== 'stop') return {}
  const hold = entries.find(
    (candidate) =>
      candidate.type === 'stop-held' &&
      candidate.generation === entry.generation,
  )
  return hold?.type === 'stop-held'
    ? { heldMs: hold.heldMs, until: hold.until }
    : {}
}

/**
 * Reduces one journal entry to its lean, citable form, or to nothing for an entry no learning step may cite (`source`, `end`, the send marks, `stop-held` and `output-truncated`).
 * Called by {@link readServerHistoryResource} for the events list; the whole entry, snapshot and body included, is {@link readServerHistoryResource}'s per-entry detail. A stop's facts are masked again by {@link maskSavedFacts}, so a history saved before the shape rules serves no Cookie, Authorization or secret URL query value.
 * @param entry - A server journal entry whose output, request path and location were masked again ({@link maskSavedServerEntries}).
 * @returns The lean event, or `undefined` for a storage-only entry.
 * @example leanServerEvent(stopEntry) // => { sequence: 4, type: 'stop', elapsedMs: 60, declaredStopIndex: 0, hit: 1, path: 'src/handler.ts', line: 2, sourceHash: '…', facts: { 'value:id': '7' } }
 */
function leanServerEvent(
  entry: NodeServerHistoryEntry,
): LeanRunEvent | undefined {
  switch (entry.type) {
    case 'request':
      return {
        sequence: entry.sequence,
        type: entry.type,
        elapsedMs: entry.elapsedMs,
        attempt: entry.attempt,
        ...requestNumberField(entry),
        method: entry.method,
        path: entry.path,
        ...carriedFields(entry),
        bodyBytes: entry.bodyBytes,
      }
    case 'response':
      return leanResponse(entry)
    case 'sign-in':
      return {
        sequence: entry.sequence,
        type: entry.type,
        elapsedMs: entry.elapsedMs,
        path: entry.path,
        status: entry.status,
        outcome: entry.outcome,
        // A signed-in exchange has no failure code.
        ...(entry.code === undefined ? {} : { code: entry.code }),
        durationMs: entry.durationMs,
      }
    case 'request-failed':
      return {
        sequence: entry.sequence,
        type: entry.type,
        elapsedMs: entry.elapsedMs,
        ...requestNumberField(entry),
        code: entry.code,
        message: entry.message,
        ...heldField(entry),
      }
    case 'stop':
      return leanStop(entry)
    case 'output':
      return leanEvidenceEvent(entry)
    default:
      return undefined
  }
}

/** How a server history is masked, reduced and restored for its resource. */
const SERVER_RESOURCE_PROFILE: NodeRunResourceProfile<NodeServerHistoryTypes> =
  {
    mask: maskSavedServerEntries,
    lean: leanServerEvent,
    toldElsewhere: holdOf,
    rehydrate: (entries) => rehydrateNodeServerEntries(entries),
    // The header is masked again too: a history saved before `code` was masked kept the callback code in its declared request path.
    maskHeader: maskSavedServerHeader,
  }

/**
 * Answers a `codebook://node-history/<id>` resource for a server history: the history with its three verdicts (its header masked again, {@link maskSavedServerHeader}), the lean events list, one entry's detail, or the learning material.
 * Called by {@link readResource} for an id the history repository resolves to the node-server profile.
 * @param store - The workspace's server history store.
 * @param studyId - The history's study id.
 * @param suffix - What follows the id in the URI: `events`, `events/through/<n>` with an optional `/pages/…`, `events/<sequence>` with an optional `/pages/…`, `learning-material`, a `pages/…` cursor, or nothing.
 * @returns The resource's first or requested page.
 * @throws `NOT_FOUND` for an id without a history folder or an entry the history does not hold; `INVALID_REFERENCE` for a page cursor the content does not match.
 * @example await readServerHistoryResource(store, studyId, 'events/4')
 */
export function readServerHistoryResource(
  store: NodeHistoryStore<NodeServerHistoryTypes>,
  studyId: StudyId,
  suffix: string | undefined,
  service?: StudyService,
): Promise<ResourceContent> {
  return readNodeRunHistoryResource(
    store,
    studyId,
    suffix,
    SERVER_RESOURCE_PROFILE,
    (summary, sealed) => nodeRunVerdicts(NODE_SERVER_PROFILE, summary, sealed),
    service,
  )
}
