/**
 * Entries of a window whose only editor group is empty and locked (Cycle 0158, Issue 398).
 *
 * VS Code 1.148.0 opens no webview in such a group, whatever column is named: it adds a group beside it and reports that group before the pane's tab (Issue 398 attempts a10 and a11). The fake editor does the same at a panel's creation. A window comes to that state by a reload with a replay open, whose leftover Application group Codebook keeps locked, or by a lock the learner set.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { workspaceHarness } from './studyWorkspaceHarness'

/** The harness a test drives. */
type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** The Study's layout: the Application above the source, the explanation beside both. */
const STUDY_LAYOUT = {
  orientation: 0,
  groups: [
    { size: 0.55, groups: [{ size: 0.5 }, { size: 0.5 }] },
    { size: 0.45 },
  ],
}

/**
 * Lists the window's editor groups by column, with each group's lock, its tabs and the tab it shows.
 * @param harness - The workspace harness.
 * @returns One entry per group, in column order.
 * @example arrangedGroups(harness) // => [{ column: 1, locked: true, tabs: ['codebook · Application'], shown: 'codebook · Application' }]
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
 * Makes a window whose only editor group is empty and locked, with no Codebook record of it.
 * @returns The harness, with its reader closed.
 * @example const harness = await windowWithOneLockedGroup()
 */
async function windowWithOneLockedGroup(): Promise<Harness> {
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.leaveEmptyLockedGroup(1)
  return harness
}

/** The Study an entry from one locked group arranges: the Application keeps its place in the locked group. */
const ARRANGED_STUDY = [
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
]

// Value: protects=Open Study Workspace in a window whose only editor group is empty and locked arranges the Study, with the Application in that group, and the group keeps its lock; fails_when=the Application registers in the group the editor adds beside a locked only group, so the entry is refused with "Native panes or learner focus changed while the new application registered; the arrangement was preserved." (v0.2.153.0), or the lock is gone afterwards; no_claim=the editor's own placement, which the native checks of Issue 398 cover
test('Open Study Workspace arranges the Study when the only editor group is empty and locked, and the group keeps its lock', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  try {
    // Act
    await harness.reader.open()

    // Assert
    assert.deepEqual(arrangedGroups(harness), ARRANGED_STUDY)
    assert.deepEqual(harness.editorLayout(), STUDY_LAYOUT)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(harness.reader.inspect().view?.errors.join(' | '), '')
  } finally {
    await harness.close()
  }
})

// Value: protects=an agent's first presentation (codebook_presentation) in a window whose only editor group is empty and locked is confirmed, without the learner opening a file first; fails_when=the chat's first call answers PRESENTATION_UNAVAILABLE for the registration, as in Cycle 0157's VS Code check; no_claim=the MCP transport
test("the chat's first presentation is confirmed when the only editor group is empty and locked", async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  try {
    const state = harness.reader.presentationState()

    // Act
    const selected = await harness.reader.changePresentation(
      {
        presentationId: state.presentationId,
        expectedRevision: state.presentationControlRevision,
        mode: 'study-workspace',
        action: 'select',
      },
      'agent',
    )

    // Assert
    assert.equal(selected.layoutConfirmed, true)
    assert.deepEqual(arrangedGroups(harness), ARRANGED_STUDY)
  } finally {
    await harness.close()
  }
})

