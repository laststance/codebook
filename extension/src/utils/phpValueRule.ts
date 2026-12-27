import type { TextRule } from './formatMaskedBoundedText'
import { shownPhpNumber } from './shownPhpNumber'

/** A number of PHP, or one as the index of an array. A text stands in quotes, so it is neither. */
const NUMBER = /^(\[?)(-?\d+(?:\.\d+)?(?:E[+-]?\d+)?)(\]?)$/
/** How many elements an array has, which Codebook counted itself. */
const ARRAY_SIZE = /^array\(\d+\)$/

/**
 * Makes the rule for what a stop of PHP recorded: every text is hidden as the run hides it, and a number as it is live, as a whole or not at all.
 *
 * Why it exists: a recording judges once more what the live view showed. With `PIN=12345678` in an `.env` file the number 123456789 stayed readable live and became `[masked]9` in the replay, also as the index of an array.
 * Called by {@link maskedStateOf} for the variables of a PHP stop and by {@link PhpTestHistorySinkImpl} for its facts.
 *
 * @param hide - Hides the secrets of the run in a text.
 * @returns The rule.
 * @example phpValueRule((text) => text.replaceAll('12345678', '[masked]'))('[123456789]') // => '[123456789]'
 */
export function phpValueRule(hide: TextRule): TextRule {
  return (text) => {
    if (ARRAY_SIZE.test(text)) return text
    const [, before = '', number, behind = ''] = NUMBER.exec(text) ?? []
    return number === undefined
      ? hide(text)
      : before + shownPhpNumber(number, hide) + behind
  }
}
