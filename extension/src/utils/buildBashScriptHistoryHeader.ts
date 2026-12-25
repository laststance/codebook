import type { BashScriptConfiguration } from '../bashScriptConfigSchemas'
import type {
  BashScriptHistoryHeader,
  BashScriptHistoryHeaderDraft,
} from '../bashScriptHistorySchemas'

import { recordedPath } from './recordedPath'
import {
  dedupeRecordedSources,
  recordedRustQuestion,
} from './rustHistoryShared'

/** What {@link buildBashScriptHistoryHeader} builds from. */
export type BashScriptHistoryHeaderInput = {
  workspaceKey: string
  instanceId: string
  runId: string
  createdAtMs: number
  question?: string
  configuration: BashScriptConfiguration
  configurationHash: string
  repositoryRevision: BashScriptHistoryHeader['repositoryRevision']
  hideRoots: (text: string) => string
}

/**
 * Builds the header of a confirmed `bash-script` run's history.
 * Called by {@link startBashScriptHistory}.
 * @param input - The run's identity, its declaration, the repository's revision and the hider of private folders.
 * @returns The header before the store stamps its `formatVersion`.
 * @example buildBashScriptHistoryHeader(input).script // => 'scripts/check'
 */
export function buildBashScriptHistoryHeader(
  input: BashScriptHistoryHeaderInput,
): BashScriptHistoryHeaderDraft {
  const { configuration, hideRoots, instanceId, runId } = input
  const path = (value: string): string => recordedPath(value, hideRoots)
  const stops = [configuration.source, ...(configuration.additionalStops ?? [])]
  return {
    profile: 'bash-script',
    adapter: 'bash',
    workspaceKey: input.workspaceKey,
    studyId: `${instanceId}_${runId}`,
    instanceId,
    runId,
    createdAt: new Date(input.createdAtMs).toISOString(),
    question: recordedRustQuestion(
      input.question,
      'Bash script run',
      hideRoots,
    ),
    script: path(configuration.script),
    cwd: path(configuration.cwd),
    argCount: configuration.args.length,
    expectedExitCode: configuration.expectedExitCode,
    configurationHash: input.configurationHash,
    declaredStops: stops.map(({ path: file, line }) => ({
      path: path(file),
      line,
    })),
    repositoryRevision: input.repositoryRevision,
    sourceHashes: dedupeRecordedSources(
      stops.map((file) => ({
        path: path(file.path),
        hash: file.hash,
      })),
    ),
  }
}
