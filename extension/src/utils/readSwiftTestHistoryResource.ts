import { SWIFT_TEST_PROFILE } from '../constants'
import type { StudyId } from '../domainTypes'
import type { NodeHistoryStore } from '../nodeTestHistoryStore'
import type { ResourceContent } from '../resources'
import type { StudyService } from '../service'
import type { SwiftTestHistoryTypes } from '../swiftTestHistoryTypes'

import { maskSavedOutputEntries } from './maskSavedOutputEntries'
import {
  endClosedReading,
  nodeRunVerdicts,
  readNodeRunHistoryResource,
} from './readNodeRunHistoryResource'

/**
 * Serves the `codebook://node-history/<studyId>` resources of a `swift-test` history: the overview, its events, one event with its debugger state, and the learning material.
 * Called by `readResource`.
 * @param store - The workspace's `swift-test` histories.
 * @param studyId - The history.
 * @param suffix - What follows the id in the URI.
 * @param service - The window's service, for the state of a run it still holds.
 * @returns The requested page.
 * @example await readSwiftTestHistoryResource(store, studyId, 'events')
 */
export function readSwiftTestHistoryResource(
  store: NodeHistoryStore<SwiftTestHistoryTypes>,
  studyId: StudyId,
  suffix: string | undefined,
  service?: StudyService,
): Promise<ResourceContent> {
  return readNodeRunHistoryResource(
    store,
    studyId,
    suffix,
    endClosedReading<SwiftTestHistoryTypes>(maskSavedOutputEntries),
    (summary, sealed) => nodeRunVerdicts(SWIFT_TEST_PROFILE, summary, sealed),
    service,
  )
}
