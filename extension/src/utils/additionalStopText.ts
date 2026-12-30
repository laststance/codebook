import type { Participant } from '../domainTypes'

/**
 * Words the end of a run at a pause that belongs to no declared stop whose turn it is.
 * Called by {@link ConfiguredBrowserRun} wherever it refuses such a pause.
 * @param name - The runtime that paused.
 * @returns The sentence, without a trailing period.
 * @example additionalStopText('server') // => 'Unexpected or additional server stop invalidated the declared operation'
 */
export function additionalStopText(name: Participant): string {
  return `Unexpected or additional ${name} stop invalidated the declared operation`
}
