import { MILLISECONDS_PER_SECOND } from '../constants'
import type { NodeServerStopHold } from '../nodeServerHistorySchemas'

/** What follows the time the server stood at a stop, by what ended it. */
const END_WORDS: Readonly<Record<NodeServerStopHold['until'], string>> = {
  'went-on': ' while Codebook recorded this stop, then it ran on by itself',
  continued: '',
  'run-ended': ', until the run ended',
}

/**
 * Words how long the server stood at a recorded stop.
 *
 * Why it exists: the application's own limits go on meanwhile, and a stop that went on by itself was no pause anybody saw. Called by the replay's event list for a stop whose history tells it.
 * @param hold - What the history kept of the hold.
 * @returns One sentence.
 * @example describeRecordedHold({ generation: 1, heldMs: 130, until: 'went-on' }) // => 'The server stood here for 0.13 s while Codebook recorded this stop, then it ran on by itself.'
 */
export function describeRecordedHold({
  heldMs,
  until,
}: NodeServerStopHold): string {
  return `The server stood here for ${(heldMs / MILLISECONDS_PER_SECOND).toFixed(2)} s${END_WORDS[until]}.`
}
