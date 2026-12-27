import type { OutputPiece } from './movePieces'

/** The end of a text after which a new word begins: a blank or a line end, or a complete control sequence, which belongs to no word. */
const WORD_IS_OVER = /(?:\s|(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~])$/

/** How much of a text's end is looked at: longer than any color code. */
const WORD_END_CHARS = 64

/** A control sequence at the end of a text whose last byte is still missing; a blank may stand inside one (`ESC [ 2 SP q` sets the cursor's form). */
const SEQUENCE_IS_OPEN = /(?:\u001B|(?:\u001B\[|\u009B)[0-?]*[ -/]*)$/

/** What completes such a sequence at the beginning of the next text, or carries it on to that text's end. */
const SEQUENCE_REST = /^\[?[0-?]*[ -/]*(?:[@-~]|$)/

/** Finds the control sequence a text ends in the middle of. @example openSequenceOf('a\u001B[2 ') // => '\u001B[2 ' */
function openSequenceOf(text: string): string | undefined {
  return SEQUENCE_IS_OPEN.exec(text.slice(-WORD_END_CHARS))?.[0]
}

/** Whether whatever follows a text begins a new word. */
function endsItsWord(text: string): boolean {
  return (
    openSequenceOf(text) === undefined &&
    WORD_IS_OVER.test(text.slice(-WORD_END_CHARS))
  )
}

/** Measures how much of a text still belongs to the one before it: the rest of its word, or of its control sequence, in which a blank ends nothing. */
function restLengthOf(text: string, before: string): number {
  if (endsItsWord(before)) return 0
  const sequence =
    openSequenceOf(before) === undefined
      ? 0
      : (SEQUENCE_REST.exec(text)?.[0].length ?? 0)
  return sequence + text.slice(sequence).search(/\s|$/)
}

/**
 * Measures a text up to the end of its last whole word.
 *
 * Why it exists: a very long line is let go in parts that end anywhere, so the end of a part may be the beginning of a value. Called by {@link ArrivalOrderedOutput} for a text of which a rest still waits: the word both share is shown whole, or not at all.
 * @param text - The text whose rest still waits.
 * @returns The length without an unfinished last word; the whole length when a blank or a control sequence ends it.
 * @example wholeWordsLength('made session k7Q2') // => 13
 */
export function wholeWordsLength(text: string): number {
  if (endsItsWord(text)) return text.length
  let length = text.length - (openSequenceOf(text)?.length ?? 0)
  while (length > 0 && !/\s/.test(text.charAt(length - 1))) length--
  return length
}

/**
 * Gives a word that arrived in several parts to the text it began in.
 *
 * Why it exists: a chunk may end inside a value, and what stands between its two parts (a line of the other channel, a stop, an answer) would then part them for good. An answer that names the value later finds it only whole, so a replay would keep both halves; a control sequence cut in two would reach the terminal as letters. Called by {@link ArrivalOrderedOutput} for everything its stages give out, which are whole words.
 * @param pieces - The parts in their order.
 * @returns The parts with each word in the one it began in; a part that was only the rest of a word is missing.
 * @example
 * keepWordsWhole([{ origin: 1, text: 'session k7Q2' }, { origin: 2, text: 'xW9b made\n' }])
 * // => [{ origin: 1, text: 'session k7Q2xW9b' }, { origin: 2, text: ' made\n' }]
 */
export function keepWordsWhole<Origin>(
  pieces: readonly OutputPiece<Origin>[],
): OutputPiece<Origin>[] {
  const whole: OutputPiece<Origin>[] = []
  for (const { origin, text } of pieces) {
    const before = whole.at(-1)
    const restLength = before ? restLengthOf(text, before.text) : 0
    if (before) before.text += text.slice(0, restLength)
    if (restLength < text.length)
      whole.push({ origin, text: text.slice(restLength) })
  }
  return whole
}
