import { WIKI_HIDDEN_VALUE_MIN_CHARS } from '../constants'

import type { HiddenValue } from './hiddenValuesOf'
import { looseTextOf, type LooseText } from './looseTextOf'
import type { TextRange } from './maskedSource'

/** A place of a text that repeats a hidden value. */
export type FoundValue<Value extends HiddenValue> = TextRange & {
  value: Value
}
/** A value with the readings it is compared by. */
type SoughtValue<Value extends HiddenValue> = {
  value: Value
  /** Without blanks, quote marks and what joins two texts. */
  joined: string
  /** As it is written, its escaped characters read. */
  whole: string
  /** Whether it counts only as a word of its own: a word, a number and a short text stand in longer ones by chance. */
  needsBorder: boolean
  /** Whether it is too short to say anything but as a value: directly behind a quote mark, `=` or `:`. */
  needsSign: boolean
}

/** A letter, a digit or a sign a name can hold. */
const NAME_CHARACTER = /[\p{L}\p{N}_$]/u
/** One word, or one number. */
const PLAIN = /^(?:\p{L}+|[\d\s.,_-]+)$/u
/** The fewest characters that say enough to be found inside a longer word. */
const TELLING_CHARS = 8
/** The sign behind which a value stands, with the blanks between the two. */
const BEHIND_SIGN = /["'`=:]\s*$/

/** Reads a value for the search. Called by {@link createValueSearch}. */
function soughtOf<Value extends HiddenValue>(value: Value): SoughtValue<Value> {
  const { decoded, joined } = looseTextOf(value.written)
  const isPlain = PLAIN.test(decoded.trim())
  const isShort = joined.length < WIKI_HIDDEN_VALUE_MIN_CHARS
  return {
    value,
    joined,
    whole: decoded.trim(),
    needsBorder: isPlain || joined.length < TELLING_CHARS,
    needsSign: isShort && (isPlain || !NAME_CHARACTER.test(joined)),
  }
}

/** Whether a stretch of a text is no part of a longer word. Called by {@link placesOf}. @example hasBorders('pineapple', 0, 4) // => false */
function hasBorders(text: string, start: number, end: number): boolean {
  const isCut = (inside: string, beside: string): boolean =>
    NAME_CHARACTER.test(inside) && NAME_CHARACTER.test(beside)
  return !(
    isCut(text[start]!, text[start - 1] ?? '') ||
    isCut(text[end - 1]!, text[end] ?? '')
  )
}

/** Lists where a text holds another one. Called by {@link placesOf}. @example startsOf('abab', 'ab') // => [0, 2] */
function startsOf(text: string, wanted: string): number[] {
  const starts: number[] = []
  for (
    let at = text.indexOf(wanted);
    at !== -1;
    at = text.indexOf(wanted, at + 1)
  )
    starts.push(at)
  return starts
}

/** Lists the places of a value in the decoded text: by its joined reading, and for a short one also as it is written, because its signs are half of it. Called by {@link createValueSearch}. */
function placesOf<Value extends HiddenValue>(
  { decoded, joined, joinedPlaces }: LooseText,
  { whole, joined: wanted, needsBorder, needsSign }: SoughtValue<Value>,
): TextRange[] {
  const isShort = wanted.length < WIKI_HIDDEN_VALUE_MIN_CHARS
  const asWritten = isShort
    ? startsOf(decoded, whole).map((start) => ({
        start,
        end: start + whole.length,
      }))
    : []
  const asJoined =
    wanted === '' || needsSign
      ? []
      : startsOf(joined, wanted).map((at) => ({
          start: joinedPlaces[at]!,
          end: joinedPlaces[at + wanted.length - 1]! + 1,
        }))
  return [...asWritten, ...asJoined].filter(
    ({ start, end }) =>
      (!needsBorder || hasBorders(decoded, start, end)) &&
      (!needsSign ||
        BEHIND_SIGN.test(decoded.slice(Math.max(0, start - 20), start))),
  )
}

/**
 * Makes the search for hidden values in a text: a line, a whole source, a word of a figure or a sentence of a refusal.
 *
 * Why one search for all of them: each of these had a comparison of its own, and each missed a value the others found, because the text wrote it in another way. A value is compared with its punctuation, and the text is read as {@link looseTextOf} reads it, so pieces that are joined, escaped characters and addresses are found.
 * Called by {@link createFigureGate} and {@link createHiddenLineCheck}.
 *
 * @param values - The values.
 * @returns A function that lists the places of a text that repeat one, by the characters of the text as it is written.
 * @example
 * const search = createValueSearch([{ written: '#1234', line: 1, reach: 'everywhere' }])
 * search("connect('#1234')").length // => 1
 * search("connect('1234')").length  // => 0
 */
export function createValueSearch<Value extends HiddenValue>(
  values: readonly Value[],
): (text: string) => FoundValue<Value>[] {
  // A value of nothing but blanks is none.
  const all = values.map(soughtOf).filter(({ whole }) => whole !== '')
  if (!all.length) return () => []
  return (text) => {
    const loose = looseTextOf(text)
    return all.flatMap((sought) =>
      placesOf(loose, sought).map(({ start, end }) => ({
        value: sought.value,
        start: loose.places[start]!,
        // The next character's place, so an escaped one is covered whole.
        end: loose.places[end]!,
      })),
    )
  }
}
