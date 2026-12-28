import type { InstanceId, RunId, WorkspaceKey } from '../domainTypes'
import type { PhpTestConfiguration } from '../phpTestConfigSchemas'
import type { PhpTestHistoryHeader } from '../phpTestHistorySchemas'
import type { PhpTestHistoryHeaderDraft } from '../phpTestHistoryTypes'

import { recordedPath } from './recordedPath'
import {
  dedupeRecordedSources,
  recordedRustQuestion,
} from './rustHistoryShared'

/** What {@link buildPhpTestHistoryHeader} builds from. */
export type PhpTestHistoryHeaderInput = {
  workspaceKey: WorkspaceKey
  instanceId: InstanceId
  runId: RunId
  createdAtMs: number
  question?: string
  configuration: PhpTestConfiguration
  configurationHash: string
  repositoryRevision: PhpTestHistoryHeader['repositoryRevision']
  /** Hides all that the run's mask knows. */
  hideRoots: (text: string) => string
  /** Hides private folders alone, for paths: the journal's stops name the same files in full. */
  hidePathRoots?: (text: string) => string
}

/**
 * Builds the header of a confirmed `php-test` run's history.
 * Called by {@link startPhpTestHistory}.
 * @param input - The run's identity, its declaration, the repository's revision and the two hiders.
 * @returns The header before the store stamps its `formatVersion`.
 * @example buildPhpTestHistoryHeader(input).testName // => 'testTotal'
 */
export function buildPhpTestHistoryHeader(
  input: PhpTestHistoryHeaderInput,
): PhpTestHistoryHeaderDraft {
  const { configuration, hideRoots, instanceId, runId } = input
  const { source, additionalStops = [] } = configuration
  const shownPath = (path: string): string =>
    recordedPath(path, input.hidePathRoots ?? hideRoots)
  const stops = [source, ...additionalStops].map(({ path, line, hash }) => ({
    path: shownPath(path),
    line,
    hash,
  }))
  return {
    profile: 'php-test',
    adapter: configuration.adapter,
    workspaceKey: input.workspaceKey,
    studyId: `${instanceId}_${runId}`,
    instanceId,
    runId,
    createdAt: new Date(input.createdAtMs).toISOString(),
    question: recordedRustQuestion(input.question, 'PHP test run', hideRoots),
    packageRoot: shownPath(configuration.packageRoot),
    testFile: shownPath(configuration.testFile),
    testName: recordedPath(configuration.testName, hideRoots),
    expectedExitCode: configuration.expectedExitCode,
    configurationHash: input.configurationHash,
    declaredStops: stops.map(({ path, line }) => ({ path, line })),
    repositoryRevision: input.repositoryRevision,
    sourceHashes: dedupeRecordedSources(
      stops.map(({ path, hash }) => ({ path, hash })),
    ),
  }
}
