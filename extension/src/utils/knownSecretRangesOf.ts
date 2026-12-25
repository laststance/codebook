import type { TextRange } from './maskedSource'
import { KNOWN_SECRET_SHAPES } from './redactSecretText'

/**
 * Lists the secrets of a known shape in a text: private keys, passwords in a URL, JWTs, Bearer tokens and provider keys.
 *
 * Why ranges and not {@link redactSecretText}: a part of such a secret that is masked first breaks its shape, and the rest of it stays. The caller joins these ranges with all others and masks once.
 * Called by {@link maskSecretSourceValues} with the source as it was read.
 *
 * @param text - The text, with nothing masked in it.
 * @returns The ranges, which can overlap; the word `Bearer` and the user of a URL are in none.
 * @example knownSecretRangesOf('smtp://mailer:pw@smtp') // => [{ start: 14, end: 16 }]
 */
export function knownSecretRangesOf(text: string): TextRange[] {
  return KNOWN_SECRET_SHAPES.flatMap(({ pattern }) =>
    Array.from(text.matchAll(pattern), (match) => ({
      start: match.index + (match[1]?.length ?? 0),
      end: match.index + match[0].length - (match[2]?.length ?? 0),
    })),
  )
}
