import { z } from 'zod'

import {
  CONFIGURED_OBSERVATION_LIMIT,
  MAX_EXPLANATION_CHARS,
  NODE_SERVER_HISTORY_MAX_STOPS,
  RUST_CARGO_OPTIONS_HISTORY_FORMAT_VERSION,
  RUST_FEATURE_NAME_LIMIT_CHARS,
  RUST_HISTORY_FORMAT_VERSION,
  RUST_MAX_FEATURES,
  RUST_TEST_TOOL_VERSION_LIMIT_CHARS,
} from '../constants'
import type { OneBasedLine, StudyId, WorkspaceKey } from '../domainTypes'
import { citableRunEvidenceEvent } from '../nodeRunStorageParts'
import {
  nodeRunRepositoryRevisionSchema,
  type nodeRunOutputEntrySchema,
  type nodeRunSourceEntrySchema,
  type nodeRunStopEntrySchema,
  type NodeServerSealReason,
} from '../nodeServerHistorySchemas'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import {
  type RustCargoOptions,
  rustCargoOptionFields,
} from '../rustCargoOptionSchemas'
import { repositoryHashSchema, repositoryPathSchema } from '../sourceSchemas'

import { cutTextToLength } from './cutTextToLength'
import {
  capturedStopReasons,
  closingReasons,
  unreachedStopReasons,
  type NodeServerCaptureFacts,
} from './evaluateNodeServerCapture'
import { readRepositoryRevision } from './readRepositoryRevision'
import { recordedPath } from './recordedPath'
import type { CitableEvent } from './recordingJournalScan'
import { redactSecretText } from './redactSecretText'
import type { CauseRoots } from './sanitizeCause'

type NodeRunOutputEntry = z.infer<typeof nodeRunOutputEntrySchema>
type NodeRunSourceEntry = z.infer<typeof nodeRunSourceEntrySchema>
type NodeRunStopEntry = z.infer<typeof nodeRunStopEntrySchema>

/** Placeholder snapshot stored when a Rust stop captured no debugger snapshot, so the stop reads as unpresentable. */
export const MISSING_RUST_SNAPSHOT: ReplayDebugSnapshot = {
  version: 1,
  frames: [],
  variables: [],
  limitations: ['The debugger state at this stop was not recorded.'],
}

/** A tool's version number only (`major.minor.patch` with optional pre-release). */
export const rustToolVersionSchema = z
  .string()
  .max(RUST_TEST_TOOL_VERSION_LIMIT_CHARS)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/)

/** Bounded list of declared 0-based stop indices stored in a Rust `end` entry. */
export const declaredRustStopIndexListSchema = z
  .array(
    z
      .number()
      .int()
      .nonnegative()
      .max(NODE_SERVER_HISTORY_MAX_STOPS - 1),
  )
  .max(NODE_SERVER_HISTORY_MAX_STOPS)

/**
 * Words a failed history write for the seal's append reason by its POSIX error code only (`ENOSPC`), so no free-text error message or private path reaches `sealed.json`.
 * Called by `RustTestHistoryWriter` and `RustBinHistoryWriter`.
 *
 * @param error - Failure thrown by the filesystem write.
 * @returns The POSIX error code, or a fixed fallback sentence.
 * @example describeRustHistoryWriteFailure(Object.assign(new Error('full'), { code: 'ENOSPC' })) // => 'ENOSPC'
 */
export function describeRustHistoryWriteFailure(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? error.code
      : undefined
  return typeof code === 'string' && /^E[A-Z0-9]{2,31}$/.test(code)
    ? code
    : 'the write was refused'
}

/**
 * Extracts a standalone `major.minor.patch` version number (with optional pre-release) from a tool's version line when it passes {@link rustToolVersionSchema}.
 * Called by {@link recordedRustToolchain}.
 *
 * @param line - Tool version output line, or `undefined`.
 * @returns The extracted version number, or `undefined`.
 * @example rustToolVersionOf('cargo 1.100.0 (abc 2026-01-01)') // => '1.100.0'
 */
