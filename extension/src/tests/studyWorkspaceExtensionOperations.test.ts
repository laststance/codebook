import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { workspaceHarness } from './studyWorkspaceHarness'
import {
  openExtensionReplay,
  selectExtensionEvent,
  shownExtensionMoment,
  writeExtensionHistoryFor,
} from './utils/extensionWorkspaceHarness'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'
import type { ExtensionScriptStep } from './utils/sealedExtensionHistory'
import { repositoryOf } from './utils/serverWorkspaceHarness'
import { lastView } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

/** A run in which nothing paused: a picture, two operations and the result. Sequences 1 to 7 in script order. */
const RUN: ExtensionScriptStep[] = [
  { at: 100, type: 'frame', kind: 'stream', salt: 'a' },
  { at: 400, type: 'operation', index: 1, title: 'Open the list' },
  { at: 450, type: 'operation-end', index: 1 },
  { at: 700, type: 'frame', kind: 'stream', salt: 'b' },
  { at: 900, type: 'operation', index: 2, title: 'Save' },
  { at: 950, type: 'operation-end', index: 2 },
  { at: 1_500, type: 'result' },
]
const [OPERATION_1, FRAME_B, OPERATION_2, RESULT] = [2, 4, 5, 7]

// Value: protects=a learner opens a run in which nothing paused from Saved studies, goes through what was done, and never sees a source or values that were not recorded; fails_when=such a replay does not open, opens on a picture, skips an operation, or fills the debugger; no_claim=the marks on the timeline (historyOperationMarksInPage.test.ts)
test('a run in which nothing paused opens at its first operation, and Next event goes on to what followed', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await writeExtensionHistoryFor(harness, RUN, {
      question: 'What does Save keep?',
    })
    const step = async (sequence: number): Promise<void> => {
      harness.receiveContext({
        type: 'node-history-step',
        revision: lastView(harness)!.revision,
        studyId,
        direction: 'next',
        unit: 'event',
      })
      await waitUntil(
        () =>
          lastView(harness)?.nodeHistoryPosition?.sequence === sequence &&
          !lastView(harness)?.nodeHistoryPosition?.pending,
        `the playhead commits at ${sequence}`,
        READER_RESULT_BOUND_MS,
      )
    }

    // Act
    await openExtensionReplay(harness, studyId)
    const listed = lastView(harness)?.studies.find(({ id }) => id === studyId)
    const opened = shownExtensionMoment(harness)
    const openedMoment = lastView(harness)?.replayMoment
    await step(FRAME_B)
    await step(OPERATION_2)
    const second = shownExtensionMoment(harness)
    await step(RESULT)
    const atResult = lastView(harness)?.nodeHistorySection

    // Assert
    assert.equal(
      listed?.outcome,
      'What does Save keep? · Extension replay · Bookmark Notes 1.2.0 · popup · no stop paused · capture partial',
    )
    assert.equal(opened.position, 'Operation 1 · Open the list · 0.40 s')
    assert.equal(
      opened.frameLabel,
      'Recorded frame from 0.3 s before this operation',
    )
    assert.equal(opened.hasFrameImage, true)
    assert.equal(openedMoment, 'Operation 1 · Open the list')
    assert.equal(second.position, 'Operation 2 · Save · 0.90 s')
    assert.equal(
      second.frameLabel,
      'Recorded frame from 0.2 s before this operation',
    )
    // The debugger was told once that nothing is recorded, and no stop was ever presented in it.
    assert.equal(second.presentations, 1)
    assert.equal(second.lastThread, 'Not recorded at this moment')
    assert.equal(
      atResult?.observed,
      'Observed before: "a"\nObserved after: "b"\nThe value changed.',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a learner who left a replay at an operation comes back to it; fails_when=the replay opens at its first operation again although a later place was saved; no_claim=a restart of the editor (the place is saved and the replay opened again)
test('a replay without a pause reopens at the operation where the learner left it', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await writeExtensionHistoryFor(harness, RUN)
    await openExtensionReplay(harness, studyId)
    await selectExtensionEvent(harness, studyId, OPERATION_2)
    await waitUntil(
      async () =>
        (await repositoryOf(harness).extensionHistories.readReaderPosition(
          studyId,
        )) === OPERATION_2,
      'the place is saved',
      READER_RESULT_BOUND_MS,
    )
    const { studyId: other } = await writeExtensionHistoryFor(harness, RUN)
    await openExtensionReplay(harness, other)
    const atOther = shownExtensionMoment(harness).position

    // Act
    await openExtensionReplay(harness, studyId)

    // Assert
    assert.equal(atOther, 'Operation 1 · Open the list · 0.40 s')
    assert.equal(OPERATION_1, 2)
    assert.equal(
      shownExtensionMoment(harness).position,
      'Operation 2 · Save · 0.90 s',
    )
  } finally {
    await harness.close()
  }
})
