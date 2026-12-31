import { MS_PER_MINUTE, SERVER_ANSWER_LIMIT_MS } from '../constants'

/**
 * Words the end of a wait for a development server that lived and did not answer: what the run waited for, what the server printed last, and what the learner can do.
 * Called by {@link ConfiguredBrowserRun} when {@link SERVER_ANSWER_LIMIT_MS} has passed, for the text of the run's failure.
 * @param wait.undone - What the server had not done, as the end of "it had not …".
 * @param wait.isCompiling - Whether the last its output said of a compile was that one is under way.
 * @param wait.lastLine - The last line it printed, masked and cut; absent when it printed nothing.
 * @returns The sentences.
 * @example
 * unansweredServerText({ undone: 'answered /shop', isCompiling: true, lastLine: '○ Compiling /shop ...' })
 * // => 'The development server was still running and had not answered /shop after 15 minutes; its output said that it was compiling. The last line it printed, in the project's own words: "○ Compiling /shop ...". …'
 */
export function unansweredServerText({
  undone,
  isCompiling,
  lastLine,
}: {
  undone: string
  isCompiling: boolean
  lastLine: string | undefined
}): string {
  const minutes = SERVER_ANSWER_LIMIT_MS / MS_PER_MINUTE
  const compile = isCompiling ? '; its output said that it was compiling' : ''
  const printed =
    lastLine === undefined
      ? 'It had printed nothing.'
      : `The last line it printed, in the project's own words: "${lastLine}".`
  return `The development server was still running and had not ${undone} after ${minutes} minutes${compile}. ${printed} The learner can close other programs that keep the computer busy and ask again; when it takes as long again, open the page with the project's own start command: if it does not show there either, the cause is the page or its compile.`
}
