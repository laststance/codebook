import { RUST_TEST_NAME_LIMIT_CHARS } from '../constants'
import type { InstanceId, RunId, WorkspaceKey } from '../domainTypes'
import type { RustTestConfiguration } from '../rustTestConfigSchemas'
import type {
  RustTestHistoryHeader,
  RustTestHistoryHeaderDraft,
} from '../rustTestHistorySchemas'

import { cutTextToLength } from './cutTextToLength'
import { recordedPath } from './recordedPath'
import { redactSecretText } from './redactSecretText'
import {
  dedupeRecordedSources,
  recordedCargoOptions,
  recordedRustQuestion,
} from './rustHistoryShared'

/** What {@link buildRustTestHistoryHeader} reads of the run; {@link startRustTestHistory} fills the workspace key, the revision and the root hider. @example buildRustTestHistoryHeader({ workspaceKey, instanceId, runId, createdAtMs, configuration, configurationHash, repositoryRevision, hideRoots }) */
export type RustTestHistoryHeaderInput = {
  workspaceKey: WorkspaceKey
  instanceId: InstanceId
  runId: RunId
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
 * The Cargo package and target the declaration names, each only when it names one.
 * @param configuration - The run's declaration.
 * @returns The header's `declaredPackage` and `declaredTarget`.
 * @example declaredSelection({ package: 'pantry-types', … }) // => { declaredPackage: 'pantry-types' }
 */
function declaredSelection(
  configuration: RustTestConfiguration,
): Pick<RustTestHistoryHeader, 'declaredPackage' | 'declaredTarget'> {
  return {
    ...(configuration.package === undefined
      ? {}
      : { declaredPackage: configuration.package }),
    ...(configuration.target === undefined
      ? {}
      : { declaredTarget: configuration.target }),
  }
}

/**
 * Builds the header a rust-test history starts with: the run's identity, its question and its declared test name (each with private roots hidden, secrets masked, cut), the declared test file, package and target, the configuration's hash, the declared stops in declared order (the first stop is `source`, then `additionalStops`), the repository revision and the hashes of the declared sources, each `(path, hash)` once.
 * Every path is its {@link recordedPath}, so the header, the source entries, the stops and their snapshots name a file by one string.
 * Called by {@link startRustTestHistory} just before the history starts.
 * @param input - The run's identity and prepared declaration.
 * @returns The header without its `formatVersion`, which the store stamps.
 * @example buildRustTestHistoryHeader(input).testFile // => 'src/near_misses.rs'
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
  return {
    profile: 'rust-test',
    workspaceKey: input.workspaceKey,
    studyId: `${input.instanceId}_${input.runId}`,
    instanceId: input.instanceId,
    runId: input.runId,
    createdAt: new Date(input.createdAtMs).toISOString(),
    question: recordedRustQuestion(
      input.question,
      'Rust crate test run',
      hideRoots,
    ),
    adapter: 'cargo-test',
    ...declaredSelection(configuration),
    ...recordedCargoOptions(configuration, hideRoots),
    testFile: path(configuration.testFile),
    testHash: configuration.testHash,
    // Hidden and masked whole, then cut: a root's words (`<workspace>`) or a mask can be longer than what they replace, and the header must still meet its bound.
    testName: cutTextToLength(
      redactSecretText(hideRoots(configuration.testName)),
      RUST_TEST_NAME_LIMIT_CHARS,
    ),
    configurationHash: input.configurationHash,
    declaredStops: stops.map((stop) => ({
      path: path(stop.path),
      line: stop.line,
    })),
    repositoryRevision: input.repositoryRevision,
    // One entry per `(path, hash)`: the test file is often a stop's file too.
    sourceHashes: dedupeRecordedSources(sources),
  }
}
