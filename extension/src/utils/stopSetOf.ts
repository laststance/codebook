import type { Participant } from '../domainTypes'

/** The facts of a declared stop that decide its set. */
type SetStop = { participant: Participant; group: number }

/**
 * Finds the set of stops that are watched together: every stop of one operation, of the page and of the server alike, so that one that never runs costs no other one, and the run shows them in the order in which their lines run.
 * The entry load (group 0) keeps the narrower set of its server stops: they pause one render (`Promise.all`, sibling `Suspense` boundaries), and its browser stops have an order and a wait of their own.
 * Called by {@link ConfiguredBrowserRun} when it arms the stops of an operation and when it asks which stop a pause belongs to.
 * @param stops - The stops in the run's order.
 * @param startIndex - The index of the first stop of the set.
 * @returns The indexes of the set: from `startIndex` while the stops are of the same group, in group 0 only while they are server stops too; only `startIndex` for a browser stop of group 0; empty when `startIndex` is past the end.
 * @example
 * stopSetOf([{ participant: 'browser', group: 1 }, { participant: 'server', group: 1 }, { participant: 'browser', group: 2 }], 0) // => [0, 1]
 * stopSetOf([{ participant: 'server', group: 0 }, { participant: 'browser', group: 0 }], 0) // => [0]
 */
export function stopSetOf(
  stops: readonly SetStop[],
  startIndex: number,
): number[] {
  const first = stops[startIndex]
  if (!first) return []
  const isInSet = ({ participant, group }: SetStop): boolean =>
    group === first.group &&
    (group > 0 || (participant === 'server' && first.participant === 'server'))
  const indexes = [startIndex]
  for (let index = startIndex + 1; index < stops.length; index++) {
    if (!isInSet(stops[index]!)) break
    indexes.push(index)
  }
  return indexes
}
