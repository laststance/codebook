import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyService } from '../service'
import { openReplayForChat } from '../utils/openReplayForChat'

import { recordedReaderHarness } from './studyWorkspaceHarness'
import {
  advanceClockUntil,
  advanceClockUntilSettled,
  enableFakeClock,
  resetFakeClock,
} from './utils/fakeClock'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { lastView, saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

/** Gives the open a chat sends for the one run of a harness. @example await openReplayForChat(service, openOfRun(service)) */
function openOfRun(service: StudyService) {
  const [record] = service.records.values()
  assert.ok(record)
  return {
    instanceId: service.instanceId,
    runId: record.id,
    action: 'open' as const,
  }
}

/**
 * Makes the harness's run read as one whose recording the editor still writes.
 * @param service - The harness's service.
 * @returns `isAsked`, whether the open looked at the run already, and `finish`, which ends the write.
 * @example const writing = runBeingWritten(service)
 */
function runBeingWritten(service: StudyService) {
  const state = service.state.bind(service)
  let isWriting = true,
    looks = 0
  service.state = (record): ReturnType<StudyService['state']> => {
    const read = state(record)
    if (!isWriting) return read
    looks++
    return {
      ...read,
      historyOutcome: { ...read.historyOutcome, status: 'pending' },
    }
  }
  return {
    isAsked: (): boolean => looks > 0,
    finish: (): void => {
      isWriting = false
    },
  }
}

// protects=a learner who reads in another program while the chat works gets a failed replay after ten seconds, and it does not come when they return.
test('a replay a chat opens while the learner is in another program opens by itself once they come back', async (context) => {
  // Arrange
  const harness = await recordedReaderHarness()
  const { reader, service, controller } = harness
  try {
    await reader.close()
    harness.changeWindowFocus(false)
    enableFakeClock(context)

    // Act
    const opening = openReplayForChat(service, openOfRun(service))
    await advanceClockUntilSettled(context, opening, 40_000)
    const answer = await opening
    // A minute goes by in the other program.
    await advanceClockUntil(
      context,
      () => controller.state().readiness !== 'loading',
      60_000,
    )
    const whileAway = controller.state().readiness
    const shownWhileAway = harness.nativePanels().length
    harness.changeWindowFocus(true)
    const backAfterMs = await advanceClockUntil(
      context,
      () => controller.state().readiness === 'ready',
      10_000,
    )
    resetFakeClock(context)

    // Assert
    assert.equal(answer.readiness, 'loading')
    assert.equal(
      answer.nextStep,
      `The replay is not on the screen yet. Codebook may show the learner a notice with the button Open Replay, because placing the replay would take their keyboard: ask them to press it when they are ready. Without that notice, ask them to bring this window and its Application pane to the front. The replay then opens by itself, so send no other open. Read codebook://${service.instanceId}/playback after that: only readiness ready with cleared false and no waitingOpen means that the replay is open.`,
    )
    assert.equal(whileAway, 'loading')
    assert.equal(shownWhileAway, 0)
    assert.notEqual(backAfterMs, undefined)
    assert.equal(controller.state().cleared, false)
  } finally {
    resetFakeClock(context)
    harness.changeWindowFocus(true)
    await harness.close()
  }
})

// protects=a replay that a chat opened while the learner was away takes the panes of the run the same chat started after it.
test('a run that starts while a chat’s replay waits for the learner keeps the panes', async () => {
  // Arrange
  const harness = await recordedReaderHarness()
  const { reader, service, controller } = harness
  harness.letStartsOpenStudy()
  try {
    harness.changeWindowFocus(false)
    const opening = openReplayForChat(service, openOfRun(service))
    const refused = assert.rejects(opening, { code: 'STALE_PLAYBACK' })
    await waitUntil(
      () => controller.state().readiness === 'loading',
      'the load that waits for the learner',
    )

    // Act
    await reader.makeWayForRun(true)
    harness.changeWindowFocus(true)
    await refused

    // Assert
    assert.equal(controller.state().studyId, undefined)
    assert.equal(lastView(harness)?.contentTab, 'live')
  } finally {
    harness.changeWindowFocus(true)
    await harness.close()
  }
})

// protects=the test replay a learner opened while the chat's run was still being written is closed by the chat's older open.
test('a test replay the learner opens while the run is still being written stays, and the chat is told so', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true)
  const { reader, service, controller } = harness
  try {
    const history = await saveTwoStopNodeHistory(service.nodeHistoryStore!)
    await reader.action('retry')
    const writing = runBeingWritten(service)

    // Act
    const opening = openReplayForChat(service, openOfRun(service))
    const refused = assert.rejects(opening, {
      code: 'STALE_PLAYBACK',
      message:
        'Another replay was opened, or this one was closed, before it stood on the screen.',
    })
    await waitUntil(writing.isAsked, 'the wait for the save')
    await reader.openLearningReplay(history.studyId)
    writing.finish()
    await refused

    // Assert
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 2 &&
        !lastView(harness)?.loading,
      'the test replay on its first stop',
      READER_RESULT_BOUND_MS,
    )
    assert.equal(controller.state().studyId, undefined)
  } finally {
    await harness.close()
  }
})
