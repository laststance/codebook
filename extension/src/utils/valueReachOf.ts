import { WIKI_HIDDEN_VALUE_MIN_CHARS } from '../constants'

import type { Giver } from './giverOf'
import { isKnownWord } from './isKnownWord'

/**
 * Where no figure may show a hidden value:
 * - `everywhere`: in no line, no word and no refusal of a page
 * - `code`: in no line of code; the words of an author can say it, as the message of a form
 * - `versions`: only where two versions of a file stand beside each other, because there a word as common as `test` tells what stands behind the mask
 */
export type ValueReach = 'everywhere' | 'code' | 'versions'

/** One word of a language. */
const PLAIN_WORD = /^\p{L}+$/u
/** Digits with what separates them. */
const NUMBER = /^[\d\s.,_:-]+$/
/** Up to three digits, which stand in every file. */
const SMALL_NUMBER = /^\d{1,3}$/
/** A number as people round them: `300000`. */
const ROUND_NUMBER = /^\d+?0{2,}$/
/** Texts with digits that say what they are: a measure, a version, a date, a colour, an address on this machine. */
const SAYS_WHAT_IT_IS =
  /^(?:\d{1,4}\s?[a-z%]{1,3}|v?\d+(?:\.\d+){1,3}|\d{4}-\d\d-\d\d(?:T[\d:.]+Z?)?|#(?:[\da-f]{3}|[\da-f]{6})|[a-z]+\([\d\s.,%/-]+\)|https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?[a-z/-]*)$/i
/** One class of a style, such as `text-red-500`, `md:w-1/2` and `h-[48px]`. */
const STYLE_CLASS = /^!?-?[a-z][\w:-]*(?:-\[[^\]\s]+\]|\/\d+|\.\d+)?$/

/** Whether a text is a list of classes of a style: one alone can be a value. Called by {@link reachWithDigits}. @example isClassList('h-10 w-full') // => true */
function isClassList(written: string): boolean {
  const words = written.split(/\s+/)
  return words.length > 1 && words.every((word) => STYLE_CLASS.test(word))
}

/** A path of an app, whose parts are words: `/login`, `/api/orders/[id]`. */
const ROUTE = /^(?:\/[a-z:[\]_-]+)+\/?$/i

/** Whether a text is one word, too short to say anything by itself. Called by {@link isCommonText} and {@link reachOfGiven}. @example isShortWord('test') // => true */
const isShortWord = (written: string): boolean =>
  PLAIN_WORD.test(written) && written.length < WIKI_HIDDEN_VALUE_MIN_CHARS

/** Whether a text is a short word or the path of an app, which many files hold. Called by {@link valueReachOf}. @example isCommonText('/login') // => true */
const isCommonText = (written: string): boolean =>
  isShortWord(written) || ROUTE.test(written)

/** Whether a number is one that stands in many files: with few digits, or rounded. Called by {@link reachWithDigits}. @example isCommonNumber('300000') // => true */
const isCommonNumber = (written: string): boolean =>
  NUMBER.test(written) &&
  (written.replace(/\D/g, '').length < WIKI_HIDDEN_VALUE_MIN_CHARS ||
    ROUND_NUMBER.test(written))

/** The reach of a number, or of a text with digits that no name of a secret gives. Called by {@link valueReachOf}. @param isOther - Whether a name of its own gives it. */
function reachWithDigits(
  written: string,
  isOther: boolean,
  isShown: () => boolean,
): ValueReach | undefined {
  if (isCommonNumber(written) || SAYS_WHAT_IT_IS.test(written))
    return isShown() ? undefined : 'versions'
  if (isClassList(written) && (isOther || isShown())) return undefined
  return isOther ? 'code' : 'everywhere'
}

/** The reach of a text that the name of a secret gives. One word that the source also shows openly is excused: `admin` is a role as well. Called by {@link valueReachOf}. */
function reachOfGiven(
  written: string,
  isShown: () => boolean,
): ValueReach | undefined {
  if (SMALL_NUMBER.test(written)) return 'versions'
  if (!PLAIN_WORD.test(written)) return 'everywhere'
  if (isShown()) return undefined
  return isShortWord(written) ? 'versions' : 'everywhere'
}

/**
 * Decides where a hidden value must not be shown.
 *
 * Why it is no yes or no: `winter-lake-77` beside a password is hidden wherever it stands, and `wide` beside it is a word of half the project. What cannot be told apart is hidden: a text a name of a secret gives, and every text that mixes digits with letters or signs.
 * Called by {@link hiddenValuesOf} for each text of a hidden part.
 *
 * @param written - The text without its quote marks.
 * @param giver - Who gives it, or `shape` for a key of a known shape.
 * @param isShown - Whether the source itself shows the same text openly.
 * @returns Where, or `undefined` for a text that can stand anywhere.
 * @example
 * valueReachOf('#1234', 'secret', () => true)     // => 'everywhere'
 * valueReachOf('credentials', 'other', () => true) // => undefined
 */
export function valueReachOf(
  written: string,
  giver: Giver | 'shape',
  isShown: () => boolean,
): ValueReach | undefined {
  if (giver === 'public' || isKnownWord(written)) return undefined
  if (giver === 'secret' || giver === 'shape')
    return reachOfGiven(written, isShown)
  if (/\p{N}/u.test(written))
    return reachWithDigits(written, giver === 'other', isShown)
  if (isShown()) return undefined
  return giver === 'other' || isCommonText(written) ? 'versions' : 'code'
}
