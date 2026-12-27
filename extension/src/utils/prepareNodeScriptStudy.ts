import {
  publicNodeScriptConfigurationHash,
  type NodeScriptConfiguration,
} from '../nodeScriptConfigSchemas'
import type { RepositoryBookStore } from '../repositoryBook'

import {
  prepareNodeServerStudy,
  type StudyPreparationControl,
} from './prepareNodeServerStudy'

/**
 * Pins a node-script run's declared stops to the exact retained article revision before anything is spawned, so a stop whose citation or file changed is refused while nothing runs.
 * Called by {@link StudyService} as the first asynchronous step of a node-script preparation, after the workspace trust check; it shares {@link prepareNodeServerStudy}'s pinning, names the run a script in its refusals, and computes `configurationHash` without raw CLI `args` ({@link publicNodeScriptConfigurationHash}).
 * @param configuration - The strictly parsed node-script configuration.
 * @param books - The workspace's retained articles.
 * @param control - Shared cancellation and preparation deadline.
 * @param now - The clock the deadline is compared with.
 * @returns The configuration, its privacy-preserving SHA-256, and the article node's descriptor with the cited sources at their retained revision.
 * @throws What {@link prepareNodeServerStudy} throws.
 * @example
 * const { descriptor } = await prepareNodeScriptStudy(configuration, books, { signal, deadlineAt })
 */
export async function prepareNodeScriptStudy(
  configuration: NodeScriptConfiguration,
  books: RepositoryBookStore,
  control: StudyPreparationControl,
  now = Date.now,
) {
  const prepared = await prepareNodeServerStudy(
    configuration,
    books,
    control,
    now,
    'Node script',
  )
  return {
    ...prepared,
    // Omit raw CLI `args` values from the public SHA-256 while preserving exact hashes when `args` is empty/absent.
    configurationHash: publicNodeScriptConfigurationHash(configuration),
  }
}
