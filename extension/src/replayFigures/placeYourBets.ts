import { z } from 'zod'

import { stripTerminalControls } from '../utils/stripTerminalControls'

import {
  cellOf,
  momentOf,
  shortValueOf,
  stopAt,
  type FigureMoment,
  type Report,
  type StopsBySequence,
} from './figureParts'
import {
  momentViewOf,
  shownWords,
  type FigureMomentView,
  type FigurePositions,
} from './figureViews'
import {
  commonFields,
  factPath,
  plainText,
  stopSequence,
  TEXT_LIMITS,
} from './recordFields'

/** Place Your Bets: one question about one recorded value, with other answers a reader may think of. The record never holds the recorded one: the author would then write a value ({@link choicesOf} adds it). */
export const placeYourBetsSchema = z.strictObject({
  ...commonFields,
  kind: z.literal('place-your-bets'),
  question: plainText(TEXT_LIMITS.point),
  stop: stopSequence,
  fact: factPath,
  guesses: z.array(plainText(TEXT_LIMITS.label)).min(1).max(4),
})
type PlaceYourBetsRecord = z.infer<typeof placeYourBetsSchema>
/** A Place Your Bets figure with its recorded answer. */
export type PlaceYourBetsFigure = Pick<
  PlaceYourBetsRecord,
  'kind' | 'id' | 'title' | 'point' | 'question' | 'fact'
> & {
  /** Every answer to choose from, in an order that does not give the recorded one away. */
  choices: string[]
  /** The place of the recorded value among the choices. */
  recorded: number
  answer: FigureMoment
}
/** A Place Your Bets figure as the page draws it. It has no `point` like every other figure, because the page shows that sentence before the figure: here it is the `reason` behind the answer. */
export type PlaceYourBetsView = Pick<
  PlaceYourBetsFigure,
  'kind' | 'id' | 'title' | 'question' | 'fact' | 'choices' | 'recorded'
> & { reason: string; answer: FigureMomentView; point?: undefined }

/** A text in quotation marks, with its mark and what stands between. */
const QUOTED_TEXT = /^(["'`])(.*)\1$/s
/** A number or a name with a meaning of its own, which is no text without its quotation marks. */
const LITERAL =
  /^(?:-?[\d._]+(?:e[+-]?\d+)?n?|-?Infinity|NaN|true|false|null|undefined|nil|None)$/i
/**
 * Writes a guess the way the recording writes its value, so that the quotation marks of one answer do not give it away: an inspection writes a text without them, a debugger with its own.
 * Called by {@link choicesOf} for each guess.
 * @example inFormOf('"light"', "'dark'") // => "'light'"
 * @example inFormOf('120', '"120"') // => '120'
 */
function inFormOf(guess: string, recorded: string): string {
  const inner =
    QUOTED_TEXT.exec(guess)?.[2] ?? (LITERAL.test(guess) ? undefined : guess)
  if (inner === undefined) return guess
  const mark = QUOTED_TEXT.exec(recorded)?.[1]
  if (mark !== undefined) return `${mark}${inner}${mark}`
  return LITERAL.test(recorded) ? `"${inner}"` : inner
}
/** Puts the answers in an order that says nothing about them: numbers by size, else by their letters. Called by {@link choicesOf}. @example inPlainOrder(['12', '6']) // => ['6', '12'] */
const inPlainOrder = (choices: readonly string[]): string[] =>
  choices.every((choice) => Number.isFinite(Number(choice)))
    ? choices.toSorted((one, other) => Number(one) - Number(other))
    : choices.toSorted()
/** Puts the recorded value among the guesses, or notes a guess that is the recorded value or stands twice. Called by {@link resolvePlaceYourBets}. @example choicesOf(['12', '0'], '6', report) // => ['0', '6', '12'] */
function choicesOf(
  guesses: readonly string[],
  recorded: string,
  report: Report,
): string[] {
  // Cleaned before they are compared: a guess that differs by an invisible character alone would stand beside the recorded value and look the same.
  const written = guesses.map((guess) =>
    inFormOf(stripTerminalControls(guess), recorded),
  )
  written.forEach((guess, index) => {
    if (guess === recorded)
      report.add(
        `guesses[${index}]`,
        'is what the stop recorded. Write only the other answers; Codebook adds the recorded one.',
      )
    if (written.indexOf(guess) < index)
      report.add(
        `guesses[${index}]`,
        `repeats guesses[${written.indexOf(guess)}].`,
      )
  })
  return inPlainOrder([...written, recorded])
}
/** Reads the answer of a Place Your Bets figure. Called by {@link resolveExplainer}. @example resolvePlaceYourBets(record, stops, report).choices // => ['0', '6', '12'] */
export function resolvePlaceYourBets(
  {
    kind,
    id,
    title,
    point,
    question,
    stop,
    fact,
    guesses,
  }: PlaceYourBetsRecord,
  stops: StopsBySequence,
  report: Report,
): PlaceYourBetsFigure | undefined {
  const cited = stopAt(stop, '', stops, report)
  if (!cited) return undefined
  const cell = cellOf({ fact, isGap: false, stop: cited }, 'fact', report)
  const value =
    cell && shortValueOf(cell, { fact, stop, place: 'fact' }, report)
  if (!value) return undefined
  const choices = choicesOf(guesses, value.text, report)
  return {
    ...{ kind, id, title, point, question, fact, choices },
    recorded: choices.indexOf(value.text),
    answer: momentOf(cited),
  }
}

/** Gives a Place Your Bets figure its form for the page. Called by {@link figureViewOf}. @example viewOfPlaceYourBets(figure, positions).reason // => 'The query asks for six rows.' */
export const viewOfPlaceYourBets = (
  {
    kind,
    id,
    title,
    point: reason,
    question,
    fact,
    choices,
    recorded,
    answer,
  }: PlaceYourBetsFigure,
  positions: FigurePositions,
): PlaceYourBetsView => ({
  ...{ kind, id, choices, recorded },
  ...shownWords({ title, question, fact, reason }),
  answer: momentViewOf(answer, positions),
})
/** Tells what a Place Your Bets figure asks and what it answers. Called by {@link drawnFigureOf}. @example tellPlaceYourBets(figure) // => ['before the guess: “How many rows come back?” 0, 6, 12', 'after it: stop 5 recorded rows.length = 6'] */
export const tellPlaceYourBets = ({
  question,
  choices,
  recorded,
  answer: { stop },
  fact,
}: PlaceYourBetsFigure): string[] => [
  `before the guess: “${question}” ${choices.join(', ')}`,
  `after it: stop ${stop} recorded ${fact} = ${choices[recorded] ?? ''}`,
]