function rustToolVersionOf(line: string | undefined): string | undefined {
  const version = line?.match(
    /(?<![\w.])(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)(?![\w.])/,
  )?.[1]
  return rustToolVersionSchema.safeParse(version).success ? version : undefined
}

/**
 * Filters a Rust run's toolchain versions down to validated version numbers only (`cargoVersion`, `rustcVersion`, `lldbDapVersion`).
 * Called by `RustTestHistorySinkImpl` and `RustBinHistorySinkImpl`.
 *
 * @param toolchain - Raw version strings reported by the toolchain probe.
 * @returns Sanitized toolchain versions accepted by the journal `target` entry schema.
 * @example recordedRustToolchain({ cargoVersion: 'cargo 1.100.0 (abc)' }) // => { cargoVersion: '1.100.0' }
 */
export function recordedRustToolchain(toolchain: {
  cargoVersion?: string
  rustcVersion?: string
  lldbDapVersion?: string
}): {
  cargoVersion?: string
  rustcVersion?: string
  lldbDapVersion?: string
} {
  const versions = {
    cargoVersion: rustToolVersionOf(toolchain.cargoVersion),
    rustcVersion: rustToolVersionOf(toolchain.rustcVersion),
    lldbDapVersion: rustToolVersionOf(toolchain.lldbDapVersion),
  }
  return Object.fromEntries(
    Object.entries(versions).filter(([, version]) => version !== undefined),
  )
}

/**
 * Reduces a Rust journal entry (`rust-test` or `rust-bin`) to its citable event shape: `stop`, `output`, or `end`.
 * Called by `rustTestStorageDescriptor` and `rustBinStorageDescriptor`.
 *
 * @param entry - Any entry from a Rust journal.
 * @returns The citable event shape, or `undefined` for storage-only entries (`target`, `source`, `output-truncated`).
 * @example citableRustRunEvent({ type: 'end', ... }) // => { type: 'end' }
 */
export function citableRustRunEvent(
  entry:
    | NodeRunOutputEntry
    | NodeRunStopEntry
    | { type: 'end' | 'target' | 'source' | 'output-truncated' },
): CitableEvent | undefined {
  switch (entry.type) {
    case 'stop':
    case 'output':
      return citableRunEvidenceEvent(entry)
    case 'end':
      return { type: 'end' }
    default:
      return undefined
  }
}

/**
 * Normalizes a Rust run's question for `header.json`: hides private roots, masks secrets, truncates to `MAX_EXPLANATION_CHARS`, and falls back when empty.
 * Called by `buildRustTestHistoryHeader` and `buildRustBinHistoryHeader`.
 *
 * @param question - Optional run question.
 * @param fallback - Profile-specific generic title when none was provided.
 * @param hideRoots - Private-root sanitizer frozen for the run.
 * @returns Sanitized non-empty question string.
 * @example recordedRustQuestion(undefined, 'Rust binary run', (s) => s) // => 'Rust binary run'
 */
export function recordedRustQuestion(
  question: string | undefined,
  fallback: string,
  hideRoots: (text: string) => string,
): string {
  const kept = cutTextToLength(
    redactSecretText(hideRoots(question ?? '')),
    MAX_EXPLANATION_CHARS,
  )
  return kept || fallback
}

/**
 * Deduplicates `(path, hash)` source hash pairs while preserving first-seen order.
 * Called by `buildRustTestHistoryHeader` and `buildRustBinHistoryHeader`.
 *
 * @param sources - Raw source hash list from declared stops/files.
 * @returns Deduplicated source hash list.
 * @example dedupeRecordedSources([{ path: 'a.rs', hash: '1' }, { path: 'a.rs', hash: '1' }]).length // => 1
 */
export function dedupeRecordedSources(
  sources: ReadonlyArray<{ path: string; hash: string }>,
): Array<{ path: string; hash: string }> {
  return sources.filter(
    (source, index) =>
      sources.findIndex(
        (other) => other.path === source.path && other.hash === source.hash,
      ) === index,
  )
}

