import type { CarriedKind } from './carriedValues'
import type { CarriedValue } from './fillCarriedValues'

/** The words of each kind; an answer sets several cookies and gives one token. */
const WORDS: Readonly<Record<CarriedKind, string>> = {
  cookies: 'the cookies of earlier answers',
  token: 'the token of an earlier answer',
}

/**
 * Words what a request took from the answers before it: a cookie or a token without its value, a plain value with it.
 *
 * Why it exists: a cookie or a token changes what the server answers and is never shown, so the learner reads that it went along; the id of the thing an earlier request created is read, because it says which thing this one changed. Called for the server's output terminal ({@link describeDeclaredRequest}) and for the replay ({@link carriedOf}).
 * @param carried - The secret kinds that went along.
 * @param carriedValues - The plain values that did.
 * @returns The words, joined by `and`; `undefined` for a request that took nothing.
 * @example describeCarried(undefined, [{ request: 1, field: 'id', value: '42' }]) // => "the id of request 1's answer (42)"
 * @example describeCarried(['cookies', 'token']) // => 'the cookies of earlier answers and the token of an earlier answer'
 */
export function describeCarried(
  carried: readonly CarriedKind[] | undefined,
  carriedValues: readonly CarriedValue[] = [],
): string | undefined {
  const words = [
    ...(carried ?? []).map((kind) => WORDS[kind]),
    ...carriedValues.map(
      ({ request, field, value }) =>
        `the ${field} of request ${request}'s answer (${value})`,
    ),
  ]
  return words.length > 0 ? words.join(' and ') : undefined
}
