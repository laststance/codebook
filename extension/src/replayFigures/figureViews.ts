import { stripTerminalControls } from '../utils/stripTerminalControls'

import { NOT_RECORDED, type FigureCell, type FigureMoment } from './figureParts'
import { startOfText } from './startOfText'

/** A value in a figure as the page draws it. */
export type FigureCellView = {
  text: string
  isGap?: true
  isChanged?: true
  /** Where the value was read, and that the figure shows only its start; the page shows it on hover. */
  hint?: string
}
/** The moment of a row or a step as the page draws it: pressing it moves the shared playhead there. */
export type FigureMomentView = {
  /** The event the press selects; absent when the replay's timeline lacks it. */
  sequence?: number
  /** The time, as the replay's position line writes it, and the line: `7.76 s · casing.ts:31`. The number of a stop is left out: it counts the declared stops, whose order need not be the recording's. */
  when: string
  wholePlace: string
}
/** The place of each event of the replay's timeline. */
export type FigurePositions = ReadonlyMap<number, number>

/** Takes terminal and bidirectional controls out of the texts of a figure, as every text of the summary loses them. @example shownWords({ title: 'How\u202E long' }) // => { title: 'How long' } */
export const shownWords = <Words extends Record<string, string>>(
  words: Words,
): Words =>
  Object.fromEntries(
    Object.entries(words).map(([name, text]) => [
      name,
      stripTerminalControls(text),
    ]),
  ) as Words
/** Words a cell for the page, a long value by its start. Called for every kind of figure. @param most - The most characters the figure shows of a value ({@link SHOWN_VALUE_CHARS}). @example cellViewOf({ isGap: true }, 80) // => { text: 'Not recorded at this moment', isGap: true } */
export function cellViewOf(cell: FigureCell, most: number): FigureCellView {
  if ('isGap' in cell) return { text: NOT_RECORDED, isGap: true }
  const { text, scope, isChanged } = cell
  return {
    text: startOfText(text, most),
    ...(isChanged ? { isChanged } : {}),
    hint:
      text.length > most
        ? `${scope} · cut here; the debugger holds more at this moment`
        : scope,
  }
}
/** Words the moment of a row or a step, and names its event when the timeline has it. @param newPage - The words of the application's page, given where a figure comes to another one ({@link viewOfTraceTable}). @example momentViewOf(row, positions) // => { sequence: 4, when: '0.42 s · a.ts:9', wholePlace: 'poll · src/a.ts:9' } */
export const momentViewOf = (
  { moment, time, place, wholePlace }: FigureMoment,
  positions: FigurePositions,
  newPage?: string,
): FigureMomentView => ({
  ...(positions.has(moment) ? { sequence: moment } : {}),
  when: [time, stripTerminalControls(place), newPage]
    .filter((part) => part !== undefined)
    .join(' · '),
  wholePlace: stripTerminalControls(wholePlace),
})
/** Masks what the learner typed as a secret ({@link StudyService.maskLearnerSecretsInText}). It runs on each whole value before the value is cut: the mask of the finished answer would not find a secret that lies across the cut. */
export type MaskText = (text: string) => string
/** Writes one value as the answer to a chat tells it, masked and then cut as on the page. @example tellCell('i', { text: '2', scope: 'Locals' }, { most: 80, maskText }) // => 'i = 2' */
export const tellCell = (
  name: string,
  cell: FigureCell,
  { most, maskText }: { most: number; maskText: MaskText },
): string =>
  `${name} = ${'isGap' in cell ? NOT_RECORDED : startOfText(maskText(cell.text), most)}`
