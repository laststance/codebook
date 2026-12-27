import type { InstanceId, RunId, WorkspaceKey } from '../domainTypes'
import type { SwiftTestConfiguration } from '../swiftTestConfigSchemas'
import type {
  SwiftTestHistoryHeader,
  SwiftTestHistoryHeaderDraft,
} from '../swiftTestHistorySchemas'

import { recordedPath } from './recordedPath'
import {
  dedupeRecordedSources,
  recordedRustQuestion,
} from './rustHistoryShared'

/** What {@link buildSwiftTestHistoryHeader} builds from. */
export type SwiftTestHistoryHeaderInput = {
  workspaceKey: WorkspaceKey
  instanceId: InstanceId
  runId: RunId
  createdAtMs: number
  question?: string
  configuration: SwiftTestConfiguration
  configurationHash: string
  repositoryRevision: SwiftTestHistoryHeader['repositoryRevision']
  hideRoots: (text: string) => string
}

/**
 * Builds the header of a confirmed `swift-test` run's history.
 * Called by {@link startSwiftTestHistory}.
 * @param input - The run's identity, its declaration, the repository's revision and the hider of private folders.
 * @returns The header before the store stamps its `formatVersion`.
 * @example buildSwiftTestHistoryHeader(input).testName // => 'P2'
 */
export function buildSwiftTestHistoryHeader(
  input: SwiftTestHistoryHeaderInput,
): SwiftTestHistoryHeaderDraft {
  const { configuration, hideRoots, instanceId, runId } = input
  const path = (value: string): string => recordedPath(value, hideRoots)
  const stops = [configuration.source, ...(configuration.additionalStops ?? [])]
  const { command, testFile, testHash } = configuration
  return {
    profile: 'swift-test',
    adapter: 'swiftc-command',
    workspaceKey: input.workspaceKey,
    studyId: `${instanceId}_${runId}`,
    instanceId,
    runId,
    createdAt: new Date(input.createdAtMs).toISOString(),
    question: recordedRustQuestion(input.question, 'Swift test run', hideRoots),
    command: path(command),
    testFile: path(testFile),
    testName: configuration.testName,
    testLine: configuration.testLine,
    configurationHash: input.configurationHash,
    declaredStops: stops.map(({ path: file, line }) => ({
      path: path(file),
      line,
    })),
    repositoryRevision: input.repositoryRevision,
    sourceHashes: dedupeRecordedSources(
      [{ path: testFile, hash: testHash }, ...stops].map((file) => ({
        path: path(file.path),
        hash: file.hash,
      })),
    ),
  }
}
