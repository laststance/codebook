import { z } from 'zod'

import {
  CONFIGURED_OBSERVATION_LIMIT,
  MAX_EXPLANATION_CHARS,
  NODE_SERVER_HISTORY_MAX_ENTRIES,
  NODE_SERVER_HISTORY_MAX_STOPS,
  BASH_SCRIPT_END_FAILURE_CODES,
  BASH_SCRIPT_END_KINDS,
  BASH_SCRIPT_FAILURE_REASONS,
  BASH_SCRIPT_HISTORY_FORMAT_VERSION,
  BASH_SCRIPT_HISTORY_SEAL_VERSION,
  BASH_SCRIPT_PROFILE,
  BASH_SCRIPT_STOPPERS,
  BASH_FIRST_LINE_MAX_CHARS,
  BASH_STOP_DOUBTS,
  BASH_VERSION_MAX_CHARS,
} from './constants'
import { buildStructuredHistorySealSchema } from './historySealSchemas'
import { studyIdSchema } from './legacyStudySchemas'
import { nodePackageFolderSchema } from './nodeLaunchSchemas'
import { NODE_SCRIPT_MAX_ARGS } from './nodeScriptArgsConstants'
import {
  nodeRunEntryBase,
  nodeRunOutputEntrySchema,
  nodeRunOutputTruncatedEntrySchema,
  nodeRunSourceEntrySchema,
  nodeRunStopEntrySchema,
} from './nodeServerHistorySchemas'
import { repositoryHashSchema, repositoryPathSchema } from './sourceSchemas'
import {
  declaredRustStopIndexListSchema,
  hasMatchingRunEnd,
  recordedRunFailureSchema,
  rustHistoryCommonHeaderFields,
} from './utils/rustHistoryShared'

/** The codes a process can end with. */
const exitCodeSchema = z.number().int().min(0).max(255)

/** How Bash names its version: `3.2.57(1)-release`. */
export const bashVersionSchema = z
  .string()
  .max(BASH_VERSION_MAX_CHARS)
  .regex(/^\d+\.\d+[\w.()-]*$/)

/**
 * The header of a bash-script history (`bash-scripts.v1/<studyId>/header.json`): the run's identity, its question, the script, its folder, how many arguments it got (never their values), the exit code it should end with, the declared stops and the hashes of the cited files. Which Bash ran it is the journal's `target` entry.
 * @example bashScriptHistoryHeaderSchema.parse({ formatVersion: 1, profile: 'bash-script', adapter: 'bash', … })
 */
export const bashScriptHistoryHeaderSchema = z
  .strictObject({
    formatVersion: z.literal(BASH_SCRIPT_HISTORY_FORMAT_VERSION),
    profile: z.literal(BASH_SCRIPT_PROFILE),
    workspaceKey: repositoryHashSchema,
    studyId: studyIdSchema,
    instanceId: z.uuid(),
    runId: z.uuid(),
    createdAt: z.iso.datetime(),
    question: z.string().min(1).max(MAX_EXPLANATION_CHARS),
    adapter: z.literal('bash'),
    script: repositoryPathSchema,
    cwd: nodePackageFolderSchema,
    argCount: z.number().int().min(0).max(NODE_SCRIPT_MAX_ARGS),
    expectedExitCode: exitCodeSchema,
    ...rustHistoryCommonHeaderFields(CONFIGURED_OBSERVATION_LIMIT),
  })
  .refine(
    (value) => value.studyId === `${value.instanceId}_${value.runId}`,
    'Bash script history identity differs from its run.',
  )

/** Which Bash ran the script, written once it reached the debugger and before the script's first line. */
const bashScriptTargetEntrySchema = z.strictObject({
  type: z.literal('target'),
  ...nodeRunEntryBase,
  bashVersion: bashVersionSchema.optional(),
  firstLine: z.string().max(BASH_FIRST_LINE_MAX_CHARS),
})

/** How the script ended by itself, beside the code the article expects. */
const bashScriptResultSchema = z.strictObject({
  exitCode: exitCodeSchema,
  expectedExitCode: exitCodeSchema,
})

const bashScriptEndEntrySchema = z
  .strictObject({
    type: z.literal('end'),
    ...nodeRunEntryBase,
    kind: z.enum(BASH_SCRIPT_END_KINDS),
    result: bashScriptResultSchema.optional(),
    /** Who stopped the run; present exactly for `stopped`. */
    stoppedBy: z.enum(BASH_SCRIPT_STOPPERS).optional(),
    failure: recordedRunFailureSchema(
      BASH_SCRIPT_END_FAILURE_CODES,
      BASH_SCRIPT_FAILURE_REASONS,
    ).optional(),
    stopsReached: declaredRustStopIndexListSchema,
    stopsNotReached: declaredRustStopIndexListSchema,
    /** The stops not reached that could not be shown for certain, each with the word that says why. */
    stopsDeclined: z
      .array(
        z.strictObject({
          stopIndex: z
            .number()
            .int()
            .nonnegative()
            .max(NODE_SERVER_HISTORY_MAX_STOPS - 1),
          doubt: z.enum(BASH_STOP_DOUBTS),
        }),
      )
      .max(NODE_SERVER_HISTORY_MAX_STOPS)
      .optional(),
  })
  .refine(
    (end) =>
      hasMatchingRunEnd(end) &&
      (end.kind === 'stopped') === (end.stoppedBy !== undefined),
    'A Bash script end carries a result exactly when the script ended by itself, a failure exactly when the run failed, and who stopped it exactly when it was stopped.',
  )

/** One entry of a bash-script journal: the shared `output`, `source`, `stop` and `output-truncated` entries, and the profile's own `target` and `end`. */
export const bashScriptHistoryEntrySchema = z.discriminatedUnion('type', [
  nodeRunOutputEntrySchema,
  nodeRunSourceEntrySchema,
  nodeRunStopEntrySchema,
  nodeRunOutputTruncatedEntrySchema,
  bashScriptTargetEntrySchema,
  bashScriptEndEntrySchema,
])

/** The seal of a bash-script history (`sealed.json`). */
export const bashScriptHistorySealSchema = buildStructuredHistorySealSchema(
  BASH_SCRIPT_HISTORY_SEAL_VERSION,
  NODE_SERVER_HISTORY_MAX_ENTRIES,
)

export type BashScriptHistoryHeader = z.infer<
  typeof bashScriptHistoryHeaderSchema
>
export type BashScriptHistoryHeaderDraft = Omit<
  BashScriptHistoryHeader,
  'formatVersion'
>
export type BashScriptHistoryEntry = z.infer<
  typeof bashScriptHistoryEntrySchema
>
export type BashScriptHistoryEntryInput =
  BashScriptHistoryEntry extends infer Entry
    ? Entry extends BashScriptHistoryEntry
      ? Omit<Entry, 'sequence'>
      : never
    : never
export type BashScriptHistorySeal = z.infer<typeof bashScriptHistorySealSchema>
export type BashScriptTargetEntry = z.infer<typeof bashScriptTargetEntrySchema>
export type BashScriptEndEntry = z.infer<typeof bashScriptEndEntrySchema>
export type BashScriptEndInput = Omit<BashScriptEndEntry, 'type' | 'sequence'>
