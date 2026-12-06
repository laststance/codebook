import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { recordedReaderHarness } from './studyWorkspaceHarness'

/** What the reader tells first when an agent's replay open places the Application pane in a new editor group; it has no button. */
const APPLICATION_GROUP_NOTICE = {
  message:
    'Codebook opened its Application pane in a new editor group. If you were typing in a file or another editor tab, that group has the keyboard now: click there to type again. If you were typing in the chat, the terminal or another view, the keyboard is still there.',
  items: [],
}

/** What an Antigravity learner is told, with its one button, when an agent's replay open leaves the Learning summary behind the Agent panel. It names no shortcut key. */
const ANTIGRAVITY_SUMMARY_BEHIND_AGENT_PANEL_NOTICE = {
  message:
    "Codebook showed the replay an agent asked for without bringing its controls to the front, so the Agent panel keeps its place and your keyboard. To play it, press Show Learning Summary on this notice, or open the codebook tab of the bottom panel (View: Toggle Panel Visibility shows the panel). Antigravity's Agent toggle in the title bar brings the Agent panel back, and the replay keeps its moment.",
  items: ['Show Learning Summary'],
}

/** What a VS Code or Devin Desktop learner is told, with no button, when an agent's replay open leaves the Learning summary behind the chat. */
const SUMMARY_BEHIND_CHAT_NOTICE = {
  message:
    'Codebook showed the replay an agent asked for without bringing its controls to the front, so a chat or a terminal there keeps its place and your keyboard. To play it, click Learning summary at the top of the secondary side bar (View: Toggle Secondary Side Bar Visibility shows the bar) or the codebook tab of the bottom panel (View: Toggle Panel Visibility shows the panel).',
  items: [],
}

/** The one button of the Antigravity notice. */
const SHOW_LEARNING_SUMMARY_BUTTON = 'Show Learning Summary'

type RecordedHarness = Awaited<ReturnType<typeof recordedReaderHarness>>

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

// Value: protects=the Agent panel's place and keyboard for an Antigravity learner who dismisses the notice of an agent's replay open: dismissing runs nothing, so the Learning summary stays behind the Agent panel; fails_when=the notice's step runs for a dismissed notice (the reader brings the summary to the front for any answer, or for a timed-out notice), which hides the Agent panel and drops the keyboard the notice promised to keep; why_new=Cycle 0165 Task 5.1; seam=as the test above, with the harness's default answer (dismissed); no_claim=that the notice was shown long enough to be read; this test pins behavior the baseline already has (no focus command for a dismissed notice) and is shown red with a mutant that runs the step for every answer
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
    // The step of a pressed button would run in the turn after its answer; one turn lets a wrongly run step show.
    await new Promise<void>((resolve) => setImmediate(resolve))

    // Assert
    assert.deepEqual(harness.viewFocusCommands.slice(viewFocusBefore), [])
    assert.equal(harness.summary.visible, false)
    assert.equal(harness.keyboardInView(), true)
  } finally {
    await harness.close()
  }
})

// Value: protects=the Antigravity learner's way to the replay's controls: pressing Show Learning Summary on the notice brings the Learning summary to the front of the secondary side bar with the editor's own focus command, as the learner's own Show Learning Summary does, so the replay can be played; fails_when=the button runs nothing, or brings the summary forward with the focus kept (the entry's agent rules), so the learner's press leaves the summary behind the Agent panel; why_new=Cycle 0165 Task 5.1; seam=as the first test, with the harness answering the notice's button as pressed, then waiting for the summary view to show; no_claim=what Antigravity's own view focus command does (the harness shows the view and takes the keyboard from the chat as VS Code does) and that the Agent panel comes back with the Agent toggle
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

// Value: protects=the learner who presses Show Learning Summary after the replay was closed: the press ends quietly, with nothing thrown and nothing of the closed replay brought to the front; fails_when=the press runs the summary's focus command for a closed reader (the closed replay's placeholder comes to the front), or the press rejects (an unhandled rejection of the notice's step); why_new=Cycle 0165 Task 5.1 (a notification outlives the replay it names); seam=as the third test, with the answer held until the reader's close ended, the answer's delivery awaited with waitUntil; no_claim=a press while the replay is replaced by another (it shows the replacement's summary through the same guards as the Show Learning Summary command)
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
    let isPressDelivered = false
    harness.answerInformationMessages(async (buttons) => {
      if (!buttons.includes(SHOW_LEARNING_SUMMARY_BUTTON)) return undefined
      await pressHeld
      isPressDelivered = true
      return SHOW_LEARNING_SUMMARY_BUTTON
    })
    await agentOpensRecording(harness)
    const viewFocusBefore = harness.viewFocusCommands.length

    // Act: the replay is closed while the notice stands, then the learner presses its button.
    await harness.reader.close()
    releasePress()
    await waitUntil(
      () => isPressDelivered,
      'the press to reach the reader',
      5_000,
    )
    // The step runs in the turn after the answer; one turn lets a press that opens something show.
    await new Promise<void>((resolve) => setImmediate(resolve))

    // Assert
    assert.deepEqual(harness.viewFocusCommands.slice(viewFocusBefore), [])
    assert.equal(harness.summary.visible, false)
    assert.deepEqual(harness.errorMessages, [])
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

    // Assert: the second open left the summary behind the Agent panel and told no notice with a button.
    assert.equal(harness.summary.visible, false)
    assert.deepEqual(
      harness.informationMessages
        .slice(messagesBefore)
        .filter((notice) => notice.items.length > 0),
      [],
    )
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

for (const host of [
  { name: 'VS Code', appName: 'Visual Studio Code', uriScheme: 'vscode' },
  { name: 'Devin Desktop', appName: 'Devin', uriScheme: 'devin' },
] as const)
  // Value: protects=the other editors' notice, which keeps today's sentence (its click on Learning summary exists there) and gets no button, so the Antigravity step reaches no other editor; fails_when=an editor other than Antigravity is given the button, or the Antigravity sentence; why_new=Cycle 0165 Task 5.1; seam=recordedReaderHarness, useHostAppName and useHostUriScheme for the editor, the reader's close, useNativeLayout, focusChatInSecondarySideBar, the service's playback and the information messages with their buttons; no_claim=the sentence's wording, which studyWorkspaceReplayAgentKeyboard.test.ts pins; this test pins behavior the baseline already has and is shown red with a mutant that gives every editor the button
  test(`an agent’s replay open in ${host.name} while the chat has the keyboard keeps today’s sentence and shows no button`, async () => {
    // Arrange: as the first test, in another editor.
    const harness = await recordedReaderHarness(true, true)
    try {
      harness.useHostAppName(host.appName)
      harness.useHostUriScheme(host.uriScheme)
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
