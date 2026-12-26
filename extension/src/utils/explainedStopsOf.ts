import type { NodeHistorySummary } from '../nodeHistorySummary'

/** How many of a saved replay's recorded stops the chat explained. */
export type ExplainedStops = {
  total: number
  /** Absent when the summary's list of what is not explained was cut, so the number is not known. */
  explained?: number
}

/**
 * Counts the stops a saved history explains, from what its summary says is still owed; called by {@link SavedReplays} for a row's hover text.
 * A test replay is left out: its own row words already say `<n> of <m> stops explained`.
 * @param history - The history's summary.
 * @returns The reached stops and how many of them are explained.
 * @example explainedStopsOf(rustTestSummary) // => { total: 2, explained: 1 }
 */
export function explainedStopsOf(
  history: Exclude<NodeHistorySummary, { profile: 'node-test' }>,
): ExplainedStops {
  // An Extension replay asks an explanation for every captured pause, the others for every declared stop they reached.
  const total =
    history.profile === 'chrome-extension'
      ? history.capturedStopCount
      : history.reachedStopCount
  if (history.learningCoverage === 'none') return { total, explained: 0 }
  const isListCut =
    'learningMissingCount' in history &&
    history.learningMissingCount > history.learningMissing.length
  if (isListCut) return { total }
  const owed = history.learningMissing.filter(({ type }) => type === 'stop')
  return { total, explained: Math.max(total - owed.length, 0) }
}
