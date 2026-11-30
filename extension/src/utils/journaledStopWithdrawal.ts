import type { NodeTestHistoryEntry } from '../nodeTestHistorySchemas'

/**
 * Gives the sentence with which a test history's journal withdrew its stops' attribution to the cited test: the first `stops-unattributed` entry's, or the first stop entry's that carries one, whichever comes first in the journal.
 *
 * Why it exists: a Bun run journals its withdrawal as soon as it sees why (a test window it could not read, a second test Bun entered, Bun's report that refused the cited test), also when no stop is captured after it, and earlier stops carry it too; a history without a seal reads it from here, so its citations and its summary refuse the same stops with the same sentence (Cycle 0156 /gstack-ship pass 3). A seal, once written, decides alone.
 * Called by the node-test storage descriptor's `unsealedStopWithdrawal` ({@link NodeHistoryStore.citableEventsOf}) and by {@link listMissingNodeLearning}, each for a history without a seal.
 *
 * @param entries - The history's entries in journal order; a recording's kept entries (all but its outputs) are enough.
 * @returns The sentence; `undefined` when the journal withdrew nothing.
 * @example
 * ```ts
 * journaledStopWithdrawal([outputEntry, stopEntry, { type: 'stops-unattributed', sequence: 3, elapsedMs: 90, reason: 'Bun had entered 2 tests of …' }])
 * // => 'Bun had entered 2 tests of …'
 * journaledStopWithdrawal([outputEntry, stopEntry]) // => undefined
 * ```
 */
export function journaledStopWithdrawal(
  entries: readonly NodeTestHistoryEntry[],
): string | undefined {
  for (const entry of entries) {
    // The first entry that withdrew the stops names the run, as its seal would name one sentence.
    if (entry.type === 'stops-unattributed') return entry.reason
    if (entry.type === 'stop' && entry.unattributed)
      return entry.unattributed.reason
  }
  return undefined
}
