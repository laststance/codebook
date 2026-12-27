import { OPERATION_MOMENT_TOLERANCE_MS } from '../constants'
import type { LearningStepId } from '../domainTypes'
import type { StudyViewMessage } from '../ui/studyHtml'
import {
  describeReplayMoment,
  placeOfBrowserMoment,
} from '../utils/describeReplayMoment'
import type { projectLearningSummary } from '../utils/projectLearningSummary'
import { selectedLearningStep } from '../utils/selectedLearningStep'

import type { ChosenReplayStep } from './chosenReplayStep'

type BrowserReplay = NonNullable<StudyViewMessage['recording']>

/**
 * Finds the step of a page's replay that the summary shows and the strip of controls names: the one the learner pressed while the replay shows its moment, else the first of the shown stop.
 * Called by {@link StudyMessages.recordingField} for every Study message, so no page works it out for itself.
 * @param replay - The playback state and the explanation saved with the recording.
 * @param presentedSnapshotUri - The snapshot of the shown stop, if one is shown.
 * @param chosen - The step the learner pressed last.
 * @returns `{ shownStepId }`, or nothing where no step stands for the moment.
 * @example shownStepField(replay, 'snapshot:2', chosen) // => { shownStepId: 'insert' }
 */
export function shownStepField(
  {
    learningSummary: learning,
    presentedMs,
    studyId,
  }: Pick<BrowserReplay, 'presentedMs' | 'studyId'> & {
    learningSummary: ReturnType<typeof projectLearningSummary>
  },
  presentedSnapshotUri: string | undefined,
  chosen: ChosenReplayStep,
): Pick<BrowserReplay, 'shownStepId'> {
  if (!learning) return {}
  const shownStepId = selectedLearningStep({
    steps: learning.content.steps.map(({ id, reference }) => ({
      id,
      ...(reference && 'snapshotUri' in reference
        ? { snapshotUri: reference.snapshotUri }
        : {}),
    })),
    positions: learning.positions,
    presentedSnapshotUri,
    presentedMs,
    chosen: chosen.of(studyId),
    toleranceMs: OPERATION_MOMENT_TOLERANCE_MS,
  })
  return shownStepId === undefined ? {} : { shownStepId }
}

/** Gives a step's label; none for a moment without a step. @example labelOf(steps, 'insert') // => 'Before database insert' */
const labelOf = (
  steps: readonly { id: string; label: string }[] | undefined,
  stepId: LearningStepId | undefined,
): string | undefined => steps?.find(({ id }) => id === stepId)?.label

/** Names the moment of a page's replay; `undefined` before anything is shown. @example browserMomentOf(recording, false) // => 'Not recorded at this moment' */
function browserMomentOf(
  recording: BrowserReplay,
  isHeld: boolean,
): string | undefined {
  const place = placeOfBrowserMoment(recording)
  if (!place) return undefined
  const stepLabel = labelOf(
    recording.learningSummary?.content.steps,
    isHeld ? undefined : recording.shownStepId,
  )
  return describeReplayMoment({ place, ...(stepLabel ? { stepLabel } : {}) })
}

/** The fields of a Study message that tell the moment of any other replay. */
type HistoryReplay = Pick<
  StudyViewMessage,
  | 'nodeHistory'
  | 'nodeHistoryPosition'
  | 'nodeHistorySection'
  | 'nodeHistoryLearningSummary'
>

/** Names the moment of a test's, a script's, a server's or an extension's replay. @example historyMomentOf(message, false) // => 'Recorded output' */
function historyMomentOf(
  {
    nodeHistoryLearningSummary,
    nodeHistoryPosition,
    nodeHistorySection,
  }: HistoryReplay,
  isHeld: boolean,
): string {
  const stepLabel = labelOf(
    nodeHistoryLearningSummary?.content.steps,
    isHeld ? undefined : nodeHistorySection?.selectedStepId,
  )
  return describeReplayMoment({
    place: nodeHistorySection?.moment,
    isPending: nodeHistoryPosition?.pending === true,
    ...(stepLabel ? { stepLabel } : {}),
  })
}

/**
 * Gives the Study message the name of the shown moment; called by {@link StudyMessages.message} last, from the message's own fields, so the strip and the summary cannot differ.
 * @param message - The message so far. While its explanation waits for a guess, a step's label could hold the answer: the moment then has the stop's number.
 * @returns `{ replayMoment }`, or nothing outside a replay and before a recording shows anything.
 * @example replayMomentField(message) // => { replayMoment: 'Recorded state · Before database insert' }
 */
export function replayMomentField(
  message: HistoryReplay &
    Pick<StudyViewMessage, 'recording' | 'explanationHeld'>,
): Pick<StudyViewMessage, 'replayMoment'> {
  const isHeld = message.explanationHeld === true,
    replayMoment = message.recording
      ? browserMomentOf(message.recording, isHeld)
      : message.nodeHistory && historyMomentOf(message, isHeld)
  return replayMoment === undefined ? {} : { replayMoment }
}
