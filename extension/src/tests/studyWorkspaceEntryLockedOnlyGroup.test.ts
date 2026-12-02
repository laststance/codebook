/**
 * Entries of a window whose only editor group is empty and locked (Cycle 0158, Issue 398).
 *
 * VS Code 1.148.0 opens no webview in such a group, whatever column is named: it adds a group beside it and reports that group before the pane's tab (Issue 398 attempts a10 and a11). The fake editor does the same at a panel's creation. A window comes to that state by a reload with a replay open, whose leftover Application group Codebook keeps locked, or by a lock the learner set.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { readerSeams, workspaceHarness } from './studyWorkspaceHarness'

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

/**
 * Collects the plain lines the reader writes to Output › Codebook from now on.
 * @param harness - The workspace harness.
 * @returns The lines written so far; the array fills as the reader writes.
 * @example const outputLines = collectOutputLines(harness)
 */
function collectOutputLines(harness: Harness): string[] {
  const outputLines: string[] = []
  harness.reader.diagnostics = {
    log: () => undefined,
    show: () => undefined,
    info: (line): void => {
      outputLines.push(line)
    },
  }
  return outputLines
}

/**
 * Tells when the next entry asked for its Application: it then stands in the layout queue, or its pane is registering.
 * @param harness - The workspace harness.
 * @returns Settles once the entry asked.
 * @example await entryAskedForApplication(harness)
 */
function entryAskedForApplication(harness: Harness): Promise<void> {
  return new Promise((resolve) => {
    const create = harness.reader['createEntryApplication'].bind(harness.reader)
    harness.reader['createEntryApplication'] = (...rest) => {
      const creating = create(...rest)
      resolve()
      return creating
    }
  })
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
    assert.equal(harness.peakPanels(), 0)
  } finally {
    unlocking.release()
    await opening.catch(() => undefined)
    await harness.close()
  }
})

for (const { ended, peakPanels, openAndEnd } of [
  {
    ended: 'a Close while the lock comes off',
    peakPanels: 0,
    openAndEnd: async (harness: Harness): Promise<void> => {
      const unlocking = harness.holdNextCommand(
        'workbench.action.unlockEditorGroup',
      )
      const rejected = assert.rejects(harness.reader.open())
      await unlocking.started
      const closing = harness.reader.close()
      unlocking.release()
      await closing
      await rejected
    },
  },
  {
    ended: 'a Close while the Application registers',
    peakPanels: 1,
    openAndEnd: async (harness: Harness): Promise<void> => {
      harness.delayPanelRegistration('codebook.scopedBrowser')
      const rejected = assert.rejects(harness.reader.open())
      await waitUntil(
        () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
        'pending native application',
        1_000,
      )
      await harness.reader.close()
      await rejected
    },
  },
  {
    ended: 'a cancellation while the Application registers',
    peakPanels: 1,
    openAndEnd: async (harness: Harness): Promise<void> => {
      harness.delayPanelRegistration('codebook.scopedBrowser')
      const cancellation = new AbortController()
      const rejected = assert.rejects(
        harness.reader.open(cancellation.signal),
        { name: 'AbortError' },
      )
      await waitUntil(
        () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
        'pending native application',
        1_000,
      )
      cancellation.abort()
      await rejected
    },
  },
  {
    ended: 'a failed creation of the Application',
    peakPanels: 0,
    openAndEnd: async (harness: Harness): Promise<void> => {
      harness.failNextPanelCreation('codebook.scopedBrowser')
      await assert.rejects(
        harness.reader.open(),
        /Injected native panel creation failure/,
      )
    },
  },
])
  // Value: protects=however the registration ends, the only group is left as it was: empty, with its lock and no Application; fails_when=the lock is given back only after a success or a refusal, or a pane appears after a Close; no_claim=an end in a window that has another group by then, whose lock stays off
  test(`${ended} leaves the only group empty and locked`, async () => {
    // Arrange
    const harness = await windowWithOneLockedGroup()
    try {
      // Act
      await openAndEnd(harness)

      // Assert
      assert.deepEqual(arrangedGroups(harness), [
        { column: 1, locked: true, tabs: [], shown: undefined },
      ])
      assert.equal(harness.panelColumn('codebook.scopedBrowser'), undefined)
      assert.equal(harness.peakPanels(), peakPanels)
    } finally {
      await harness.close()
    }
  })

// Value: protects=the lock of a group that came while the entry waited its turn in the layout queue stays; fails_when=the entry takes a lock off without looking at the window again once its turn came; no_claim=a group that comes while the unlock command itself runs
test('a locked group that came while the entry waited its turn keeps its lock', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  let endEarlierTransaction = (): void => {}
  const earlierTransaction = new Promise<void>((resolve) => {
    endEarlierTransaction = resolve
  })
  const earlier = harness.reader['withLayout'](
    undefined,
    () => earlierTransaction,
  )
  try {
    const asked = entryAskedForApplication(harness)
    const opening = harness.reader.open()
    await asked

    // Act
    harness.focusEmptyGroup(2)
    harness.lockGroupAsLearner(2)
    endEarlierTransaction()
    await earlier
    await opening

    // Assert
    assert.equal(
      harness.commands.includes('workbench.action.unlockEditorGroup'),
      false,
    )
    assert.equal(
      arrangedGroups(harness).find(({ column }) => column === 2)?.locked,
      true,
    )
  } finally {
    endEarlierTransaction()
    await harness.close()
  }
})

