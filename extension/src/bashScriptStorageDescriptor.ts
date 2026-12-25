import {
  type BashScriptHistoryEntry,
  bashScriptHistoryEntrySchema,
  type BashScriptHistoryHeader,
  bashScriptHistoryHeaderSchema,
  bashScriptHistorySealSchema,
} from './bashScriptHistorySchemas'
import type {
  BashScriptHistorySummary,
  BashScriptHistoryTypes,
} from './bashScriptHistoryTypes'
import { BashScriptHistoryWriter } from './bashScriptHistoryWriter'
import {
  NODE_SERVER_HISTORY_LIMIT_BYTES,
  NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES,
  BASH_SCRIPT_HISTORY_DIRECTORY,
  BASH_SCRIPT_HISTORY_FORMAT_VERSION,
  EXTENSION_HISTORY_FORMAT_NEWER_TEXT,
} from './constants'
import type { HistoryStorageDescriptor } from './historyStorageDescriptor'
import { buildNodeRunLearningCodec } from './nodeRunStorageParts'
import {
  nodeScriptLearningMaterialContentSchema,
  nodeScriptLearningMaterialSchema,
} from './nodeScriptLearningSchemas'
import { evaluateBashScriptCapture } from './utils/evaluateBashScriptCapture'
import {
  acceptBashScriptEntry,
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

const SUBJECT = 'Bash script history'

/** A summary with the header's facts alone, for a history whose journal does not verify. */
function emptySummary(
  header: BashScriptHistoryHeader,
): BashScriptHistorySummary {
  const { studyId, createdAt, question, script, cwd } = header
  const { argCount, expectedExitCode } = header
  return {
    profile: 'bash-script',
    studyId,
    createdAt,
    question,
    script,
    cwd,
    argCount,
    expectedExitCode,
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
  entries: readonly BashScriptHistoryEntry[],
): Partial<BashScriptHistorySummary> {
  const { end } = findRustTargetAndEnd(entries)
  if (!end) return {}
  const { kind, result } = end
  return {
    endKind: kind,
    ...(result ? { exitCode: result.exitCode } : {}),
  }
}

/**
 * Parses a stored header; a format above the one this Codebook writes is refused with a sentence, not with the schema's issues.
 * Called by the store for each header it reads.
 * @param value - The parsed JSON of a header file.
 * @returns The header.
 * @throws The sentence for a newer format; the schema's error otherwise.
 * @example parseHeader({ ...header, formatVersion: 2 }) // throws 'Recorded by a newer Codebook; update Codebook to open it.'
 */
function parseHeader(value: unknown): BashScriptHistoryHeader {
  const format: unknown = Reflect.get(Object(value), 'formatVersion')
  if (typeof format === 'number' && format > BASH_SCRIPT_HISTORY_FORMAT_VERSION)
    throw new Error(EXTENSION_HISTORY_FORMAT_NEWER_TEXT)
  return bashScriptHistoryHeaderSchema.parse(value)
}

/** What `NodeHistoryStore` needs to keep `bash-scripts.v1/`; given to it by `NodeHistoryRepository`. */
export const bashScriptStorageDescriptor: HistoryStorageDescriptor<BashScriptHistoryTypes> =
  {
    profile: 'bash-script',
    directoryName: BASH_SCRIPT_HISTORY_DIRECTORY,
    removable: true,
    journalLimitBytes: NODE_SERVER_HISTORY_LIMIT_BYTES,
    sealLimitBytes: NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES,
    words: {
      interruptedPrefix: `Interrupted ${SUBJECT} after its verified prefix:`,
      noSeal: `${SUBJECT} has no verified final seal.`,
      subject: SUBJECT,
    },
    learningMaterial: buildNodeRunLearningCodec<BashScriptHistoryTypes>(
      nodeScriptLearningMaterialSchema,
      nodeScriptLearningMaterialContentSchema,
    ),
    stampHeader: (input) => ({
      ...input,
      formatVersion: BASH_SCRIPT_HISTORY_FORMAT_VERSION,
    }),
    parseHeader,
    parseSeal: (value) => bashScriptHistorySealSchema.parse(value),
    parseIndex: (value) => value,
    scanRules: {
      journalLimitBytes: NODE_SERVER_HISTORY_LIMIT_BYTES,
      parseEntry: (value) => bashScriptHistoryEntrySchema.parse(value),
      start: newNodeServerJournalProgress,
      accept: acceptBashScriptEntry,
      citableOf: citableRustRunEvent,
      keeps: isKeptForSummary,
    },
    createWriter: (directory, header, onClosed) =>
      new BashScriptHistoryWriter(directory, header, onClosed),
    verifySeal: confirmedRunSealCheck(SUBJECT),
    emptySummary,
    summarize: (input) => ({
      summary: {
        ...emptySummary(input.history.header),
        ...summarizeConfirmedRun(input, evaluateBashScriptCapture),
        ...endFields(input.history.entries),
      },
    }),
  }
