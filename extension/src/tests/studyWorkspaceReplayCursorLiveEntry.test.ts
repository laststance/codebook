import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readerSeams, recordedReaderHarness } from './studyWorkspaceHarness'

type Harness = Awaited<ReturnType<typeof recordedReaderHarness>>

/**
 * Starts a saved replay's window beside Cursor's Agent chat part, as the native takes of Cursor 3.33.23 had it (Cycle 0162, N6): Cursor 3.30.14's model of the editor (an emptied first group closes when a group is added above it; a show goes into the main editor's last active group while the chat has the keyboard), the reader closed, its timer stopped (each refresh is the test's own step), and the chat part standing with its tab.
 * @returns The harness and the chat part's handle; nothing is opened yet.
 * @example const { harness, chat } = await cursorBesideAgentChat()
 */
async function cursorBesideAgentChat() {
  const harness = await recordedReaderHarness(true, true)
  // Each refresh is the test's own step: the reader's timer would refresh in the middle of an entry's layout measurement.
  readerSeams(harness).stopOwnTimer()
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
 * @example editorGroupTabs(harness) // => [{ column: 1, tabs: ['codebook · Application 1f2e3d4c'] }, …]
 */
function editorGroupTabs(harness: Harness) {
  return harness.groups.map((group) => ({
    column: group.viewColumn,
    tabs: group.tabs.map((tab) => tab.label),
  }))
}

/**
 * Says whether a tab label is the Application pane's, live or recorded.
 * @param label - A tab's label.
 * @returns `true` for `codebook · Application …` and `codebook · Recorded application`.
 * @example isApplicationTab('codebook · Recorded application') // => true
 */
function isApplicationTab(label: string): boolean {
  return (
    label.startsWith('codebook · Application') ||
    label === 'codebook · Recorded application'
  )
}

/**
 * Notes, at every tab and group event from now on, each state in which the Application pane's group holds another tab, and each state that shows the recorded Application, so a test asserts over the whole entry and not only its end.
 * @param harness - The harness whose editor is watched.
 * @returns The noted states, as `column: tab | tab` lines; the lists grow while the test runs.
 * @example const seen = watchApplicationGroup(harness); … assert.deepEqual(seen.covered, [])
 */
function watchApplicationGroup(harness: Harness) {
  const covered: string[] = []
  const recordedShown: string[] = []
  const note = (): void => {
    for (const group of harness.groups) {
      const labels = group.tabs.map((tab) => tab.label)
      const text = `${group.viewColumn}: ${labels.join(' | ')}`
      // The Application pane's group holding anything else is the cover the learner sees.
      if (labels.some(isApplicationTab) && labels.length > 1)
        if (covered.at(-1) !== text) covered.push(text)
      if (labels.includes('codebook · Recorded application'))
        if (recordedShown.at(-1) !== text) recordedShown.push(text)
    }
  }
  harness.editor.window.tabGroups.onDidChangeTabs(note)
  harness.editor.window.tabGroups.onDidChangeTabGroups(note)
  return { covered, recordedShown }
}

/**
 * Runs an agent's live run the way the native takes had it: the run starts while the reader is closed (the service admits it then), an agent's entry opens the closed reader while the run prepares, the run's lease takes the Application pane, and the reader's refresh enters Live.
 * @param harness - The harness, with the reader closed.
 * @returns The run's Application tab label (`codebook · Application` and the run's first eight characters) and the message the agent's entry was refused with, `undefined` when it was not.
 * @example const { applicationTab, entryRefusal } = await runAgentsLiveRunWhileReaderClosed(harness)
 */
async function runAgentsLiveRunWhileReaderClosed(harness: Harness) {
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
  // An agent's entry into the closed reader while the run still prepares (codebook_presentation's select of the closed Study); its refusal is part of what the test compares.
  const entryRefusal = await harness.reader
    .open(undefined, 'study', false, true)
    .then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : 'refused'),
    )
  await harness.controller.settle()
  await harness.reader.presentation.createViewport(
    runtimeId,
    () => {},
    () => {},
    'normal',
  )
  await readerSeams(harness).refresh()
  await harness.controller.settle()
  return {
    applicationTab: `codebook · Application ${runtimeId.slice(0, 8)}`,
    entryRefusal,
  }
}

