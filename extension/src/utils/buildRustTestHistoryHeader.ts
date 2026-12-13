import { MAX_EXPLANATION_CHARS } from '../constants'
import type { RustTestConfiguration } from '../rustTestConfigSchemas'
import type {
  RustTestHistoryHeader,
  RustTestHistoryHeaderDraft,
} from '../rustTestHistorySchemas'

import { cutTextToLength } from './cutTextToLength'
import { recordedPath } from './recordedPath'
import { redactSecretText } from './redactSecretText'

/** What {@link buildRustTestHistoryHeader} reads of the run. */
export type RustTestHistoryHeaderInput = {
  workspaceKey: string
  instanceId: string
  runId: string
  /** The run's creation time in milliseconds. */
  createdAtMs: number
  /** The question the run answers; defaults to a generic one until the chat saves its own with its learning material. */
  question?: string
  /** The run's declaration, as the service prepared it. */
  configuration: RustTestConfiguration
  /** The SHA-256 of the original declaration, as the service prepared it. */
  configurationHash: string
  repositoryRevision: RustTestHistoryHeader['repositoryRevision']
  /** Hides the private roots of a text, frozen for the run; every path and the question go through it. */
  hideRoots: (text: string) => string
}

/**
 * Builds the header a rust-test history starts with: the run's identity, its question (private roots hidden, secrets masked, cut), the declared test, package and target, the configuration's hash, the declared stops in declared order (the first stop is `source`, then `additionalStops`), the repository revision and the hashes of the declared sources, each `(path, hash)` once.
 * Every path is its {@link recordedPath}, so the header, the source entries, the stops and their snapshots name a file by one string.
 * Called by {@link startRustTestHistory} just before the history starts.
 * @param input - The run's identity and prepared declaration.
 * @returns The header without its `formatVersion`, which the store stamps.
 * @example buildRustTestHistoryHeader(input).testFile // => 'src/levenshtein.rs'
 */
export function buildRustTestHistoryHeader(
  input: RustTestHistoryHeaderInput,
): RustTestHistoryHeaderDraft {
  const { configuration, hideRoots } = input
  const path = (value: string): string => recordedPath(value, hideRoots)
  const stops = [configuration.source, ...(configuration.additionalStops ?? [])]
  const sources = [
    { path: path(configuration.testFile), hash: configuration.testHash },
    ...stops.map((stop) => ({ path: path(stop.path), hash: stop.hash })),
  ]
  const question = cutTextToLength(
    redactSecretText(hideRoots(input.question ?? '')),
    MAX_EXPLANATION_CHARS,
  )
  return {
    profile: 'rust-test',
    workspaceKey: input.workspaceKey,
    studyId: `${input.instanceId}_${input.runId}`,
    instanceId: input.instanceId,
    runId: input.runId,
    createdAt: new Date(input.createdAtMs).toISOString(),
    question: question || 'Rust crate test run',
    adapter: 'cargo-test',
    ...(configuration.package === undefined
      ? {}
      : { declaredPackage: configuration.package }),
    ...(configuration.target === undefined
      ? {}
      : { declaredTarget: configuration.target }),
    testFile: path(configuration.testFile),
    testHash: configuration.testHash,
    testName: redactSecretText(configuration.testName),
    configurationHash: input.configurationHash,
    declaredStops: stops.map((stop) => ({
      path: path(stop.path),
      line: stop.line,
    })),
    repositoryRevision: input.repositoryRevision,
    // One entry per `(path, hash)`: the test file is often a stop's file too.
    sourceHashes: sources.filter(
      (source, index) =>
        sources.findIndex(
          (other) => other.path === source.path && other.hash === source.hash,
        ) === index,
    ),
  }
}