// Value: protects=the lock of a group the learner opens while the entry reads the layout, right before it takes a lock off, stays; fails_when=the unlock is sent after that read without looking at the window again; no_claim=a group that opens while the unlock command itself runs
test('a group the learner opens and locks while the layout is read keeps its lock', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const create = harness.reader['createEntryApplication'].bind(harness.reader)
  const layoutRead = new Promise<ReturnType<typeof harness.holdNextCommand>>(
    (resolve) => {
      harness.reader['createEntryApplication'] = (...rest) => {
        // The entry's next layout read is the one before its unlock.
        resolve(harness.holdNextCommand('vscode.getEditorLayout'))
        return create(...rest)
      }
    },
  )
  const opening = harness.reader.open()
  const held = await layoutRead
  try {
    await held.started

    // Act
    harness.focusEmptyGroup(2)
    harness.lockGroupAsLearner(2)
    held.release()
    await opening

    // Assert
    assert.equal(
      harness.commands.includes('workbench.action.unlockEditorGroup'),
      false,
    )
    assert.equal(
      arrangedGroups(harness).find(({ column }) => column === 2)?.locked,
      true,
    )
  } finally {
    held.release()
    await harness.close()
  }
})

// Value: protects=the learner's new only group gets no lock when the group whose lock came off was closed meanwhile; fails_when=the lock goes back to whichever group is the only one then; no_claim=a group opened beside the first one, which the entry leaves alone too
test('the learner’s new only group is not locked when the group whose lock came off was closed', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const registerPanel = harness.delayPanelRegistration('codebook.scopedBrowser')
  const opening = harness.reader.open()
  const rejected = assert.rejects(
    opening,
    /Native panes or learner focus changed while the new application registered/,
  )
  try {
    await waitUntil(
      () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
      'pending native application',
      1_000,
    )
    const [unlockedGroup] = harness.groups
    assert.ok(unlockedGroup)

    // Act
    harness.focusEmptyGroup(2)
    await harness.editor.window.tabGroups.close(unlockedGroup)
    await rejected

    // Assert
    assert.deepEqual(arrangedGroups(harness), [
      { column: 1, locked: false, tabs: [], shown: undefined },
    ])
    assert.equal(
      harness.commands.includes('workbench.action.lockEditorGroup'),
      false,
    )
  } finally {
    registerPanel()
    await harness.close()
  }
})

