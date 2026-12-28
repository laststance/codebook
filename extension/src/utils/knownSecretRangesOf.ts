import type { TextRange } from './maskedSource'
import { KNOWN_SECRET_SHAPES } from './redactSecretText'

/** A word behind `Bearer` that is one of a sentence, because another one follows (`the bearer challenge starts`), or a field of a challenge (`Bearer realm="shop"`). */
const WORD_BEHIND_BEARER = /[a-z_]+(?:=(?=\\*["'])|(?=[ \t]+[a-z]))/iy
/** What stands for the password in an address that only shows how one is written: `user:password@host`, `user:${password}@host`. */
const PASSWORD_WORD = /^(?:pass|password|passwd|pwd|[$#]?\{.*\})$/i

/** Whether what a pattern found is no secret but a word in its place. Called by {@link knownSecretRangesOf}. @param isInAddress - Whether it stands before the `@` of an address. */
function isOrdinary(
  text: string,
  { start, end }: TextRange,
  isInAddress: boolean,
): boolean {
  if (isInAddress) return PASSWORD_WORD.test(text.slice(start, end))
  WORD_BEHIND_BEARER.lastIndex = start
  return WORD_BEHIND_BEARER.exec(text)?.[0].length === end - start
}

/**
 * Lists the secrets of a known shape in a text: private keys, passwords in a URL, JWTs, Bearer tokens and provider keys.
 *
 * Why ranges and not {@link redactSecretText}: a part of such a secret that is masked first breaks its shape, and the rest of it stays. The caller joins these ranges with all others and masks once.
 * Called by {@link secretRangesOf} with the source as it was read.
 *
 * @param text - The text, with nothing masked in it.
 * @returns The ranges, which can overlap; the word `Bearer` and the user of a URL are in none.
 * @example knownSecretRangesOf('smtp://mailer:pw@smtp') // => [{ start: 14, end: 16 }]
 */
export function knownSecretRangesOf(text: string): TextRange[] {
  return KNOWN_SECRET_SHAPES.flatMap(({ pattern }) =>
    Array.from(text.matchAll(pattern)).flatMap((match) => {
      const [whole, before, behind] = match
      const range = {
        start: match.index + (before?.length ?? 0),
        end: match.index + whole.length - (behind?.length ?? 0),
      }
      const isWord =
        before !== undefined && isOrdinary(text, range, behind !== undefined)
      return isWord ? [] : [range]
    }),
  )
}
