import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { OutputTerminalEditor } from '../nodeTestOutputTerminal'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { ProcessOutputTerminalSlot } from '../utils/openRunOutputTerminal'

import {
  readerSeams,
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'

type Harness = Pick<
  Awaited<ReturnType<typeof workspaceHarness>>,
  'reader' | 'editor' | 'createdTerminals' | 'groups' | 'changeWindowFocus'
>

/** The terminal of the run each test starts. */
const OUTPUT = 'Codebook · Script output 19500001'

/**
 * Starts the output of a `bash-script` run as the run does, right before it launches its program.
 * @param harness - The window.
 * @param preparePlace - How the run reserves its column; left out, as the window's Codebook does.
 * @param signal - The signal of the run's preparation.
 * @returns The run's output slot, and what the run wrote to its journal.
 */
async function startRunOutput(
  harness: Harness,
  preparePlace = harness.reader.presentation.prepareOutputTerminalPlace,
  signal?: AbortSignal,
) {
  const slot = new ProcessOutputTerminalSlot()
  const journal: string[] = []
  await slot.open({
    kind: 'Script',
    runId: '19500001-bash-run',
    editor: harness.editor as unknown as OutputTerminalEditor,
    preparePlace,
    signal,
    record: (type) => journal.push(type),
  })
  return { slot, journal }
}

/** Waits until the window shows what the run printed. */
async function untilOutputShows(harness: Harness): Promise<void> {
  await waitUntil(
    () => harness.createdTerminals[0]?.output.length,
    'the output of the run',
  )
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

// protects=a terminal of a run that is over opens when the learner comes back to the window.
test('a run that ended behind a dialog opens no output terminal afterwards', async () => {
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
    const { slot, journal } = await startRunOutput(harness, async () => {
      throw new Error('The editor added no group.')
    })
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
    const { slot } = await startRunOutput(harness, async () => {
      throw new Error('The editor added no group.')
    })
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
