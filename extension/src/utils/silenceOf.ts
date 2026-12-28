import type { BuildClock } from './buildProcessTypes'

/**
 * Waits until a command has written nothing for the given time.
 * Called by {@link runRustCommand} and {@link runBuildProcess} for a build, in the race of everything that ends it.
 * @param limitMs - The longest silence, which what the command wrote may have changed.
 * @param lastOutputAtMs - When the command last wrote, by the same clock.
 * @param clock - The command's clock.
 * @param ended - Aborted once the race is over, which ends the wait without an answer of its own.
 * @example await silenceOf(() => 300_000, () => lastOutputAtMs, clock, budget.signal) // => 'silent'
 */
export async function silenceOf(
  limitMs: () => number,
  lastOutputAtMs: () => number,
  clock: BuildClock,
  ended: AbortSignal,
): Promise<'silent'> {
  while (!ended.aborted) {
    const leftMs = lastOutputAtMs() + limitMs() - clock.nowMs()
    if (leftMs <= 0) break
    // What the command writes meanwhile moves the end, so the wait looks again.
    await clock.delay(leftMs, ended)
  }
  return 'silent'
}
