import type { NodeHistorySummary } from '../nodeHistorySummary'

/**
 * Says whether only a later Codebook reads a listed history, so that nothing is made of it here: it is neither opened nor removed.
 * Called by {@link SavedReplays} for a row and before a removal that the learner asks for.
 * @param history - The history's summary.
 * @returns `true` for an Extension replay of a later format; no other kind lists such a history.
 * @example isFromNewerCodebook(summary) // => false for a history of this version
 */
export function isFromNewerCodebook(history: NodeHistorySummary): boolean {
  return (
    history.profile === 'chrome-extension' &&
    history.isFromNewerCodebook === true
  )
}
