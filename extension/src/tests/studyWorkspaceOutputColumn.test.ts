import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import {
  NodeTestOutputTerminal,
  RunOutputTerminal,
  type OutputTerminalEditor,
  type OutputTerminalPlacement,
} from '../nodeTestOutputTerminal'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import {
  openBestEffortOutputTerminal,
  openNodeTestOutputTerminal,
} from '../utils/openRunOutputTerminal'

import { readerSeams, workspaceHarness } from './studyWorkspaceHarness'

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** The fake editor as the output terminals take it. */
const terminalEditorOf = (harness: Harness): OutputTerminalEditor =>
  harness.editor as unknown as OutputTerminalEditor

/**
 * Makes a harness whose reader is attached and refreshes nothing by itself, with the learner's actions.ts in the only group.
 * @example const harness = await harnessWithSource()
 */
async function harnessWithSource(): Promise<Harness> {
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('actions.ts', 1)
  return harness
}

/**
 * Opens a run's output terminal in its reserved column, as {@link openBestEffortOutputTerminal} does before the place is completed.
 * @example const terminal = await openOutput(harness, placement, 'Codebook · Script output 43600002')
 */
async function openOutput(
  harness: Harness,
  placement: OutputTerminalPlacement,
  name: string,
): Promise<RunOutputTerminal> {
  const terminal = new RunOutputTerminal({
    name,
    editor: terminalEditorOf(harness),
    location: { viewColumn: placement.viewColumn, preserveFocus: true },
    strictSequence: false,
    onClosed: () => placement.noteTerminalClosed?.(),
  })
  await terminal.ready(new AbortController().signal)
  return terminal
}

// Value: protects=a VS Code learner who types to the agent in the chat view while only the Settings editor is open: a run's output opens beside it and the chat keeps the keyboard; fails_when=the group of Settings, whose tab names no document, is taken for a chat part of the editor area, so the first editor group is focused to lock the output's column and the learner's next keys go there; why_new=Issue 436 item 1; seam=workspaceHarness (VS Code), addOpaqueTab for Settings, focusChatInSecondarySideBar; no_claim=VS Code's real focus handling
test("in VS Code a run's output opens beside the Settings editor and leaves the keyboard in the chat view", async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  harness.leaveEmptyGroup(1)
  harness.focusOpaqueTab(harness.addOpaqueTab('Settings', 1))
  harness.focusChatInSecondarySideBar()
  let terminal: RunOutputTerminal | undefined
  try {
    // Act
    const name = 'Codebook · Test output 43600001'
    const placement =
      await harness.reader.presentation.prepareOutputTerminalPlace!()
    terminal = await openOutput(harness, placement, name)
    await placement.finalizeAfterOpen(undefined, name)

    // Assert
    assert.equal(harness.keyboardInView(), true)
    assert.equal(
      harness.commands.includes('workbench.action.focusFirstEditorGroup'),
      false,
    )
    assert.equal(harness.groups[0]!.locked, true)
    assert.deepEqual(
      harness.groups.map((group) => group.tabs.map((tab) => tab.label)),
      [[name], ['Settings']],
    )

    // Act: the run ends.
    terminal.dispose()
    await placement.release()

    // Assert
    assert.deepEqual(
      harness.groups.map((group) => group.tabs.map((tab) => tab.label)),
      [['Settings']],
    )
    assert.equal(harness.keyboardInView(), true)
  } finally {
    terminal?.dispose()
    await harness.close()
  }
})

