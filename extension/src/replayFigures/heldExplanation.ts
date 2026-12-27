import type { StudyId } from '../domainTypes'

import type { PlaceYourBetsFigure } from './placeYourBets'
import type { SavedFigure } from './resolveExplainer'
import type { SavedRecord } from './savedExplainers'

/** The figures of a replay, as its store read them. */
type Figures = readonly SavedFigure[] | undefined

/** Gives the questions of an explanation that a reader answers before the recorded value shows. @example betsOf([table, bet]) // => [bet] */
const betsOf = (figures: Figures): PlaceYourBetsFigure[] =>
  (figures ?? []).filter((figure) => figure.kind === 'place-your-bets')

/**
 * Chooses the moment a replay opens at when its explanation asks for a guess: the native debugger shows what the playhead's stop holds, so a replay that opened at the stop of an answer would tell it before the question is read.
 * Called for a replay the learner never moved: by {@link ReplayOpening.openNodeHistory} with the events of a history, and through {@link openingOfRecording} with the times of a browser recording. A place the learner went to always comes back, also behind an answer: whoever was there has seen it.
 * @param figures - The figures of the explanation.
 * @param moments - The moments the replay can stand at, in the order of its timeline.
 * @param usual - Where it opens without a question.
 * @returns
 * - The usual moment without a question, and when it stands before every answer ({@link PlaceYourBetsFigure.answerMoments})
 * - Else the last moment before the answers; `undefined` when there is none, so that nothing is selected
 * @example momentBeforeBets(figures, [1, 2, 3], 2) // => 1 when stop 2 holds the answer
 */
export function momentBeforeBets(
  figures: Figures,
  moments: readonly number[],
  usual: number | undefined,
): number | undefined {
  const answers = new Set(
    betsOf(figures).flatMap(({ answerMoments }) => answerMoments),
  )
  const firstAnswer = moments.findIndex((moment) => answers.has(moment))
  if (firstAnswer === -1) return usual
  const before = moments.slice(0, firstAnswer)
  return usual !== undefined && before.includes(usual) ? usual : before.at(-1)
}

/** Says whether saved records hold a question, before anything of the recording is read for them. Called by {@link NodeHistoryStore.saveLearningMaterial}. @example hasQuestion([{ kind: 'carry' }]) // => false */
export const hasQuestion = (records: readonly SavedRecord[]): boolean =>
  records.some(({ kind }) => kind === 'place-your-bets')

/** Says whether an explanation asks before it tells. @example asksForGuess([table]) // => false */
export const asksForGuess = (figures: Figures): boolean =>
  betsOf(figures).length > 0

/**
 * Says whether the learner went to the saved place of a history. Codebook stores no place it opened a replay at itself, but Codebook 0.2.197 and earlier did, and their files do not tell.
 * They opened a replay at its usual place, so any other one is the learner's, and so is one saved while the present explanation already asked for a guess, which those versions cannot ask. The usual opening place saved earlier can be theirs, and must not show an answer; without a question both open at one event.
 * Called by {@link ReplayOpening.openNodeHistory}.
 * @param saved - The saved event.
 * @param usual - Where the replay opens when nobody has moved it.
 * @param isUnderQuestion - Whether the present explanation asks for a guess and was there when the place was saved.
 * @example isPlaceOfLearner(2, 2, false) // => false
 */
export const isPlaceOfLearner = (
  saved: number,
  usual: number | undefined,
  isUnderQuestion: boolean,
): boolean => saved !== usual || isUnderQuestion

/** Says whether an event of a history holds an answer or comes after one; such a place is the learner's own, because no replay that asks opens there. Called by {@link NodeHistoryStore.saveLearningMaterial}. @example isBehindAnswer([betOnStop5], 8) // => true */
export const isBehindAnswer = (
  figures: Figures,
  sequence: number | undefined,
): boolean =>
  sequence !== undefined &&
  betsOf(figures).some(({ answerMoments }) =>
    answerMoments.some((moment) => moment <= sequence),
  )

