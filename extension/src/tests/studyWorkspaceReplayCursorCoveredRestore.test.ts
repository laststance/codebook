import assert from 'node:assert/strict'
import { test } from 'node:test'

import { recordedReaderHarness } from './studyWorkspaceHarness'

/** The title of the Application pane of a recording, as the reader names it. */
const APPLICATION_TAB_LABEL = 'codebook · Recorded application'

type Harness = Awaited<ReturnType<typeof recordedReaderHarness>>

/**
 * Builds the state of Cycle 0161's native check in Cursor 3.33.23: a saved replay is open beside Cursor's Agent chat part (the Application alone in the first group, the recorded source below it, the chat part last), the learner runs View: Move Editor into Previous Group on the source tab, the emptied group closes, and the editor reports the Application covered by the source.
 *
 * The keyboard stands in the source tab the learner just moved, not in the chat. The fixture asserts its own premise, so a test that builds on it cannot pass when the cover never happened; a preparation that fails closes the harness, which its caller never receives.
 * @returns The harness with the Application behind the source in the main editor's only group.
 * @throws The assertion or the harness error of a preparation step, after the harness was closed.
 * @example const harness = await coveredApplicationBesideAgentChat()
 */
async function coveredApplicationBesideAgentChat(): Promise<Harness> {
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Cursor')
    harness.closeEmptiedGroupAtInsertion()
    harness.redirectShowsBesideChatToLastActiveGroup()
    // Cursor 3.33.23 refused a show into the Agent part's group with "Could NOT open editor" (the Restore's show of the source at column 2).
    harness.refuseShowsIntoAgentPartGroup()
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    const chat = harness.addSeparateEditorPart()
    harness.leaveEmptyGroup(1)
    chat.focusTab()
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    // The learner reads the recorded stop at 100 ms.
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    // The learner runs View: Move Editor into Previous Group on the source tab: it joins the Application's group, and the emptied group closes.
    harness.moveSource(1)
    for (const group of harness.groups.filter(
      (candidate) => !candidate.tabs.length && !candidate.locked,
    ))
      await harness.editor.window.tabGroups.close(group, true)
    harness.clickMovedSourceTab(1)
    harness
      .nativePanels()
      .find((panel) => panel.kind === 'codebook.scopedBrowser')
      ?.notifyViewState()
    await harness.controller.settle()
    assert.deepEqual(editorGroupTabs(harness), [
      {
        column: 1,
        tabs: [APPLICATION_TAB_LABEL, 'Captured-source.mts'],
        front: 'Captured-source.mts',
      },
      { column: 2, tabs: ['New Agent'], front: 'New Agent' },
    ])
    return harness
  } catch (error) {
    // The caller's `finally` starts only after this returns, so the harness of a failed preparation is closed here.
    await harness.close()
    throw error
  }
}

/**
 * Lists what each editor group holds, in column order: its tab labels and the tab in front, so a test compares the whole layout the learner sees.
 * @param harness - The harness whose groups are listed.
 * @returns One entry per group: its column, its tab labels and the label of its front tab.
 * @example editorGroupTabs(harness) // => [{ column: 1, tabs: ['codebook · Recorded application'], front: 'codebook · Recorded application' }]
 */
function editorGroupTabs(harness: Harness) {
  return harness.groups.map((group) => ({
    column: group.viewColumn,
    tabs: group.tabs.map((tab) => tab.label),
    front: group.activeTab?.label,
  }))
}

/**
 * Reads what the learner sees of the replay after the recovery: the groups, the controller's state and the reader's error lines.
 * @param harness - The harness whose replay is read.
 * @returns The groups, the readiness, the presented moment, the failure reason and the error lines.
 * @example replayPicture(harness) // => { groups: [...], readiness: 'ready', presentedMs: 100, reason: undefined, errors: [] }
 */
function replayPicture(harness: Harness) {
  return {
    groups: editorGroupTabs(harness),
    readiness: harness.controller.state().readiness,
    presentedMs: harness.controller.state().presentedMs,
    reason: harness.controller.state().reason,
    errors: [...harness.reader.inspect().view!.errors],
  }
}

