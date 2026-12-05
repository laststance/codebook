import assert from 'node:assert/strict'
import { test } from 'node:test'

import { RecordingStore } from '../recordingStore'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { recordedReaderHarness } from './studyWorkspaceHarness'
import {
  advanceClockUntilSettled,
  enableFakeClock,
  resetFakeClock,
} from './utils/fakeClock'

// Value: protects=the bound of the status bar's Open replay behind an agent's load that never ends: the command waits for the load once, for the half minute its README sentence promises (the 10 s for the work window and the 23 s ceiling of one replay settle), and then ends quietly, instead of starting the same wait again after the Learning summary's wait timed out; fails_when=the summary's wait for the standing load and the result check of openLearningReplay each start a full wait for the same load, so the command stays pending for twice that long; why_new=Cycle 0161 final-range CodeRabbit CLI pass 2 (m9: openLearningReplay restarted OPEN_REPLAY_RESULT_WAIT_MS after the first settle timed out); seam=recordedReaderHarness (VS Code) with the Study workspace open and the chat in front, the service's playback as the agent's open, RecordingStore.read held for ever, the fake clock, the reader's openLearningReplay; no_claim=the real half minute (the faked clock passes it), the held read (a real read is slower) and the agent's MCP transport (the service's playback handler is called directly)
test(
  "the learner's Open replay behind an agent's load that never ends waits for it once, for the bound of the whole command, and ends without an error or a notice",
  { timeout: 60_000 },
  async (context) => {
    // Arrange: the Study workspace is open with the chat in front; an agent opens the saved replay, and its read of the recording never ends.
    const harness = await recordedReaderHarness(true, true)
    const read = RecordingStore.prototype.read
    let releaseRead = (): void => {}
    let wasReadEntered = false
    const readHeld = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    RecordingStore.prototype.read = async function (
      this: RecordingStore,
      studyId,
    ) {
      wasReadEntered = true
      await readHeld
      return read.call(this, studyId)
    }
    try {
      await harness.reader.open()
      harness.focusChatInSecondarySideBar()
      harness.service.playback({
        instanceId: harness.service.instanceId,
        studyId: harness.studyId,
        action: 'open',
        expectedRevision: harness.controller.state().revision,
      })
      // The wait runs on the real clock, before the clock is faked, and fails naming the missing read when the agent's open never reaches it.
      await waitUntil(
        () => wasReadEntered,
        "the agent's open to reach RecordingStore.read",
      )
      enableFakeClock(context)

      // Act: the library's Open replay finds the load reading; the faked clock passes until the command ends.
      const opening = harness.reader.openLearningReplay(harness.studyId).then(
        () => 'completed',
        (error: unknown) => String(error),
      )
      const elapsedMs = await advanceClockUntilSettled(
        context,
        opening,
        100_000,
      )
      resetFakeClock(context)

      // Assert: the command ended within one wait (33 s and one 50 ms step of the faked clock), quietly, with the load still reading.
      assert.ok(
        elapsedMs <= 33_050,
        `The command waited ${elapsedMs} ms of faked time; one wait is 33,000 ms.`,
      )
      assert.deepEqual(
        {
          outcome: await opening,
          readiness: harness.controller.state().readiness,
          notices: harness.errorMessages,
        },
        { outcome: 'completed', readiness: 'loading', notices: [] },
      )
    } finally {
      resetFakeClock(context)
      RecordingStore.prototype.read = read
      releaseRead()
      await harness.close()
    }
  },
)
