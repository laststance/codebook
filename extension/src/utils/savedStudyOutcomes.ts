import type { StudyRecord } from '../service'

import { historyExclusionReason } from './historyExclusionReason'
import { historyExclusionState } from './historyExclusionState'
import { isStudyRemovalExclusion } from './isStudyRemovalExclusion'
import type { NodeTestOutcome } from './projectNodeTestOutcome'

/** What the resource says of a run's saved study; a test run's outcomes ({@link projectNodeTestOutcome}) use the same words. */
type StudyOutcome = NodeTestOutcome['studyOutcome']
/** What became of something that is saved with a run's study; `unavailable` when nothing was or will be saved. */
type ReceiptStatus = 'unavailable' | 'pending' | 'saved' | 'failed'

/** Says whether a run's receipts may not read as saved history: a refused or removed run keeps them in memory. Asked by {@link historyOutcomeOf} and {@link browserRecordingOf}. @example isHistoryExcluded({ historyExcluded: 'removed-by-learner' }) // => true */
function isHistoryExcluded({
  historyExcluded,
}: Pick<StudyRecord, 'historyExcluded'>): boolean {
  return historyExclusionState(historyExcluded) !== 'kept'
}

/**
 * Says what became of the checkpoint of a run's study, for the resource's `historyOutcome`; called by {@link StudyService.savedFieldsOf}.
 * @param record - The run.
 * @param materialSignature - The signature of what the resource says now.
 * @returns `saved` or `failed` only for the receipt of this very material, `pending` for an older one, `unavailable` without a receipt and for a refused or removed run, with the reason.
 * @example historyOutcomeOf(record, signature).status // => 'pending' after an explanation was added
 */
export function historyOutcomeOf(
  record: Pick<StudyRecord, 'historyReceipt' | 'historyExcluded'>,
  materialSignature: string,
): {
  status: ReceiptStatus
  materialSignature: string
  checkpointRevision: number | undefined
  savedSignature: string | undefined
  reason: string | undefined
} {
  const receipt = record.historyReceipt
  const checkpoint = {
    materialSignature,
    checkpointRevision: receipt?.revision,
  }
  if (isHistoryExcluded(record) || !receipt)
    return {
      status: 'unavailable',
      ...checkpoint,
      savedSignature: undefined,
      reason: historyExclusionReason(record.historyExcluded),
    }
  // A receipt for older material is still pending; only the latest one says saved or failed.
  if (receipt.signature !== materialSignature)
    return {
      status: 'pending',
      ...checkpoint,
      savedSignature: undefined,
      reason: undefined,
    }
  return {
    status: receipt.status,
    ...checkpoint,
    savedSignature: receipt.status === 'saved' ? receipt.signature : undefined,
    reason: receipt.reason,
  }
}

/**
 * Says what a run's saved study shows, for the resource's `studyOutcome`; called by {@link StudyService.savedFieldsOf} for every run but a test run.
 * @param finalOutcome - The run's own outcome.
 * @param isReleased - Whether the run ended and gave back what it held.
 * @param historyStatus - What became of the study's checkpoint ({@link historyOutcomeOf}).
 * @returns `demonstrated` only for a demonstrated run whose latest material was saved after its end.
 * @example studyOutcomeOf('demonstrated', true, 'failed') // => 'partial'
 */
export function studyOutcomeOf(
  finalOutcome: StudyOutcome | 'pending-teardown',
  isReleased: boolean,
  historyStatus: ReceiptStatus,
): StudyOutcome {
  if (finalOutcome === 'not-demonstrated' || finalOutcome === 'partial')
    return finalOutcome
  if (finalOutcome !== 'demonstrated' || !isReleased) return 'pending'
  if (historyStatus === 'saved') return 'demonstrated'
  return historyStatus === 'pending' ? 'pending' : 'partial'
}

/**
 * Names how far a browser run's recording came; called by {@link browserRecordingOf}.
 * @param record - The run.
 * @param captureStatus - What the recording under way says of itself.
 * @returns `failed` for a recording that failed or went to the Trash with its study, else what its seal, or the recording under way, says.
 * @example recordingStatusOf({}, undefined) // => 'unavailable'
 */
