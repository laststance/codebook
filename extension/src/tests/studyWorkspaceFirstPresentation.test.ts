/**
 * A chat's first presentation (`codebook_presentation`) of a cold default Study (Cycle 0159, Issue 400; Cycle 0158 Task 26).
 *
 * The chat's first call opens the Study, and the open arranges it: the Application above the source, the Study beside them. The presentation's placement then keeps the panes the open created instead of creating them a second time; the source still takes the keyboard, as the placement gives it. Creating the panes again gave an editor that named the Study's group active in between (VS Code 1.145.2 did so at the palette's Arrange, 8 ms after the source took the keyboard and 12 ms before the Application's replacement tab opened, in the committed take of Cycle 0094 task 12) the moment to make the presentation refuse with "Native focus changed while presentation panes moved; the learner focus was preserved.", although the learner did nothing.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { workspaceHarness } from './studyWorkspaceHarness'

/** The harness a test drives. */
type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** A tab of the fake editor's tab model. */
type Tab = Harness['groups'][number]['tabs'][number]

/**
 * Lists the window's editor groups by column, with each group's lock, its tabs and the tab it shows.
 * @param harness - The workspace harness.
 * @returns One entry per group, in column order.
 * @example arrangedGroups(harness) // => [{ column: 1, locked: false, tabs: ['codebook · Application'], shown: 'codebook · Application' }]
 */
function arrangedGroups(harness: Harness) {
  return harness.groups
    .map((group) => ({
      column: group.viewColumn,
      locked: Boolean(group.locked),
      tabs: group.tabs.map((tab) => tab.label),
      shown: group.activeTab?.label,
    }))
    .toSorted((left, right) => left.column - right.column)
}

/**
 * Finds the tab with a label in the window's tab model.
 * @param harness - The workspace harness.
 * @param label - The tab's label.
 * @returns The tab, or `undefined` when no group holds one with that label.
 * @example tabLabelled(harness, 'codebook · Study')
 */
function tabLabelled(harness: Harness, label: string): Tab | undefined {
  return harness.groups
    .flatMap((group) => group.tabs)
    .find((tab) => tab.label === label)
}

/**
 * Makes the fake editor name the Study's group active right before the next webview panel opens, once the reader's own open has arranged the Study: from then on only a second creation of the panes creates a panel, the Application's again.
 * @param harness - The workspace harness, its reader closed.
 * @returns A reader of the Application's tab as the open left it, `undefined` until the open ended.
 * @example const applicationTabAfterOpen = activateStudyGroupAfterTheOpensArrangement(harness)
 */
function activateStudyGroupAfterTheOpensArrangement(
  harness: Harness,
): () => Tab | undefined {
  let applicationTabAfterOpen: Tab | undefined
  const open = harness.reader['open'].bind(harness.reader)
  harness.reader['open'] = async (...rest): Promise<void> => {
    await open(...rest)
    const studyTab = tabLabelled(harness, 'codebook · Study')
    assert.ok(studyTab, 'the open arranged no Study pane')
    applicationTabAfterOpen = tabLabelled(harness, 'codebook · Application')
    harness.activateGroupOfTabBeforeNextPanel(studyTab)
  }
  return () => applicationTabAfterOpen
}

/**
 * Asks for the Study presentation as the chat's first `codebook_presentation` does.
 * @param harness - The workspace harness, its reader closed.
 * @param reader - The reader the chat asks; the harness's own unless a test made another over a saved preference.
 * @returns The presentation's answer.
 * @example await selectStudyAsTheChat(harness)
 */
function selectStudyAsTheChat(
  harness: Harness,
  reader: Harness['reader'] = harness.reader,
) {
  const state = reader.presentationState()
  return reader.changePresentation(
    {
      presentationId: state.presentationId,
      expectedRevision: state.presentationControlRevision,
      mode: 'study-workspace',
      action: 'select',
    },
    'agent',
  )
}

