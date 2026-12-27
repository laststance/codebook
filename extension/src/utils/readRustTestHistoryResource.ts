import { RUST_TEST_PROFILE } from '../constants'
import type { StudyId } from '../domainTypes'
import type { NodeHistoryStore } from '../nodeTestHistoryStore'
import type { ResourceContent } from '../resources'
import type { RustTestHistoryTypes } from '../rustTestHistoryTypes'
import type { StudyService } from '../service'

import { maskSavedOutputEntries } from './maskSavedOutputEntries'
import {
  leanEndClosedRunEvent,
  nodeRunVerdicts,
  readNodeRunHistoryResource,
  type NodeRunResourceProfile,
} from './readNodeRunHistoryResource'
import { rehydrateMaskedEntries } from './rehydrateServerStopSnapshot'

/** How a rust-test history is masked, reduced and restored for its resource. */
const RUST_TEST_RESOURCE_PROFILE: NodeRunResourceProfile<RustTestHistoryTypes> =
  {
    mask: maskSavedOutputEntries,
    // `target`, `source` and `output-truncated` are storage-only; a stop, an output and the end are citable.
    lean: leanEndClosedRunEvent,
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
  studyId: StudyId,
  suffix: string | undefined,
  service?: StudyService,
): Promise<ResourceContent> {
  return readNodeRunHistoryResource(
    store,
    studyId,
    suffix,
    RUST_TEST_RESOURCE_PROFILE,
    (summary, sealed) => nodeRunVerdicts(RUST_TEST_PROFILE, summary, sealed),
    service,
  )
}
