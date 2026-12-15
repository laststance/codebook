import { z } from 'zod'

import {
  CONFIGURED_OBSERVATION_LIMIT,
  MAX_EXPLANATION_CHARS,
  NODE_SERVER_HISTORY_MAX_ENTRIES,
  NODE_SERVER_HISTORY_MAX_STOPS,
  RUST_TEST_END_FAILURE_CODES,
  RUST_TEST_END_KINDS,
  RUST_TEST_END_TEXT_LIMIT_CHARS,
  RUST_TEST_FAILURE_REASONS,
  RUST_TEST_HISTORY_FORMAT_VERSION,
  RUST_TEST_HISTORY_SEAL_VERSION,
  RUST_TEST_PROFILE,
  RUST_TEST_TOOL_VERSION_LIMIT_CHARS,
} from './constants'
import { buildStructuredHistorySealSchema } from './historySealSchemas'
import { studyIdSchema } from './legacyStudySchemas'
import {
  nodeRunEntryBase,
  nodeRunOutputEntrySchema,
  nodeRunOutputTruncatedEntrySchema,
  nodeRunRepositoryRevisionSchema,
  nodeRunSourceEntrySchema,
  nodeRunStopEntrySchema,
} from './nodeServerHistorySchemas'
import {
  CARGO_NAME_PATTERN,
  rustTestConfigSchema,
} from './rustTestConfigSchemas'
import { repositoryHashSchema, repositoryPathSchema } from './sourceSchemas'

/** A Cargo package or target name, as the plan accepts it. */
const cargoName = z.string().regex(CARGO_NAME_PATTERN)
/** The Cargo target kinds a rust-test run builds. */
const cargoTargetKind = z.enum(['lib', 'bin', 'test'])
/** A tool's version number only: `major.minor.patch` with an optional pre-release (`1.101.0-nightly`), never the rest of the tool's version line. The sink keeps a version only when this schema accepts it. */
export const rustTestToolVersionSchema = z
  .string()
  .max(RUST_TEST_TOOL_VERSION_LIMIT_CHARS)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/)
const declaredStopIndexList = z
  .array(
    z
      .number()
      .int()
      .nonnegative()
      .max(NODE_SERVER_HISTORY_MAX_STOPS - 1),
  )
  .max(NODE_SERVER_HISTORY_MAX_STOPS)

/**
 * The header of a rust-test history: the run's identity, its question (private roots hidden, secrets masked, cut), the declared test (`testFile`, `testHash`, `testName`, the optional declared package and target), the configuration's hash, the declared stops, the repository revision and the hashes of the declared sources.
 * Every path is the one recorded identity of {@link recordedPath} and a strict repository-relative path; nothing else in it is free text. What Cargo resolved is the journal's first `target` entry, because the header is written before the plan runs.
 * @example rustTestHistoryHeaderSchema.parse({ formatVersion: 1, profile: 'rust-test', adapter: 'cargo-test', … })
 */
export const rustTestHistoryHeaderSchema = z
  .strictObject({
    formatVersion: z.literal(RUST_TEST_HISTORY_FORMAT_VERSION),
    profile: z.literal(RUST_TEST_PROFILE),
    workspaceKey: repositoryHashSchema,
    studyId: studyIdSchema,
    instanceId: z.uuid(),
    runId: z.uuid(),
    createdAt: z.iso.datetime(),
    question: z.string().min(1).max(MAX_EXPLANATION_CHARS),
    adapter: z.literal('cargo-test'),
    declaredPackage: cargoName.optional(),
    declaredTarget: z
      .strictObject({ kind: cargoTargetKind, name: cargoName.optional() })
      .optional(),
    testFile: repositoryPathSchema,
    testHash: repositoryHashSchema,
    testName: rustTestConfigSchema.shape.testName,
    /** The SHA-256 of the original declaration: identity only, never reversible. */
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
      .max(CONFIGURED_OBSERVATION_LIMIT + 1),
  })
  .refine(
    (value) => value.studyId === `${value.instanceId}_${value.runId}`,
    'Rust test history identity differs from its run.',
  )

/**
 * The `target` entry: what Cargo resolved and the run used, written once before the test is launched and before any source, stop or output. Names match {@link CARGO_NAME_PATTERN}; each tool version is its version number only, and a version {@link rustTestToolVersionSchema} refuses (another shape, or longer than its bound) is left out. The versions are those read by the toolchain probe that `codebook_status` reports ({@link probeRustToolchain}), which runs outside the repository: `cargoVersion` and `rustcVersion` name the default toolchain's, also where the repository pins another toolchain for its builds.
 */
