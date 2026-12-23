import {
  NODE_SERVER_HISTORY_LIMIT_BYTES,
  NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES,
  SWIFT_TEST_HISTORY_DIRECTORY,
  SWIFT_TEST_HISTORY_FORMAT_VERSION,
} from './constants'
import type { HistoryStorageDescriptor } from './historyStorageDescriptor'
import {
  buildNodeRunLearningCodec,
  citedSequencesOf,
  summarizeRunEvidence,
  verifyRunSeal,
} from './nodeRunStorageParts'
import {
  nodeScriptLearningMaterialContentSchema,
  nodeScriptLearningMaterialSchema,
} from './nodeScriptLearningSchemas'
import {
  type SwiftTestHistoryEntry,
  swiftTestHistoryEntrySchema,
  type SwiftTestHistoryHeader,
  swiftTestHistoryHeaderSchema,
  swiftTestHistorySealSchema,
} from './swiftTestHistorySchemas'
import type {
  SwiftTestHistorySummary,
  SwiftTestHistoryTypes,
} from './swiftTestHistoryTypes'
import { SwiftTestHistoryWriter } from './swiftTestHistoryWriter'
import { evaluateNodeScriptLearning } from './utils/evaluateNodeScriptLearning'
import { evaluateSwiftTestCapture } from './utils/evaluateSwiftTestCapture'
import {
  acceptSwiftTestEntry,
  newNodeServerJournalProgress,
} from './utils/nodeServerJournalRules'
import {
  citableRustRunEvent,
  findRustTargetAndEnd,
} from './utils/rustHistoryShared'

const SUBJECT = 'Swift test history'

/** A summary with the header's facts alone, for a history whose journal does not verify. */
function emptySummary(header: SwiftTestHistoryHeader): SwiftTestHistorySummary {
  const { studyId, createdAt, question, command, testFile, testName } = header
  return {
    profile: 'swift-test',
    studyId,
    createdAt,
    question,
    command,
    testFile,
    testName,
    status: 'partial',
    verification: 'unavailable',
    declaredStopCount: header.declaredStops.length,
    reachedStopCount: 0,
    stopCount: 0,
    captureComplete: false,
    captureMissing: [],
    captureMissingCount: 0,
    learningCoverage: 'none',
    learningMissing: [],
    learningMissingCount: 0,
    materialRevision: 0,
  }
}

/** How the run ended, from the journal's `end`; nothing while it records. */
function endFields(
  entries: readonly SwiftTestHistoryEntry[],
): Partial<SwiftTestHistorySummary> {
  const { end } = findRustTargetAndEnd(entries)
  if (!end) return {}
  const { kind, result } = end
  return {
    endKind: kind,
    ...(result
      ? { exitCode: result.exitCode, testReached: result.testReached }
      : {}),
  }
}

/** What `NodeHistoryStore` needs to keep `swift-tests.v1/`; given to it by `NodeHistoryRepository`. */
export const swiftTestStorageDescriptor: HistoryStorageDescriptor<SwiftTestHistoryTypes> =
  {
    profile: 'swift-test',
    directoryName: SWIFT_TEST_HISTORY_DIRECTORY,
    removable: true,
    journalLimitBytes: NODE_SERVER_HISTORY_LIMIT_BYTES,
    sealLimitBytes: NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES,
    words: {
      interruptedPrefix: `Interrupted ${SUBJECT} after its verified prefix:`,
      noSeal: `${SUBJECT} has no verified final seal.`,
      subject: SUBJECT,
    },
    learningMaterial: buildNodeRunLearningCodec<SwiftTestHistoryTypes>(
      nodeScriptLearningMaterialSchema,
      nodeScriptLearningMaterialContentSchema,
    ),
    stampHeader: (input) => ({
      ...input,
      formatVersion: SWIFT_TEST_HISTORY_FORMAT_VERSION,
    }),
    parseHeader: (value) => swiftTestHistoryHeaderSchema.parse(value),
    parseSeal: (value) => swiftTestHistorySealSchema.parse(value),
    parseIndex: (value) => value,
    scanRules: {
      journalLimitBytes: NODE_SERVER_HISTORY_LIMIT_BYTES,
      parseEntry: (value) => swiftTestHistoryEntrySchema.parse(value),
      start: newNodeServerJournalProgress,
      accept: acceptSwiftTestEntry,
      citableOf: citableRustRunEvent,
      keeps: (entry: SwiftTestHistoryEntry) =>
        entry.type === 'source'
          ? entry.sourceUnavailable !== undefined
          : entry.type !== 'output',
    },
    createWriter: (directory, header, onClosed) =>
      new SwiftTestHistoryWriter(directory, header, onClosed),
    verifySeal: ({ seal, entries, progress, hasIncompleteLine }) =>
      verifyRunSeal(SUBJECT, {
        seal,
        entries,
        hasIncompleteLine,
        storyIsWhole: progress.hasEnd && progress.hasRustTarget,
      }),
    emptySummary,
    summarize: ({ history, materialContent, materialRevision }) => {
      const { header, entries, seal, status, reason } = history
      const interrupted = status === 'interrupted'
      const evidence = summarizeRunEvidence({
        status,
        reason,
        entries,
        reasons:
          seal?.reasons ??
          evaluateSwiftTestCapture(header, entries, { interrupted }),
        learning: evaluateNodeScriptLearning(
          entries,
          materialContent && citedSequencesOf(materialContent),
        ),
        materialContent,
        materialRevision,
      })
      return {
        summary: {
          ...emptySummary(header),
          ...evidence,
          ...endFields(entries),
        },
      }
    },
  }
