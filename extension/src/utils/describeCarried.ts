import type { CarriedKind } from './carriedValues'

/** The words of each kind; an answer sets several cookies and gives one token. */
const WORDS: Readonly<Record<CarriedKind, string>> = {
  cookies: 'the cookies of earlier answers',
  token: 'the token of an earlier answer',
}

/**
 * Words what a request took from the answers before it, without a value.
 *
 * Why it exists: a cookie or a token changes what the server answers and is never shown, so the learner reads that it went along. Called for the server's output terminal ({@link describeDeclaredRequest}) and for the replay ({@link carriedOf}).
 * @param carried - What went along.
 * @returns The words, joined by `and`; `undefined` for a request that took nothing.
 * @example describeCarried(['cookies', 'token']) // => 'the cookies of earlier answers and the token of an earlier answer'
 */
export function describeCarried(
  carried: readonly CarriedKind[] | undefined,
): string | undefined {
  return carried?.length
    ? carried.map((kind) => WORDS[kind]).join(' and ')
    : undefined
}
