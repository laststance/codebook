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
 * @returns A reader of the Application's and the Study pane's tabs as the open left them, `undefined` until the open ended.
 * @example const panesAfterOpen = activateStudyGroupAfterTheOpensArrangement(harness)
 */
function activateStudyGroupAfterTheOpensArrangement(
  harness: Harness,
): () => { application: Tab | undefined; study: Tab | undefined } {
  let panesAfterOpen: { application: Tab | undefined; study: Tab | undefined } =
    { application: undefined, study: undefined }
  const open = harness.reader['open'].bind(harness.reader)
  harness.reader['open'] = async (...rest): Promise<void> => {
    await open(...rest)
    const studyTab = tabLabelled(harness, 'codebook · Study')
    assert.ok(studyTab, 'the open arranged no Study pane')
    panesAfterOpen = {
      application: tabLabelled(harness, 'codebook · Application'),
      study: studyTab,
    }
    harness.activateGroupOfTabBeforeNextPanel(studyTab)
  }
  return () => panesAfterOpen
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
    const panesAfterOpen = activateStudyGroupAfterTheOpensArrangement(harness)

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
    // The placement kept both panes the open arranged.
    assert.equal(
      tabLabelled(harness, 'codebook · Application'),
      panesAfterOpen().application,
    )
    assert.equal(
      tabLabelled(harness, 'codebook · Study'),
      panesAfterOpen().study,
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
    const panesAfterOpen = activateStudyGroupAfterTheOpensArrangement(harness)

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
    // The placement kept both panes the open arranged.
    assert.equal(
      tabLabelled(harness, 'codebook · Application'),
      panesAfterOpen().application,
    )
    assert.equal(
      tabLabelled(harness, 'codebook · Study'),
      panesAfterOpen().study,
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

// Value: protects=a learner's click into the Study pane's group during the placement, long after the source took the keyboard, still refuses the presentation and keeps the learner's focus; fails_when=any activation of a Study pane's group is taken for the editor's echo of the source show, whenever it comes, so the placement moves the keyboard back over the learner's click; no_claim=the native timing of the echo (SOURCE_SHOW_ECHO_WINDOW_MS is empirical), the MCP transport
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

/**
 * Asserts that a presentation refused with the placement's focus sentence.
 * @param selecting - The presentation's answer.
 * @example await refusesForTheLearnersFocus(selecting)
 */
async function refusesForTheLearnersFocus(
  selecting: Promise<unknown>,
): Promise<void> {
  await assert.rejects(selecting, (error: unknown) => {
    assert.match(
      String((error as { causeDetail?: unknown }).causeDetail),
      /Native focus changed while presentation panes moved; the learner focus was preserved\./,
    )
    return true
  })
}

// Value: protects=a learner's click into the Study pane's group 300 ms after the placement's source took the keyboard, while the placement still runs, refuses the presentation and keeps the learner's focus; fails_when=an activation that arrives that late is taken for the editor's echo of the source show and the placement moves the keyboard back over the learner's click (Cycle 0159's first echo window, 1.5 s from the show as the guard read it, 65d431c6); why_new=the long-after test above moves the clock 10 s, beyond both windows, so it cannot tell the narrow window from the wide one; seam=none; no_claim=how soon a real learner clicks, the native timing of the echo (SOURCE_SHOW_ECHO_WINDOW_MS is empirical)
test("the learner's click into the Study pane's group 300 ms after the placement's source took the keyboard still refuses the chat's first presentation", async (context) => {
  // Arrange: the placement holds at its layout command, which comes after the source took the keyboard.
  const harness = await workspaceHarness(false)
  try {
    const layoutCommand = holdPlacementAtItsLayoutCommand(harness)
    const selecting = selectStudyAsTheChat(harness)
    await waitUntil(
      () => layoutCommand() !== undefined,
      'the open arranged the Study',
    )
    await layoutCommand()!.started
    const realNow = performance.now.bind(performance)
    context.mock.method(performance, 'now', () => realNow() + 300)

    // Act
    harness.activateEditorGroup(3)
    layoutCommand()!.release()

    // Assert
    await refusesForTheLearnersFocus(selecting)
    context.mock.restoreAll()
    assert.equal(harness.editor.window.tabGroups.activeTabGroup.viewColumn, 3)
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

/**
 * Holds the first `vscode.getEditorLayout` the placement sends after its source show with the keyboard, so a test can let time pass while the editor answers it.
 * @param harness - The workspace harness, its reader closed.
 * @returns A reader of the hold, `undefined` until the placement showed the source.
 * @example const firstReadAfterShow = holdTheFirstLayoutReadAfterTheSourceShow(harness)
 */
function holdTheFirstLayoutReadAfterTheSourceShow(
  harness: Harness,
): () => ReturnType<Harness['holdNextCommand']> | undefined {
  let held: ReturnType<Harness['holdNextCommand']> | undefined
  const show = harness.reader['showTextDocumentNoted'].bind(harness.reader)
  harness.reader['showTextDocumentNoted'] = async (
    ...rest
  ): Promise<Awaited<ReturnType<typeof show>>> => {
    const editor = await show(...rest)
    // The open shows the source without the keyboard; the placement's show gives it the keyboard.
    if (rest[1]?.preserveFocus === false && !held)
      held = harness.holdNextCommand('vscode.getEditorLayout')
    return editor
  }
  return () => held
}

// Value: protects=a chat's first presentation is confirmed with the source holding the keyboard when the editor names the Study pane's group active right after the source show but the placement's next layout read answers 1.6 s later; fails_when=the echo's time is read when a guard runs instead of when the activation arrived, so the slow read turns the editor's echo into a learner's change and the placement refuses with "Native pane, group or focus changed while presentation waited" (65d431c6); why_new=every other echo test answers the read at once; seam=none; no_claim=how slow a real editor's layout read is
test("the chat's first presentation is confirmed with the source holding the keyboard when the editor's echo of the source show arrives at once and the next layout read answers 1.6 s later", async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    activateGroupAfterThePlacementsSourceShow(harness, 'codebook · Study')
    const firstReadAfterShow = holdTheFirstLayoutReadAfterTheSourceShow(harness)
    const selecting = selectStudyAsTheChat(harness)
    await waitUntil(
      () => firstReadAfterShow() !== undefined,
      'the placement showed the source',
    )
    await firstReadAfterShow()!.started
    const realNow = performance.now.bind(performance)
    context.mock.method(performance, 'now', () => realNow() + 1_600)

    // Act
    firstReadAfterShow()!.release()
    const selected = await selecting

    // Assert
    context.mock.restoreAll()
    assert.equal(selected.layoutConfirmed, true)
    assert.deepEqual(keyboardPlace(harness), {
      editor: 'Captured-overview.mts',
      editorColumn: 2,
      activeGroupColumn: 2,
    })
    assert.equal(harness.reader.inspect().view?.errors.join(' | '), '')
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=a second activation of the Study pane's group right after the placement gave the source its keyboard back refuses the presentation and leaves the keyboard where the editor put it; fails_when=the keyboard's return takes that second activation for the echo again and the placement confirms the layout with the Study pane holding the keyboard, or shows the source a third time (65d431c6); why_new=the echo tests above send one activation; seam=none; no_claim=whether a real editor ever sends two (a second one is the learner's or an echo the placement cannot tell from one)
test("an activation of the Study pane's group right after the placement gave the source its keyboard back refuses the chat's first presentation", async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    activateGroupAfterThePlacementsSourceShow(harness, 'codebook · Study')
    let focusedShows = 0
    const show = harness.reader['showTextDocumentNoted'].bind(harness.reader)
    harness.reader['showTextDocumentNoted'] = async (
      ...rest
    ): Promise<Awaited<ReturnType<typeof show>>> => {
      const editor = await show(...rest)
      // The second show with the keyboard is the one that gives it back after the echo.
      if (rest[1]?.preserveFocus === false && ++focusedShows === 2)
        harness.activateEditorGroup(3)
      return editor
    }

    // Act
    const selecting = selectStudyAsTheChat(harness)

    // Assert
    await refusesForTheLearnersFocus(selecting)
    assert.equal(focusedShows, 2)
    assert.equal(harness.editor.window.tabGroups.activeTabGroup.viewColumn, 3)
  } finally {
    await harness.close()
  }
})

// Value: protects=an activation of a group whose front tab is the learner's own file, right after the placement's source show, refuses the presentation and leaves the learner's file the keyboard; fails_when=the echo is taken by its time alone, so the placement shows the source over the learner's file and confirms; why_new=every other test inside the echo's time activates a group of the Study's own panes; seam=none; no_claim=how a real learner opens the file (here the Source Control view's Open Changes)
test("a learner's file that takes the keyboard right after the placement's source show still refuses the chat's first presentation", async () => {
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

    // Act
    harness.focusDiffEditor('notes.mts', 2)
    layoutCommand()!.release()

    // Assert
    await refusesForTheLearnersFocus(selecting)
    assert.equal(
      harness.editor.window.activeTextEditor?.document.uri.path
        .split('/')
        .at(-1),
      'notes.mts',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a second activation, the learner's switch to the Application 100 ms after the editor's echo named the Study pane's group active, refuses the presentation (the layout read's guard, with its sentence for the learner's change) and leaves the keyboard with the Application; fails_when=one allowance covers both activations and the placement moves the keyboard from the learner's pane back to the source (3ccb521d); why_new=the second-activation test above sends it only after the keyboard went back; seam=none; no_claim=whether a real editor ever sends two
test("the learner's switch to the Application after the editor's echo, while the first layout read is pending, refuses the chat's first presentation", async (context) => {
  // Arrange: the echo comes right before the placement's first layout read after its source show, which holds.
  const harness = await workspaceHarness(false)
  try {
    activateGroupAfterThePlacementsSourceShow(harness, 'codebook · Study')
    const firstReadAfterShow = holdTheFirstLayoutReadAfterTheSourceShow(harness)
    const selecting = selectStudyAsTheChat(harness)
    await waitUntil(
      () => firstReadAfterShow() !== undefined,
      'the placement showed the source',
    )
    await firstReadAfterShow()!.started
    const realNow = performance.now.bind(performance)
    context.mock.method(performance, 'now', () => realNow() + 100)

    // Act
    harness.activateEditorGroup(1)
    firstReadAfterShow()!.release()

    // Assert
    // The guard armed for the layout read refuses first, with its own sentence for the learner's change.
    await assert.rejects(selecting, (error: unknown) => {
      assert.match(
        String((error as { causeDetail?: unknown }).causeDetail),
        /Native pane, group or focus changed while presentation waited; the learner arrangement was preserved\./,
      )
      return true
    })
    context.mock.restoreAll()
    assert.equal(harness.editor.window.tabGroups.activeTabGroup.viewColumn, 1)
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=a learner's click into the Study pane's group 300 ms after the placement's source took the keyboard, arriving as the placement returns, refuses the presentation instead of becoming the baseline of its later guard; fails_when=the presentation confirms with the Study pane holding the keyboard (3ccb521d, and 1d81e087); why_new=the 300 ms test above sends the click while the placement still runs; seam=none; no_claim=how soon a real learner clicks
test("the learner's click into the Study pane's group 300 ms after the source show, as the placement returns, refuses the chat's first presentation", async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const place = harness.reader['placePresentation'].bind(harness.reader)
    harness.reader['placePresentation'] = async (
      ...rest
    ): Promise<Awaited<ReturnType<typeof place>>> => {
      const assertSourceFocus = await place(...rest)
      const realNow = performance.now.bind(performance)
      context.mock.method(performance, 'now', () => realNow() + 300)
      harness.activateEditorGroup(3)
      return assertSourceFocus
    }

    // Act
    const selecting = selectStudyAsTheChat(harness)

    // Assert
    await refusesForTheLearnersFocus(selecting)
    context.mock.restoreAll()
    assert.equal(harness.editor.window.tabGroups.activeTabGroup.viewColumn, 3)
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=a caret the learner moves in the source while the keyboard's return shows it again is kept, and the presentation refuses with the selection sentence; fails_when=the return checks only the source's focus and the placement writes its earlier selection over the learner's caret (3ccb521d); why_new=no test moved the caret during the keyboard's return; seam=none; no_claim=whether a real editor answers the show before or after the caret moves
test("a caret the learner moves while the keyboard's return shows the source again refuses the chat's first presentation and is kept", async () => {
  // Arrange: the editor's echo comes before the placement's source show answers, so the keyboard goes back at the placement's pane step, right before it restores the source's selections.
  const harness = await workspaceHarness(false)
  try {
    let focusedShows = 0
    let learnersSelection: unknown
    const show = harness.reader['showTextDocumentNoted'].bind(harness.reader)
    harness.reader['showTextDocumentNoted'] = async (
      ...rest
    ): Promise<Awaited<ReturnType<typeof show>>> => {
      const editor = await show(...rest)
      if (rest[1]?.preserveFocus !== false) return editor
      focusedShows++
      // The placement's show: before it answers, the editor reports the source's group taking the keyboard and then names the Study pane's group active, as VS Code 1.145.2 did (seq 72 to 76).
      if (focusedShows === 1) {
        harness.activateEditorGroup(1)
        harness.activateEditorGroup(2)
        harness.activateEditorGroup(3)
      }
      // The keyboard's return after the echo: the learner moves the caret.
      if (focusedShows === 2) {
        const position = editor.selections[0]!.active
        editor.selections = [
          { anchor: position.with(3, 2), active: position.with(3, 2) },
        ] as unknown as typeof editor.selections
        learnersSelection = JSON.stringify(editor.selections)
      }
      return editor
    }

    // Act
    const selecting = selectStudyAsTheChat(harness)

    // Assert
    await assert.rejects(selecting, (error: unknown) => {
      assert.match(
        String((error as { causeDetail?: unknown }).causeDetail),
        /Native source selection changed while presentation panes moved; the learner selection was preserved\./,
      )
      return true
    })
    assert.equal(focusedShows, 2)
    assert.equal(
      JSON.stringify(harness.editor.window.activeTextEditor?.selections),
      learnersSelection,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a chat's first presentation is confirmed with the source holding the keyboard when the editor's echo of the placement's source show arrives only after the placement ended, before the renderer acknowledged; fails_when=no guard asks about an echo that arrives then, so the presentation confirms with the Study pane holding the keyboard (65d431c6), or it refuses; why_new=every other echo test sends the activation while the placement runs; seam=none; no_claim=the native timing (the fake sends the activation as the placement returns)
test("the chat's first presentation is confirmed with the source holding the keyboard when the editor's echo of the source show arrives after the placement ended", async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const place = harness.reader['placePresentation'].bind(harness.reader)
    harness.reader['placePresentation'] = async (
      ...rest
    ): Promise<Awaited<ReturnType<typeof place>>> => {
      const assertSourceFocus = await place(...rest)
      harness.activateEditorGroup(3)
      return assertSourceFocus
    }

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

// Value: protects=a chat's Restore of an open Study is confirmed with the source holding the keyboard when the editor names the Application's group active as the Application's replacement opens there, so the replacement stands in front of the active group; fails_when=the replacement reads as active and never registers as pinned and inactive, because the keyboard goes back to the source only before the next creation, and the placement refuses once the echo's window is over (65d431c6); why_new=the Restore test above activates the Study pane's group, which the Application's replacement does not open in; seam=none; no_claim=the native editor's own timing, whether a real editor activates a group that a pane opens in without the keyboard
test("a chat's Restore of an open Study is confirmed with the source holding the keyboard although the editor activates the Application's group as its replacement opens there", async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    await harness.reader.open()
    const applicationTab = tabLabelled(harness, 'codebook · Application')
    assert.ok(applicationTab)
    harness.activateGroupOfTabBeforeNextPanel(applicationTab)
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

// Value: protects=a chat's Restore of an open Study is confirmed with the source holding the keyboard when the editor names the Application's group active, with its registered replacement in front, while the Study's replacement opens; fails_when=the registration's retained-placement check reads the active Application replacement as a moved pane and refuses before the keyboard goes back (3ccb521d); why_new=the Restore tests above activate a group before the Application's own creation; seam=none; no_claim=the native editor's own timing
test("a chat's Restore of an open Study is confirmed with the source holding the keyboard although the editor activates the Application's group while the Study's replacement registers", async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    await harness.reader.open()
    const window = harness.editor.window
    const createWebviewPanel = window.createWebviewPanel.bind(window)
    let panelsCreated = 0
    window.createWebviewPanel = (
      ...rest: Parameters<typeof createWebviewPanel>
    ) => {
      const panel = createWebviewPanel(...rest)
      // The Study's replacement is the second pane the Restore creates; the Application's replacement already stands in front of the first group.
      if (++panelsCreated === 2) harness.activateEditorGroup(1)
      return panel
    }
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
    assert.equal(panelsCreated, 2)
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

// Value: protects=a corrective show of the source that the editor never answers ends the chat's Restore within the placement's bound instead of holding it and every Close behind it; fails_when=the keyboard's return awaits the native show without a deadline (f19c7d76, Cycle 0159 pass 3); why_new=no test held the corrective show; seam=none; no_claim=how long a real editor takes, the refusal's recovery text
test("a chat's Restore whose corrective show of the source never answers ends at the placement's bound", async (context) => {
  // Arrange: the editor activates the Application's group as its replacement opens, and then never answers the show that gives the source its keyboard back.
  const harness = await workspaceHarness(false)
  try {
    await harness.reader.open()
    const applicationTab = tabLabelled(harness, 'codebook · Application')
    assert.ok(applicationTab)
    harness.activateGroupOfTabBeforeNextPanel(applicationTab)
    let focusedShows = 0
    const show = harness.reader['showTextDocumentNoted'].bind(harness.reader)
    harness.reader['showTextDocumentNoted'] = (
      ...rest
    ): ReturnType<typeof show> => {
      if (rest[1]?.preserveFocus === false && ++focusedShows === 2) {
        const realNow = performance.now.bind(performance)
        // Past the bound once the wait has begun.
        setTimeout(() => {
          context.mock.method(performance, 'now', () => realNow() + 6_000)
        }, 20)
        return new Promise(() => undefined)
      }
      return show(...rest)
    }
    const state = harness.reader.presentationState()

    // Act
    const restoring = harness.reader.changePresentation(
      {
        presentationId: state.presentationId,
        expectedRevision: state.presentationControlRevision,
        mode: 'study-workspace',
        action: 'restore',
      },
      'agent',
    )

    // Assert
    await assert.rejects(restoring, (error: unknown) => {
      assert.match(
        String((error as { causeDetail?: unknown }).causeDetail),
        /the source shown again with the keyboard/,
      )
      return true
    })
    assert.equal(focusedShows, 2)
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=on the agent's path that keeps the keyboard in the captured source, the editor's echo that arrives during the presentation's final confirmation (its reading-pose restore) gets the source its keyboard back and the presentation is confirmed; fails_when=the echo was retired before the confirmation and the strict guard refuses the presentation (f19c7d76), or the keyboard stays in the Study pane; why_new=the other echo tests send the activation before the confirmation; seam=none; no_claim=a pane the learner moves during that return (the receipt check after it), the native timing (the activation's time is set 8 ms after the source show answered)
test("the chat's first presentation is confirmed with the source holding the keyboard when the editor's echo arrives during the final confirmation", async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    let sourceShownAtMs: number | undefined
    const show = harness.reader['showTextDocumentNoted'].bind(harness.reader)
    harness.reader['showTextDocumentNoted'] = async (
      ...rest
    ): Promise<Awaited<ReturnType<typeof show>>> => {
      const editor = await show(...rest)
      if (rest[1]?.preserveFocus === false)
        sourceShownAtMs ??= performance.now()
      return editor
    }
    const restorePose = harness.reader['restoreReadingPose'].bind(
      harness.reader,
    )
    harness.reader['restoreReadingPose'] = async (
      ...rest
    ): Promise<Awaited<ReturnType<typeof restorePose>>> => {
      const restored = await restorePose(...rest)
      assert.ok(sourceShownAtMs !== undefined)
      // The editor's echo, 8 ms after the placement's source show answered.
      context.mock.method(performance, 'now', () => sourceShownAtMs! + 8)
      harness.activateEditorGroup(3)
      context.mock.restoreAll()
      return restored
    }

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
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=a corrective show of the source that answers only after its Restore gave up and the learner closed the Study leaves no captured-source tab open; fails_when=the late show reopens the captured source after Close and it stays (b8aa8cb0, Cycle 0159 final-range CodeRabbit pass); why_new=the stalled-show test above never lets the show end; seam=none; no_claim=the keyboard the late show takes, the native timing
test('a corrective show that answers after its Restore gave up and the Study closed leaves no captured source open', async (context) => {
  // Arrange: the editor activates the Application's group as its replacement opens, then answers the corrective show only when the test lets it.
  const harness = await workspaceHarness(false)
  try {
    await harness.reader.open()
    const applicationTab = tabLabelled(harness, 'codebook · Application')
    assert.ok(applicationTab)
    harness.activateGroupOfTabBeforeNextPanel(applicationTab)
    let focusedShows = 0
    let answerTheShow: (() => void) | undefined
    let lateShowAnswered = false
    const show = harness.reader['showTextDocumentNoted'].bind(harness.reader)
    harness.reader['showTextDocumentNoted'] = (
      ...rest
    ): ReturnType<typeof show> => {
      if (rest[1]?.preserveFocus === false && ++focusedShows === 2) {
        const realNow = performance.now.bind(performance)
        // Past the bound once the wait has begun.
        setTimeout(() => {
          context.mock.method(performance, 'now', () => realNow() + 6_000)
        }, 20)
        return new Promise((resolve, reject) => {
          answerTheShow = (): void => {
            show(...rest).then((editor) => {
              lateShowAnswered = true
              resolve(editor)
            }, reject)
          }
        })
      }
      return show(...rest)
    }
    const state = harness.reader.presentationState()
    await assert.rejects(
      harness.reader.changePresentation(
        {
          presentationId: state.presentationId,
          expectedRevision: state.presentationControlRevision,
          mode: 'study-workspace',
          action: 'restore',
        },
        'agent',
      ),
    )
    context.mock.restoreAll()
    await harness.reader.close()
    assert.equal(tabLabelled(harness, 'Captured-overview.mts'), undefined)

    // Act
    answerTheShow?.()
    await waitUntil(() => lateShowAnswered, 'the late show answered')

    // Assert: the tab the late show opened is closed again.
    assert.equal(focusedShows, 2)
    await waitUntil(
      () => tabLabelled(harness, 'Captured-overview.mts') === undefined,
      'the captured source the late show opened closed',
    )
  } finally {
    context.mock.restoreAll()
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
    // The learner's file stays in the Application's group, behind the Application created again.
    assert.ok(
      arrangedGroups(harness)
        .find((group) => group.column === 1)
        ?.tabs.includes('notes.mts'),
    )
    assert.equal(harness.reader.inspect().view?.errors.join(' | '), '')
  } finally {
    await harness.close()
  }
})

// Value: protects=a chat's first presentation refuses, as creating the panes again did, when the window holds a second Application tab behind the one the open arranged (a pane an extension-host restart left), so the learner never gets a confirmed layout that Focus Application then refuses for two tabs; fails_when=the placement keeps the open's panes by their front tabs alone and confirms the layout with both Application tabs in the window (65d431c6); why_new=the other fallback tests change the front tab; seam=none; no_claim=how the second tab got there
test("the chat's first presentation refuses a second Application tab behind the one its open arranged, as creating the panes again did", async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    changeWindowAfterTheOpen(harness, (applicationTab) => {
      harness.leaveDeadCodebookPane('codebook.scopedBrowser', 1)
      const applicationGroup = harness.groups.find((group) =>
        group.tabs.includes(applicationTab),
      )
      assert.ok(applicationGroup)
      applicationGroup.activeTab = applicationTab
    })

    // Act
    const selecting = selectStudyAsTheChat(harness)

    // Assert
    await assert.rejects(selecting, (error: unknown) => {
      assert.match(
        String((error as { causeDetail?: unknown }).causeDetail),
        /The current presentation tab is not unique\./,
      )
      return true
    })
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