// Value: protects=an editor that refuses to set the lock again keeps the Study it opened; fails_when=the entry ends with the command's refusal although its Application stands in the group; no_claim=that the lock comes back in such an editor
test('an editor that refuses to set the lock again keeps the Study', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  harness.failNextCommand('workbench.action.lockEditorGroup')
  try {
    // Act
    await harness.reader.open()

    // Assert
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.deepEqual(
      arrangedGroups(harness).map(({ tabs }) => tabs),
      [
        ['codebook · Application'],
        ['Captured-overview.mts'],
        ['codebook · Study'],
      ],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=an open Study whose every editor the learner closed, and then the other groups, opens again in the locked group that is left; fails_when=only a reader's first entry takes the lock off; no_claim=a Study whose groups the learner left standing
test('Open Study Workspace arranges the Study again after the learner closed every editor and group of it', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  try {
    await harness.reader.open()
    for (const tab of harness.groups.flatMap((group) => [...group.tabs]))
      harness.closeTabByHand(tab)
    for (const group of harness.groups
      .filter(({ viewColumn }) => viewColumn > 1)
      .toReversed())
      await harness.editor.window.tabGroups.close(group)
    assert.deepEqual(arrangedGroups(harness), [
      { column: 1, locked: true, tabs: [], shown: undefined },
    ])

    // Act
    await harness.reader.open()

    // Assert
    assert.deepEqual(arrangedGroups(harness), ARRANGED_STUDY)
  } finally {
    await harness.close()
  }
})

// Value: protects=the lock of an only group that holds the learner's file stays untouched: the editor opens the Application there; fails_when=the entry takes the lock off a group that is not empty; no_claim=the editor's own placement, which the native checks of Issue 398 cover
test('the lock of an only group that holds the learner’s file is not taken off', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  harness.focusMutableDraft('learner-notes.ts', 1)
  try {
    // Act
    await harness.reader.open()

    // Assert
    assert.deepEqual(
      harness.commands.filter((command) => command.endsWith('lockEditorGroup')),
      [],
    )
    assert.equal(
      arrangedGroups(harness).find(({ tabs }) =>
        tabs.includes('learner-notes.ts'),
      )?.locked,
      true,
    )
  } finally {
    await harness.close()
  }
})

for (const { state, locked } of [
  { state: 'locked', locked: true },
  { state: 'not locked', locked: false },
] as const)
  // Value: protects=a run whose view is asked for while the entry's lock command is on its way waits for the entry's pane and uses it: both succeed and the group's lock is as it was; fails_when=the layout queue is released between the unlock and the pane's creation, so the run's preparation starts first, its New Group Above reads as the learner's change and the Open is refused (review finding of Cycle 0158), in a window whose only group was never locked too; no_claim=a run whose preparation starts before the entry
  test(`a run whose view is asked for while the lock comes off and the entry both succeed in a window whose only empty group is ${state}`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    if (locked) harness.leaveEmptyLockedGroup(1)
    else harness.leaveEmptyGroup(1)
    const registerPanel = harness.delayPanelRegistration(
      'codebook.scopedBrowser',
    )
    const unlocking = harness.holdNextCommand(
      'workbench.action.unlockEditorGroup',
    )
    try {
      const opening = harness.reader.open()
      await unlocking.started
      const viewing = harness.reader.presentation.createViewport(
        'mcp-run',
        () => {},
        () => {},
        'normal',
      )

      // Act
      unlocking.release()
      await waitUntil(
        () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
        'pending native application',
        1_000,
      )
      registerPanel()
      await opening
      await viewing

      // Assert: the run's view has its own locked group above the group the entry began in, whose lock is as it was.
      assert.deepEqual(arrangedGroups(harness), [
        {
          column: 1,
          locked: true,
          tabs: ['codebook · Application mcp-run'],
          shown: 'codebook · Application mcp-run',
        },
        {
          column: 2,
          locked,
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
      assert.equal(harness.counts().panels, 2)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    } finally {
      unlocking.release()
      registerPanel()
      await harness.close()
    }
  })

// Value: protects=the Application of a run that the layout queue ran before an Open stays when that Open's request is cancelled; fails_when=the Open counts the pane it found after its wait as the pane it created and closes it; no_claim=an Open that created the pane itself, whose refusal closes it
test('an Open cancelled after it waited for a run keeps the run’s Application', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.leaveEmptyGroup(1)
  const inserting = harness.holdNextCommand('workbench.action.newGroupAbove')
  const preparing = harness.reader['prepareApplicationGroup'](
    undefined,
    undefined,
    false,
    undefined,
    true,
  )
  const cancellation = new AbortController()
  const settle = harness.reader['settleInitialApp'].bind(harness.reader)
  harness.reader['settleInitialApp'] = async (
    signal,
    lifetime,
  ): Promise<void> => {
    await settle(signal, lifetime)
    // The request is cancelled once the Open's own wait for the pane ended.
    if (signal === cancellation.signal)
      cancellation.abort(new Error('the request was cancelled'))
  }
  try {
    await inserting.started
    const asked = entryAskedForApplication(harness)
    const opening = harness.reader.open(cancellation.signal)
    const rejected = assert.rejects(opening, /the request was cancelled/)
    await asked

    // Act
    inserting.release()
    const preparedPane = await preparing
    await rejected

    // Assert
    assert.equal(harness.reader['app'], preparedPane)
    assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
  } finally {
    inserting.release()
    await harness.close()
  }
})

// Value: protects=a Close that ends while the lock goes back ends the entry there: no Study groups are added and no record of them is written; fails_when=the closed reader's entry goes on to its arrangement, leaving empty groups and a record of them; no_claim=a Close before the pane registered, which the registration's wait notices
test('a Close that ends while the lock goes back leaves the one group and no record', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const locking = harness.holdNextCommand('workbench.action.lockEditorGroup')
  const opening = harness.reader.open()
  const rejected = assert.rejects(opening)
  try {
    await locking.started

    // Act
    await harness.reader.close()
    locking.release()
    await rejected

    // Assert
    assert.deepEqual(arrangedGroups(harness), [
      { column: 1, locked: true, tabs: [], shown: undefined },
    ])
    assert.equal(
      harness.applicationGroupMarkers.get('codebook.applicationGroup.v1'),
      undefined,
    )
  } finally {
    locking.release()
    await harness.close()
  }
})

// Value: protects=a group the learner opens while the lock goes back does not keep a lock: the lock command names no group and can reach that one; fails_when=the entry sends the bare command and never looks which group it locked; no_claim=that the first group's lock comes back in that case
test('a group the learner opens while the lock goes back is not left locked', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const locking = harness.holdNextCommand('workbench.action.lockEditorGroup')
  const opening = harness.reader.open().catch(() => undefined)
  try {
    await locking.started

    // Act
    const learnersGroup = harness.focusEmptyGroup(2)
    locking.release()
    await opening

    // Assert
    assert.equal(Boolean(learnersGroup.locked), false)
  } finally {
    locking.release()
    await harness.close()
  }
})

// Value: protects=a learner lock set after Application registration but before relock stays on the only group; fails_when=a no-report relock is mistaken for a misdirected lock and unlocks that group; why_new=existing relock tests cover refusal and misdirection, not a no-change report; seam=none; no_claim=the native timing of a learner command inside the 10 ms poll
test('a learner lock set after the Application registered stays on the only group', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const registerPanel = harness.delayPanelRegistration('codebook.scopedBrowser')
  const opening = harness.reader.open()
  try {
    await waitUntil(
      () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
      'pending native application',
      1_000,
    )

    // Act
    registerPanel()
    harness.lockGroupAsLearner(1)
    await opening

    // Assert
    assert.deepEqual(arrangedGroups(harness), ARRANGED_STUDY)
  } finally {
    registerPanel()
    await harness.close()
  }
})

// Value: protects=cancellation after registration while the only group's lock is being restored stops the entry with the lock restored; fails_when=the post-relock cancellation check is removed and Study panes are arranged; why_new=Close during relock is covered, cancellation is not; seam=none; no_claim=the UI that sends the cancellation
test('a cancellation while the lock goes back leaves the only group empty and locked', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const locking = harness.holdNextCommand('workbench.action.lockEditorGroup')
  const cancellation = new AbortController()
  const opening = harness.reader.open(cancellation.signal)
  const rejected = assert.rejects(opening, /the request was cancelled/)
  try {
    await locking.started

    // Act
    cancellation.abort(new Error('the request was cancelled'))
    locking.release()
    await rejected

    // Assert
    assert.deepEqual(arrangedGroups(harness), [
      { column: 1, locked: true, tabs: [], shown: undefined },
    ])
    assert.equal(
      harness.applicationGroupMarkers.get('codebook.applicationGroup.v1'),
      undefined,
    )
  } finally {
    locking.release()
    await harness.close()
  }
})

