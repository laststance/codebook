import type { NodeTestHistoryIndex } from '../nodeTestHistorySchemas'

import { declaredLineIfMoved } from './declaredLineIfMoved'
import { declaredTestStops } from './declaredTestStops'

/**
 * Gives a test history as its replay shows it: every entry but the journal's storage-only ones (a Bun run's `stops-unattributed` entry, which withdraws its stops' attribution and is no moment of the run), so the Study pane, the Application view and Play never meet one; and the stops numbered as the replay holds them, so `Stop 2 of 2`, `2 of 2 stops explained` and a missing explanation of stop 2 name the same stop also when the run went on without a declared one (`stopsNotReached`). A stop that the debugger put on a later line of its statement gets the line it was declared on, which the header tells, so the source's label and the event list name both.
 *
 * Why it exists: a Bun run journals that entry as soon as it withdraws its stops (Cycle 0156 /gstack-ship pass 3), and the replay's surfaces treat each entry as a moment to select, word and play; the store keeps the whole journal for its seal, its citations and its summary, which names the withdrawal (`stop-attribution`).
 * Called by {@link ReplayOpening.readNodeHistoryOpening} for each test history it opens.
 *
 * @param history - The verified history as the store read it.
 * @returns `history` itself when it holds no such entry, no gap in its stops and no moved stop; else a copy without such entries, the other entries in journal order with their sequence numbers.
 * @example
 * ```ts
 * testReplayHistoryOf(history).entries.map((entry) => entry.type)
 * // => ['output', 'stop', 'result'] for a journal of an output, a stop, a stops-unattributed entry and the result
 * ```
 */
export function testReplayHistoryOf(
  history: NodeTestHistoryIndex,
): NodeTestHistoryIndex {
  const shown = history.entries.filter(
    (entry) => entry.type !== 'stops-unattributed',
  )
  const stops = shown.filter((entry) => entry.type === 'stop')
  const declared = declaredTestStops(history.header.configuration)
  const isShownAsStored = stops.every(
    (stop, position) =>
      stop.index === position &&
      declaredLineIfMoved(declared[stop.index], stop.source).declaredLine ===
        undefined,
  )
  // A journal without any of these is shown as it is.
  if (shown.length === history.entries.length && isShownAsStored) return history
  return {
    ...history,
    entries: shown.map((entry) =>
      entry.type === 'stop'
        ? {
            ...entry,
            ...declaredLineIfMoved(declared[entry.index], entry.source),
            index: stops.indexOf(entry),
          }
        : entry,
    ),
  }
}