// Value: protects=a window reloaded while a replay was open (the Application's locked group above the recorded source's, both restored empty) opens the Study: the recorded lower leftover closes, the upper one is the only group then and keeps its lock; fails_when=the kept leftover's lock sends the Application into a group beside it and the entry is refused, at every attempt (Issue 398 attempt a11); no_claim=Developer: Reload Window itself, which the harness models by the restored groups and the earlier window's record
test('a window reloaded while a replay was open arranges the Study from the two empty groups the replay left', async () => {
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
  const lowerLeftover = harness.groups.find((group) => group.viewColumn === 2)
  assert.ok(lowerLeftover)
  try {
    // Act
    await harness.reader.open()

    // Assert
    assert.equal(harness.groups.includes(lowerLeftover), false)
    assert.deepEqual(arrangedGroups(harness), ARRANGED_STUDY)
    assert.deepEqual(harness.editorLayout(), STUDY_LAYOUT)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=an only group the learner never locked stays unlocked through an entry; fails_when=the entry locks a group it did not find locked; no_claim=the lock of a live run's own Application group, which its reservation sets
test('an unlocked only editor group stays unlocked when the Study opens in it', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.leaveEmptyGroup(1)
  try {
    // Act
    await harness.reader.open()

    // Assert
    assert.equal(
      arrangedGroups(harness).some((group) => group.locked),
      false,
    )
    assert.equal(
      harness.commands.includes('workbench.action.lockEditorGroup'),
      false,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a file the learner opens while the Application registers is still a learner's change: the entry refuses, closes its pane and gives the group its lock back; fails_when=the entry arranges over the learner's file, or leaves the group unlocked; no_claim=which group the editor opens the file in
test('a file opened while the Application registers refuses the entry, and the only group has its lock again', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const registerPanel = harness.delayPanelRegistration('codebook.scopedBrowser')
  const opening = harness.reader.open()
  const rejected = assert.rejects(
    opening,
    /Native panes or learner focus changed while the new application registered; the arrangement was preserved\./,
  )
  try {
    // Act
    await waitUntil(
      () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
      'pending native application',
      1_000,
    )
    harness.focusMutableDraft('learner-notes.ts', 1)
    registerPanel()
    await rejected

    // Assert
    assert.deepEqual(arrangedGroups(harness), [
      {
        column: 1,
        locked: true,
        tabs: ['learner-notes.ts'],
        shown: 'learner-notes.ts',
      },
    ])
    assert.equal(harness.reader.inspect().opened, false)
  } finally {
    registerPanel()
    await opening.catch(() => undefined)
    await harness.close()
  }
})

// Value: protects=a group the learner opens while the Application registers is never locked by the entry, which the lock command could reach; fails_when=the entry's lock lands on the learner's new group; no_claim=that the first group's lock comes back in that case: it stays off beside another group
test('a group the learner opens while the Application registers is not locked', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const registerPanel = harness.delayPanelRegistration('codebook.scopedBrowser')
  const opening = harness.reader.open()
  const rejected = assert.rejects(
    opening,
    /Native panes or learner focus changed while the new application registered/,
  )
  try {
    // Act
    await waitUntil(
      () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
      'pending native application',
      1_000,
    )
    harness.focusEmptyGroup(2)
    registerPanel()
    await rejected

    // Assert
    assert.equal(
      harness.commands.includes('workbench.action.lockEditorGroup'),
      false,
    )
    assert.equal(
      arrangedGroups(harness).some((group) => group.locked),
      false,
    )
  } finally {
    registerPanel()
    await opening.catch(() => undefined)
    await harness.close()
  }
})

// Value: protects=an entry cancelled while the editor takes the lock off creates no Application and gives the lock back; fails_when=the only group stays unlocked, or a pane appears after the cancellation; no_claim=a cancellation in the layout queue's wait, before the lock came off
test('an entry cancelled while the lock comes off opens no Application and puts the lock back', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const unlocking = harness.holdNextCommand(
    'workbench.action.unlockEditorGroup',
  )
  const cancellation = new AbortController()
  const opening = harness.reader.open(cancellation.signal)
  const rejected = assert.rejects(opening, { name: 'AbortError' })
  try {
    // Act
    await unlocking.started
    cancellation.abort()
    unlocking.release()
    await rejected

    // Assert
    assert.deepEqual(arrangedGroups(harness), [
      { column: 1, locked: true, tabs: [], shown: undefined },
    ])
    assert.equal(harness.panelColumn('codebook.scopedBrowser'), undefined)
  } finally {
    unlocking.release()
    await opening.catch(() => undefined)
    await harness.close()
  }
})

// Value: protects=after a refused first entry, the next Open Study Workspace in the same window succeeds without the learner opening a file; fails_when=a refusal leaves the window in a state every later entry is refused from, as v0.2.153.0 did; no_claim=the learner's own change that refused the first entry, which the tests above cover
test('the next Open Study Workspace arranges the Study after a refused entry left the only group locked', async () => {
  // Arrange: the learner's file refuses the first entry, then its tab closes.
  const harness = await windowWithOneLockedGroup()
  const registerPanel = harness.delayPanelRegistration('codebook.scopedBrowser')
  const refused = harness.reader.open()
  const rejected = assert.rejects(
    refused,
    /Native panes or learner focus changed/,
  )
  try {
    await waitUntil(
      () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
      'pending native application',
      1_000,
    )
    const notes = harness.focusMutableDraft('learner-notes.ts', 1)
    registerPanel()
    await rejected
    harness.closeTabByHand(notes.tab)

    // Act
    await harness.reader.open()

    // Assert
    assert.deepEqual(arrangedGroups(harness), ARRANGED_STUDY)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    registerPanel()
    await refused.catch(() => undefined)
    await harness.close()
  }
})
