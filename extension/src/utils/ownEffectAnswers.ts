import {
  OWN_EFFECT_ANSWER_WAIT_MS,
  OWN_EFFECT_NOISE_WINDOW_MS,
} from '../constants'

/** One native effect Codebook issued that the editor has not answered yet. */
type OutstandingEffect = { issuedAtMs: number }

/**
 * Follows the native effects Codebook itself issues from their issue until the editor answers them, so a placement guard can tell an editor report that may still answer one of them from a learner's change; fed by {@link StudyWorkspace}'s effect wrappers ({@link PlacementReport.noteNativeEffect}) and asked by {@link PresentationGuards}' own-effect window.
 * An editor report counts as Codebook's while an effect is not answered yet, for at most the answer wait, and within the noise window after the newest answer. So a busy editor's late report of Codebook's own step is no learner change, and a step the editor never answers keeps no allowance open beyond the wait (Issue 398 Task 21).
 * @example
 * const answers = new OwnEffectAnswers()
 * const answer = answers.issue(0)
 * answers.follows(1_600) // => true: not answered yet, within the answer wait
 * answer(1_700)
 * answers.follows(3_000) // => true: within the noise window of the answer
 */
export class OwnEffectAnswers {
  private readonly outstanding = new Set<OutstandingEffect>()
  private latestAnswerAtMs: number | undefined

  /**
   * Creates the record with its two bounds.
   * @param answerWaitMs - How long an effect counts while not answered ({@link OWN_EFFECT_ANSWER_WAIT_MS}).
   * @param noiseWindowMs - How long a report counts after the newest answer ({@link OWN_EFFECT_NOISE_WINDOW_MS}).
   */
  constructor(
    private readonly answerWaitMs: number = OWN_EFFECT_ANSWER_WAIT_MS,
    private readonly noiseWindowMs: number = OWN_EFFECT_NOISE_WINDOW_MS,
  ) {}

  /**
   * Notes one effect Codebook issued now and gives back its answer.
   * @param issuedAtMs - When Codebook issued the effect (`performance.now()`).
   * @returns The answer, called with the time the editor answered: once, later calls do nothing; an answer past the wait answers nothing.
   * @example const answer = answers.issue(performance.now()); void result.then(() => answer(performance.now()))
   */
  issue(issuedAtMs: number): (answeredAtMs: number) => void {
    // An effect past its wait counts no more; it is dropped so effects that are never answered do not pile up.
    for (const effect of this.outstanding)
      if (issuedAtMs - effect.issuedAtMs > this.answerWaitMs)
        this.outstanding.delete(effect)
    const effect: OutstandingEffect = { issuedAtMs }
    this.outstanding.add(effect)
    return (answeredAtMs): void => {
      // A second answer, or an answer past the wait, opens no window.
      if (
        !this.outstanding.delete(effect) ||
        answeredAtMs - issuedAtMs > this.answerWaitMs
      )
        return
      this.latestAnswerAtMs = Math.max(
        this.latestAnswerAtMs ?? answeredAtMs,
        answeredAtMs,
      )
    }
  }

  /**
   * Says whether an editor report now may still answer one of Codebook's own effects.
   * @param nowMs - When the report is read (`performance.now()`).
   * @returns
   * - `true` while an effect issued within the answer wait is not answered yet, and within the noise window after the newest answer
   * - `false` otherwise, and before any effect
   * @example answers.follows(performance.now()) // => true 20 ms after Codebook revealed the Application
   */
  follows(nowMs: number): boolean {
    for (const effect of this.outstanding)
      if (nowMs - effect.issuedAtMs <= this.answerWaitMs) return true
    return (
      this.latestAnswerAtMs !== undefined &&
      nowMs - this.latestAnswerAtMs <= this.noiseWindowMs
    )
  }
}
