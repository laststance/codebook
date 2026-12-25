import type { WikiTurnRun } from '../../wikiConversation'

/**
 * Makes the run a Wiki question is answered in, for tests that call the window's answer function without a reader.
 * @param signal - Ends when the test stops the question; never when omitted.
 * @param earlierTurns - The turns before the question.
 * @param isWatched - Whether a page still shows the question; one does when omitted.
 * @returns The run; what is told through it is not kept.
 * @example await answerQuestion('Where is it?', sources, questionRun(), [])
 */
export function questionRun(
  signal: AbortSignal = new AbortController().signal,
  earlierTurns: WikiTurnRun['earlierTurns'] = [],
  isWatched: WikiTurnRun['isWatched'] = async () => true,
): WikiTurnRun {
  return {
    signal,
    earlierTurns,
    isWatched,
    onReading: (): void => {},
    onText: (): void => {},
  }
}
