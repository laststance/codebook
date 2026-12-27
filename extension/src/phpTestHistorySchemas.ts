import { z } from 'zod'

import {
  CONFIGURED_OBSERVATION_LIMIT,
  MAX_EXPLANATION_CHARS,
  NODE_SERVER_HISTORY_MAX_ENTRIES,
  NODE_SERVER_HISTORY_MAX_STOPS,
  PHP_DATA_SET_MAX_CHARS,
  PHP_NAME_MAX_CHARS,
  PHP_TEST_END_FAILURE_CODES,
  PHP_TEST_FAILURE_REASONS,
  PHP_TEST_HISTORY_FORMAT_VERSION,
  PHP_TEST_HISTORY_SEAL_VERSION,
  PHP_TEST_NAME_LIMIT_CHARS,
  PHP_TEST_PROFILE,
  PHP_VERSION_MAX_CHARS,
  PHPUNIT_RUNNERS,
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
import { repositoryHashSchema, repositoryPathSchema } from './sourceSchemas'
import {
  debuggedRunEndFields,
  exitCodeSchema,
  hasMatchingDebuggedRunEnd,
} from './utils/debuggedRunHistory'
import { rustHistoryCommonHeaderFields } from './utils/rustHistoryShared'

/** How PHP, Xdebug and PHPUnit name their versions: `8.5.13`, `3.5.3`, `13.5-dev`, `8.4.1-1+ubuntu24.04.1+deb.sury.org+1`. */
export const phpVersionSchema = z
  .string()
  .max(PHP_VERSION_MAX_CHARS)
  .regex(/^\d+\.\d+[\w.+~-]*$/)

/**
 * The header of a php-test history (`php-tests.v1/<studyId>/header.json`): the run's identity, its question, the test, the folder PHPUnit started in, the exit code it should end with, the declared stops and the hashes of the cited files. Which PHP ran it is the journal's `target` entry.
 * @example phpTestHistoryHeaderSchema.parse({ formatVersion: 1, profile: 'php-test', adapter: 'phpunit', … })
 */
export const phpTestHistoryHeaderSchema = z
  .strictObject({
    formatVersion: z.literal(PHP_TEST_HISTORY_FORMAT_VERSION),
    profile: z.literal(PHP_TEST_PROFILE),
    adapter: z.literal('phpunit'),
    workspaceKey: repositoryHashSchema,
    studyId: studyIdSchema,
    instanceId: z.uuid(),
    runId: z.uuid(),
    createdAt: z.iso.datetime(),
    question: z.string().min(1).max(MAX_EXPLANATION_CHARS),
    packageRoot: nodePackageFolderSchema,
    testFile: repositoryPathSchema,
    testName: z.string().min(1).max(PHP_TEST_NAME_LIMIT_CHARS),
    expectedExitCode: exitCodeSchema,
    ...rustHistoryCommonHeaderFields(CONFIGURED_OBSERVATION_LIMIT),
  })
  .refine(
    (value) => value.studyId === `${value.instanceId}_${value.runId}`,
    'PHP test history identity differs from its run.',
  )

/** What ran the test, written once PHP reached the debugger and before its first statement. */
const phpTestTargetEntrySchema = z.strictObject({
  type: z.literal('target'),
  ...nodeRunEntryBase,
  phpVersion: phpVersionSchema.optional(),
  xdebugVersion: phpVersionSchema.optional(),
  phpunitVersion: phpVersionSchema.optional(),
  runner: z.enum(PHPUNIT_RUNNERS),
  /** The class with its namespace. */
  testClass: z.string().min(1).max(PHP_NAME_MAX_CHARS),
})

/** A stop of the test, with the data set it was reached in. */
const phpTestStopEntrySchema = nodeRunStopEntrySchema.extend({
  /** As PHPUnit names it: `"one tea"` or `#0`; absent for a test without a data provider. */
  dataSet: z.string().min(1).max(PHP_DATA_SET_MAX_CHARS).optional(),
})

const phpTestEndEntrySchema = z
  .strictObject({
    type: z.literal('end'),
    ...nodeRunEntryBase,
    ...debuggedRunEndFields(
      PHP_TEST_END_FAILURE_CODES,
      PHP_TEST_FAILURE_REASONS,
    ),
    /** The declared stops the program also ran over outside the chosen test, each with how often. */
    stopsPassed: z
      .array(
        z.strictObject({
          stopIndex: z
            .number()
            .int()
            .nonnegative()
            .max(NODE_SERVER_HISTORY_MAX_STOPS - 1),
          count: z.number().int().positive(),
        }),
      )
      .min(1)
      .max(NODE_SERVER_HISTORY_MAX_STOPS)
      .optional(),
    /** PHP ended without telling its debugger, so a stop may have been run over unseen. */
    isEndUnseen: z.literal(true).optional(),
  })
  .refine(
    hasMatchingDebuggedRunEnd,
    'A PHP test end carries a result exactly when PHPUnit ended by itself, a failure exactly when the run failed, and who stopped it exactly when it was stopped.',
  )

/** One entry of a php-test journal: the shared `output`, `source` and `output-truncated` entries, and the profile's own `target`, `stop` and `end`. */
export const phpTestHistoryEntrySchema = z.discriminatedUnion('type', [
  nodeRunOutputEntrySchema,
  nodeRunSourceEntrySchema,
  phpTestStopEntrySchema,
  nodeRunOutputTruncatedEntrySchema,
  phpTestTargetEntrySchema,
  phpTestEndEntrySchema,
])

/** The seal of a php-test history (`sealed.json`). */
export const phpTestHistorySealSchema = buildStructuredHistorySealSchema(
  PHP_TEST_HISTORY_SEAL_VERSION,
  NODE_SERVER_HISTORY_MAX_ENTRIES,
)

export type PhpTestHistoryHeader = z.infer<typeof phpTestHistoryHeaderSchema>
export type PhpTestHistoryEntry = z.infer<typeof phpTestHistoryEntrySchema>
export type PhpTestHistorySeal = z.infer<typeof phpTestHistorySealSchema>
export type PhpTestTargetEntry = z.infer<typeof phpTestTargetEntrySchema>
export type PhpTestStopEntry = z.infer<typeof phpTestStopEntrySchema>
export type PhpTestEndEntry = z.infer<typeof phpTestEndEntrySchema>
