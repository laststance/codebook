import assert from 'node:assert/strict'
import { test } from 'node:test'

import { listCitableEvents } from '../utils/listCitableEvents'
import type { CitableEvent } from '../utils/recordingJournalScan'

const EVENTS_URI = 'codebook://node-history/a_b/events'

/** A stop as the store offers it for citation. */
const stopAt = (
  line: number,
  extra: Partial<Extract<CitableEvent, { type: 'stop' }>> = {},
): CitableEvent => ({
  type: 'stop',
  sourceHash: 'a'.repeat(64),
  path: 'scripts/check',
  line,
  declaredStopIndex: 0,
  ...extra,
})

/** Lists the events of a journal given as entry and citable form, as a chat reads the answer. */
const listed = (
  journal: ReadonlyArray<
    [
      entry: {
        elapsedMs: number
        hit?: number
        requestNumber?: number
        openRequests?: number[]
      },
      event?: CitableEvent,
    ]
  >,
) =>
  JSON.parse(
    JSON.stringify(
      listCitableEvents(
        journal.map(([entry], index) => ({ sequence: index + 1, ...entry })),
        new Map(
          journal.flatMap(([, event], index) =>
            event ? [[index + 1, event] as const] : [],
          ),
        ),
        EVENTS_URI,
      ),
    ),
  )

// Protects from: a chat that reads twelve pages of program output to learn two numbers, or that takes an entry no step may cite for one.
test('the stops and the end are listed in their order with what a step cites, and the output only as a count', () => {
  // Act
  const answer = listed([
    [{ elapsedMs: 1 }],
    [{ elapsedMs: 2 }, { type: 'output', channel: 'stdout' }],
    [{ elapsedMs: 3, hit: 1 }, stopAt(5)],
    [{ elapsedMs: 4 }, { type: 'output', channel: 'stderr' }],
    [{ elapsedMs: 5, hit: 2 }, stopAt(5)],
    [{ elapsedMs: 6 }, { type: 'end' }],
  ])

  // Assert
  const stop = {
    type: 'stop',
    declaredStopIndex: 0,
    path: 'scripts/check',
    line: 5,
    sourceHash: 'a'.repeat(64),
  }
  assert.deepEqual(answer, {
    citableEvents: [
      { ...stop, sequence: 3, elapsedMs: 3, hit: 1 },
      { ...stop, sequence: 5, elapsedMs: 5, hit: 2 },
      { sequence: 6, type: 'end', elapsedMs: 6 },
    ],
    outputEvents: { count: 2, firstSequence: 2, lastSequence: 4 },
  })
})

// Protects from: a save that is refused because the list named a stop which is attributed to no test.
test('a stop that no step may cite is not listed', () => {
  // Act
  const answer = listed([
    [{ elapsedMs: 1 }, stopAt(2, { unattributed: 'Two tests ran.' })],
    [{ elapsedMs: 2 }, { type: 'result' }],
  ])

  // Assert
  assert.deepEqual(answer, {
    citableEvents: [{ sequence: 2, type: 'result', elapsedMs: 2 }],
    outputEvents: { count: 0 },
  })
})

// Protects from: a list as long as the one it replaces, and from stops that are missing without a word.
test('past 64 stops the list says how many it leaves out and where they are, and still holds the end', () => {
  // Act
  const answer = listed([
    ...Array.from(
      { length: 70 },
      (_, index): [{ elapsedMs: number; hit: number }, CitableEvent] => [
        { elapsedMs: index, hit: index + 1 },
        stopAt(5),
      ],
    ),
    [{ elapsedMs: 70 }, { type: 'end' }],
  ])

  // Assert
  assert.equal(answer.citableEvents.length, 65)
  assert.equal(answer.citableEvents[63].hit, 64)
  assert.deepEqual(answer.citableEvents[64], {
    sequence: 71,
    type: 'end',
    elapsedMs: 70,
  })
  assert.equal(
    answer.citableEventsNote,
    '6 later stops are not listed here: read codebook://node-history/a_b/events for them.',
  )
})

// Protects from: a chat that explains the second of three requests with the stop or the answer of another one, because the list named none.
test('the events of a run with several requests name their request, or the ones that were open', () => {
  // Act
  const answer = listed([
    [{ elapsedMs: 1, requestNumber: 1 }, { type: 'request' }],
    [{ elapsedMs: 2, hit: 1, openRequests: [1, 2] }, stopAt(5)],
    [{ elapsedMs: 3, requestNumber: 2 }, { type: 'response' }],
  ])

  // Assert
  assert.deepEqual(
    answer.citableEvents.map(
      (event: { requestNumber?: number; openRequests?: number[] }) =>
        event.requestNumber ?? event.openRequests,
    ),
    [1, [1, 2], 2],
  )
})
