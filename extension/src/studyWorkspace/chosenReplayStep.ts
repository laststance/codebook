import type { LearningStepId, StudyId } from '../domainTypes'

/** A step of an explanation the learner pressed, and the moment the replay went to for it. */
interface ChosenStep {
  studyId: StudyId
  stepId: LearningStepId
  positionMs: number
}

/**
 * Remembers which step of a page's replay the learner pressed last. Several steps can stand at one stop, and the recording does not tell which of them the learner reads.
 * The Study workspace has one, because the Learning summary, the Study pane and the strip of controls are pages of their own and have to name the same step. {@link PaneMessages} notes the press, {@link StudyMessages} reads it. Nothing of it is saved: a replay that opens again starts with the first step of its moment, for which {@link ReplayOpening} forgets the press.
 * @example const chosen = new ChosenReplayStep(); chosen.note({ studyId, stepId: 'insert', positionMs: 1_250 })
 */
export class ChosenReplayStep {
  private step?: ChosenStep

  /** Keeps the step of a press; one of another replay takes its place. @example chosen.note({ studyId, stepId: 'insert', positionMs: 1_250 }) */
  note(step: ChosenStep): void {
    this.step = step
  }

  /** Forgets the press, because a recording is opened: also the replay it belongs to, when the learner comes back to it from another one. @example chosen.forget() */
  forget(): void {
    this.step = undefined
  }

  /** Gives the step pressed in a replay. It counts while the replay shows its moment ({@link selectedLearningStep}). @example chosen.of(otherStudyId) // => undefined */
  of(studyId: StudyId | undefined): ChosenStep | undefined {
    return this.step?.studyId === studyId ? this.step : undefined
  }
}
