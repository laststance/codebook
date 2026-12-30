import { z } from 'zod'

import { configuredDescriptorSchema } from './configuredStudySchemas'
import {
  LEARNING_SUMMARY_LIMITS,
  LEARNER_LANGUAGE_NOTE,
  LEARNER_QUESTION_NOTE,
  MAX_EXPLANATION_CHARS,
  NODE_TEST_FACT_PATH_LIMIT_CHARS,
  NODE_TEST_FACT_TYPE_LIMIT_CHARS,
  HISTORY_SHARED_MAX_SEQUENCE,
  NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION,
  NODE_TEST_HISTORY_MAX_ENTRIES,
  NODE_TEST_HISTORY_HEADER_VERSION,
  NODE_TEST_HISTORY_NODE_OPTIONS_HEADER_VERSION,
  NODE_TEST_HISTORY_STOPS_NOT_REACHED_HEADER_VERSION,
  NODE_TEST_HISTORY_VERSION,
  NODE_TEST_LEARNING_DECISION_VERSION,
  NODE_TEST_LEARNING_MATERIAL_VERSION,
  NODE_TEST_READER_POSITION_VERSION,
  REPOSITORY_PATH_LIMIT_CHARS,
  REPOSITORY_LITERAL_LIMIT_CHARS,
  NODE_TEST_PROFILE,
} from './constants'
import type { OneBasedLine } from './domainTypes'
import {
  learningParticipantsSchema,
  learningStepsSchema,
} from './learningSummarySchemas'
import { studyIdSchema } from './legacyStudySchemas'
import { nodeTestConfigSchema } from './nodeTestConfigSchemas'
import {
  NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION,
  NODE_TEST_HISTORY_ADDED_FACTS_HEADER_VERSION,
} from './nodeTestNativeConstants'
import { NODE_TEST_HISTORY_PACKAGE_RUNNER_HEADER_VERSION } from './packageTestRunnerConstants'
import { replayDebugSnapshotSchema } from './replayDebugSchemas'
import { repositoryHashSchema } from './sourceSchemas'
import { learningSummaryIssues } from './utils/learningSummaryIssues'
import { nodeTestHistoryHeaderVersionOf } from './utils/nodeTestHistoryHeaderVersion'
import { ownTimeoutFactSchema } from './utils/ownTimeoutFact'

const elapsed = z.number().finite().nonnegative()
const base = {
  sequence: z.number().int().positive().max(NODE_TEST_HISTORY_MAX_ENTRIES),
  elapsedMs: elapsed,
}
const source = z.strictObject({
  path: z.string().min(1).max(REPOSITORY_PATH_LIMIT_CHARS),
  hash: repositoryHashSchema,
  line: z.number().int().positive(),
  column: z.number().int().positive(),
})
const fact = z.strictObject({
  path: z.string().min(1).max(NODE_TEST_FACT_PATH_LIMIT_CHARS),
  mode: z.enum(['value', 'type']),
  display: z.string().max(REPOSITORY_LITERAL_LIMIT_CHARS),
  type: z.string().max(NODE_TEST_FACT_TYPE_LIMIT_CHARS).optional(),
})

// The declared stops, by index, between the captured stop before this entry and the entry itself, which the run went on without because the debugger could not place them (API 1.68); only a history whose header was raised to 7 holds it, and a gap in the stop indexes is valid only where it names every missing one.
const stopsNotReached = z
  .array(
    z.strictObject({
      declaredIndex: z.number().int().positive().max(7),
      reason: z.string().min(1).max(1_024),
    }),
  )
  .min(1)
  .max(7)
  .optional()

/**
 * The header of a node-test history: the run's identity, the configuration it ran, its book descriptor and the extension build that wrote it.
 * `version` follows the configuration's runner: 1 (a history saved before recorded caller locations) and 2 hold a Vitest run, 3 a Bun test run, and 4 a `node-native` (`node --test`) run, 5 one that declares `nodeOptions` ({@link nodeTestHistoryHeaderVersionOf}), raised to 6 before the first entry that holds a fact older builds do not know ({@link NODE_TEST_HISTORY_ADDED_FACTS_HEADER_VERSION}), and to 7 before the first entry that names a declared stop the run went on without ({@link NODE_TEST_HISTORY_STOPS_NOT_REACHED_HEADER_VERSION}); older Codebook builds skip unknown newer versions and keep their files on disk. A `jest` or `mocha` run has 8 from its start, which holds every one of these facts.
 * @example nodeTestHistoryHeaderSchema.parse({ version: 4, profile: 'node-test', configuration: { adapter: 'node-native', … }, … })
 */
