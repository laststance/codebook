import { NODE_SCRIPT_PROFILE } from '../constants'
import type { StudyId } from '../domainTypes'
import type { NodeScriptHistoryTypes } from '../nodeScriptHistoryTypes'
import type { NodeHistoryStore } from '../nodeTestHistoryStore'
import type { ResourceContent } from '../resources'
import type { StudyService } from '../service'

import { maskSavedOutputEntries } from './maskSavedOutputEntries'
import {
  leanEndClosedRunEvent,
  nodeRunVerdicts,
  readNodeRunHistoryResource,
  type NodeRunResourceProfile,
} from './readNodeRunHistoryResource'
import { rehydrateMaskedEntries } from './rehydrateServerStopSnapshot'

/** How a script history is masked, reduced and restored for its resource. */
const SCRIPT_RESOURCE_PROFILE: NodeRunResourceProfile<NodeScriptHistoryTypes> =
  {
    mask: maskSavedOutputEntries,
    lean: leanEndClosedRunEvent,
    rehydrate: (entries) =>
      rehydrateMaskedEntries(maskSavedOutputEntries(entries)),
    // A script header declares paths and a loader only, nothing a mask would change.
    maskHeader: (header) => header,
  }

/**
 * Answers a `codebook://node-history/<id>` resource for a script history: the history with its three verdicts, the lean events list, one entry's detail, or the learning material.
 * Called by {@link readResource} for an id the history repository resolves to the node-script profile.
 * @param store - The workspace's script history store.
 * @param studyId - The history's study id.
 * @param suffix - What follows the id in the URI: `events`, `events/through/<n>`, `events/<sequence>`, `learning-material`, a `pages/…` cursor, or nothing.
 * @returns The resource's first or requested page.
 * @throws `NOT_FOUND` for an id without a history folder or an entry the history does not hold; `INVALID_REFERENCE` for a page cursor the content does not match.
 * @example await readScriptHistoryResource(store, studyId, 'events')
 */
export function readScriptHistoryResource(
  store: NodeHistoryStore<NodeScriptHistoryTypes>,
  studyId: StudyId,
  suffix: string | undefined,
  service?: StudyService,
): Promise<ResourceContent> {
  return readNodeRunHistoryResource(
    store,
    studyId,
    suffix,
    SCRIPT_RESOURCE_PROFILE,
    (summary, sealed) => nodeRunVerdicts(NODE_SCRIPT_PROFILE, summary, sealed),
    service,
  )
}
