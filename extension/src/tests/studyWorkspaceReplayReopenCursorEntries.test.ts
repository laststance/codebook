import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { recordedReaderHarness } from './studyWorkspaceHarness'

/**
 * Reads a saved replay at a moment, as the learner does before closing the editor groups: opens the recording and seeks to the position.
 * @param harness - The recorded-reader harness.
 * @param positionMs - The moment to read; 100 ms is the recorded stop.
 * @example await readReplayAt(harness, 100)
 */
async function readReplayAt(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
  positionMs: number,
): Promise<void> {
  await harness.reader.openRecording(harness.studyId)
  await harness.controller.settle()
  harness.controller.command({
    action: 'seek',
    studyId: harness.studyId,
    expectedRevision: harness.controller.state().revision,
    positionMs,
  })
  await harness.controller.settle()
}

/**
 * Opens a saved replay beside Cursor's Agent chat part, as the learner has it before View: Close All Editor Groups: Cursor 3.30.14's model (an emptied first group closes when a group is added above it; a show goes into the main editor's last active group while the chat has the keyboard), the replay read at a moment, and the chat part standing with its tab.
 * @param positionMs - The moment to read; 100 ms is the recorded stop, 20 ms lies between recorded stops.
 * @returns The harness and the chat part's handle.
 * @example const { harness, chat } = await cursorReplayBesideAgentChat(100)
 */
async function cursorReplayBesideAgentChat(positionMs: number) {
  const harness = await recordedReaderHarness(true, true)
  harness.useHostAppName('Cursor')
  harness.closeEmptiedGroupAtInsertion()
  harness.redirectShowsBesideChatToLastActiveGroup()
  await harness.reader.close()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  const chat = harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  await readReplayAt(harness, positionMs)
  return { harness, chat }
}

/**
 * Closes every tab of the main editor and every group but the one the editor keeps, as View: Close All Editor Groups does, and leaves Cursor's Agent chat part with its tab and the keyboard in its input, where the learner's click into the Learning Outline finds it.
 * @param harness - The harness {@link cursorReplayBesideAgentChat} made.
 * @param chat - The chat part's handle.
 * @example await closeAllEditorGroupsBesideAgentChat(harness, chat)
 */
async function closeAllEditorGroupsBesideAgentChat(
  harness: Awaited<ReturnType<typeof cursorReplayBesideAgentChat>>['harness'],
  chat: Awaited<ReturnType<typeof cursorReplayBesideAgentChat>>['chat'],
): Promise<void> {
  const mainTabs = harness.groups
    .filter((group) => !group.tabs.includes(chat.tab))
    .flatMap((group) => group.tabs)
  await harness.editor.window.tabGroups.close(mainTabs, true)
  // The editor closes a main group its last tab left empty, unless the group is locked (workbench.editor.closeEmptyGroups).
  for (const group of harness.groups.filter(
    (candidate) =>
      !candidate.tabs.includes(chat.tab) &&
      !candidate.tabs.length &&
      !candidate.locked,
  ))
    await harness.editor.window.tabGroups.close(group, true)
  chat.focusTab()
}

/**
 * Lists what each editor group holds, in column order, so a test compares the whole layout.
 * @param harness - The harness whose groups are listed.
 * @returns One entry per group: its column and its tab labels.
 * @example editorGroupTabs(harness) // => [{ column: 1, tabs: ['codebook · Recorded application'] }]
 */
function editorGroupTabs(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
) {
  return harness.groups.map((group) => ({
    column: group.viewColumn,
    tabs: group.tabs.map((tab) => tab.label),
  }))
}

/**
 * Names the tab in front of each editor group, in column order, so a test can tell a source that stands in front of the Application from one that stands in a group of its own.
 * @param harness - The harness whose groups are listed.
 * @returns The label of each group's front tab; `undefined` for a group that shows no tab.
 * @example frontTabLabels(harness) // => ['codebook · Recorded application', 'Captured-source.mts', 'New Agent']
 */
function frontTabLabels(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
) {
  return harness.groups.map((group) => group.activeTab?.label)
}

