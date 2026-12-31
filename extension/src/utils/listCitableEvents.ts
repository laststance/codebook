import { CITABLE_STOPS_LISTED_LIMIT } from '../constants'

import type { CitableEvent } from './recordingJournalScan'

/** What the list needs of a journal entry of any profile. */
type JournalMoment = {
  sequence: number
  elapsedMs: number
  /** Which hit of its declared stop this is; a test history's stop has none. */
  hit?: number
  /** The declared stop of a test history's stop. */
  index?: number
  /** Which declared request of a server run the event belongs to, in a history of several; for a stop nobody can tie to one, the requests that were open. */
  requestNumber?: number
  openRequests?: readonly number[]
}

/** The events of which a run has at most one or a few, and which its explanation usually cites. */
const LANDMARK_TYPES: ReadonlySet<CitableEvent['type']> = new Set([
  'sign-in',
  'request',
  'response',
  'request-failed',
  'result',
  'end',
  'operation',
])

/** Gives one event as a learning step cites it, with the place of a stop or the name of an operation, and no other text or value. */
function describeCitableEvent(entry: JournalMoment, event: CitableEvent) {
  const { sequence, elapsedMs, requestNumber, openRequests } = entry
  // Absent for every history that names no request, so its answer reads as before.
  const request = {
    ...(requestNumber === undefined ? {} : { requestNumber }),
    ...(openRequests === undefined ? {} : { openRequests }),
  }
  if (event.type === 'operation') return { sequence, elapsedMs, ...event }
  if (event.type !== 'stop')
    return { sequence, type: event.type, elapsedMs, ...request }
  const { declaredStopIndex = entry.index, path, line, sourceHash } = event
  return {
    sequence,
    type: event.type,
    elapsedMs,
    ...request,
    declaredStopIndex,
    hit: entry.hit,
    path,
    line,
    sourceHash,
    // A step that cites a stop of a Chrome extension has to name it.
    context: event.context,
  }
}

/**
 * Lists what a saved explanation cites of a history besides output: its stops, its end or result, a server's request and response, and the operations of an extension run, each with the sequence the step needs and, in a run with several requests, the request it belongs to.
 *
 * Why it exists: a chat read every page of a history's events list, with all output texts and values, only to learn the sequences of the stops and of the end (12 pages, 43 seconds, in VS Code on 2026-12-24).
 * Called by {@link readNodeRunHistoryResource}, {@link readExtensionHistoryResource} and {@link readResource} for a history's own page.
 *
 * @param entries - The history's journal entries.
 * @param citable - What a step may cite, by sequence, as the store that checks the save gives it ({@link NodeHistoryStore.citableEventsOf}).
 * @param eventsUri - Where the whole list is read.
 * @returns
 * - `citableEvents`: the events in their order; a stop that is attributed to no test is left out, because no step may cite it
 * - `outputEvents`: how many output entries there are, and the first and the last of their sequences
 * - `citableEventsNote`: how many stops past {@link CITABLE_STOPS_LISTED_LIMIT} are left out and where they are, only when some are
 * @example listCitableEvents(history.entries, store.citableEventsOf(history), eventsUri).citableEvents.at(-1) // => { sequence: 9, type: 'end', elapsedMs: 412 }
 */
export function listCitableEvents(
  entries: readonly JournalMoment[],
  citable: ReadonlyMap<number, CitableEvent>,
  eventsUri: string,
) {
  const events = entries.flatMap((entry) => {
    const event = citable.get(entry.sequence)
    return event ? [{ entry, event }] : []
  })
  const outputs = events.filter(({ event }) => event.type === 'output')
  const stops = events.filter(
    ({ event }) => event.type === 'stop' && event.unattributed === undefined,
  )
  const listedStops = new Set(stops.slice(0, CITABLE_STOPS_LISTED_LIMIT))
  const leftOut = stops.length - listedStops.size
  return {
    citableEvents: events
      .filter(
        (candidate) =>
          LANDMARK_TYPES.has(candidate.event.type) ||
          listedStops.has(candidate),
      )
      .map(({ entry, event }) => describeCitableEvent(entry, event)),
    outputEvents: {
      count: outputs.length,
      firstSequence: outputs[0]?.entry.sequence,
      lastSequence: outputs.at(-1)?.entry.sequence,
    },
    ...(leftOut > 0
      ? {
          citableEventsNote: `${leftOut} later stops are not listed here: read ${eventsUri} for them.`,
        }
      : {}),
  }
}
