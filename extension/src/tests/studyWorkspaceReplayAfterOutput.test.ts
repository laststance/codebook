import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { readerSeams, workspaceHarness } from './studyWorkspaceHarness'
import { parseHostTrace } from './utils/hostTraceReplay'
import { startRunOutput } from './utils/startRunOutput'
import { saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

const OUTPUT = 'Codebook · Script output 19500001'

/** Reads the tabs of the editor's columns from left to right, without the file the fake window opens with. */
function columns(harness: Harness): string[][] {
  return harness.groups.map((group) =>
    group.tabs
      .map(({ label }) => label)
      .filter((label) => label !== 'article-source.ts'),
  )
}

/** Reads the column numbers in the order the editor lists its groups. */
function listedColumns(harness: Harness): number[] {
  return harness.editor.window.tabGroups.all.map(({ viewColumn }) => viewColumn)
}

/**
 * Makes a window whose run has ended: its output stands left of the source and is listed last, as the editors do with a group they made last.
 * @param host - The editor. `'Cursor'` replaces every group object at each tab change and has its chat beside the main editor, which it leaves out of the list (read in Cursor 3.36.6).
 * @returns The window with a saved test replay.
 */
async function windowAfterRun(
  host: 'Visual Studio Code' | 'Cursor',
): Promise<{ harness: Harness; key: string }> {
  const harness = await workspaceHarness()
  const saved = await saveTwoStopNodeHistory(harness.service.nodeHistoryStore!)
  harness.acknowledgeContext()
  readerSeams(harness).stopOwnTimer()
  harness.useHostAppName(host)
  if (host === 'Cursor') harness.replaceGroupObjectsOnTabChanges()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  harness.listGroupsInCreationOrder()
  harness.focusMutableDraft('columns.ts', 1)
  const { slot } = await startRunOutput(harness)
  slot.writeText('Tests  1 passed\n')
  await slot.close()
  return { harness, key: `node-test:${saved.studyId}` }
}

for (const host of ['Visual Studio Code', 'Cursor'] as const)
  // protects="Open replay" after a run ends in "The output terminal group is no longer Column 1 of the main editor", because the first group of the editor's list is taken for the first column (seen natively in Cursor 3.36.4).
  test(`a replay opens in the place of an ended run's output in ${host}`, async () => {
    // Arrange
    const { harness, key } = await windowAfterRun(host)
    try {
      const listedAfterRun = listedColumns(harness)
      const columnsAfterRun = columns(harness)

      // Act
      await harness.reader.savedReplays.open(key)

      // Assert
      assert.deepEqual(listedAfterRun, [2, 1])
      assert.deepEqual(columnsAfterRun, [[OUTPUT], ['columns.ts']])
      assert.deepEqual(columns(harness), [
        ['codebook · Application'],
        ['columns.ts', 'Captured-theme.ts'],
      ])
    } finally {
      await harness.close()
    }
  })

// protects=a replay is refused because the ended output no longer stands in the first column, closes the column the learner opened, or leaves the output's column behind.
test('a replay opens at the left of a column the learner opened, and the ended output goes', async () => {
  // Arrange
  const { harness, key } = await windowAfterRun('Visual Studio Code')
  try {
    // The learner opens a column left of the output, with a file.
    await harness.editor.commands.executeCommand(
      'workbench.action.focusFirstEditorGroup',
    )
    await harness.editor.commands.executeCommand(
      'workbench.action.newGroupLeft',
    )
    harness.focusMutableDraft('notes.md', 1)
    const columnsBefore = columns(harness)

    // Act
    await harness.reader.savedReplays.open(key)
    await waitUntil(
      () => !columns(harness).flat().includes(OUTPUT),
      'the ended output’s end',
    )

    // Assert
    assert.deepEqual(columnsBefore, [['notes.md'], [OUTPUT], ['columns.ts']])
    assert.deepEqual(columns(harness), [
      ['codebook · Application'],
      ['notes.md', 'Captured-theme.ts'],
      ['columns.ts'],
    ])
  } finally {
    await harness.close()
  }
})

// protects=an output whose tab the learner renamed is left behind as a second column at the left of the replay's source.
test('a replay takes the place of an ended output whose tab the learner renamed', async () => {
  // Arrange
  const { harness, key } = await windowAfterRun('Visual Studio Code')
  try {
    harness.groups[0]!.tabs[0]!.label = 'my test run'

    // Act
    await harness.reader.savedReplays.open(key)
    await waitUntil(
      () => !columns(harness).flat().includes('my test run'),
      'the ended output’s end',
    )

    // Assert
    assert.deepEqual(columns(harness), [
      ['codebook · Application'],
      ['columns.ts', 'Captured-theme.ts'],
    ])
  } finally {
    await harness.close()
  }
})

// protects=the fake window lists its groups by column, which no editor does, so a test cannot see code that trusts the list's order.
test('the test window lists the groups of a new left column as the recorded editors do', async () => {
  // Arrange
  // Each take stands right before the output's column is locked.
  const recorded = [
    'cursor-side-by-side-terminal-chat-closed-cursor-3.34.8.jsonl',
    'devin-side-by-side-terminal-chat-closed-devin-1.141.2.jsonl',
  ].map((file) =>
    parseHostTrace(
      readFileSync(
        join(process.cwd(), 'src/tests/fixtures/host-traces', file),
        'utf8',
      ),
    )
      .marks.find(({ label }) => label === 'lock-left-group')!
      .snapshot!.groups.map(({ viewColumn }) => viewColumn),
  )
  const { harness } = await windowAfterRun('Cursor')
  try {
    // Act
    const listedWithoutChat = listedColumns(harness)
    harness.addSeparateEditorPart()
    const listedWithChat = listedColumns(harness)

    // Assert
    assert.deepEqual(recorded, [
      [2, 1, 3],
      [2, 1],
    ])
    assert.deepEqual(listedWithChat, [2, 1, 3])
    assert.deepEqual(listedWithoutChat, [2, 1])
  } finally {
    await harness.close()
  }
})