/**
 * Filters a Rust run failure down to allowlisted error code and reason words so no free text or private path reaches `events.jsonl`.
 * Called by `recordRustTestFailure` and `recordRustBinFailure`.
 *
 * @param failure - Raw failure code and optional reason word.
 * @param knownCodes - Allowlisted error codes for the profile.
 * @param knownReasons - Allowlisted reason words for the profile.
 * @returns Reduced failure object containing only allowlisted tokens.
 * @example recordKnownRustFailure({ code: 'RUST_BIN_FAILED', reason: 'run-deadline' }, ['RUST_BIN_FAILED'], ['run-deadline'])
 */
export function recordKnownRustFailure<
  TCode extends string,
  TReason extends string,
>(
  failure: { code: string; reason?: string },
  knownCodes: readonly TCode[],
  knownReasons: readonly TReason[],
): { code?: TCode; reason?: TReason } {
  const code = knownCodes.find((known) => known === failure.code)
  const reason =
    failure.reason !== undefined
      ? knownReasons.find((known) => known === failure.reason)
      : undefined
  return {
    ...(code !== undefined ? { code } : {}),
    ...(reason !== undefined ? { reason } : {}),
  }
}

/** Profile-specific reason codes shared by Rust capture evaluators. */
type RustCommonCaptureReasonCodes = {
  targetMissing: string
  stopNotReached: string
  snapshotMissing: string
  sourceUnavailable: string
  valueUnavailable: string
  appendFailed: string
  sizeLimit: string
  captureBudgetExhausted: string
  outputTruncated: string
}

/** The declared Cargo options as a header may hold them; a declaration without them leaves no field. */
export const rustCargoOptionHeaderFields = {
  cargoFolder: rustCargoOptionFields.cargoFolder,
  /** Each feature as it was recorded; a masked one (`[masked]`) is no feature name any more. */
  features: z
    .array(z.string().min(1).max(RUST_FEATURE_NAME_LIMIT_CHARS))
    .min(1)
    .max(RUST_MAX_FEATURES)
    .optional(),
  allFeatures: z.literal(true).optional(),
  noDefaultFeatures: z.literal(true).optional(),
}

/** What decides a Rust header's format: the declared Cargo options and, in a `rust-bin` header, the declared example. */
type RustHeaderOptions = {
  cargoFolder?: string
  features?: readonly string[]
  allFeatures?: true
  noDefaultFeatures?: true
  declaredExample?: string
}

/**
 * Keeps the Cargo options a declaration uses, for the header: the folder as every path is recorded ({@link recordedPath}), and each feature by the same rule, since a test's header is written before the planner or Cargo has seen either.
 * Called by {@link buildRustTestHistoryHeader} and {@link buildRustBinHistoryHeader}.
 * @param options - The declaration's options.
 * @param hideRoots - Hides the private roots of a text, frozen for the run.
 * @example recordedCargoOptions({ cargoFolder: 'vendor/clay', allFeatures: false }, (text) => text) // => { cargoFolder: 'vendor/clay' }
 */
export function recordedCargoOptions(
  options: RustCargoOptions,
  hideRoots: (text: string) => string,
): Omit<RustHeaderOptions, 'declaredExample' | 'features'> & {
  features?: string[]
} {
  const recordedFeature = (feature: string): string =>
    cutTextToLength(
      recordedPath(feature, hideRoots),
      RUST_FEATURE_NAME_LIMIT_CHARS,
    )
  return {
    ...(options.cargoFolder === undefined
      ? {}
      : { cargoFolder: recordedPath(options.cargoFolder, hideRoots) }),
    ...(options.features
      ? { features: options.features.map(recordedFeature) }
      : {}),
    ...(options.allFeatures ? { allFeatures: true } : {}),
    ...(options.noDefaultFeatures ? { noDefaultFeatures: true } : {}),
  }
}

/**
 * Gives the format of a Rust header: 2 when it names a Cargo folder, features or an example, else 1, so a version that knows no such field still reads every history without one and leaves the others alone.
 * Called by both storage descriptors when they stamp a header and by both header schemas when they read one.
 * @example rustHistoryHeaderFormatOf({ features: ['runtime'] }) // => 2
 */
