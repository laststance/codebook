import type { BashScriptHistoryTypes } from '../bashScriptHistoryTypes'
import { BASH_SCRIPT_PROFILE } from '../constants'
import type { StudyId } from '../domainTypes'
import type { NodeHistoryStore } from '../nodeTestHistoryStore'
import type { ResourceContent } from '../resources'
import type { StudyService } from '../service'

import { maskSavedOutputEntries } from './maskSavedOutputEntries'
import {
  endClosedReading,
  nodeRunVerdicts,
  readNodeRunHistoryResource,
} from './readNodeRunHistoryResource'

/**
 * Serves the `codebook://node-history/<studyId>` resources of a `bash-script` history: the overview, its events, one event with its debugger state, and the learning material.
 * Called by `readResource`.
 * @param store - The workspace's `bash-script` histories.
 * @param studyId - The history.
 * @param suffix - What follows the id in the URI.
 * @param service - The window's service, for the state of a run it still holds.
 * @returns The requested page.
 * @example await readBashScriptHistoryResource(store, studyId, 'events')
 */
export function readBashScriptHistoryResource(
  store: NodeHistoryStore<BashScriptHistoryTypes>,
  studyId: StudyId,
  suffix: string | undefined,
  service?: StudyService,
): Promise<ResourceContent> {
  return readNodeRunHistoryResource(
    store,
    studyId,
    suffix,
    endClosedReading<BashScriptHistoryTypes>(maskSavedOutputEntries),
    (summary, sealed) => nodeRunVerdicts(BASH_SCRIPT_PROFILE, summary, sealed),
    service,
  )
}
