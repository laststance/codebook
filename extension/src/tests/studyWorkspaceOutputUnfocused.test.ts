import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import type { PrepareOutputTerminalPlace } from '../nodeTestOutputTerminal'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { workspaceHarness } from './studyWorkspaceHarness'
import { holdKeyboardInUnlistedChat } from './utils/holdKeyboardInUnlistedChat'
import { startRunOutput } from './utils/startRunOutput'
import { startTestOutput } from './utils/startTestOutput'

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** The terminals of the runs each test starts. */
const TEST_OUTPUT = 'Codebook · Test output 19700001',
  SECOND_TEST_OUTPUT = 'Codebook · Test output 19700002',
  SCRIPT_OUTPUT = 'Codebook · Script output 19700001'

/** Longer than a run waits after the window has the focus before it asks for its column. */
const AFTER_RETRY_MS = 800

/** Reads the tabs of the editor's columns from left to right. */
function columns(harness: Harness): string[][] {
  return harness.groups.map((group) => group.tabs.map(({ label }) => label))
}

/** Reads the widths of the editor's columns from left to right. */
function widths(harness: Harness): number[] {
  return (harness.editorLayout() as { groups: { size: number }[] }).groups.map(
    ({ size }) => size,
  )
}

/** Lists the commands that moved the keyboard to an editor column. */
function focusCommands(harness: Harness): string[] {
  return harness.commands.filter((command) =>
    /^workbench\.action\.focus\w+EditorGroup$/.test(command),
  )
}

/** Waits until a terminal shows what the run printed. */
async function untilOutputShows(harness: Harness, index = 0): Promise<void> {
  await waitUntil(
    () => harness.createdTerminals[index]?.output.length,
    'the output of the run',
  )
}

/** Makes a window with `rules.ts` in its only column, whose learner asked the side bar's chat and went to the browser. */
async function windowLeftForBrowser(): Promise<Harness> {
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
  harness.focusMutableDraft('rules.ts', 1)
  harness.focusChatInSecondarySideBar()
  harness.changeWindowFocus(false)
  return harness
}

/** Makes the same window in Cursor, whose Agent part is an editor part of its own that holds the keyboard. */
async function cursorLeftForBrowser() {
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
  harness.focusMutableDraft('rules.ts', 1)
  const chat = harness.addSeparateEditorPart()
  chat.focusTab()
  harness.changeWindowFocus(false)
  return { harness, chat }
}

for (const [host, run] of [
  ['Visual Studio Code', 'test'],
  ['Visual Studio Code', 'script'],
  ['Visual Studio Code', 'PHP test'],
  ['Devin', 'test'],
] as const)
  // protects=the output of a run the learner asked for before they went to the browser covers the paused source for the whole run (Devin Desktop 3.18.13), or shows up only after they came back; fails_when=the column is refused without the window's focus although no focus command is needed, or the chat loses the keyboard to it.
  test(`in ${host} a ${run} started while the learner reads the browser has its output beside the source from the start`, async () => {
    // Arrange
    const harness = await windowLeftForBrowser()
    harness.useHostAppName(host)
    try {
      // Act
      const start = async () => {
        if (run === 'test') return startTestOutput(harness)
        const { slot } = await startRunOutput(
          harness,
          undefined,
          undefined,
          '19700001-run',
          run === 'script' ? 'Script' : 'Test',
        )
        return {
          print: (text: string): void => slot.writeText(text),
          end: (): Promise<void> => slot.close(),
        }
      }
      const output = await start()
      output.print('RUN\n')
      const label = run === 'script' ? SCRIPT_OUTPUT : TEST_OUTPUT
      const behindBrowser = {
        columns: columns(harness),
        widths: widths(harness),
        locked: harness.groups[0]!.locked,
        chatHasKeyboard: harness.keyboardInView(),
        focusCommands: focusCommands(harness),
      }

      // Act: the first pause brings the window to the front.
      harness.changeWindowFocus(true)
      harness.pauseDebugger({
        opensWithKeyboard: { filename: 'db.ts', column: 2 },
      })
      await delay(AFTER_RETRY_MS)
      output.print('1 passed\n')
      await output.end()

      // Assert
      assert.deepEqual(behindBrowser, {
        columns: [[label], ['article-source.ts', 'rules.ts']],
        widths: [650, 650],
        locked: true,
        chatHasKeyboard: true,
        focusCommands: [],
      })
      assert.deepEqual(columns(harness), [
        [label],
        ['article-source.ts', 'rules.ts', 'db.ts'],
      ])
      assert.equal(harness.textEditorWithKeyboard(), 'db.ts')
      assert.equal(harness.createdTerminals.length, 1)
      assert.deepEqual(harness.createdTerminals[0]!.output, [
        'RUN\r\n',
        '1 passed\r\n',
      ])
    } finally {
      await harness.close()
    }
  })