// Value: protects=an entry whose corrective unlock is refused still finishes with its registered Application; fails_when=the corrective unlock's refusal rejects the entry; why_new=misdirected relock and relock refusal are covered, corrective refusal is not; seam=none; no_claim=whether a later command can unlock the learner's group
test('an editor that refuses the corrective unlock keeps the Study', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const locking = harness.holdNextCommand('workbench.action.lockEditorGroup')
  const opening = harness.reader.open()
  try {
    await locking.started
    const learnersGroup = harness.focusEmptyGroup(2)
    harness.failNextCommand('workbench.action.unlockEditorGroup')

    // Act
    locking.release()
    await opening

    // Assert
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(Boolean(learnersGroup.locked), true)
  } finally {
    locking.release()
    await harness.close()
  }
})

// Value: protects=the learner's current group when a misdirected relock lands in a group that is no longer active; fails_when=the targetless corrective unlock runs anyway and acts on the learner's current group; why_new=the corrective tests cover a target still active or a refused command, not activation moving on; seam=none; no_claim=whether the mislocked earlier group can be recovered without stealing focus
test('the learner’s current group is left alone when a misdirected relock lands behind it', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const locking = harness.holdNextCommand('workbench.action.lockEditorGroup')
  const opening = harness.reader.open()
  try {
    await locking.started
    harness.focusEmptyGroup(2)
    harness.focusEmptyGroup(3)
    const current = harness.focusMutableDraft('current.ts', 3)
    harness.activateEditorGroup(2)
    harness.activateGroupOfTabAfterNextLock(current.tab)
    const unlocksBefore = harness.commands.filter(
      (command) => command === 'workbench.action.unlockEditorGroup',
    ).length

    // Act
    locking.release()
    await opening

    // Assert
    assert.equal(harness.editor.window.tabGroups.activeTabGroup.viewColumn, 3)
    assert.equal(
      harness.commands.filter(
        (command) => command === 'workbench.action.unlockEditorGroup',
      ).length,
      unlocksBefore,
    )
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    locking.release()
    await harness.close()
  }
})

