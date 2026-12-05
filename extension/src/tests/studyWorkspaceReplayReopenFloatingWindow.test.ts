import assert from 'node:assert/strict'
import { test } from 'node:test'

import { recordedReaderHarness } from './studyWorkspaceHarness'
import { reachHeldPoint } from './utils/reachHeldPoint'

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
 * Closes every tab of the main window's groups and every main group but the one the editor keeps, leaving the floating window and its tab as they are: the main editor's one empty group beside a floating text group. VS Code 1.149.0's View: Close All Editor Groups closes the floating window too (takes vscode-close-all-editor-groups-*, read by studyWorkspaceHostTraceFloatingWindow.test.ts), so this helper is not that command; it builds the shape the N7 fix reads (Cycle 0161: the main editor's last group beside a floating window of one group).
 * @param harness - The recorded-reader harness.
 * @param floatingTab - The floating window's tab, which stays open.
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
  // Value: protects=the learner's Learning Outline click in VS Code while the main editor keeps one empty group beside a floating window that holds the learner's own text tab: the click places the Application and the recorded source again in groups of the main window at the clicked item's moment, and notes.ts stays open in the floating window (Cycle 0161 defect N7: the retirement of the empty Application group waited for a group removal VS Code never makes and the click ended in "Timed out waiting for owned Codebook group removal" with readiness failed); fails_when=the main editor's only group beside a floating text window is not recognised as the main editor's last group, so the retirement waits for a removal the editor refuses to make, the replay fails, or the arrangement closes or moves the floating window's file; no_claim=VS Code's own Close All Editor Groups, which closes the floating window too (takes of 2026-12-05; closeTabByHand per main tab and a closed empty main group build the shape instead), any pane in the floating window and the pixels of the placed source
  test(`in VS Code beside a floating window of a text tab, clicking a Learning Outline item while the main editor keeps one empty group places the replay again and keeps the floating window’s file open while ${keyboard.name}`, async () => {
    // Arrange: a saved replay is read at 20 ms beside a floating window that holds notes.ts; then every tab of the main window closes, the main editor keeps one empty group, and the floating window's tab stays.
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

/**
 * Closes the main window's tabs with their close buttons until only the Application's group is left, empty: the captured source first, whose emptied group VS Code removes while the main editor holds another group (the fixture's own empty group goes the same way), then the Recorded application tab, whose group stays because the editor keeps a part's last group (native takes of 2026-12-05, VS Code 1.149.0: the tab's close left column 1 empty with no group event). The floating window's groups and tabs are not touched.
 * @param harness - The recorded-reader harness, its replay shown in the main window.
 * @param floatingLabels - The floating window's tab labels, which name the groups to leave alone.
 * @example await closeMainWindowTabsByHand(harness, ['notes.ts', 'readme.md']) // column 1 is the Application's group, empty; the floating window's two groups follow
 */
async function closeMainWindowTabsByHand(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
  floatingLabels: string[],
): Promise<void> {
  const sourceTab = findTab(harness, 'Captured-source.mts')
  assert.ok(sourceTab)
  const applicationTab = findTab(harness, 'codebook · Recorded application')
  assert.ok(applicationTab)
  const floatingTabs = floatingLabels.map((label) => findTab(harness, label))
  harness.closeTabByHand(sourceTab)
  // VS Code removes a group whose last tab closed while its part holds another group.
  for (const group of harness.groups.filter(
    (candidate) =>
      !candidate.tabs.includes(applicationTab) &&
      !candidate.tabs.some((tab) => floatingTabs.includes(tab)),
  ))
    await harness.editor.window.tabGroups.close(group, true)
  harness.closeTabByHand(applicationTab)
}

/**
 * Finds each floating group and its tab by the tab's label, kept before the act so that a test can tell afterwards whether every file stayed in its own group.
 * @param harness - The recorded-reader harness.
 * @param labels - The floating window's tab labels, one per group.
 * @returns One entry per label: the group object and its tab.
 * @example const kept = floatingGroupsOf(harness, ['notes.ts', 'readme.md'])
 */
function floatingGroupsOf(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
  labels: string[],
) {
  return labels.map((label) => {
    const tab = findTab(harness, label)
    assert.ok(tab)
    const group = harness.groups.find((candidate) =>
      candidate.tabs.includes(tab),
    )
    assert.ok(group)
    return { group, tab }
  })
}

/**
 * Tells whether every floating group kept before the act is still listed and still holds its own tab; a file moved into another group, or a closed floating group, answers `false`.
 * @param harness - The recorded-reader harness.
 * @param kept - What {@link floatingGroupsOf} returned before the act.
 * @returns `true` when each group object is still a group of the editor and holds its tab.
 * @example floatingGroupsStillHoldTabs(harness, kept) // => true after the replay was placed again in the main window
 */
function floatingGroupsStillHoldTabs(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
  kept: ReturnType<typeof floatingGroupsOf>,
): boolean {
  return kept.every(
    ({ group, tab }) =>
      harness.groups.includes(group) && group.tabs.includes(tab),
  )
}

/**
 * Counts, from now on, the reader's requests to close the main window's emptied first group as a whole group, so a test states that the retirement asked the editor to close nothing: VS Code keeps a part's last group, so a request the reader does not wait for leaves the same layout as no request.
 * @param harness - The recorded-reader harness, its main window's first group emptied.
 * @returns A reader of the number of such requests so far.
 * @example const emptiedGroupCloseRequests = countEmptiedMainGroupCloseRequests(harness); … emptiedGroupCloseRequests() // => 0
 */
function countEmptiedMainGroupCloseRequests(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
): () => number {
  const tabGroups = harness.editor.window.tabGroups
  const close = tabGroups.close
  let requests = 0
  tabGroups.close = async (target, preserveFocus) => {
    // A whole-group request for column 1 while it holds no tab is the close the editor never performs for the main window's last group.
    if (
      !Array.isArray(target) &&
      target.viewColumn === 1 &&
      !target.tabs.length
    )
      requests += 1
    return close(target, preserveFocus)
  }
  return () => requests
}

for (const keyboard of [
  {
    name: 'the main window holds the keyboard',
    clicksFromFloatingWindow: false,
  },
  {
    name: 'the learner’s notes.ts in the floating window held the keyboard until the click',
    clicksFromFloatingWindow: true,
  },
]) {
  // Value: protects=the learner's Learning Outline click in VS Code after only the main window's Recorded application tab was closed beside a floating window of two groups with the learner's text tabs (Cycle 0162 defect N9, native takes of 2026-12-05 on VS Code 1.149.0): the main editor keeps its one group, empty, the click places the Application and the recorded source again in groups of the main window at the clicked item's moment, and notes.ts and readme.md stay in their own floating groups; fails_when=the main editor's one empty group beside two floating groups is not recognised as the main editor's last group, so its retirement asks for a close VS Code accepts and never performs and the click ends in "Timed out waiting for owned Codebook group removal" with readiness failed, or the arrangement closes, merges or moves a floating group's file; no_claim=VS Code's own focus events (clickMainWindowView stands in for the click that brings the keyboard back from the floating window, modelled from 1.149.0's EditorParts.onDidFocusInWindow, with no native take of that step), the move of the captured source into the floating window that the native take used (its tab is closed by hand here instead), panes in the floating window and the pixels of the placed source
  test(`in VS Code beside a floating window of two groups, clicking a Learning Outline item after the Recorded application tab was closed plays the replay again and keeps both floating files open while ${keyboard.name}`, async () => {
    // Arrange: a saved replay is read at 20 ms beside a floating window that holds notes.ts and readme.md in two groups; the learner closes the main window's tabs, the Recorded application tab last, and the main editor keeps its one group, empty.
    const harness = await recordedReaderHarness(true, true)
    try {
      await readReplayAt(harness, 20)
      const floating = harness.addFloatingEditorWindow([
        'notes.ts',
        'readme.md',
      ])
      const kept = floatingGroupsOf(harness, ['notes.ts', 'readme.md'])
      await closeMainWindowTabsByHand(harness, ['notes.ts', 'readme.md'])
      if (keyboard.clicksFromFloatingWindow) {
        floating.focus(0)
        // The click on the Learning Outline item takes the keyboard from notes.ts into a view of the main window.
        floating.clickMainWindowView()
      }
      assert.deepEqual(editorGroupTabs(harness), [
        { column: 1, tabs: [] },
        { column: 2, tabs: ['notes.ts'] },
        { column: 3, tabs: ['readme.md'] },
      ])

      // Act: the click on the item runs codebook.selectLearningItem, which calls select.
      await harness.reader.select('repository/interface/theme')
      await harness.controller.settle()

      // Assert: the replay is ready at the clicked moment, the Application and the recorded source stand in groups of the main window, and both floating files stay in their own groups.
      assert.deepEqual(
        {
          replay: replayAfterEntry(harness),
          floatingGroupsStillHoldTabs: floatingGroupsStillHoldTabs(
            harness,
            kept,
          ),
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
          floatingGroupsStillHoldTabs: true,
          // The floating window's groups are renumbered from columns 2 and 3 to 3 and 4 by the placed groups before them.
          groups: [
            { column: 1, tabs: ['codebook · Recorded application'] },
            { column: 2, tabs: ['Captured-source.mts'] },
            { column: 3, tabs: ['notes.ts'] },
            { column: 4, tabs: ['readme.md'] },
          ],
        },
      )
    } finally {
      await harness.close()
    }
  })
}

// Value: protects=the learner's Reload saved recording in VS Code after only the main window's Recorded application tab was closed beside a floating window of two groups (Cycle 0162 defect N9: after the timeout the button produced no editor-group event in the native take): the recording is shown again in groups of the main window at the moment the learner was reading, and both floating files stay in their own groups; fails_when=the reload's retirement of the main editor's one empty group asks for a close VS Code never performs and the reload ends in "Timed out waiting for owned Codebook group removal", or a floating group's file is closed or moved; no_claim=the Playback details button's own pixels and click (reader.action stands in for it), VS Code's focus events and panes in the floating window
test('in VS Code beside a floating window of two groups, Reload saved recording after the Recorded application tab was closed shows the recording again and keeps both floating files open', async () => {
  // Arrange: a saved replay is read at 20 ms beside a floating window that holds notes.ts and readme.md in two groups; the learner closes the main window's tabs, the Recorded application tab last.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 20)
    harness.addFloatingEditorWindow(['notes.ts', 'readme.md'])
    const kept = floatingGroupsOf(harness, ['notes.ts', 'readme.md'])
    await closeMainWindowTabsByHand(harness, ['notes.ts', 'readme.md'])

    // Act: the learner presses Reload saved recording in Playback details.
    await harness.reader.action('reload-recording')
    await harness.controller.settle()

    // Assert: the recording is ready at the moment read before, in groups of the main window, and both floating files stay in their own groups.
    assert.deepEqual(
      {
        replay: replayAfterEntry(harness),
        floatingGroupsStillHoldTabs: floatingGroupsStillHoldTabs(harness, kept),
        groups: editorGroupTabs(harness),
      },
      {
        replay: {
          readiness: 'ready',
          presentedMs: 20,
          reason: undefined,
          errors: [],
          sourceVisible: true,
        },
        floatingGroupsStillHoldTabs: true,
        groups: [
          { column: 1, tabs: ['codebook · Recorded application'] },
          { column: 2, tabs: ['Captured-source.mts'] },
          { column: 3, tabs: ['notes.ts'] },
          { column: 4, tabs: ['readme.md'] },
        ],
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the same Learning Outline click beside a floating window of three groups, so the rule that recognises the main editor's one empty group counts no fixed number of floating groups (Cycle 0162 defect N9, native check V2's shape); fails_when=the main editor's last group is recognised beside two floating groups only and a third makes the retirement wait for a removal VS Code never makes, or a floating group's file is closed or moved; no_claim=VS Code's own focus events, a second floating window and panes in the floating window
test('in VS Code beside a floating window of three groups, clicking a Learning Outline item after the Recorded application tab was closed plays the replay again and keeps the three floating files open', async () => {
  // Arrange: a saved replay is read at 20 ms beside a floating window that holds notes.ts, readme.md and todo.md in three groups; the learner closes the main window's tabs, the Recorded application tab last.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 20)
    harness.addFloatingEditorWindow(['notes.ts', 'readme.md', 'todo.md'])
    const kept = floatingGroupsOf(harness, ['notes.ts', 'readme.md', 'todo.md'])
    await closeMainWindowTabsByHand(harness, [
      'notes.ts',
      'readme.md',
      'todo.md',
    ])
    assert.deepEqual(editorGroupTabs(harness), [
      { column: 1, tabs: [] },
      { column: 2, tabs: ['notes.ts'] },
      { column: 3, tabs: ['readme.md'] },
      { column: 4, tabs: ['todo.md'] },
    ])

    // Act: the click on the item runs codebook.selectLearningItem, which calls select.
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()

    // Assert: the replay is ready at the clicked moment and the three floating files stay in their own groups after the placed ones.
    assert.deepEqual(
      {
        replay: replayAfterEntry(harness),
        floatingGroupsStillHoldTabs: floatingGroupsStillHoldTabs(harness, kept),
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
        floatingGroupsStillHoldTabs: true,
        groups: [
          { column: 1, tabs: ['codebook · Recorded application'] },
          { column: 2, tabs: ['Captured-source.mts'] },
          { column: 3, tabs: ['notes.ts'] },
          { column: 4, tabs: ['readme.md'] },
          { column: 5, tabs: ['todo.md'] },
        ],
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a shape whose layout read cannot tell which part answered, kept as it was: in VS Code the main editor holds two groups (the Application's, emptied by the learner's close of the Recorded application tab and kept by `workbench.editor.closeEmptyGroups` off, and the captured source's) beside a floating window of one group whose notes.ts holds the keyboard, so the read answers one group, the floating window's; the Learning Outline click still closes the emptied group, which VS Code removes because the main editor has another, and places the replay again; fails_when=a count rule over the listed groups takes the read's one group for the main editor's (three groups, a read of one) and keeps the emptied group in place, so a leftover empty group stays in the main window or the placement fails; no_claim=VS Code's own focus events, the setting itself (the fake keeps a group its last tab left) and the pixels of the placed source
test('in VS Code beside a floating window of one group whose notes.ts holds the keyboard, clicking a Learning Outline item closes the emptied Application group that stands beside the captured source’s group and places the replay again', async () => {
  // Arrange: a saved replay is read at 20 ms; the main editor keeps the Application's group and the captured source's; a floating window holds notes.ts; the learner closes only the Recorded application tab, whose group stays, empty, and then types in notes.ts.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 20)
    const floating = harness.addFloatingEditorWindow(['notes.ts'])
    const kept = floatingGroupsOf(harness, ['notes.ts'])
    // The fixture's own empty main group is no part of the shape.
    for (const group of harness.groups.filter(
      (candidate) => !candidate.tabs.length,
    ))
      await harness.editor.window.tabGroups.close(group, true)
    const applicationTab = findTab(harness, 'codebook · Recorded application')
    assert.ok(applicationTab)
    const emptiedGroup = harness.groups.find((group) =>
      group.tabs.includes(applicationTab),
    )
    assert.ok(emptiedGroup)
    harness.closeTabByHand(applicationTab)
    floating.focus(0)
    assert.deepEqual(editorGroupTabs(harness), [
      { column: 1, tabs: [] },
      { column: 2, tabs: ['Captured-source.mts'] },
      { column: 3, tabs: ['notes.ts'] },
    ])

    // Act: the entry runs while notes.ts keeps the keyboard, as an agent's open of the item does; it calls select.
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()

    // Assert: the emptied group is gone from the editor, the replay is ready at the item's moment in two groups of the main window, and notes.ts stays in its floating group.
    assert.deepEqual(
      {
        replay: replayAfterEntry(harness),
        emptiedGroupStillListed: harness.groups.includes(emptiedGroup),
        floatingGroupsStillHoldTabs: floatingGroupsStillHoldTabs(harness, kept),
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
        emptiedGroupStillListed: false,
        floatingGroupsStillHoldTabs: true,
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

// Generated by the /gstack-ship coverage audit (Cycle 0162, pass 1).
// Value: protects=the click's retirement of the emptied Application group when VS Code names the main first group but notes.ts is the active text editor;
// fails_when=an active text editor stops marking a stale name, so the floating window's read of one group counts as the main editor's and the emptied group stays;
// why_new=the neighbouring test also names the floating group, so each name clause could fail alone unnoticed; seam=none;
// no_claim=VS Code's own timing of the name (a retained editor report stands in for it) and the pixels of the placed source
test('in VS Code beside a floating window of one group, clicking a Learning Outline item while the editor still names the emptied first group and notes.ts is the active text editor closes the emptied group and places the replay again', async () => {
  // Arrange: a saved replay is read at 20 ms; the main editor keeps the Application's group and the captured source's; a floating window holds notes.ts; the learner closes only the Recorded application tab, types in notes.ts, and the editor names column 1 again while notes.ts stays the active text editor.
  const harness = await recordedReaderHarness(true, true)
  let releaseRetainedEditor = (): void => {}
  try {
    await readReplayAt(harness, 20)
    const floating = harness.addFloatingEditorWindow(['notes.ts'])
    const kept = floatingGroupsOf(harness, ['notes.ts'])
    // The fixture's own empty main group is no part of the shape.
    for (const group of harness.groups.filter(
      (candidate) => !candidate.tabs.length,
    ))
      await harness.editor.window.tabGroups.close(group, true)
    const applicationTab = findTab(harness, 'codebook · Recorded application')
    assert.ok(applicationTab)
    const emptiedGroup = harness.groups.find((group) =>
      group.tabs.includes(applicationTab),
    )
    assert.ok(emptiedGroup)
    harness.closeTabByHand(applicationTab)
    floating.focus(0)
    releaseRetainedEditor = harness.reportGroupWithRetainedEditor(1)
    assert.deepEqual(
      {
        groups: editorGroupTabs(harness),
        namedColumn: harness.editor.window.tabGroups.activeTabGroup.viewColumn,
        activeTextEditorFile:
          harness.editor.window.activeTextEditor?.document.uri.path
            .split('/')
            .at(-1),
      },
      {
        groups: [
          { column: 1, tabs: [] },
          { column: 2, tabs: ['Captured-source.mts'] },
          { column: 3, tabs: ['notes.ts'] },
        ],
        namedColumn: 1,
        activeTextEditorFile: 'notes.ts',
      },
    )

    // Act: the entry runs while the floating window answers the layout read; it calls select.
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()

    // Assert: the emptied group is gone from the editor, the replay is ready at the item's moment in two groups of the main window, and notes.ts stays in its floating group.
    assert.deepEqual(
      {
        replay: replayAfterEntry(harness),
        emptiedGroupStillListed: harness.groups.includes(emptiedGroup),
        floatingGroupsStillHoldTabs: floatingGroupsStillHoldTabs(harness, kept),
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
        emptiedGroupStillListed: false,
        floatingGroupsStillHoldTabs: true,
        groups: [
          { column: 1, tabs: ['codebook · Recorded application'] },
          { column: 2, tabs: ['Captured-source.mts'] },
          { column: 3, tabs: ['notes.ts'] },
        ],
      },
    )
  } finally {
    releaseRetainedEditor()
    await harness.close()
  }
})

// Value: protects=a chat part's stale group name kept out of the rule for VS Code's floating window: beside Cursor's Agent chat part the main editor holds two groups (the Application's, emptied by the learner's close of the Recorded application tab, and the captured source's), the chat input has the keyboard, so a layout read answers the chat part's one group, and Cursor still names the emptied first group because a click into the chat renames no group; the Learning Outline click still closes the emptied group and places the replay again with the chat part's group last; fails_when=the named first group with no active text editor is taken as proof that the main editor answered the read although a chat part's group is listed, so the emptied group is kept in place although the main editor has another group, and a leftover empty group stays or the placement fails; no_claim=Cursor's own focus handling (the model of 3.30.14 stands in for it) and the pixels of the placed source
test('in Cursor beside the Agent chat part whose input holds the keyboard, clicking a Learning Outline item closes the emptied Application group that Cursor still names beside the captured source’s group and places the replay again', async () => {
  // Arrange: a saved replay is read at 20 ms beside Cursor's Agent chat part; the learner closes only the Recorded application tab, whose group stays, empty and still named, and then types in the chat.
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
    const applicationTab = findTab(harness, 'codebook · Recorded application')
    assert.ok(applicationTab)
    const emptiedGroup = harness.groups.find((group) =>
      group.tabs.includes(applicationTab),
    )
    assert.ok(emptiedGroup)
    harness.closeTabByHand(applicationTab)
    chat.focus()
    assert.deepEqual(
      {
        groups: editorGroupTabs(harness),
        namedColumn: harness.editor.window.tabGroups.activeTabGroup.viewColumn,
        activeTextEditor: harness.editor.window.activeTextEditor,
      },
      {
        groups: [
          { column: 1, tabs: [] },
          { column: 2, tabs: ['Captured-source.mts'] },
          { column: 3, tabs: ['New Agent'] },
        ],
        namedColumn: 1,
        activeTextEditor: undefined,
      },
    )

    // Act: the click on the item runs codebook.selectLearningItem, which calls select.
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()

    // Assert: the emptied group is gone from the editor, the replay is ready at the item's moment in two groups of the main editor, and the chat part's group is last.
    assert.deepEqual(
      {
        replay: replayAfterEntry(harness),
        emptiedGroupStillListed: harness.groups.includes(emptiedGroup),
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
        emptiedGroupStillListed: false,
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

// Value: protects=the learner's Learning Outline click in VS Code after the main window's Recorded application tab was closed beside a floating window of two groups, when the learner closes one floating group while Codebook reads the editor layout for the empty Application group's retirement (Cycle 0162 review round, CodeRabbit CLI: a count read across a change of the groups): the layout is read once more for the groups that remain, the replay plays again in the main window and notes.ts stays in its floating group; fails_when=a change of the listed groups during the read is answered with the close VS Code never performs for a part's last group, so the click ends in "Timed out waiting for owned Codebook group removal", or the earlier count is taken for the new grid without a second read (the checks list then holds one entry); no_claim=VS Code's own timing of a group close against a layout read (a held read stands in for it, armed inside the retirement's own check); the pixels of the placed source
test('in VS Code beside a floating window of two groups, a floating group the learner closes while Codebook reads the editor layout still lets the Learning Outline click play the replay again', async () => {
  // Arrange: a saved replay is read at 20 ms beside a floating window of notes.ts and readme.md; the main window's tabs close, the Recorded application tab last; the retirement's layout read waits while the learner closes readme.md's floating group.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 20)
    harness.addFloatingEditorWindow(['notes.ts', 'readme.md'])
    const kept = floatingGroupsOf(harness, ['notes.ts'])
    const [closedDuringRead] = floatingGroupsOf(harness, ['readme.md'])
    assert.ok(closedDuringRead)
    await closeMainWindowTabsByHand(harness, ['notes.ts', 'readme.md'])
    const isOnlyMainEditorGroup = harness.reader['isOnlyMainEditorGroup'].bind(
      harness.reader,
    )
    let readHeld = false
    // The rereads argument of each check: the first comes from the retirement, a second only from the read once more.
    const checks: (number | undefined)[] = []
    harness.reader['isOnlyMainEditorGroup'] = async (
      group: Parameters<typeof isOnlyMainEditorGroup>[0],
      rereads?: number,
    ) => {
      checks.push(rereads)
      // Only the retirement's first check waits; its read once more answers at once.
      if (readHeld) return isOnlyMainEditorGroup(group, rereads)
      readHeld = true
      const read = harness.holdNextCommand('vscode.getEditorLayout')
      const answer = isOnlyMainEditorGroup(group, rereads)
      try {
        await reachHeldPoint(
          read.started,
          'the editor layout read of the retirement’s first check',
          answer,
        )
        // The learner closes readme.md; VS Code removes the floating group its last tab left (takes of 2026-12-05).
        harness.closeTabByHand(closedDuringRead.tab)
        const emptied = harness.groups.find(
          (candidate) => candidate.viewColumn !== 1 && !candidate.tabs.length,
        )
        assert.ok(emptied)
        await harness.editor.window.tabGroups.close(emptied, true)
      } finally {
        // A failed step above still lets the held layout read answer, so the check and the click end.
        read.release()
      }
      return answer
    }

    // Act: the click on the item runs codebook.selectLearningItem, which calls select.
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()

    // Assert: the layout was read once more, the replay is ready at the clicked moment in groups of the main window, and notes.ts stays in its own floating group.
    assert.deepEqual(
      {
        readHeld,
        checks,
        replay: replayAfterEntry(harness),
        floatingGroupsStillHoldTabs: floatingGroupsStillHoldTabs(harness, kept),
        groups: editorGroupTabs(harness),
      },
      {
        readHeld: true,
        checks: [undefined, 0],
        replay: {
          readiness: 'ready',
          presentedMs: 100,
          reason: undefined,
          errors: [],
          sourceVisible: true,
        },
        floatingGroupsStillHoldTabs: true,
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

// Value: protects=the Learning Outline click beside a floating window of two groups when the learner closes a floating group during Codebook's layout read and the editor answers that change with new objects for every group, as Cursor does (Cycle 0162 ship review, Codex P2-5): the read once more is asked for the emptied Application group as the editor lists it now, so the replay plays again; fails_when=the read once more is asked with the group object of before the change, which is no group of the editor any more, so the check answers false, the retirement asks for the close the editor never performs and the click ends in "Timed out waiting for owned Codebook group removal"; no_claim=which hosts rebuild group objects at a floating group's close (replaceGroupObjectsOnTabChanges stands in for Cursor's rebuild beside VS Code's floating window); the pixels of the placed source
test('in VS Code beside a floating window of two groups, a floating group closed during Codebook’s layout read with every group given a new object still lets the Learning Outline click play the replay again', async () => {
  // Arrange: as above, and the editor gives every group a new object when the learner closes readme.md during the retirement's held layout read.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 20)
    harness.addFloatingEditorWindow(['notes.ts', 'readme.md'])
    const [closedDuringRead] = floatingGroupsOf(harness, ['readme.md'])
    assert.ok(closedDuringRead)
    await closeMainWindowTabsByHand(harness, ['notes.ts', 'readme.md'])
    const isOnlyMainEditorGroup = harness.reader['isOnlyMainEditorGroup'].bind(
      harness.reader,
    )
    const checks: (number | undefined)[] = []
    harness.reader['isOnlyMainEditorGroup'] = async (
      group: Parameters<typeof isOnlyMainEditorGroup>[0],
      rereads?: number,
    ) => {
      checks.push(rereads)
      // Only the retirement's first check waits; its read once more answers at once.
      if (checks.length > 1) return isOnlyMainEditorGroup(group, rereads)
      const read = harness.holdNextCommand('vscode.getEditorLayout')
      const answer = isOnlyMainEditorGroup(group, rereads)
      try {
        await reachHeldPoint(
          read.started,
          'the editor layout read of the retirement’s first check',
          answer,
        )
        // From here on every tab and group change gives every group a new object.
        harness.replaceGroupObjectsOnTabChanges()
        harness.closeTabByHand(closedDuringRead.tab)
        const emptied = harness.groups.find(
          (candidate) => candidate.viewColumn !== 1 && !candidate.tabs.length,
        )
        assert.ok(emptied)
        await harness.editor.window.tabGroups.close(emptied, true)
      } finally {
        // A failed step above still lets the held layout read answer, so the check and the click end.
        read.release()
      }
      return answer
    }

    // Act: the click on the item runs codebook.selectLearningItem, which calls select.
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()

    // Assert: the layout was read once more, the replay is ready at the clicked moment and notes.ts keeps its floating group.
    assert.deepEqual(
      {
        checks,
        replay: replayAfterEntry(harness),
        groups: editorGroupTabs(harness),
      },
      {
        checks: [undefined, 0],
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
          { column: 3, tabs: ['notes.ts'] },
        ],
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the Learning Outline click beside a floating window of two groups when the keyboard goes into the floating window and back to the main window while Codebook reads the editor layout (Cycle 0162 ship review, Codex P2-6): beside three or more groups the count proves the main editor's grid only through where the keyboard is, so the layout is read once more and the replay plays again; fails_when=only the listed groups are compared before and after the read, so a keyboard round trip that is back before the answer leaves a count the editor may have taken for the floating window trusted without a second read; no_claim=the stale count itself (the fake editor answers a held read for the keyboard at its release, so only the second read shows here); VS Code's own focus events (floating.focus and clickMainWindowView stand in for them); the pixels of the placed source
test('in VS Code beside a floating window of two groups, a keyboard round trip into the floating window during Codebook’s layout read makes the read once more before the Learning Outline click plays the replay again', async () => {
  // Arrange: as above; while the retirement's layout read is held, the keyboard goes to readme.md in the floating window and back to a view of the main window.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 20)
    const floating = harness.addFloatingEditorWindow(['notes.ts', 'readme.md'])
    const kept = floatingGroupsOf(harness, ['notes.ts', 'readme.md'])
    await closeMainWindowTabsByHand(harness, ['notes.ts', 'readme.md'])
    const isOnlyMainEditorGroup = harness.reader['isOnlyMainEditorGroup'].bind(
      harness.reader,
    )
    const checks: (number | undefined)[] = []
    harness.reader['isOnlyMainEditorGroup'] = async (
      group: Parameters<typeof isOnlyMainEditorGroup>[0],
      rereads?: number,
    ) => {
      checks.push(rereads)
      // Only the retirement's first check waits; its read once more answers at once.
      if (checks.length > 1) return isOnlyMainEditorGroup(group, rereads)
      const read = harness.holdNextCommand('vscode.getEditorLayout')
      const answer = isOnlyMainEditorGroup(group, rereads)
      try {
        await reachHeldPoint(
          read.started,
          'the editor layout read of the retirement’s first check',
          answer,
        )
        floating.focus(1)
        floating.clickMainWindowView()
      } finally {
        // A failed step above still lets the held layout read answer, so the check and the click end.
        read.release()
      }
      return answer
    }

    // Act: the click on the item runs codebook.selectLearningItem, which calls select.
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()

    // Assert: the layout was read once more, the replay is ready at the clicked moment and both floating files keep their groups.
    assert.deepEqual(
      {
        checks,
        replay: replayAfterEntry(harness),
        floatingGroupsStillHoldTabs: floatingGroupsStillHoldTabs(harness, kept),
        groups: editorGroupTabs(harness),
      },
      {
        checks: [undefined, 0],
        replay: {
          readiness: 'ready',
          presentedMs: 100,
          reason: undefined,
          errors: [],
          sourceVisible: true,
        },
        floatingGroupsStillHoldTabs: true,
        groups: [
          { column: 1, tabs: ['codebook · Recorded application'] },
          { column: 2, tabs: ['Captured-source.mts'] },
          { column: 3, tabs: ['notes.ts'] },
          { column: 4, tabs: ['readme.md'] },
        ],
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a bounded check of the empty Application group beside a floating window (Cycle 0162 ship review, specialist testing and Codex P2-9): when the editor changes during the first layout read and again during the read once more (here the keyboard goes into the floating window and back each time), the check gives up after that second read and answers inconclusive, which authorizes no close (Cycle 0162 ship review pass 2); fails_when=the read once more reads again without bound, a count read across a change is trusted, or the exhausted check answers false, which the retirement takes for a close; no_claim=the retirement that follows the answer (not run here: the check is asked directly; the next test runs it through the click); a group closed during both reads (a close starts the reader's own retirement, whose read would take the held one); VS Code's own focus events (floating.focus and clickMainWindowView stand in for them)
test('in VS Code beside a floating window of two groups, the emptied Application group’s check gives up after one read more when the editor changes during both reads', async () => {
  // Arrange: the main window's tabs are closed beside a floating window of notes.ts and readme.md; each check's layout read is held while the keyboard goes into the floating window and back.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 20)
    const floating = harness.addFloatingEditorWindow(['notes.ts', 'readme.md'])
    await closeMainWindowTabsByHand(harness, ['notes.ts', 'readme.md'])
    const emptied = harness.editor.window.tabGroups.all.find(
      (candidate) => candidate.viewColumn === 1 && !candidate.tabs.length,
    )
    assert.ok(emptied)
    const isOnlyMainEditorGroup = harness.reader['isOnlyMainEditorGroup'].bind(
      harness.reader,
    )
    const checks: (number | undefined)[] = []
    harness.reader['isOnlyMainEditorGroup'] = async (
      group: Parameters<typeof isOnlyMainEditorGroup>[0],
      rereads?: number,
    ) => {
      // A retirement the reader starts by itself asks without a count: it is no part of the check under test and goes through untouched.
      if (rereads === undefined) return isOnlyMainEditorGroup(group)
      checks.push(rereads)
      const read = harness.holdNextCommand('vscode.getEditorLayout')
      const answer = isOnlyMainEditorGroup(group, rereads)
      try {
        await reachHeldPoint(
          read.started,
          'the editor layout read of the emptied group’s check',
          answer,
        )
        // The keyboard goes to readme.md in the floating window and back to a view of the main window during each read.
        floating.focus(1)
        floating.clickMainWindowView()
      } finally {
        // A failed step above still lets the held layout read answer, so the check ends.
        read.release()
      }
      return answer
    }

    // Act: the retirement's check is asked for the emptied Application group, with its one read more; the fake editor's group has an optional isActive, so it is passed as the check's own parameter type.
    const isOnly = await harness.reader['isOnlyMainEditorGroup'](
      emptied as unknown as Parameters<typeof isOnlyMainEditorGroup>[0],
      1,
    )

    // Assert: two checks ran, each with its own read, and the second gave up.
    assert.deepEqual(
      { isOnly, checks },
      { isOnly: 'inconclusive', checks: [1, 0] },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the Learning Outline click beside a floating window of two groups when the editor changes during the emptied Application group's layout read and again during the read once more (Cycle 0162 ship review pass 2, Codex: an inconclusive read authorizes a close): the retirement closes nothing and waits for no removal, and the replay plays again; fails_when=the exhausted check answers false and the retirement asks the editor to close the main window's only group, which VS Code keeps, so the click ends in "Timed out waiting for owned Codebook group removal", or the retirement sends that close request and does not wait for the removal (the request itself is counted); no_claim=VS Code's own focus events (floating.focus and clickMainWindowView stand in for them); how often a learner's keyboard moves twice within two layout reads
test('in VS Code beside a floating window of two groups, the Learning Outline click plays the replay again without asking to close the emptied group when the editor changes during both of its layout reads', async () => {
  // Arrange: the main window's tabs are closed beside a floating window of notes.ts and readme.md; every layout read of the emptied group's check is held while the keyboard goes into the floating window and back.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 20)
    const floating = harness.addFloatingEditorWindow(['notes.ts', 'readme.md'])
    const kept = floatingGroupsOf(harness, ['notes.ts', 'readme.md'])
    await closeMainWindowTabsByHand(harness, ['notes.ts', 'readme.md'])
    const emptiedGroupCloseRequests =
      countEmptiedMainGroupCloseRequests(harness)
    const isOnlyMainEditorGroup = harness.reader['isOnlyMainEditorGroup'].bind(
      harness.reader,
    )
    const checks: (number | undefined)[] = []
    harness.reader['isOnlyMainEditorGroup'] = async (
      group: Parameters<typeof isOnlyMainEditorGroup>[0],
      rereads?: number,
    ) => {
      // Only the emptied group's check and its read once more are held; a later retirement goes through untouched.
      if (checks.length >= 2) return isOnlyMainEditorGroup(group, rereads)
      checks.push(rereads)
      const read = harness.holdNextCommand('vscode.getEditorLayout')
      const answer = isOnlyMainEditorGroup(group, rereads)
      try {
        await reachHeldPoint(
          read.started,
          'the editor layout read of the emptied group’s check',
          answer,
        )
        // The keyboard goes to readme.md in the floating window and back to a view of the main window during each read.
        floating.focus(1)
        floating.clickMainWindowView()
      } finally {
        // A failed step above still lets the held layout read answer, so the check and the click end.
        read.release()
      }
      return answer
    }

    // Act: the click on the item runs codebook.selectLearningItem, which calls select.
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()

    // Assert: both reads ran, the editor was never asked to close the emptied group, the replay is ready at the clicked moment and both floating files keep their groups.
    assert.deepEqual(
      {
        checks,
        emptiedGroupCloseRequests: emptiedGroupCloseRequests(),
        replay: replayAfterEntry(harness),
        floatingGroupsStillHoldTabs: floatingGroupsStillHoldTabs(harness, kept),
        groups: editorGroupTabs(harness),
      },
      {
        checks: [undefined, 0],
        emptiedGroupCloseRequests: 0,
        replay: {
          readiness: 'ready',
          presentedMs: 100,
          reason: undefined,
          errors: [],
          sourceVisible: true,
        },
        floatingGroupsStillHoldTabs: true,
        groups: [
          { column: 1, tabs: ['codebook · Recorded application'] },
          { column: 2, tabs: ['Captured-source.mts'] },
          { column: 3, tabs: ['notes.ts'] },
          { column: 4, tabs: ['readme.md'] },
        ],
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the Learning Outline click beside a floating window of two groups when the keyboard goes into the floating window once during the emptied Application group's layout read and stays there (Cycle 0162 ship review pass 3, Codex: a single focus change still asks for an impossible close): the read once more has lost the keyboard evidence that would tell the main editor's grid, so the check answers inconclusive, the retirement closes nothing and waits for no removal, the emptied group and both floating files stay, and the click is refused at once with what to do; fails_when=the read once more answers false because the keyboard is no longer in the main window, and the retirement asks the editor to close the main window's only group, which VS Code keeps, so the click ends five seconds later in "Timed out waiting for owned Codebook group removal", or the retirement sends that close request and does not wait for the removal (the request itself is counted); no_claim=VS Code's own focus events (floating.focus stands in for the learner's click into the floating window); a replay that plays again while the keyboard stays in the floating window (the arrangement's own grid read refuses then; its wording names the chat, which is not this cycle's finding)
test('in VS Code beside a floating window of two groups, the Learning Outline click asks to close nothing and says at once what to do when the keyboard moves into the floating window during the layout read and stays there', async () => {
  // Arrange: the main window's tabs are closed beside a floating window of notes.ts and readme.md; the emptied group's first layout read is held while the keyboard goes to readme.md in the floating window, where it stays.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 20)
    const floating = harness.addFloatingEditorWindow(['notes.ts', 'readme.md'])
    const kept = floatingGroupsOf(harness, ['notes.ts', 'readme.md'])
    await closeMainWindowTabsByHand(harness, ['notes.ts', 'readme.md'])
    const emptiedGroupCloseRequests =
      countEmptiedMainGroupCloseRequests(harness)
    const isOnlyMainEditorGroup = harness.reader['isOnlyMainEditorGroup'].bind(
      harness.reader,
    )
    const checks: (number | undefined)[] = []
    harness.reader['isOnlyMainEditorGroup'] = async (
      group: Parameters<typeof isOnlyMainEditorGroup>[0],
      rereads?: number,
    ) => {
      // Only the emptied group's check and its read once more are counted, and only the first read is held; a later retirement goes through untouched.
      if (checks.length >= 2) return isOnlyMainEditorGroup(group, rereads)
      checks.push(rereads)
      if (checks.length > 1) return isOnlyMainEditorGroup(group, rereads)
      const read = harness.holdNextCommand('vscode.getEditorLayout')
      const answer = isOnlyMainEditorGroup(group, rereads)
      try {
        await reachHeldPoint(
          read.started,
          'the first editor layout read of the emptied group’s check',
          answer,
        )
        // The keyboard goes to readme.md in the floating window and stays there.
        floating.focus(1)
      } finally {
        // A failed step above still lets the held layout read answer, so the check and the click end.
        read.release()
      }
      return answer
    }

    // Act: the click on the item runs codebook.selectLearningItem, which calls select.
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()

    // Assert: the check read once more, the editor was never asked to close the emptied group (the refusal is the arrangement's, not the removal's timeout), the emptied group stays and both floating files keep their groups.
    assert.deepEqual(
      {
        checks,
        emptiedGroupCloseRequests: emptiedGroupCloseRequests(),
        replay: replayAfterEntry(harness),
        floatingGroupsStillHoldTabs: floatingGroupsStillHoldTabs(harness, kept),
        groups: editorGroupTabs(harness),
      },
      {
        checks: [undefined, 0],
        emptiedGroupCloseRequests: 0,
        replay: {
          readiness: 'failed',
          presentedMs: 20,
          reason:
            'Error: The Codebook panes were not arranged: the first editor group (column 1) is empty, and beside the chat the editor reports no keyboard focus in an empty group. Open a file in that group or close it, then try again.',
          errors: [],
          sourceVisible: false,
        },
        floatingGroupsStillHoldTabs: true,
        groups: [
          { column: 1, tabs: [] },
          { column: 2, tabs: ['notes.ts'] },
          { column: 3, tabs: ['readme.md'] },
        ],
      },
    )
  } finally {
    await harness.close()
  }
})