const rustTestTargetEntrySchema = z.strictObject({
  type: z.literal('target'),
  ...nodeRunEntryBase,
  packageName: cargoName,
  target: z.strictObject({ kind: cargoTargetKind, name: cargoName }),
  toolchain: z.strictObject({
    cargoVersion: rustTestToolVersionSchema.optional(),
    rustcVersion: rustTestToolVersionSchema.optional(),
    lldbDapVersion: rustTestToolVersionSchema.optional(),
  }),
  prettyPrintersLoaded: z.boolean(),
})

/** libtest's verdict as the `end` of an exited run keeps it; `reason` is one of the parser's own sentences, private roots hidden, secrets masked and cut. A count is `null` when the output held no real libtest count for it: a number beyond the safe integers, which only a test printing a libtest line of its own produces. */
const rustTestVerdictSchema = z.strictObject({
  outcome: z.enum(['passed', 'failed', 'ignored', 'unverified']),
  exitCode: z.number().int().nullable(),
  passed: z.number().int().nonnegative().nullable(),
  failed: z.number().int().nonnegative().nullable(),
  ignored: z.number().int().nonnegative().nullable(),
  ranCount: z.number().int().nonnegative().nullable(),
  reason: z.string().min(1).max(RUST_TEST_END_TEXT_LIMIT_CHARS).optional(),
})

/** The `end` entry's fields before the kind's own rule is checked. */
const rustTestEndShape = z.strictObject({
  type: z.literal('end'),
  ...nodeRunEntryBase,
  kind: z.enum(RUST_TEST_END_KINDS),
  verdict: rustTestVerdictSchema.optional(),
  /** The run's own failure: its error code and its `details.reason` word, each only when it is one Codebook's rust-test modules throw; never a message, so no private path can reach the file. */
  failure: z
    .strictObject({
      code: z.enum(RUST_TEST_END_FAILURE_CODES).optional(),
      reason: z.enum(RUST_TEST_FAILURE_REASONS).optional(),
    })
    .optional(),
  stopsReached: declaredStopIndexList,
  /** The declared stops the run did not reach, as the run resource names them. */
  stopsNotReached: declaredStopIndexList,
})

// The kind decides which fields tell the story: an `end` that names its kind but not its cause could mislead every reader.
const rustTestEndEntrySchema = rustTestEndShape.superRefine((end, context) => {
  if ((end.kind === 'exited') !== (end.verdict !== undefined))
    context.addIssue({
      code: 'custom',
      message:
        'A Rust test end carries a verdict exactly when the test exited.',
    })
  if ((end.kind === 'failed') !== (end.failure !== undefined))
    context.addIssue({
      code: 'custom',
      message: 'A Rust test end carries a failure exactly when the run failed.',
    })
})

/**
 * One entry of a rust-test journal; each carries its journal `sequence` and `elapsedMs` since launch: the shared `output`, `source`, `stop` and `output-truncated` entries, and the profile's own `target` and `end`.
 * Parsed by the writer before each append, by the incremental scan and by the store's full read.
 * @example rustTestHistoryEntrySchema.parse({ type: 'end', sequence: 6, elapsedMs: 900, kind: 'stopped', stopsReached: [0], stopsNotReached: [1] })
 */
export const rustTestHistoryEntrySchema = z.discriminatedUnion('type', [
  nodeRunOutputEntrySchema,
  nodeRunSourceEntrySchema,
  nodeRunStopEntrySchema,
  nodeRunOutputTruncatedEntrySchema,
  rustTestTargetEntrySchema,
  rustTestEndEntrySchema,
])

/**
 * The seal of a rust-test history: its status, every reason uncut, the capture outcome and the journal's hash; complete exactly when it names no reason.
 * Built by the writer's rules at the seal; read by the store.
 * @example rustTestHistorySealSchema.parse(JSON.parse(sealedJson)).status // => 'complete'
 */
export const rustTestHistorySealSchema = buildStructuredHistorySealSchema(
  RUST_TEST_HISTORY_SEAL_VERSION,
  NODE_SERVER_HISTORY_MAX_ENTRIES,
)