/**
 * Tells whether the recorded source is open as a tab and visible in a native text editor.
 * @param harness - The recorded-reader harness.
 * @returns `true` when the reader's current source URI has a tab and a visible editor.
 * @example isRecordedSourceVisible(harness) // => true after the source was placed again
 */
function isRecordedSourceVisible(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
): boolean {
  const sourceUri = harness.reader.inspect().sourceUri
  return (
    harness.groups
      .flatMap((group) => group.tabs)
      .some(
        (tab) => 'uri' in tab.input && tab.input.uri.toString() === sourceUri,
      ) &&
    harness.editor.window.visibleTextEditors.some(
      (editor) => editor.document.uri.toString() === sourceUri,
    )
  )
}

/**
 * Reads what a learner sees of the replay after an entry: the controller's state, the reader's own error lines and whether the recorded source is shown.
 * @param harness - The recorded-reader harness.
 * @returns The playback readiness, the presented moment, the failure reason, the reader's error lines and the source's visibility.
 * @example replayAfterEntry(harness) // => { readiness: 'ready', presentedMs: 100, reason: undefined, errors: [], sourceVisible: true }
 */
function replayAfterEntry(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
) {
  return {
    readiness: harness.controller.state().readiness,
    presentedMs: harness.controller.state().presentedMs,
    reason: harness.controller.state().reason,
    errors: [...harness.reader.inspect().view!.errors],
    sourceVisible: isRecordedSourceVisible(harness),
  }
}

/**
 * Moves the replay to the next recorded stop as the Study pane's |▶ does, after Cursor reported the Application pane's view state, and waits until the move presented or failed.
 * @param harness - The recorded-reader harness whose Application pane stands.
 * @returns The playback readiness, the presented moment and the failure reason after the move.
 * @example await seekToNextRecordedStop(harness) // => { readiness: 'ready', presentedMs: 228, reason: undefined }
 */
async function seekToNextRecordedStop(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
) {
  harness
    .nativePanels()
    .find((panel) => panel.kind === 'codebook.scopedBrowser')
    ?.notifyViewState()
  await harness.controller.settle()
  harness.receiveContext({
    type: 'playback',
    action: 'seek',
    positionMs: 228,
    revision: harness.reader.inspect().view!.revision,
    expectedRevision: harness.controller.state().revision,
  })
  await waitUntil(
    () =>
      harness.controller.state().presentedMs === 228 ||
      harness.controller.state().readiness === 'failed',
    'the seek to the next recorded stop presented or failed',
    2_000,
  )
  await harness.controller.settle()
  return {
    readiness: harness.controller.state().readiness,
    presentedMs: harness.controller.state().presentedMs,
    reason: harness.controller.state().reason,
  }
}

