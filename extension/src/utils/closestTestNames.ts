import { MAX_SUGGESTED_TESTS } from '../constants'

/**
 * Picks the test names a refusal suggests in place of one the program does not have: those that hold the searched word, else the first ones.
 * Called by {@link buildAndVerifyRustTestBinary} and {@link buildSwiftPackageTest}.
 * @param allNames - Every test the program lists.
 * @param word - The part of the declared name that says most, usually the function's own name.
 * @returns At most {@link MAX_SUGGESTED_TESTS} names.
 * @example closestTestNames(['a::adds', 'a::cuts'], 'cuts') // => ['a::cuts']
 */
export function closestTestNames(
  allNames: readonly string[],
  word: string,
): string[] {
  const searched = word.toLowerCase()
  const matching = allNames.filter((name) =>
    name.toLowerCase().includes(searched),
  )
  return (matching.length > 0 ? matching : allNames).slice(
    0,
    MAX_SUGGESTED_TESTS,
  )
}
