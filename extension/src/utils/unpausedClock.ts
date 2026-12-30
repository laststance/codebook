import type { ExtensionPauseState } from '../chromeExtensionDebugger'

/** Time that passes only while nothing is paused. */
export type UnpausedClock = {
  /** Milliseconds since the clock began, without the time at pauses. */
  elapsedMs(): number
  /** How often the pauses changed while one was open: a read during which this number moved can predate what a pause held back. */
  pauseChanges(): number
  stop(): void
}

/**
 * Starts a clock that stands still while a stop is held.
 *
 * Why it exists: how long a learner looks at a stop is theirs; a limit for what the program does must not run meanwhile.
 * Called by {@link observeAfterLastClick} and by {@link OwnedChromeExtensionRun} while the extension opens.
 * @param pauseState - The run's open pauses.
 * @param now - A monotonic clock in milliseconds.
 * @returns The clock; stop it to stop listening.
 * @example
 * const clock = startUnpausedClock(debug.pauseState)
 * while (clock.elapsedMs() < 5_000) await look()
 */
export function startUnpausedClock(
  pauseState: ExtensionPauseState,
  now: () => number = () => performance.now(),
): UnpausedClock {
  const startedAtMs = now()
  let pausedTotalMs = 0
  let pausedSinceMs = pauseState.isPaused() ? startedAtMs : undefined
  let changes = 0
  const stop = pauseState.onChange(() => {
    if (pauseState.isPaused()) {
      pausedSinceMs ??= now()
      changes += 1
    } else if (pausedSinceMs !== undefined) {
      pausedTotalMs += now() - pausedSinceMs
      pausedSinceMs = undefined
    }
  })
  return {
    elapsedMs: () => (pausedSinceMs ?? now()) - startedAtMs - pausedTotalMs,
    pauseChanges: () => changes,
    stop,
  }
}