for (const moment of [
  { name: 'a recorded stop', positionMs: 100 },
  { name: 'a moment between recorded stops', positionMs: 20 },
]) {
  // Value: protects=the learner's Open replay from the learning library in Cursor after View: Close All Editor Groups, with the Agent chat holding the keyboard: the replay's Application pane comes back in a group of its own, the recorded source in a group below it and the chat part's group stays last, at the moment the learner left the replay; fails_when=the replay's new Application group is the main editor's only group and the last one active, so Cursor shows the source in front of the Application in that group and the pane is covered (Cycle 0161 native N3, Cursor 3.33.23: "Recorded application is covered by another tab", two tabs in ONE group); no_claim=VS Code's own Close All Editor Groups and Cursor's Agent part (the tabs are closed through the editor's group close, and the chat part stands with its tab); the pixels of the placed source
  test(`in Cursor, opening the learning replay from the library at ${moment.name} after Close All Editor Groups places the recorded source below the Application, not over it`, async () => {
    // Arrange: a saved replay is read beside Cursor's Agent chat part, then the learner closes every editor group and the chat input has the keyboard.
    const { harness, chat } = await cursorReplayBesideAgentChat(
      moment.positionMs,
    )
    try {
      await closeAllEditorGroupsBesideAgentChat(harness, chat)

      // Act: the library's Open replay runs codebook.openLearningReplay.
      await harness.reader.openLearningReplay(harness.studyId)
      await harness.controller.settle()

      // Assert: the Application is alone in its group, the source stands in a group of its own, the chat part's group is last, and the replay is ready at the saved moment.
      assert.deepEqual(editorGroupTabs(harness), [
        { column: 1, tabs: ['codebook · Recorded application'] },
        { column: 2, tabs: ['Captured-source.mts'] },
        { column: 3, tabs: ['New Agent'] },
      ])
      assert.deepEqual(replayAfterEntry(harness), {
        readiness: 'ready',
        presentedMs: moment.positionMs,
        reason: undefined,
        errors: [],
        sourceVisible: true,
      })
    } finally {
      await harness.close()
    }
  })

  // Value: protects=the learner's Open Study Workspace entry (codebook.openStudyWorkspace) in Cursor after View: Close All Editor Groups, with the Agent chat holding the keyboard: the entry brings the Application pane back in a group of its own, the recorded source in a group below it and the chat part's group stays last, at the committed moment; fails_when=the entry allocates the Application group without making the source's group the last active one, so Cursor shows the source in front of the Application in that group and the pane is covered (the N3 symptom of Cycle 0161 native, Cursor 3.33.23, reached through this entry); no_claim=the Activity Bar view and VS Code's own Close All Editor Groups (the tabs are closed through the editor's group close, and the chat part stands with its tab); the pixels of the placed source
  test(`in Cursor, opening the Study workspace at ${moment.name} after Close All Editor Groups places the recorded source below the Application, not over it`, async () => {
    // Arrange: a saved replay is read beside Cursor's Agent chat part, then the learner closes every editor group and the chat input has the keyboard.
    const { harness, chat } = await cursorReplayBesideAgentChat(
      moment.positionMs,
    )
    try {
      await closeAllEditorGroupsBesideAgentChat(harness, chat)

      // Act: the entry runs codebook.openStudyWorkspace.
      await harness.reader.open()
      await harness.controller.settle()

      // Assert: the Application is alone in its group, the source stands in a group of its own, the chat part's group is last, and the replay is ready at the committed moment.
      assert.deepEqual(editorGroupTabs(harness), [
        { column: 1, tabs: ['codebook · Recorded application'] },
        { column: 2, tabs: ['Captured-source.mts'] },
        { column: 3, tabs: ['New Agent'] },
      ])
      assert.deepEqual(replayAfterEntry(harness), {
        readiness: 'ready',
        presentedMs: moment.positionMs,
        reason: undefined,
        errors: [],
        sourceVisible: true,
      })
    } finally {
      await harness.close()
    }
  })
}

// Value: protects=the learner's work in two groups after View: Close All Editor Groups in Cursor: the learner opens package.json and README.md in two groups, the chat input has the keyboard, and a Learning Outline click brings the replay back with the Application alone in a group of its own, both learner groups with their files after it, the recorded source in front of the learner's first group and not in front of the Application, and the replay ready at the clicked moment (the second round of Cycle 0161's native D2 order); fails_when=the click places the recorded source in front of the Application, removes or replaces a learner's file tab, or merges the two learner groups; no_claim=VS Code's own Close All Editor Groups, Quick Open and Cursor's Agent part (the tabs are closed through the editor's group close, the learner's files are opened by the harness's kept-file model, and the chat part stands with its tab); the pixels of the placed source
test('in Cursor, clicking a Learning Outline item after Close All Editor Groups and two files opened in two groups keeps both files and places the recorded source below the Application', async () => {
  // Arrange: a saved replay is read at 20 ms, where no item was recorded; the learner closes every editor group, opens two unrelated files in two groups, and the chat input has the keyboard again.
  const { harness, chat } = await cursorReplayBesideAgentChat(20)
  try {
    await closeAllEditorGroupsBesideAgentChat(harness, chat)
    harness.openAnnouncedKeptFile('package.json', 1)
    harness.focusEmptyGroup(2)
    harness.openAnnouncedKeptFile('README.md', 2)
    chat.focusTab()
    assert.deepEqual(editorGroupTabs(harness), [
      { column: 1, tabs: ['package.json'] },
      { column: 2, tabs: ['README.md'] },
      { column: 3, tabs: ['New Agent'] },
    ])

    // Act: the click runs codebook.selectLearningItem, which calls select; the item lies at the recorded stop (100 ms).
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()

    // Assert: the Application is alone in the first group, the learner's two files stay (the first one's group takes the source behind its place), the chat part's group is last, and the replay is ready at the clicked moment.
    assert.deepEqual(editorGroupTabs(harness), [
      { column: 1, tabs: ['codebook · Recorded application'] },
      { column: 2, tabs: ['package.json', 'Captured-source.mts'] },
      { column: 3, tabs: ['README.md'] },
      { column: 4, tabs: ['New Agent'] },
    ])
    assert.deepEqual(frontTabLabels(harness), [
      'codebook · Recorded application',
      'Captured-source.mts',
      'README.md',
      'New Agent',
    ])
    assert.deepEqual(replayAfterEntry(harness), {
      readiness: 'ready',
      presentedMs: 100,
      reason: undefined,
      errors: [],
      sourceVisible: true,
    })
  } finally {
    await harness.close()
  }
})

