import {
  NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION,
  NODE_TEST_HISTORY_DIRECTORY,
  NODE_TEST_HISTORY_LIMIT_BYTES,
  NODE_TEST_HISTORY_SEAL_LIMIT_BYTES,
  NODE_TEST_LEARNING_MATERIAL_VERSION,
} from './constants'
import type { HistoryStorageDescriptor } from './historyStorageDescriptor'
import {
  nodeTestHistoryHeaderSchema,
  nodeTestHistoryIndexSchema,
  nodeTestHistorySealSchema,
  nodeTestLearningMaterialContentSchema,
  nodeTestLearningMaterialSchema,
  type NodeTestHistoryHeader,
  type NodeTestHistoryIndex,
  type NodeTestHistorySeal,
  type NodeTestLearningMaterialContent,
} from './nodeTestHistorySchemas'
import type {
  NodeTestHistorySummary,
  NodeTestHistoryTypes,
} from './nodeTestHistoryTypes'
import { NodeTestHistoryWriter } from './nodeTestHistoryWriter'
import { NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION } from './nodeTestNativeConstants'
import { assertNodeLearningCitations } from './utils/assertNodeLearningCitations'
import { describeNodeTestResult } from './utils/describeNodeTestResult'
import { journaledStopWithdrawal } from './utils/journaledStopWithdrawal'
import {
  listMissingNodeExplanations,
  type NodeLearningExplanationPart,
  type NodeLearningNeeds,
} from './utils/listMissingNodeExplanations'
import { listMissingNodeLearning } from './utils/listMissingNodeLearning'
import { nodeTestHistoryHeaderVersionOf } from './utils/nodeTestHistoryHeaderVersion'
import { nodeTestResultKind } from './utils/nodeTestResultKind'
import { NODE_TEST_SCAN_RULES } from './utils/recordingJournalScan'

/**
 * Starts a test history's summary from its header, with nothing counted yet; the store fills in what the verified journal says, and an unavailable history keeps these values.
 * @param header - The history's header.
 * @returns A summary with the header's identity, the cited test, no result and no learning.
 * @example emptyNodeTestSummary(header).verdict // => 'No result recorded'
 */
function emptyNodeTestSummary(
  header: NodeTestHistoryHeader,
): NodeTestHistorySummary {
  return {
    studyId: header.studyId,
    createdAt: header.createdAt,
    profile: header.profile,
    status: 'partial',
    verification: 'unavailable',
    testFile: header.configuration.testFile,
    ...(header.configuration.testTitles
      ? { testTitles: header.configuration.testTitles }
      : {}),
    verdict: 'No result recorded',
    testResult: 'none',
    stopCount: 0,
    explainedStopCount: 0,
    learningCoverage: 'none',
    learningMissing: [],
    captureMissing: [],
    materialRevision: 0,
  }
}

/**
 * Counts the stops a test history's learning material explains, for a summary's `explainedStopCount`: the stops the history asks to explain less those still missing a step; called by the descriptor's `summarize` and `applyMaterial`.
 * A stop the seal attributes to no test, or before the seal the journal's withdrawal ({@link journaledStopWithdrawal}), is never asked for (no step may cite it, F3), so it never counts as explained, whatever a step saved before cites.
 * @param needs - The stops and the result the history asks the material to explain.
 * @param missing - The explanations the material still lacks.
 * @returns How many of the asked stops have a step.
 * @example explainedStopCountOf({ stopSequences: [2, 5] }, [{ kind: 'stop', stop: 2 }]) // => 1
 */
function explainedStopCountOf(
  needs: NodeLearningNeeds,
  missing: readonly NodeLearningExplanationPart[],
): number {
  return (
    needs.stopSequences.length -
    missing.filter((part) => part.kind === 'stop').length
  )
}

/**
 * Refuses a seal that attributes a history's stops to no test where no such run can have ended: only a partial Bun (header 3) or Node-native (header 4) test history that holds a stop carries the mark (F3); called by the descriptor's `verifySeal`.
 * @param seal - The history's seal.
 * @param header - The history's header.
 * @param stopCount - How many stops the verified entries hold.
 * @throws When the mark stands on a complete seal, on a Vitest history (header 1 or 2) or on a history without a stop.
 * @example assertUnattributedStopsMark(seal, header, 1) // returns for a partial header 3 or 4 history that marks its one stop
 */
function assertUnattributedStopsMark(
  seal: NodeTestHistorySeal,
  header: NodeTestHistoryHeader,
  stopCount: number,
): void {
  const supportsUnattributed =
    header.version === NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION ||
    header.version === NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION
  if (
    seal.unattributedStops &&
    (seal.status !== 'partial' || !supportsUnattributed || stopCount === 0)
  )
    throw new Error(
      'Sealed Node history attributes stops to no test that no such run can have left.',
    )
}