for (const chatState of ['open', 'closed'] as const) {
  // Value: protects=Cycle 0162 N6 (native takes of Cursor 3.33.23): a live run an agent starts beside Cursor's Agent chat part while the closed reader still holds the replay it showed last never shows that replay over the run's Application: the reader opens on the run, the Application stands alone in its group and the source beside it; fails_when=the entry into the closed reader presents the remembered replay again, so its recorded source opens in the Application's group (Cursor's redirect beside the Agent part) and the pane turns into the Recorded application while the run prepares; no_claim=Cursor's own redirect rule for every column (redirectShowsBesideChatToLastActiveGroup models the observed cases); the agent's MCP calls (the reader's open stands for codebook_presentation's select); the run's own stop files and debugger reveals (the fake run reveals none)
  test(`in Cursor, a live run an agent starts while the closed reader still holds a replay never shows that replay over the run’s Application, the Agent chat ${chatState}`, async () => {
    // Arrange: the learner watched a saved replay beside the Agent chat part, then closed the Study; the replay stays the closed reader's.
    const { harness, chat } = await cursorBesideAgentChat()
    try {
      chat.focusTab()
      await harness.reader.openRecording(harness.studyId)
      await harness.controller.settle()
      await harness.reader.close()
      await harness.controller.settle()
      if (chatState === 'closed') chat.closeChatTab()
      else chat.focusTab()
      const seen = watchApplicationGroup(harness)

      // Act
      const { applicationTab, entryRefusal } =
        await runAgentsLiveRunWhileReaderClosed(harness)

      // Assert
      assert.deepEqual(
        {
          entryRefusal,
          covered: seen.covered,
          recordedShown: seen.recordedShown,
          applicationGroup: editorGroupTabs(harness).find((group) =>
            group.tabs.some(isApplicationTab),
          ),
          sourceBeside: editorGroupTabs(harness).find((group) =>
            group.tabs.includes('Captured-theme.ts'),
          )?.column,
        },
        {
          entryRefusal: undefined,
          covered: [],
          recordedShown: [],
          applicationGroup: { column: 1, tabs: [applicationTab] },
          sourceBeside: 2,
        },
      )
    } finally {
      await harness.close()
    }
  })
}

// Value: protects=the learner's own replay beside a live run (the native click route of Cycle 0162's take: Saved studies choice, then Recording, while the run is paused): a replay the learner opened after the run started is still the reader's when the closed Study opens again; fails_when=the N6 fix lets every entry into a closed reader drop the replay while a run is current, also one the learner chose beside that run; no_claim=Cursor's redirect beside the Agent part (no run Application is leased here); the playback position
test('in Cursor, a replay the learner opened beside the current run is shown again when the closed Study opens again', async () => {
  // Arrange: a live run is current (not stopped), the learner opens a saved replay beside it, then closes the Study.
  const { harness, chat } = await cursorBesideAgentChat()
  try {
    chat.focusTab()
    const receipt = harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: 'live',
    })
    await harness.service.record(receipt).preparation
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await harness.reader.close()
    await harness.controller.settle()

    // Act: the learner opens the Study again.
    await harness.reader.open()
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        recordingStudy: harness.controller.state().studyId,
        applicationGroup: editorGroupTabs(harness).find((group) =>
          group.tabs.some(isApplicationTab),
        ),
      },
      {
        recordingStudy: harness.studyId,
        applicationGroup: {
          column: 1,
          tabs: ['codebook · Recorded application'],
        },
      },
    )
  } finally {
    await harness.close()
  }
})