// protects=a stop's file opens over the output because its column stayed without a lock; fails_when=the editor's own lock of a terminal's new column (`workbench.editor.autoLockGroups`), which leaves Codebook's command without a report, is taken for a lost focus, or a focus command is run to prove it.
test('a column the editor locked itself as the output opened is complete without the window’s focus', async () => {
  // Arrange
  const harness = await windowLeftForBrowser()
  const createTerminal = harness.editor.window.createTerminal
  harness.editor.window.createTerminal = (options) => {
    const terminal = createTerminal(options)
    harness.groups[0]!.locked = true
    return terminal
  }
  try {
    // Act
    const output = await startTestOutput(harness)

    // Assert
    assert.deepEqual(output.refusals, [])
    assert.equal(harness.groups[0]!.locked, true)
    assert.deepEqual(focusCommands(harness), [])
    assert.equal(harness.keyboardInView(), true)
  } finally {
    await harness.close()
  }
})

// protects=in Cursor the output opens as one more tab over the source, or beside the Agent part, or takes the keyboard from the Agent chat.
test('in Cursor a test started while the learner reads the browser gets its output beside the source once the window has the focus, and the Agent chat keeps the keyboard', async () => {
  // Arrange
  const { harness, chat } = await cursorLeftForBrowser()
  try {
    // Act
    const output = await startTestOutput(harness)
    output.print('RUN\n')
    const terminalsBehindBrowser = harness.createdTerminals.length
    harness.changeWindowFocus(true)
    await untilOutputShows(harness)
    await waitUntil(() => chat.focused(), 'the chat to have the keyboard')
    output.print('1 passed\n')

    // Assert
    assert.equal(terminalsBehindBrowser, 0)
    assert.deepEqual(output.refusals, [
      'Focus this Codebook window before preparing its output terminal group.',
    ])
    assert.deepEqual(columns(harness).slice(0, 2), [
      [TEST_OUTPUT],
      ['article-source.ts', 'rules.ts'],
    ])
    assert.equal(harness.groups[0]!.locked, true)
    assert.deepEqual(harness.createdTerminals[0]!.output, [
      'RUN\r\n',
      '1 passed\r\n',
    ])
  } finally {
    await harness.close()
  }
})

// protects=the new column comes beside Cursor's Agent part and pushes the chat out of the window; fails_when=a focus lost after the reservation began lets the group command run without the focus command before it.
test('in Cursor a window that loses the focus while the output’s column is prepared gets no column beside the Agent chat', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
  harness.focusMutableDraft('rules.ts', 1)
  const actedInChat = holdKeyboardInUnlistedChat(harness)
  const execute = harness.editor.commands.executeCommand
  harness.editor.commands.executeCommand = async (command, ...args) => {
    const answer: unknown = await execute(command, ...args)
    if (command === 'vscode.getEditorLayout') harness.changeWindowFocus(false)
    return answer
  }
  try {
    // Act
    const output = await startTestOutput(harness)
    output.print('RUN\n')

    // Assert
    assert.deepEqual(actedInChat, [])
    assert.equal(output.refusals.length, 1)
    assert.equal(harness.createdTerminals.length, 0)
    assert.deepEqual(columns(harness), [['article-source.ts', 'rules.ts']])

    // Act: the learner comes back.
    harness.editor.commands.executeCommand = execute
    harness.changeWindowFocus(true)
    await untilOutputShows(harness)

    // Assert
    assert.deepEqual(actedInChat, [])
    assert.deepEqual(columns(harness), [
      [TEST_OUTPUT],
      ['article-source.ts', 'rules.ts'],
    ])
  } finally {
    await harness.close()
  }
})

