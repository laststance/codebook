import type { NodeHistoryRepository } from '../nodeHistoryRepository'
import {
  type SwiftTestHistoryBegun,
  SwiftTestHistoryRecorder,
} from '../swiftTestHistoryRecorder'

import {
  buildSwiftTestHistoryHeader,
  type SwiftTestHistoryHeaderInput,
} from './buildSwiftTestHistoryHeader'
import { buildRustHistoryBeginOptions } from './rustHistoryShared'

/** What the service gives the start of a history: the run, and the options every `codebook-lldb` history shares. */
type StartSwiftTestHistoryInput = Omit<
  Parameters<typeof buildRustHistoryBeginOptions>[1],
  'run' | 'hidePathRoots'
> & {
  repository: NodeHistoryRepository | undefined
  run: Omit<
    SwiftTestHistoryHeaderInput,
    'workspaceKey' | 'repositoryRevision' | 'hideRoots'
  >
}

/**
 * Starts the history of a `swift-test` run once the learner confirmed it; it never throws and never holds the run longer than its bound.
 * Called by `StudyService`.
 * @param input - The repository of histories, the run and its private-folder hider.
 * @returns The recorder, or why the run is not recorded.
 * @example const begun = await startSwiftTestHistory(input)
 */
export async function startSwiftTestHistory(
  input: StartSwiftTestHistoryInput,
): Promise<SwiftTestHistoryBegun> {
  const store = input.repository?.swiftTestHistories
  if (!store)
    return { unavailable: 'learning storage is unavailable in this editor.' }
  return SwiftTestHistoryRecorder.begin(
    buildRustHistoryBeginOptions(store, input, buildSwiftTestHistoryHeader),
  )
}
