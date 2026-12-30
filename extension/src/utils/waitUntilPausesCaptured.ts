import type { ChromeExtensionDebugger } from '../chromeExtensionDebugger'

/**
 * Waits until no open pause of an extension run is still being captured, so an answer that names a pause comes with its values and the requests sent up to it.
 *
 * Why it exists: a pause is known some hundred milliseconds before its values are; a chat that reads the run in between has to read it again. Called by {@link OwnedChromeExtensionRun} when an operation ran into a stop. The capture has limits of its own, so the wait has none.
 * @param debug - The run's debugger.
 * @param signal - Ends the wait when the run ends.
 * @returns Resolves once every open pause is captured, failed to be, or has ended.
 * @example await waitUntilPausesCaptured(debug, signal)
 */
export function waitUntilPausesCaptured(
  debug: Pick<ChromeExtensionDebugger, 'pauses' | 'pauseState'>,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    const isCapturing = (): boolean =>
      debug.pauses().some(({ status }) => status === 'capturing')
    if (signal.aborted || !isCapturing()) return resolve()
    const finish = (): void => {
      stopListening()
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const stopListening = debug.pauseState.onChange(() => {
      if (!isCapturing()) finish()
    })
    signal.addEventListener('abort', finish, { once: true })
  })
}