// protects=the learner comes back after the test is over and finds no output at all.
test('in Cursor a test that ended before the learner came back shows its output beside the source, once', async () => {
  // Arrange
  const { harness, chat } = await cursorLeftForBrowser()
  try {
    const output = await startTestOutput(harness)
    output.print('1 failed\n')
    await output.end()

    // Act
    harness.changeWindowFocus(true)
    await untilOutputShows(harness)
    await waitUntil(() => chat.focused(), 'the chat to have the keyboard')
    harness.changeWindowFocus(false)
    harness.changeWindowFocus(true)
    await delay(AFTER_RETRY_MS)

    // Assert
    assert.deepEqual(columns(harness).slice(0, 2), [
      [TEST_OUTPUT],
      ['article-source.ts', 'rules.ts'],
    ])
    assert.equal(harness.createdTerminals.length, 1)
    assert.equal(harness.createdTerminals[0]!.disposed, false)
    assert.deepEqual(output.refusals, [
      'Focus this Codebook window before preparing its output terminal group.',
    ])
  } finally {
    await harness.close()
  }
})

// protects=a test goes on without the output its learner closed, when that output came late, although closing it ends the test otherwise.
test('in Cursor closing the output that came late is told to the test’s run', async () => {
  // Arrange
  const { harness } = await cursorLeftForBrowser()
  try {
    const output = await startTestOutput(harness)
    output.print('RUN\n')
    harness.changeWindowFocus(true)
    await untilOutputShows(harness)

    // Act
    harness.createdTerminals[0]!.closeAsUser()
    await delay(AFTER_RETRY_MS)

    // Assert
    assert.equal(output.closesByLearner(), 1)
    assert.equal(harness.createdTerminals.length, 1)
  } finally {
    await harness.close()
  }
})

// protects=an output the learner closed opens again when they come back to the window.
test('an output the learner closed before the window had the focus again stays closed', async () => {
  // Arrange
  const harness = await windowLeftForBrowser()
  try {
    const output = await startTestOutput(harness)
    output.print('RUN\n')

    // Act
    harness.createdTerminals[0]!.closeAsUser()
    harness.changeWindowFocus(true)
    await output.end()
    await delay(AFTER_RETRY_MS)

    // Assert
    assert.equal(output.closesByLearner(), 1)
    assert.equal(harness.createdTerminals.length, 1)
    assert.deepEqual(columns(harness), [['article-source.ts', 'rules.ts']])
  } finally {
    await harness.close()
  }
})

// protects=Codebook puts its own arrangement back over the learner's: the output they moved beside the source, or the width they dragged.
test('an output the learner moved before the window had the focus again stays where they put it', async () => {
  // Arrange
  const harness = await windowLeftForBrowser()
  try {
    const output = await startTestOutput(harness)
    output.print('RUN\n')

    // Act: the learner drags the output to the right of the source, and the border with it.
    harness.swapEditorGroups(harness.groups[0]!, harness.groups[1]!)
    harness.changeEditorLayout({
      orientation: 0,
      groups: [{ size: 900 }, { size: 400 }],
    })
    harness.changeWindowFocus(true)
    await delay(AFTER_RETRY_MS)
    await output.end()

    // Assert
    const outputColumn = harness.groups.find((group) =>
      group.tabs.some(({ label }) => label === TEST_OUTPUT),
    )
    assert.equal(outputColumn?.viewColumn, 2)
    assert.deepEqual(widths(harness), [900, 400])
    assert.equal(harness.createdTerminals.length, 1)
  } finally {
    await harness.close()
  }
})

// protects=the learner's own second column is taken for the output, or loses its file to it, when it came while the output waited.
test('a column the learner opened while the output waited stays beside the source', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useHostAppName('Cursor')
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.focusMutableDraft('rules.ts', 1)
    harness.changeWindowFocus(false)
    const output = await startTestOutput(harness)
    output.print('RUN\n')

    // Act
    harness.changeWindowFocus(true)
    await harness.editor.commands.executeCommand(
      'workbench.action.newGroupRight',
    )
    harness.focusMutableDraft('notes.ts', 2)
    await untilOutputShows(harness)

    // Assert
    assert.deepEqual(columns(harness), [
      [TEST_OUTPUT],
      ['article-source.ts', 'rules.ts'],
      ['notes.ts'],
    ])
  } finally {
    await harness.close()
  }
})

