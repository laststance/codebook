import {
  NODE_SERVER_HISTORY_LIMIT_BYTES,
  NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES,
  RUST_TEST_HISTORY_DIRECTORY,
  RUST_TEST_HISTORY_FORMAT_VERSION,
} from './constants'
import type { HistoryStorageDescriptor } from './historyStorageDescriptor'
import {
  buildNodeRunLearningCodec,
  citableRunEvidenceEvent,
  citedSequencesOf,
  summarizeRunEvidence,
  verifyRunSeal,
} from './nodeRunStorageParts'
import {
  nodeScriptLearningMaterialContentSchema,
  nodeScriptLearningMaterialSchema,
} from './nodeScriptLearningSchemas'
import {
  rustTestHistoryEntrySchema,
  rustTestHistoryHeaderSchema,
  rustTestHistorySealSchema,
  type RustTestHistoryEntry,
  type RustTestHistoryHeader,
} from './rustTestHistorySchemas'
import type {
  RustTestHistorySummary,
  RustTestHistoryTypes,
} from './rustTestHistoryTypes'
import { RustTestHistoryWriter } from './rustTestHistoryWriter'
import { evaluateNodeScriptLearning } from './utils/evaluateNodeScriptLearning'
import { evaluateRustTestCapture } from './utils/evaluateRustTestCapture'
import {
  acceptRustTestEntry,
  newNodeServerJournalProgress,
} from './utils/nodeServerJournalRules'
import type { CitableEvent } from './utils/recordingJournalScan'

/**
 * Reduces a rust-test entry to what a learning step may cite: a stop (by its source hash), an output (by its channel) or the end; `target`, `source` and `output-truncated` are never citable.
 * @param entry - A journal entry.
 * @returns The citable form, or `undefined` for an entry no step may cite.
 * @example citableRustTestEvent(endEntry) // => { type: 'end' }
 */
function citableRustTestEvent(
  entry: RustTestHistoryEntry,
): CitableEvent | undefined {
  switch (entry.type) {
    case 'stop':
    case 'output':
      return citableRunEvidenceEvent(entry)
    case 'end':
      return { type: 'end' }
    default:
      return undefined
  }
}

/**
 * Starts a rust-test history's summary from its header, with nothing counted yet; the store fills in what the verified journal says, and an unavailable history keeps these values.
 * @param header - The history's header.
 * @returns A summary with the header's identity, question and test, and no evidence.
 * @example emptyRustTestSummary(header).testName // => 'levenshtein::tests::closest_match_finds_typo'
 */
function emptyRustTestSummary(
  header: RustTestHistoryHeader,
): RustTestHistorySummary {
  return {
    studyId: header.studyId,
    createdAt: header.createdAt,
    profile: 'rust-test',
    status: 'partial',
    verification: 'unavailable',
    question: header.question,
    testFile: header.testFile,
    testName: header.testName,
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

/**
 * The summary fields a rust-test journal's own entries give: the package and target Cargo resolved, how the run ended and libtest's outcome and exit code.
 * @param entries - The verified journal's entries.
 * @returns The fields present in the journal; none for a journal without `target` or `end`.
 * @example rustTestEntryFields(entries) // => { packageName: 'fallow-types', target: { kind: 'lib', name: 'fallow_types' }, endKind: 'exited', outcome: 'passed', exitCode: 0 }
 */
function rustTestEntryFields(
  entries: readonly RustTestHistoryEntry[],
): Partial<RustTestHistorySummary> {
  const target = entries.find((entry) => entry.type === 'target')
  const end = entries.find((entry) => entry.type === 'end')
  return {
    ...(target
      ? { packageName: target.packageName, target: target.target }
      : {}),
    ...(end ? { endKind: end.kind } : {}),
    ...(end?.verdict
      ? { outcome: end.verdict.outcome, exitCode: end.verdict.exitCode }
      : {}),
  }
}

/**
 * The rust-test profile's storage descriptor: `rust-tests.v1/`, the Rust header and entries, the structured seal and the shared journal rules. Give it to a {@link NodeHistoryStore} to read, write, list and keep the learning of Rust test replays.
 * Learning is judged as a script's ({@link evaluateNodeScriptLearning}): one cited hit of every reached stop, and the end.
 * @example new NodeHistoryStore(rustTestStorageDescriptor, learningDirectory, workspaceKey, capacity, savedStudyCount)
 */
export const rustTestStorageDescriptor: HistoryStorageDescriptor<RustTestHistoryTypes> =
  {
    profile: 'rust-test',
    directoryName: RUST_TEST_HISTORY_DIRECTORY,
    journalLimitBytes: NODE_SERVER_HISTORY_LIMIT_BYTES,
    sealLimitBytes: NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES,
    words: {
      interruptedPrefix:
        'Interrupted Rust test history after its verified prefix:',
      noSeal: 'Rust test history has no verified final seal.',
      subject: 'Rust test history',
    },
    learningMaterial: buildNodeRunLearningCodec<RustTestHistoryTypes>(
      nodeScriptLearningMaterialSchema,
      nodeScriptLearningMaterialContentSchema,
    ),
    stampHeader: (input) => ({
      ...input,
      formatVersion: RUST_TEST_HISTORY_FORMAT_VERSION,
    }),
    parseHeader: (value) => rustTestHistoryHeaderSchema.parse(value),
    parseSeal: (value) => rustTestHistorySealSchema.parse(value),
    parseIndex: (value) => value,
    scanRules: {
      journalLimitBytes: NODE_SERVER_HISTORY_LIMIT_BYTES,
      parseEntry: (value) => rustTestHistoryEntrySchema.parse(value),
      start: newNodeServerJournalProgress,
      accept: acceptRustTestEntry,
      citableOf: citableRustTestEvent,
      // A recording keeps what a summary counts: everything but output and the storage-only source texts; a source entry stays only when its text was not stored, so the summary words it like the seal.
      keeps: (entry: RustTestHistoryEntry) =>
        entry.type === 'source'
          ? entry.sourceUnavailable !== undefined
          : entry.type !== 'output',
    },
    createWriter: (directory, header, onClosed, describeCause) =>
      new RustTestHistoryWriter(directory, header, onClosed, describeCause),
    verifySeal: ({ seal, entries, progress, hasIncompleteLine }) =>
      // A complete seal needs the whole story: the run's end and what Cargo resolved.
      verifyRunSeal('Rust test history', {
        seal,
        entries,
        hasIncompleteLine,
        storyIsWhole: progress.hasEnd && progress.hasRustTarget,
      }),
    emptySummary: emptyRustTestSummary,
    summarize: ({ history, materialContent, materialRevision }) => {
      const { header, entries, seal } = history
      const summary: RustTestHistorySummary = {
        ...emptyRustTestSummary(header),
        ...summarizeRunEvidence({
          status: history.status,
          reason: history.reason,
          entries,
          // A sealed history keeps its reasons as sealed (identical after a restart); any other is judged from its journal now.
          reasons:
            seal?.reasons ??
            evaluateRustTestCapture(header, entries, {
              interrupted: history.status === 'interrupted',
            }),
          learning: evaluateNodeScriptLearning(
            entries,
            materialContent ? citedSequencesOf(materialContent) : undefined,
          ),
          materialContent,
          materialRevision,
        }),
        ...rustTestEntryFields(entries),
      }
      return { summary }
    },
  }