export function rustHistoryHeaderFormatOf(header: RustHeaderOptions): 1 | 2 {
  const usesOptions = [
    header.cargoFolder,
    header.features,
    header.allFeatures,
    header.noDefaultFeatures,
    header.declaredExample,
  ].some((option) => option !== undefined)
  return usesOptions
    ? RUST_CARGO_OPTIONS_HISTORY_FORMAT_VERSION
    : RUST_HISTORY_FORMAT_VERSION
}

/** The `formatVersion` of either Rust header; {@link rustHistoryHeaderFormatOf} says which of the two a header has. */
export const rustHistoryHeaderFormatSchema = z.union([
  z.literal(RUST_HISTORY_FORMAT_VERSION),
  z.literal(RUST_CARGO_OPTIONS_HISTORY_FORMAT_VERSION),
])

/** What a header says whose format and options disagree. */
export const RUST_HEADER_FORMAT_ISSUE =
  'Rust history format 2 belongs to a declaration with a Cargo folder, features or an example, and only to it.'

/**
 * Builds the schema of a failed run's recorded cause: a known code and a known reason word, never a message, so no private path can reach the file.
 * Called for the `end` entry of a swift-test and a bash-script history.
 * @param codes - The profile's error codes.
 * @param reasons - Every `details.reason` word its runs throw.
 * @returns The schema.
 * @example recordedRunFailureSchema(BASH_SCRIPT_END_FAILURE_CODES, BASH_SCRIPT_FAILURE_REASONS)
 */
export function recordedRunFailureSchema<
  const Codes extends readonly [string, ...string[]],
  const Reasons extends readonly [string, ...string[]],
>(codes: Codes, reasons: Reasons) {
  return z.strictObject({
    code: z.enum(codes).optional(),
    reason: z.enum(reasons).optional(),
  })
}

/** Whether an `end` carries a result exactly when the program ended by itself, and a failure exactly when the run failed. Called by the refinements of the swift-test and bash-script `end` entries. */
export function hasMatchingRunEnd(end: {
  kind: string
  result?: unknown
  failure?: unknown
}): boolean {
  return (
    (end.kind === 'exited') === (end.result !== undefined) &&
    (end.kind === 'failed') === (end.failure !== undefined)
  )
}

/**
 * Builds the shared trailing header schema fields (`configurationHash`, `declaredStops`, `repositoryRevision`, `sourceHashes`) for `rust-test` and `rust-bin` history headers.
 * Called by `rustTestHistorySchemas` and `rustBinHistorySchemas`.
 *
 * @param maxSources - Maximum distinct source hashes allowed in `sourceHashes`.
 * @returns Schema field map ready to spread into a `z.strictObject(...)`.
 * @example rustHistoryCommonHeaderFields(CONFIGURED_OBSERVATION_LIMIT)
 */
export function rustHistoryCommonHeaderFields(maxSources: number) {
  return {
    /** One-way SHA-256 of the declared configuration (never reversible). */
    configurationHash: repositoryHashSchema,
    declaredStops: z
      .array(
        z.strictObject({
          path: repositoryPathSchema,
          line: z.number().int().positive(),
        }),
      )
      .min(1)
      .max(CONFIGURED_OBSERVATION_LIMIT),
    repositoryRevision: nodeRunRepositoryRevisionSchema,
    sourceHashes: z
      .array(
        z.strictObject({
          path: repositoryPathSchema,
          hash: repositoryHashSchema,
        }),
      )
      .max(maxSources),
  }
}

/**
 * Evaluates end-of-run capture gaps (`end` entry gap or interrupted history missing `end`) shared by `evaluateRustTestCapture` and `evaluateRustBinCapture`.
 *
 * @param entries - Verified journal entries.
 * @param facts - Closing facts from writer or store.
 * @param evaluateEnd - Profile-specific `end` entry evaluator.
 * @param endMissingCode - Reason code when an interrupted history holds no `end` entry.
 * @param endMissingText - Learner-facing sentence for the missing `end` entry.
 * @returns Zero or one end-related capture gap reason.
 * @example evaluateRustEndGap([], { interrupted: true }, () => undefined, 'RUST_BIN_HISTORY_END_MISSING', 'The recording ended before the binary exited.')
 */
