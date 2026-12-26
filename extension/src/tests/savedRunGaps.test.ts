import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import { describeBrowserCapture } from '../utils/describeBrowserCapture'
import { describeRunGaps } from '../utils/describeRunGaps'

import { workspaceHarness } from './studyWorkspaceHarness'
import { createOperationsStudy } from './utils/createOperationsStudy'
import { nodeTestHistoryHeader } from './utils/nodeTestHistoryFixture'
import { typedTextStudy } from './utils/typedTextStudy'
import {
  withoutDeclaredResult,
  withoutLastStop,
  withoutPictures,
  withUnreadValue,
} from './utils/unmetStudies'

// Protects from: a list in which a run that lacks something reads "partial" and does not say what the learner would miss.
test('what a saved run went on without is counted in words, and a run that got everything has no such line', () => {
  // Arrange
  const complete = createOperationsStudy()
  const [first, ...others] = complete.operations!
  const both = withoutLastStop(withUnreadValue(complete))
  const all = {
    ...both,
    stopsNotReached: [
      ...both.stopsNotReached!,
      { declaredIndex: 1, reason: 'It was not reached either.' },
    ],
    operations: [
      { ...first!, afterNotMet: 'condition 1 not-visible' },
      ...others,
    ],
  }

  // Act
  const lines = [
    complete,
    typedTextStudy(),
    withoutLastStop(complete),
    both,
    all,
    withoutDeclaredResult(complete),
    withoutPictures(complete),
    withoutPictures(withoutLastStop(complete)),
  ].map(describeRunGaps)

  // Assert: that the declared result was not seen is said by the outcome.
  assert.deepEqual(lines, [
    undefined,
    undefined,
    'Went on without 1 declared stop',
    'Went on without 1 declared stop and 1 required value',
    'Went on without 2 declared stops, 1 required value and the declared effect of 1 operation',
    undefined,
    'Went on without 2 pictures',
    'Went on without 1 declared stop and 2 pictures',
  ])
})

// Protects from: a hover text that reads "capture complete" right above "Went on without 1 declared stop", because the page itself was recorded to the end (review of 0.2.197).
test('a browser replay whose run went on without something never reads capture complete', () => {
  // Act and Assert
  assert.equal(
    describeBrowserCapture('finalized', 'Went on without 1 declared stop'),
    'capture partial',
  )
  assert.equal(
    describeBrowserCapture('finalized', undefined),
    'capture complete',
  )
  assert.equal(
    describeBrowserCapture('recording', 'Went on without 1 declared stop'),
    'recording',
  )
  assert.equal(describeBrowserCapture(undefined, undefined), 'no recording')
})

// Protects from: a learner who picks a replay in the Learning Library and finds out only inside it that a stop is missing, or who reads that a completed run failed because its declared result was not seen.
test('the Learning Library lists a run that went on without something like any other, and its hover text says what is missing', async () => {
  // Arrange: three browser studies of one library, each under an id of its own, and a test that passed without its stop.
  const harness = await workspaceHarness()
  try {
    const library = await harness.reader.learningStorage()
    const save = async (study: ConfiguredStudy, savedAt: string) => {
      const runId = crypto.randomUUID()
      const own = JSON.parse(
        JSON.stringify({
          ...study,
          workspaceKey: library.workspaceKey,
          savedAt,
        }).replaceAll(study.runId, runId),
      ) as ConfiguredStudy
      await library.saveStudy(own)
      // The folder alone says to a list that the study has a recording.
      await mkdir(join(library.directory, 'recordings.v2', own.id), {
        recursive: true,
      })
      return `browser:${own.id}`
    }
    const gaps = await save(
      withoutLastStop(withUnreadValue(createOperationsStudy())),
      '2026-12-03T00:00:00.000Z',
    )
    const unseen = await save(
      withoutDeclaredResult(createOperationsStudy()),
      '2026-12-02T00:00:00.000Z',
    )
    const typed = await save(typedTextStudy(), '2026-12-01T00:00:00.000Z')
    const store = harness.service.nodeHistoryStore!
    const oneStop = nodeTestHistoryHeader(store.workspaceKey)
    const { source, inspections } = oneStop.configuration
    const header = {
      ...oneStop,
      configuration: {
        ...oneStop.configuration,
        additionalStops: [{ ...source, anchorIndex: 0, inspections }],
      },
    }
    const writer = await store.start(header)
    await writer.appendStop({
      index: 0,
      runId: header.runId,
      sessionId: 'test-session',
      threadId: 1,
      elapsedMs: 100,
      worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
      source,
      frame: { id: 1, name: 'applyTheme', line: 1, column: 1 },
      variables: [],
      facts: [],
      debuggerSnapshot: {
        version: 1,
        frames: [],
        variables: [],
        limitations: [],
      },
    })
    await writer.appendResult(
      {
        exitCode: 0,
        signal: null,
        output: 'Tests 1 passed',
        stopsNotReached: [
          {
            declaredIndex: 1,
            stop: 'src/theme.ts:1',
            reason: 'The debugger could not place this stop.',
          },
        ],
      },
      300,
    )
    await writer.finish(
      'partial',
      'The test passed, but the run has no pause at src/theme.ts:1.',
    )

    // Act
    const { replays } = await harness.reader.savedReplays.list('disk')
    const resultLinesOf = async (key: string): Promise<string[]> =>
      (await harness.reader.savedReplays.details(key))!.split('\n').slice(2, 5)

    // Assert
    assert.deepEqual(
      replays.map(({ state }) => state),
      ['openable', 'openable', 'openable', 'openable'],
    )
    assert.deepEqual(await resultLinesOf(gaps), [
      'Browser replay · partial · capture partial',
      'Went on without 1 declared stop and 1 required value',
      '0 of 2 stops explained',
    ])
    assert.deepEqual(await resultLinesOf(unseen), [
      'Browser replay · declared result not seen · capture partial',
      '1 of 3 stops explained',
      'Not marked as understood yet',
    ])
    assert.deepEqual((await resultLinesOf(typed)).slice(0, 2), [
      'Browser replay · demonstrated · capture partial',
      '1 of 3 stops explained',
    ])
    assert.deepEqual(
      (await resultLinesOf(`node-test:${header.studyId}`)).slice(1, 2),
      ['The test passed, but the run has no pause at src/theme.ts:1.'],
    )
  } finally {
    await harness.close()
  }
})
