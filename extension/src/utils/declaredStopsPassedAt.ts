import type { NodeTestHistoryEntry } from '../nodeTestHistorySchemas'

/**
 * Counts the declared stops a test history has passed once an entry is added: the captured ones, and those the entry names as not reached.
 *
 * Why it exists: a test run goes on without a stop the debugger could not place (API 1.68), so the stop indexes of its history can have a gap, and only a gap whose every stop is named is a kept order. Called by {@link NodeTestHistoryWriter} before it writes an entry and by the journal scan that reads one, so both keep one rule.
 *
 * @param entry - The next entry.
 * @param passedStops - How many declared stops the entries before it passed.
 * @returns The new count; `undefined` when the entry names a stop out of turn or leaves one unnamed.
 * @example
 * declaredStopsPassedAt({ type: 'stop', index: 2, stopsNotReached: [{ declaredIndex: 1, reason: '…' }], … }, 1) // => 3
 * declaredStopsPassedAt({ type: 'stop', index: 2, … }, 1) // => undefined, stop 1 is missing
 * declaredStopsPassedAt({ type: 'output', … }, 1) // => 1
 */
export function declaredStopsPassedAt(
  entry: NodeTestHistoryEntry,
  passedStops: number,
): number | undefined {
  if (entry.type !== 'stop' && entry.type !== 'result') return passedStops
  const passedIndexes = [
    ...(entry.stopsNotReached ?? []).map(({ declaredIndex }) => declaredIndex),
    ...(entry.type === 'stop' ? [entry.index] : []),
  ]
  // Each stop follows the one before it, so a missing or repeated index breaks the order.
  return passedIndexes.every((index, at) => index === passedStops + at)
    ? passedStops + passedIndexes.length
    : undefined
}
