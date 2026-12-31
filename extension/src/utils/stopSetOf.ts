/** The facts of a declared stop that decide its set: the operation it follows, 0 for the entry load. */
type SetStop = { group: number }

/**
 * Finds the set of stops that are watched together: every stop of one operation, or of the entry load, of the page and of the server alike, so that one that never runs costs no other one, and the run shows them in the order in which their lines run.
 * Called by {@link ConfiguredBrowserRun} when it arms the stops of an operation and when it asks which stop a pause belongs to.
 * @param stops - The stops in the run's order.
 * @param startIndex - The index of the first stop of the set.
 * @returns The indexes of the set: from `startIndex` while the stops are of the same group; empty when `startIndex` is past the end.
 * @example
 * stopSetOf([{ group: 1 }, { group: 1 }, { group: 2 }], 0) // => [0, 1]
 */
export function stopSetOf(
  stops: readonly SetStop[],
  startIndex: number,
): number[] {
  const first = stops[startIndex]
  if (!first) return []
  const indexes = [startIndex]
  for (let index = startIndex + 1; index < stops.length; index++) {
    if (stops[index]!.group !== first.group) break
    indexes.push(index)
  }
  return indexes
}