export function evaluateRustEndGap<TEnd extends { type: 'end' }>(
  entries: ReadonlyArray<TEnd | { type: string }>,
  facts: NodeServerCaptureFacts,
  evaluateEnd: (end: TEnd) => NodeServerSealReason | undefined,
  endMissingCode: string,
  endMissingText: string,
): NodeServerSealReason[] {
  const end = entries.find((entry): entry is TEnd => entry.type === 'end')
  if (end) {
    const reason = evaluateEnd(end)
    return reason ? [reason] : []
  }
  if (facts.interrupted !== true || facts.appendFailure) return []
  return [{ code: endMissingCode, params: {}, text: endMissingText }]
}

/**
 * Finds the optional `target` and `end` entries from a verified Rust journal.
 * Called by `rustTestStorageDescriptor` and `rustBinStorageDescriptor`.
 *
 * @param entries - Verified journal entries.
 * @returns Resolved `{ target, end }` entries.
 * @example findRustTargetAndEnd(entries)
 */
export function findRustTargetAndEnd<TEntry extends { type: string }>(
  entries: readonly TEntry[],
): {
  target: Extract<TEntry, { type: 'target' }> | undefined
  end: Extract<TEntry, { type: 'end' }> | undefined
} {
  return {
    target: entries.find(
      (entry): entry is Extract<TEntry, { type: 'target' }> =>
        entry.type === 'target',
    ),
    end: entries.find(
      (entry): entry is Extract<TEntry, { type: 'end' }> =>
        entry.type === 'end',
    ),
  }
}

/**
 * Builds the shared recorder startup options (`start`, `describeCause`, `sink`, `summarize`, `startBoundMs`) for `startRustTestHistory` and `startRustBinHistory`.
 *
 * @param store - Target history store (`rustTestHistories` or `rustBinHistories`).
 * @param input - Common run startup options and callbacks.
 * @param buildHeader - Header builder taking workspace key, git revision, and root hider.
 * @returns Options object passed straight to `Recorder.begin(...)`.
 * @example buildRustHistoryBeginOptions(repository.rustBinHistories, input, buildRustBinHistoryHeader)
 */
export function buildRustHistoryBeginOptions<
  TWriter,
  TSummary,
  THeader,
  TRun extends object,
>(
  store: {
    workspaceKey: WorkspaceKey
    start(header: THeader): Promise<TWriter>
    summarize(studyId: StudyId): Promise<TSummary | undefined>
  },
  input: {
    workspace: string
    run: TRun
    hideRoots: (text: string) => string
    /** Optional path-only private-root hider (without CLI-argument masking) so verified repository-relative `.rs` paths keep bounded, identical identities across header, stops, and snapshots. */
    hidePathRoots?: (text: string) => string
    roots?: CauseRoots
    describeCause: (error: unknown) => string
    startBoundMs?: number
    onFault?: (error: unknown) => void
    onAppendFailed?: () => void
  },
  buildHeader: (
    headerInput: TRun & {
      workspaceKey: WorkspaceKey
      repositoryRevision: Awaited<ReturnType<typeof readRepositoryRevision>>
      hideRoots: (text: string) => string
      hidePathRoots?: (text: string) => string
    },
  ) => THeader,
) {
  return {
    start: async () =>
      store.start(
        buildHeader({
          ...input.run,
          workspaceKey: store.workspaceKey,
          repositoryRevision: await readRepositoryRevision(input.workspace),
          hideRoots: input.hideRoots,
          ...(input.hidePathRoots
            ? { hidePathRoots: input.hidePathRoots }
            : {}),
        }),
      ),
    describeCause: input.describeCause,
    sink: {
      sanitize: input.hideRoots,
      ...(input.hidePathRoots ? { hidePathRoots: input.hidePathRoots } : {}),
      roots: input.roots,
      onFault: input.onFault,
      onAppendFailed: input.onAppendFailed,
    },
    summarize: (studyId: StudyId) => store.summarize(studyId),
    startBoundMs: input.startBoundMs,
  }
}

