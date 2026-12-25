import type { WikiTurnRun } from '../wikiConversation'

/**
 * Refuses to hand a question to a chat of the editor when no page shows it any more.
 *
 * Why beside the signal: a question goes on for some seconds after its page went, so a change of chapter does not end it; a chat that opens in that time would come out of nowhere.
 * Called by the reader's question callback in `extension.ts` right before each step that opens or fills a chat.
 *
 * @param run - The question's run.
 * @throws When the page was closed.
 * @example await assertWikiPageThere(run)
 */
export async function assertWikiPageThere(
  run: Pick<WikiTurnRun, 'isWatched'>,
): Promise<void> {
  if (!(await run.isWatched()))
    throw new Error(
      'The page of this question was closed, so no chat was opened for it. Ask again on the page.',
    )
}
