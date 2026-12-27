import type { LearningStepId } from '../domainTypes'

/**
 * Picks the step a browser replay's selected-step block describes; called by the Study pane's page at every Study message, and self-contained because the page receives it as source text.
 * A step is selectable only with a recorded position. The learner's chosen step counts while the presented position is less than `toleranceMs` from the position it was activated at; otherwise the first selectable step, in material order, that matches the presented observation is selected; otherwise the first one without an observation, such as a verified result, whose own position has just been reached, because before it the replay still shows what came before the result; and otherwise none.
 * @param input.steps - The material's steps, in order, each with its id and, when it cites an observation, that observation's snapshot URI.
 * @param input.positions - The recorded positions of the steps that have one.
 * @param input.presentedSnapshotUri - The presented observation's snapshot URI, if any.
 * @param input.presentedMs - The presented position, if any.
 * @param input.chosen - The step the learner last activated in the sequence and its position, if any.
 * @param input.toleranceMs - How close the presented position must be to the chosen one for the chosen step to count, and how far it may be past the position of a step without an observation.
 * @returns The selected step's id, or `undefined` when none is selected.
 * @example selectedLearningStep({ steps, positions, presentedSnapshotUri: 'a', presentedMs: 100, chosen: undefined, toleranceMs: 1 }) // => 'first-match'
 */
export function selectedLearningStep(input: {
  steps: readonly { id: string; snapshotUri?: string }[]
  positions: readonly { stepId: LearningStepId; elapsedMs: number }[]
  presentedSnapshotUri: string | undefined
  presentedMs: number | undefined
  chosen: { stepId: LearningStepId; positionMs: number } | undefined
  toleranceMs: number
}): string | undefined {
  const selectable = input.steps.filter((step) =>
    input.positions.some((position) => position.stepId === step.id),
  )
  const chosen = input.chosen
  // The chosen step counts only while its own position is presented.
  if (
    chosen &&
    input.presentedMs !== undefined &&
    Math.abs(input.presentedMs - chosen.positionMs) < input.toleranceMs &&
    selectable.some((step) => step.id === chosen.stepId)
  )
    return chosen.stepId
  const byObservation = selectable.find(
    (step) =>
      step.snapshotUri !== undefined &&
      step.snapshotUri === input.presentedSnapshotUri,
  )
  if (byObservation) return byObservation.id
  const { presentedMs } = input
  if (presentedMs === undefined) return undefined
  // A step that cites a stop is shown by that stop alone, so a moment that is still loading shows none.
  return selectable.find(
    (step) =>
      step.snapshotUri === undefined &&
      input.positions.some(
        ({ stepId, elapsedMs }) =>
          stepId === step.id &&
          presentedMs >= elapsedMs &&
          presentedMs - elapsedMs < input.toleranceMs,
      ),
  )?.id
}
