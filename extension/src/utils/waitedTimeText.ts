/**
 * Words how long the learner has waited.
 * Called by {@link waitingAppHtml} on the host, and in its page by {@link installWaitClock}: the page receives it as source text, so it uses nothing from outside.
 * @param seconds - The whole seconds.
 * @returns The seconds, from one minute on with the minutes.
 * @example
 * waitedTimeText(42)  // => '42 s'
 * waitedTimeText(102) // => '1 min 42 s'
 */
export function waitedTimeText(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  return minutes === 0 ? `${seconds} s` : `${minutes} min ${seconds % 60} s`
}
