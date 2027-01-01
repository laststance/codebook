import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { unmetNoteOf } from '../utils/unmetNoteOf'

import { workspaceHarness } from './studyWorkspaceHarness'
import { createOperationsStudy } from './utils/createOperationsStudy'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import {
  RESULT_NOT_SEEN_REASON,
  withoutAnyStop,
  withoutDeclaredResult,
  withoutLastStop,
  withUnreadValue,
} from './utils/unmetStudies'

// Protects from: a learner who reopens the replay and sees a stop that looks complete, although a value was asked for and could not be read, or a flow whose missing stop nothing mentions.
test('a reopened replay says at its moments which required value was not read and which stop was not reached', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const library = await harness.reader.learningStorage()
    const study = {
      ...withoutLastStop(withUnreadValue(createOperationsStudy())),
      workspaceKey: library.workspaceKey,
    }
    await library.saveStudy(study)
    await harness.reader.open()
    // Act
    harness.receive({
      type: 'history',
      revision: harness.reader.inspect().view!.revision,
      studyId: study.id,
    })
    await waitUntil(
      () =>
        harness.reader.inspect().view!.model.selection.studyId === study.id &&
        !harness.reader.inspect().view!.loading,
      'the reopened study is selected',
      READER_RESULT_BOUND_MS,
    )
    const view = harness.reader.inspect().view!
    // Assert
    assert.equal(view.study?.studyOutcome, 'partial')
    assert.deepEqual(
      view.moments.map(({ id, unmetSentence }) => ({ id, unmetSentence })),
      [
        {
          id: 'browser-session:1',
          unmetSentence:
            'Required inspection value:next could not be read at this stop.',
        },
        {
          id: 'server-session:1',
          unmetSentence:
            'Declared stop src/theme.ts:3 was not reached in the 20 s after operation 4 was accepted.',
        },
      ],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the answer to "why does this never appear": a run of which no stop was reached has no moment, and the reopened replay still names the stop and the reason; fails_when=the reasons are told at pauses alone
test('a reopened replay of a run in which nothing paused names the stop that was not reached and why', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const library = await harness.reader.learningStorage()
    const study = {
      ...withoutAnyStop(createOperationsStudy()),
      workspaceKey: library.workspaceKey,
    }
    await library.saveStudy(study)
    await harness.reader.open()
    // Act
    harness.receive({
      type: 'history',
      revision: harness.reader.inspect().view!.revision,
      studyId: study.id,
    })
    await waitUntil(
      () =>
        harness.reader.inspect().view!.model.selection.studyId === study.id &&
        !harness.reader.inspect().view!.loading,
      'the reopened study is selected',
      READER_RESULT_BOUND_MS,
    )
    const view = harness.reader.inspect().view!
    // Assert
    assert.deepEqual(view.moments, [])
    assert.equal(
      view.study?.unmetSentence,
      'Declared stop src/theme.ts:1 was not reached. Declared stop src/theme.ts:2 was not reached. Declared stop src/theme.ts:3 was not reached.',
    )
  } finally {
    await harness.close()
  }
})

// Protects from: a value taken for the app's own read although a proxy only reported it, and a complete study gaining a line about nothing.
test('a moment names the values a proxy reported, and a complete study says nothing', () => {
  // Arrange
  const complete = createOperationsStudy()
  const [first] = complete.observations
  const reported = { ...first!, reportedByProxy: [0] }

  // Act
  const note = unmetNoteOf(reported, {
    ...complete,
    observations: [reported, ...complete.observations.slice(1)],
  })
  const silent = complete.observations.map((observation) =>
    unmetNoteOf(observation, complete),
  )

  // Assert
  assert.match(
    note.unmetSentence ?? '',
    /^value:\w+ is what its proxy reports for that property; Codebook did not run the proxy's own read\.$/,
  )
  assert.deepEqual(silent, [{}, {}, {}])
})

// Protects from: a learner's secret shown again in the pane and the replay, because the note about a proxy spells a declared path that the saved observation masks.
test('a moment names a value a proxy reported by its number when the observation masks its declared path', () => {
  // Arrange: the observation keeps its first value under its number, as it does when the path holds a learner secret.
  const complete = createOperationsStudy()
  const [first] = complete.observations
  const [path, ...others] = Object.keys(first!.values)
  const masked = {
    ...first!,
    values: Object.fromEntries([
      ['inspection:0', first!.values[path!]!],
      ...others.map((name) => [name, first!.values[name]!] as const),
    ]),
    reportedByProxy: [0],
  }

  // Act
  const note = unmetNoteOf(masked, {
    ...complete,
    observations: [masked, ...complete.observations.slice(1)],
  })

  // Assert
  assert.equal(
    note.unmetSentence,
    "inspection:0 is what its proxy reports for that property; Codebook did not run the proxy's own read.",
  )
})

// Protects from: a learner who reopens a replay whose app refused the change and takes it for a run that reached its result.
test('a reopened replay of a run whose declared result was not seen says so for the run and at its last moment', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const library = await harness.reader.learningStorage()
    const study = {
      ...withoutDeclaredResult(createOperationsStudy()),
      workspaceKey: library.workspaceKey,
    }
    await library.saveStudy(study)
    await harness.reader.open()
    // Act
    harness.receive({
      type: 'history',
      revision: harness.reader.inspect().view!.revision,
      studyId: study.id,
    })
    await waitUntil(
      () =>
        harness.reader.inspect().view!.model.selection.studyId === study.id &&
        !harness.reader.inspect().view!.loading,
      'the reopened study is selected',
      READER_RESULT_BOUND_MS,
    )
    const view = harness.reader.inspect().view!
    // Assert
    assert.equal(view.study?.studyOutcome, 'not-demonstrated')
    assert.equal(view.study?.isResultNotSeen, true)
    assert.equal(view.moments.at(-1)?.unmetSentence, RESULT_NOT_SEEN_REASON)
  } finally {
    await harness.close()
  }
})
