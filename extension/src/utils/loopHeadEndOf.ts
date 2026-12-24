import type { MaskedSource } from './maskedSource'
import type { ValueTokens } from './secretValueTokensOf'
import { tokenTextOf } from './sourceTokens'

/**
 * Finds where the values of a loop end when no parentheses hold its head: before the braces or the colon that begin the body (`for token in tokens {`, `for token in tokens:`).
 * Called by {@link codeSecretRangesOf} for a loop over the values of a name; without it the body would count as a part of the last value.
 * @param source - The source.
 * @param values - The tokens from the first value to where an expression would end.
 * @returns The token the body begins with, or the end of the expression when none does. Braces right behind `in` hold values.
 * @example loopHeadEndOf(source, { first: 3, end: 9 }) // => 4 for `for token in tokens { use(token) }`
 */
export function loopHeadEndOf(
  { text, tokens, walk }: MaskedSource,
  { first, end }: ValueTokens,
): number {
  let index = first
  while (index < end) {
    walk.left -= 1
    // A source that was walked too often is hidden from here on.
    if (walk.left < 0) return end
    if (index > first && /^[{:]$/.test(tokenTextOf(text, tokens, index)))
      return index
    const pair = tokens.kinds[index] === 'open' ? tokens.pairs[index]! : index
    if (pair === -1) return end
    index = pair + 1
  }
  return end
}
