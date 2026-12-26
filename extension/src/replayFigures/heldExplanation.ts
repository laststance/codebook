import type { PlaceYourBetsFigure } from './placeYourBets'
import type { SavedFigure } from './resolveExplainer'

/** The figures of a replay, as its store read them. */
type Figures = readonly SavedFigure[] | undefined

/** Gives the questions of an explanation that a reader answers before the recorded value shows. @example betsOf([table, bet]) // => [bet] */
const betsOf = (figures: Figures): PlaceYourBetsFigure[] =>
  (figures ?? []).filter((figure) => figure.kind === 'place-your-bets')

/**
 * Chooses the moment a replay opens at when its explanation asks for a guess: the native debugger shows what the playhead's stop holds, so a replay that opened at the stop of an answer would tell it before the question is read.
 * Called for every open of a replay: by {@link ReplayOpening.openNodeHistory} with the events of a history, and by {@link ReplayOpening.loadPlayback} with the times of a browser recording. Where the learner moves the replay is their choice.
 * @param figures - The figures of the explanation.
 * @param moments - The moments the replay can stand at, in the order of its timeline.
 * @param wished - Where it opens without a question, the best place first: where the learner left it, then its usual opening.
 * @returns
 * - Without a question the first wished moment there is
 * - Else the first one before every answer ({@link PlaceYourBetsFigure.answerMoments})
 * - Else the last moment before the answers; `undefined` when there is none, so that nothing is selected
 * @example momentBeforeBets(figures, [1, 2, 3], [undefined, 2]) // => 1 when stop 2 holds the answer
 */
export function momentBeforeBets(
  figures: Figures,
  moments: readonly number[],
  wished: readonly (number | undefined)[],
): number | undefined {
  const answers = new Set(
    betsOf(figures).flatMap(({ answerMoments }) => answerMoments),
  )
  const firstAnswer = moments.findIndex((moment) => answers.has(moment))
  if (firstAnswer === -1) return wished.find((moment) => moment !== undefined)
  const before = moments.slice(0, firstAnswer)
  return (
    wished.find((moment) => moment !== undefined && before.includes(moment)) ??
    before.at(-1)
  )
}

/** Tells one question from another, so that a save with other words around the same questions does not close the explanation again. @example questionKeyOf(bet) // => '["tries","How many tries?","tries",["1","3"]]' */
const questionKeyOf = ({
  id,
  question,
  fact,
  choices,
}: PlaceYourBetsFigure): string => JSON.stringify([id, question, fact, choices])

/**
 * Remembers whether the explanation of the shown replay waits behind its questions: its summary, sequence, steps and other figures name recorded values, and would give an answer away before the guess.
 * The Study workspace has one, because the Learning summary, the Study pane and the panel are pages of their own. It lives as long as the replay is open: nothing about a guess is saved.
 * @example const held = new HeldExplanation(); held.fieldFor(figures) // => { explanationHeld: true } for a figure that asks
 */
export class HeldExplanation {
  private readonly done = new Set<string>()

  /** Begins again with every question open; called when a replay opens. @example held.reset() */
  reset(): void {
    this.done.clear()
  }

  /** Shows the explanation: the learner asked for it, or answered every question. Called for the page's `show-explanation` action. @example held.show(figures) */
  show(figures: Figures): void {
    for (const bet of betsOf(figures)) this.done.add(questionKeyOf(bet))
  }

  /**
   * Gives the Study message its field; called for each message.
   * @param figures - The figures of the shown replay.
   * @returns `explanationHeld` while a question is open; nothing otherwise, so the message of an explanation without questions stays as it is.
   * @example held.fieldFor([table]) // => {}
   */
  fieldFor(figures: Figures): { explanationHeld?: true } {
    return betsOf(figures).some((bet) => !this.done.has(questionKeyOf(bet)))
      ? { explanationHeld: true }
      : {}
  }
}