export const nodeTestHistoryHeaderSchema = z
  .strictObject({
    version: z.union([
      z.literal(NODE_TEST_HISTORY_VERSION),
      z.literal(NODE_TEST_HISTORY_HEADER_VERSION),
      z.literal(NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION),
      z.literal(NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION),
      z.literal(NODE_TEST_HISTORY_NODE_OPTIONS_HEADER_VERSION),
      z.literal(NODE_TEST_HISTORY_ADDED_FACTS_HEADER_VERSION),
      z.literal(NODE_TEST_HISTORY_STOPS_NOT_REACHED_HEADER_VERSION),
      z.literal(NODE_TEST_HISTORY_PACKAGE_RUNNER_HEADER_VERSION),
    ]),
    profile: z.literal(NODE_TEST_PROFILE),
    workspaceKey: repositoryHashSchema,
    studyId: studyIdSchema,
    instanceId: z.uuid(),
    runId: z.uuid(),
    createdAt: z.iso.datetime(),
    configurationHash: repositoryHashSchema,
    configuration: nodeTestConfigSchema,
    descriptor: configuredDescriptorSchema,
    sourceBuild: z.strictObject({
      revision: z.string().min(1).max(1_024),
      dirty: z.boolean(),
      sourceHash: repositoryHashSchema,
    }),
  })
  .refine(
    (value) => value.studyId === `${value.instanceId}_${value.runId}`,
    'Node history identity differs from its run.',
  )
  .refine(
    (value) =>
      // The version follows the runner; a Vitest run may also keep the first version, written before recorded caller locations.
      value.version === nodeTestHistoryHeaderVersionOf(value.configuration) ||
      (value.version === NODE_TEST_HISTORY_VERSION &&
        value.configuration.adapter === 'vitest-node') ||
      // Raised for a fact older builds do not know, or for a stop the run went on without, whichever runner's header it was.
      value.version === NODE_TEST_HISTORY_ADDED_FACTS_HEADER_VERSION ||
      value.version === NODE_TEST_HISTORY_STOPS_NOT_REACHED_HEADER_VERSION,
    'Node test history header 4 belongs to adapter node-native, header 5 to adapter node-native with nodeOptions, header 3 to adapter bun-test, headers 1 and 2 to adapter vitest-node, header 8 to adapters jest and mocha, and headers 6 and 7 to any of the others.',
  )

export const nodeTestHistoryEntrySchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('output'),
    ...base,
    outputSequence: z
      .number()
      .int()
      .positive()
      .max(NODE_TEST_HISTORY_MAX_ENTRIES),
    channel: z.enum(['stdout', 'stderr']),
    text: z.string().min(1).max(4_096),
  }),
  z.strictObject({
    type: z.literal('stop'),
    ...base,
    index: z.number().int().nonnegative().max(7),
    source,
    frame: z.strictObject({
      name: z.string().max(2_048),
      line: z.number().int().positive(),
      column: z.number().int().positive(),
    }),
    facts: z.array(fact).max(10),
    debuggerSnapshot: replayDebugSnapshotSchema,
    // A Vitest test history never holds it: by this stop the run could not attribute its stops to the cited test (a test window it could not confirm, or a second / non-matching test the runner entered), so no stop of the history is citable while it has no seal; once sealed, the seal's unattributedStops decides.
    unattributed: z
      .strictObject({ reason: z.string().min(1).max(1_024) })
      .optional(),
    // Only a node-native test history with a raised header holds it: the stopped work has no async context of its own and counts because it ran while the cited test, and only that test, ran; a stop without it ran in the test's own work.
    attribution: z.literal('timing').optional(),
    // Only a test with a timeout of its own holds it, in a history with a raised header.
    ownTimeout: ownTimeoutFactSchema.optional(),
    stopsNotReached,
  }),
  z.strictObject({
    type: z.literal('result'),
    ...base,
    exitCode: z.number().int().nullable(),
    signal: z.string().max(32).nullable(),
    outputTail: z.string().max(32_768),
    // A Vitest test history never holds it: the runner's report showed the cited test failed although the process exited with code 0, so the result reads failed beside that exit code.
    reportStatus: z.literal('failed').optional(),
    stopsNotReached,
  }),
  // A Vitest test history never holds it, a storage-only entry that no learning step cites and no test replay shows: here the run withdrew its stops' attribution to the cited test (a test window it could not confirm, a second / non-matching test the runner entered, or a runner report that refused the cited test), journaled as soon as the run saw it, so no stop of the history is citable while it has no seal; once sealed, the seal's unattributedStops decides.
  z.strictObject({
    type: z.literal('stops-unattributed'),
    ...base,
    reason: z.string().min(1).max(1_024),
  }),
])

