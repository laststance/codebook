import { z } from 'zod'

import {
  CONFIGURED_OBSERVATION_LIMIT,
  MAX_EXPLANATION_CHARS,
  NODE_SERVER_HISTORY_MAX_ENTRIES,
  SWIFT_TEST_END_FAILURE_CODES,
  SWIFT_TEST_END_KINDS,
  SWIFT_TEST_FAILURE_REASONS,
  SWIFT_TEST_HISTORY_FORMAT_VERSION,
  SWIFT_TEST_HISTORY_SEAL_VERSION,
  SWIFT_TEST_PROFILE,
  SWIFT_TEST_RESULT_LINE_CHARS,
  SWIFT_TEST_RESULT_LINES,
} from './constants'
import { buildStructuredHistorySealSchema } from './historySealSchemas'
import { studyIdSchema } from './legacyStudySchemas'
import {
  nodeRunEntryBase,
  nodeRunOutputEntrySchema,
  nodeRunOutputTruncatedEntrySchema,
  nodeRunSourceEntrySchema,
  nodeRunStopEntrySchema,
} from './nodeServerHistorySchemas'
import { repositoryHashSchema, repositoryPathSchema } from './sourceSchemas'
import { swiftTestConfigSchema } from './swiftTestConfigSchemas'
import {
  declaredRustStopIndexListSchema,
  rustHistoryCommonHeaderFields,
  rustToolVersionSchema,
} from './utils/rustHistoryShared'

/** Swift's version number, which a first release writes with two parts (`6.4`). */
export const swiftVersionSchema = z
  .string()
  .max(32)
  .regex(/^\d+\.\d+(?:\.\d+)?$/)

/**
 * The header of a swift-test history (`swift-tests.v1/<studyId>/header.json`): the run's identity, its question, the project's command, the declared test, the declared stops and the hashes of the cited files. What the build used is the journal's `target` entry.
 * @example swiftTestHistoryHeaderSchema.parse({ formatVersion: 1, profile: 'swift-test', adapter: 'swiftc-command', … })
 */
export const swiftTestHistoryHeaderSchema = z
  .strictObject({
    formatVersion: z.literal(SWIFT_TEST_HISTORY_FORMAT_VERSION),
    profile: z.literal(SWIFT_TEST_PROFILE),
    workspaceKey: repositoryHashSchema,
    studyId: studyIdSchema,
    instanceId: z.uuid(),
    runId: z.uuid(),
    createdAt: z.iso.datetime(),
    question: z.string().min(1).max(MAX_EXPLANATION_CHARS),
    adapter: z.literal('swiftc-command'),
    command: repositoryPathSchema,
    testFile: repositoryPathSchema,
    testName: swiftTestConfigSchema.shape.testName,
    testLine: z.number().int().positive(),
    // The test file's hash stands beside the stops'.
    ...rustHistoryCommonHeaderFields(CONFIGURED_OBSERVATION_LIMIT + 1),
  })
  .refine(
    (value) => value.studyId === `${value.instanceId}_${value.runId}`,
    'Swift test history identity differs from its run.',
  )

/** What the build used, written once right before the program starts. */
const swiftTestTargetEntrySchema = z.strictObject({
  type: z.literal('target'),
  ...nodeRunEntryBase,
  toolchain: z.strictObject({
    swiftVersion: swiftVersionSchema.optional(),
    lldbDapVersion: rustToolVersionSchema.optional(),
  }),
  sourceFileCount: z.number().int().positive(),
})

/** What was observed once the program exited; each text hidden of private roots, masked and cut. */
const swiftTestResultSchema = z.strictObject({
  testReached: z.boolean(),
  testFunction: z.string().min(1).max(SWIFT_TEST_RESULT_LINE_CHARS).optional(),
  exitCode: z.number().int().nullable(),
  testLines: z
    .array(z.string().max(SWIFT_TEST_RESULT_LINE_CHARS))
    .max(SWIFT_TEST_RESULT_LINES),
})

/** How often each declared stop was hit where nothing said whose work it was; no stop is listed without a hit. */
const swiftUnattributedHitsSchema = z
  .array(
    z.strictObject({
      stopIndex: z
        .number()
        .int()
        .min(0)
        .max(CONFIGURED_OBSERVATION_LIMIT - 1),
      hits: z.number().int().positive(),
    }),
  )
  .min(1)
  .max(CONFIGURED_OBSERVATION_LIMIT)

const swiftTestEndEntrySchema = z
  .strictObject({
    type: z.literal('end'),
    ...nodeRunEntryBase,
    kind: z.enum(SWIFT_TEST_END_KINDS),
    result: swiftTestResultSchema.optional(),
    /** Known words only, never a message, so no private path can reach the file. */
    failure: z
      .strictObject({
        code: z.enum(SWIFT_TEST_END_FAILURE_CODES).optional(),
        reason: z.enum(SWIFT_TEST_FAILURE_REASONS).optional(),
      })
      .optional(),
    stopsReached: declaredRustStopIndexListSchema,
    stopsNotReached: declaredRustStopIndexListSchema,
    /** Counted by {@link SwiftTestHistoryWriter} while the program runs, so every end has them, also one no exit made. */
    unattributedHits: swiftUnattributedHitsSchema.optional(),
  })
  .refine(
    (end) =>
      (end.kind === 'exited') === (end.result !== undefined) &&
      (end.kind === 'failed') === (end.failure !== undefined),
    'A Swift test end carries a result exactly when the program exited, and a failure exactly when the run failed.',
  )

/** One entry of a swift-test journal: the shared `output`, `source`, `stop` and `output-truncated` entries, and the profile's own `target` and `end`. */
export const swiftTestHistoryEntrySchema = z.discriminatedUnion('type', [
  nodeRunOutputEntrySchema,
  nodeRunSourceEntrySchema,
  nodeRunStopEntrySchema,
  nodeRunOutputTruncatedEntrySchema,
  swiftTestTargetEntrySchema,
  swiftTestEndEntrySchema,
])

/** The seal of a swift-test history (`sealed.json`). */
export const swiftTestHistorySealSchema = buildStructuredHistorySealSchema(
  SWIFT_TEST_HISTORY_SEAL_VERSION,
  NODE_SERVER_HISTORY_MAX_ENTRIES,
)

export type SwiftTestHistoryHeader = z.infer<
  typeof swiftTestHistoryHeaderSchema
>
export type SwiftTestHistoryHeaderDraft = Omit<
  SwiftTestHistoryHeader,
  'formatVersion'
>
export type SwiftTestHistoryEntry = z.infer<typeof swiftTestHistoryEntrySchema>
export type SwiftTestHistoryEntryInput =
  SwiftTestHistoryEntry extends infer Entry
    ? Entry extends SwiftTestHistoryEntry
      ? Omit<Entry, 'sequence'>
      : never
    : never
export type SwiftTestHistorySeal = z.infer<typeof swiftTestHistorySealSchema>
export type SwiftTestTargetEntry = z.infer<typeof swiftTestTargetEntrySchema>
export type SwiftTestEndEntry = z.infer<typeof swiftTestEndEntrySchema>
export type SwiftTestEndInput = Omit<SwiftTestEndEntry, 'type' | 'sequence'>
/** How often declared stops were hit on a thread that did not hold the test's body, while another thread did: work the test handed on, or another test that ran at the same time. Such a hit is no pause and records no value. */
export type SwiftUnattributedHits = z.infer<typeof swiftUnattributedHitsSchema>