// protects=the second question's output opens as a third column, or waits behind the first one's until the learner comes back.
test('a second test started while the learner reads the browser takes the column of the first one’s output', async () => {
  // Arrange: the source's column is the active one since the first test's stop.
  const harness = await windowLeftForBrowser()
  try {
    const first = await startTestOutput(harness)
    first.print('first\n')
    harness.changeWindowFocus(true)
    harness.pauseDebugger({
      opensWithKeyboard: { filename: 'db.ts', column: 2 },
    })
    harness.endDebugSession()
    await first.end()
    harness.focusChatInSecondarySideBar()
    harness.changeWindowFocus(false)

    // Act
    const second = await startTestOutput(harness, '19700002-test')
    second.print('second\n')

    // Assert
    assert.deepEqual(second.refusals, [])
    assert.deepEqual(columns(harness), [
      [SECOND_TEST_OUTPUT],
      ['article-source.ts', 'rules.ts', 'db.ts'],
    ])
    assert.equal(harness.createdTerminals[0]!.disposed, true)
    assert.deepEqual(harness.createdTerminals[1]!.output, ['second\r\n'])
    assert.deepEqual(focusCommands(harness), [])
  } finally {
    await harness.close()
  }
})

for (const { reason, arrange } of [
  {
    reason: 'the learner works in the second of two columns',
    arrange: (harness: Harness): void => {
      harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
      harness.focusMutableDraft('notes.ts', 2)
    },
  },
  {
    reason: 'a floating window holds files',
    arrange: (harness: Harness): void => {
      harness.addFloatingEditorWindow(['notes.ts'])
    },
  },
  {
    reason: 'the learner typed in the source a moment ago',
    arrange: (harness: Harness): void =>
      harness.workInActiveTextEditor('keyboard'),
  },
  {
    reason: 'another extension’s page is in front of the source',
    arrange: (harness: Harness): void => {
      harness.addForeignWebviewTab('claudeVSCodePanel', 'Claude Code', 1)
    },
  },
])
  // protects=the learner's keyboard or arrangement: a column that needs a focus command, or takes the keyboard from where the learner types, comes only with the window's focus.
  test(`the output waits for the window’s focus while ${reason}`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    try {
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
      harness.focusMutableDraft('rules.ts', 1)
      await harness.reader.attach(harness.service)
      arrange(harness)
      harness.changeWindowFocus(false)
      const before = columns(harness)

      // Act
      const output = await startTestOutput(harness)
      output.print('RUN\n')
      await delay(AFTER_RETRY_MS)
      const behindBrowser = {
        columns: columns(harness),
        terminals: harness.createdTerminals.length,
        newGroups: harness.commands.filter((command) =>
          command.startsWith('workbench.action.newGroup'),
        ),
        focusCommands: focusCommands(harness),
      }
      harness.changeWindowFocus(true)
      await untilOutputShows(harness)

      // Assert
      assert.deepEqual(behindBrowser, {
        columns: before,
        terminals: 0,
        newGroups: [],
        focusCommands: [],
      })
      assert.deepEqual(columns(harness)[0], [TEST_OUTPUT])
    } finally {
      await harness.close()
    }
  })

// protects=a test whose column the editor keeps refusing shows its output nowhere, or loses it at the test's end.
test('a test whose column the editor refused twice shows its output beside the learner’s tabs, also after its end', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  const refusing: PrepareOutputTerminalPlace = async (signal, isBesideTabs) => {
    if (!isBesideTabs) throw new Error('The editor added no group.')
    return harness.reader.presentation.prepareOutputTerminalPlace!(signal, true)
  }
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.focusMutableDraft('rules.ts', 1)

    // Act
    const output = await startTestOutput(harness, '19700001-test', refusing)
    output.print('1 passed\n')
    await untilOutputShows(harness)
    await output.end()

    // Assert
    assert.deepEqual(output.refusals, [
      'The editor added no group.',
      'The editor added no group.',
    ])
    assert.deepEqual(columns(harness), [
      ['article-source.ts', 'rules.ts', TEST_OUTPUT],
    ])
    assert.equal(harness.createdTerminals[0]!.disposed, false)
  } finally {
    await harness.close()
  }
})