// Value: protects=an editor that refuses the unlock command opens the Study in an only group that was not locked; fails_when=the entry ends with the command's refusal although the group needed no unlock; no_claim=a locked only group in such an editor, whose registration is refused
test('an editor that refuses the unlock still opens the Study in an only group that is not locked', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.leaveEmptyGroup(1)
  harness.failNextCommand('workbench.action.unlockEditorGroup')
  try {
    // Act
    await harness.reader.open()

    // Assert
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=an only group that was never locked stays unlocked when the editor's report of its activation was still on its way: with one group that report lists every group, as a lock's change does; fails_when=the entry takes the report for the lock's change and locks the group at the end; no_claim=a report that comes while the unlock command itself runs, which no native take shows
test('a late report of the only group’s activation is not taken for its lock', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.leaveEmptyGroup(1)
  const execute = harness.editor.commands.executeCommand
  let isReportPending = true
  harness.editor.commands.executeCommand = function (
    this: unknown,
    name: string,
    ...rest: unknown[]
  ) {
    // The report reaches the extension host with the next command's answer.
    if (isReportPending && !harness.reader['app']) {
      isReportPending = false
      harness.leaveEmptyGroup(1)
    }
    return execute.call(this, name, ...rest)
  }
  try {
    // Act
    await harness.reader.open()

    // Assert
    assert.equal(isReportPending, false)
    assert.equal(
      arrangedGroups(harness).some((group) => group.locked),
      false,
    )
  } finally {
    harness.editor.commands.executeCommand = execute
    await harness.close()
  }
})

/**
 * Makes a Cursor window whose Agent chat is no editor part (a view in the side bar, or closed), with one group that the learner emptied by closing its only file: Cursor closes that group as soon as another is added above it.
 * @returns The harness, with its reader's own timer stopped.
 * @example const harness = await cursorWindowWithOneEmptiedGroup()
 */
async function cursorWindowWithOneEmptiedGroup(): Promise<Harness> {
  const harness = await workspaceHarness()
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  const file = harness.focusMutableDraft('popup.js', 1)
  harness.useHostAppName('Cursor')
  harness.closeEmptiedGroupAtInsertion()
  // Every tab of the one group closes, the fixture's own too.
  for (const tab of harness.groups.flatMap((group) => [...group.tabs]))
    if (tab !== file.tab) harness.closeTabByHand(tab)
  harness.closeTabByHand(file.tab)
  return harness
}

// Value: protects=a run's view opens at the first attempt in Cursor while its Agent chat is no editor part and the only group was emptied: Cursor closes that group as Codebook adds the Application's above it, so the new group, which Codebook locks, is the window's only one; fails_when=the Application is created in that locked only group, so the editor adds a group beside it and the run is refused with the registration's sentence; no_claim=Cursor's own close of an emptied group, which closeEmptiedGroupAtInsertion models
test('a run’s view opens in Cursor when its own new group is the only group left', async () => {
  // Arrange
  const harness = await cursorWindowWithOneEmptiedGroup()
  try {
    // Act
    await harness.reader.presentation.createViewport(
      'owned-run',
      () => {},
      () => {},
      'normal',
    )

    // Assert: the view stands in its locked group.
    const viewGroup = harness.groups.find((group) =>
      group.tabs.some(
        (tab) =>
          tab.input instanceof harness.editor.TabInputWebview &&
          tab.input.viewType.endsWith('codebook.scopedBrowser'),
      ),
    )
    assert.ok(viewGroup)
    assert.equal(viewGroup.viewColumn, 1)
    assert.equal(Boolean(viewGroup.locked), true)
  } finally {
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

// Value: protects=no lock command follows an unlock whose report names a group the learner opened and locked while it was on its way: the lock commands name no group, so the entry changes no further lock, keeps the only group's lock as it was and refuses with the registration's sentence (decisions O14 and O17 of Issue 398); fails_when=the entry locks the group the report names while that group is the active one (the corrective lock of pass 1), which a rebuild for that group's index or label names too, or opens the Application anyway; no_claim=the lock the learner set on the new group at that moment, which the unlock may take off (the README states that limit)
test('an unlock that reaches a group the learner opened and locked meanwhile sends no lock command, and the entry refuses', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const unlocking = harness.holdNextCommand(
    'workbench.action.unlockEditorGroup',
  )
  const refused = assert.rejects(harness.reader.open(), {
    message:
      'Native panes or learner focus changed while the new application registered; the arrangement was preserved.',
  })
  try {
    await unlocking.started

    // Act
    harness.focusEmptyGroup(2)
    harness.lockGroupAsLearner(2)
    unlocking.release()
    await refused

    // Assert
    assert.equal(
      harness.commands.includes('workbench.action.lockEditorGroup'),
      false,
    )
    assert.equal(arrangedGroups(harness)[0]?.locked, true)
  } finally {
    unlocking.release()
    await harness.close()
  }
})

// Value: protects=a whole tab model that changes no group or tab while the entry's unlock is on its way, as VS Code 1.148.0 sends for a group's index or label, locks no group even when it names a group the learner opened meanwhile, and the entry refuses with the registration's sentence; fails_when=the entry takes that model for the unlock's lock change of the named group and locks that group, which never had a lock (red team of review pass 2 of Cycle 0158); no_claim=which change of the editor sent the model
test('a tab model rebuilt with no change while the unlock is on its way locks no group the learner opened', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const unlocking = harness.holdNextCommand(
    'workbench.action.unlockEditorGroup',
  )
  const refused = assert.rejects(harness.reader.open(), {
    message:
      'Native panes or learner focus changed while the new application registered; the arrangement was preserved.',
  })
  try {
    await unlocking.started

    // Act
    harness.focusEmptyGroup(2)
    harness.reportUnchangedTabModel()
    unlocking.release()
    await refused

    // Assert
    assert.deepEqual(arrangedGroups(harness), [
      { column: 1, locked: true, tabs: [], shown: undefined },
      { column: 2, locked: false, tabs: [], shown: undefined },
    ])
    assert.equal(
      harness.commands.includes('workbench.action.lockEditorGroup'),
      false,
    )
  } finally {
    unlocking.release()
    await harness.close()
  }
})

// Value: protects=a third group the learner activates once the entry's unlock reached a group the learner locked gets no lock: the entry sends no lock command after an unlock whose report names another group than the only one; fails_when=the entry locks the group the report names while it is the active one, and that command, which names no group, reaches the group the learner activated before it ran (review pass 2 of Cycle 0158, outside voice 4); no_claim=the lock the learner set on the second group, which the unlock may take off (the README states that limit)
test('a third group the learner activates after the unlock reached a group the learner locked gets no lock', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const unlocking = harness.holdNextCommand(
    'workbench.action.unlockEditorGroup',
  )
  const opening = harness.reader.open().then(
    () => undefined,
    () => undefined,
  )
  try {
    await unlocking.started
    harness.focusEmptyGroup(2)
    harness.focusEmptyGroup(3)
    harness.activateEditorGroup(2)
    harness.lockGroupAsLearner(2)
    const locking = harness.holdNextCommand('workbench.action.lockEditorGroup')

    // Act
    unlocking.release()
    // A lock command after the unlock is held here, while the second group is still the active one.
    await Promise.race([locking.started, opening])
    harness.activateEditorGroup(3)
    locking.release()
    await opening

    // Assert
    assert.equal(
      arrangedGroups(harness).find(({ column }) => column === 3)?.locked,
      false,
    )
    assert.equal(
      harness.commands.includes('workbench.action.lockEditorGroup'),
      false,
    )
  } finally {
    unlocking.release()
    await harness.close()
  }
})

// Value: protects=a file the learner opens in the only group while the entry's unlock is on its way refuses the entry with the registration's sentence before any Application pane exists, and that group has its lock again with the file in it: VS Code 1.148.0 reports that tab alone, with no group change (host trace vscode-replay-reload-chat-open-vscode-1.148.0 at 50,477 ms), and the unlock's whole tab model that follows shows it; fails_when=the entry takes the file for part of its starting layout and puts the Application in front of it (review pass 3 of Cycle 0158, outside voice 3), or reads that model as none of the only group's lock because it shows a tab, or because no group change came with the tab, and leaves the group unlocked (pass 2, outside voice 3); no_claim=Cursor's order of reports, which the next test covers
test('a file the learner opens in the locked only group while the unlock is on its way refuses the entry and leaves that group locked again', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const unlocking = harness.holdNextCommand(
    'workbench.action.unlockEditorGroup',
  )
  const opening = harness.reader.open()
  const refused = assert.rejects(
    opening,
    /Native panes or learner focus changed while the new application registered; the arrangement was preserved\./,
  )
  try {
    await unlocking.started

    // Act
    harness.openAnnouncedKeptFile('learner-notes.ts', 1)
    unlocking.release()
    await refused

    // Assert
    assert.equal(
      arrangedGroups(harness).find(({ tabs }) =>
        tabs.includes('learner-notes.ts'),
      )?.locked,
      true,
    )
    assert.equal(harness.peakPanels(), 0)
  } finally {
    unlocking.release()
    await opening.catch(() => undefined)
    await harness.close()
  }
})