// Value: protects=a chat's first presentation of a cold default Study keeps the panes its own open created and gives the source the keyboard, so the editor's activation of the Study's group cannot refuse it; fails_when=the placement creates the Application's and the Study's panes a second time after the open arranged them and refuses with "Native focus changed while presentation panes moved" (v0.2.154.0, Cycle 0158 Task 26), or the source no longer takes the keyboard; no_claim=the native editor's own timing of the activation (the fake sends it right before the next panel, synchronously; VS Code 1.145.2 reported it 8 ms after the source show and 12 ms before the Application's replacement tab opened, so its cause may be the show, which the after-show tests below cover), the MCP transport
test("the chat's first presentation of a cold default Study is confirmed although the editor activates the Study's group while panes would move", async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const applicationTabAfterOpen =
      activateStudyGroupAfterTheOpensArrangement(harness)

    // Act
    const selected = await selectStudyAsTheChat(harness)

    // Assert
    assert.equal(selected.layoutConfirmed, true)
    assert.deepEqual(arrangedGroups(harness), [
      {
        column: 1,
        locked: false,
        tabs: ['codebook · Application'],
        shown: 'codebook · Application',
      },
      {
        column: 2,
        locked: false,
        tabs: ['Captured-overview.mts'],
        shown: 'Captured-overview.mts',
      },
      {
        column: 3,
        locked: false,
        tabs: ['codebook · Study'],
        shown: 'codebook · Study',
      },
    ])
    assert.equal(
      tabLabelled(harness, 'codebook · Application'),
      applicationTabAfterOpen(),
    )
    // The open shows the source without the keyboard; the placement gives it the keyboard.
    assert.deepEqual(harness.textDocumentShows(), [
      { name: 'Captured-overview.mts', viewColumn: 2, preserveFocus: true },
      { name: 'Captured-overview.mts', viewColumn: 2, preserveFocus: false },
    ])
    assert.equal(harness.reader.inspect().view?.errors.join(' | '), '')
  } finally {
    await harness.close()
  }
})

// Value: protects=the chat's first presentation in a window reloaded while a replay was open (E1's start in VS Code, Cursor and Devin Desktop: the replay's two groups restored empty, the Application's locked) keeps the panes the open created and is confirmed; fails_when=the placement creates the panes a second time and refuses with "Native focus changed while presentation panes moved" when the editor activates the Study's group (v0.2.154.0, Cycle 0158 Task 26), or the Application's group loses its lock; no_claim=Developer: Reload Window itself, which the harness models by the restored groups and the earlier window's record, and the native timing of the activation
test("the chat's first presentation after a reload with a replay open is confirmed although the editor activates the Study's group while panes would move", async () => {
  // Arrange: the record of the earlier window names both groups of the replay's two-group grid.
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({
    orientation: 1,
    groups: [{ size: 342 }, { size: 343 }],
  })
  harness.applicationGroupMarkers.set('codebook.applicationGroup.v1', {
    version: 2,
    writer: 'the window before the reload',
    columns: [1, 2],
    groupCount: 2,
    layout: { orientation: 1, groups: [{ size: 342 }, { size: 343 }] },
  })
  harness.leaveEmptyLockedGroup(1)
  harness.leaveEmptyGroup(2)
  try {
    const applicationTabAfterOpen =
      activateStudyGroupAfterTheOpensArrangement(harness)

    // Act
    const selected = await selectStudyAsTheChat(harness)

    // Assert
    assert.equal(selected.layoutConfirmed, true)
    assert.deepEqual(arrangedGroups(harness), [
      {
        column: 1,
        locked: true,
        tabs: ['codebook · Application'],
        shown: 'codebook · Application',
      },
      {
        column: 2,
        locked: false,
        tabs: ['Captured-overview.mts'],
        shown: 'Captured-overview.mts',
      },
      {
        column: 3,
        locked: false,
        tabs: ['codebook · Study'],
        shown: 'codebook · Study',
      },
    ])
    assert.equal(
      tabLabelled(harness, 'codebook · Application'),
      applicationTabAfterOpen(),
    )
    assert.equal(harness.reader.inspect().view?.errors.join(' | '), '')
  } finally {
    await harness.close()
  }
})

/**
 * Makes the fake editor name the group of a tab active right after the placement's source took the keyboard, before the reader's next command reaches the editor, once the reader's own open has arranged the Study: the next show with the keyboard is then the placement's source show.
 * @param harness - The workspace harness, its reader closed.
 * @param label - The label of the tab whose group the editor activates.
 * @example activateGroupAfterThePlacementsSourceShow(harness, 'codebook · Study')
 */
function activateGroupAfterThePlacementsSourceShow(
  harness: Harness,
  label: string,
): void {
  const open = harness.reader['open'].bind(harness.reader)
  harness.reader['open'] = async (...rest): Promise<void> => {
    await open(...rest)
    const tab = tabLabelled(harness, label)
    assert.ok(tab, `the open arranged no tab "${label}"`)
    harness.activateGroupOfTabAfterNextFocusedShow(tab)
  }
}

