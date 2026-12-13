import { RUST_TEST_PROFILE } from '../constants'
import type { NodeHistoryStore } from '../nodeTestHistoryStore'
import type { ResourceContent } from '../resources'
import type { RustTestHistoryEntry } from '../rustTestHistorySchemas'
import type { RustTestHistoryTypes } from '../rustTestHistoryTypes'

import { maskSavedOutputEntries } from './maskSavedOutputEntries'
import {
  leanEvidenceEvent,
  nodeRunVerdicts,
  readNodeRunHistoryResource,
  type LeanRunEvent,
  type NodeRunResourceProfile,
} from './readNodeRunHistoryResource'
import { rehydrateMaskedEntries } from './rehydrateServerStopSnapshot'

/**
 * Reduces one rust-test journal entry to its lean, citable form, or to nothing for an entry no learning step may cite (`target`, `source` and `output-truncated`).
 * @param entry - A rust-test journal entry whose output was masked again.
 * @returns The lean event, or `undefined` for a storage-only entry.
 * @example leanRustTestEvent(endEntry) // => { sequence: 6, type: 'end', elapsedMs: 900, kind: 'exited', verdict, stopsReached: [0], stopsNotReached: [] }
 */
function leanRustTestEvent(
  entry: RustTestHistoryEntry,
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

/** How a rust-test history is masked, reduced and restored for its resource. */
const RUST_TEST_RESOURCE_PROFILE: NodeRunResourceProfile<RustTestHistoryTypes> =
  {
    mask: maskSavedOutputEntries,
    lean: leanRustTestEvent,
    rehydrate: (entries) =>
      rehydrateMaskedEntries(maskSavedOutputEntries(entries)),
    // The header's question and paths were hidden and masked before they were written; nothing else in it is free text.
    maskHeader: (header) => header,
  }

/**
 * Answers a `codebook://node-history/<id>` resource for a rust-test history: the history with its three verdicts, the lean events list, one entry's detail, or the learning material.
 * Called by {@link readResource} for an id the history repository resolves to the rust-test profile.
 * @param store - The workspace's rust-test history store.
 * @param studyId - The history's study id.
 * @param suffix - What follows the id in the URI: `events`, `events/through/<n>`, `events/<sequence>`, `learning-material`, a `pages/…` cursor, or nothing.
 * @returns The resource's first or requested page.
 * @throws `NOT_FOUND` for an id without a history folder or an entry the history does not hold; `INVALID_REFERENCE` for a page cursor the content does not match.
 * @example await readRustTestHistoryResource(store, studyId, 'events')
 */
export function readRustTestHistoryResource(
  store: NodeHistoryStore<RustTestHistoryTypes>,
  studyId: string,
  suffix: string | undefined,
): Promise<ResourceContent> {
  return readNodeRunHistoryResource(
    store,
    studyId,
    suffix,
    RUST_TEST_RESOURCE_PROFILE,
    (summary, sealed) => nodeRunVerdicts(RUST_TEST_PROFILE, summary, sealed),
  )
}
