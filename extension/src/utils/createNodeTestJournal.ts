import {
  EVENT_DETAIL_LIMIT_BYTES,
  EVENT_TYPE_LIMIT_CHARS,
  MAX_EVENTS,
  MAX_RETAINED_EVENT_BYTES,
} from '../constants'

import type { JournaledEvent } from './createBoundedEventJournal'
import { nodeTestEventDetail } from './nodeTestEventDetail'

/**
 * Makes the function that lists a test run's events for the chat, each reduced to what it publishes ({@link nodeTestEventDetail}); called by {@link StudyService} once the run's history began.
 * The list ends with one truncation marker at the first event that is too large or finds no room. The other runs' journal ({@link createBoundedEventJournal}) cuts a large event instead and keeps a place free for the marker; a test run's list keeps the rule its readers know.
 * @param events - The run's list, filled in order; events listed before the history began keep their numbers.
 * @param sanitize - Replaces the private roots of a text.
 * @returns The function; it never throws for a malformed event.
 * @example
 * const list = createNodeTestJournal(record.nodeEvents, sanitize)
 * list('node-test.closed', {}) // record.nodeEvents.at(-1) => { sequence: 1, type: 'node-test.closed', detail: { closed: true } }
 */
export function createNodeTestJournal(
  events: JournaledEvent[],
  sanitize: (text: string) => string,
): (type: string, input: Record<string, unknown>) => void {
  let sequence = events.length,
    retainedBytes = 0,
    truncated = false
  return (type, input): void => {
    if (truncated) return
    const detail = nodeTestEventDetail(type, input, sanitize)
    const bytes = Buffer.byteLength(JSON.stringify(detail))
    if (
      events.length >= MAX_EVENTS ||
      bytes > EVENT_DETAIL_LIMIT_BYTES ||
      bytes > MAX_RETAINED_EVENT_BYTES - retainedBytes
    ) {
      truncated = true
      if (events.length < MAX_EVENTS)
        events.push({
          sequence: ++sequence,
          type: 'node-test.events-truncated',
          detail: { truncated: true },
        })
      return
    }
    retainedBytes += bytes
    events.push({
      sequence: ++sequence,
      type: type.slice(0, EVENT_TYPE_LIMIT_CHARS),
      detail,
    })
  }
}