/**
 * Says which text editor and group hold the keyboard, by file name and column.
 * @param harness - The workspace harness.
 * @returns The active text editor's file name and column, and the active group's column.
 * @example keyboardPlace(harness) // => { editor: 'Captured-overview.mts', editorColumn: 2, activeGroupColumn: 2 }
 */
function keyboardPlace(harness: Harness) {
  const activeEditor = harness.editor.window.activeTextEditor
  return {
    editor: activeEditor?.document.uri.path.split('/').at(-1),
    editorColumn: activeEditor?.viewColumn,
    activeGroupColumn:
      harness.editor.window.tabGroups.activeTabGroup.viewColumn,
  }
}

for (const echo of [
  { pane: 'Study pane', label: 'codebook · Study' },
  { pane: 'Application', label: 'codebook · Application' },
] as const)
  // Value: protects=a chat's first presentation of a cold default Study is confirmed with the captured source holding the keyboard when the editor names the group of the Study's own pane active again right after the placement's source took the keyboard (VS Code 1.145.2: the Study pane's group 8 ms after the show, with no tab event between, Cycle 0094 task 12 take seq 72 to 78); fails_when=the placement that keeps the open's panes reads that activation as the learner's and refuses with "Native pane, group or focus changed while presentation waited" (Cycle 0159's first fix, 116edfe5, before the echo was taken for the editor's), or leaves the keyboard in the pane; no_claim=the native editor's own timing (the fake sends the activation before the reader's next command; the native take sent it as a later report), the MCP transport
  test(`the chat's first presentation of a cold default Study is confirmed with the source holding the keyboard although the editor activates the ${echo.pane}'s group right after the source took it`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    try {
      activateGroupAfterThePlacementsSourceShow(harness, echo.label)

      // Act
      const selected = await selectStudyAsTheChat(harness)

      // Assert
      assert.equal(selected.layoutConfirmed, true)
      assert.deepEqual(keyboardPlace(harness), {
        editor: 'Captured-overview.mts',
        editorColumn: 2,
        activeGroupColumn: 2,
      })
      assert.equal(harness.reader.inspect().view?.errors.join(' | '), '')
    } finally {
      await harness.close()
    }
  })