/**
 * The node-test profile's storage descriptor: today's folder, header, entries, seal, order rules and summary, unchanged. {@link NodeTestHistoryStore} uses it unless it is given another, so existing callers and histories need no edit.
 * @example new NodeTestHistoryStore(directory, workspaceKey) // uses this descriptor
 */
export const nodeTestStorageDescriptor: HistoryStorageDescriptor<NodeTestHistoryTypes> =
  {
    profile: 'node-test',
    directoryName: NODE_TEST_HISTORY_DIRECTORY,
    removable: true,
    journalLimitBytes: NODE_TEST_HISTORY_LIMIT_BYTES,
    sealLimitBytes: NODE_TEST_HISTORY_SEAL_LIMIT_BYTES,
    words: {
      interruptedPrefix: 'Interrupted Node history after its verified prefix:',
      noSeal: 'Node test history has no verified final seal.',
      subject: 'Node history',
    },
    learningMaterial: {
      parseMaterial: (value) => nodeTestLearningMaterialSchema.parse(value),
      parseContent: (value) =>
        nodeTestLearningMaterialContentSchema.parse(value),
      buildMaterial: (input) =>
        nodeTestLearningMaterialSchema.parse({
          version: NODE_TEST_LEARNING_MATERIAL_VERSION,
          ...input,
        }),
      assertCitations: (content, citable, lead) =>
        assertNodeLearningCitations(content, citable, { lead }),
    },
    stampHeader: (input) => ({
      ...input,
      // A Bun test run is written as header 3, which Codebook 0.2.151 and older skip and keep; a Vitest run keeps header 2.
      version: nodeTestHistoryHeaderVersionOf(input.configuration),
    }),
    parseHeader: (value) => nodeTestHistoryHeaderSchema.parse(value),
    parseSeal: (value) => nodeTestHistorySealSchema.parse(value),
    parseIndex: (value) => nodeTestHistoryIndexSchema.parse(value),
    scanRules: NODE_TEST_SCAN_RULES,
    // A Bun run's journaled withdrawal reaches the citations of a history without a seal by the summary's own rule.
    unsealedStopWithdrawal: journaledStopWithdrawal,
    createWriter: (directory, header, onClosed) =>
      new NodeTestHistoryWriter(directory, header, onClosed),
    verifySeal: ({ seal, header, entries, progress, hasIncompleteLine }) => {
      if (
        hasIncompleteLine ||
        seal.entryCount !== entries.length ||
        (seal.status === 'complete' &&
          (!progress.hasResult ||
            !progress.passingResult ||
            progress.stopCount !==
              1 + (header.configuration.additionalStops?.length ?? 0)))
      )
        throw new Error(
          'Sealed Node history does not contain its required passing result and ordered stops.',
        )
      assertUnattributedStopsMark(seal, header, progress.stopCount)
    },
    emptySummary: emptyNodeTestSummary,
    summarize({
      history,
      materialContent,
      materialRevision,
    }: {
      history: Pick<
        NodeTestHistoryIndex,
        'header' | 'entries' | 'status' | 'reason' | 'seal'
      >
      materialContent?: NodeTestLearningMaterialContent
      materialRevision?: number
    }) {
      const missing = listMissingNodeLearning(history, materialContent)
      const result = history.entries.find((entry) => entry.type === 'result')
      const stops = history.entries.filter((entry) => entry.type === 'stop')
      const summary: NodeTestHistorySummary = {
        ...emptyNodeTestSummary(history.header),
        status: history.status,
        ...(history.reason ? { reason: history.reason } : {}),
        verification: 'verified',
        verdict: describeNodeTestResult(result),
        testResult: nodeTestResultKind(result),
        stopCount: stops.length,
        // Only a stop the history asks to explain can be explained: one attributed to no test never is.
        explainedStopCount: explainedStopCountOf(
          missing.needs,
          missing.explanations,
        ),
        learningCoverage: missing.coverage,
        learningMissing: missing.explanations,
        captureMissing: missing.capture,
        materialRevision: materialRevision ?? 0,
      }
      return { summary, needs: missing.needs }
    },
    applyMaterial({
      summary,
      needs,
      materialContent,
      materialRevision,
    }: {
      summary: NodeTestHistorySummary
      needs: NodeLearningNeeds
      materialContent?: NodeTestLearningMaterialContent
      materialRevision: number
    }) {
      const { missing, coverage } = listMissingNodeExplanations(
        needs,
        materialContent,
      )
      return {
        ...summary,
        explainedStopCount: explainedStopCountOf(needs, missing),
        learningCoverage: coverage,
        learningMissing: missing,
        materialRevision,
      }
    },
  }