// Value: protects=the columns Codebook counts as the main editor's in Cursor after the learner closed the source column while a run's output was opening: the source column is made again and the count stays two; fails_when=the made column is added to the count of before, which still holds the closed one, so the chat's group beyond column 2 counts as the main editor's; why_new=Issue 436 item 2; seam=reads the reader's kept applicationGroup.count, which no message shows; no_claim=Cursor's real drawing
test("in Cursor the source column a learner closed while a run's output was opening is made again and counted once", async () => {
  // Arrange: the Application stands in column 1, actions.ts in column 2 and the Agent chat beyond them.
  const harness = await harnessWithSource()
  harness.useHostAppName('Cursor')
  harness.addSeparateEditorPart()
  let terminal: RunOutputTerminal | undefined
  try {
    await harness.reader.presentation.createViewport(
      'output-column-count',
      () => {},
      () => {},
      'normal',
    )
    const name = 'Codebook · Server output 43600002'
    const placement =
      await harness.reader.presentation.prepareOutputTerminalPlace!()
    terminal = await openOutput(harness, placement, name)

    // Act: the learner closes the source column, then the place is completed.
    await harness.editor.window.tabGroups.close(harness.groups[1]!, true)
    await placement.finalizeAfterOpen(undefined, name)

    // Assert
    assert.equal(harness.groups.length, 3)
    assert.deepEqual(
      harness.groups[1]!.tabs.map((tab) => tab.label),
      [],
    )
    assert.equal(
      Reflect.get(
        Object(Reflect.get(harness.reader, 'applicationGroup')),
        'count',
      ),
      2,
    )
  } finally {
    terminal?.dispose()
    await harness.close()
  }
})

for (const { moment, command } of [
  {
    moment: 'while Study measures the editor',
    command: 'vscode.getEditorLayout',
  },
  {
    moment: 'while Study unlocks the column',
    command: 'workbench.action.unlockEditorGroup',
  },
] as const)
  // Value: protects=the learner's own file in a run's output column: when they close the output while Study is opening there, Study leaves the column to them and says so; fails_when=Study opens its Application over the learner's notes.ts and locks the column, because only the group's identity was asked again after the wait; why_new=Issue 436 item 2; seam=one held layout command, closeAsUser of the fake terminal; no_claim=real VS Code PTY rendering
  test(`Study leaves a run's output column to the learner who closed the output beside their own file ${moment}`, async () => {
    // Arrange: the run's output and the learner's notes.ts share column 1.
    const harness = await harnessWithSource()
    const originalExecuteCommand = harness.editor.commands.executeCommand
    let letCommandRun = (): void => {}
    let terminal: RunOutputTerminal | undefined
    try {
      const name = 'Codebook · Server output 43600003'
      const placement =
        await harness.reader.presentation.prepareOutputTerminalPlace!()
      terminal = await openOutput(harness, placement, name)
      await placement.finalizeAfterOpen(undefined, name)
      harness.focusMutableDraft('notes.ts', 1)
      const commandHeld = new Promise<void>((resolve) => {
        harness.editor.commands.executeCommand = async (...args) => {
          if (args[0] === command) {
            harness.editor.commands.executeCommand = originalExecuteCommand
            resolve()
            await new Promise<void>((run) => {
              letCommandRun = run
            })
          }
          return originalExecuteCommand.apply(harness.editor.commands, args)
        }
      })

      // Act
      const opening = harness.reader.presentation.createViewport(
        'output-column-of-the-learner',
        () => {},
        () => {},
        'normal',
      )
      const refused = assert.rejects(
        Promise.resolve(opening),
        /its column holds a tab of yours now/,
      )
      await commandHeld
      harness.createdTerminals[0]!.closeAsUser()
      letCommandRun()
      await refused
      await placement.release()

      // Assert: no Application pane, and the learner's column takes files again.
      assert.equal(harness.panelColumn('codebook.scopedBrowser'), undefined)
      assert.deepEqual(
        harness.groups.map((group) => group.tabs.map((tab) => tab.label)),
        [['notes.ts'], ['actions.ts']],
      )
      assert.equal(Boolean(harness.groups[0]!.locked), false)
    } finally {
      harness.editor.commands.executeCommand = originalExecuteCommand
      letCommandRun()
      terminal?.dispose()
      await harness.close()
    }
  })

