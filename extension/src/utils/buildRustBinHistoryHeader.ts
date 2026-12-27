import type { InstanceId, RunId, WorkspaceKey } from '../domainTypes'
import type { RustBinConfiguration } from '../rustBinConfigSchemas'
import type {
  RustBinHistoryHeader,
  RustBinHistoryHeaderDraft,
} from '../rustBinHistorySchemas'

import { recordedPath } from './recordedPath'
import {
  dedupeRecordedSources,
  recordedCargoOptions,
  recordedRustQuestion,
} from './rustHistoryShared'

/** Inputs needed to build a `rust-bin` history header (omitting raw positional CLI args on disk). */
export type RustBinHistoryHeaderInput = {
  workspaceKey: WorkspaceKey
  instanceId: InstanceId
  runId: RunId
  createdAtMs: number
  question?: string
  configuration: RustBinConfiguration
  configurationHash: string
  repositoryRevision: RustBinHistoryHeader['repositoryRevision']
  hideRoots: (text: string) => string
  /** Optional path-only private-root hider (without CLI-argument masking) for verified repository-relative `.rs` stop paths. */
  hidePathRoots?: (text: string) => string
}

/**
 * Builds the `header.json` draft for a confirmed `rust-bin` history.
 * Persists only `argCount` and one-way `configurationHash` — raw positional CLI arguments are intentionally omitted from disk.
 * Called by {@link startRustBinHistory} only after the learner confirms the run.
 *
 * @param input - Run identity, prepared declaration, revision, and private-root sanitizer.
 * @returns Header draft without `formatVersion` (stamped by the store).
 * @example buildRustBinHistoryHeader(input).argCount // => 3
 */
export function buildRustBinHistoryHeader(
  input: RustBinHistoryHeaderInput,
): RustBinHistoryHeaderDraft {
  const { configuration, hideRoots } = input
  const pathHider = input.hidePathRoots ?? hideRoots
  const path = (value: string): string => recordedPath(value, pathHider)
  const stops = [configuration.source, ...(configuration.additionalStops ?? [])]
  return {
    profile: 'rust-bin',
    workspaceKey: input.workspaceKey,
    studyId: `${input.instanceId}_${input.runId}`,
    instanceId: input.instanceId,
    runId: input.runId,
    createdAt: new Date(input.createdAtMs).toISOString(),
    question: recordedRustQuestion(
      input.question,
      'Rust binary run',
      hideRoots,
    ),
    adapter: 'cargo-bin',
    ...(configuration.package !== undefined
      ? { declaredPackage: configuration.package }
      : {}),
    ...(configuration.bin !== undefined
      ? { declaredBin: configuration.bin }
      : {}),
    ...(configuration.example !== undefined
      ? { declaredExample: configuration.example }
      : {}),
    ...recordedCargoOptions(configuration, pathHider),
    cwd: configuration.cwd,
    argCount: configuration.args.length,
    configurationHash: input.configurationHash,
    declaredStops: stops.map((stop) => ({
      path: path(stop.path),
      line: stop.line,
    })),
    repositoryRevision: input.repositoryRevision,
    sourceHashes: dedupeRecordedSources(
      stops.map((stop) => ({ path: path(stop.path), hash: stop.hash })),
    ),
  }
}
