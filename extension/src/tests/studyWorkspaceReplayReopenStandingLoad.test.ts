import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { readerSeams, recordedReaderHarness } from './studyWorkspaceHarness'
import {
  advanceClockUntilSettled,
  enableFakeClock,
  resetFakeClock,
} from './utils/fakeClock'
import { openByOpenReplay } from './utils/testReplayCompositionHarness'

type RecordedHarness = Awaited<ReturnType<typeof recordedReaderHarness>>

/** How long a test waits for a step it has set up and expects within milliseconds (the controller's answer to an open command, the load's arrival at its hold); a longer wait only delays the failure of a step that never comes. */
const STEP_REACHED_TIMEOUT_MS = 5_000

/**
 * Holds the next recording load of the reader at its debugger replacement, the step that runs before the load makes the recording the reader's active one, so a test ends that load by its own choice.
 * @param harness - The recorded reader harness.
 * @param failure - When given, the held load fails with it once released, as a debugger that did not start; without it the load goes on and succeeds.
 * @returns `hasEntered` settles once the load reached the hold; `release` lets the load go on.
 * @example const load = holdNextRecordingLoad(harness); sendAgentOpen(harness); await load.hasEntered; load.release()
 * @example const load = holdNextRecordingLoad(harness, new Error('The historical debugger did not start.')) // the first load fails, later loads start the debugger as usual
 */
function holdNextRecordingLoad(harness: RecordedHarness, failure?: Error) {
  const seams = readerSeams(harness)
  const replace = seams.debuggerReplacement
  let finish = (): void => {}
  const finished = new Promise<void>((resolve) => {
    finish = resolve
  })
  let entered = (): void => {}
  const hasEntered = new Promise<void>((resolve) => {
    entered = resolve
  })
  seams.debuggerReplacement = async (signal?: AbortSignal): Promise<void> => {
    // Only the next load is held: later loads start the debugger as usual.
    seams.debuggerReplacement = replace
    entered()
    await finished
    if (failure) throw failure
    return replace(signal)
  }
  return { hasEntered, release: finish }
}

/**
 * Sends an agent's codebook_playback open of the harness's saved recording through the service, at the controller's current revision, as the tool's handler does.
 * @param harness - The recorded reader harness whose service takes the open.
 * @example sendAgentOpen(harness)
 */
function sendAgentOpen(harness: RecordedHarness): void {
  harness.service.playback({
    instanceId: harness.service.instanceId,
    studyId: harness.studyId,
    action: 'open',
    expectedRevision: harness.controller.state().revision,
  })
}

/**
 * Resolves once the playback controller has answered its next open command, however it was sent; the reader decides what its Open replay does about a standing load in the same step, so a test that releases its hold afterwards cannot change that decision.
 * @param harness - The recorded reader harness whose controller is watched.
 * @returns A promise that settles after the controller's answer to the next open command.
 * @throws When no open command reached the controller within {@link STEP_REACHED_TIMEOUT_MS}.
 * @example const learnerOpenSent = whenNextOpenCommandIsSent(harness); const opening = harness.reader.openLearningReplay(harness.studyId); opening.catch(() => undefined); await learnerOpenSent
 */
async function whenNextOpenCommandIsSent(
  harness: RecordedHarness,
): Promise<void> {
  let wasOpenCommandSent = false
  const sendCommand = harness.controller.command.bind(harness.controller)
  harness.controller.command = (input) => {
    const state = sendCommand(input)
    if (input.action === 'open') wasOpenCommandSent = true
    return state
  }
  await waitUntil(
    () => wasOpenCommandSent,
    "the controller's answer to the next open command",
    STEP_REACHED_TIMEOUT_MS,
  )
}

// Value: protects=the Learning summary for the learner whose Open replay finds an agent's load of the same recording still starting while a test replay stands in the summary composition: the open waits for that load although a summary composition exists already, and once the recording is ready the summary comes to the front with the bottom controls; fails_when=the wait is decided by whether a summary composition exists, so the test replay's composition skips it, the reveal finds no active recording and ends, and the learner's click shows nothing when the load ends (Cycle 0161 final-range CodeRabbit CLI pass 4, P11); seam=recordedReaderHarness (VS Code) with a saved test replay shown by its Open replay, the service's playback as the agent's open held at its debugger replacement, the reader's openLearningReplay; no_claim=the real placement (the harness fakes vscode.moveViews), the held debugger start (a real start is slower) and the agent's MCP transport (the service's playback handler is called directly)
test("the learner's Open replay while a test replay stands and an agent's load of the recording is starting brings the Learning summary forward once the recording is ready", async () => {
  // Arrange: a test replay is shown by its Open replay, the chat is in front, and an agent's open of the saved recording waits at its debugger replacement.
  const harness = await recordedReaderHarness(true, true)
  let releaseLoad = (): void => {}
  try {
    await openByOpenReplay(harness)
    harness.focusChatInSecondarySideBar()
    const load = holdNextRecordingLoad(harness)
    releaseLoad = load.release
    sendAgentOpen(harness)
    await waitUntil(
      () => harness.controller.state().readiness === 'loading',
      "the agent's open to start loading the recording",
      STEP_REACHED_TIMEOUT_MS,
    )
    await load.hasEntered
    const focusCommandsBefore = harness.viewFocusCommands.length
    const learnerOpenSent = whenNextOpenCommandIsSent(harness)

    // Act: the library's Open replay finds the load starting and queues nothing; then the load goes on and the recording is ready.
    const opening = harness.reader.openLearningReplay(harness.studyId)
    // The opening's rejection is observed from its start, so a failure before the open command is sent fails the wait below instead of surfacing later; `await opening` rethrows it.
    opening.catch(() => undefined)
    await learnerOpenSent
    load.release()
    await opening
    await harness.controller.settle()

    // Assert: the recording is ready, and both views were brought to the front for the learner.
    assert.deepEqual(
      {
        readiness: harness.controller.state().readiness,
        notices: harness.errorMessages,
        focused: harness.viewFocusCommands
          .slice(focusCommandsBefore)
          .filter((focus) => !focus.preserveFocus),
      },
      {
        readiness: 'ready',
        notices: [],
        focused: [
          { command: 'codebook.observedMoments.focus', preserveFocus: false },
          { command: 'codebook.learningSummary.focus', preserveFocus: false },
        ],
      },
    )
  } finally {
    releaseLoad()
    await harness.close()
  }
})