// Value: protects=the learner's columns after a run was stopped before its output terminal was ready: the empty output column goes once the editor closes the tab late; fails_when=the release does not know the terminal it waits for, forgets the column while the tab still stands there, and an empty column stays; why_new=Issue 436 item 2; seam=a terminal of the fake editor that never opens and whose tab closes only when the test says so; no_claim=how long a real editor takes to close the tab
test("a run stopped before its output terminal was ready leaves no empty column when the editor closes the terminal's tab late", async () => {
  // Arrange
  const harness = await harnessWithSource()
  const editor = terminalEditorOf(harness)
  const abort = new AbortController()
  let closeTabNow = (): void => {}
  let releasing: Promise<void> | undefined
  try {
    const opening = openBestEffortOutputTerminal({
      name: 'Codebook · Script output 43600004',
      editor: {
        EventEmitter: editor.EventEmitter,
        window: {
          createTerminal: ((
            options: Parameters<typeof harness.editor.window.createTerminal>[0],
          ) => {
            const created = harness.editor.window.createTerminal({
              ...options,
              pty: { ...options.pty, open: () => {} },
            })
            closeTabNow = (): void => created.dispose()
            return { ...created, dispose: (): void => {} }
          }) as unknown as OutputTerminalEditor['window']['createTerminal'],
        },
      },
      preparePlace: harness.reader.presentation.prepareOutputTerminalPlace!,
      signal: abort.signal,
      onReleaseStarted: (release) => {
        releasing = release
      },
      onUnexpectedClose: () => {},
      onUnavailable: () => {},
    })
    const cancelled = assert.rejects(
      opening,
      /Cancelled owned run output terminal/,
    )
    while (!harness.createdTerminals.length)
      await new Promise((resolve) => setImmediate(resolve))
    assert.equal(harness.groups.length, 2)

    // Act: the run is stopped, and the editor closes the tab only afterwards.
    abort.abort()
    await cancelled
    // A release that waits for no tab has ended well within this time.
    await Promise.race([releasing, delay(150)])
    assert.equal(harness.groups.length, 2)
    closeTabNow()
    await releasing

    // Assert
    assert.deepEqual(
      harness.groups.map((group) => group.tabs.map((tab) => tab.label)),
      [['actions.ts']],
    )
  } finally {
    closeTabNow()
    await harness.close()
  }
})

// Value: protects=an empty column the learner keeps open: when the focus moves there right before Codebook locks a run's output, that column does not stay locked; fails_when=only a group with a learner's tab is unlocked again, so files the learner opens never land in their empty column; why_new=Issue 436 comment, first bullet; seam=the fake editor's focus moved to column 3 right before the first lock command; no_claim=how often a real editor moves the focus at that moment
test("an empty column of the learner's that got the lock of a run's output is unlocked again", async () => {
  // Arrange: actions.ts in column 1 and an empty column at its right.
  const harness = await harnessWithSource()
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
  harness.leaveEmptyGroup(2)
  const originalExecuteCommand = harness.editor.commands.executeCommand
  let terminal: RunOutputTerminal | undefined
  try {
    const name = 'Codebook · Test output 43600005'
    const placement =
      await harness.reader.presentation.prepareOutputTerminalPlace!()
    terminal = await openOutput(harness, placement, name)
    harness.editor.commands.executeCommand = async (...args) => {
      if (args[0] === 'workbench.action.lockEditorGroup') {
        harness.editor.commands.executeCommand = originalExecuteCommand
        harness.activateEditorGroup(3)
      }
      return originalExecuteCommand.apply(harness.editor.commands, args)
    }

    // Act
    await placement.finalizeAfterOpen(undefined, name)

    // Assert
    assert.deepEqual(
      harness.groups.map((group) => Boolean(group.locked)),
      [true, false, false],
    )
  } finally {
    harness.editor.commands.executeCommand = originalExecuteCommand
    terminal?.dispose()
    await harness.close()
  }
})

