import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { readerSeams, workspaceHarness } from './studyWorkspaceHarness'
import { holdKeyboardInUnlistedChat } from './utils/holdKeyboardInUnlistedChat'
import { openRunOutputColumn } from './utils/openRunOutputColumn'

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** The key of the record an earlier window leaves in the workspace state. */
const RECORD_KEY = 'codebook.applicationGroup.v1'

/** Reads the widths of the editor's columns from left to right. */
function widths(harness: Harness): number[] {
  return (harness.editorLayout() as { groups: { size: number }[] }).groups.map(
    ({ size }) => size,
  )
}

/** Reads the tabs of the editor's columns from left to right. */
function columns(harness: Harness): string[][] {
  return harness.groups.map((group) => group.tabs.map(({ label }) => label))
}

/**
 * Makes the window an editor restart leaves: Codebook's columns stand empty, the first one with its lock, and the workspace state holds the earlier window's record.
 * @param recorded - The columns the record names, in the grid it describes.
 * @param columnWidths - The grid the editor restored.
 * @param recordedWidths - The grid of the record; left out, the restored one.
 * @returns The window, with `dw` open in each column the record does not name.
 */
async function restartedWindow(
  recorded: readonly number[],
  columnWidths: readonly number[],
  recordedWidths: readonly number[] = columnWidths,
): Promise<Harness> {
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({
    orientation: 0,
    groups: columnWidths.map((size) => ({ size })),
  })
  harness.applicationGroupMarkers.set(RECORD_KEY, {
    writer: 'the window before the restart',
    ...(recorded.length > 1
      ? { version: 2, columns: recorded }
      : { version: 1, column: recorded[0] }),
    groupCount: recordedWidths.length,
    layout: {
      orientation: 0,
      groups: recordedWidths.map((size) => ({ size })),
    },
  })
  for (const { viewColumn } of [...harness.groups])
    if (viewColumn === 1) harness.leaveEmptyLockedGroup(1)
    else harness.leaveEmptyGroup(viewColumn)
  for (const { viewColumn } of [...harness.groups])
    if (!recorded.includes(viewColumn))
      harness.focusMutableDraft('dw', viewColumn)
  return harness
}

/** Starts the window's Codebook as its activation does and waits until the start has settled. */
async function startCodebook(harness: Harness): Promise<void> {
  harness.controls.closesLeftoversAtStart = true
  const reader = harness.createReader()
  await waitUntil(() => !reader['arranging'], 'the start of Codebook')
}

for (const host of ['VS Code', 'Cursor'])
  // protects=after an editor restart an empty locked column takes half of the window until a Study opens (first frame of Cycle 0191's `expo58-library-reopen.mp4`); fails_when=activation leaves the column, or moves the keyboard to prove it.
  test(`in ${host} the empty column an earlier window left closes as Codebook starts, and the learner’s file keeps the keyboard`, async () => {
    // Arrange
    const harness = await restartedWindow([1], [684, 616])
    if (host === 'Cursor') {
      harness.useHostAppName('Cursor')
      harness.replaceGroupObjectsOnTabChanges()
    }
    const commandsBefore = harness.commands.length
    try {
      // Act
      await startCodebook(harness)

      // Assert
      assert.deepEqual(columns(harness), [['dw']])
      assert.deepEqual(
        harness.commands
          .slice(commandsBefore)
          .filter((command) => command !== 'vscode.getEditorLayout'),
        [],
      )
      assert.equal(harness.textEditorWithKeyboard(), 'dw')
      assert.equal(harness.applicationGroupMarkers.get(RECORD_KEY), undefined)
      assert.deepEqual(harness.informationMessages, [])
    } finally {
      await harness.close()
    }
  })

// protects=a window restarted with a replay open keeps the locked column of the two empty ones, so the next file opens beside it.
test('of two empty columns an earlier window left, the one with the lock closes and the window keeps the other', async () => {
  // Arrange
  const harness = await restartedWindow([1, 2], [650, 650])
  try {
    // Act
    await startCodebook(harness)

    // Assert
    assert.deepEqual(columns(harness), [[]])
    assert.notEqual(harness.groups[0]!.locked, true)
  } finally {
    await harness.close()
  }
})

// protects=a learner who closed their files and left the Application open finds an empty locked column after a restart, and VS Code opens the next file beside it.
test('an earlier window’s empty column that is the only one loses its lock as Codebook starts', async () => {
  // Arrange
  const harness = await restartedWindow([1], [1300])
  try {
    // Act
    await startCodebook(harness)

    // Assert
    assert.deepEqual(columns(harness), [[]])
    assert.equal(harness.groups[0]!.locked, false)
    assert.equal(harness.applicationGroupMarkers.get(RECORD_KEY), undefined)
  } finally {
    await harness.close()
  }
})

// protects=the start of Codebook takes the lock off Cursor's Agent chat, which holds the keyboard and is not listed.
test('in Cursor an empty column that is the only one keeps its lock as Codebook starts', async () => {
  // Arrange
  const harness = await restartedWindow([1], [1300])
  harness.useHostAppName('Cursor')
  const actedInChat = holdKeyboardInUnlistedChat(harness)
  try {
    // Act
    await startCodebook(harness)

    // Assert
    assert.deepEqual(actedInChat, [])
    assert.equal(harness.groups[0]!.locked, true)
  } finally {
    await harness.close()
  }
})

