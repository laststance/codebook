import type { NodeTestHistoryIndex } from '../nodeTestHistorySchemas'

/**
 * Gives a test history as its replay shows it: every entry but the journal's storage-only ones (a Bun run's `stops-unattributed` entry, which withdraws its stops' attribution and is no moment of the run), so the Study pane, the Application view and Play never meet one.
 *
 * Why it exists: a Bun run journals that entry as soon as it withdraws its stops (Cycle 0156 /gstack-ship pass 3), and the replay's surfaces treat each entry as a moment to select, word and play; the store keeps the whole journal for its seal, its citations and its summary, which names the withdrawal (`stop-attribution`).
 * Called by {@link ReplayOpening.readNodeHistoryOpening} for each test history it opens.
 *
 * @param history - The verified history as the store read it.
 * @returns `history` itself when it holds no such entry; else a copy without them, the other entries in journal order with their sequence numbers.
 * @example
 * ```ts
 * testReplayHistoryOf(history).entries.map((entry) => entry.type)
 * // => ['output', 'stop', 'result'] for a journal of an output, a stop, a stops-unattributed entry and the result
 * ```
 */
export function testReplayHistoryOf(
  history: NodeTestHistoryIndex,
): NodeTestHistoryIndex {
  // A journal without a storage-only entry is shown as it is.
  if (!history.entries.some((entry) => entry.type === 'stops-unattributed'))
    return history
  return {
    ...history,
    entries: history.entries.filter(
      (entry) => entry.type !== 'stops-unattributed',
    ),
  }
}
