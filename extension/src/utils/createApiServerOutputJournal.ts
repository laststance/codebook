import {
  API_SERVER_OUTPUT_JOURNAL_MAX_BYTES,
  API_SERVER_OUTPUT_JOURNAL_MAX_EVENTS,
} from '../constants'

import type { ProcessOutputEvent } from './captureProcessOutput'

/**
 * Makes the sink that journals the output of a server beside the page (the API, or PHP's web server) into the run's shared evidence within a fixed bound.
 * Why: the evidence journal holds a limited number of events and bytes for the whole run, so a server that prints in a loop must not use it up; after the bound one `<source>.output-truncated` marker is written and later chunks are dropped.
 * Called by the browser run when it prepares its API, and by {@link LaravelRun}.
 * @param record - Writes one event to the run's evidence.
 * @param mask - Masks the learner's secrets and private paths in one chunk's text.
 * @param source - Whose output it is, the first part of the events' names.
 * @returns The callback for each stamped output chunk.
 * @example
 * const journalOutput = createApiServerOutputJournal(record, (text) => text)
 * journalOutput({ sequence: 1, elapsedMs: 5, channel: 'stderr', text: 'listening' })
 */
export function createApiServerOutputJournal(
  record: (type: string, detail?: unknown) => unknown,
  mask: (text: string) => string,
  source: 'api-server' | 'laravel-server' = 'api-server',
): (
  event: Omit<ProcessOutputEvent, 'channel'> &
    Partial<Pick<ProcessOutputEvent, 'channel'>>,
) => void {
  let events = 0
  let bytes = 0
  let isTruncated = false
  return (event): void => {
    if (isTruncated) return
    const text = mask(event.text)
    const textBytes = Buffer.byteLength(text)
    // The chunk that would pass the bound ends the journal of output; the marker says so once.
    if (
      events + 1 > API_SERVER_OUTPUT_JOURNAL_MAX_EVENTS ||
      bytes + textBytes > API_SERVER_OUTPUT_JOURNAL_MAX_BYTES
    ) {
      isTruncated = true
      record(`${source}.output-truncated`, { afterEvents: events })
      return
    }
    events += 1
    bytes += textBytes
    record(`${source}.output`, {
      sequence: event.sequence,
      elapsedMs: event.elapsedMs,
      channel: event.channel,
      text,
    })
  }
}