export const nodeTestHistorySealSchema = z.strictObject({
  version: z.literal(NODE_TEST_HISTORY_VERSION),
  studyId: studyIdSchema,
  entryCount: z.number().int().nonnegative().max(NODE_TEST_HISTORY_MAX_ENTRIES),
  journalBytes: z.number().int().nonnegative().max(8_388_608),
  journalHash: repositoryHashSchema,
  status: z.enum(['complete', 'partial']),
  endedAt: z.iso.datetime(),
  reason: z.string().max(1_024).optional(),
  // Only a partial Bun (header 3) or node-native (header 4 or 5) test history with a stop holds it: Codebook could not attribute its stops to the cited test (its test report could not confirm that exactly the cited test ran, or the run withdrew the attribution at a pause), so no stop is the cited test's observation; `reason` names why.
  unattributedStops: z
    .strictObject({ reason: z.string().min(1).max(1_024) })
    .optional(),
})

export const nodeTestHistoryIndexSchema = z.strictObject({
  header: nodeTestHistoryHeaderSchema,
  entries: z
    .array(nodeTestHistoryEntrySchema)
    .max(NODE_TEST_HISTORY_MAX_ENTRIES),
  seal: nodeTestHistorySealSchema.optional(),
  status: z.enum(['recording', 'complete', 'partial', 'interrupted']),
  reason: z.string().max(1_024).optional(),
})

export const nodeTestHistoryReaderPositionSchema = z.strictObject({
  version: z.literal(NODE_TEST_READER_POSITION_VERSION),
  studyId: studyIdSchema,
  // Shared by the three stores, so it takes the largest profile's bound; the store checks the sequence exists in the one history.
  sequence: z.number().int().positive().max(HISTORY_SHARED_MAX_SEQUENCE),
  updatedAt: z.iso.datetime(),
})

export const nodeTestHistoryLearningDecisionSchema = z.strictObject({
  version: z.literal(NODE_TEST_LEARNING_DECISION_VERSION),
  studyId: studyIdSchema,
  understood: z.boolean(),
  at: z.iso.datetime(),
})

/** A learning-material step's id; the Study pane names the step the learner chose with it (DS21). */
export const nodeLearningStepIdSchema = z
  .string()
  .min(1)
  .max(LEARNING_SUMMARY_LIMITS.identifierChars)
  .regex(/^[a-zA-Z0-9_-]+$/)
const nodeLearningReferenceSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('stop'),
    sequence: base.sequence,
    sourceHash: repositoryHashSchema,
  }),
  z.strictObject({
    type: z.literal('output'),
    sequence: base.sequence,
    channel: z.enum(['stdout', 'stderr']),
  }),
  z.strictObject({ type: z.literal('result'), sequence: base.sequence }),
])
/**
 * Builds a learning material's content schema around the references one history profile lets a step cite: the question, title, summary, participants and evidence-classified steps are the same for every profile.
 * Called for the node-test profile here and for the node-server profile by {@link nodeServerLearningMaterialContentSchema}.
 * @param reference - The profile's step reference schema.
 * @param referenceDescription - The sentence the published tool schema carries for a step's `reference`.
 * @param referenceHint - What a step without a reference is told to give.
 * @returns The content schema.
 * @example const schema = buildNodeLearningMaterialContentSchema(nodeLearningReferenceSchema, 'Required for …', 'Give it the reference …')
 */
