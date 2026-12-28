import {
  NODE_SERVER_HISTORY_LIMIT_BYTES,
  NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES,
  SWIFT_TEST_HISTORY_DIRECTORY,
  SWIFT_TEST_HISTORY_FORMAT_VERSION,
  SWIFT_TEST_HISTORY_PACKAGE_FORMAT_VERSION,
} from './constants'
import type { HistoryStorageDescriptor } from './historyStorageDescriptor'
import { buildNodeRunLearningCodec } from './nodeRunStorageParts'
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
import { evaluateSwiftTestCapture } from './utils/evaluateSwiftTestCapture'
import {
  acceptSwiftTestEntry,
  newNodeServerJournalProgress,
} from './utils/nodeServerJournalRules'
import {
  citableRustRunEvent,
  findRustTargetAndEnd,
} from './utils/rustHistoryShared'
import {
  confirmedRunSealCheck,
  isKeptForSummary,
  summarizeConfirmedRun,
} from './utils/summarizeConfirmedRun'
import { swiftTestIdentityOf } from './utils/swiftTestIdentityOf'

const SUBJECT = 'Swift test history'

/** A summary with the header's facts alone, for a history whose journal does not verify. */
function emptySummary(header: SwiftTestHistoryHeader): SwiftTestHistorySummary {
  const { studyId, createdAt, question } = header
  return {
    profile: 'swift-test',
    studyId,
    createdAt,
    question,
    ...swiftTestIdentityOf(header),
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
): Pick<SwiftTestHistorySummary, 'endKind' | 'exitCode' | 'testReached'> {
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
    stampHeader: (input) =>
      input.adapter === 'swift-package'
        ? { ...input, formatVersion: SWIFT_TEST_HISTORY_PACKAGE_FORMAT_VERSION }
        : { ...input, formatVersion: SWIFT_TEST_HISTORY_FORMAT_VERSION },
    parseHeader: (value) => swiftTestHistoryHeaderSchema.parse(value),
    parseSeal: (value) => swiftTestHistorySealSchema.parse(value),
    parseIndex: (value) => value,
    scanRules: {
      journalLimitBytes: NODE_SERVER_HISTORY_LIMIT_BYTES,
      parseEntry: (value) => swiftTestHistoryEntrySchema.parse(value),
      start: newNodeServerJournalProgress,
      accept: acceptSwiftTestEntry,
      citableOf: citableRustRunEvent,
      keeps: isKeptForSummary,
    },
    createWriter: (directory, header, onClosed) =>
      new SwiftTestHistoryWriter(directory, header, onClosed),
    verifySeal: confirmedRunSealCheck(SUBJECT),
    emptySummary,
    summarize: (input) => ({
      summary: {
        ...emptySummary(input.history.header),
        ...summarizeConfirmedRun(input, evaluateSwiftTestCapture),
        ...endFields(input.history.entries),
      },
    }),
  }