/**
 * Evaluates the capture gap reasons common to both `rust-test` and `rust-bin`: missing `target` after execution, unreached declared stops, unpresentable/missing stop snapshots, unavailable sources/values, and writer/output bounds.
 * Called by `evaluateRustTestCapture` and `evaluateRustBinCapture`.
 *
 * @param header - History header containing `declaredStops`.
 * @param entries - Journal entries in sequence order.
 * @param facts - Writer/store closing facts.
 * @param codes - Profile-specific structured reason code catalog.
 * @param targetMissingText - Sentence describing the missing Cargo `target` entry.
 * @returns Common capture gap reasons in deterministic order.
 * @example evaluateRustCommonCapture(header, entries, {}, codes, "Cargo's resolved package and binary were not recorded.")
 */
export function evaluateRustCommonCapture(
  header: { declaredStops: Array<{ path: string; line: OneBasedLine }> },
  entries: ReadonlyArray<
    | NodeRunStopEntry
    | NodeRunSourceEntry
    | { type: 'target' | 'output' | 'output-truncated' }
    | { type: 'end'; kind: 'exited' | 'stopped' | 'failed' }
  >,
  facts: NodeServerCaptureFacts,
  codes: RustCommonCaptureReasonCodes,
  targetMissingText: string,
): NodeServerSealReason[] {
  const stops = entries.filter(
    (entry): entry is NodeRunStopEntry => entry.type === 'stop',
  )
  const sources = entries.filter(
    (entry): entry is NodeRunSourceEntry => entry.type === 'source',
  )
  const ran = entries.some(
    (entry) =>
      entry.type === 'stop' ||
      (entry.type === 'end' && entry.kind === 'exited'),
  )
  const missingTarget: NodeServerSealReason[] =
    ran && !entries.some((entry) => entry.type === 'target')
      ? [{ code: codes.targetMissing, params: {}, text: targetMissingText }]
      : []
  return [
    ...missingTarget,
    ...unreachedStopReasons(header, stops, (index) => ({
      code: codes.stopNotReached,
      params: { stop: index + 1 },
      text: `Nothing was recorded at declared stop ${index + 1}.`,
    })),
    ...capturedStopReasons(stops, sources, codes),
    ...closingReasons(
      facts,
      entries.some((entry) => entry.type === 'output-truncated'),
      codes,
    ),
  ]
}

/**
 * Formats the short failure headline for a recorded Rust `end` entry of kind `'failed'`.
 * Called by `describeRustTestEndHeadline` and `describeRustBinEndHeadline`.
 *
 * @param failure - Optional recorded failure `{ code?, reason? }`.
 * @returns Concise headline sentence.
 * @example describeRustEndFailureHeadline({ code: 'RUST_BIN_FAILED', reason: 'run-deadline' }) // => 'Run failed: run-deadline'
 */
export function describeRustEndFailureHeadline(
  failure: { code?: string; reason?: string } | undefined,
): string {
  return `Run failed: ${failure?.reason ?? failure?.code ?? 'cause not recorded'}`
}

/**
 * Formats the optional stops-not-reached note for a recorded Rust `end` region.
 * Called by `describeRustTestEndRegion` and `describeRustBinEndRegion`.
 *
 * @param stopsNotReached - Zero-based indices of declared stops not hit.
 * @returns Note sentence, or `undefined` when every declared stop was reached.
 * @example rustStopsNotReachedNote([1]) // => 'Stops not reached: 2.'
 */
export function rustStopsNotReachedNote(
  stopsNotReached: readonly number[],
): string | undefined {
  return stopsNotReached.length
    ? `Stops not reached: ${stopsNotReached.map((index) => index + 1).join(', ')}.`
    : undefined
}