export function buildNodeLearningMaterialContentSchema<
  Reference extends z.ZodType,
>(reference: Reference, referenceDescription: string, referenceHint: string) {
  return z
    .strictObject({
      question: z
        .string()
        .min(1)
        .max(MAX_EXPLANATION_CHARS)
        .describe(LEARNER_QUESTION_NOTE),
      title: z
        .string()
        .min(1)
        .max(LEARNING_SUMMARY_LIMITS.titleChars)
        .describe(LEARNER_LANGUAGE_NOTE),
      summary: z
        .string()
        .min(1)
        .max(MAX_EXPLANATION_CHARS)
        .describe(LEARNER_LANGUAGE_NOTE),
      participants: learningParticipantsSchema(nodeLearningStepIdSchema),
      steps: learningStepsSchema(
        nodeLearningStepIdSchema,
        reference.optional().describe(referenceDescription),
      ),
    })
    .superRefine((value, context) => {
      // Each broken rule is its own issue at the offending element, as for a configured learning summary.
      for (const issue of learningSummaryIssues(
        value,
        'content',
        referenceHint,
      ))
        context.addIssue({ code: 'custom', ...issue })
    })
    .refine(
      (value) =>
        Buffer.byteLength(JSON.stringify(value), 'utf8') <=
        LEARNING_SUMMARY_LIMITS.bytes,
      'Node learning material exceeds its total byte limit.',
    )
}

export const nodeTestLearningMaterialContentSchema =
  buildNodeLearningMaterialContentSchema(
    nodeLearningReferenceSchema,
    'Required for an observed or source-derived step: a stop, an output or the result of this history by its sequence number (a stop with its sourceHash, an output with its channel); omit it only for an unknown step.',
    'Give it the reference of a stop, an output or the result of this history ({type, sequence}, with sourceHash for a stop and channel for an output), or label it unknown.',
  )
export const nodeTestLearningMaterialSchema = z.strictObject({
  version: z.literal(NODE_TEST_LEARNING_MATERIAL_VERSION),
  studyId: studyIdSchema,
  revision: z.number().int().positive(),
  updatedAt: z.iso.datetime(),
  content: nodeTestLearningMaterialContentSchema,
})

export type NodeTestHistorySeal = z.infer<typeof nodeTestHistorySealSchema>
export type NodeTestHistoryHeader = z.infer<typeof nodeTestHistoryHeaderSchema>
export type NodeTestHistoryEntry = z.infer<typeof nodeTestHistoryEntrySchema>
/**
 * A recorded stop of a test's history, the only entry that holds captured source and the debugger's state.
 * Made by the history's writer when the test pauses at a declared stop.
 * @example { type: 'stop', sequence: 4, source: { path: 'src/cart.ts', line: 12, … }, … }
 */
export type NodeTestHistoryStop = Extract<
  NodeTestHistoryEntry,
  { type: 'stop' }
> & {
  /** The line it was declared on, where the debugger put it on a later line of its statement. No journal holds it: an opened replay takes it from its header ({@link testReplayHistoryOf}). */
  declaredLine?: OneBasedLine
}
export type NodeTestHistoryIndex = Omit<
  z.infer<typeof nodeTestHistoryIndexSchema>,
  'entries'
> & {
  entries: (
    Exclude<NodeTestHistoryEntry, { type: 'stop' }> | NodeTestHistoryStop
  )[]
}
export type NodeTestHistoryReaderPosition = z.infer<
  typeof nodeTestHistoryReaderPositionSchema
>
export type NodeTestHistoryLearningDecision = z.infer<
  typeof nodeTestHistoryLearningDecisionSchema
>
export type NodeTestLearningMaterialContent = z.infer<
  typeof nodeTestLearningMaterialContentSchema
>
export type NodeTestLearningMaterial = z.infer<
  typeof nodeTestLearningMaterialSchema
>