// Value: protects=a learner's click into the Study pane's group during the placement, long after the source took the keyboard, still refuses the presentation and keeps the learner's focus; fails_when=any activation of a Study pane's group is taken for the editor's echo of the source show, whenever it comes, so the placement moves the keyboard back over the learner's click; no_claim=the native timing of the echo (OWN_EFFECT_NOISE_WINDOW_MS is empirical), the MCP transport
test("the learner's activation of the Study pane's group long after the placement's source took the keyboard still refuses the chat's first presentation", async (context) => {
  // Arrange: the placement holds at its layout command, which comes after the source took the keyboard.
  const harness = await workspaceHarness(false)
  try {
    let held: { started: Promise<void>; release: () => void } | undefined
    const open = harness.reader['open'].bind(harness.reader)
    harness.reader['open'] = async (...rest): Promise<void> => {
      await open(...rest)
      held = harness.holdNextCommand('vscode.setEditorLayout')
    }
    const selecting = selectStudyAsTheChat(harness)
    await waitUntil(() => held !== undefined, 'the open arranged the Study')
    await held!.started
    const clickAtMs = performance.now() + 10_000
    context.mock.method(performance, 'now', () => clickAtMs)

    // Act
    harness.activateEditorGroup(3)
    held!.release()

    // Assert
    await assert.rejects(selecting, (error: unknown) => {
      assert.match(
        String((error as { causeDetail?: unknown }).causeDetail),
        /Native focus changed while presentation panes moved; the learner focus was preserved\./,
      )
      return true
    })
    context.mock.restoreAll()
    assert.equal(harness.editor.window.tabGroups.activeTabGroup.viewColumn, 3)
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=a chat's Restore of an open Study, whose placement creates its panes again, is confirmed with the source holding the keyboard when the editor names the Study pane's group active while the panes are created (the VS Code 1.145.2 order at the palette's Arrange); fails_when=the replacement Study pane opens in the group the editor activated, reads as active, never registers, and the placement refuses once the echo's window is over, or the keyboard stays in the pane; no_claim=the native editor's own timing, the palette Arrange's own command path (its host trace window stays todo)
test("a chat's Restore of an open Study is confirmed with the source holding the keyboard although the editor activates the Study pane's group while the panes are created again", async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    await harness.reader.open()
    const studyTab = tabLabelled(harness, 'codebook · Study')
    assert.ok(studyTab)
    harness.activateGroupOfTabBeforeNextPanel(studyTab)
    const state = harness.reader.presentationState()

    // Act
    const restored = await harness.reader.changePresentation(
      {
        presentationId: state.presentationId,
        expectedRevision: state.presentationControlRevision,
        mode: 'study-workspace',
        action: 'restore',
      },
      'agent',
    )

    // Assert
    assert.equal(restored.layoutConfirmed, true)
    assert.deepEqual(keyboardPlace(harness), {
      editor: 'Captured-overview.mts',
      editorColumn: 2,
      activeGroupColumn: 2,
    })
    assert.equal(harness.reader.inspect().view?.errors.join(' | '), '')
  } finally {
    await harness.close()
  }
})

/**
 * Holds the placement of the chat's first presentation at its `vscode.setEditorLayout` command, once the reader's own open has arranged the Study, so a test can act between the placement's layout steps.
 * @param harness - The workspace harness, its reader closed.
 * @returns A reader of the hold, `undefined` until the open ended.
 * @example const layoutCommand = holdPlacementAtItsLayoutCommand(harness)
 */
function holdPlacementAtItsLayoutCommand(
  harness: Harness,
): () => ReturnType<Harness['holdNextCommand']> | undefined {
  let held: ReturnType<Harness['holdNextCommand']> | undefined
  const open = harness.reader['open'].bind(harness.reader)
  harness.reader['open'] = async (...rest): Promise<void> => {
    await open(...rest)
    held = harness.holdNextCommand('vscode.setEditorLayout')
  }
  return () => held
}

// Value: protects=a chat's first presentation is confirmed when the editor names the Study pane's group active while the placement waits for the layout to settle, and the source that holds the keyboard again by the time the wait ends is not shown a second time; fails_when=the settling guard reads the activation as the learner's and refuses with "Native pane, group or focus changed while presentation waited" (the guard armed after the layout command no longer takes the echo), or the placement shows the source again although it holds the keyboard of its own accord (a third entry in the text document shows); why_new=the two echo tests above send the activation at the first layout read, before the settling guard is armed, so only this one reaches the guard that waits for the settled sizes and the source's return; seam=none; no_claim=the native timing of the activation (the fake holds the layout reads while the test names the groups active), the guard of the final layout read, which the next test covers
test("the chat's first presentation is confirmed without showing the source again when the editor activates the Study pane's group while the layout settles and the source has the keyboard back before the wait ends", async () => {
  // Arrange: the first read after the layout command answers native transient sizes, so the placement reads the layout twice.
  const harness = await workspaceHarness(false)
  harness.showTransientNativeSizes()
  try {
    const layoutCommand = holdPlacementAtItsLayoutCommand(harness)
    const selecting = selectStudyAsTheChat(harness)
    await waitUntil(
      () => layoutCommand() !== undefined,
      'the open arranged the Study',
    )
    await layoutCommand()!.started
    const firstRead = harness.holdNextCommand('vscode.getEditorLayout')
    layoutCommand()!.release()
    await firstRead.started

    // Act: the editor names the Study's group active during the first read, and the source's group again during the second.
    harness.activateEditorGroup(3)
    const secondRead = harness.holdNextCommand('vscode.getEditorLayout')
    firstRead.release()
    await secondRead.started
    harness.activateEditorGroup(2)
    secondRead.release()
    const selected = await selecting

    // Assert
    assert.equal(selected.layoutConfirmed, true)
    assert.deepEqual(harness.textDocumentShows(), [
      { name: 'Captured-overview.mts', viewColumn: 2, preserveFocus: true },
      { name: 'Captured-overview.mts', viewColumn: 2, preserveFocus: false },
    ])
    assert.deepEqual(keyboardPlace(harness), {
      editor: 'Captured-overview.mts',
      editorColumn: 2,
      activeGroupColumn: 2,
    })
    assert.equal(harness.reader.inspect().view?.errors.join(' | '), '')
  } finally {
    await harness.close()
  }
})

// Value: protects=a chat's first presentation is confirmed, with the captured source holding the keyboard, when the editor names the Study pane's group active while the placement reads the layout it confirms; fails_when=the confirming guard reads the activation as the learner's and refuses with "Native pane, group or focus changed while presentation waited", or the keyboard stays in the Study pane; why_new=the settling test above ends before the confirming guard is armed, so only this one reaches the read the confirmation ends with; seam=none; no_claim=the native timing of the activation
test("the chat's first presentation is confirmed with the source holding the keyboard when the editor activates the Study pane's group while the placement reads the layout it confirms", async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const layoutCommand = holdPlacementAtItsLayoutCommand(harness)
    const selecting = selectStudyAsTheChat(harness)
    await waitUntil(
      () => layoutCommand() !== undefined,
      'the open arranged the Study',
    )
    await layoutCommand()!.started
    const settlingRead = harness.holdNextCommand('vscode.getEditorLayout')
    layoutCommand()!.release()
    await settlingRead.started
    const confirmingRead = harness.holdNextCommand('vscode.getEditorLayout')
    settlingRead.release()
    await confirmingRead.started

    // Act: the settled layout was read; the editor names the Study's group active during the read the placement confirms with.
    harness.activateEditorGroup(3)
    confirmingRead.release()
    const selected = await selecting

    // Assert
    assert.equal(selected.layoutConfirmed, true)
    assert.deepEqual(keyboardPlace(harness), {
      editor: 'Captured-overview.mts',
      editorColumn: 2,
      activeGroupColumn: 2,
    })
    assert.equal(harness.reader.inspect().view?.errors.join(' | '), '')
  } finally {
    await harness.close()
  }
})