function recordingStatusOf(
  {
    recording,
    recordingFailure,
    recordingSeal,
    historyExcluded,
  }: Pick<
    StudyRecord,
    'recording' | 'recordingFailure' | 'recordingSeal' | 'historyExcluded'
  >,
  captureStatus: string | undefined,
): 'failed' | 'finalized' | 'partial' | 'recording' | 'unavailable' {
  if (
    recordingFailure ||
    (recording && isStudyRemovalExclusion(historyExcluded))
  )
    return 'failed'
  if (recordingSeal)
    return recordingSeal.status === 'complete' ? 'finalized' : 'partial'
  if (captureStatus === 'partial') return 'partial'
  return recording ? 'recording' : 'unavailable'
}

/**
 * Says what became of the source and values saved with a browser run's recording; called by {@link browserRecordingOf}.
 * @param record - The run.
 * @param materialSignature - The signature of what the resource says now.
 * @returns `saved` or `failed` only for the receipt of this very material and checkpoint, `pending` for an older one, `unavailable` without a receipt and for a refused or removed run; with the hashes of a saved context, and the reason.
 * @example savedContextOf(record, signature).contextStatus // => 'pending' after an explanation was added
 */
function savedContextOf(
  record: Pick<
    StudyRecord,
    'recordingReceipt' | 'historyReceipt' | 'historyExcluded'
  >,
  materialSignature: string,
): {
  contextStatus: ReceiptStatus
  contextHash: string | undefined
  studyHash: string | undefined
  contextReason: string | undefined
} {
  const receipt = record.recordingReceipt
  const unsaved = { contextHash: undefined, studyHash: undefined }
  if (isHistoryExcluded(record) || !receipt)
    return {
      contextStatus: 'unavailable',
      ...unsaved,
      contextReason: historyExclusionReason(record.historyExcluded),
    }
  if (
    receipt.signature !== materialSignature ||
    receipt.historyRevision !== record.historyReceipt?.revision
  )
    return {
      contextStatus: 'pending',
      ...unsaved,
      contextReason: undefined,
    }
  const { status, contextHash, studyHash, reason } = receipt
  return {
    contextStatus: status,
    ...(status === 'saved' ? { contextHash, studyHash } : unsaved),
    contextReason: reason,
  }
}

/**
 * Says what was recorded of a browser run and whether its source and values are saved with it, for the resource's `recording`; called by {@link StudyService.savedFieldsOf}.
 * @param record - The run.
 * @param materialSignature - The signature of what the resource says now.
 * @returns The recording's status, end and reason, and what became of its saved context ({@link savedContextOf}).
 * @example browserRecordingOf(record, signature).status // => 'unavailable' for a run without a recording
 */
export function browserRecordingOf(
  record: Pick<
    StudyRecord,
    | 'recording'
    | 'recordingFailure'
    | 'recordingSeal'
    | 'recordingReceipt'
    | 'historyReceipt'
    | 'historyExcluded'
  >,
  materialSignature: string,
) {
  const { recording, recordingFailure, recordingSeal, historyExcluded } = record
  const capture = recording?.state()
  return {
    capture,
    status: recordingStatusOf(record, capture?.status),
    // The recording a removed study had went to the system Trash with it.
    reason:
      recording && isStudyRemovalExclusion(historyExcluded)
        ? historyExclusionReason(historyExcluded)
        : (recordingFailure ?? recordingSeal?.reason ?? capture?.reason),
    endMs: recordingSeal?.endMs,
    ...savedContextOf(record, materialSignature),
  }
}

/**
 * Says what a run's saved study shows together with its recording, for the resource's `recordedStudyOutcome`; called by {@link StudyService.savedFieldsOf} for every run but a test run.
 * @param studyOutcome - What the saved study shows ({@link studyOutcomeOf}).
 * @param recording - What was recorded.
 * @returns `demonstrated` only for a demonstrated study with a complete recording whose source and values are saved.
 * @example recordedStudyOutcomeOf('demonstrated', { status: 'finalized', contextStatus: 'failed' }) // => 'partial'
 */
export function recordedStudyOutcomeOf(
  studyOutcome: StudyOutcome,
  { status, contextStatus }: { status: string; contextStatus: string },
): StudyOutcome {
  if (studyOutcome !== 'demonstrated') return studyOutcome
  if (status === 'finalized' && contextStatus === 'saved') return 'demonstrated'
  return status === 'recording' || contextStatus === 'pending'
    ? 'pending'
    : 'partial'
}
