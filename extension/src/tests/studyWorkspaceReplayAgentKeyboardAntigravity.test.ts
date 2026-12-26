import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LEARNING_SUMMARY_WITHOUT_REPLAY_MESSAGE } from '../constants'
import { EvidenceIntegrityError, StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { recordedReaderHarness } from './studyWorkspaceHarness'

/** What the reader tells first when an agent's replay open places the Application pane in a new editor group; it has no button. */
const APPLICATION_GROUP_NOTICE = {
  message:
    'Codebook opened its Application pane in a new editor group. If you were typing in a file or another editor tab, that group has the keyboard now: click there to type again. If you were typing in the chat, the terminal or another view, the keyboard is still there.',
  items: [],
}

/** What an Antigravity learner is told, with its one button, when an agent's replay open leaves the Learning summary behind the Agent panel. It names no shortcut key and claims nothing about the keyboard: only that "the Agent panel, or whatever you are using" keeps its place. */
const ANTIGRAVITY_SUMMARY_BEHIND_AGENT_PANEL_NOTICE = {
  message:
    "Codebook showed the replay an agent asked for and left its controls in the background, so the Agent panel, or whatever you are using, keeps its place. To play it, press Show Learning Summary on this notice (on later agent opens, run Codebook: Show Learning Summary), or open the codebook tab of the bottom panel (View: Toggle Panel Visibility shows the panel). To go back to the Agent panel after that, use Antigravity's Agent toggle in the title bar; the replay stays where it was.",
  items: ['Show Learning Summary'],
}

/** What a Devin Desktop learner is told, with its one button, when an agent's replay open leaves the Learning summary behind Devin Local. */
const DEVIN_SUMMARY_BEHIND_DEVIN_LOCAL_NOTICE = {
  message:
    'Codebook showed the replay an agent asked for and left its controls in the background, so Devin Local, or whatever you are using, keeps its place. To play it, press Show Learning Summary on this notice (on later agent opens, run Codebook: Show Learning Summary), or open the codebook tab of the bottom panel (View: Toggle Panel Visibility shows the panel). To go back to Devin Local after that, use Toggle Agent Sidebar in the title bar; the replay stays where it was.',
  items: ['Show Learning Summary'],
}

/** What a VS Code learner is told when an agent's replay open leaves the Learning summary behind the chat; it names no place of the summary, which a fresh profile has behind its Activity Bar icon. */
const SUMMARY_BEHIND_CHAT_NOTICE = {
  message:
    'Codebook showed the replay an agent asked for without bringing its controls to the front, so a chat or a terminal there keeps its place and your keyboard. To play it, press Show Learning Summary on this notice (on later agent opens, run Codebook: Show Learning Summary), or open the codebook tab of the bottom panel (View: Toggle Panel Visibility shows the panel).',
  items: ['Show Learning Summary'],
}

/** The one button of the notice in every editor. */
const SHOW_LEARNING_SUMMARY_BUTTON = 'Show Learning Summary'

/** The id the button's press runs: the learner's own Show Learning Summary command. */
const SHOW_LEARNING_SUMMARY_COMMAND_ID = 'codebook.showLearningSummary'

/** How long an absence check watches for a step that must not run; a step that runs shows within the first poll or two. */
const NOTHING_HAPPENS_WATCH_MS = 200

type RecordedHarness = Awaited<ReturnType<typeof recordedReaderHarness>>

/**
 * Proves a condition stays false for a bounded real time, polling it.
 * @param condition - What must not become true.
 * @param description - What is watched, named when it does become true.
 * @example await staysFalse(() => harness.summary.visible, 'the summary to come to the front')
 */
async function staysFalse(
  condition: () => boolean,
  description: string,
): Promise<void> {
  await assert.rejects(
    waitUntil(condition, description, NOTHING_HAPPENS_WATCH_MS),
    /Timed out waiting for/,
  )
}

/**
 * Sends the agent's `codebook_playback` open of the harness's saved recording, as the agent server's tool handler does, and waits for the controller to settle.
 * @param harness - The recorded harness whose recording the agent opens.
 * @example await agentOpensRecording(harness)
 */
async function agentOpensRecording(harness: RecordedHarness): Promise<void> {
  harness.service.playback({
    instanceId: harness.service.instanceId,
    studyId: harness.studyId,
    action: 'open',
    expectedRevision: harness.controller.state().revision,
  })
  await harness.controller.settle()
}

// Value: protects=the Antigravity learner's route to the replay an agent opened: with the Agent panel in front of the secondary side bar, Antigravity's side bar head shows only the conversation's controls (Antigravity IDE 2.10.0, Cycle 0165 E2), so the notice must not send the learner to a Learning summary click that does not exist, and it carries the one button that does; fails_when=an agent's replay open in Antigravity tells the VS Code sentence ("click Learning summary at the top of the secondary side bar") with no button, so the learner is sent to a click that is not there; why_new=Cycle 0165 Task 5.1 (Failure 2 of the E2 native check); seam=recordedReaderHarness, useHostAppName('Antigravity IDE') with useHostUriScheme('antigravity-ide'), the reader's close, useNativeLayout, focusMutableDraft, focusChatInSecondarySideBar (the Agent panel stands in the secondary side bar), the service's playback (the codebook_playback handler), viewFocusCommands, keyboardInView and the information messages with their buttons; no_claim=what a real Antigravity window shows (the Agent panel is the VS Code chat's stand-in here) or that the button's label fits the notification's width
test('an agent’s replay open in Antigravity while the Agent panel has the keyboard tells where the replay controls wait and offers Show Learning Summary', async () => {
  // Arrange: a saved recording, the reader closed; the learner's actions.ts is the active editor of the first group, and the learner typed the request into the Agent panel in the secondary side bar.
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Antigravity IDE')
    harness.useHostUriScheme('antigravity-ide')
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    const viewFocusBefore = harness.viewFocusCommands.length

    // Act
    await agentOpensRecording(harness)

    // Assert: nothing was brought to the front, the Agent panel keeps the keyboard, and the second notice is Antigravity's sentence with its one button.
    assert.deepEqual(harness.viewFocusCommands.slice(viewFocusBefore), [])
    assert.equal(harness.keyboardInView(), true)
    assert.deepEqual(harness.informationMessages, [
      APPLICATION_GROUP_NOTICE,
      ANTIGRAVITY_SUMMARY_BEHIND_AGENT_PANEL_NOTICE,
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=the Agent panel's place and keyboard for an Antigravity learner who dismisses the notice of an agent's replay open: dismissing runs nothing, so the Learning summary stays behind the Agent panel; fails_when=the notice's step runs for a dismissed notice (the reader brings the summary to the front for any answer, or for a timed-out notice), which hides the Agent panel and drops the keyboard the notice promised to keep; why_new=Cycle 0165 Task 5.1; seam=as the test above, with the notice dismissed and the extension's own Show Learning Summary command watched for 200 ms (staysFalse); no_claim=that the notice was shown long enough to be read; this test pins behavior the baseline already has (no focus command for a dismissed notice) and is shown red with a mutant that runs the step for every answer
test('dismissing the notice of an agent’s replay open in Antigravity leaves the Learning summary behind the Agent panel and the keyboard in it', async () => {
  // Arrange: as above; the learner answers no notice, so the harness dismisses each one.
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Antigravity IDE')
    harness.useHostUriScheme('antigravity-ide')
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    const viewFocusBefore = harness.viewFocusCommands.length
    let isNoticeAnswered = false
    harness.answerInformationMessages(async (buttons) => {
      if (buttons.includes(SHOW_LEARNING_SUMMARY_BUTTON))
        isNoticeAnswered = true
      return undefined
    })

    // Act
    await agentOpensRecording(harness)
    await waitUntil(
      () => isNoticeAnswered,
      'the notice with its button to be dismissed',
      5_000,
    )
    // The step of a pressed button runs right after its answer; a step run for a dismissed notice would show within the watch.
    await staysFalse(
      () =>
        harness.settledExtensionCommands.includes(
          SHOW_LEARNING_SUMMARY_COMMAND_ID,
        ),
      'a step to run for the dismissed notice',
    )

    // Assert
    assert.deepEqual(harness.viewFocusCommands.slice(viewFocusBefore), [])
    assert.equal(harness.summary.visible, false)
    assert.equal(harness.keyboardInView(), true)
  } finally {
    await harness.close()
  }
})

// Value: protects=the Antigravity learner's way to the replay's controls: pressing Show Learning Summary on the notice brings the Learning summary to the front where it stands, with the editor's own focus command, through the learner's own Show Learning Summary command, as the learner's own Show Learning Summary does, so the replay can be played; fails_when=the button runs nothing, or brings the summary forward with the focus kept (the entry's agent rules), so the learner's press leaves the summary behind the Agent panel; why_new=Cycle 0165 Task 5.1; seam=as the first test, with the harness answering the notice's button as pressed, then waiting for the summary view to show; no_claim=what Antigravity's own view focus command does (the harness shows the view and takes the keyboard from the chat as VS Code does) and that the Agent panel comes back with the Agent toggle
test('pressing Show Learning Summary on the notice of an agent’s replay open in Antigravity brings the Learning summary to the front', async () => {
  // Arrange: as the first test, and the learner presses the notice's button.
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Antigravity IDE')
    harness.useHostUriScheme('antigravity-ide')
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    const viewFocusBefore = harness.viewFocusCommands.length
    harness.answerInformationMessages(async (buttons) =>
      buttons.includes(SHOW_LEARNING_SUMMARY_BUTTON)
        ? SHOW_LEARNING_SUMMARY_BUTTON
        : undefined,
    )

    // Act
    await agentOpensRecording(harness)
    await waitUntil(
      () => harness.summary.visible,
      'the Learning summary to come to the front after the press',
      5_000,
    )

    // Assert: the learner's own focus call, with the focus taken, ran once.
    assert.deepEqual(harness.viewFocusCommands.slice(viewFocusBefore), [
      { command: 'codebook.learningSummary.focus', preserveFocus: false },
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner who presses Show Learning Summary after the replay was closed: the press ends quietly, with nothing thrown, nothing of the closed replay brought to the front, no error notification and no refusal line on the reader; fails_when=the press runs the summary's focus command for a closed reader (the closed replay's placeholder comes to the front), or tells the command's refusal ("Open a replay from the Learning Library before showing its summary.") as an error notification or as a line of the reader's errors; why_new=Cycle 0165 Task 5.1 (a notification outlives the replay it names); seam=as the third test, with the answer held until the reader's close ended, the end of the press awaited with waitUntil on settledExtensionCommands and the reader's errors read; no_claim=a press while the replay is replaced by another (the test below)
test('pressing Show Learning Summary after the replay was closed shows nothing and throws nothing', async () => {
  // Arrange: as the third test, but the learner presses the button only after the Study workspace was closed.
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Antigravity IDE')
    harness.useHostUriScheme('antigravity-ide')
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    let releasePress = (): void => {}
    const pressHeld = new Promise<void>((resolve) => {
      releasePress = resolve
    })
    harness.answerInformationMessages(async (buttons) => {
      if (!buttons.includes(SHOW_LEARNING_SUMMARY_BUTTON)) return undefined
      await pressHeld
      return SHOW_LEARNING_SUMMARY_BUTTON
    })
    await agentOpensRecording(harness)
    const viewFocusBefore = harness.viewFocusCommands.length

    // Act: the replay is closed while the notice stands, then the learner presses its button, and the press runs to its end.
    await harness.reader.close()
    releasePress()
    await waitUntil(
      () =>
        harness.settledExtensionCommands.includes(
          SHOW_LEARNING_SUMMARY_COMMAND_ID,
        ),
      'the press to end',
      5_000,
    )

    // Assert: nothing opened, no error notification and no refusal line on the reader.
    assert.deepEqual(harness.viewFocusCommands.slice(viewFocusBefore), [])
    assert.equal(harness.summary.visible, false)
    assert.deepEqual(harness.errorMessages, [])
    assert.deepEqual([...harness.reader['errors'].keys()], [])
  } finally {
    await harness.close()
  }
})

// Value: protects=the Antigravity learner whose notice was told by a reader the extension replaced since (a change of the workspace's folders): the press reaches the reader the extension holds when it is pressed, so the replay that reader shows comes to the front; fails_when=the button is bound to the reader that told the notice (a disposed reader answers a press with nothing), so the press leaves the summary behind the Agent panel and says nothing; why_new=Cycle 0165 review round (OCR 1 Low 1: the told-once mark outlives the reader, the button's step did not); seam=as the third test, with the first reader disposed after the notice was told, harness.createReader (the replacement the extension makes) attached to the service and opening the recording, hideSummary (the Agent panel in front again), the press held until then, and the extension's Show Learning Summary command routed to the current reader; no_claim=what the extension's reader replacement does besides making the new reader (it is made by hand here) and a press while the replacement shows no replay (the test above)
test('pressing Show Learning Summary on a notice told before the reader was replaced brings the replacement’s Learning summary to the front', async () => {
  // Arrange: an agent's open tells the notice while the first reader shows the replay; the press is held.
  const harness = await recordedReaderHarness(true, true)
  let replacement: ReturnType<typeof harness.createReader> | undefined
  try {
    harness.useHostAppName('Antigravity IDE')
    harness.useHostUriScheme('antigravity-ide')
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    let releasePress = (): void => {}
    const pressHeld = new Promise<void>((resolve) => {
      releasePress = resolve
    })
    harness.answerInformationMessages(async (buttons) => {
      if (!buttons.includes(SHOW_LEARNING_SUMMARY_BUTTON)) return undefined
      await pressHeld
      return SHOW_LEARNING_SUMMARY_BUTTON
    })
    await agentOpensRecording(harness)

    // Act: the extension replaces the reader, the replacement shows the replay again, the Agent panel is in front once more, and the learner presses the first notice's button.
    await harness.reader.dispose()
    replacement = harness.createReader()
    await replacement.attach(harness.service)
    await replacement.openRecording(harness.studyId)
    // The learner's own open brings the summary to the front in a step after openRecording returns; the replacement shows its replay once it did.
    await waitUntil(
      () => harness.summary.visible,
      'the replacement to show its Learning summary',
      5_000,
    )
    harness.hideSummary()
    const viewFocusBefore = harness.viewFocusCommands.length
    releasePress()
    await waitUntil(
      () => harness.summary.visible,
      'the replacement’s Learning summary to come to the front after the press',
      5_000,
    )

    // Assert: the learner's own focus call ran once, in the replacement.
    assert.deepEqual(harness.viewFocusCommands.slice(viewFocusBefore), [
      { command: 'codebook.learningSummary.focus', preserveFocus: false },
    ])
  } finally {
    await replacement?.dispose()
    await harness.close()
  }
})

// Value: protects=the Antigravity learner whose press cannot show the summary (the window has no focus): the failure is told as an error notification, as the editor tells a command that failed, and the notice's step leaves no unhandled rejection; fails_when=the press's failure is swallowed or left unhandled, so the learner presses the button and nothing tells why nothing happened; why_new=Cycle 0165 review round (OCR 1 Low 2: the helper's chain had no rejection handler); seam=as the third test, with the answer held until the window lost the focus, the error messages and the end of the press awaited with waitUntil; no_claim=what Antigravity shows for the error notification
test('pressing Show Learning Summary while the window has no focus tells the failure in an error notification', async () => {
  // Arrange: as the third test, with the press held.
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Antigravity IDE')
    harness.useHostUriScheme('antigravity-ide')
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    let releasePress = (): void => {}
    const pressHeld = new Promise<void>((resolve) => {
      releasePress = resolve
    })
    harness.answerInformationMessages(async (buttons) => {
      if (!buttons.includes(SHOW_LEARNING_SUMMARY_BUTTON)) return undefined
      await pressHeld
      return SHOW_LEARNING_SUMMARY_BUTTON
    })
    await agentOpensRecording(harness)

    // Act: the window loses the focus, then the learner presses the button.
    harness.changeWindowFocus(false)
    releasePress()
    await waitUntil(
      () => harness.errorMessages.length > 0,
      'the failed press to be told',
      5_000,
    )

    // Assert
    assert.deepEqual(harness.errorMessages, [
      'Focus the Codebook work window before reading the learning summary.',
    ])
    assert.equal(harness.summary.visible, false)
  } finally {
    harness.changeWindowFocus(true)
    await harness.close()
  }
})

// Value: protects=the Antigravity learner whose press reaches an editor that does not know the Show Learning Summary command (the extension lost it, or did not activate): the editor's refusal is told as an error notification and the summary stays behind the Agent panel, so the press never ends in silence; fails_when=the step reads a rejection that carries no StudyError `cause` as "nothing to show" (the check's polarity flips for an error without a cause, or any failure but a StudyError is swallowed), so the learner presses the button and nothing tells why nothing happened; why_new=the two tests above reject with a StudyError cause (EVIDENCE_UNAVAILABLE and PRESENTATION_UNAVAILABLE), so no test reached the check with an error that has no cause at all; seam=none; no_claim=the editor's real wording of an unknown command or an extension that really failed to activate (set up as the third test; harness.removeHostCommands('codebook.showLearningSummary') makes the fake editor refuse the command in the fake's own words)
test('pressing Show Learning Summary when the editor does not know the command tells the failure in an error notification', async () => {
  // Arrange: as the third test, with the editor not registering the learner's Show Learning Summary command.
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Antigravity IDE')
    harness.useHostUriScheme('antigravity-ide')
    harness.removeHostCommands(SHOW_LEARNING_SUMMARY_COMMAND_ID)
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    harness.answerInformationMessages(async (buttons) =>
      buttons.includes(SHOW_LEARNING_SUMMARY_BUTTON)
        ? SHOW_LEARNING_SUMMARY_BUTTON
        : undefined,
    )
    const viewFocusBefore = harness.viewFocusCommands.length

    // Act: the agent opens the replay, and the learner presses the button at once.
    await agentOpensRecording(harness)
    await waitUntil(
      () => harness.errorMessages.length > 0,
      'the refused press to be told',
      5_000,
    )

    // Assert
    assert.deepEqual(harness.errorMessages, [
      "command 'codebook.showLearningSummary' not found",
    ])
    assert.deepEqual(harness.viewFocusCommands.slice(viewFocusBefore), [])
    assert.equal(harness.summary.visible, false)
  } finally {
    await harness.close()
  }
})

// Value: protects=the extension host of an Antigravity learner whose press fails while the editor also refuses the error notification that would tell it: the press ends there, and no unhandled rejection reaches the process; fails_when=the rejection of the error notice itself is left without a handler (the press's rejection handler discards the promise of its own notice), so a second failure of the editor's notifications turns a failed press into an unhandled rejection of the extension; why_new=Cycle 0165 ship review pass 1 (Codex outside voice 2: a probe that rejected both the command and the notification failed on the second rejection); seam=as the test above (harness.removeHostCommands makes the press fail), harness.answerErrorDialogs makes the fake editor's error notification reject, and a process unhandledRejection listener is watched for 200 ms after the notice was asked for (staysFalse); no_claim=what a real editor does when it cannot show a notification, or that the learner learns of the failure (no channel is left to tell it)
test('a press whose failure the editor cannot show as an error notification leaves no unhandled rejection', async () => {
  // Arrange: as the test above, and the editor's error notification rejects too.
  const harness = await recordedReaderHarness(true, true)
  const unhandledRejections: unknown[] = []
  const noteUnhandledRejection = (reason: unknown): void => {
    unhandledRejections.push(reason)
  }
  process.on('unhandledRejection', noteUnhandledRejection)
  try {
    harness.useHostAppName('Antigravity IDE')
    harness.useHostUriScheme('antigravity-ide')
    harness.removeHostCommands(SHOW_LEARNING_SUMMARY_COMMAND_ID)
    harness.answerErrorDialogs(async () => {
      throw new Error('The editor could not show the notification.')
    })
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    harness.answerInformationMessages(async (buttons) =>
      buttons.includes(SHOW_LEARNING_SUMMARY_BUTTON)
        ? SHOW_LEARNING_SUMMARY_BUTTON
        : undefined,
    )

    // Act: the agent opens the replay, the learner presses the button at once, and the editor refuses the error notice of the refused press.
    await agentOpensRecording(harness)
    await waitUntil(
      () => harness.errorMessages.length > 0,
      'the refused press to be asked for as an error notice',
      5_000,
    )
    // A rejection left without a handler reaches the process right after the turn that rejected it.
    await staysFalse(
      () => unhandledRejections.length > 0,
      'an unhandled rejection of the refused error notice',
    )

    // Assert
    assert.deepEqual(harness.errorMessages, [
      "command 'codebook.showLearningSummary' not found",
    ])
    assert.deepEqual(unhandledRejections, [])
  } finally {
    process.off('unhandledRejection', noteUnhandledRejection)
    await harness.close()
  }
})

// Value: protects=the Antigravity learner whose press meets a failure that shares the no-replay refusal's code: a replay whose evidence fails its integrity check (an EvidenceIntegrityError: code EVIDENCE_UNAVAILABLE with a sentence of its own) is told as an error notification, because only the refusal of a window with no replay shown, its code and its sentence together, ends the press quietly; fails_when=the press reads every EVIDENCE_UNAVAILABLE cause as "nothing to show" (the code alone, or the class StudyError, decides), so a broken replay's failure is swallowed and the learner presses the button and nothing tells why; why_new=Cycle 0165 ship review pass 1 (Codex structured note 3, and the native adversarial note that the check read the class where its comment said shape); seam=as the third test, with the press held until the reader's showLearningSummary was replaced (context.mock.method) by one that rejects with an EvidenceIntegrityError; no_claim=which real step of showLearningSummary fails an integrity check (the stand-in throws it), what Antigravity shows for the error notification
test('pressing Show Learning Summary when the summary fails its evidence integrity check tells the failure in an error notification', async (context) => {
  // Arrange: as the third test, with the press held until the reader's summary fails its evidence check.
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Antigravity IDE')
    harness.useHostUriScheme('antigravity-ide')
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    let releasePress = (): void => {}
    const pressHeld = new Promise<void>((resolve) => {
      releasePress = resolve
    })
    harness.answerInformationMessages(async (buttons) => {
      if (!buttons.includes(SHOW_LEARNING_SUMMARY_BUTTON)) return undefined
      await pressHeld
      return SHOW_LEARNING_SUMMARY_BUTTON
    })
    await agentOpensRecording(harness)
    context.mock.method(harness.reader, 'showLearningSummary', async () => {
      throw new EvidenceIntegrityError(
        'Captured image no longer matches its sealed hash.',
      )
    })

    // Act: the learner presses the button.
    releasePress()
    await waitUntil(
      () => harness.errorMessages.length > 0,
      'the failed press to be told',
      5_000,
    )

    // Assert
    assert.deepEqual(harness.errorMessages, [
      'Captured image no longer matches its sealed hash.',
    ])
    assert.equal(harness.summary.visible, false)
  } finally {
    await harness.close()
  }
})

// Value: protects=the Antigravity learner whose press meets a failure that carries the no-replay refusal's sentence under another code: it is told as an error notification, because only that sentence under the code EVIDENCE_UNAVAILABLE ends the press quietly; fails_when=the press reads the sentence alone as "nothing to show" (the code is not checked), so a failure of another kind with that sentence is swallowed and the learner presses the button and nothing tells why; why_new=Cycle 0165 ship review pass 3 (Codex structured note: the quiet press was pinned from one side only); seam=as the test above, with the reader's showLearningSummary replaced (context.mock.method) by one that rejects with a StudyError of code PRESENTATION_UNAVAILABLE and the no-replay sentence; pins unchanged behavior: shown red with a mutant whose check reads the sentence alone; no_claim=which real step of showLearningSummary fails that way (the stand-in throws it), what Antigravity shows for the error notification
test('pressing Show Learning Summary when the summary fails with the no-replay sentence under another code tells the failure in an error notification', async (context) => {
  // Arrange: as the test above, with the press held until the reader's summary fails with the no-replay sentence under another code.
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Antigravity IDE')
    harness.useHostUriScheme('antigravity-ide')
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    let releasePress = (): void => {}
    const pressHeld = new Promise<void>((resolve) => {
      releasePress = resolve
    })
    harness.answerInformationMessages(async (buttons) => {
      if (!buttons.includes(SHOW_LEARNING_SUMMARY_BUTTON)) return undefined
      await pressHeld
      return SHOW_LEARNING_SUMMARY_BUTTON
    })
    await agentOpensRecording(harness)
    context.mock.method(harness.reader, 'showLearningSummary', async () => {
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        LEARNING_SUMMARY_WITHOUT_REPLAY_MESSAGE,
      )
    })

    // Act: the learner presses the button.
    releasePress()
    await waitUntil(
      () => harness.errorMessages.length > 0,
      'the failed press to be told',
      5_000,
    )

    // Assert
    assert.deepEqual(harness.errorMessages, [
      'Open a replay from the Learning Library before showing its summary.',
    ])
    assert.equal(harness.summary.visible, false)
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner whose press meets the no-replay refusal as a plain object (as an error of another realm is no Error of this one): its code EVIDENCE_UNAVAILABLE and its sentence together end the press quietly, read by shape; fails_when=the check reads the class of the cause (StudyError or Error) instead of its shape, so the refusal of a window with no replay shown is told as an error notification; why_new=Cycle 0165 ship review pass 3 (Codex structured note: pin the shape-based match); seam=as the test above, with the reader's showLearningSummary replaced by one that throws a plain object holding the code and the sentence, the end of the press awaited with waitUntil on settledExtensionCommands and the error notifications watched for 200 ms (staysFalse); pins unchanged behavior: shown red with a mutant whose check needs the cause to be an Error; no_claim=how a real error of another realm reaches the command
test('pressing Show Learning Summary when the refusal arrives as a plain object with the no-replay code and sentence ends quietly', async (context) => {
  // Arrange: as the test above, with the press held until the reader's summary throws a plain object with the no-replay code and sentence.
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Antigravity IDE')
    harness.useHostUriScheme('antigravity-ide')
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    let releasePress = (): void => {}
    const pressHeld = new Promise<void>((resolve) => {
      releasePress = resolve
    })
    harness.answerInformationMessages(async (buttons) => {
      if (!buttons.includes(SHOW_LEARNING_SUMMARY_BUTTON)) return undefined
      await pressHeld
      return SHOW_LEARNING_SUMMARY_BUTTON
    })
    await agentOpensRecording(harness)
    context.mock.method(harness.reader, 'showLearningSummary', async () => {
      throw {
        code: 'EVIDENCE_UNAVAILABLE',
        message: LEARNING_SUMMARY_WITHOUT_REPLAY_MESSAGE,
      }
    })

    // Act: the learner presses the button, and the press runs to its end.
    releasePress()
    await waitUntil(
      () =>
        harness.settledExtensionCommands.includes(
          SHOW_LEARNING_SUMMARY_COMMAND_ID,
        ),
      'the press to end',
      5_000,
    )
    await staysFalse(
      () => harness.errorMessages.length > 0,
      'an error notification of the quiet press',
    )

    // Assert
    assert.deepEqual(harness.errorMessages, [])
    assert.equal(harness.summary.visible, false)
  } finally {
    await harness.close()
  }
})

// Value: protects=the quiet of an Antigravity learner who already read the notice: it is told once in an editor session, so a second agent open of a replay tells neither the sentence nor the button again; fails_when=the button's notice keeps no mark of its own (the told-once registry is skipped for a notice with a button), so every agent open of a replay shows it again; why_new=Cycle 0165 Task 5.1; seam=as the first test, the reader closed and the Agent panel brought back between two agent opens (hideSummary, focusChatInSecondarySideBar); no_claim=the mark's life across a window reload (the registry lives as long as the extension host)
test('a second agent replay open in the same Antigravity session does not show the notice again', async () => {
  // Arrange: an agent opened the replay once and the notice was shown; the learner closed it and brought the Agent panel back.
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Antigravity IDE')
    harness.useHostUriScheme('antigravity-ide')
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    await agentOpensRecording(harness)
    await harness.reader.close()
    harness.hideSummary()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    const messagesBefore = harness.informationMessages.length

    // Act
    await agentOpensRecording(harness)

    // Assert: the second open left the summary behind the Agent panel and told no notice at all (the Application group's and the summary's were told once already).
    assert.equal(harness.summary.visible, false)
    assert.deepEqual(harness.informationMessages.slice(messagesBefore), [])
    assert.deepEqual(
      harness.informationMessages.filter((notice) =>
        notice.items.includes(SHOW_LEARNING_SUMMARY_BUTTON),
      ),
      [ANTIGRAVITY_SUMMARY_BEHIND_AGENT_PANEL_NOTICE],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the VS Code learner's way to the replay an agent opened: in a fresh profile the summary still stands at the bottom, so the side bar's head has no Learning summary to click and the button is the way; fails_when=VS Code is given no button, or a sentence of Antigravity or Devin Desktop; why_new=Cycle 0165 Task 5.1, Issue 498; seam=recordedReaderHarness, useHostAppName and useHostUriScheme for the editor, the reader's close, useNativeLayout, focusChatInSecondarySideBar, the service's playback and the information messages with their buttons; no_claim=the sentence's wording, which studyWorkspaceReplayAgentKeyboard.test.ts pins
test('an agent’s replay open in VS Code while the chat has the keyboard has a sentence of its own and offers Show Learning Summary', async () => {
  // Arrange: as the first test, in VS Code.
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Visual Studio Code')
    harness.useHostUriScheme('vscode')
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()

    // Act
    await agentOpensRecording(harness)

    // Assert
    assert.deepEqual(harness.informationMessages, [
      APPLICATION_GROUP_NOTICE,
      SUMMARY_BEHIND_CHAT_NOTICE,
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=the Devin Desktop learner's route to the replay an agent opened: with Devin Local in front, the head of Devin's side bar shows only its conversations (Devin Desktop 3.17.21, Issue 473), so the notice names no Learning summary click there, and its button brings the summary to the front; fails_when=Devin Desktop is told the VS Code sentence ("click Learning summary at the top of the secondary side bar") with no button, or the button runs nothing; why_new=Issue 473 item 1; seam=as the first and the third test, under Devin's application name and URI scheme; no_claim=what Devin's Toggle Agent Sidebar brings back (a native check)
test('an agent’s replay open in Devin Desktop offers Show Learning Summary, and pressing it brings the Learning summary to the front', async () => {
  // Arrange: as the first test, in Devin Desktop, and the learner presses the notice's button.
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Devin')
    harness.useHostUriScheme('devin')
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    const viewFocusBefore = harness.viewFocusCommands.length
    harness.answerInformationMessages(async (buttons) =>
      buttons.includes(SHOW_LEARNING_SUMMARY_BUTTON)
        ? SHOW_LEARNING_SUMMARY_BUTTON
        : undefined,
    )

    // Act
    await agentOpensRecording(harness)
    await waitUntil(
      () => harness.summary.visible,
      'the Learning summary to come to the front after the press',
      5_000,
    )

    // Assert: Devin's sentence with its one button, and the learner's own focus call, with the focus taken, once.
    assert.deepEqual(harness.informationMessages, [
      APPLICATION_GROUP_NOTICE,
      DEVIN_SUMMARY_BEHIND_DEVIN_LOCAL_NOTICE,
    ])
    assert.deepEqual(harness.viewFocusCommands.slice(viewFocusBefore), [
      { command: 'codebook.learningSummary.focus', preserveFocus: false },
    ])
  } finally {
    await harness.close()
  }
})