/** Tells one question from another, so that a save with other words around the same questions does not close the explanation again. @example questionKeyOf(bet) // => '["tries","How many tries?","tries",["1","3"]]' */
const questionKeyOf = ({
  id,
  question,
  fact,
  choices,
}: PlaceYourBetsFigure): string => JSON.stringify([id, question, fact, choices])

/** The moment a replay opened at, as {@link HeldExplanation} watches it. */
interface OpeningMoment {
  studyId: StudyId
  /** Its event or its time; `undefined` until the replay shows its first moment. */
  moment?: number
  /** Whether the debugger was left without its values when it was shown last. */
  isHeld: boolean
}

/**
 * Remembers whether the explanation of the shown replay waits behind its questions: its summary, sequence, steps and other figures name recorded values, and would give an answer away before the guess. The debugger's values of the moment the replay opened at wait with it when they stand behind an answer.
 * The Study workspace has one, because the Learning summary, the Study pane and the panel are pages of their own. It lives as long as the replay is open: nothing about a guess is saved.
 * @example const held = new HeldExplanation(); held.fieldFor(figures) // => { explanationHeld: true } for a figure that asks
 */
export class HeldExplanation {
  private readonly done = new Set<string>()
  private opening?: OpeningMoment

  /**
   * Begins again with every question open; called when a replay opens.
   * @param openedStudyId - The study whose first moment is watched for {@link holdsValuesAt}; omitted for the Wiki's evidence, which shows the moment an article names with its values.
   * @example held.reset(studyId)
   */
  reset(openedStudyId?: string): void {
    this.done.clear()
    this.opening =
      openedStudyId === undefined
        ? undefined
        : { studyId: openedStudyId, isHeld: false }
  }

  /**
   * Shows the explanation: the learner asked for it, or answered every question. Called for the page's `show-explanation` action.
   * @returns `true` when the debugger holds the values of the shown moment back, which are to be presented now.
   * @example if (held.show(figures)) await this.host.showHeldValues()
   */
  show(figures: Figures): boolean {
    for (const bet of betsOf(figures)) this.done.add(questionKeyOf(bet))
    return this.endHold()
  }

  /**
   * Says whether the debugger is to be left without the values of a moment; asked for every moment a replay presents.
   * Why: a replay returns to the place the learner left, also behind an answer, and Run and Debug stands open beside the question. Only the moment the replay opened at is held: whoever moves on, or asks for a stop in the debugger, wants to see it.
   * @param studyId - The shown replay.
   * @param moment - The moment's event, or its time in a browser recording.
   * @param figures - The figures of its explanation.
   * @returns `true` for the opening moment while a question is open and the moment stands at or behind an answer ({@link isBehindAnswer}).
   * @example held.holdsValuesAt(studyId, 4, [betOnStop4]) // => true, until the learner has guessed or moved
   */
  holdsValuesAt(studyId: StudyId, moment: number, figures: Figures): boolean {
    const { opening } = this
    if (opening?.studyId !== studyId) return false
    opening.moment ??= moment
    if (opening.moment !== moment) this.endHold()
    else
      opening.isHeld =
        Boolean(this.fieldFor(figures).explanationHeld) &&
        isBehindAnswer(figures, moment)
    return this.isHoldingValues()
  }

  /** Says whether the debugger stands without the values of the shown moment now, so that it shows no other moment of the same stop yet. Asked as an Extension replay's moment is committed ({@link StudyWorkspace.commitExtensionMoment}). @example held.isHoldingValues() // => true until the learner has guessed or moved */
  isHoldingValues(): boolean {
    return this.opening?.isHeld ?? false
  }

  /** Lets every moment show its values from now on: the learner moved on, asked for a stop in the debugger, or opened the explanation. @returns Whether the values of the shown moment were held. @example held.endHold() */
  endHold(): boolean {
    const wasHeld = this.isHoldingValues()
    this.opening = undefined
    return wasHeld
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
