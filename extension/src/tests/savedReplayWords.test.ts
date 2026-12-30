import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ExtensionHistorySummary } from '../chromeExtensionHistoryTypes'
import type { RustTestHistorySummary } from '../rustTestHistoryTypes'
import { describeExtensionReplayRow } from '../utils/describeExtensionReplay'
import { describeSavedReplay } from '../utils/describeSavedReplay'
import { explainedStopsOf } from '../utils/explainedStopsOf'
import { formatSavedTime } from '../utils/formatSavedTime'
import { savedReplayLabel } from '../utils/savedReplayLabel'

const SAVED_AT = '2026-12-23T05:20:00.000Z'

/** The summary of a Rust test replay with two reached stops. */
const rustSummary: RustTestHistorySummary = {
  studyId: 'a_b',
  createdAt: SAVED_AT,
  profile: 'rust-test',
  status: 'complete',
  verification: 'verified',
  question: 'How is the closest match found?',
  testFile: 'src/near_misses.rs',
  testName: 'tests::nearest_label_finds_typo',
  declaredStopCount: 2,
  reachedStopCount: 2,
  stopCount: 2,
  captureComplete: true,
  captureMissing: [],
  captureMissingCount: 0,
  learningCoverage: 'saved',
  learningMissing: [
    { type: 'stop', sequence: 4, declaredStopIndex: 1, hit: 1 },
    { type: 'end', sequence: 6 },
  ],
  learningMissingCount: 2,
  materialRevision: 1,
}

// Protects: a row without a name, or one whose name spreads over lines or hides text behind bidirectional controls.
test('a saved replay is listed by its first name that can be read, on one line and without control characters', () => {
  // Arrange
  const candidates = [undefined, ' \n ', 'How is a\n\tbooking \u202Eadded?']

  // Act
  const label = savedReplayLabel(candidates)

  // Assert
  assert.equal(label, 'How is a booking added?')
})

// Protects: a side bar row filled by a whole pasted question, and an emoji cut in half at the end of a long one.
test('a long question is cut to 120 characters and ends with an ellipsis', () => {
  // Arrange
  const question = '🧾'.repeat(130)

  // Act
  const label = savedReplayLabel([question])

  // Assert
  assert.equal(label, `${'🧾'.repeat(119)}…`)
})

// Protects: the label staying absent, so the caller falls back to the kind instead of an empty row.
test('a study that offers no readable name has no label', () => {
  assert.equal(savedReplayLabel(['', undefined, '\u202E']), undefined)
})

// Protects: the hover text counting a stop as explained that the chat never explained.
test('the explained stops of a Rust test replay are the reached stops less those still owed', () => {
  assert.deepEqual(explainedStopsOf(rustSummary), { total: 2, explained: 1 })
})

// Protects: a number the summary cannot give, because its list of missing explanations was cut.
test('the explained stops are not counted when the list of missing explanations was cut', () => {
  assert.deepEqual(
    explainedStopsOf({ ...rustSummary, learningMissingCount: 40 }),
    { total: 2 },
  )
})

// Protects: a replay without any explanation reading as explained.
test('a replay without a saved explanation has no explained stop', () => {
  assert.deepEqual(
    explainedStopsOf({
      ...rustSummary,
      learningCoverage: 'none',
      learningMissing: [],
      learningMissingCount: 0,
    }),
    { total: 2, explained: 0 },
  )
})

// Protects: the learner reading in one place what they asked, how the run ended, what is explained and what they understood.
test('the hover text names the question, the result, the explained stops, the understanding marks and the saved time', () => {
  // Act
  const text = describeSavedReplay('Adding a booking', {
    question: 'How is a booking added?\nStart at the button.',
    savedAt: SAVED_AT,
    result: 'Browser replay · demonstrated · capture complete',
    stops: { total: 3, explained: 2 },
    understanding: { steps: { understood: 1, total: 5 } },
  })

  // Assert
  assert.equal(
    text,
    `How is a booking added?
Start at the button.

Browser replay · demonstrated · capture complete
2 of 3 stops explained
You marked 1 of 5 steps as understood
Saved ${formatSavedTime(SAVED_AT)}`,
  )
})

// Protects: a passed test, or a file that could not be read, reading as understanding.
test('only the learner’s own marks read as understood', () => {
  // Arrange
  const facts = {
    savedAt: SAVED_AT,
    result: 'Test replay · Test passed · exit code 0',
  }

  // Act
  const lines = [
    { isReplayUnderstood: true },
    { isReplayUnderstood: false, steps: { understood: 0, total: 2 } },
    'unreadable' as const,
  ].map(
    (understanding) =>
      describeSavedReplay('runs a job', { ...facts, understanding }).split(
        '\n',
      )[3],
  )

  // Assert
  assert.deepEqual(lines, [
    'You marked this replay as understood',
    'Not marked as understood yet',
    'Your understanding marks could not be read',
  ])
})

// Protects: an Extension replay the chat gave a title standing under its question in Saved studies and under its title in the Learning Library.
test('the row of an Extension replay starts with its saved title', () => {
  // Arrange
  const summary: ExtensionHistorySummary = {
    studyId: 'a_b',
    createdAt: SAVED_AT,
    profile: 'chrome-extension',
    status: 'complete',
    verification: 'verified',
    question: 'What happens when I add a bookmark?',
    title: 'Adding a bookmark',
    extensionName: 'Bookmarks',
    extensionVersion: '1.2.0',
    surfaceKind: 'popup',
    operationCount: 1,
    declaredStopCount: 1,
    reachedStopCount: 1,
    stopCount: 1,
    capturedStopCount: 1,
    captureComplete: true,
    captureMissing: [],
    learningCoverage: 'saved',
    learningMissing: [],
    materialRevision: 1,
  }

  // Act
  const row = describeExtensionReplayRow(summary)

  // Assert
  assert.match(
    row,
    /^Adding a bookmark · Extension replay · Bookmarks 1\.2\.0 · /,
  )
})
