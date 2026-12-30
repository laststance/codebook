/** A line in which a development server says that it compiles or bundles, or that it has done so: Next's `○ Compiling /shop ...` and `✓ Compiled /shop in 4.2s`, react-scripts' `Compiling...` and `Compiled with warnings.`. */
const COMPILE_NEWS = /\b[Cc]ompil(ing|ed)\b/g

/**
 * Reads from a development server's output whether it is compiling now: its last news about a compile says that one is under way.
 *
 * Why it exists: a server that compiles is at work and one that says nothing may not be, and the learner who waits is told which of the two was seen. Only this yes or no is taken from the output, which is the project's own text.
 * Called by {@link ConfiguredBrowserRun} while the server owes an answer.
 * @param output - The server's output so far.
 * @returns `true` once a compile was named and no end of it.
 * @example
 * isServerCompiling('✓ Ready in 2s\n○ Compiling /shop ...')            // => true
 * isServerCompiling('○ Compiling /shop ...\n✓ Compiled /shop in 4.2s') // => false
 */
export function isServerCompiling(output: string): boolean {
  return [...output.matchAll(COMPILE_NEWS)].at(-1)?.[1] === 'ing'
}
