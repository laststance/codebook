import type { lldbRunWordsOf } from './lldbRunWords'

/**
 * Says why declared stops got no breakpoint before the program started, and what to do about it.
 *
 * Why it exists: a line without code is one cause among others. The editor keeps one breakpoint for a line, so one of the learner's that is switched off or has a condition leaves the stop without its own; and a PHP line was checked with PHP itself before the learner was asked, so its line is never the cause.
 * Called by {@link VscodeRustLldbDebugger} when its adapter refuses the start.
 *
 * @param words - The words of the run's profile.
 * @param takenPlaces - The places of those stops where the learner has such a breakpoint.
 * @returns The sentences that follow the names of the stops.
 * @example whyStopsUnbound(lldbRunWordsOf('php-test'), ['src/Cart.php:12']) // => "The learner's own breakpoint on src/Cart.php:12 is switched off or has a condition, a hit count or a log message, …"
 */
export function whyStopsUnbound(
  {
    language,
    program,
    subject,
  }: Pick<
    ReturnType<typeof lldbRunWordsOf>,
    'language' | 'program' | 'subject'
  >,
  takenPlaces: readonly string[],
): string {
  const didNotRun = `The ${subject} did not run.`
  if (takenPlaces.length > 0)
    return `The learner's own breakpoint on ${takenPlaces.join(' and on ')} is switched off or has a condition, a hit count or a log message, and the editor keeps one breakpoint for a line. ${didNotRun} Ask the learner to take that breakpoint out, then start again.`
  if (language === 'PHP')
    return `The stop's breakpoint was removed while the run started. ${didNotRun} Start again, and leave the breakpoints of the stops in place.`
  return `Either the compiled ${program} holds no code on that line, or the stop's breakpoint was removed. ${didNotRun} Declare each stop on a line that holds a statement the ${subject} executes.`
}
