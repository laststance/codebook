import { REDACTION_MASK } from '../constants'

/**
 * Gives a number of PHP as Codebook shows it: as PHP writes it, or masked when it is one of the run's secrets as a whole.
 *
 * Why it exists: `PIN=12345678` of an `.env` file becomes the number `12345678` in the program. A longer number that only holds the same digits is another one, so it stays readable.
 * Called by {@link shownPhpValue} for a value and by {@link phpMemberLabel} for the index of an array.
 *
 * @param text - The digits.
 * @param hide - Hides the secrets of the run.
 * @returns The digits, or `[masked]`.
 * @example shownPhpNumber('12345678', (text) => text.replaceAll('12345678', '[masked]')) // => '[masked]'
 */
export function shownPhpNumber(
  text: string,
  hide: (text: string) => string,
): string {
  return hide(text) === REDACTION_MASK ? REDACTION_MASK : text
}
