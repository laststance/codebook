/**
 * Lets the page that shows what a run waits for count the seconds by itself, so the host does not write the page anew each second.
 * Called once by the page of {@link waitingAppHtml}, and self-contained because the page receives it as source text.
 * @param shown - The element that shows the time.
 * @param waitedSeconds - How long the wait had lasted when the page was written.
 * @param textOf - Words a number of seconds ({@link waitedTimeText}).
 * @example `(${installWaitClock.toString()})(document.getElementById('waited'), 42, ${waitedTimeText.toString()})` // 43 s a second later
 */
export function installWaitClock(
  shown: { textContent: string | null },
  waitedSeconds: number,
  textOf: (seconds: number) => string,
): void {
  const openedAtMs = performance.now()
  setInterval(() => {
    // From the clock, not by counting: a hidden page gets its turns late.
    const sinceSeconds = Math.floor((performance.now() - openedAtMs) / 1000)
    shown.textContent = textOf(waitedSeconds + sinceSeconds)
  }, 1000)
}
