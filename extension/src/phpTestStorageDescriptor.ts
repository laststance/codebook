import {
  NODE_SERVER_HISTORY_LIMIT_BYTES,
  NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES,
  PHP_TEST_HISTORY_DIRECTORY,
  PHP_TEST_HISTORY_PEST_FORMAT_VERSION,
} from './constants'
import type { HistoryStorageDescriptor } from './historyStorageDescriptor'
import { buildNodeRunLearningCodec } from './nodeRunStorageParts'
import {
  nodeScriptLearningMaterialContentSchema,
  nodeScriptLearningMaterialSchema,
} from './nodeScriptLearningSchemas'
import {
  type PhpTestHistoryEntry,
  phpTestHistoryEntrySchema,
  phpTestHistoryFormatOf,
  type PhpTestHistoryHeader,
  phpTestHistoryHeaderSchema,
  phpTestHistorySealSchema,
} from './phpTestHistorySchemas'
import type {
  PhpTestHistorySummary,
  PhpTestHistoryTypes,
} from './phpTestHistoryTypes'
import { PhpTestHistoryWriter } from './phpTestHistoryWriter'
import { assertKnownHistoryFormat } from './utils/assertKnownHistoryFormat'
import { evaluatePhpTestCapture } from './utils/evaluatePhpTestCapture'
import {
  acceptPhpTestEntry,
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

const SUBJECT = 'PHP test history'

/** A summary with the header's facts alone, for a history whose journal does not verify. */
function emptySummary(header: PhpTestHistoryHeader): PhpTestHistorySummary {
  return {
    profile: 'php-test',
    studyId: header.studyId,
    createdAt: header.createdAt,
    question: header.question,
    testFile: header.testFile,
    testName: header.testName,
    packageRoot: header.packageRoot,
    expectedExitCode: header.expectedExitCode,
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
  entries: readonly PhpTestHistoryEntry[],
): Partial<PhpTestHistorySummary> {
  const { end } = findRustTargetAndEnd(entries)
  return {
    ...(end ? { endKind: end.kind } : {}),
    ...(end?.result ? { exitCode: end.result.exitCode } : {}),
  }
}

/** What `NodeHistoryStore` needs to keep `php-tests.v1/`; given to it by `NodeHistoryRepository`. */
export const phpTestStorageDescriptor: HistoryStorageDescriptor<PhpTestHistoryTypes> =
  {
    profile: 'php-test',
    directoryName: PHP_TEST_HISTORY_DIRECTORY,
    removable: true,
    journalLimitBytes: NODE_SERVER_HISTORY_LIMIT_BYTES,
    sealLimitBytes: NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES,
    words: {
      interruptedPrefix: `Interrupted ${SUBJECT} after its verified prefix:`,
      noSeal: `${SUBJECT} has no verified final seal.`,
      subject: SUBJECT,
    },
    learningMaterial: buildNodeRunLearningCodec<PhpTestHistoryTypes>(
      nodeScriptLearningMaterialSchema,
      nodeScriptLearningMaterialContentSchema,
    ),
    stampHeader: (input) => ({
      ...input,
      formatVersion: phpTestHistoryFormatOf(input),
    }),
    parseHeader: (value) => {
      // A format above the one this Codebook writes is refused with a sentence, not with the schema's issues.
      assertKnownHistoryFormat(value, PHP_TEST_HISTORY_PEST_FORMAT_VERSION)
      return phpTestHistoryHeaderSchema.parse(value)
    },
    parseSeal: (value) => phpTestHistorySealSchema.parse(value),
    parseIndex: (value) => value,
    scanRules: {
      journalLimitBytes: NODE_SERVER_HISTORY_LIMIT_BYTES,
      parseEntry: (value) => phpTestHistoryEntrySchema.parse(value),
      start: newNodeServerJournalProgress,
      accept: acceptPhpTestEntry,
      citableOf: citableRustRunEvent,
      keeps: isKeptForSummary,
    },
    createWriter: (directory, header, onClosed) =>
      new PhpTestHistoryWriter(directory, header, onClosed),
    verifySeal: confirmedRunSealCheck(SUBJECT),
    emptySummary,
    summarize: (input) => ({
      summary: {
        ...emptySummary(input.history.header),
        ...summarizeConfirmedRun(input, evaluatePhpTestCapture),
        ...endFields(input.history.entries),
      },
    }),
  }
