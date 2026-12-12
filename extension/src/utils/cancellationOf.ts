/** A cancellation to race against a process: it settles when its signal aborts, and its listener is released when the race is over. */
export type Cancellation = {
  /** Settles `'cancelled'` when the signal aborts, at once when it already has. */
  cancelled: Promise<'cancelled'>
  /** Removes the signal listener; called once the race ended whatever won it. */
  release(): void
}

/**
 * Turns an abort signal into a value a process race can await.
 * An already aborted signal never fires `abort` again, so a stop between the caller's last check and the spawn is answered at once.
 * Called by {@link runBuildProcess} and {@link runRustCommand} for the race of exit, time limit and cancellation.
 * @param signal - The caller's cancellation signal.
 * @returns The cancellation and its release.
 * @example
 * const cancellation = cancellationOf(signal)
 * try { await Promise.race([exited, cancellation.cancelled]) } finally { cancellation.release() }
 */
export function cancellationOf(signal: AbortSignal): Cancellation {
  let onCancel = (): void => undefined
  const cancelled = new Promise<'cancelled'>((resolve) => {
    onCancel = (): void => resolve('cancelled')
    if (signal.aborted) onCancel()
    else signal.addEventListener('abort', onCancel, { once: true })
  })
  return {
    cancelled,
    release: (): void => signal.removeEventListener('abort', onCancel),
  }
}
