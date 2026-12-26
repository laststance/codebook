import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { PrepareOutputTerminalPlace } from '../nodeTestOutputTerminal'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  readerSeams,
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import { startRunOutput, type RunOutputWindow } from './utils/startRunOutput'

/** The terminal of the run each test starts. */
const OUTPUT = 'Codebook · Script output 19500001'

/** Waits until the window shows what the run printed. */
async function untilOutputShows(harness: RunOutputWindow): Promise<void> {
  await waitUntil(
    () => harness.createdTerminals[0]?.output.length,
    'the output of the run',
  )
}

/** Refuses a run its own column, as an editor that adds no group does; the place beside the tabs stays the window's to give. */
function refusingColumn(harness: RunOutputWindow): PrepareOutputTerminalPlace {
  return async (signal, isBesideTabs) => {
    if (!isBesideTabs) throw new Error('The editor added no group.')
    return harness.reader.presentation.prepareOutputTerminalPlace!(signal, true)
  }
}

/** Opens a saved replay and goes back to the current run, as an agent does before it starts another. */
async function windowThatShowedReplay() {
  const harness = await recordedReaderHarness(true, true)
  await harness.reader.close()
  harness.acknowledgeContext()
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
  harness.focusMutableDraft('dw', 1)
  harness.closeDisposedPanelTabsLater()
  await harness.reader.openRecording(harness.studyId)
  await harness.controller.settle()
  const state = harness.reader.presentationState()
  await harness.reader.returnToCurrent(
    {
      presentationId: state.presentationId,
      expectedRevision: state.reader.contentRevision,
    },
    'agent',
  )
  return harness
}

// protects=a run started while a replay is open shows its output behind the replay's empty Application pane.
test('the output of a run started after a replay stands in front of the left column', async () => {
  // Arrange
  const harness = await windowThatShowedReplay()
  try {
    // Act
    const { slot } = await startRunOutput(harness)
    slot.writeText('rules: 12\n')
    await readerSeams(harness).refresh()

    // Assert
    assert.equal(harness.groups[0]!.activeTab?.label, OUTPUT)
    assert.equal(harness.groups.length, 2)
    assert.deepEqual(harness.createdTerminals[0]!.output, ['rules: 12\r\n'])
    await slot.close()
  } finally {
    await harness.close()
  }
})

for (const [from, open] of [
  ['with a replay open', windowThatShowedReplay],
  [
    'with only the learner’s file open',
    async () => {
      const harness = await workspaceHarness(false)
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
      harness.focusMutableDraft('dw', 1)
      return harness
    },
  ],
] as const)
  // protects=a run whose output is prepared while a dialog has the focus shows its output nowhere, for the whole run (Cycle 0195, VS Code 1.151.1, `vscode-bash-stop1.png`); fails_when=the refused place is not asked for again, or what the run printed meanwhile is lost.
  test(`a run started ${from} while a dialog has the focus shows its output, from its first line, in the left column once the window has the focus again`, async () => {
    // Arrange
    const harness = await open()
    try {
      harness.changeWindowFocus(false)
      const { slot, journal } = await startRunOutput(harness)
      slot.writeText('rules: 12\n')
      const terminalsBehindDialog = harness.createdTerminals.length

      // Act
      harness.changeWindowFocus(true)
      await untilOutputShows(harness)
      slot.writeText('done\n')

      // Assert
      assert.equal(terminalsBehindDialog, 0)
      assert.deepEqual(journal, ['node-server.output-surface-unavailable'])
      assert.equal(harness.createdTerminals[0]!.openedInColumn, 1)
      assert.equal(harness.groups[0]!.activeTab?.label, OUTPUT)
      assert.equal(harness.groups[0]!.locked, true)
      assert.deepEqual(harness.createdTerminals[0]!.output, [
        'rules: 12\r\n',
        'done\r\n',
      ])
      await slot.close()
    } finally {
      await harness.close()
    }
  })

// protects=a script's or a server's output stays away when the learner answers the dialog after the run's preparation is over (its attach limit).
test('the output still opens when the window gets the focus back after the run’s preparation ended', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  const preparation = new AbortController()
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.focusMutableDraft('dw', 1)
    harness.changeWindowFocus(false)
    const { slot } = await startRunOutput(
      harness,
      undefined,
      preparation.signal,
    )
    slot.writeText('listening\n')
    preparation.abort(new Error('The preparation is over.'))

    // Act
    harness.changeWindowFocus(true)
    await untilOutputShows(harness)

    // Assert
    assert.equal(harness.groups[0]!.activeTab?.label, OUTPUT)
    assert.deepEqual(harness.createdTerminals[0]!.output, ['listening\r\n'])
    await slot.close()
  } finally {
    await harness.close()
  }
})