/** What the learner sees once the Application and the source stand in their own groups again beside Cursor's Agent chat part, and the moment being read (100 ms) is shown. */
const REPLAY_RECOVERED_BESIDE_AGENT_CHAT: ReturnType<typeof replayPicture> = {
  groups: [
    {
      column: 1,
      tabs: [APPLICATION_TAB_LABEL],
      front: APPLICATION_TAB_LABEL,
    },
    {
      column: 2,
      tabs: ['Captured-source.mts'],
      front: 'Captured-source.mts',
    },
    { column: 3, tabs: ['New Agent'], front: 'New Agent' },
  ],
  readiness: 'ready',
  presentedMs: 100,
  reason: undefined,
  errors: [],
}

// Value: protects=the learner who runs Codebook: Focus Application in Cursor after View: Move Editor into Previous Group put the recorded source over the Application (the Cursor 3.33.23 native check of Cycle 0161): the source leaves the Application's group for a group of its own beside the Agent chat part, the Application comes in front, and no refusal stays on the layout line; fails_when=the Restore shows the source at column 2 while the main editor holds one group, so Cursor refuses with "Could NOT open editor", the Application stays behind the source and Focus Application changes nothing; no_claim=Cursor's own refusal rule (refuseShowsIntoAgentPartGroup models what the native error and the group numbering imply), Cursor's report of the cover (notifyViewState stands in for it) and the pixels of the pane
test('in Cursor beside the Agent chat part, Focus Application after the source tab was moved into the Application group puts the source in a group of its own and fronts the Application', async () => {
  // Arrange: the recorded source stands in front of the Application in the main editor's only group; the Agent chat part stands beside it.
  const harness = await coveredApplicationBesideAgentChat()
  try {
    // Act: the learner runs Codebook: Focus Application from the Command Palette.
    await harness.reader.action('focus-app')
    await harness.controller.settle()

    // Assert
    assert.deepEqual(replayPicture(harness), REPLAY_RECOVERED_BESIDE_AGENT_CHAT)
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner who presses Restore layout in the Study pane in Cursor after View: Move Editor into Previous Group put the recorded source over the Application: the same recovery as Focus Application, the source in a group of its own and the Application in front with the moment shown again; fails_when=the Restore shows the source at column 2 while the main editor holds one group, so Cursor refuses and the Application stays behind the source with the refusal on the layout line; no_claim=Cursor's own refusal rule (refuseShowsIntoAgentPartGroup models what the native error and the group numbering imply), Cursor's report of the cover (notifyViewState stands in for it) and the pixels of the pane
test('in Cursor beside the Agent chat part, Restore layout after the source tab was moved into the Application group puts the source in a group of its own and fronts the Application', async () => {
  // Arrange: the recorded source stands in front of the Application in the main editor's only group; the Agent chat part stands beside it.
  const harness = await coveredApplicationBesideAgentChat()
  try {
    // Act: the learner presses Restore layout in the Study pane.
    await harness.reader.action('arrange', true)
    await harness.controller.settle()

    // Assert
    assert.deepEqual(replayPicture(harness), REPLAY_RECOVERED_BESIDE_AGENT_CHAT)
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner who presses Reload saved recording in Cursor after View: Move Editor into Previous Group put the recorded source over the Application: the Reload's Restore puts the source in a group of its own and the recording loads again with the Application in front; fails_when=the Reload's Restore is refused by Cursor ("Could NOT open editor") and the Application stays behind the source, so the recording is not loaded; no_claim=Cursor's own refusal rule (refuseShowsIntoAgentPartGroup models what the native error and the group numbering imply), Cursor's report of the cover (notifyViewState stands in for it) and the pixels of the pane
test('in Cursor beside the Agent chat part, Reload saved recording after the source tab was moved into the Application group loads the recording with the Application in front', async () => {
  // Arrange: the recorded source stands in front of the Application in the main editor's only group; the Agent chat part stands beside it.
  const harness = await coveredApplicationBesideAgentChat()
  try {
    // Act: the learner presses Reload saved recording in Playback details.
    await harness.reader.action('reload-recording')
    await harness.controller.settle()

    // Assert
    assert.deepEqual(replayPicture(harness), REPLAY_RECOVERED_BESIDE_AGENT_CHAT)
  } finally {
    await harness.close()
  }
})