// Value: protects=the learner's own file in a run's output column after the editor refused the unlock at the run's end: the column is unlocked when the window gets the focus again, so files open there; fails_when=the refused command ends the tracking of the column and its lock stays for good; why_new=Issue 436 comment, first bullet: the retry stands since Cycle 0174, and no test let the command reject; seam=the first unlock command rejects; no_claim=why a real editor would refuse it
test("a run's output column with the learner's file is unlocked at the next window focus when the editor refused it at the run's end", async () => {
  // Arrange: the learner's notes.ts stands beside the output in column 1.
  const harness = await harnessWithSource()
  const originalExecuteCommand = harness.editor.commands.executeCommand
  let terminal: RunOutputTerminal | undefined
  try {
    const name = 'Codebook · Script output 43600007'
    const placement =
      await harness.reader.presentation.prepareOutputTerminalPlace!()
    terminal = await openOutput(harness, placement, name)
    await placement.finalizeAfterOpen(undefined, name)
    harness.focusMutableDraft('notes.ts', 1)
    harness.editor.commands.executeCommand = async (...args) => {
      if (args[0] !== 'workbench.action.unlockEditorGroup')
        return originalExecuteCommand.apply(harness.editor.commands, args)
      harness.editor.commands.executeCommand = originalExecuteCommand
      throw new Error('The editor refused the unlock')
    }

    // Act: the run ends, and the unlock is refused.
    terminal.dispose()
    await placement.release()
    const isLockedAfterRefusal = harness.groups[0]!.locked

    // Act: the learner leaves the window and comes back.
    harness.changeWindowFocus(false)
    harness.changeWindowFocus(true)
    await waitUntil(
      () => !harness.groups[0]!.locked,
      'the column to be unlocked',
      5_000,
    )

    // Assert
    assert.equal(isLockedAfterRefusal, true)
    assert.deepEqual(
      harness.groups.map((group) => group.tabs.map((tab) => tab.label)),
      [['notes.ts'], ['actions.ts']],
    )
  } finally {
    harness.editor.commands.executeCommand = originalExecuteCommand
    terminal?.dispose()
    await harness.close()
  }
})

for (const { host, isLocked, refusals } of [
  { host: 'Visual Studio Code', isLocked: true, refusals: [] },
  {
    host: 'Cursor',
    isLocked: false,
    refusals: [
      'Focus this Codebook window before locking its output terminal group.',
    ],
  },
])
  // Value: protects=a learner who looks at another window while a test is starting: the test starts with its output on the left, the column gets its lock where no focus command is needed for it, and the reader refuses only that lock elsewhere, and the column goes when the run ends; fails_when=the reader's refusal is not the one a test start goes on after, so the start fails, a stop's file can open over the output in VS Code, or the unfinished column stays after the run; why_new=Issue 436 comment, second bullet; seam=changeWindowFocus right after the terminal was made, openNodeTestOutputTerminal as OwnedNodeTestRun calls it; no_claim=where a real editor opens the stop's file beside a column without the lock
  test(`in ${host} a test whose window lost the focus after its output terminal opened starts with the output in the left column`, async () => {
    // Arrange
    const harness = await harnessWithSource()
    harness.useHostAppName(host)
    const fallbacks: string[] = []
    try {
      // Act
      const opened = await openNodeTestOutputTerminal({
        signal: new AbortController().signal,
        createTerminal: (location, onPlacementTerminalClosed) => {
          const terminal = new NodeTestOutputTerminal(
            '43600006-test',
            terminalEditorOf(harness),
            onPlacementTerminalClosed,
            location,
          )
          harness.changeWindowFocus(false)
          return terminal
        },
        preparePlace: harness.reader.presentation.prepareOutputTerminalPlace!,
        runId: '12345678-test',
        onClosedByLearner: () => undefined,
        onPlacementFallback: (error) => {
          fallbacks.push((error as Error).message)
        },
      })

      // Assert
      assert.deepEqual(fallbacks, refusals)
      assert.equal(Boolean(harness.groups[0]!.locked), isLocked)
      assert.equal(harness.createdTerminals[0]!.disposed, false)
      assert.deepEqual(
        harness.groups.map((group) => group.tabs.map((tab) => tab.label)),
        [['Codebook · Test output 43600006'], ['actions.ts']],
      )

      // Act: the learner comes back, and the run ends.
      harness.changeWindowFocus(true)
      opened.terminal.dispose()
      await opened.release()

      // Assert
      assert.deepEqual(
        harness.groups.map((group) => group.tabs.map((tab) => tab.label)),
        [['actions.ts']],
      )
    } finally {
      harness.changeWindowFocus(true)
      await harness.close()
    }
  })