for (const end of [
  'behind the dialog',
  'within the half second after the dialog',
] as const)
  // protects=a short script's output is shown nowhere: it ended before its terminal could open.
  test(`the output of a script that ended ${end} still opens in the left column`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    try {
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
      harness.focusMutableDraft('dw', 1)
      harness.changeWindowFocus(false)
      const { slot, journal } = await startRunOutput(harness)
      slot.writeText('rules: 12\n')

      // Act
      if (end !== 'behind the dialog') harness.changeWindowFocus(true)
      await slot.close()
      const terminalsAtEnd = harness.createdTerminals.length
      harness.changeWindowFocus(true)
      await untilOutputShows(harness)

      // Assert
      assert.equal(terminalsAtEnd, 0)
      assert.equal(harness.groups[0]!.activeTab?.label, OUTPUT)
      assert.deepEqual(harness.createdTerminals[0]!.output, ['rules: 12\r\n'])
      // The run's journal is sealed by then.
      assert.deepEqual(journal, ['node-server.output-surface-unavailable'])
    } finally {
      await harness.close()
    }
  })

// protects=the output of a run that is over opens beside the next run's, and pushes it into a third column.
test('output that still waits for its place gives way to the next run', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.focusMutableDraft('dw', 1)
    harness.changeWindowFocus(false)
    const first = await startRunOutput(harness)
    first.slot.writeText('first\n')
    await first.slot.close()

    // Act
    harness.changeWindowFocus(true)
    const { slot } = await startRunOutput(
      harness,
      undefined,
      undefined,
      '19500002-bash-run',
    )
    slot.writeText('second\n')
    await new Promise((resolve) => setTimeout(resolve, 700))

    // Assert
    assert.deepEqual(
      harness.createdTerminals.map(({ output }) => output),
      [['second\r\n']],
    )
    assert.equal(harness.groups.length, 2)
    await slot.close()
  } finally {
    await harness.close()
  }
})

// protects=a terminal without a word opens when the learner comes back to the window.
test('a run that printed nothing and ended behind a dialog opens no output terminal afterwards', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.changeWindowFocus(false)
    const { slot } = await startRunOutput(harness)

    // Act
    await slot.close()
    harness.changeWindowFocus(true)
    await new Promise((resolve) => setTimeout(resolve, 700))

    // Assert
    assert.equal(harness.createdTerminals.length, 0)
    assert.equal(harness.windowFocusListeners(), 0)
  } finally {
    await harness.close()
  }
})

// protects=a run whose column the editor refuses in a focused window shows no output at all.
test('a run whose column the editor keeps refusing shows its output without one', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.focusMutableDraft('dw', 1)

    // Act
    const { slot, journal } = await startRunOutput(
      harness,
      refusingColumn(harness),
    )
    slot.writeText('rules: 12\n')
    await untilOutputShows(harness)

    // Assert
    assert.deepEqual(journal, [
      'node-server.output-surface-unavailable',
      'node-server.output-surface-unavailable',
    ])
    assert.equal(harness.groups[0]!.activeTab?.label, OUTPUT)
    assert.deepEqual(harness.createdTerminals[0]!.output, ['rules: 12\r\n'])
    await slot.close()
  } finally {
    await harness.close()
  }
})

// protects=the learner's empty first column goes with the terminal of a run that got no column of its own, as the editor removes a column its last tab leaves.
test('a run without a column of its own leaves the learner’s empty first column alone', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({
      orientation: 0,
      groups: [{ size: 650 }, { size: 650 }],
    })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('dw', 2)

    // Act
    const { slot } = await startRunOutput(harness, refusingColumn(harness))
    slot.writeText('rules: 12\n')
    await untilOutputShows(harness)

    // Assert
    assert.deepEqual(
      harness.groups.map((group) => group.tabs.map(({ label }) => label)),
      [[], ['codebook · Repository Wiki', 'dw', OUTPUT]],
    )
    await slot.close()
  } finally {
    await harness.close()
  }
})