/** The header of a rust-test history, as the store reads and writes it. @example header.testName // => 'tests::closest_match_finds_typo' */
export type RustTestHistoryHeader = z.infer<typeof rustTestHistoryHeaderSchema>
/** A header before the store stamps its `formatVersion`; built by {@link buildRustTestHistoryHeader}. @example repository.rustTestHistories.start(draft) */
export type RustTestHistoryHeaderDraft = Omit<
  RustTestHistoryHeader,
  'formatVersion'
>
/** One entry of a rust-test journal, as {@link rustTestHistoryEntrySchema} parses it. @example history.entries.filter((entry) => entry.type === 'stop') */
export type RustTestHistoryEntry = z.infer<typeof rustTestHistoryEntrySchema>
/** A rust-test journal entry before its sequence is assigned, as {@link RustTestHistoryWriter.appendEntry} accepts it. @example writer.appendEntry({ type: 'output', elapsedMs: 3, channel: 'stdout', text: 'running 1 test\n' }) */
export type RustTestHistoryEntryInput = RustTestHistoryEntry extends infer Entry
  ? Entry extends RustTestHistoryEntry
    ? Omit<Entry, 'sequence'>
    : never
  : never
/** The seal of a rust-test history, as {@link rustTestHistorySealSchema} parses it. @example seal.reasons.map((reason) => reason.code) // => ['RUST_TEST_HISTORY_RUN_STOPPED'] */
export type RustTestHistorySeal = z.infer<typeof rustTestHistorySealSchema>
/** The `target` entry of a rust-test journal: what Cargo resolved and the run used. @example entry.toolchain // => { cargoVersion: '1.100.0' } */
export type RustTestTargetEntry = z.infer<typeof rustTestTargetEntrySchema>
/**
 * What the run tells its history once Cargo resolved the target: the `target` entry without its type, sequence and time. The run may pass each tool's whole version line (`cargo 1.100.0 (…)`); the sink keeps the version number only.
 * @example sink.target(0, { packageName: 'fallow-types', target: { kind: 'lib', name: 'fallow_types' }, toolchain: { cargoVersion: 'cargo 1.100.0 (…)' }, prettyPrintersLoaded: true })
 */
export type RustTestTargetFacts = Omit<
  RustTestTargetEntry,
  'type' | 'sequence' | 'elapsedMs'
>
/** The `end` entry of a rust-test journal; the replay's end words and the summary read it. @example end.kind === 'exited' && end.verdict.outcome // => 'passed' */
export type RustTestEndEntry = z.infer<typeof rustTestEndEntrySchema>
/** The `end` of a rust-test run with its time, before its sequence is assigned, as {@link RustTestHistoryWriter.appendEnd} accepts it: its failure already reduced to known words. @example writer.appendEnd({ elapsedMs: 900, kind: 'stopped', stopsReached: [0], stopsNotReached: [] }) */
export type RustTestEndInput = Omit<RustTestEndEntry, 'type' | 'sequence'>
/** libtest's verdict as an exited run reports it; {@link RustLibtestVerdict} has this shape. @example { outcome: 'passed', exitCode: 0, passed: 1, failed: 0, ignored: 0, ranCount: 1 } */
export type RustTestEndVerdict = NonNullable<RustTestEndEntry['verdict']>
/** The run's own failure as its error carries it: the error's code and its `details.reason`, before the history keeps only known words ({@link recordRustTestFailure}). @example { code: 'RUST_TEST_FAILED', reason: 'run-deadline' } */
export type RustTestFailureReport = { code: string; reason?: string }
/** The stop lists every `end` carries. */
type RustTestEndStops = Pick<
  RustTestEndEntry,
  'stopsReached' | 'stopsNotReached'
>
/**
 * How a rust-test run ended, as the run tells its history sink: the test exited with libtest's verdict, the run failed with its error's code and reason, or it was stopped; each with the declared stops it reached and did not reach. The sink hides, masks and cuts the verdict's reason and keeps the failure's words only when they are known ones.
 * @example sink.end(900, { kind: 'exited', verdict, stopsReached: [0, 1], stopsNotReached: [] })
 */
export type RustTestEnd =
  | (RustTestEndStops & { kind: 'exited'; verdict: RustTestEndVerdict })
  | (RustTestEndStops & { kind: 'failed'; failure: RustTestFailureReport })
  | (RustTestEndStops & { kind: 'stopped' })
