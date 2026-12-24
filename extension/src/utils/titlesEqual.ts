/**
 * Compares a title path a test runner's process answered at a pause with the declared `testTitles`.
 * Called by {@link judgeNodeNativePause} for a `node-native` pause and by {@link OwnedNodeTestRun} for a Vitest pause.
 *
 * @param observed - The observed title path, outermost suite first, or `null` when none was read.
 * @param expected - The declared `testTitles`.
 * @returns `true` when both have the same length and every title matches exactly.
 * @example titlesEqual(['A', 'B'], ['A', 'B']) // => true
 * @example titlesEqual(['A B'], ['A', 'B']) // => false
 */
export function titlesEqual(
  observed: readonly string[] | null,
  expected: readonly string[],
): boolean {
  return (
    observed !== null &&
    observed.length === expected.length &&
    observed.every((title, index) => title === expected[index])
  )
}
