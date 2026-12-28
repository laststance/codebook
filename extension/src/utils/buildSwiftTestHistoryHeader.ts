import type { InstanceId, RunId, WorkspaceKey } from '../domainTypes'
import type { SwiftTestConfiguration } from '../swiftTestConfigSchemas'
import type {
  SwiftTestHistoryHeader,
  SwiftTestHistoryHeaderDraft,
} from '../swiftTestHistorySchemas'
import type { SwiftTestIdentity } from '../swiftTestRuntimeTypes'

import { recordedPath } from './recordedPath'
import {
  dedupeRecordedSources,
  recordedRustQuestion,
} from './rustHistoryShared'
import { swiftTestIdentityOf } from './swiftTestIdentityOf'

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

/** Keeps the test's identity with its paths as a history records them. */
function recordedIdentity(
  identity: SwiftTestIdentity,
  path: (value: string) => string,
): SwiftTestIdentity {
  return identity.adapter === 'swift-package'
    ? { ...identity, packageRoot: path(identity.packageRoot) }
    : {
        ...identity,
        command: path(identity.command),
        testFile: path(identity.testFile),
      }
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
  // A package's test is named without its file.
  const testFiles =
    configuration.adapter === 'swift-package'
      ? []
      : [{ path: configuration.testFile, hash: configuration.testHash }]
  return {
    profile: 'swift-test',
    workspaceKey: input.workspaceKey,
    studyId: `${instanceId}_${runId}`,
    instanceId,
    runId,
    createdAt: new Date(input.createdAtMs).toISOString(),
    question: recordedRustQuestion(input.question, 'Swift test run', hideRoots),
    ...recordedIdentity(swiftTestIdentityOf(configuration), path),
    configurationHash: input.configurationHash,
    declaredStops: stops.map(({ path: file, line }) => ({
      path: path(file),
      line,
    })),
    repositoryRevision: input.repositoryRevision,
    sourceHashes: dedupeRecordedSources(
      [...testFiles, ...stops].map((file) => ({
        path: path(file.path),
        hash: file.hash,
      })),
    ),
  }
}
