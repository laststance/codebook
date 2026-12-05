import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readerSeams, recordedReaderHarness } from './studyWorkspaceHarness'

/**
 * Starts a saved replay's window as the learner has it beside Cursor's Agent chat part: Cursor 3.30.14's model (an emptied first group closes when a group is added above it; a show goes into the main editor's last active group while the chat has the keyboard), the reader closed, and the chat part standing with its tab.
 * @returns The harness and the chat part's handle; nothing is opened yet.
 * @example const { harness, chat } = await cursorBesideAgentChat()
 */
async function cursorBesideAgentChat() {
  const harness = await recordedReaderHarness(true, true)
  harness.useHostAppName('Cursor')
  harness.closeEmptiedGroupAtInsertion()
  harness.redirectShowsBesideChatToLastActiveGroup()
  await harness.reader.close()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  const chat = harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  return { harness, chat }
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
 * Reads where the keyboard is: the group the editor names active and its front tab, whether the separate editor part (Cursor's Agent chat, or a window of tabs beside the main editor) has it, the active text editor, the pane that has it and the main editor's last active group.
 * @param harness - The harness whose editor is read.
 * @param separatePart - The separate part's handle.
 * @returns The named active group's column and front tab, the part's focus, the active text editor's file name, the pane with the keyboard and the main editor's last active column.
 * @example keyboardPlace(harness, chat) // => { activeGroupColumn: 1, activeTab: 'codebook · Recorded application', separatePartHasKeyboard: true, … }
 */
function keyboardPlace(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
  separatePart: ReturnType<
    Awaited<ReturnType<typeof recordedReaderHarness>>['addSeparateEditorPart']
  >,
) {
  const activeGroup = harness.editor.window.tabGroups.activeTabGroup
  return {
    activeGroupColumn: activeGroup.viewColumn,
    activeTab: activeGroup.activeTab?.label,
    separatePartHasKeyboard: separatePart.focused(),
    activeTextEditor: harness.editor.window.activeTextEditor?.document.uri.path
      .split('/')
      .at(-1),
    paneWithKeyboard: harness.innerFocusedPanel(),
    lastActiveMainColumn: harness.lastActiveMainColumn(),
  }
}

/**
 * Closes only the recorded source's tab, as the learner does with the tab's close button; the Application pane and the reader stay open.
 * @param harness - The recorded-reader harness whose source tab is closed.
 * @example closeRecordedSourceTab(harness)
 */
function closeRecordedSourceTab(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
): void {
  const sourceUri = harness.reader.inspect().sourceUri
  const sourceTab = harness.groups
    .flatMap((group) => group.tabs)
    .find((tab) => 'uri' in tab.input && tab.input.uri.toString() === sourceUri)
  assert.ok(sourceTab)
  harness.closeTabByHand(sourceTab)
}

/**
 * Closes every group the editor closes once its last tab left, as the default `workbench.editor.closeEmptyGroups` does for a group that is not locked.
 * @param harness - The recorded-reader harness whose emptied groups close.
 * @example await closeEmptiedMainGroups(harness)
 */
async function closeEmptiedMainGroups(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
): Promise<void> {
  for (const group of harness.groups.filter(
    (candidate) => !candidate.tabs.length && !candidate.locked,
  ))
    await harness.editor.window.tabGroups.close(group, true)
}

// Value: protects=the learner's first replay open in Cursor beside the Agent chat part with the keyboard in the chat (no Close All Editor Groups), which Cycle 0161's N3 fix (a recording's new Application group makes the source's group the last active one first) must not change: the Application alone in its group, the recorded source in a group of its own, the chat part last, and the keyboard where it was; fails_when=the first open takes the keyboard from the chat, leaves it in a group of the main editor or arranges the groups differently than before the N3 fix; no_claim=Cursor's own focus handling (the model of 3.30.14 stands in for it); the information messages; the pixels
test('in Cursor, a learner’s first replay open with the keyboard in the Agent chat shows the Application alone and the source in its own group and leaves the keyboard in the chat', async () => {
  // Arrange: a saved replay is not open yet; Cursor's Agent chat part stands beside the main editor and has the keyboard.
  const { harness, chat } = await cursorBesideAgentChat()
  try {
    chat.focusTab()

    // Act: the learner's Open replay reads the recording at its first recorded stop.
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        groups: editorGroupTabs(harness),
        keyboard: keyboardPlace(harness, chat),
        readiness: harness.controller.state().readiness,
      },
      {
        groups: [
          { column: 1, tabs: ['codebook · Recorded application'] },
          { column: 2, tabs: ['Captured-source.mts'] },
          { column: 3, tabs: ['New Agent'] },
        ],
        keyboard: {
          activeGroupColumn: 1,
          activeTab: 'codebook · Recorded application',
          separatePartHasKeyboard: true,
          activeTextEditor: undefined,
          paneWithKeyboard: undefined,
          lastActiveMainColumn: 1,
        },
        readiness: 'ready',
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=an agent's first replay open (codebook_playback open) in Cursor beside the Agent chat part with the keyboard in the chat, which Cycle 0161's N3 fix must not change: the same layout as the learner's open and the keyboard left in the chat; fails_when=the agent's first open takes the keyboard from the chat, leaves it in a group of the main editor or arranges the groups differently than before the N3 fix; no_claim=Cursor's own focus handling (the model of 3.30.14 stands in for it); the information messages; the pixels
test('in Cursor, an agent’s first replay open with the keyboard in the Agent chat shows the Application alone and the source in its own group and leaves the keyboard in the chat', async () => {
  // Arrange: a saved replay is not open yet; Cursor's Agent chat part stands beside the main editor and has the keyboard.
  const { harness, chat } = await cursorBesideAgentChat()
  try {
    chat.focusTab()

    // Act: the codebook_playback tool's open.
    harness.service.playback({
      instanceId: harness.service.instanceId,
      studyId: harness.studyId,
      action: 'open',
      expectedRevision: harness.controller.state().revision,
    })
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        groups: editorGroupTabs(harness),
        keyboard: keyboardPlace(harness, chat),
        readiness: harness.controller.state().readiness,
      },
      {
        groups: [
          { column: 1, tabs: ['codebook · Recorded application'] },
          { column: 2, tabs: ['Captured-source.mts'] },
          { column: 3, tabs: ['New Agent'] },
        ],
        keyboard: {
          activeGroupColumn: 1,
          activeTab: 'codebook · Recorded application',
          separatePartHasKeyboard: true,
          activeTextEditor: undefined,
          paneWithKeyboard: undefined,
          lastActiveMainColumn: 1,
        },
        readiness: 'ready',
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=an agent's replay open (codebook_playback open) in Cursor beside the Agent chat part at a live run's pause while the chat holds the keyboard, in the order Cursor 3.33.23 recorded it (fixture cursor-agent-open-replay-at-live-pause-chat-keyboard-cursor-3.33.23.jsonl, Cycle 0162 C6: before the open the run's captured file stands in the group beside the Application and that group is the main editor's last active one; the recorded source opened there): the Application stays alone in its group, the recorded source stands in the group beside it, the chat keeps the keyboard and the replay is ready; fails_when=the open shows the recorded source in the Application's own group while the chat has the keyboard (the pane covered), also when it moves the source beside the pane before the open ends (every tab, group and visible-editors event of the open is watched), takes the keyboard from the chat, or the replay fails; no_claim=Cursor's own redirect rule for every column (redirectShowsBesideChatToLastActiveGroup models the observed cases); the agent's MCP transport (the service's playback handler is called directly); the run's debugger stop (the run's lease and Live entry show its captured file, as the take's stop did, without a paused session); how the entry named the file group active (Cursor 3.33.23 named it at the entry's end, the fake leaves the Application's group named, so the Arrange names it by focusSecondEditorGroup)
test('in Cursor, an agent’s replay open at a live run’s pause with the keyboard in the Agent chat places the recorded source beside the Application, not over it', async () => {
  // Arrange: a live run's Application stands beside Cursor's Agent chat part with the run's captured file in the group beside it (the take's state at its agent-open-replay mark), and the chat has the keyboard.
  const { harness, chat } = await cursorBesideAgentChat()
  try {
    // Each refresh is the test's own step: the reader's timer would refresh in the middle of an entry's layout measurement.
    readerSeams(harness).stopOwnTimer()
    // The take's main editor held the files the agent had read (page.tsx, auth.config.ts) before the run; the chat has the keyboard.
    harness.openAnnouncedTextTab('page.tsx', 1, {
      isPreview: false,
      isDirty: false,
    })
    chat.focusTab()
    const receipt = harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: 'live',
    })
    const record = harness.service.record(receipt)
    await record.preparation
    const runtimeId = record.runtime?.id
    assert.ok(runtimeId, 'The service refused the run.')
    await harness.reader.presentation.createViewport(
      runtimeId,
      () => {},
      () => {},
      'normal',
    )
    await harness.reader.open()
    await harness.controller.settle()
    await readerSeams(harness).refresh()
    await harness.controller.settle()
    // The take's entry ended with the run's file group named active (tMs 64537) and the keyboard back in the chat (64743); the fake's entry leaves the Application's group named, so the group is named here, then the chat takes the keyboard.
    await harness.editor.commands.executeCommand(
      'workbench.action.focusSecondEditorGroup',
    )
    chat.focusTab()
    const applicationTab = `codebook · Application ${runtimeId.slice(0, 8)}`
    assert.deepEqual(
      {
        groups: editorGroupTabs(harness),
        lastActiveMainColumn: harness.lastActiveMainColumn(),
        separatePartHasKeyboard: chat.focused(),
      },
      {
        groups: [
          { column: 1, tabs: [applicationTab] },
          { column: 2, tabs: ['page.tsx', 'Captured-theme.ts'] },
          { column: 3, tabs: ['New Agent'] },
        ],
        lastActiveMainColumn: 2,
        separatePartHasKeyboard: true,
      },
    )
    // From before the open, at every tab, group and visible-editors event: each state in which the recorded source stands in the Application pane's group, also one the open leaves again before it ends.
    const sourceOverApplication: string[] = []
    const noteSourceOverApplication = (): void => {
      for (const group of harness.groups) {
        const labels = group.tabs.map((tab) => tab.label)
        if (
          labels.includes('Captured-source.mts') &&
          labels.some(
            (label) =>
              label.startsWith('codebook · Application') ||
              label === 'codebook · Recorded application',
          )
        )
          sourceOverApplication.push(
            `${group.viewColumn}: ${labels.join(' | ')}`,
          )
      }
    }
    harness.editor.window.tabGroups.onDidChangeTabs(noteSourceOverApplication)
    harness.editor.window.tabGroups.onDidChangeTabGroups(
      noteSourceOverApplication,
    )
    // A show that opens a tab in a group or brings one to its front tells the visible text editors only, no tab or group listener, under the fake's default settings.
    harness.editor.window.onDidChangeVisibleTextEditors(
      noteSourceOverApplication,
    )

    // Act: the codebook_playback tool's open.
    harness.service.playback({
      instanceId: harness.service.instanceId,
      studyId: harness.studyId,
      action: 'open',
      expectedRevision: harness.controller.state().revision,
    })
    await harness.controller.settle()

    // Assert: the recorded source never stood in the Application's group, the Application stays alone in its group, the recorded source stands in the group beside it, and the chat keeps the keyboard.
    assert.deepEqual(
      {
        sourceOverApplication,
        applicationGroup: editorGroupTabs(harness)[0],
        sourceColumn: editorGroupTabs(harness).find((group) =>
          group.tabs.includes('Captured-source.mts'),
        )?.column,
        separatePartHasKeyboard: chat.focused(),
        readiness: harness.controller.state().readiness,
      },
      {
        sourceOverApplication: [],
        applicationGroup: {
          column: 1,
          tabs: ['codebook · Recorded application'],
        },
        sourceColumn: 2,
        separatePartHasKeyboard: true,
        readiness: 'ready',
      },
    )
  } finally {
    await harness.close()
  }
})

for (const closedTab of [
  {
    name: 'the editor closed the emptied group',
    prepare: closeEmptiedMainGroups,
  },
  {
    name: 'the editor kept the emptied group',
    prepare: async (): Promise<void> => {},
  },
]) {
  // Value: protects=the learner's Learning Outline click in Cursor beside the Agent chat part after only the recorded source's tab was closed: the source comes back in a group beside the Application, so the application stays in view; fails_when=the group beside the Application is not the main editor's last active one when the show comes (or none stands), so Cursor shows the source in the Application's own group while the chat has the keyboard and the pane is covered, as after View: Close All Editor Groups before Cycle 0161's N3 fix; no_claim=VS Code (it has no such redirect) and Cursor's own redirect rule for every column (redirectShowsBesideChatToLastActiveGroup models the observed cases)
  test(`in Cursor, clicking a Learning Outline item after only the recorded source tab was closed places the source in a group beside the Application, not over it, when ${closedTab.name}`, async () => {
    // Arrange: a saved replay is open beside Cursor's Agent chat part; the learner closes only the recorded source's tab, and the chat has the keyboard.
    const { harness, chat } = await cursorBesideAgentChat()
    try {
      await harness.reader.openRecording(harness.studyId)
      await harness.controller.settle()
      closeRecordedSourceTab(harness)
      await closedTab.prepare(harness)
      chat.focusTab()

      // Act: the click runs codebook.selectLearningItem, which calls select; the item lies at the recorded stop (100 ms).
      await harness.reader.select('repository/interface/theme')
      await harness.controller.settle()

      // Assert
      assert.deepEqual(
        {
          groups: editorGroupTabs(harness),
          separatePartHasKeyboard: chat.focused(),
          readiness: harness.controller.state().readiness,
          presentedMs: harness.controller.state().presentedMs,
        },
        {
          groups: [
            { column: 1, tabs: ['codebook · Recorded application'] },
            { column: 2, tabs: ['Captured-source.mts'] },
            { column: 3, tabs: ['New Agent'] },
          ],
          separatePartHasKeyboard: true,
          readiness: 'ready',
          presentedMs: 100,
        },
      )
    } finally {
      await harness.close()
    }
  })
}

// Value: protects=the learner's Learning Outline click in Cursor beside the Agent chat part after only the recorded source's tab was closed while the learner's own file keeps the group beside the Application open: the source comes back in that group and the Application stays alone in its own; fails_when=the preparation for the source's destination moves the source into the Application's group or closes the learner's file; no_claim=Cursor's own redirect rule for every column (redirectShowsBesideChatToLastActiveGroup models the observed cases)
test('in Cursor, clicking a Learning Outline item after only the recorded source tab was closed brings the source back beside the learner’s own file, not over the Application', async () => {
  // Arrange: a saved replay is open beside Cursor's Agent chat part and the learner opened notes.ts in the group beside the Application; the learner closes only the recorded source's tab, and the chat has the keyboard.
  const { harness, chat } = await cursorBesideAgentChat()
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.openAnnouncedKeptFile('notes.ts', 2)
    closeRecordedSourceTab(harness)
    chat.focusTab()

    // Act: the click runs codebook.selectLearningItem, which calls select.
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        groups: editorGroupTabs(harness),
        separatePartHasKeyboard: chat.focused(),
        readiness: harness.controller.state().readiness,
        presentedMs: harness.controller.state().presentedMs,
      },
      {
        groups: [
          { column: 1, tabs: ['codebook · Recorded application'] },
          { column: 2, tabs: ['notes.ts', 'Captured-source.mts'] },
          { column: 3, tabs: ['New Agent'] },
        ],
        separatePartHasKeyboard: true,
        readiness: 'ready',
        presentedMs: 100,
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=VS Code beside a floating window of the learner's own text tab (no chat editor tab): after the learner closed the recorded source and the Application, a Learning Outline click places the Application alone and the recorded source in the group of the learner's main.ts, exactly as before Cycle 0161's N3 fix, which runs only in Cursor, and the floating window's notes.ts stays open in its own group; fails_when=the recording's new Application group prepares a destination for the source in VS Code too (stopFileDestinationApplies is true there), or the arrangement closes or moves the floating window's file; no_claim=Cursor (the redirect of shows into the last active group is not modeled for VS Code, which has none), any pane in the floating window, where the keyboard stands after the click, and Close All Editor Groups beside such a window (studyWorkspaceReplayReopenFloatingWindow.test.ts covers the main editor's empty only group there)
test('in VS Code beside a floating window of a text tab, clicking a Learning Outline item places the recorded source beside the learner’s file, not over the Application, and leaves the floating window’s file open', async () => {
  // Arrange: a saved replay is read with the learner's main.ts in the main editor and notes.ts in a floating window; the learner closes the recorded source and the Application, and works in notes.ts.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    harness.focusMutableDraft('main.ts', 1)
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    const floating = harness.addFloatingEditorWindow(['notes.ts'])
    const floatingTab = harness.groups
      .flatMap((group) => group.tabs)
      .find((tab) => tab.label === 'notes.ts')
    assert.ok(floatingTab)
    // The floating window's own tab stays out of the tabs the learner closes.
    await harness.editor.window.tabGroups.close(
      harness.groups
        .flatMap((group) => group.tabs)
        .filter((tab) => tab !== floatingTab && tab.label !== 'main.ts'),
      true,
    )
    floating.focus(0)

    // Act: the click runs codebook.selectLearningItem, which calls select.
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        groups: editorGroupTabs(harness),
        floatingTabStillOpen: harness.groups.some((group) =>
          group.tabs.includes(floatingTab),
        ),
        readiness: harness.controller.state().readiness,
        presentedMs: harness.controller.state().presentedMs,
      },
      {
        groups: [
          { column: 1, tabs: ['codebook · Recorded application'] },
          { column: 2, tabs: ['main.ts', 'Captured-source.mts'] },
          { column: 3, tabs: ['notes.ts'] },
        ],
        floatingTabStillOpen: true,
        readiness: 'ready',
        presentedMs: 100,
      },
    )
  } finally {
    await harness.close()
  }
})