/**
 * Lets a test change the window right after the reader's own open arranged the Study, before the presentation places the panes.
 * @param harness - The workspace harness, its reader closed.
 * @param change - Runs once the open ended, with the Application's tab as the open left it.
 * @param reader - The reader whose open the test follows; the harness's own unless a test made another over a saved preference.
 * @returns A reader of the Application's tab as the open left it, `undefined` until the open ended.
 * @example const applicationTabAfterOpen = changeWindowAfterTheOpen(harness, () => harness.openAnnouncedTextTab('notes.mts', 1, { isPreview: false, isDirty: false }))
 */
function changeWindowAfterTheOpen(
  harness: Harness,
  change: (applicationTab: Tab) => void,
  reader: Harness['reader'] = harness.reader,
): () => Tab | undefined {
  let applicationTabAfterOpen: Tab | undefined
  const open = reader['open'].bind(reader)
  reader['open'] = async (...rest): Promise<void> => {
    await open(...rest)
    applicationTabAfterOpen = tabLabelled(harness, 'codebook · Application')
    assert.ok(applicationTabAfterOpen, 'the open arranged no Application pane')
    change(applicationTabAfterOpen)
  }
  return () => applicationTabAfterOpen
}

// Value: protects=a chat's first presentation whose open arranged the panes, but a file was opened in front of the Application's group before the placement, creates the panes again instead of keeping a pane that no longer stands in front, and leaves the learner's file in its group; fails_when=the placement keeps the open's panes without re-verifying that they stand in front (the Application stays behind the file, or the layout is confirmed over panes the editor shows differently), or the file is closed; why_new=the tests above only keep panes that stand, and the Restore test has no opened panes, so no test reaches the fallback that creates a kept pane again; seam=none; no_claim=who opened the file (an agent, another extension or a click), the editor's own timing of the open
test("the chat's first presentation creates the panes again when a file was opened in front of the Application's group after the open arranged them", async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const applicationTabAfterOpen = changeWindowAfterTheOpen(harness, () => {
      harness.openAnnouncedTextTab('notes.mts', 1, {
        isPreview: false,
        isDirty: false,
      })
    })

    // Act
    const selected = await selectStudyAsTheChat(harness)

    // Assert
    assert.equal(selected.layoutConfirmed, true)
    assert.notEqual(
      tabLabelled(harness, 'codebook · Application'),
      applicationTabAfterOpen(),
    )
    assert.deepEqual(
      arrangedGroups(harness).map((group) => group.shown),
      ['codebook · Application', 'Captured-overview.mts', 'codebook · Study'],
    )
    assert.ok(tabLabelled(harness, 'notes.mts'))
    assert.equal(harness.reader.inspect().view?.errors.join(' | '), '')
  } finally {
    await harness.close()
  }
})

