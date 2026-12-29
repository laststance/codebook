import type {
  ConfiguredObservation,
  ConfiguredStudy,
} from '../configuredStudySchemas'
import type { LearningStepId } from '../domainTypes'
import type { LearningSummary } from '../learningSummarySchemas'
import type { RecordingContext } from '../recordingSchemas'

import { pagesWhereChanged } from './pagesWhereChanged'

/** Finds the pause a step of the summary cites, by its snapshot and the source it ran. Called by {@link projectLearningSummary}. @example citedPauseOf(step, study.observations)?.elapsedMs // => 1250.5 */
function citedPauseOf(
  { reference }: LearningSummary['steps'][number],
  observations: ConfiguredStudy['observations'],
): ConfiguredObservation | undefined {
  if (!reference || !('snapshotUri' in reference)) return undefined
  return observations.find(
    (value) =>
      value.snapshotUri === reference.snapshotUri &&
      value.source.hash === reference.sourceHash,
  )
}

/** Names the page at each step that comes to another one, so the sequence and the list of steps say where the path goes on. Called by {@link projectLearningSummary}. @example stepPagesOf(steps, study.observations) // => { pages: [{ stepId: 'submit', words: 'on /orders/new' }, { stepId: 'list', words: 'on /orders' }] }, and {} for a study that names no pages */
function stepPagesOf(
  steps: LearningSummary['steps'],
  {
    observations,
    resultPage,
  }: Pick<ConfiguredStudy, 'observations' | 'resultPage'>,
): { pages?: { stepId: LearningStepId; words: string }[] } {
  const newPages = pagesWhereChanged(
    steps.map((step) => {
      // A step without a pause that cites anything cites the result.
      const isResult =
        step.reference !== undefined && !('snapshotUri' in step.reference)
      return isResult && resultPage !== undefined
        ? { path: resultPage, basis: 'address' as const }
        : citedPauseOf(step, observations)?.page
    }),
  )
  const pages = steps.flatMap(({ id }, index) => {
    const words = newPages[index]
    return words === undefined ? [] : [{ stepId: id, words }]
  })
  return pages.length === 0 ? {} : { pages }
}

/** Supplies checked stop and result-frame navigation when replay builds the saved learning reader. @param study - Retained learning and stops. @param phases - Verified recording phase times. @returns Saved learning with navigable positions, the steps linked to an operation mark and the pages the steps come to, or undefined when absent. @example projectLearningSummary(study, context.phases)?.positions.find(position => position.stepId === 'result') */
export function projectLearningSummary(
  study:
    | Pick<
        ConfiguredStudy,
        'learningSummary' | 'observations' | 'operations' | 'resultPage'
      >
    | undefined,
  phases?: RecordingContext['phases'],
) {
  const summary = study?.learningSummary
  if (!summary || !study) return
  const positions: { stepId: LearningStepId; elapsedMs: number }[] = []
  // A step that names an operation of this run links to that operation's mark; a number with no operation leaves the step unlinked.
  const operationLinks = summary.content.steps.flatMap((step) =>
    step.operationIndex !== undefined &&
    study.operations?.some((record) => record.index === step.operationIndex)
      ? [{ stepId: step.id, operationIndex: step.operationIndex }]
      : [],
  )
  for (const step of summary.content.steps) {
    const reference = step.reference
    if (!reference) continue
    if ('snapshotUri' in reference) {
      const observation = citedPauseOf(step, study.observations)
      if (observation)
        positions.push({ stepId: step.id, elapsedMs: observation.elapsedMs })
      continue
    }
    const resultFrame = phases?.find(
      (phase) =>
        phase.phase === 'after' &&
        phase.rendererConfirmedMs !== undefined &&
        ('captureHash' in reference
          ? phase.hash === reference.captureHash
          : true),
    )
    // The renderer ACK follows the phase video frame; seeking to its earlier pixels receipt can show the preceding stream frame.
    if (resultFrame?.rendererConfirmedMs !== undefined)
      positions.push({
        stepId: step.id,
        elapsedMs: resultFrame.rendererConfirmedMs,
      })
  }
  return {
    ...summary,
    positions,
    operationLinks,
    ...stepPagesOf(summary.content.steps, study),
  }
}
