import {
  type BashScriptHistoryBegun,
  BashScriptHistoryRecorder,
} from '../bashScriptHistoryRecorder'
import type { NodeHistoryRepository } from '../nodeHistoryRepository'

import {
  buildBashScriptHistoryHeader,
  type BashScriptHistoryHeaderInput,
} from './buildBashScriptHistoryHeader'
import { createCliArgSanitizer } from './maskRustBinArgValues'
import { buildRustHistoryBeginOptions } from './rustHistoryShared'

/** What the service gives the start of a history: the run, and the options every confirmed run's history shares. */
type StartBashScriptHistoryInput = Omit<
  Parameters<typeof buildRustHistoryBeginOptions>[1],
  'run' | 'hidePathRoots'
> & {
  repository: NodeHistoryRepository | undefined
  run: Omit<
    BashScriptHistoryHeaderInput,
    'workspaceKey' | 'repositoryRevision' | 'hideRoots'
  >
}

/**
 * Starts the history of a `bash-script` run once the learner confirmed it; it never throws and never holds the run longer than its bound.
 * Called by `StudyService`.
 * @param input - The repository of histories, the run and its private-folder hider.
 * @returns The recorder, or why the run is not recorded.
 * @example const begun = await startBashScriptHistory(input)
 */
export async function startBashScriptHistory(
  input: StartBashScriptHistoryInput,
): Promise<BashScriptHistoryBegun> {
  const store = input.repository?.bashScriptHistories
  if (!store)
    return { unavailable: 'learning storage is unavailable in this editor.' }
  return BashScriptHistoryRecorder.begin(
    buildRustHistoryBeginOptions(
      store,
      {
        ...input,
        hideRoots: createCliArgSanitizer(
          input.hideRoots,
          input.run.configuration.args,
        ),
        hidePathRoots: input.hideRoots,
      },
      buildBashScriptHistoryHeader,
    ),
  )
}
