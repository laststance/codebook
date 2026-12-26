import { z } from 'zod'

import { stripTerminalControls } from '../utils/stripTerminalControls'

import { compareReadings } from './compareValues'
import {
  cellOf,
  momentOf,
  shortValueOf,
  stopAt,
  type FigureMoment,
  type Report,
  type ShortValue,
  type StopsBySequence,
} from './figureParts'
import {
  momentViewOf,
  shownWords,
  type FigureMomentView,
  type FigurePositions,
} from './figureViews'
import { valuesShownAt } from './recordedFact'
import {
  commonFields,
  factPath,
  plainText,
  stopSequence,
  TEXT_LIMITS,
} from './recordFields'
import { isLiteral, quotedPartsOf } from './valueText'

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
  /** Every moment whose stop can show the answer under its own name, that of `answer` among them. A replay opens before the first one ({@link momentBeforeBets}). */
  answerMoments: number[]
}
/** A Place Your Bets figure as the page draws it. It has no `point` like every other figure, because the page shows that sentence before the figure: here it is the `reason` behind the answer. */
export type PlaceYourBetsView = Pick<
  PlaceYourBetsFigure,
  'kind' | 'id' | 'title' | 'question' | 'fact' | 'choices' | 'recorded'
> & { reason: string; answer: FigureMomentView; point?: undefined }

/**
 * Writes a guess the way the recording writes its value, so that the quotation marks of one answer do not give it away: an inspection writes a text without them, a debugger with its own.
 * Called by {@link choicesOf} for each guess.
 * @example inFormOf('"light"', "'dark'") // => "'light'"
 * @example inFormOf('120', '"120"') // => '120'
 */
function inFormOf(guess: string, recorded: string): string {
  const inner =
    quotedPartsOf(guess)?.inner ?? (isLiteral(guess) ? undefined : guess)
  if (inner === undefined) return guess
  const mark = quotedPartsOf(recorded)?.mark
  if (mark !== undefined) return `${mark}${inner}${mark}`
  return isLiteral(recorded) ? `"${inner}"` : inner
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
/** Says whether a text holds a value as a word or a number of its own: 6 stands in “6件” and not in 16 or 6.5. Called for the words that stand before a guess and by {@link answerMomentsOf}. @example holdsValue('Why the door is open', "'open'") // => true */
function holdsValue(text: string, value: string): boolean {
  const bare = (quotedPartsOf(value)?.inner ?? value).trim()
  if (bare === '') return false
  // A hyphen is no sign of its own here, and with the flag `u` an escaped one is an error.
  const literal = bare.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
  return new RegExp(`(?<![\\w.])${literal}(?!\\w|[.,]\\d)`, 'u').test(text)
}
/** Finds every moment at which the debugger can show the answer under its own name, also as one of several values of that name or inside the preview of an object that was not opened. Called by {@link resolvePlaceYourBets}. @example answerMomentsOf('delay', answer, stops) // => [5, 8] when stop 5 held the value of stop 8 already */
const answerMomentsOf = (
  fact: string,
  answer: ShortValue,
  stops: StopsBySequence,
): number[] =>
  [...stops.values()]
    .filter((stop) => {
      const { readings, previews } = valuesShownAt(stop, fact)
      return (
        readings.some(
          (held) => compareReadings(held, answer.readings) !== 'other',
        ) || previews.some((preview) => holdsValue(preview, answer.text))
      )
    })
    .map(({ moment }) => moment)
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
    answerMoments: answerMomentsOf(fact, value, stops),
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
/** The words of an explanation a reader sees before the guess. */
export type ExplanationWords = { title: string; question: string }
/** Names what a reader sees of an answer at once, whatever it says. Called by {@link standsOut}. @example lookOf('120') // => 'number' */
function lookOf(choice: string): string {
  if (quotedPartsOf(choice)) return 'text in quotation marks'
  return /^-?[\d.]/.test(choice) ? 'number' : 'word without quotation marks'
}
/** Says whether the recorded answer is the only one of its look, so that nobody has to think. Called by {@link tellPlaceYourBets}. @example standsOut(["'120'", '12', '1200'], 0) // => true */
const standsOut = (choices: readonly string[], recorded: number): boolean => {
  const looks = choices.map(lookOf)
  return looks.filter((look) => look === looks[recorded]).length === 1
}
/**
 * Tells what a Place Your Bets figure asks and what it answers, and which words of the author stand there before the guess with the answer in them: Codebook can hold back the explanation, not its title or the question.
 * Called by {@link drawnFigureOf}.
 * @param explanation - The words of the explanation, which lists show too; none where it is not known.
 * @example tellPlaceYourBets(figure) // => ['before the guess: “How many rows come back?” 0, 6, 12', 'after it: stop 5 recorded rows.length = 6']
 */
export function tellPlaceYourBets(
  {
    title,
    question,
    choices,
    recorded,
    answer: { stop },
    fact,
  }: PlaceYourBetsFigure,
  explanation?: ExplanationWords,
): string[] {
  const answer = choices[recorded] ?? ''
  const early = [
    {
      text: explanation?.title ?? '',
      warning:
        'the title of the explanation holds the recorded value: it stands in the Learning Library and above the question. Write another title.',
    },
    {
      text: explanation?.question ?? '',
      warning:
        'the question of the explanation holds the recorded value: it stands in the Learning Library and above the guess. Write it without the value.',
    },
    {
      text: title,
      warning:
        'the title holds the recorded value: the reader sees it before the guess. Write another one.',
    },
    {
      text: question,
      warning:
        'the question holds the recorded value: the reader sees it before the guess. Ask without it.',
    },
  ]
  return [
    `before the guess: “${question}” ${choices.join(', ')}`,
    `after it: stop ${stop} recorded ${fact} = ${answer}`,
    ...early.flatMap(({ text, warning }) =>
      holdsValue(text, answer) ? [warning] : [],
    ),
    ...(standsOut(choices, recorded)
      ? [
          `the recorded value is the only answer that is a ${lookOf(answer)}, so the reader can tell it by its look. Write guesses of its kind.`,
        ]
      : []),
  ]
}