// Value: protects=a chat's first presentation whose open left the Application as a preview tab, which the next file the editor opens in its group replaces, creates the pane again pinned instead of keeping it; fails_when=the placement keeps a pane that is not pinned, so the layout is confirmed over a tab the editor may replace; why_new=the test above covers a pane behind a file, this one the pane that is in front but not pinned, the other condition of a kept pane; seam=none; no_claim=how a preview Application comes to be after an open (the fake marks it), the editor's own replacement of a preview
test("the chat's first presentation creates the Application again when the open left it as a preview tab", async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const applicationTabAfterOpen = changeWindowAfterTheOpen(
      harness,
      (applicationTab) => {
        applicationTab.isPreview = true
      },
    )

    // Act
    const selected = await selectStudyAsTheChat(harness)

    // Assert
    assert.equal(selected.layoutConfirmed, true)
    const applicationTab = tabLabelled(harness, 'codebook · Application')
    assert.notEqual(applicationTab, applicationTabAfterOpen())
    assert.equal(applicationTab?.isPreview, false)
    assert.equal(harness.reader.inspect().view?.errors.join(' | '), '')
  } finally {
    await harness.close()
  }
})

// Value: protects=a chat's first presentation whose open arranged panes, but whose arrangement no longer holds the Study's layout receipt, creates the panes again instead of keeping panes the editor's layout no longer vouches for; fails_when=the placement keeps the open's panes without a matching layout receipt (the Application tab stays the open's, as for a kept arrangement), so the layout is confirmed over an arrangement nothing certified; why_new=Cycle 0159 pass 2 of the test audit: the kept-pane tests above always leave a matching receipt and the two creating-again tests above change the panes themselves, so no test reached the receipt condition of openArrangedPresentation; seam=reader['layoutReceipt'] (private, cleared inside the wrapped open); no_claim=how an editor comes to lose the receipt (no editor-side event of the fake leaves the panes standing in their destinations and the receipt unmatched, so the receipt is cleared as the reader's own Focus does), the editor's own timing
test("the chat's first presentation creates the panes again when the open's arrangement holds no matching layout receipt", async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const applicationTabAfterOpen = changeWindowAfterTheOpen(harness, () => {
      harness.reader['layoutReceipt'] = undefined
    })

    // Act
    const selected = await selectStudyAsTheChat(harness)

    // Assert
    assert.equal(selected.layoutConfirmed, true)
    assert.notEqual(
      tabLabelled(harness, 'codebook · Application'),
      applicationTabAfterOpen(),
    )
    assert.deepEqual(
      arrangedGroups(harness).map((group) => group.shown),
      ['codebook · Application', 'Captured-overview.mts', 'codebook · Study'],
    )
    assert.equal(harness.reader.inspect().view?.errors.join(' | '), '')
  } finally {
    await harness.close()
  }
})

// Value: protects=a chat's first presentation that asks for the Study workspace while the window's saved preference made the open arrange the Guided walkthrough, whose three panes stand in the same columns, creates the panes again for the mode asked instead of keeping the Guided walkthrough's; fails_when=the placement keeps the open's panes for a mode the open did not arrange (the Application tab stays the open's, which the shared columns and the matching receipt let pass every other condition of a kept pane); why_new=Cycle 0159 pass 2 of the test audit: every first-presentation test above asks for the mode its open arranged, and a Living book open fails the kept-pane column check by itself, so only a mode with the Study workspace's columns reaches the mode guard; seam=presentationPreferences and createReader (the saved preference is read when the reader is made), reader['open']; no_claim=the Guided walkthrough layout itself, the retired modes' selection (changePresentation refuses a select of them, so only this order reaches the guard), the editor's own timing
test("the chat's first presentation of the Study workspace creates the panes again when the saved Guided walkthrough preference made the open arrange the other mode", async () => {
  // Arrange: the reader reads the saved preference when it is made, so the open arranges the Guided walkthrough in the Study workspace's columns.
  const harness = await workspaceHarness(false)
  harness.presentationPreferences.set('codebook.presentation.v1', {
    version: 1,
    mode: 'guided-walkthrough',
  })
  const reader = harness.createReader()
  try {
    const applicationTabAfterOpen = changeWindowAfterTheOpen(
      harness,
      () => {},
      reader,
    )

    // Act
    const selected = await selectStudyAsTheChat(harness, reader)

    // Assert
    assert.equal(selected.mode, 'study-workspace')
    assert.equal(selected.layoutConfirmed, true)
    assert.notEqual(
      tabLabelled(harness, 'codebook · Application'),
      applicationTabAfterOpen(),
    )
    assert.deepEqual(
      arrangedGroups(harness).map((group) => group.shown),
      ['codebook · Application', 'Captured-overview.mts', 'codebook · Study'],
    )
    assert.equal(reader.inspect().view?.errors.join(' | '), '')
  } finally {
    await reader.dispose()
    await harness.close()
  }
})
