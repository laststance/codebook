import { WIKI_DRAFT_RESTING_MS } from '../constants'

import type { OpenWikiDraft } from './readOpenWikiDraft'
import type { WikiLastRun } from './selectActiveWikiCandidate'

/**
 * Says how long an unfinished Wiki draft still has to rest before its generation or update counts as stopped: the one rule for the view's row, a generation's confirmation and the requests.
 *
 * Why the rest: a chat that was asked in its own window writes its draft without a run of Codebook, so a draft written to a moment ago is work in progress. Whoever calls it stopped sends a second chat to take it over.
 * Why the ended run: when a run of this window ended together with its agent, nobody writes the draft it wrote last any more. A draft written to after that end is another chat's.
 * Called by {@link readLlmWikiViewFacts}, and by the extension before it confirms a generation and words a request.
 *
 * @param draft - The open draft that was written last.
 * @param endedRun - When this window's last run of the Wiki began and ended; `undefined` where there was none, or where its chat may still work.
 * @param nowMs - The present (epoch milliseconds).
 * @returns `0` for a stopped one; else the milliseconds that are left, at most {@link WIKI_DRAFT_RESTING_MS} also where a file's time lies in the future.
 * @example
 * wikiDraftRestLeftMs({ folder: '…', writtenCount: 7, plannedCount: 10, lastWriteMs: 1_000_000 }, undefined, 1_240_000)
 * // => 360_000
 */
export function wikiDraftRestLeftMs(
  draft: OpenWikiDraft,
  endedRun: Pick<WikiLastRun, 'startedAtMs' | 'endedAtMs'> | undefined,
  nowMs: number,
): number {
  // A file's time has fractions of a millisecond, the times of a run have none.
  const lastWriteMs = Math.floor(draft.lastWriteMs)
  const isOfEndedRun =
    endedRun !== undefined &&
    lastWriteMs >= endedRun.startedAtMs &&
    lastWriteMs <= endedRun.endedAtMs
  if (isOfEndedRun) return 0
  const restLeftMs = lastWriteMs + WIKI_DRAFT_RESTING_MS - nowMs
  return Math.min(Math.max(0, restLeftMs), WIKI_DRAFT_RESTING_MS)
}
