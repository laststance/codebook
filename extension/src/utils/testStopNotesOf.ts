import { NODE_TEST_TIMING_STOP_TEXT } from '../nodeTestNativeConstants'

/**
 * Says, beside a test run's stop, that it counts by its timing, with the sentence the chat tells the learner.
 *
 * Why it exists: the chat reads the stop from several answers, and in each of them such a stop must read neither as called by the test nor as called by an event.
 * Called by {@link StudyService} for `nodeTest.stops`, by the `node-stops/<index>` resource, and by {@link readTestEventsPage} and {@link readTestEntryDetail} for a saved history's events.
 *
 * @param stop - A live or saved stop.
 * @returns `attribution` and its sentence as `attributionNote`; an empty object for a stop of the test's own work, whose answers stay as they were.
 * @example testStopNotesOf({ attribution: 'timing' }) // => { attribution: 'timing', attributionNote: 'This code ran while the test was running; Codebook cannot tell what called it.' }
 * @example testStopNotesOf({}) // => {}
 */
export function testStopNotesOf(stop: { attribution?: 'timing' }): {
  attribution?: 'timing'
  attributionNote?: string
} {
  return stop.attribution === undefined
    ? {}
    : {
        attribution: stop.attribution,
        attributionNote: NODE_TEST_TIMING_STOP_TEXT,
      }
}
