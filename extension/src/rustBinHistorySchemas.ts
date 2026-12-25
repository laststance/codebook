import { z } from 'zod'

import {
  CONFIGURED_OBSERVATION_LIMIT,
  MAX_EXPLANATION_CHARS,
  NODE_SERVER_HISTORY_MAX_ENTRIES,
  RUST_BIN_END_FAILURE_CODES,
  RUST_BIN_END_KINDS,
  RUST_BIN_FAILURE_REASONS,
  RUST_BIN_HISTORY_SEAL_VERSION,
  RUST_BIN_MAX_ARGS,
  RUST_BIN_PROFILE,
} from './constants'
import { buildStructuredHistorySealSchema } from './historySealSchemas'
import { studyIdSchema } from './legacyStudySchemas'
import { nodePackageFolderSchema } from './nodeLaunchSchemas'
import {
  nodeRunEntryBase,
  nodeRunOutputEntrySchema,
  nodeRunOutputTruncatedEntrySchema,
  nodeRunSourceEntrySchema,
  nodeRunStopEntrySchema,
} from './nodeServerHistorySchemas'
import { CARGO_BIN_NAME_PATTERN } from './rustBinConfigSchemas'
import { CARGO_NAME_PATTERN } from './rustTestConfigSchemas'
import { repositoryHashSchema } from './sourceSchemas'
import {
  declaredRustStopIndexListSchema,
  RUST_HEADER_FORMAT_ISSUE,
  rustCargoOptionHeaderFields,
  rustHistoryCommonHeaderFields,
  rustHistoryHeaderFormatOf,
  rustHistoryHeaderFormatSchema,
  rustToolVersionSchema,
} from './utils/rustHistoryShared'

/** A Cargo package name accepted by the planner. */
const cargoName = z.string().regex(CARGO_NAME_PATTERN)

/** A Cargo `[[bin]]` target name accepted by the planner (allows leading `_`, forbids leading `-`). */
const cargoBinName = z.string().regex(CARGO_BIN_NAME_PATTERN)

/**
 * Persisted header of a `rust-bin` history (`rust-bins.v1/<studyId>/header.json`).
 * Keeps only `argCount` and one-way `configurationHash` — raw positional CLI arguments stay strictly in memory and are never written to disk.
 *
 * @example rustBinHistoryHeaderSchema.parse({ formatVersion: 1, profile: 'rust-bin', adapter: 'cargo-bin', ... })
 */
export const rustBinHistoryHeaderSchema = z
  .strictObject({
    formatVersion: rustHistoryHeaderFormatSchema,
    profile: z.literal(RUST_BIN_PROFILE),
    workspaceKey: repositoryHashSchema,
    studyId: studyIdSchema,
    instanceId: z.uuid(),
    runId: z.uuid(),
    createdAt: z.iso.datetime(),
    question: z.string().min(1).max(MAX_EXPLANATION_CHARS),
    adapter: z.literal('cargo-bin'),
    declaredPackage: cargoName.optional(),
    declaredBin: cargoBinName.optional(),
    /** The declared example; the `target` entry then holds its name as `binName`. */
    declaredExample: cargoBinName.optional(),
    ...rustCargoOptionHeaderFields,
    cwd: nodePackageFolderSchema,
    argCount: z.number().int().min(0).max(RUST_BIN_MAX_ARGS),
    ...rustHistoryCommonHeaderFields(CONFIGURED_OBSERVATION_LIMIT),
  })
  .refine(
    (value) => value.studyId === `${value.instanceId}_${value.runId}`,
    'Rust binary history identity differs from its run.',
  )
  .refine(
    (value) => value.formatVersion === rustHistoryHeaderFormatOf(value),
    RUST_HEADER_FORMAT_ISSUE,
  )

/**
 * Resolved Cargo binary target and toolchain versions written once right before `codebook-lldb` launches the binary.
 */
const rustBinTargetEntrySchema = z.strictObject({
  type: z.literal('target'),
  ...nodeRunEntryBase,
  packageName: cargoName,
  binName: cargoBinName,
  cwd: nodePackageFolderSchema,
  toolchain: z.strictObject({
    cargoVersion: rustToolVersionSchema.optional(),
    rustcVersion: rustToolVersionSchema.optional(),
    lldbDapVersion: rustToolVersionSchema.optional(),
  }),
  prettyPrintersLoaded: z.boolean(),
})

/** Unrefined shape of a `rust-bin` journal `end` entry. */
const rustBinEndShape = z.strictObject({
  type: z.literal('end'),
  ...nodeRunEntryBase,
  kind: z.enum(RUST_BIN_END_KINDS),
  /** Process exit code from DAP `exited` (`null` when the target exited abnormally without a code); present strictly when `kind === 'exited'`. */
  exitCode: z.number().int().nullable().optional(),
  /** Allowlisted failure code and reason word only (never free text); present strictly when `kind === 'failed'`. */
  failure: z
    .strictObject({
      code: z.enum(RUST_BIN_END_FAILURE_CODES).optional(),
      reason: z.enum(RUST_BIN_FAILURE_REASONS).optional(),
    })
    .optional(),
  stopsReached: declaredRustStopIndexListSchema,
  stopsNotReached: declaredRustStopIndexListSchema,
})

const rustBinEndEntrySchema = rustBinEndShape.superRefine((end, context) => {
  if ((end.kind === 'exited') !== (end.exitCode !== undefined))
    context.addIssue({
      code: 'custom',
      message:
        'A Rust binary end carries exitCode exactly when the binary exited.',
    })
  if ((end.kind === 'failed') !== (end.failure !== undefined))
    context.addIssue({
      code: 'custom',
      message:
        'A Rust binary end carries a failure exactly when the run failed.',
    })
})

/**
 * One entry of a `rust-bin` journal (`events.jsonl`): shared `output`, `source`, `stop`, and `output-truncated` entries plus profile-specific `target` and `end`.
 */
export const rustBinHistoryEntrySchema = z.discriminatedUnion('type', [
  nodeRunOutputEntrySchema,
  nodeRunSourceEntrySchema,
  nodeRunStopEntrySchema,
  nodeRunOutputTruncatedEntrySchema,
  rustBinTargetEntrySchema,
  rustBinEndEntrySchema,
])

/** Seal of a `rust-bin` history (`sealed.json`). */
export const rustBinHistorySealSchema = buildStructuredHistorySealSchema(
  RUST_BIN_HISTORY_SEAL_VERSION,
  NODE_SERVER_HISTORY_MAX_ENTRIES,
)

export type RustBinHistoryHeader = z.infer<typeof rustBinHistoryHeaderSchema>
export type RustBinHistoryHeaderDraft = Omit<
  RustBinHistoryHeader,
  'formatVersion'
>
export type RustBinHistoryEntry = z.infer<typeof rustBinHistoryEntrySchema>
export type RustBinHistoryEntryInput = RustBinHistoryEntry extends infer Entry
  ? Entry extends RustBinHistoryEntry
    ? Omit<Entry, 'sequence'>
    : never
  : never
export type RustBinHistorySeal = z.infer<typeof rustBinHistorySealSchema>
export type RustBinTargetEntry = z.infer<typeof rustBinTargetEntrySchema>
export type RustBinEndEntry = z.infer<typeof rustBinEndEntrySchema>
export type RustBinEndInput = Omit<RustBinEndEntry, 'type' | 'sequence'>
