/** The digits of a whole number as PHP writes it. */
const WHOLE_NUMBER = /^(?:0|-?[1-9]\d{0,18})$/
const INTEGER_BITS = 64

/**
 * Tells whether PHP takes a text for a whole number where it stands as the key of an array: `$list['1']` is `$list[1]`, `$list['01']` is another element.
 *
 * Why it exists: PHP keeps no such text as a key, so a place that is judged or shown as a text would be another one than the program reads.
 * Called by {@link phpPathSteps} for a declared key and by {@link phpMemberLabel} for one above JavaScript's exact numbers.
 *
 * @param text - The key without its quotes.
 * @returns `true` for the digits of a number that PHP's 64 bits hold.
 * @example isPhpInteger('9223372036854775807') // => true
 * @example isPhpInteger('9223372036854775808') // => false
 */
export function isPhpInteger(text: string): boolean {
  return (
    WHOLE_NUMBER.test(text) &&
    BigInt.asIntN(INTEGER_BITS, BigInt(text)) === BigInt(text)
  )
}