// protects=a column that got a learner's tab closes with the empty one, or is never recorded again.
test('a recorded column that holds the learner’s file stays, and the record follows it to its new place', async () => {
  // Arrange
  const harness = await restartedWindow([1, 3], [433, 433, 434])
  harness.focusMutableDraft('notes.ts', 3)
  try {
    // Act
    await startCodebook(harness)

    // Assert
    assert.deepEqual(columns(harness), [['dw'], ['notes.ts']])
    assert.deepEqual(harness.applicationGroupMarkers.get(RECORD_KEY), {
      version: 1,
      writer: 'the window before the restart',
      column: 2,
      groupCount: 2,
      layout: { orientation: 0, groups: [{ size: 650 }, { size: 650 }] },
    })
  } finally {
    await harness.close()
  }
})

for (const [doubt, arrange] of [
  [
    'no record names',
    (harness: Harness) => harness.applicationGroupMarkers.delete(RECORD_KEY),
  ],
  [
    'stands in another grid than the record’s',
    (harness: Harness): void =>
      harness.changeEditorLayout({
        orientation: 0,
        groups: [{ size: 300 }, { size: 1000 }],
      }),
  ],
  [
    'stands beside a floating window of files, which may have answered the layout read',
    (harness: Harness) => harness.addFloatingEditorWindow(['readme.md']),
  ],
] as const)
  // protects=an empty column of the learner's own closes as the editor starts.
  test(`an empty column that ${doubt} stays as Codebook starts, and nothing is said`, async () => {
    // Arrange
    const harness = await restartedWindow([1], [684, 616])
    arrange(harness)
    const groupCount = harness.groups.length
    try {
      // Act
      await startCodebook(harness)

      // Assert
      assert.equal(harness.groups.length, groupCount)
      assert.equal(harness.groups[0]!.locked, true)
      assert.deepEqual(harness.informationMessages, [])
      assert.deepEqual(harness.errorMessages, [])
    } finally {
      await harness.close()
    }
  })

for (const host of ['VS Code', 'Cursor'])
  // protects=a run after a restart shows its output, an empty locked column and the source side by side (Cycle 0195's `cursor-bash-first-stop.png`: 342, 684 and 274 px); fails_when=the output's place is made beside the leftover.
  test(`in ${host} a run’s output takes the place of the empty column an earlier window left`, async () => {
    // Arrange: the start could not close the column.
    const harness = await restartedWindow([1], [684, 616])
    if (host === 'Cursor') harness.useHostAppName('Cursor')
    const chat = harness.addSeparateEditorPart()
    chat.focusTab()
    try {
      // Act
      await openRunOutputColumn(harness)

      // Assert
      assert.deepEqual(columns(harness).slice(0, 2), [
        ['Codebook · Script output 19600001'],
        ['dw'],
      ])
      assert.deepEqual(widths(harness), [650, 650])
      assert.equal(harness.groups[0]!.locked, true)
      assert.equal(chat.focused(), true)
    } finally {
      await harness.close()
    }
  })

// protects=the output of a run stands beside an empty locked column that VS Code cannot close, being the window's only one, and the stopped source opens in a third.
test('a run’s output uses an earlier window’s empty column that is the only one', async () => {
  // Arrange
  const harness = await restartedWindow([1], [1300])
  try {
    // Act
    await openRunOutputColumn(harness)

    // Assert
    assert.deepEqual(columns(harness), [['Codebook · Script output 19600001']])
    assert.equal(harness.createdTerminals[0]!.lockedAtOpen, false)
    assert.equal(harness.groups[0]!.locked, true)
  } finally {
    await harness.close()
  }
})

// protects=a run gets no output column because the editor keeps the earlier window's empty one.
test('a run whose editor refuses to close the leftover column still shows its output', async () => {
  // Arrange
  const harness = await restartedWindow([1], [684, 616])
  const close = harness.editor.window.tabGroups.close
  harness.editor.window.tabGroups.close = async () => false
  try {
    // Act
    await openRunOutputColumn(harness)

    // Assert
    assert.deepEqual(columns(harness), [
      ['Codebook · Script output 19600001'],
      [],
      ['dw'],
    ])
    assert.match(
      readerSeams(harness).errorLines().join(' | '),
      /refused to retire the empty Application group/,
    )
  } finally {
    harness.editor.window.tabGroups.close = close
    await harness.close()
  }
})

// protects=the column of a run whose Study was never opened stays empty after a restart, because no record names it.
test('a run’s output column is recorded while it stands and forgotten once it is gone', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.focusMutableDraft('dw', 1)

    // Act
    const output = await openRunOutputColumn(harness)
    const recorded = harness.applicationGroupMarkers.get(RECORD_KEY)
    await output.end()

    // Assert
    assert.deepEqual(
      { ...Object(recorded), writer: undefined },
      {
        version: 1,
        writer: undefined,
        column: 1,
        groupCount: 2,
        layout: { orientation: 0, groups: [{ size: 650 }, { size: 650 }] },
      },
    )
    assert.equal(harness.applicationGroupMarkers.get(RECORD_KEY), undefined)
  } finally {
    await harness.close()
  }
})

// protects=a learner who dragged the sash or split the source during a run finds the empty column after the next restart; fails_when=the record keeps the grid Codebook confirmed last.
test('the record follows the widths the learner gave the columns once they open another file', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.focusMutableDraft('dw', 1)
    await openRunOutputColumn(harness)
    harness.changeEditorLayout({
      orientation: 0,
      groups: [{ size: 900 }, { size: 400 }],
    })

    // Act
    harness.focusMutableDraft('notes.ts', 2)
    harness.announceTabChange()
    await waitUntil(
      () =>
        JSON.stringify(
          harness.applicationGroupMarkers.get(RECORD_KEY),
        ).includes('900'),
      'the record of the changed columns',
    )

    // Assert
    const record = Object(harness.applicationGroupMarkers.get(RECORD_KEY))
    assert.equal(record.column, 1)
    assert.deepEqual(record.layout, {
      orientation: 0,
      groups: [{ size: 900 }, { size: 400 }],
    })
  } finally {
    await harness.close()
  }
})
