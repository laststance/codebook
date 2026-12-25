/**
 * The failure of the wait for a run's result conditions: the page never showed them in time, or no longer showed them once its picture was taken.
 * Thrown by the result wait of {@link ConfiguredBrowserRun}, which tells it by type, never by its text, from a page that could not be read: every input was sent, so the run can still end with what the page shows and without a verified result. The name stays `Error`.
 * @example
 * throw new ResultNotSeenError('Timed out waiting for configured after conditions: condition 1 (visible) selector-missing.')
 */
export class ResultNotSeenError extends Error {}
