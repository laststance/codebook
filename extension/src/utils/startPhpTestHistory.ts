import type { NodeHistoryRepository } from '../nodeHistoryRepository'
import {
  type PhpTestHistoryBegun,
  PhpTestHistoryRecorder,
} from '../phpTestHistoryRecorder'
import type { PhpRunMask } from '../phpTestRuntimeTypes'

import {
  buildPhpTestHistoryHeader,
  type PhpTestHistoryHeaderInput,
} from './buildPhpTestHistoryHeader'
import { buildRustHistoryBeginOptions } from './rustHistoryShared'

/** What the service gives the start of a history: the run, the options every confirmed run's history shares, and the run's one mask. */
type StartPhpTestHistoryInput = Omit<
  Parameters<typeof buildRustHistoryBeginOptions>[1],
  'run' | 'hideRoots' | 'hidePathRoots'
> & {
  repository: NodeHistoryRepository | undefined
  /** The mask the run made of its settings; it can still grow, and is asked at each text. */
  mask: PhpRunMask
  run: Omit<
    PhpTestHistoryHeaderInput,
    'workspaceKey' | 'repositoryRevision' | 'hideRoots'
  >
}

/**
 * Starts the history of a `php-test` run once the learner confirmed it; it never throws and never holds the run longer than its bound.
 *
 * Why it takes the mask: values, output, errors and history hide the same texts, so the history builds no list of secrets of its own.
 * Called by `StudyService` out of the run's `onConfirmed`.
 * @param input - The repository of histories, the run and its mask.
 * @returns The recorder, or why the run is not recorded.
 * @example const begun = await startPhpTestHistory({ ...input, mask })
 */
export async function startPhpTestHistory({
  repository,
  mask,
  ...input
}: StartPhpTestHistoryInput): Promise<PhpTestHistoryBegun> {
  const store = repository?.phpTestHistories
  if (!store)
    return { unavailable: 'learning storage is unavailable in this editor.' }
  return PhpTestHistoryRecorder.begin(
    buildRustHistoryBeginOptions(
      store,
      {
        ...input,
        hideRoots: (text) => mask.hide(text),
        hidePathRoots: (text) => mask.hidePath(text),
      },
      buildPhpTestHistoryHeader,
    ),
  )
}