// Value: protects=a group the learner opens while the entry's unlock is on its way refuses the entry with the registration's sentence before any Application pane exists, and the entry sends no lock command: the unlock acts on the active group, which the learner's new group is, so the first group keeps the lock the command never reached and the new group gets none; fails_when=the entry takes that group for part of its starting layout and registers the Application beside it, or locks a group after an unlock whose report names none (review pass 3 of Cycle 0158, outside voice 3); no_claim=the lock the learner set on the new group at that moment, which the unlock may take off (the README states that limit)
test('a group the learner opens while the unlock is on its way refuses the entry and receives no lock', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const unlocking = harness.holdNextCommand(
    'workbench.action.unlockEditorGroup',
  )
  const opening = harness.reader.open()
  const refused = assert.rejects(
    opening,
    /Native panes or learner focus changed while the new application registered; the arrangement was preserved\./,
  )
  try {
    await unlocking.started

    // Act
    harness.focusEmptyGroup(2)
    unlocking.release()
    await refused

    // Assert
    assert.deepEqual(arrangedGroups(harness), [
      { column: 1, locked: true, tabs: [], shown: undefined },
      { column: 2, locked: false, tabs: [], shown: undefined },
    ])
    assert.equal(
      harness.commands.includes('workbench.action.lockEditorGroup'),
      false,
    )
    assert.equal(harness.peakPanels(), 0)
  } finally {
    unlocking.release()
    await opening.catch(() => undefined)
    await harness.close()
  }
})

// Value: protects=no lock command follows an unlock that reached the first group while the learner's second group stands beside it: the lock goes back only while the first group is the only one, because the command names no group; fails_when=the entry gives the first group its lock back beside a group the learner opened, where the command could reach the learner's group instead (review pass 3 of Cycle 0158, outside voice 3); no_claim=the lock of the first group, which the README states stays off beside another group
test('the first group gets no lock command when the learner opened a second group and came back to it while the unlock is on its way', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const unlocking = harness.holdNextCommand(
    'workbench.action.unlockEditorGroup',
  )
  const opening = harness.reader.open()
  const refused = assert.rejects(
    opening,
    /Native panes or learner focus changed while the new application registered; the arrangement was preserved\./,
  )
  try {
    await unlocking.started

    // Act
    harness.focusEmptyGroup(2)
    harness.activateEditorGroup(1)
    unlocking.release()
    await refused

    // Assert
    assert.deepEqual(arrangedGroups(harness), [
      { column: 1, locked: false, tabs: [], shown: undefined },
      { column: 2, locked: false, tabs: [], shown: undefined },
    ])
    assert.equal(
      harness.commands.includes('workbench.action.lockEditorGroup'),
      false,
    )
    assert.equal(harness.peakPanels(), 0)
  } finally {
    unlocking.release()
    await opening.catch(() => undefined)
    await harness.close()
  }
})

// Value: protects=a file the learner opens in an only group that was never locked while the entry's unlock is on its way refuses the entry with the registration's sentence before any Application pane exists, and no lock command is sent: the unlock changes no lock there, so no report names the group; fails_when=the entry takes the file for part of its starting layout and puts the Application in front of it (review pass 3 of Cycle 0158, outside voice 3), or locks the group because a lock was taken off it; no_claim=a locked group, which the test before covers
test('a file the learner opens in an only group that is not locked while the unlock is on its way refuses the entry and sends no lock command', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.leaveEmptyGroup(1)
  const unlocking = harness.holdNextCommand(
    'workbench.action.unlockEditorGroup',
  )
  const opening = harness.reader.open()
  const refused = assert.rejects(
    opening,
    /Native panes or learner focus changed while the new application registered; the arrangement was preserved\./,
  )
  try {
    await unlocking.started

    // Act
    harness.openAnnouncedKeptFile('learner-notes.ts', 1)
    unlocking.release()
    await refused

    // Assert
    assert.deepEqual(arrangedGroups(harness), [
      {
        column: 1,
        locked: false,
        tabs: ['learner-notes.ts'],
        shown: 'learner-notes.ts',
      },
    ])
    assert.equal(
      harness.commands.includes('workbench.action.lockEditorGroup'),
      false,
    )
    assert.equal(harness.peakPanels(), 0)
  } finally {
    unlocking.release()
    await opening.catch(() => undefined)
    await harness.close()
  }
})

// Value: protects=the only group gets its lock back when the learner opens a terminal in it while the entry's unlock is on its way, in an editor that follows each tab's report with a whole tab model (Cursor 3.29.9, host trace cursor-standard-chat-closed-cursor-3.29.9): that rebuild is skipped and the lock's own model counts; fails_when=the entry reads the lock's model as none of the only group's lock because it shows the terminal, and leaves the group unlocked (review pass 2 of Cycle 0158, outside voice 3); no_claim=Cursor 3.32.24, whose takes report a tab with no rebuild, where such a lock may stay off (the README states that limit)
test('a terminal the learner opens in the locked only group while the unlock is on its way leaves that group locked again in Cursor', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  harness.useHostAppName('Cursor')
  harness.replaceGroupObjectsOnTabChanges()
  const unlocking = harness.holdNextCommand(
    'workbench.action.unlockEditorGroup',
  )
  const opening = harness.reader.open().catch(() => undefined)
  try {
    await unlocking.started

    // Act
    harness.focusEditorTerminal(1)
    unlocking.release()
    await opening

    // Assert
    assert.equal(
      arrangedGroups(harness).find(({ tabs }) => tabs.includes('bash'))?.locked,
      true,
    )
  } finally {
    unlocking.release()
    await harness.close()
  }
})

