import type { BashScriptHistoryRecorder } from '../bashScriptHistoryRecorder'
import type { StudyId } from '../domainTypes'
import type { NodeScriptHistoryRecorder } from '../nodeScriptHistoryRecorder'
import type { NodeScriptHistorySummary } from '../nodeScriptHistoryTypes'
import type { NodeServerHistoryRecorder } from '../nodeServerHistoryRecorder'
import type { NodeServerHistorySummary } from '../nodeServerHistoryTypes'
import type { PhpTestHistoryRecorder } from '../phpTestHistoryRecorder'
import type { RustBinHistoryRecorder } from '../rustBinHistoryRecorder'
import type { RustTestHistoryRecorder } from '../rustTestHistoryRecorder'
import type { SwiftTestHistoryRecorder } from '../swiftTestHistoryRecorder'

/** What {@link projectNodeServerHistory} reads of a server, script, Rust test or Rust binary run's history. */
type NodeServerHistoryProjectionInput = {
  studyId: StudyId
  recorder:
    | NodeServerHistoryRecorder
    | NodeScriptHistoryRecorder
    | RustTestHistoryRecorder
    | RustBinHistoryRecorder
    | SwiftTestHistoryRecorder
    | BashScriptHistoryRecorder
    | PhpTestHistoryRecorder
    | undefined
  /** Why no history started, when none did. */
  unavailable: string | undefined
  /** The history resource of this run, `codebook://node-history/<studyId>`. */
  historyUri: string
  /** Whether the run is released. A rust-test run seals its history at the test's verdict and keeps its output terminal until it is stopped, and a stop whose cleanup is unconfirmed leaves it unreleased; server and script runs seal inside their stop, after their run ended, so they pass `true`. */
  released: boolean
}

/** The problem a server run's history has, never a failure of the live run: a stable code, what is kept and what to do. */
type NodeServerHistoryIssue = {
  code: 'HISTORY_UNAVAILABLE' | 'HISTORY_APPEND_FAILED' | 'HISTORY_SEAL_FAILED'
  message: string
  preserved: string
  next: string
}

/** The `nodeServer` fields a server run's history adds to the run resource. The verdicts exist only once the history was sealed and read. */
type NodeServerHistoryProjection = {
  history: 'recording' | 'unavailable' | 'failed' | 'sealed'
  historyUri?: string
  historyIssue?: NodeServerHistoryIssue
  learningCoverage?: NodeServerHistorySummary['learningCoverage']
  learningMissing?:
    | NodeServerHistorySummary['learningMissing']
    | NodeScriptHistorySummary['learningMissing']
  learningMissingCount?: number
  captureMissing?: NodeServerHistorySummary['captureMissing']
  captureMissingCount?: number
  materialRevision?: number
}

/**
 * Words the `HISTORY_SEAL_FAILED` issue of a history that could not be sealed after what is true of its run: a released run is stopped and is not stopped again; a run not released yet (a rust-test run sealed at its verdict, or one whose stop's cleanup is unconfirmed) still holds its output terminal, so the chat stops it as its `nextActions` say.
 * Called by {@link projectNodeServerHistory} for a failed recorder.
 * @param failure - The recorder's sanitized cause, when it has one.
 * @param released - Whether the run is released.
 * @returns The issue.
 * @example sealFailedIssue('Learning replay could not be saved: timed out after 10 s.', false).next // => 'Do not claim saved learning; tell the learner the learning replay could not be saved, then stop the run as nextActions says (codebook_stop).'
 */
function sealFailedIssue(
  failure: string | undefined,
  released: boolean,
): NodeServerHistoryIssue {
  const message = failure ?? 'The history could not be sealed.'
  // A server or script run seals inside its stop; only a rust-test run reads a failed seal before its release.
  if (released)
    return {
      code: 'HISTORY_SEAL_FAILED',
      message,
      preserved:
        'The run is stopped; what was recorded stays on disk and opens read-only from the Learning Library when it can be read.',
      next: 'Do not claim saved learning and do not stop again; tell the learner the save failed.',
    }
  return {
    code: 'HISTORY_SEAL_FAILED',
    message,
    preserved:
      'The learning replay could not be saved; what was recorded stays on disk. The run is not released yet and still holds its output terminal.',
    next: 'Do not claim saved learning; tell the learner the learning replay could not be saved, then stop the run as nextActions says (codebook_stop).',
  }
}

/**
 * Projects a server run's history for the run resource: its state, where its journal is read, the verdicts of the sealed history and the issue a history that is unavailable, failing or unsealable reports.
 * Called by {@link StudyService.state} for a node-server, node-script or rust-test run. The verdicts (`learningCoverage`, `learningMissing`, `captureMissing`) exist only once the history was sealed and read: a live run supports no claim of saved learning.
 * @param input - The run's recorder or the cause it has none, the history's URI, and whether the run is released (which words a failed seal's issue).
 * @returns The `nodeServer` fields of the history.
 * @example projectNodeServerHistory({ studyId, recorder: undefined, unavailable: 'storage is full.', historyUri, released: true }).history // => 'unavailable'
 */
export function projectNodeServerHistory(
  input: NodeServerHistoryProjectionInput,
): NodeServerHistoryProjection {
  const { recorder } = input
  if (!recorder)
    return {
      history: 'unavailable',
      historyIssue: input.unavailable
        ? {
            code: 'HISTORY_UNAVAILABLE',
            message: input.unavailable,
            preserved:
              'The live run is unaffected; nothing of it is recorded for a replay, so its explanation stays in the chat.',
            next: 'Tell the learner the cause; do not claim a saved replay.',
          }
        : undefined,
    }
  const summary = recorder.sealed?.summary
  const appendFailure = recorder.appendFailure
  const historyIssue: NodeServerHistoryIssue | undefined =
    recorder.status === 'failed'
      ? sealFailedIssue(recorder.failure, input.released)
      : appendFailure
        ? {
            code: 'HISTORY_APPEND_FAILED',
            message: appendFailure,
            preserved:
              'The live run goes on; the evidence recorded before the failure is kept and the history will seal as a partial replay.',
            next: 'Go on explaining in the chat; claim a saved replay only when the run resource reads learningCoverage complete and an empty captureMissing.',
          }
        : undefined
  return {
    history:
      recorder.status === 'sealed'
        ? 'sealed'
        : recorder.status === 'failed'
          ? 'failed'
          : 'recording',
    historyUri: input.historyUri,
    historyIssue,
    ...(summary
      ? {
          learningCoverage: summary.learningCoverage,
          learningMissing: summary.learningMissing,
          learningMissingCount: summary.learningMissingCount,
          captureMissing: summary.captureMissing,
          captureMissingCount: summary.captureMissingCount,
          materialRevision: summary.materialRevision,
        }
      : {}),
  }
}
