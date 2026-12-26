import type { NodeTestHistoryIndex } from '../nodeTestHistorySchemas'

import { cutHistoryReason } from './cutHistoryReason'
import { describeTestRunGaps, reasonAfterGaps } from './describeTestRunGaps'

/**
 * Names in the reason of a test history that never got its seal the declared stops its run went on without.
 *
 * Why it exists: a seal words them itself ({@link StudyService.nodeHistorySealOutcome}); a window that ended in the middle of the run left only the journal, whose entries name each such stop. Called by {@link nodeTestStorageDescriptor} for every history the store reads, so the replay and the Learning Library say the same.
 *
 * @param history - The history as the store read it.
 * @returns The history, for an interrupted one with such stops with a reason that names them first.
 * @example withUnsealedGaps(interrupted).reason // => 'The run has no pause at src/slug.ts:9. Node test history has no verified final seal.'
 */
export function withUnsealedGaps(
  history: NodeTestHistoryIndex,
): NodeTestHistoryIndex {
  if (history.status !== 'interrupted' || !history.reason) return history
  const { source, additionalStops = [] } = history.header.configuration
  const declared = [source, ...additionalStops]
  const stops = history.entries.flatMap((entry) =>
    'stopsNotReached' in entry
      ? (entry.stopsNotReached ?? []).flatMap(({ declaredIndex }) => {
          const stop = declared[declaredIndex]
          return stop ? [`${stop.path}:${stop.line}`] : []
        })
      : [],
  )
  return {
    ...history,
    reason: cutHistoryReason(
      reasonAfterGaps(describeTestRunGaps({ stops }), history.reason),
    ),
  }
}
