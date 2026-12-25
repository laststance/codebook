import {
  NODE_SERVER_HISTORY_LIMIT_BYTES,
  NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES,
  RUST_BIN_HISTORY_DIRECTORY,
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
  rustBinHistoryEntrySchema,
  rustBinHistoryHeaderSchema,
  rustBinHistorySealSchema,
  type RustBinHistoryEntry,
  type RustBinHistoryHeader,
} from './rustBinHistorySchemas'
import type {
  RustBinHistorySummary,
  RustBinHistoryTypes,
} from './rustBinHistoryTypes'
import { RustBinHistoryWriter } from './rustBinHistoryWriter'
import { evaluateNodeScriptLearning } from './utils/evaluateNodeScriptLearning'
import { evaluateRustBinCapture } from './utils/evaluateRustBinCapture'
import {
  acceptRustBinEntry,
  newNodeServerJournalProgress,
} from './utils/nodeServerJournalRules'
import {
  citableRustRunEvent,
  findRustTargetAndEnd,
  rustHistoryHeaderFormatOf,
} from './utils/rustHistoryShared'

/** Initializes a `rust-bin` summary from its header before verified journal counts are applied. */
function emptyRustBinSummary(
  header: RustBinHistoryHeader,
): RustBinHistorySummary {
  return {
    studyId: header.studyId,
    createdAt: header.createdAt,
    profile: 'rust-bin',
    status: 'partial',
    verification: 'unavailable',
    question: header.question,
    ...(header.declaredPackage !== undefined
      ? { packageName: header.declaredPackage }
      : {}),
    ...(header.declaredBin !== undefined
      ? { binName: header.declaredBin }
      : {}),
    ...(header.declaredExample !== undefined
      ? { exampleName: header.declaredExample }
      : {}),
    cwd: header.cwd,
    argCount: header.argCount,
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

/** Extracts resolved target and exit outcome fields from a verified `rust-bin` journal. */
function rustBinEntryFields(
  entries: readonly RustBinHistoryEntry[],
): Partial<RustBinHistorySummary> {
  const { target, end } = findRustTargetAndEnd(entries)
  return {
    ...(target
      ? {
          packageName: target.packageName,
          binName: target.binName,
          cwd: target.cwd,
        }
      : {}),
    ...(end ? { endKind: end.kind } : {}),
    ...(end?.kind === 'exited' ? { exitCode: end.exitCode ?? null } : {}),
  }
}

/**
 * Storage descriptor for `rust-bins.v1/`: header, journal entries, seal verification, summary projection, and `codebook_explain_node_history` learning material codec.
 * Passed to `NodeHistoryStore` by `NodeHistoryRepository`.
 */
export const rustBinStorageDescriptor: HistoryStorageDescriptor<RustBinHistoryTypes> =
  {
    profile: 'rust-bin',
    directoryName: RUST_BIN_HISTORY_DIRECTORY,
    removable: true,
    journalLimitBytes: NODE_SERVER_HISTORY_LIMIT_BYTES,
    sealLimitBytes: NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES,
    words: {
      interruptedPrefix:
        'Interrupted Rust binary history after its verified prefix:',
      noSeal: 'Rust binary history has no verified final seal.',
      subject: 'Rust binary history',
    },
    learningMaterial: buildNodeRunLearningCodec<RustBinHistoryTypes>(
      nodeScriptLearningMaterialSchema,
      nodeScriptLearningMaterialContentSchema,
    ),
    stampHeader: (input) => ({
      ...input,
      formatVersion: rustHistoryHeaderFormatOf(input),
    }),
    parseHeader: (value) => rustBinHistoryHeaderSchema.parse(value),
    parseSeal: (value) => rustBinHistorySealSchema.parse(value),
    parseIndex: (value) => value,
    scanRules: {
      journalLimitBytes: NODE_SERVER_HISTORY_LIMIT_BYTES,
      parseEntry: (value) => rustBinHistoryEntrySchema.parse(value),
      start: newNodeServerJournalProgress,
      accept: acceptRustBinEntry,
      citableOf: citableRustRunEvent,
      keeps: (entry: RustBinHistoryEntry) =>
        entry.type === 'source'
          ? entry.sourceUnavailable !== undefined
          : entry.type !== 'output',
    },
    createWriter: (directory, header, onClosed, describeCause) =>
      new RustBinHistoryWriter(directory, header, onClosed, describeCause),
    verifySeal: ({ seal, entries, progress, hasIncompleteLine }) =>
      verifyRunSeal('Rust binary history', {
        seal,
        entries,
        hasIncompleteLine,
        storyIsWhole: progress.hasEnd && progress.hasRustTarget,
      }),
    emptySummary: emptyRustBinSummary,
    summarize: ({ history, materialContent, materialRevision }) => {
      const { header, entries, seal } = history
      const summary: RustBinHistorySummary = {
        ...emptyRustBinSummary(header),
        ...summarizeRunEvidence({
          status: history.status,
          reason: history.reason,
          entries,
          reasons:
            seal?.reasons ??
            evaluateRustBinCapture(header, entries, {
              interrupted: history.status === 'interrupted',
            }),
          learning: evaluateNodeScriptLearning(
            entries,
            materialContent ? citedSequencesOf(materialContent) : undefined,
          ),
          materialContent,
          materialRevision,
        }),
        ...rustBinEntryFields(entries),
      }
      return { summary }
    },
  }