// Value: protects=a group the learner opens with a terminal while the entry's unlock is on its way stays unlocked in an editor that follows each tab's report with a whole tab model (Cursor 3.29.9), and no lock command follows the unlock; fails_when=the entry takes that rebuild, which names the learner's group, for the unlock's lock change and locks that group (review pass 2 of Cycle 0158, outside voice 2); no_claim=whether the entry then arranges the Study
test('a terminal the learner opens in a new group while the unlock is on its way leaves that group unlocked in Cursor', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  harness.useHostAppName('Cursor')
  harness.replaceGroupObjectsOnTabChanges()
  const unlocking = harness.holdNextCommand(
    'workbench.action.unlockEditorGroup',
  )
  const opening = harness.reader.open().catch(() => undefined)
  try {
    await unlocking.started

    // Act
    harness.focusEmptyGroup(2)
    harness.focusEditorTerminal(2)
    unlocking.release()
    await opening

    // Assert
    assert.equal(
      arrangedGroups(harness).find(({ tabs }) => tabs.includes('bash'))?.locked,
      false,
    )
    assert.equal(
      harness.commands.includes('workbench.action.lockEditorGroup'),
      false,
    )
  } finally {
    unlocking.release()
    await harness.close()
  }
})

// Value: protects=an only group the learner never locked stays unlocked when the learner opens a terminal in it while the entry's unlock is on its way, in an editor that answers every tab change with a whole tab model (Cursor 3.23.12); fails_when=the entry takes that model, which lists every group of a one-group window, for the unlock's lock change and locks the group once the Application registered (review pass 1 of Cycle 0158); no_claim=an activation of the only group, which the editors send only after another group was active
test('a terminal the learner opens in the only group while the unlock is on its way leaves that group unlocked', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.leaveEmptyGroup(1)
  harness.useHostAppName('Cursor')
  harness.replaceGroupObjectsOnTabChanges()
  const unlocking = harness.holdNextCommand(
    'workbench.action.unlockEditorGroup',
  )
  const opening = harness.reader.open().catch(() => undefined)
  try {
    await unlocking.started

    // Act
    harness.focusEditorTerminal(1)
    unlocking.release()
    await opening

    // Assert
    assert.equal(
      harness.commands.includes('workbench.action.lockEditorGroup'),
      false,
    )
    assert.equal(
      arrangedGroups(harness).find(({ tabs }) => tabs.includes('bash'))?.locked,
      false,
    )
  } finally {
    unlocking.release()
    await harness.close()
  }
})

// Value: protects=a terminal the learner opens in an only group that was never locked while the entry's unlock is on its way refuses the entry with the registration's sentence before any Application pane exists, in an editor that answers every tab change with a whole tab model (Cursor 3.23.12): that model comes with the tab and is skipped, so no report names the group and no lock command is sent; fails_when=the entry takes that model for the unlock's lock change and locks the group, or takes the terminal for part of its starting layout and puts the Application in front of it (review pass 3 of Cycle 0158, outside voice 3); no_claim=a report that comes alone for the tab, which the file test before covers for VS Code
test('a terminal the learner opens in an only group that is not locked while the unlock is on its way refuses the entry in Cursor', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.leaveEmptyGroup(1)
  harness.useHostAppName('Cursor')
  harness.replaceGroupObjectsOnTabChanges()
  const unlocking = harness.holdNextCommand(
    'workbench.action.unlockEditorGroup',
  )
  const opening = harness.reader.open()
  const refused = assert.rejects(
    opening,
    /Native panes or learner focus changed while the new application registered; the arrangement was preserved\./,
  )
  try {
    await unlocking.started

    // Act
    harness.focusEditorTerminal(1)
    unlocking.release()
    await refused

    // Assert
    assert.deepEqual(arrangedGroups(harness), [
      { column: 1, locked: false, tabs: ['bash'], shown: 'bash' },
    ])
    assert.equal(
      harness.commands.includes('workbench.action.lockEditorGroup'),
      false,
    )
    assert.equal(harness.peakPanels(), 0)
  } finally {
    unlocking.release()
    await opening.catch(() => undefined)
    await harness.close()
  }
})

// Value: protects=an Open and a run's view that both wait for the same Application's registration give the only group its lock back with one lock command; fails_when=each waiting caller sends its own lock command, so a learner's unlock between the two is undone by the second (review pass 1 of Cycle 0158); no_claim=the lock the run's own preparation sets on its new group, which follows the return
test('an Open and a run that wait for one Application give the only group its lock back with one command', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const registerPanel = harness.delayPanelRegistration('codebook.scopedBrowser')
  const waitForRegistration = harness.reader['waitForAppRegistration'].bind(
    harness.reader,
  )
  let returnsFromRegistration = 0
  harness.reader['waitForAppRegistration'] = async (...rest): Promise<void> => {
    try {
      return await waitForRegistration(...rest)
    } finally {
      returnsFromRegistration++
    }
  }
  const relocking = harness.holdNextCommand('workbench.action.lockEditorGroup')
  try {
    const opening = harness.reader.open()
    await waitUntil(
      () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
      'pending native application',
      1_000,
    )
    const viewing = harness.reader.presentation.createViewport(
      'mcp-run',
      () => {},
      () => {},
      'normal',
    )

    // Act
    registerPanel()
    await relocking.started
    await waitUntil(
      () => returnsFromRegistration === 2,
      'the Open and the run back from the registration',
      1_000,
    )
    const locksWhileReturnHeld = harness.commands.filter(
      (command) => command === 'workbench.action.lockEditorGroup',
    ).length
    relocking.release()
    await opening
    await viewing

    // Assert
    assert.equal(locksWhileReturnHeld, 1)
  } finally {
    relocking.release()
    registerPanel()
    await harness.close()
  }
})

