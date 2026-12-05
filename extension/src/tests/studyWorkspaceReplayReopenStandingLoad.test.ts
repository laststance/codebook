import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { readerSeams, recordedReaderHarness } from './studyWorkspaceHarness'
import { openByOpenReplay } from './utils/testReplayCompositionHarness'

type RecordedHarness = Awaited<ReturnType<typeof recordedReaderHarness>>

/** How long a test waits for a step it has set up and expects within milliseconds (the controller's answer to an open command, the load's arrival at its hold); a longer wait only delays the failure of a step that never comes. */
const STEP_REACHED_TIMEOUT_MS = 5_000

/**
 * Holds the next recording load of the reader at its debugger replacement, the step that runs before the load makes the recording the reader's active one, so a test ends that load by its own choice.
 * @param harness - The recorded reader harness.
 * @returns `hasEntered` settles once the load reached the hold; `release` lets the load go on.
 * @example const load = holdNextRecordingLoad(harness); sendAgentOpen(harness); await load.hasEntered; load.release()
 */
function holdNextRecordingLoad(harness: RecordedHarness) {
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
