import assert from 'node:assert/strict'
import { test } from 'node:test'

import { figureDraftOf } from '../replayFigures/figureDraftOf'
import { recordedStopsOf } from '../replayFigures/recordedStops'
import { checkedExplainers } from '../replayFigures/savedExplainers'

import {
  citableEventsOf,
  recordedStopEntry,
  type RecordedStopEntry,
} from './utils/recordedStopEntry'

/** Three stops of a loop: `delay` is not there yet at the first, `url` never changes. */
const POLL_STOPS = [
  recordedStopEntry(3, { values: { url: "'/feed'", tries: '1' } }),
  recordedStopEntry(5, {
    values: { url: "'/feed'", tries: '2', delay: '200' },
  }),
  recordedStopEntry(8, {
    values: { url: "'/feed'", tries: '3', delay: '400' },
  }),
]
/** The draft of a journal, as its page gives it to the chat. */
const draftOf = (stops: readonly RecordedStopEntry[]) =>
  figureDraftOf(stops, citableEventsOf(stops))

// Protects from: a chat that explains changing values in sentences only, because it would have to gather stops, names and gaps first (Devin Local, 2026-12-26).
test('the page of a history drafts a Trace Table: changing values first, each stop with its gaps', () => {
  // Act
  const { figureDraft } = draftOf(POLL_STOPS)

  // Assert
  assert.deepEqual(figureDraft, {
    id: 'values',
    kind: 'trace-table',
    columns: [{ fact: 'tries' }, { fact: 'delay' }, { fact: 'url' }],
    rows: [{ stop: 3, gaps: ['delay'] }, { stop: 5 }, { stop: 8 }],
  })
})

test('the draft is saved as a figure once the chat added title, answer and labels', () => {
  // Arrange
  const { figureDraft } = draftOf(POLL_STOPS)
  assert.ok(figureDraft)
  const labels = ['try', 'wait', 'address']

  // Act
  const saved = checkedExplainers(
    [
      {
        ...figureDraft,
        title: 'How long each try waits',
        point: 'The wait doubles with each try.',
        columns: figureDraft.columns.map((column, index) => ({
          ...column,
          label: labels[index],
        })),
      },
    ],
    recordedStopsOf(POLL_STOPS, citableEventsOf(POLL_STOPS)),
    { version: 1, records: [] },
  )

  // Assert
  assert.equal(saved.records.length, 1)
})

// Protects from: a figure nobody needs, proposed for a run whose values stayed as they were.
test('a run whose values stay the same, or that stopped once, gets no draft', () => {
  // Act
  const same = draftOf([
    recordedStopEntry(3, { values: { url: "'/feed'" } }),
    recordedStopEntry(5, { values: { url: "'/feed'" } }),
  ])
  const once = draftOf([recordedStopEntry(3, { values: { tries: '1' } })])

  // Assert
  assert.deepEqual([same, once], [{}, {}])
})

// Protects from: a draft that Codebook itself refuses, because a masked value proves no change.
test('a value that reads masked at every stop is no reason for a draft', () => {
  // Act
  const answer = draftOf([
    recordedStopEntry(3, { values: { password: '[masked]' } }),
    recordedStopEntry(5, { values: { password: '[masked]' } }),
  ])

  // Assert
  assert.deepEqual(answer, {})
})

test('a run that inspected many changing values drafts four of them, and leaves out a stop that holds none', () => {
  // Arrange
  const valuesAt = (value: string) =>
    Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((name) => [name, value]))

  // Act
  const { figureDraft } = draftOf([
    recordedStopEntry(3, { values: valuesAt('1') }),
    recordedStopEntry(4, { values: { other: '9' } }),
    recordedStopEntry(5, { values: valuesAt('2') }),
  ])

  // Assert
  assert.deepEqual(
    figureDraft?.columns.map(({ fact }) => fact),
    ['a', 'b', 'c', 'd'],
  )
  assert.deepEqual(
    figureDraft.rows.map(({ stop }) => stop),
    [3, 5],
  )
})

// Protects from: a draft that says two variables of the same name in two functions were one value that changed (Codex review of 0.2.196).
test('values of the same name in two functions are no change and get no draft', () => {
  // Act
  const answer = draftOf([
    recordedStopEntry(3, { functionName: 'load', values: { i: '1' } }),
    recordedStopEntry(5, {
      functionName: 'save',
      path: 'src/save.ts',
      values: { i: '2' },
    }),
  ])

  // Assert
  assert.deepEqual(answer, {})
})

// Protects from: a draft that Codebook refuses when the chat sends it, because a name with several values was given as a gap (Codex review of 0.2.196).
test('a name that stands for several values at one stop is left out of the draft', () => {
  // Act
  const { figureDraft } = draftOf([
    recordedStopEntry(3, { values: { i: '1', total: '10' } }),
    recordedStopEntry(5, { values: { i: '2', total: '20' } }),
    recordedStopEntry(8, {
      values: { total: '30' },
      scopes: [
        ['Block', { i: '7' }],
        ['Local', { i: '3' }],
      ],
    }),
  ])

  // Assert
  assert.deepEqual(
    figureDraft?.columns.map(({ fact }) => fact),
    ['total'],
  )
})