// Value: protects=Open Study Workspace with a saved Living book layout in a window whose only group is empty and locked arranges the Living book, and that group keeps its lock: the editor adds the Application's column-two group whatever the lock and reports it before the pane's tab, which the registration waits for; fails_when=the registration takes that empty new group for one the learner opened and refuses the Open with "Native panes or learner focus changed while the new application registered; the arrangement was preserved." (review pass 2 of Cycle 0158, outside voice 1), or the entry takes the lock off a group the Application never opens in (pass 1); no_claim=the editor's own report order, which the native checks of Issue 398 cover
test('the only group keeps its lock when a saved Living book layout opens the Application beside it', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  harness.presentationPreferences.set('codebook.presentation.v1', {
    version: 1,
    mode: 'living-book',
  })
  const reader = harness.createReader()
  try {
    // Act
    await reader.open()

    // Assert
    assert.deepEqual(arrangedGroups(harness), [
      {
        column: 1,
        locked: true,
        tabs: ['codebook · Study'],
        shown: 'codebook · Study',
      },
      {
        column: 2,
        locked: false,
        tabs: ['codebook · Application'],
        shown: 'codebook · Application',
      },
      {
        column: 3,
        locked: false,
        tabs: ['Captured-overview.mts'],
        shown: 'Captured-overview.mts',
      },
    ])
    assert.equal(reader.presentationState().layoutConfirmed, true)
    assert.equal(
      harness.commands.includes('workbench.action.unlockEditorGroup'),
      false,
    )
  } finally {
    await reader.dispose()
    await harness.close()
  }
})

// Value: protects=an editor that rejects the command which sets the only group's lock again leaves one Output › Codebook line naming that command and the editor's message: the entry goes on without the lock, so the line is the only trace of a group that stays unlocked; fails_when=the rejection is swallowed with no line; no_claim=that the lock comes back in such an editor
test('an editor that rejects the lock that goes back leaves one Output line naming the command', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const outputLines = collectOutputLines(harness)
  harness.failNextCommand('workbench.action.lockEditorGroup')
  try {
    // Act
    await harness.reader.open()

    // Assert
    assert.deepEqual(outputLines, [
      'Editor group lock: workbench.action.lockEditorGroup was rejected: Native layout command failed',
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=an editor that rejects the unlock before the Application opens leaves one Output › Codebook line naming that command and the editor's message; fails_when=the rejection is swallowed with no line, so an Application that the editor refused to place in a locked group has no trace of the unlock that failed; no_claim=a locked only group in such an editor, whose registration is refused
test('an editor that rejects the unlock leaves one Output line naming the command', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.leaveEmptyGroup(1)
  const outputLines = collectOutputLines(harness)
  harness.failNextCommand('workbench.action.unlockEditorGroup')
  try {
    // Act
    await harness.reader.open()

    // Assert
    assert.deepEqual(outputLines, [
      'Editor group lock: workbench.action.unlockEditorGroup was rejected: Native layout command failed',
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=an editor that rejects the unlock which takes off a lock the relock set on a group the learner opened leaves one Output › Codebook line naming that command and the editor's message; fails_when=the rejection is swallowed with no line, so the learner's group stays locked with no trace; no_claim=whether a later command can unlock that group
test('an editor that rejects the corrective unlock leaves one Output line naming the command', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const outputLines = collectOutputLines(harness)
  const locking = harness.holdNextCommand('workbench.action.lockEditorGroup')
  const opening = harness.reader.open()
  try {
    await locking.started
    harness.focusEmptyGroup(2)
    harness.failNextCommand('workbench.action.unlockEditorGroup')

    // Act
    locking.release()
    await opening

    // Assert
    assert.deepEqual(outputLines, [
      'Editor group lock: workbench.action.unlockEditorGroup was rejected: Native layout command failed',
    ])
  } finally {
    locking.release()
    await harness.close()
  }
})

// Value: protects=a Close that finds the only group's lock still off, with no entry left to give it back, writes one Output › Codebook line saying the lock was not given back; fails_when=the lock stays off with no trace in the channel; no_claim=that the lock comes back: nothing gives it back at that Close
test('a Close that finds the only group’s lock still off with no entry to return it writes one Output line', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const outputLines = collectOutputLines(harness)
  // The Application is created in the layout queue with the lock off, and no caller of settleInitialApp follows, as when a run's preparation ends between the two.
  await harness.reader['withLayout'](undefined, (_lifetime, assertCurrent) =>
    harness.reader['ensureAppInQueue'](assertCurrent),
  )
  try {
    // Act
    await harness.reader.close()

    // Assert
    assert.deepEqual(outputLines, [
      'Editor group lock: the Study workspace closed before the lock of the first editor group, taken off for the Application, was given back',
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=a Close while an entry still waits for its Application's registration writes no line about a lock that was not given back: that entry gives the lock back as soon as it sees the Close; fails_when=the Close reports the lock as lost although the waiting entry returns it, which a window whose commands answer at once makes certain because the entry's poll has not run yet; no_claim=a Close that arrives while the lock goes back, which 'a Close that ends while the lock goes back leaves the one group and no record' covers
test('a Close while the Application registers writes no Output line about the lock that the entry gives back', async () => {
  // Arrange
  const harness = await windowWithOneLockedGroup()
  const outputLines = collectOutputLines(harness)
  harness.delayPanelRegistration('codebook.scopedBrowser')
  const rejected = assert.rejects(harness.reader.open())
  try {
    await waitUntil(
      () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
      'pending native application',
      1_000,
    )

    // Act
    await harness.reader.close()
    await rejected

    // Assert
    assert.deepEqual(outputLines, [])
    assert.deepEqual(arrangedGroups(harness), [
      { column: 1, locked: true, tabs: [], shown: undefined },
    ])
  } finally {
    await harness.close()
  }
})
