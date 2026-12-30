import { stripTerminalControls } from './stripTerminalControls'

/**
 * What a development server prints about a compile, and when one is over: Next's `○ Compiling /shop ...`, react-scripts' `Compiling...`, `Compiled with warnings.` and `Failed to compile.`.
 * Next 16 prints nothing at the end of a compile, so the line of an answered request (`GET /shop 200 in 42s`) ends it too.
 */
const COMPILE_NEWS =
  /\b[Cc]ompil(ing|ed)\b|\bFailed to compile\b|^ *[A-Z]+ \S+ \d{3} in \d/gm

/**
 * Reads from a development server's output whether its last news about a compile says that one is under way.
 *
 * Why it exists: a server that compiles is at work and one that says nothing may not be, and the learner who waits is told which of the two was seen. Only this yes or no is taken from the output, which is the project's own text. Next does not say when a compile ends while the request is still open, so the learner is told what the output says and not that the server compiles.
 * Called by {@link ConfiguredBrowserRun} while the server owes an answer.
 * @param output - What the server has printed since it began to work on that answer.
 * @returns `true` once a compile was named and neither an end of it nor an answered request.
 * @example
 * isServerCompiling('✓ Ready in 2s\n○ Compiling /shop ...')               // => true
 * isServerCompiling('○ Compiling /shop ...\n GET /shop 200 in 42s')       // => false
 */
export function isServerCompiling(output: string): boolean {
  const news = [...stripTerminalControls(output).matchAll(COMPILE_NEWS)].at(-1)
  return news?.[1] === 'ing'
}