// Value: protects=the next recorded stop after the learner's Open replay from the library in Cursor that followed View: Close All Editor Groups: the replay moves on (the Study pane's seek, as |▶ sends it) and is not stopped with "Application ownership changed"; fails_when=the open put the source in front of the Application in the Application's own group, so the pane is covered and the next frame's reveal refuses to cover the tab that is in front (assertApplicationReveal); no_claim=the Study pane's own button (the pane's seek message is delivered to the reader) and Cursor's own report of the covered pane (notifyViewState stands in for it)
test('in Cursor, the next recorded stop after opening the learning replay from the library that followed Close All Editor Groups plays and is not refused for the Application pane', async () => {
  // Arrange: the library's open has placed the replay again beside Cursor's Agent part, and Cursor has reported the Application pane's view state.
  const { harness, chat } = await cursorReplayBesideAgentChat(20)
  try {
    await closeAllEditorGroupsBesideAgentChat(harness, chat)
    await harness.reader.openLearningReplay(harness.studyId)
    await harness.controller.settle()

    // Act: |▶ seeks to the next recorded stop from the Study pane.
    const afterNextStop = await seekToNextRecordedStop(harness)

    // Assert
    assert.deepEqual(afterNextStop, {
      readiness: 'ready',
      presentedMs: 228,
      reason: undefined,
    })
  } finally {
    await harness.close()
  }
})

// Value: protects=the next recorded stop after the learner's Codebook: Open Study Workspace in Cursor that followed View: Close All Editor Groups: the replay moves on (the Study pane's seek, as |▶ sends it) and is not stopped with "Application ownership changed"; fails_when=the entry put the source in front of the Application in the Application's own group, so the pane is covered and the next frame's reveal refuses to cover the tab that is in front (assertApplicationReveal); no_claim=the Study pane's own button (the pane's seek message is delivered to the reader) and Cursor's own report of the covered pane (notifyViewState stands in for it)
test('in Cursor, the next recorded stop after opening the Study workspace that followed Close All Editor Groups plays and is not refused for the Application pane', async () => {
  // Arrange: the entry has placed the replay again beside Cursor's Agent part, and Cursor has reported the Application pane's view state.
  const { harness, chat } = await cursorReplayBesideAgentChat(20)
  try {
    await closeAllEditorGroupsBesideAgentChat(harness, chat)
    await harness.reader.open()
    await harness.controller.settle()

    // Act: |▶ seeks to the next recorded stop from the Study pane.
    const afterNextStop = await seekToNextRecordedStop(harness)

    // Assert
    assert.deepEqual(afterNextStop, {
      readiness: 'ready',
      presentedMs: 228,
      reason: undefined,
    })
  } finally {
    await harness.close()
  }
})