// Value: protects=the bound of the status bar's Open replay while a test replay stands and an agent's load of the recording never gets past its debugger start: the wait for that load, which the standing test replay's composition used to skip, shares the command's one deadline with the result check, so the command ends within one wait (the half minute its README sentence promises) quietly, instead of waiting twice; fails_when=the summary's wait for the starting load and the result check each start a full OPEN_REPLAY_RESULT_WAIT_MS, so the command stays pending for twice that long (Cycle 0161 final-range CodeRabbit CLI pass 4, P11's fix); seam=recordedReaderHarness (VS Code) with a saved test replay shown by its Open replay, the service's playback as the agent's open held at its debugger replacement for ever, the fake clock, the reader's openLearningReplay; no_claim=the real half minute (the faked clock passes it), the held debugger start (a real start is slower) and the agent's MCP transport (the service's playback handler is called directly)
test(
  "the learner's Open replay while a test replay stands and an agent's load never gets past its debugger start waits for it once and ends without an error or a notice",
  { timeout: 60_000 },
  async (context) => {
    // Arrange: a test replay is shown by its Open replay, the chat is in front, and an agent's open of the saved recording waits at its debugger replacement for ever.
    const harness = await recordedReaderHarness(true, true)
    let releaseLoad = (): void => {}
    try {
      await openByOpenReplay(harness)
      harness.focusChatInSecondarySideBar()
      const load = holdNextRecordingLoad(harness)
      releaseLoad = load.release
      sendAgentOpen(harness)
      // The wait runs on the real clock, before the clock is faked.
      await load.hasEntered
      enableFakeClock(context)

      // Act: the library's Open replay finds the load starting; the faked clock passes until the command ends.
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

      // Assert: the command ended within one wait (33 s and one 50 ms step of the faked clock), quietly, with the load still starting.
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
      releaseLoad()
      await harness.close()
    }
  },
)

// Value: protects=the learner's Open replay while an agent's FIRST load of the same recording is still starting (no recording is the reader's active one yet): the load fails (the debugger did not start), and the open that was answered with nothing queued loads the recording again as the learner's own open, so the replay shows and no failure is told; fails_when=the learner's open registers no retry for a load that is not the reader's active recording yet (sourceReturnOfEntry answers nothing before the first load ends), so the agent's failure ends the learner's open with a failed replay and "Codebook could not open the learning replay"; why_new=Cycle 0161 fifth final-range CodeRabbit CLI pass (Q9: the retry of an Open replay that found a move loading was registered only for a recording that is active already); seam=recordedReaderHarness (VS Code), the service's playback as the agent's open held at its debugger replacement and then failing once, the reader's openLearningReplay, the controller's own settle; no_claim=the real debugger start (the harness throws from its replacement step), the agent's MCP transport (the service's playback handler is called directly) and a failure that repeats at every load (the retry is one attempt)
test("the learner's Open replay while an agent's first load of the recording is starting loads the recording again for the learner after that load fails", async () => {
  // Arrange: the Study workspace is open with no recording shown, and an agent's open of the saved recording waits at its debugger replacement and will fail there once.
  const harness = await recordedReaderHarness(true, true)
  let releaseLoad = (): void => {}
  try {
    await harness.reader.open()
    const load = holdNextRecordingLoad(
      harness,
      new Error('The historical debugger did not start.'),
    )
    releaseLoad = load.release
    sendAgentOpen(harness)
    await waitUntil(
      () => harness.controller.state().readiness === 'loading',
      "the agent's open to start loading the recording",
      STEP_REACHED_TIMEOUT_MS,
    )
    await load.hasEntered
    const learnerOpenSent = whenNextOpenCommandIsSent(harness)

    // Act: the library's Open replay finds the first load starting and queues nothing; then the load fails.
    const opening = harness.reader.openLearningReplay(harness.studyId)
    // The opening's rejection is observed from its start, so a failure before the open command is sent fails the wait below instead of surfacing later; `await opening` rethrows it.
    opening.catch(() => undefined)
    await learnerOpenSent
    load.release()
    await opening
    await harness.controller.settle()

    // Assert: the recording loaded again for the learner and no failure was told.
    assert.deepEqual(
      {
        readiness: harness.controller.state().readiness,
        reason: harness.controller.state().reason,
        notices: harness.errorMessages,
        errors: [...harness.reader.inspect().view!.errors],
      },
      { readiness: 'ready', reason: undefined, notices: [], errors: [] },
    )
  } finally {
    releaseLoad()
    await harness.close()
  }
})
