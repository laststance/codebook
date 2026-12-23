import type { RunClock } from './runningTimeLimit'

/**
 * Waits for the learner's answer to a run's confirmation dialog, at most as long as a pause may hold; a dialog that fails counts as declined.
 * Called by {@link OwnedRustBinRun} and {@link OwnedSwiftTestRun} before anything of the project is built or started.
 * @param ask - Opens the dialog; it closes when the signal aborts.
 * @param signal - Aborts when the run is stopped.
 * @param timeoutMs - How long the question stays open.
 * @param runClock - The run's monotonic clock.
 * @returns How the question ended; `aborted` when the run was stopped first.
 * @example await awaitRunConfirmation((signal) => confirmRun(question, signal), signal, 600_000, clock) // => 'confirmed'
 */
export async function awaitRunConfirmation(
  ask: (signal: AbortSignal) => Promise<boolean>,
  signal: AbortSignal,
  timeoutMs: number,
  runClock: RunClock,
): Promise<'confirmed' | 'declined' | 'timeout' | 'aborted'> {
  const answered = ask(signal).then(
    (isConfirmed) => (isConfirmed ? 'confirmed' : 'declined'),
    () => 'declined' as const,
  )
  let cancelTimer = (): void => undefined
  const timedOut = new Promise<'timeout'>((resolve) => {
    cancelTimer = runClock.set(() => resolve('timeout'), timeoutMs)
  })
  const aborted = new Promise<'aborted'>((resolve) => {
    if (signal.aborted) resolve('aborted')
    else
      signal.addEventListener('abort', () => resolve('aborted'), { once: true })
  })
  const result = await Promise.race([answered, timedOut, aborted])
  cancelTimer()
  return result
}
