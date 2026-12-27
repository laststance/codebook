import { RUST_BIN_PROFILE } from '../constants'
import type { StudyId } from '../domainTypes'
import type { NodeHistoryStore } from '../nodeTestHistoryStore'
import type { ResourceContent } from '../resources'
import type { RustBinHistoryTypes } from '../rustBinHistoryTypes'
import type { StudyService } from '../service'

import { maskSavedOutputEntries } from './maskSavedOutputEntries'
import {
  leanEndClosedRunEvent,
  nodeRunVerdicts,
  readNodeRunHistoryResource,
  type NodeRunResourceProfile,
} from './readNodeRunHistoryResource'
import { rehydrateMaskedEntries } from './rehydrateServerStopSnapshot'

const RUST_BIN_RESOURCE_PROFILE: NodeRunResourceProfile<RustBinHistoryTypes> = {
  mask: maskSavedOutputEntries,
  lean: leanEndClosedRunEvent,
  rehydrate: (entries) =>
    rehydrateMaskedEntries(maskSavedOutputEntries(entries)),
  maskHeader: (header) => header,
}

/**
 * Serves `codebook://node-history/<studyId>` resources for a `rust-bin` history: overview with verdicts, lean events, single-entry detail with rehydrated snapshot, or learning material.
 * Called by `readResource` when `NodeHistoryRepository.resolve` resolves a study id to `rust-bin`.
 *
 * @param store - Workspace `rust-bin` history store.
 * @param studyId - History study id.
 * @param suffix - Optional subpath (`events`, `events/<seq>`, `learning-material`, or page cursor).
 * @returns Requested JSON resource page.
 * @example await readRustBinHistoryResource(store, studyId, 'events')
 */
export function readRustBinHistoryResource(
  store: NodeHistoryStore<RustBinHistoryTypes>,
  studyId: StudyId,
  suffix: string | undefined,
  service?: StudyService,
): Promise<ResourceContent> {
  return readNodeRunHistoryResource(
    store,
    studyId,
    suffix,
    RUST_BIN_RESOURCE_PROFILE,
    (summary, sealed) => nodeRunVerdicts(RUST_BIN_PROFILE, summary, sealed),
    service,
  )
}
