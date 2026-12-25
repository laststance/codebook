import {
  CAPTURE_TIMEOUT_MS,
  RUNNING_PAGE_CAPTURE_TIMEOUT_MS,
} from '../runtimeSupport/constants'

/**
 * Gives how long the page may take to answer the image of a capture phase, called by {@link ConfiguredBrowserRun} for each image it requests.
 * @param phase - The capture phase.
 * @returns 10 s for the first and the last image, whose page runs and answers late on a busy computer; 3 s at a stop, where a paused page may never answer.
 * @example imageTimeoutMs('before') // => 10_000
 */
export function imageTimeoutMs(phase: string): number {
  return phase === 'before' || phase === 'after'
    ? RUNNING_PAGE_CAPTURE_TIMEOUT_MS
    : CAPTURE_TIMEOUT_MS
}
