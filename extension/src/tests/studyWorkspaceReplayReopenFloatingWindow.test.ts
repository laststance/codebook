import assert from 'node:assert/strict'
import { test } from 'node:test'

import { recordedReaderHarness } from './studyWorkspaceHarness'

/**
 * Reads a saved replay at a moment, as the learner does before closing the editor groups: opens the recording and seeks to the position.
 * @param harness - The recorded-reader harness.
 * @param positionMs - The moment to read; 100 ms is the recorded stop, 20 ms lies between recorded stops.
 * @example await readReplayAt(harness, 20)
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
 * Closes every tab of the main window's groups and every main group but the one the editor keeps, as View: Close All Editor Groups does in VS Code: the command acts on the main window's groups only, so the floating window and its tab stay.
 * @param harness - The recorded-reader harness.
 * @param floatingTab - The floating window's tab, which the command leaves open.
 * @example await closeMainWindowEditorGroups(harness, floating.tab)
 */
async function closeMainWindowEditorGroups(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
  floatingTab: (typeof harness.groups)[number]['tabs'][number],
): Promise<void> {
  const mainGroups = harness.groups.filter(
    (group) => !group.tabs.includes(floatingTab),
  )
  for (const tab of mainGroups.flatMap((group) => group.tabs))
    harness.closeTabByHand(tab)
  // The editor keeps the main part's last group and closes the others.
  for (const group of mainGroups.slice(1))
    await harness.editor.window.tabGroups.close(group, true)
}

/**
 * Finds the tab a file name labels, so a test can tell whether the learner's file stayed open.
 * @param harness - The recorded-reader harness.
 * @param label - The tab's label.
 * @returns The tab, or `undefined` when no group holds it.
 * @example findTab(harness, 'notes.ts') // => the floating window's tab
 */
function findTab(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
  label: string,
) {
  return harness.groups
    .flatMap((group) => group.tabs)
    .find((tab) => tab.label === label)
}

for (const keyboard of [
  { name: 'the Learning Outline holds the keyboard', inFloatingWindow: false },
  {
    name: 'the learner’s notes.ts in the floating window held the keyboard until the click',
    inFloatingWindow: true,
  },
]) {
  // Value: protects=the learner's Learning Outline click after View: Close All Editor Groups in VS Code with a floating window that holds the learner's own text tab: the main editor keeps one empty group (the command closes the main window's groups only), the click places the Application and the recorded source again in groups of the main window at the clicked item's moment, and notes.ts stays open in the floating window (Cycle 0161 defect N7: the retirement of the empty Application group waited for a group removal VS Code never makes and the click ended in "Timed out waiting for owned Codebook group removal" with readiness failed); fails_when=the main editor's only group beside a floating text window is not recognised as the main editor's last group, so the retirement waits for a removal the editor refuses to make, the replay fails, or the arrangement closes or moves the floating window's file; no_claim=VS Code's own Close All Editor Groups (closeTabByHand per tab and a closed empty group stand in for it), any pane in the floating window and the pixels of the placed source
  test(`in VS Code beside a floating window of a text tab, clicking a Learning Outline item after Close All Editor Groups places the replay again and keeps the floating window’s file open while ${keyboard.name}`, async () => {
    // Arrange: a saved replay is read at 20 ms beside a floating window that holds notes.ts; then the learner closes every tab of the main window, which keeps one empty group, and the floating window's tab stays.
    const harness = await recordedReaderHarness(true, true)
    try {
      await readReplayAt(harness, 20)
      const floating = harness.addFloatingEditorWindow(['notes.ts'])
      const floatingTab = findTab(harness, 'notes.ts')
      assert.ok(floatingTab)
      // The floating window's own group, kept to see that notes.ts is still in it, not in another group, after the click.
      const floatingGroup = harness.groups.find((group) =>
        group.tabs.includes(floatingTab),
      )
      assert.ok(floatingGroup)
      await closeMainWindowEditorGroups(harness, floatingTab)
      if (keyboard.inFloatingWindow) floating.focus(0)
      assert.deepEqual(editorGroupTabs(harness), [
        { column: 1, tabs: [] },
        { column: 2, tabs: ['notes.ts'] },
      ])

      // Act: the click on the item runs codebook.selectLearningItem, which calls select.
      await harness.reader.select('repository/interface/theme')
      await harness.controller.settle()

      // Assert: the replay is ready at the clicked moment, the Application and the recorded source stand in groups of the main window, and notes.ts stays open in the floating window.
      assert.deepEqual(
        {
          replay: replayAfterEntry(harness),
          floatingGroupStillHoldsTab:
            harness.groups.includes(floatingGroup) &&
            floatingGroup.tabs.includes(floatingTab),
          groups: editorGroupTabs(harness),
        },
        {
          replay: {
            readiness: 'ready',
            presentedMs: 100,
            reason: undefined,
            errors: [],
            sourceVisible: true,
          },
          floatingGroupStillHoldsTab: true,
          // The floating window's group is renumbered from column 2 to column 3 by the placed groups before it.
          groups: [
            { column: 1, tabs: ['codebook · Recorded application'] },
            { column: 2, tabs: ['Captured-source.mts'] },
            { column: 3, tabs: ['notes.ts'] },
          ],
        },
      )
    } finally {
      await harness.close()
    }
  })
}

// Value: protects=Cursor's Agent chat part beside the main editor after View: Close All Editor Groups, which the fix for a floating text window in VS Code must not change: the click places the Application alone in a group, the recorded source in a group of its own and leaves the chat part's group last; fails_when=the main editor's only group beside the chat part is no longer recognised as the last group, or a floating-window rule counts the chat part's group as a window of text tabs; no_claim=Cursor's own focus handling (the model of 3.30.14 stands in for it) and the pixels of the placed source
test('in Cursor beside the Agent chat part, clicking a Learning Outline item after Close All Editor Groups still places the Application alone and the recorded source below it', async () => {
  // Arrange: a saved replay is read at 20 ms beside Cursor's Agent chat part; then the learner closes every tab of the main editor and the chat input has the keyboard.
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Cursor')
    harness.closeEmptiedGroupAtInsertion()
    harness.redirectShowsBesideChatToLastActiveGroup()
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    const chat = harness.addSeparateEditorPart()
    harness.leaveEmptyGroup(1)
    await readReplayAt(harness, 20)
    const mainGroups = harness.groups.filter(
      (group) => !group.tabs.includes(chat.tab),
    )
    await harness.editor.window.tabGroups.close(
      mainGroups.flatMap((group) => group.tabs),
      true,
    )
    for (const group of harness.groups.filter(
      (candidate) =>
        !candidate.tabs.includes(chat.tab) &&
        !candidate.tabs.length &&
        !candidate.locked,
    ))
      await harness.editor.window.tabGroups.close(group, true)
    chat.focusTab()

    // Act: the click on the item runs codebook.selectLearningItem, which calls select.
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()

    // Assert: the Application stands alone, the source has a group of its own below it, the chat part's group is last and the replay is ready at the clicked moment.
    assert.deepEqual(
      {
        replay: replayAfterEntry(harness),
        groups: editorGroupTabs(harness),
      },
      {
        replay: {
          readiness: 'ready',
          presentedMs: 100,
          reason: undefined,
          errors: [],
          sourceVisible: true,
        },
        groups: [
          { column: 1, tabs: ['codebook · Recorded application'] },
          { column: 2, tabs: ['Captured-source.mts'] },
          { column: 3, tabs: ['New Agent'] },
        ],
      },
    )
  } finally {
    await harness.close()
  }
})
