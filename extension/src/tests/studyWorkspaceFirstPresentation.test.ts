/**
 * A chat's first presentation (`codebook_presentation`) of a cold default Study (Cycle 0159, Issue 400; Cycle 0158 Task 26).
 *
 * The chat's first call opens the Study, and the open arranges it: the Application above the source, the Study beside them. The presentation's placement then keeps the panes the open created instead of creating them a second time; the source still takes the keyboard, as the placement gives it. Creating the panes again gave an editor that named the Study's group active in between (VS Code 1.145.2 did so at the palette's Arrange, 8 ms after the source took the keyboard and 3 ms before the Application's tab opened again, in the committed take of Cycle 0094 task 12) the moment to make the presentation refuse with "Native focus changed while presentation panes moved; the learner focus was preserved.", although the learner did nothing.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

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
 * @returns The presentation's answer.
 * @example await selectStudyAsTheChat(harness)
 */
function selectStudyAsTheChat(harness: Harness) {
  const state = harness.reader.presentationState()
  return harness.reader.changePresentation(
    {
      presentationId: state.presentationId,
      expectedRevision: state.presentationControlRevision,
      mode: 'study-workspace',
      action: 'select',
    },
    'agent',
  )
}

// Value: protects=a chat's first presentation of a cold default Study keeps the panes its own open created and gives the source the keyboard, so the editor's activation of the Study's group cannot refuse it; fails_when=the placement creates the Application's and the Study's panes a second time after the open arranged them and refuses with "Native focus changed while presentation panes moved" (v0.2.154.0, Cycle 0158 Task 26), or the source no longer takes the keyboard; no_claim=the native editor's own timing of the activation (the fake sends it right before the next panel, as VS Code 1.145.2 did 3 ms before the Application's tab opened again), the MCP transport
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
