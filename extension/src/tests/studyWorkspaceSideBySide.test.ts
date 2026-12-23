import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { LIVE_EDITOR_LAYOUT, STUDY_PRESENTATIONS } from '../constants'
import { RunOutputTerminal } from '../nodeTestOutputTerminal'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { CodebookDiagnostic } from '../utils/formatCodebookDiagnostic'

import {
  readerSeams,
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import {
  hostTraceWindow,
  parseHostTrace,
  roleNormalize,
  startSnapshot,
  type ParsedHostTrace,
} from './utils/hostTraceReplay'

function readHostTrace(name: string): ParsedHostTrace {
  return parseHostTrace(
    readFileSync(
      join(
        __dirname,
        '..',
        '..',
        'src',
        'tests',
        'fixtures',
        'host-traces',
        name,
      ),
      'utf8',
    ),
  )
}

// Value: protects=horizontal default layout constants (`LIVE_EDITOR_LAYOUT` and 3-column `STUDY_PRESENTATIONS['study-workspace']`); fails_when=default arrangement reverts to vertical stacking (`orientation: 1`) or nested left-column stacking; no_claim=host pixel clamping
test('default live and Study presentation layouts arrange Application beside source horizontally', () => {
  // Arrange & Act & Assert
  assert.deepEqual(LIVE_EDITOR_LAYOUT, {
    orientation: 0,
    groups: [{ size: 0.5 }, { size: 0.5 }],
  })
  assert.equal(
    STUDY_PRESENTATIONS['study-workspace'].description,
    'Application beside source, with explanation alongside.',
  )
  assert.deepEqual(STUDY_PRESENTATIONS['study-workspace'].layout, {
    orientation: 0,
    groups: [{ size: 0.35 }, { size: 0.35 }, { size: 0.3 }],
  })
})

// Value: protects=live run Application reservation using `workbench.action.newGroupLeft` (Application left in column 1, learner source shifted right to column 2, `orientation: 0`) and stop-file destination fallback using `workbench.action.newGroupRight` when Cursor closes an emptied sole group; fails_when=live reservation runs `newGroupAbove` or stop-file destination runs `newGroupBelow`; no_claim=real Cursor window geometry
test('live browser reservation splits left via newGroupLeft and stop-file fallback splits right via newGroupRight', async () => {
  // Arrange: 1-group editor holding learner source
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  harness.focusMutableDraft('invoice-form.tsx', 1)
  try {
    // Act: start live Application viewport
    await harness.reader.presentation.createViewport(
      'live-side-by-side',
      () => {},
      () => {},
      'normal',
    )

    // Assert: Application left (col 1), learner source right (col 2), horizontal orientation
    assert.equal(
      harness.commands.includes('workbench.action.newGroupLeft'),
      true,
    )
    assert.equal(
      harness.commands.includes('workbench.action.newGroupAbove'),
      false,
    )
    assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
    assert.equal(harness.groups.length, 2)
    assert.equal(
      harness.groups[1]!.tabs.some((tab) => tab.label === 'invoice-form.tsx'),
      true,
    )
    assert.equal(Reflect.get(Object(harness.editorLayout()), 'orientation'), 0)
  } finally {
    await harness.close()
  }

  // Arrange: Cursor-like single emptied group closed at insertion + separate chat part
  const emptyHarness = await workspaceHarness(false)
  await emptyHarness.reader.attach(emptyHarness.service)
  readerSeams(emptyHarness).stopOwnTimer()
  emptyHarness.useHostAppName('Cursor')
  emptyHarness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  emptyHarness.closeEmptiedGroupAtInsertion()
  const chat = emptyHarness.addSeparateEditorPart()
  // Empty locked group 1 unlocked after close so Cursor auto-closes it on insertion
  emptyHarness.groups[0]!.tabs.splice(0)
  emptyHarness.groups[0]!.activeTab = undefined
  emptyHarness.groups[0]!.locked = true
  await emptyHarness.editor.commands.executeCommand(
    'workbench.action.unlockEditorGroup',
  )
  chat.focusTab()
  try {
    // Act
    await emptyHarness.reader.presentation.createViewport(
      'live-after-close-all',
      () => {},
      () => {},
      'normal',
    )

    // Assert: stop-file destination created to the right via newGroupRight
    assert.equal(
      emptyHarness.commands.includes('workbench.action.newGroupRight'),
      true,
    )
    assert.equal(
      emptyHarness.commands.includes('workbench.action.newGroupBelow'),
      false,
    )
    assert.equal(emptyHarness.groups.filter((g) => g.viewColumn <= 2).length, 2)
    assert.equal(
      Reflect.get(Object(emptyHarness.editorLayout()), 'orientation'),
      0,
    )
  } finally {
    await emptyHarness.close()
  }
})

// Value: protects=synchronized replay opening side-by-side (`orientation: 0`) in summary composition and 3 flat horizontal columns (`0.35 / 0.35 / 0.3`) in fallback Study mode; fails_when=replay stacks vertically or fallback Study creates a nested left column; no_claim=video frame decoding
test('opening a replay uses side-by-side columns and fallback 3-column Study uses flat horizontal columns', async () => {
  // Arrange: summary-composition replay over a 1-group editor holding learner source
  const summaryHarness = await recordedReaderHarness(true, true)
  try {
    await summaryHarness.reader.close()
    summaryHarness.useNativeLayout({ orientation: 0, groups: [{ size: 1200 }] })
    summaryHarness.groups.splice(1)
    summaryHarness.activateEditorGroup(1)
    summaryHarness.focusMutableDraft('page.tsx', 1)

    // Act
    await summaryHarness.reader.openRecording(summaryHarness.studyId)
    await summaryHarness.controller.settle()

    // Assert
    const layout = summaryHarness.editorLayout() as {
      orientation: number
      groups: { size: number }[]
    }
    assert.equal(layout.orientation, 0)
    assert.equal(layout.groups.length, 2)
    assert.equal(summaryHarness.panelColumn('codebook.scopedBrowser'), 1)
  } finally {
    await summaryHarness.close()
  }

  // Arrange: 3-column fallback Study (no summary composition)
  const fallbackHarness = await workspaceHarness(false)
  fallbackHarness.useNativeLayout({ orientation: 0, groups: [{ size: 1000 }] })
  try {
    // Act
    await fallbackHarness.reader.open()

    // Assert: 3 flat horizontal columns (0.35 / 0.35 / 0.3)
    assert.deepEqual(fallbackHarness.editorLayout(), {
      orientation: 0,
      groups: [{ size: 0.35 }, { size: 0.35 }, { size: 0.3 }],
    })
  } finally {
    await fallbackHarness.close()
  }
})

// Value: protects=preserving a learner's manual orientation toggle and sash resize across Run 2 (`createViewport` and `codebook_presentation select`), replay opens, same-composition replay switches, and manual return back to default proportions, while spacing squeezed 220 px splits and letting explicit Restore reset back to side-by-side default; fails_when=Run 2, `select`, replay open, or manual return to default overwrites the learner's layout, a 220 px squeezed split stays unspaced, or explicit Restore fails to reset to side-by-side; no_claim=native mouse sash dragging
test('manual orientation toggle and sash resize persist across Run 2, select, and replay opens until explicit Restore', async () => {
  // Arrange: open replay from a 1-group editor so Application pane is allocated in column 1 beside source in column 2
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
    harness.groups.splice(1)
    harness.activateEditorGroup(1)
    harness.focusMutableDraft('page.tsx', 1)
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    assert.deepEqual(harness.editorLayout(), {
      orientation: 0,
      groups: [{ size: 550 }, { size: 550 }],
    })

    // Act 1: learner manually toggles to vertical stack (400 / 400), returns to live, starts Run 2 viewport + selects study-workspace, then reopens replay
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 1,
      groups: [{ size: 400 }, { size: 400 }],
    })
    const commandsBeforeRun2 = harness.commands.length
    const state1 = harness.reader.presentationState()
    await harness.reader.returnToCurrent({
      presentationId: state1.presentationId,
      expectedRevision: state1.reader.contentRevision,
    })
    // Run 2 reuses the open Application pane via createViewport and agent presentation select.
    await harness.reader.presentation.createViewport(
      'live-run-2',
      () => {},
      () => {},
      'normal',
    )
    const stateAfterRun2 = harness.reader.presentationState()
    const selected = await harness.reader.changePresentation({
      presentationId: stateAfterRun2.presentationId,
      expectedRevision: stateAfterRun2.presentationControlRevision,
      mode: 'study-workspace',
      action: 'select',
    })
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert 1: vertical manual layout preserved across live return, Run 2 createViewport, select, and replay reopen without calling vscode.setEditorLayout
    assert.equal(selected.layoutConfirmed, true)
    assert.deepEqual(harness.editorLayout(), {
      orientation: 1,
      groups: [{ size: 400 }, { size: 400 }],
    })
    assert.equal(
      harness.commands
        .slice(commandsBeforeRun2)
        .includes('vscode.setEditorLayout'),
      false,
    )

    // Act 2: learner manually returns back to horizontal default proportions (550 / 550) without clicking Restore, leaves to live, and reopens replay
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 0,
      groups: [{ size: 550 }, { size: 550 }],
    })
    const commandsBeforeReturnToDefault = harness.commands.length
    const stateBeforeReturn = harness.reader.presentationState()
    await harness.reader.returnToCurrent({
      presentationId: stateBeforeReturn.presentationId,
      expectedRevision: stateBeforeReturn.reader.contentRevision,
    })
    assert.equal(
      harness.commands
        .slice(commandsBeforeReturnToDefault)
        .includes('vscode.setEditorLayout'),
      false,
    )
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert 2: stays at horizontal 550/550 (must NOT revert to stale adopted vertical 400/400)
    assert.deepEqual(harness.editorLayout(), {
      orientation: 0,
      groups: [{ size: 550 }, { size: 550 }],
    })

    // Act 3: learner drags sash to custom horizontal widths (320 / 780) and triggers same-composition entry (retainLayout = true)
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 0,
      groups: [{ size: 320 }, { size: 780 }],
    })
    const commandsBeforeResizeReopen = harness.commands.length
    await harness.reader.open()

    // Assert 3: custom horizontal widths preserved and adopted into layoutReceipt without calling vscode.setEditorLayout
    assert.deepEqual(harness.editorLayout(), {
      orientation: 0,
      groups: [{ size: 320 }, { size: 780 }],
    })
    assert.equal(
      harness.commands
        .slice(commandsBeforeResizeReopen)
        .includes('vscode.setEditorLayout'),
      false,
    )
    assert.equal(
      (await harness.reader.readPresentationState()).layoutConfirmed,
      true,
    )

    // Act 4: learner squeezes left column to 220 px minimum beside 880 px sibling -> same-composition entry spaces only the squeezed split
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 0,
      groups: [{ size: 220 }, { size: 880 }],
    })
    await harness.reader.open()

    // Assert 4: squeezed split spaced evenly (550 / 550)
    assert.deepEqual(harness.editorLayout(), {
      orientation: 0,
      groups: [{ size: 550 }, { size: 550 }],
    })

    // Act 5: learner toggles vertical again, then clicks explicit Restore Study workspace layout
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 1,
      groups: [{ size: 350 }, { size: 450 }],
    })
    await harness.reader.action('arrange')

    // Assert 5: explicit Restore resets back to side-by-side horizontal default (orientation: 0)
    assert.equal(Reflect.get(Object(harness.editorLayout()), 'orientation'), 0)
    const restoredGroups = Reflect.get(
      Object(harness.editorLayout()),
      'groups',
    ) as { size: number }[]
    assert.equal(restoredGroups.length, 2)
    assert.equal(
      Math.abs(restoredGroups[0]!.size - restoredGroups[1]!.size) <= 1,
      true,
    )
  } finally {
    await harness.close()
  }
})

// protects=a Study that opens while a run opens its own output terminal says "Native pane, group or focus changed while presentation waited" although the learner moved nothing, and keeps saying it into the saved replay (Cycle 0191 native check).
test("a Study opened while a run's output terminal is opening waits for it and shows no refusal", async () => {
  // Arrange: the Application of an earlier run is open; the next run reserved its place in that group and has not opened its terminal yet.
  const harness = await workspaceHarness(false)
  harness.acknowledgeContext()
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  harness.focusMutableDraft('actions.ts', 1)
  await harness.reader.presentation.createViewport(
    'earlier-run',
    () => {},
    () => {},
    'normal',
  )
  // The keyboard is in the Application, whose group the terminal takes.
  harness.activatePaneByHand('codebook.scopedBrowser')
  const logged: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  const executeCommand = harness.editor.commands.executeCommand
  let terminal: RunOutputTerminal | undefined
  const openTerminal = (viewColumn: number): void => {
    terminal ??= new RunOutputTerminal({
      name: 'Codebook · Test output 12345678',
      editor: harness.editor as unknown as ConstructorParameters<
        typeof RunOutputTerminal
      >[0]['editor'],
      location: { viewColumn, preserveFocus: true },
      strictSequence: false,
    })
  }
  try {
    const placement =
      await harness.reader.presentation.prepareOutputTerminalPlace!()
    // The terminal arrives while an entry that did not wait would be measuring the groups.
    harness.editor.commands.executeCommand = async (...args) => {
      if (args[0] === 'vscode.getEditorLayout')
        openTerminal(placement.viewColumn)
      return executeCommand.apply(harness.editor.commands, args)
    }

    // Act
    const opening = harness.reader.open()
    await new Promise((resolve) => setTimeout(resolve, 20))
    openTerminal(placement.viewColumn)
    await terminal!.ready(new AbortController().signal)
    await placement.finalizeAfterOpen(
      undefined,
      'Codebook · Test output 12345678',
    )
    await opening

    // Assert
    assert.deepEqual(
      logged.filter(
        ({ surface }) => surface === 'presentation:placement-refused',
      ),
      [],
    )
  } finally {
    harness.editor.commands.executeCommand = executeCommand
    terminal?.dispose()
    await harness.close()
  }
})

// protects=a test run started from an open Study gets a fourth column, the stopped source opens in the Application's group and the Study asks for a layout the learner never touched (native check of Cycle 0192, desktop-walkthrough's Mirror test).
for (const host of ['Visual Studio Code', 'Cursor'])
  test(`in ${host} a run's output terminal takes the Application's place in an open Study and keeps its three columns`, async () => {
    // Arrange: the Study shows its Application in the learner's own first group.
    const harness = await workspaceHarness(false)
    harness.acknowledgeContext()
    if (host === 'Cursor') harness.useHostAppName('Cursor')
    await harness.reader.attach(harness.service)
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
    harness.focusMutableDraft('actions.ts', 1)
    let terminal: RunOutputTerminal | undefined
    const columns = (): string[][] =>
      harness.groups.map((group) => group.tabs.map((tab) => tab.label))
    try {
      await harness.reader.open()

      // Act
      const placement =
        await harness.reader.presentation.prepareOutputTerminalPlace!()
      terminal = new RunOutputTerminal({
        name: 'Codebook · Test output 12345678',
        editor: harness.editor as unknown as ConstructorParameters<
          typeof RunOutputTerminal
        >[0]['editor'],
        location: { viewColumn: placement.viewColumn, preserveFocus: true },
        strictSequence: false,
      })
      await terminal.ready(new AbortController().signal)
      await placement.finalizeAfterOpen(
        undefined,
        'Codebook · Test output 12345678',
      )
      const columnsOfTheRun = columns()
      const stopFileColumn = harness.lastActiveMainColumn()
      const isConfirmed = (await harness.reader.readPresentationState())
        .layoutConfirmed
      terminal.dispose()
      await placement.release()

      // Assert
      assert.deepEqual(columnsOfTheRun, [
        ['codebook · Application', 'Codebook · Test output 12345678'],
        ['article-source.ts', 'actions.ts', 'Captured-overview.mts'],
        ['codebook · Study'],
      ])
      // The debugger opens a stop's file in the group used last: the source column, not the Study's.
      assert.equal(stopFileColumn, 2)
      assert.equal(isConfirmed, true)
      assert.deepEqual(columns(), [
        ['codebook · Application'],
        ['article-source.ts', 'actions.ts', 'Captured-overview.mts'],
        ['codebook · Study'],
      ])
    } finally {
      terminal?.dispose()
      await harness.close()
    }
  })

// protects=a learner who moved the captured source into a window of its own loses the keyboard to that window at every run (Codex on Cycle 0192): only a column of the main editor may take a run's stop files.
test('a run beside a Study whose source stands in a floating window does not focus that window', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.acknowledgeContext()
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  harness.focusMutableDraft('actions.ts', 1)
  let terminal: RunOutputTerminal | undefined
  try {
    await harness.reader.open()
    harness.addFloatingEditorWindow(['notes.ts'])
    const floatingColumn = harness.groups.length
    harness.moveSource(floatingColumn)

    // Act
    const placement =
      await harness.reader.presentation.prepareOutputTerminalPlace!()
    terminal = new RunOutputTerminal({
      name: 'Codebook · Test output 12345678',
      editor: harness.editor as unknown as ConstructorParameters<
        typeof RunOutputTerminal
      >[0]['editor'],
      location: { viewColumn: placement.viewColumn, preserveFocus: true },
      strictSequence: false,
    })
    await terminal.ready(new AbortController().signal)
    const commandsBefore = harness.commands.length
    await placement.finalizeAfterOpen(
      undefined,
      'Codebook · Test output 12345678',
    )

    // Assert
    assert.equal(floatingColumn, 4)
    assert.deepEqual(
      harness.commands
        .slice(commandsBefore)
        .filter((command) =>
          /^workbench\.action\.focus\w+EditorGroup$/.test(command),
        ),
      // The first group is focused for its lock; the floating window's fourth group is not.
      ['workbench.action.focusFirstEditorGroup'],
    )
  } finally {
    terminal?.dispose()
    await harness.close()
  }
})

// protects=a learner who had two editor groups open before the Study gets a fourth column that stays after the run (Codex on Cycle 0192): the Study's source stands in the learner's own second group, which Codebook may not give up.
test("a run beside a Study that uses the learner's own two groups leaves those columns as they were", async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.acknowledgeContext()
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({
    orientation: 0,
    groups: [{ size: 550 }, { size: 550 }],
  })
  harness.focusMutableDraft('actions.ts', 1)
  harness.focusMutableDraft('schema.ts', 2)
  let terminal: RunOutputTerminal | undefined
  const columns = (): string[][] =>
    harness.groups.map((group) => group.tabs.map((tab) => tab.label))
  try {
    await harness.reader.open()
    const columnsBeforeRun = columns()

    // Act
    const placement =
      await harness.reader.presentation.prepareOutputTerminalPlace!()
    terminal = new RunOutputTerminal({
      name: 'Codebook · Test output 12345678',
      editor: harness.editor as unknown as ConstructorParameters<
        typeof RunOutputTerminal
      >[0]['editor'],
      location: { viewColumn: placement.viewColumn, preserveFocus: true },
      strictSequence: false,
    })
    await terminal.ready(new AbortController().signal)
    await placement.finalizeAfterOpen(
      undefined,
      'Codebook · Test output 12345678',
    )
    const columnsOfTheRun = columns()
    terminal.dispose()
    await placement.release()

    // Assert
    assert.equal(columnsBeforeRun.length, 3)
    assert.deepEqual(columnsOfTheRun, [
      ['Codebook · Test output 12345678'],
      ...columnsBeforeRun,
    ])
    assert.deepEqual(columns(), columnsBeforeRun)
  } finally {
    terminal?.dispose()
    await harness.close()
  }
})

// protects=in Cursor, whose Agent chat is an editor part of its own, a Study that opens beside a starting run is refused after up to 5 s, because the terminal it finds is not yet known as the run's (/gstack-ship pass 1 of Cycle 0192).
for (const reusesApplication of [true, false])
  test(`in Cursor a Study opened while a run's output terminal is opening finds the place completed${reusesApplication ? ' in the open Application group' : ' in a group of its own'}`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    harness.acknowledgeContext()
    harness.useHostAppName('Cursor')
    await harness.reader.attach(harness.service)
    readerSeams(harness).stopOwnTimer()
    harness.replaceGroupObjectsOnTabChanges()
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
    harness.focusMutableDraft('actions.ts', 1)
    let terminal: RunOutputTerminal | undefined
    try {
      if (reusesApplication)
        await harness.reader.presentation.createViewport(
          'earlier-run',
          () => {},
          () => {},
          'normal',
        )
      harness.addSeparateEditorPart().focusTab()
      const placement =
        await harness.reader.presentation.prepareOutputTerminalPlace!()

      // Act: the Study's entry asks for its turn before the terminal is there.
      const opening = harness.reader.open(undefined, 'study', false, true)
      terminal = new RunOutputTerminal({
        name: 'Codebook · Test output 12345678',
        editor: harness.editor as unknown as ConstructorParameters<
          typeof RunOutputTerminal
        >[0]['editor'],
        location: { viewColumn: placement.viewColumn, preserveFocus: true },
        strictSequence: false,
      })
      await terminal.ready(new AbortController().signal)
      await placement.finalizeAfterOpen(
        undefined,
        'Codebook · Test output 12345678',
      )
      await opening

      // Assert: neither refused, and the terminal's group is locked.
      assert.equal(harness.createdTerminals[0]!.openedInColumn, 1)
      assert.equal(harness.groups[0]!.locked, true)
    } finally {
      terminal?.dispose()
      await harness.close()
    }
  })

/**
 * Gives the harness Cursor 3.36.4's Agent part: no tab group is listed for it, the main editor's group stays the named one, and a command without an argument acts in the chat until a focus command reaches the main editor.
 * @param harness - The window whose editor commands are watched.
 * @returns The commands that acted beside the chat instead of in the main editor.
 */
function holdKeyboardInUnlistedChat(
  harness: Awaited<ReturnType<typeof workspaceHarness>>,
): string[] {
  const actedInChat: string[] = []
  const execute = harness.editor.commands.executeCommand.bind(
    harness.editor.commands,
  )
  let chatPartActive = true
  harness.editor.commands.executeCommand = async (command, ...args) => {
    if (/^workbench\.action\.focus\w+EditorGroup$/.test(command))
      chatPartActive = false
    // What the probe measured: the new group stands beside the chat, or the chat's group gets the lock, and nothing is reported.
    if (
      chatPartActive &&
      /^workbench\.action\.(newGroup\w+|(un)?lockEditorGroup)$/.test(command)
    ) {
      actedInChat.push(command)
      return undefined
    }
    return execute(command, ...args)
  }
  return actedInChat
}

// Value: protects=a Cursor 3.36.4 learner who closed every editor and asks again (Cycle 0193 native check: the run showed no output, and an empty column pushed the chat out of the window); fails_when=Codebook takes the listed groups for every editor part in Cursor and skips the focus command before newGroupLeft or the group lock; no_claim=Cursor's real drawing
for (const run of ['a test run', 'a browser run'] as const)
  test(`${run} in Cursor after Close All Editors gets its left column in the main editor while the unlisted Agent chat has the keyboard`, async () => {
    // Arrange: the main editor's one group is empty; Cursor lists no group for the chat.
    const harness = await workspaceHarness(false)
    await harness.reader.attach(harness.service)
    readerSeams(harness).stopOwnTimer()
    harness.useHostAppName('Cursor')
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.closeEmptiedGroupAtInsertion()
    harness.groups[0]!.tabs.splice(0)
    harness.groups[0]!.activeTab = undefined
    const actedInChat = holdKeyboardInUnlistedChat(harness)
    let terminal: RunOutputTerminal | undefined
    try {
      // Act
      if (run === 'a test run') {
        const placement =
          await harness.reader.presentation.prepareOutputTerminalPlace!()
        terminal = new RunOutputTerminal({
          name: 'Codebook · Test output 19300001',
          editor: harness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen()
      } else
        await harness.reader.presentation.createViewport(
          'live-unlisted-chat',
          () => {},
          () => {},
          'normal',
        )

      // Assert: no command acted beside the chat, and column 1 shows the run with an empty group for the source at its right.
      assert.deepEqual(actedInChat, [])
      assert.equal(harness.groups.length, 2)
      assert.equal(harness.groups[0]!.locked, true)
      if (run === 'a test run')
        assert.equal(harness.createdTerminals[0]!.openedInColumn, 1)
      else assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
    } finally {
      terminal?.dispose()
      await harness.close()
    }
  })

// Value: protects=StudyWorkspace.prepareOutputTerminalPlace two-phase left-column reservation (unlocked during terminal creation, locked in finalizeAfterOpen, source column focused beside Cursor's separate chat part, keyboard returned to chat, reused locked Application groups temporarily unlocked so terminal lands in column 1 and re-locked on finalize or early failure without retiring them, and empty owned groups unlocked+retired on release without closing learner tabs); fails_when=column 1 stays locked before createTerminal causing redirection to column 2, chat focus is lost after finalizeAfterOpen, release retires a group with a learner tab or reused Application pane, or unfocused window creates an orphan group; no_claim=real VS Code PTY rendering
test('prepareOutputTerminalPlace opens terminal in unlocked left column, returns Cursor chat focus, unlocks+relocks reused Application groups, and retires only empty owned groups', async () => {
  // Arrange: 1-group Cursor editor with learner source beside a focused separate chat part
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useHostAppName('Cursor')
  harness.replaceGroupObjectsOnTabChanges()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  harness.focusMutableDraft('actions.ts', 1)
  const chat = harness.addSeparateEditorPart()
  chat.focusTab()
  try {
    // Act: two-phase reserve -> createTerminal -> ready -> finalizeAfterOpen
    const placement =
      await harness.reader.presentation.prepareOutputTerminalPlace!()
    const terminal = new RunOutputTerminal({
      name: 'Codebook · Test output 12345678',
      editor: harness.editor as unknown as ConstructorParameters<
        typeof RunOutputTerminal
      >[0]['editor'],
      location: { viewColumn: placement.viewColumn, preserveFocus: true },
      strictSequence: false,
    })
    await terminal.ready(new AbortController().signal)
    await placement.finalizeAfterOpen()

    // Assert: opened in unlocked column 1 (not redirected), column 1 locked afterwards, actions.ts in column 2, focusSecondEditorGroup ran, and keyboard focus returned to Cursor chat
    assert.equal(placement.viewColumn, 1)
    assert.equal(harness.createdTerminals.length, 1)
    assert.equal(harness.createdTerminals[0]!.lockedAtOpen, false)
    assert.equal(harness.createdTerminals[0]!.openedInColumn, 1)
    assert.equal(harness.groups[0]!.locked, true)
    assert.equal(
      harness.groups[1]!.tabs.some((tab) => tab.label === 'actions.ts'),
      true,
    )
    assert.equal(
      harness.commands.includes('workbench.action.focusSecondEditorGroup'),
      true,
    )
    assert.equal(chat.focused(), true)

    // Act: dispose terminal and release -> empty owned group 1 retires cleanly, leaving actions.ts in group 1
    terminal.dispose()
    await placement.release()

    // Assert: owned empty terminal group retired cleanly without stealing Cursor chat focus, leaving actions.ts in column 1 beside the separate chat part
    assert.equal(harness.groups.length, 2)
    assert.equal(
      harness.groups[0]!.tabs.some((tab) => tab.label === 'actions.ts'),
      true,
    )
    assert.equal(chat.focused(), true)
  } finally {
    await harness.close()
  }

  // Arrange: learner opens their own file inside the owned terminal group -> release must preserve it
  const preserveHarness = await workspaceHarness(false)
  await preserveHarness.reader.attach(preserveHarness.service)
  readerSeams(preserveHarness).stopOwnTimer()
  preserveHarness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  preserveHarness.focusMutableDraft('actions.ts', 1)
  try {
    const placement =
      await preserveHarness.reader.presentation.prepareOutputTerminalPlace!()
    const terminal = new RunOutputTerminal({
      name: 'Codebook · Script output 87654321',
      editor: preserveHarness.editor as unknown as ConstructorParameters<
        typeof RunOutputTerminal
      >[0]['editor'],
      location: { viewColumn: placement.viewColumn, preserveFocus: true },
      strictSequence: false,
    })
    await terminal.ready(new AbortController().signal)
    await placement.finalizeAfterOpen()
    preserveHarness.focusMutableDraft('learner-notes.ts', 1)
    terminal.dispose()
    await placement.release()

    // Assert: group 1 stays because learner-notes.ts is inside it, and Codebook removes its own lock so the learner's tab is not trapped
    assert.equal(preserveHarness.groups.length, 2)
    assert.equal(preserveHarness.groups[0]!.locked, false)
    assert.equal(
      preserveHarness.groups[0]!.tabs.some(
        (tab) => tab.label === 'learner-notes.ts',
      ),
      true,
    )
  } finally {
    await preserveHarness.close()
  }

  // Arrange: existing locked Application group already open -> prepareOutputTerminalPlace unlocks it for createTerminal so terminal opens in col 1 (not redirected to col 2), re-locks on finalizeAfterOpen (and on early release without finalize), and never retires it
  const reuseHarness = await workspaceHarness(false)
  await reuseHarness.reader.attach(reuseHarness.service)
  readerSeams(reuseHarness).stopOwnTimer()
  reuseHarness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  reuseHarness.focusMutableDraft('actions.ts', 1)
  try {
    await reuseHarness.reader.presentation.createViewport(
      'existing-app',
      () => {},
      () => {},
      'normal',
    )
    assert.equal(reuseHarness.groups[0]!.locked, true)
    const countBefore = reuseHarness.groups.length

    // Act 1: reuse locked Application group with an actual RunOutputTerminal
    const placement =
      await reuseHarness.reader.presentation.prepareOutputTerminalPlace!()
    assert.equal(reuseHarness.groups[0]!.locked, false)
    const terminal = new RunOutputTerminal({
      name: 'Codebook · Server output reuse123',
      editor: reuseHarness.editor as unknown as ConstructorParameters<
        typeof RunOutputTerminal
      >[0]['editor'],
      location: { viewColumn: placement.viewColumn, preserveFocus: true },
      strictSequence: false,
    })
    await terminal.ready(new AbortController().signal)
    await placement.finalizeAfterOpen()

    // Assert 1: landed in column 1 (not redirected to column 2), re-locked afterwards, group count unchanged
    assert.equal(placement.viewColumn, 1)
    assert.equal(reuseHarness.createdTerminals[0]!.lockedAtOpen, false)
    assert.equal(reuseHarness.createdTerminals[0]!.openedInColumn, 1)
    assert.equal(reuseHarness.groups[0]!.locked, true)
    terminal.dispose()
    await placement.release()
    assert.equal(reuseHarness.groups.length, countBefore)
    assert.equal(reuseHarness.groups[0]!.locked, true)
    assert.equal(reuseHarness.panelColumn('codebook.scopedBrowser'), 1)

    // Act 2: failure/abort before finalizeAfterOpen on reused group -> release must re-lock col 1 without retiring it
    const abortedPlacement =
      await reuseHarness.reader.presentation.prepareOutputTerminalPlace!()
    assert.equal(reuseHarness.groups[0]!.locked, false)
    await abortedPlacement.release()

    // Assert 2: column 1 re-locked and Application pane intact
    assert.equal(reuseHarness.groups[0]!.locked, true)
    assert.equal(reuseHarness.groups.length, countBefore)
    assert.equal(reuseHarness.panelColumn('codebook.scopedBrowser'), 1)
  } finally {
    await reuseHarness.close()
  }

  // Arrange: unfocused window -> rejects cleanly without creating a group
  const unfocusedHarness = await workspaceHarness(false)
  unfocusedHarness.changeWindowFocus(false)
  try {
    await assert.rejects(
      unfocusedHarness.reader.presentation.prepareOutputTerminalPlace!(),
      /Focus this Codebook window/i,
    )
    assert.equal(
      unfocusedHarness.commands.includes('workbench.action.newGroupLeft'),
      false,
    )
  } finally {
    await unfocusedHarness.close()
  }
})

// Value: protects=upgrade compatibility from Codebook 0.2.168.0 vertical `applicationGroupMarker` leftovers so a schema-valid empty vertical (`orientation: 1`) group recorded before reload retires cleanly under 0.2.169.0; fails_when=changing default layout to horizontal breaks proportional leftover matching, skips retiring the 0.2.168.0 empty vertical group, or loses `app.tsx`; no_claim=real VS Code extension host restart
test('an empty vertical applicationGroupMarker leftover from 0.2.168.0 still retires cleanly after upgrading', async () => {
  // Arrange: simulate reload after 0.2.168.0 left a schema-valid empty vertical Application group in column 1 above learner file in column 2
  const harness = await workspaceHarness(false)
  const diagnostics: string[] = []
  harness.reader.diagnostics = {
    log: (): void => {},
    show: (): void => {},
    info: (message: string): void => {
      diagnostics.push(message)
    },
  }
  harness.useNativeLayout({
    orientation: 1,
    groups: [{ size: 420 }, { size: 420 }],
  })
  harness.leaveEmptyLockedGroup(1)
  harness.focusMutableDraft('app.tsx', 2)
  harness.applicationGroupMarkers.set('codebook.applicationGroup.v1', {
    version: 1,
    writer: 'prior-0.2.168.0-window',
    column: 1,
    groupCount: 2,
    layout: { orientation: 1, groups: [{ size: 0.5 }, { size: 0.5 }] },
  })
  try {
    // Act: cold open of Study workspace in the upgraded session
    await harness.reader.open()

    // Assert: leftover vertical group retired cleanly (diagnostic proves retirement executed), Study confirmed in side-by-side horizontal columns, and app.tsx survived
    assert.equal(
      diagnostics.some((line) =>
        /^Leftover Application group: closed column 1 of 2 groups; removal seen after \d+ ms$/.test(
          line,
        ),
      ),
      true,
    )
    assert.equal(Reflect.get(Object(harness.editorLayout()), 'orientation'), 0)
    assert.equal(harness.reader.presentationState().state, 'open')
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(
      harness.groups.some((group) =>
        group.tabs.some((tab) => tab.label === 'app.tsx'),
      ),
      true,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=verified Cursor 3.34.8 and Devin 1.141.2 host-event traces for side-by-side `newGroupLeft` + two-phase unlocked editor terminal placement with chat both open and closed, plus real `HostOrderInterposer` window replay driving `prepareOutputTerminalPlace` + `RunOutputTerminal` + `finalizeAfterOpen`; fails_when=any trace drops `new-group-left`/`create-terminal-in-editor`/`lock-left-group` order, loses `actions.ts` in column 2, or fails window replay in Cursor or Devin event order; no_claim=VS Code host traces not yet recorded
test('committed Cursor 3.34.8 and Devin 1.141.2 side-by-side host traces confirm newGroupLeft and two-phase terminal placement in column 1 and replay cleanly', async () => {
  const fixtures = [
    {
      file: 'cursor-side-by-side-terminal-chat-closed-cursor-3.34.8.jsonl',
      host: 'Cursor',
      expectedSplit: [832, 832],
    },
    {
      file: 'cursor-side-by-side-terminal-chat-open-cursor-3.34.8.jsonl',
      host: 'Cursor',
      expectedSplit: [448, 448],
    },
    {
      file: 'devin-side-by-side-terminal-chat-open-devin-1.141.2.jsonl',
      host: 'Devin',
      expectedSplit: [699, 699],
    },
    {
      file: 'devin-side-by-side-terminal-chat-closed-devin-1.141.2.jsonl',
      host: 'Devin',
      expectedSplit: [699, 699],
    },
  ] as const

  for (const fixture of fixtures) {
    // Arrange & Act: verify trace structure, ordered marks, 2-column horizontal split, and column 1 terminal beside column 2 actions.ts
    const trace = readHostTrace(fixture.file)
    const markLabels = trace.marks.map((mark) => mark.label)
    const newGroupLeftIdx = markLabels.indexOf('new-group-left')
    const createTerminalIdx = markLabels.indexOf('create-terminal-in-editor')
    const lockLeftIdx = markLabels.indexOf('lock-left-group')
    const allSnapshots = [
      ...trace.marks.map((mark) => mark.snapshot),
      ...trace.segments.flatMap((segment) =>
        segment.events.map((event) => event.snapshot),
      ),
      trace.finalSnapshot,
    ]
    const terminalInCol1Snapshot = allSnapshots.find((snapshot) => {
      const col1 = snapshot?.groups.find((group) => group.viewColumn === 1)
      const col2 = snapshot?.groups.find((group) => group.viewColumn === 2)
      return (
        Boolean(col1?.tabs.some((tab) => tab.input.kind === 'terminal')) &&
        Boolean(col2?.tabs.some((tab) => tab.label === 'actions.ts'))
      )
    })
    const layouts = trace.segments
      .flatMap((segment) => segment.events)
      .map((event) => event.layout)
      .filter((layout): layout is object =>
        Boolean(layout && typeof layout === 'object'),
      )
    const sideBySideLayout = layouts.find(
      (layout) =>
        Reflect.get(layout, 'orientation') === 0 &&
        Array.isArray(Reflect.get(layout, 'groups')) &&
        (Reflect.get(layout, 'groups') as unknown[]).length === 2,
    )

    // Assert: trace contract
    assert.equal(trace.header.host, fixture.host, fixture.file)
    assert.equal(newGroupLeftIdx >= 0, true, `${fixture.file}: new-group-left`)
    assert.equal(
      createTerminalIdx > newGroupLeftIdx,
      true,
      `${fixture.file}: create-terminal-in-editor after new-group-left`,
    )
    assert.equal(
      lockLeftIdx > createTerminalIdx,
      true,
      `${fixture.file}: lock-left-group after create-terminal-in-editor`,
    )
    assert.ok(
      sideBySideLayout,
      `${fixture.file}: missing 2-column horizontal layout`,
    )
    assert.deepEqual(
      (
        Reflect.get(sideBySideLayout, 'groups') as {
          size: number
        }[]
      ).map((group) => group.size),
      fixture.expectedSplit,
      fixture.file,
    )
    assert.ok(
      terminalInCol1Snapshot,
      `${fixture.file}: terminal must open in column 1 beside actions.ts in column 2`,
    )
  }

  // Act & Assert: window replay of prepareOutputTerminalPlace on real Cursor 3.34.8 & Devin 1.141.2 new-group-left -> create-terminal-in-editor windows, followed by RunOutputTerminal + finalizeAfterOpen + release
  const replayFixtures = [
    {
      file: 'cursor-side-by-side-terminal-chat-closed-cursor-3.34.8.jsonl',
      startWidth: 1664,
      // focusFirstEditorGroup fires one extra burst when Cursor's separate chat part is present; seq 8/10/12 are host follow-up activation reports.
      expectedUnmatched: 1,
      expectedUnreached: 3,
    },
    {
      file: 'devin-side-by-side-terminal-chat-closed-devin-1.141.2.jsonl',
      startWidth: 1398,
      // Single-part Devin matches newGroupLeft directly; seq 8/10/12 are host follow-up activation reports.
      expectedUnmatched: 0,
      expectedUnreached: 3,
    },
  ] as const
  for (const replayFixture of replayFixtures) {
    const window = hostTraceWindow(
      readHostTrace(replayFixture.file),
      'new-group-left',
      'create-terminal-in-editor',
    )
    const harness = await workspaceHarness(false, false, undefined, {
      hostOrder: window.trace,
      hostOrderDelivery: 'with-operation',
    })
    const replay = harness.hostOrder!
    try {
      harness.useHostAppName(window.trace.header.host)
      replay.bypass(true)
      await harness.reader.attach(harness.service)
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({
        orientation: 0,
        groups: [{ size: replayFixture.startWidth }],
      })
      if (window.trace.header.host === 'Cursor') {
        harness.addSeparateEditorPart()
        harness.leaveEmptyGroup(2)
      }
      // Both Cursor 3.34.8 and Devin 1.141.2 keep reporting actions.ts as activeTextEditor across newGroupLeft until the terminal opens in column 1.
      harness.keepTextEditorReportAfterNewGroup()
      harness.focusMutableDraft('actions.ts', 1)
      replay.bypass(false)
      const options = {
        dropTabLabels: ['article-source.ts', 'codebook · Repository Wiki'],
      }
      assert.deepEqual(
        replay.roleNormalizedState(options),
        roleNormalize(startSnapshot(window), options),
        `${replayFixture.file}: start state must match recorded snapshot at new-group-left`,
      )

      const placement =
        await harness.reader.presentation.prepareOutputTerminalPlace!()
      await replay.settled()
      await replay.deliverTrailing()
      const result = replay.windowResult(options)
      assert.deepEqual(
        result.fakeState,
        result.traceState,
        `${replayFixture.file}: post-newGroupLeft state must match recorded snapshot at create-terminal-in-editor`,
      )
      assert.equal(
        result.unmatchedModelBursts,
        replayFixture.expectedUnmatched,
        `${replayFixture.file}: expected unmatched model bursts`,
      )
      assert.equal(
        result.unreachedTraceBursts,
        replayFixture.expectedUnreached,
        `${replayFixture.file}: expected unreached trace bursts`,
      )

      replay.bypass(true)
      const terminal = new RunOutputTerminal({
        name: 'terminal',
        editor: harness.editor as unknown as ConstructorParameters<
          typeof RunOutputTerminal
        >[0]['editor'],
        location: { viewColumn: placement.viewColumn, preserveFocus: true },
        strictSequence: false,
      })
      await terminal.ready(new AbortController().signal)
      await placement.finalizeAfterOpen()

      assert.equal(placement.viewColumn, 1, replayFixture.file)
      assert.equal(harness.createdTerminals[0]!.openedInColumn, 1)
      assert.equal(harness.groups[0]!.locked, true)
      assert.equal(
        harness.groups[1]!.tabs.some((tab) => tab.label === 'actions.ts'),
        true,
      )
      terminal.dispose()
      await placement.release()
      assert.equal(
        harness.groups.length,
        window.trace.header.host === 'Cursor' ? 2 : 1,
        `${replayFixture.file}: empty owned terminal group must retire cleanly even after Cursor wrapper replacements`,
      )
      assert.equal(
        harness.groups[0]!.tabs.some((tab) => tab.label === 'actions.ts'),
        true,
      )
    } finally {
      await harness.close()
    }
  }
})

// Value: protects=StudyWorkspace output-terminal ownership invariants across Pass 1/2 edge cases: closing an Application pane prevents hijacking the old group (even with a learner tab inside it), expected terminal label rejects an unrelated learner terminal, Open Study Workspace during an active non-page terminal adopts Column 1 instead of inserting a third column, sole surviving empty output-terminal column unlocks on release, Cursor sole-group + empty chat group still creates a right-hand source column, and failed Restore rolls back adopted manual layout; fails_when=a closed Application group is hijacked, a learner terminal satisfies finalizeAfterOpen, Study opens a 3rd column displacing the live terminal, sole empty terminal group stays locked, Cursor mistakes its empty chat group for a source column, or failed Restore overwrites owned.layout; why_new=Pass 1 and Pass 2 review findings in studyWorkspace.ts and presentationGuards.ts; seam=none; no_claim=real VS Code multi-window drag timing
test('output-terminal reuse refuses closed Application groups, Study entry adopts an active terminal group, finalize rejects missing terminal, and failed Restore rolls back manual layout', async () => {
  // 1. Closing the Application pane prevents prepareOutputTerminalPlace from hijacking the old group, and expectedTerminalName rejects unrelated learner terminals
  const closedAppHarness = await workspaceHarness(false)
  await closedAppHarness.reader.attach(closedAppHarness.service)
  readerSeams(closedAppHarness).stopOwnTimer()
  closedAppHarness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  closedAppHarness.focusMutableDraft('actions.ts', 1)
  try {
    await closedAppHarness.reader.presentation.createViewport(
      'will-close',
      () => {},
      () => {},
      'normal',
    )
    const appTab = closedAppHarness.groups[0]!.tabs[0]
    assert.ok(appTab)
    closedAppHarness.closeTabByHand(appTab)
    // Open a learner tab in the remaining column and unlock it: prepareOutputTerminalPlace must insert a fresh Column 1 instead of reusing the closed Application group.
    closedAppHarness.focusMutableDraft('learner-kept.ts', 1)
    const countBeforeReserve = closedAppHarness.groups.length
    const commandsBeforeReserve = closedAppHarness.commands.length
    const placement =
      await closedAppHarness.reader.presentation.prepareOutputTerminalPlace!()
    assert.equal(closedAppHarness.groups.length, countBeforeReserve + 1)
    assert.equal(
      closedAppHarness.commands
        .slice(commandsBeforeReserve)
        .includes('workbench.action.newGroupLeft'),
      true,
    )
    assert.equal(
      closedAppHarness.groups[1]!.tabs.some(
        (tab) => tab.label === 'learner-kept.ts',
      ),
      true,
    )
    // Open an unrelated learner terminal inside Column 1: finalizeAfterOpen with expected run terminal name must reject it.
    const unrelated = new RunOutputTerminal({
      name: 'zsh',
      editor: closedAppHarness.editor as unknown as ConstructorParameters<
        typeof RunOutputTerminal
      >[0]['editor'],
      location: { viewColumn: placement.viewColumn, preserveFocus: true },
      strictSequence: false,
    })
    await unrelated.ready(new AbortController().signal)
    await assert.rejects(
      placement.finalizeAfterOpen(
        undefined,
        'Codebook · Script output 11111111',
      ),
      /did not open in its reserved left column/i,
    )
    // Release WHILE unrelated learner terminal (`zsh`) is still open: must NOT stall 5 s or leave column adoptable/tracked!
    await placement.release()
    assert.equal(
      Reflect.get(
        Object(
          Reflect.get(closedAppHarness.reader, 'ownedOutputTerminalGroups'),
        ),
        'size',
      ),
      0,
    )
    unrelated.dispose()
    await closedAppHarness.editor.window.tabGroups.close(
      closedAppHarness.groups[0]!,
      true,
    )
    assert.equal(closedAppHarness.groups.length, countBeforeReserve)
  } finally {
    await closedAppHarness.close()
  }

  // 2. Opening Study Workspace in Live during an active non-page output terminal adopts Column 1 without adding a 3rd column
  const adoptHarness = await workspaceHarness(false, true)
  adoptHarness.acknowledgeContext()
  await adoptHarness.reader.attach(adoptHarness.service)
  readerSeams(adoptHarness).stopOwnTimer()
  adoptHarness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  adoptHarness.focusMutableDraft('actions.ts', 1)
  try {
    adoptHarness.service.start({
      instanceId: adoptHarness.service.instanceId,
      profile: 'repository-browser',
      configuration: adoptHarness.configuration,
      key: 'adopt',
    })
    const liveRecord = [...adoptHarness.service.records.values()][0]!
    await liveRecord.preparation
    const placement =
      await adoptHarness.reader.presentation.prepareOutputTerminalPlace!()
    const terminalName = 'Codebook · Script output adopt123'
    const terminal = new RunOutputTerminal({
      name: terminalName,
      editor: adoptHarness.editor as unknown as ConstructorParameters<
        typeof RunOutputTerminal
      >[0]['editor'],
      location: { viewColumn: placement.viewColumn, preserveFocus: true },
      strictSequence: false,
    })
    await terminal.ready(new AbortController().signal)
    await placement.finalizeAfterOpen(undefined, terminalName)
    assert.equal(adoptHarness.groups.length, 2)

    // Act: trigger Study live open while script terminal owns Column 1
    await adoptHarness.reader.open()

    // Assert: Column 1 adopted (2 columns = [App+Terminal, actions.ts], not 3 columns displacing terminal to Column 2), actions.ts stayed in Column 2
    assert.equal(adoptHarness.groups.length, 2)
    assert.equal(adoptHarness.panelColumn('codebook.scopedBrowser'), 1)
    assert.equal(
      adoptHarness.groups[1]!.tabs.some((tab) => tab.label === 'actions.ts'),
      true,
    )
    // Stopping the script disposes only its terminal and keeps the adopted Application group locked
    terminal.dispose()
    await placement.release()
    assert.equal(adoptHarness.groups.length, 2)
    assert.equal(adoptHarness.groups[0]!.locked, true)
    assert.equal(adoptHarness.panelColumn('codebook.scopedBrowser'), 1)
  } finally {
    await adoptHarness.close()
  }

  // 2b. Sole surviving empty output-terminal column unlocks cleanly on release (instead of staying locked after retireOnlyMainGroupInPlace)
  const soleHarness = await workspaceHarness(false)
  await soleHarness.reader.attach(soleHarness.service)
  readerSeams(soleHarness).stopOwnTimer()
  soleHarness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  soleHarness.focusMutableDraft('actions.ts', 1)
  try {
    const placement =
      await soleHarness.reader.presentation.prepareOutputTerminalPlace!()
    const terminalName = 'Codebook · Script output sole1234'
    const terminal = new RunOutputTerminal({
      name: terminalName,
      editor: soleHarness.editor as unknown as ConstructorParameters<
        typeof RunOutputTerminal
      >[0]['editor'],
      location: { viewColumn: placement.viewColumn, preserveFocus: true },
      strictSequence: false,
    })
    await terminal.ready(new AbortController().signal)
    await placement.finalizeAfterOpen(undefined, terminalName)
    assert.equal(soleHarness.groups[0]!.locked, true)
    // Learner closes Column 2 so the output-terminal group is now the sole main editor group.
    await soleHarness.editor.window.tabGroups.close(
      soleHarness.groups[1]!,
      true,
    )
    assert.equal(soleHarness.groups.length, 1)
    terminal.dispose()
    await placement.release()
    assert.equal(soleHarness.groups.length, 1)
    assert.equal(soleHarness.groups[0]!.locked, false)
  } finally {
    await soleHarness.close()
  }

  // 2c. Cursor sole main group beside separate empty Agent chat group creates a right-hand source group via newGroupRight (does not mistake chat group at col 2 for source)
  const cursorSoleHarness = await workspaceHarness(false)
  await cursorSoleHarness.reader.attach(cursorSoleHarness.service)
  readerSeams(cursorSoleHarness).stopOwnTimer()
  cursorSoleHarness.useHostAppName('Cursor')
  cursorSoleHarness.useNativeLayout({
    orientation: 0,
    groups: [{ size: 1100 }],
  })
  cursorSoleHarness.closeEmptiedGroupAtInsertion()
  const cursorSoleChat = cursorSoleHarness.addSeparateEditorPart()
  cursorSoleHarness.groups[0]!.tabs.splice(0)
  cursorSoleHarness.groups[0]!.activeTab = undefined
  cursorSoleHarness.groups[0]!.locked = true
  await cursorSoleHarness.editor.commands.executeCommand(
    'workbench.action.unlockEditorGroup',
  )
  cursorSoleChat.focusTab()
  try {
    const placement =
      await cursorSoleHarness.reader.presentation.prepareOutputTerminalPlace!()
    const terminalName = 'Codebook · Script output csole123'
    const terminal = new RunOutputTerminal({
      name: terminalName,
      editor: cursorSoleHarness.editor as unknown as ConstructorParameters<
        typeof RunOutputTerminal
      >[0]['editor'],
      location: { viewColumn: placement.viewColumn, preserveFocus: true },
      strictSequence: false,
    })
    await terminal.ready(new AbortController().signal)
    const cmdsBeforeFinalize = cursorSoleHarness.commands.length
    await placement.finalizeAfterOpen(undefined, terminalName)
    assert.equal(
      cursorSoleHarness.commands
        .slice(cmdsBeforeFinalize)
        .includes('workbench.action.newGroupRight'),
      true,
    )
    terminal.dispose()
    await placement.release()
  } finally {
    await cursorSoleHarness.close()
  }

  // 3. Failed explicit Restore rolls back adopted manual layout immediately, keeping stored manualVertical intact
  const rollbackHarness = await recordedReaderHarness(true, true)
  try {
    await rollbackHarness.reader.close()
    rollbackHarness.useNativeLayout({
      orientation: 0,
      groups: [{ size: 1100 }],
    })
    rollbackHarness.groups.splice(1)
    rollbackHarness.activateEditorGroup(1)
    rollbackHarness.focusMutableDraft('actions.ts', 1)
    await rollbackHarness.reader.openRecording(rollbackHarness.studyId)
    await rollbackHarness.controller.settle()
    const manualVertical = {
      orientation: 1 as const,
      groups: [{ size: 420 }, { size: 420 }],
    }
    await rollbackHarness.editor.commands.executeCommand(
      'vscode.setEditorLayout',
      manualVertical,
    )
    // Adopt manual vertical layout on return-to-live + Run 2
    const state1 = rollbackHarness.reader.presentationState()
    await rollbackHarness.reader.returnToCurrent({
      presentationId: state1.presentationId,
      expectedRevision: state1.reader.contentRevision,
    })
    await rollbackHarness.reader.presentation.createViewport(
      'live-2',
      () => {},
      () => {},
      'normal',
    )
    assert.deepEqual(rollbackHarness.editorLayout(), manualVertical)

    // Introduce an extra learner group so explicit Restore's arrange() refuses
    await rollbackHarness.editor.commands.executeCommand(
      'vscode.setEditorLayout',
      {
        orientation: 0,
        groups: [{ size: 360 }, { size: 360 }, { size: 360 }],
      },
    )
    rollbackHarness.focusMutableDraft('extra.ts', 3)
    const beforeState = rollbackHarness.reader.presentationState()
    await assert.rejects(
      rollbackHarness.reader.changePresentation(
        {
          action: 'restore',
          mode: 'study-workspace',
          presentationId: beforeState.presentationId,
          expectedRevision: beforeState.presentationControlRevision,
        },
        'learner',
      ),
      /could not be confirmed/i,
    )
    // Assert immediately after refusal (without resetting layout back to manualVertical) that stored applicationGroup.layout was rolled back to manualVertical!
    assert.deepEqual(
      Reflect.get(
        Object(Reflect.get(rollbackHarness.reader, 'applicationGroup')),
        'layout',
      ),
      manualVertical,
    )
  } finally {
    await rollbackHarness.close()
  }
})

// Value: protects=Cursor non-page output-terminal placement reusing an open Application column when Cursor's separate Agent chat part holds keyboard focus while `tabGroups.activeTabGroup` still names Column 1 (Cursor N62 quirk, also after 3-col Overview -> Return leaves stale `applicationGroup.count`); fails_when=`focusTabGroupByIdentity` skips `workbench.action.focusFirstEditorGroup` because `activeTabGroup === group` or `prepareReusedOutputTerminalGroup` mistakes the chat part for a main column, causing `lockEditorGroup` to lock the chat part twice and reject with "Native focus changed before the output terminal group could be locked."; why_new=Cycle 0173 Native QA Check 3 Attempt 1 in real Cursor 3.34.8 on reduxjs/redux; seam=wraps `harness.editor.commands.executeCommand` to route active-group lock/unlock to Cursor's separate chat part while `chatPartFocused` stays true until `focusFirstEditorGroup` transfers focus to Column 1; no_claim=Devin or VS Code multi-window drag timing
test('Cursor reused output-terminal placement forces focus onto Column 1 when separate Agent chat holds keyboard focus behind activeTabGroup === Column 1', async () => {
  // Arrange: Cursor with 2 main groups (Application locked in Column 1, actions.ts in Column 2) + separate Agent chat part in Column 3, and stale applicationGroup.count === 3 after Overview -> Return.
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  const chat = harness.addSeparateEditorPart()
  harness.focusMutableDraft('actions.ts', 1)
  const originalExecuteCommand = harness.editor.commands.executeCommand
  try {
    await harness.reader.presentation.createViewport(
      'c173-n62-app',
      () => {},
      () => {},
      'normal',
    )
    assert.equal(harness.groups.length, 3)
    assert.equal(harness.groups[0]!.locked, true)
    // Simulate stale applicationGroup.count (3) left after 3-column Overview closed column 3 back to 2 main groups + 1 chat group.
    const appGroup = Reflect.get(harness.reader, 'applicationGroup') as {
      count: number
    }
    appGroup.count = 3
    // Cursor N62 state: tabGroups.activeTabGroup still names Column 1, while Cursor's workbench keyboard focus sits inside the separate Agent chat part.
    harness.activateEditorGroup(1)
    let chatPartFocused = true
    const chatGroup = harness.groups[2]!
    assert.equal(chatGroup.viewColumn, 3)
    let chatLockCount = 0
    harness.editor.commands.executeCommand = async (...args) => {
      const [command] = args
      if (command === 'workbench.action.focusFirstEditorGroup') {
        chatPartFocused = false
        return originalExecuteCommand.apply(harness.editor.commands, args)
      }
      if (
        chatPartFocused &&
        (command === 'workbench.action.unlockEditorGroup' ||
          command === 'workbench.action.lockEditorGroup')
      ) {
        // Workbench lock/unlock acts on the focused Agent chat editor part when focusFirstEditorGroup was skipped.
        const shouldLock = command === 'workbench.action.lockEditorGroup'
        if (chatGroup.locked === shouldLock) return undefined
        if (shouldLock) chatLockCount++
        chat.focusTab()
        const result = await originalExecuteCommand.apply(
          harness.editor.commands,
          args,
        )
        // Restore Cursor N62 reporting where tabGroups.activeTabGroup still names Column 1 right after lock/unlock.
        harness.activateEditorGroup(1)
        return result
      }
      return originalExecuteCommand.apply(harness.editor.commands, args)
    }

    // Act: prepare reused output-terminal column, open terminal in Column 1, finalize lock + focus return, then release.
    const placement =
      await harness.reader.presentation.prepareOutputTerminalPlace!()
    const terminalName = 'Codebook · Test output n62fix01'
    const terminal = new RunOutputTerminal({
      name: terminalName,
      editor: harness.editor as unknown as ConstructorParameters<
        typeof RunOutputTerminal
      >[0]['editor'],
      location: { viewColumn: placement.viewColumn, preserveFocus: true },
      strictSequence: false,
    })
    await terminal.ready(new AbortController().signal)
    // Simulate Cursor returning keyboard focus to the Agent chat part while activeTabGroup still names Column 1 right before finalizeAfterOpen locks Column 1.
    chatPartFocused = true
    harness.activateEditorGroup(1)
    const focusCallsBeforeFinalize = harness.commands.filter(
      (cmd) => cmd === 'workbench.action.focusFirstEditorGroup',
    ).length
    await placement.finalizeAfterOpen(undefined, terminalName)

    // Assert: Column 1 was genuinely focused before both unlock and lock; Cursor's Agent chat group was never locked.
    assert.equal(placement.viewColumn, 1)
    assert.equal(harness.groups[0]!.locked, true)
    assert.equal(Boolean(chatGroup.locked), false)
    assert.equal(chatLockCount, 0)
    assert.equal(
      harness.commands.filter(
        (cmd) => cmd === 'workbench.action.focusFirstEditorGroup',
      ).length > focusCallsBeforeFinalize,
      true,
    )

    terminal.dispose()
    await placement.release()
    assert.equal(harness.groups[0]!.locked, true)
  } finally {
    harness.editor.commands.executeCommand = originalExecuteCommand
    await harness.close()
  }
})

// Value: protects=StudyWorkspace adopting a Column 1 owned output-terminal group (both newly allocated and reused Application columns) when Cursor's separate Agent chat part holds keyboard focus (normal chat-named activeTabGroup and N62 stale Column-1 activeTabGroup), preserving Column 2 source (including preview tabs), returning keyboard focus to Agent chat, refusing ignored focusFirstEditorGroup or concurrent learner edits in Column 2, and handling a sole main output-terminal group beside Agent chat without borrowing a VS Code floating editor window (even with a trailing empty group); fails_when=readMainEditorGrid times out with UnreportedEditorFocusError during output-terminal adoption beside Cursor Agent chat, ignores reused Application-group output terminals, silently unlocks on ignored focusFirstEditorGroup, overwrites a concurrent learner edit in Column 2, mutates a learner preview tab, steals Agent chat focus, or mistakes a floating window editor for a main column; why_new=Cycle 0174 Task 1 + OCR review round (Cycle 0173 PR #437 hosted CodeRabbit Major on studyWorkspace.ts:15638); seam=holds one post-borrow vscode.getEditorLayout in the concurrent-edit subtest to simulate a learner editing Column 2 mid-measurement; no_claim=real Cursor window compositor timing
test('StudyWorkspace adopts Column 1 output-terminal group beside focused Cursor Agent chat without timing out, preserves Column 2 source, and ignores floating windows', async (t) => {
  await t.test(
    'adopts Column 1 output terminal beside Column 2 preview source with Cursor Agent chat focused',
    async () => {
      const harness = await workspaceHarness(false, true)
      harness.acknowledgeContext()
      await harness.reader.attach(harness.service)
      readerSeams(harness).stopOwnTimer()
      harness.useHostAppName('Cursor')
      harness.replaceGroupObjectsOnTabChanges()
      harness.leavePaneFocusUnreportedBesideChat()
      harness.redirectShowsBesideChatToLastActiveGroup()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harness.focusMutableDraft('actions.ts', 1)
      const chat = harness.addSeparateEditorPart()
      chat.focusTab()
      try {
        const placement =
          await harness.reader.presentation.prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Script output chat1234'
        const terminal = new RunOutputTerminal({
          name: terminalName,
          editor: harness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)

        // Preconditions: 3 groups ([Col 1 terminal, Col 2 actions.ts, Col 3 chat]), Cursor Agent chat focused, actions.ts marked preview
        assert.equal(harness.groups.length, 3)
        assert.equal(harness.groups[0]!.locked, true)
        assert.equal(chat.focused(), true)
        const sourceTab = harness.groups[1]!.activeTab
        assert.ok(sourceTab)
        sourceTab.isPreview = true

        // Act: open live viewport (adoptOutputTerminalGroupForApplication) while Cursor Agent chat holds keyboard focus
        await harness.reader.presentation.createViewport(
          'live-adopt-cursor-chat',
          () => {},
          () => {},
          'normal',
        )

        // Assert: adopted Column 1 (still 3 groups: [App+Terminal, actions.ts, chat]), actions.ts preserved in Column 2 with preview flag intact, keyboard returned to Cursor Agent chat
        assert.equal(harness.groups.length, 3)
        assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
        assert.equal(harness.groups[0]!.locked, true)
        assert.equal(
          harness.groups[1]!.tabs.some((tab) => tab.label === 'actions.ts'),
          true,
        )
        assert.equal(harness.groups[1]!.activeTab?.isPreview, true)
        assert.equal(chat.focused(), true)

        // Disposing the terminal keeps the adopted Application column locked
        terminal.dispose()
        await placement.release()
        assert.equal(harness.groups.length, 3)
        assert.equal(harness.groups[0]!.locked, true)
        assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
      } finally {
        await harness.close()
      }
    },
  )

  await t.test(
    'adopts Column 1 output terminal under Cursor N62 stale Column-1 activeTabGroup while Agent chat holds focus',
    async () => {
      const n62Harness = await workspaceHarness(false, true)
      n62Harness.acknowledgeContext()
      await n62Harness.reader.attach(n62Harness.service)
      readerSeams(n62Harness).stopOwnTimer()
      n62Harness.useHostAppName('Cursor')
      n62Harness.replaceGroupObjectsOnTabChanges()
      n62Harness.leavePaneFocusUnreportedBesideChat()
      n62Harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      n62Harness.focusMutableDraft('actions.ts', 1)
      const n62Chat = n62Harness.addSeparateEditorPart()
      n62Chat.focusTab()
      try {
        const placement =
          await n62Harness.reader.presentation.prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Test output n62adopt'
        const terminal = new RunOutputTerminal({
          name: terminalName,
          editor: n62Harness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)
        // Simulate Cursor N62: chat has keyboard focus via composer.focusComposer while tabGroups.activeTabGroup still names Column 1
        n62Harness.activateEditorGroup(1)
        await n62Harness.editor.commands.executeCommand(
          'composer.focusComposer',
        )
        assert.equal(n62Chat.focused(), true)

        // Act
        await n62Harness.reader.presentation.createViewport(
          'live-adopt-cursor-n62',
          () => {},
          () => {},
          'normal',
        )

        // Assert: adopted Column 1 without timing out, source preserved in Column 2, keyboard back in chat
        assert.equal(n62Harness.groups.length, 3)
        assert.equal(n62Harness.panelColumn('codebook.scopedBrowser'), 1)
        assert.equal(n62Harness.groups[0]!.locked, true)
        assert.equal(
          n62Harness.groups[1]!.tabs.some((tab) => tab.label === 'actions.ts'),
          true,
        )
        assert.equal(n62Chat.focused(), true)

        terminal.dispose()
        await placement.release()
      } finally {
        await n62Harness.close()
      }
    },
  )

  await t.test(
    'recognizes an owned output terminal opened inside a reused Column 1 Application group beside focused Cursor Agent chat',
    async () => {
      const reusedHarness = await workspaceHarness(false, true)
      reusedHarness.acknowledgeContext()
      await reusedHarness.reader.attach(reusedHarness.service)
      readerSeams(reusedHarness).stopOwnTimer()
      reusedHarness.useHostAppName('Cursor')
      reusedHarness.replaceGroupObjectsOnTabChanges()
      reusedHarness.leavePaneFocusUnreportedBesideChat()
      reusedHarness.useNativeLayout({
        orientation: 0,
        groups: [{ size: 1100 }],
      })
      reusedHarness.focusMutableDraft('actions.ts', 1)
      const reusedChat = reusedHarness.addSeparateEditorPart()
      reusedChat.focusTab()
      try {
        // First open live Application in Column 1 so the subsequent output terminal takes the reused Application-column path
        await reusedHarness.reader.presentation.createViewport(
          'live-initial-before-reuse',
          () => {},
          () => {},
          'normal',
        )
        assert.equal(reusedHarness.groups.length, 3)
        assert.equal(reusedHarness.panelColumn('codebook.scopedBrowser'), 1)
        assert.equal(reusedChat.focused(), true)

        const placement =
          await reusedHarness.reader.presentation.prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Script output reuse123'
        const terminal = new RunOutputTerminal({
          name: terminalName,
          editor: reusedHarness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)
        // Column 1 now has our owned output terminal tab in front of the Application webview while Agent chat holds focus
        reusedChat.focusTab()
        assert.equal(reusedHarness.groups.length, 3)
        assert.equal(reusedHarness.groups[0]!.activeTab?.label, terminalName)

        // Act: subsequent live viewport call measures the main grid through Column 2 source without timing out
        await reusedHarness.reader.presentation.createViewport(
          'live-reuse-with-terminal-in-front',
          () => {},
          () => {},
          'normal',
        )

        // Assert: Column 1 stays reused and locked, Column 2 keeps actions.ts, keyboard returns to Agent chat
        assert.equal(reusedHarness.groups.length, 3)
        assert.equal(reusedHarness.panelColumn('codebook.scopedBrowser'), 1)
        assert.equal(reusedHarness.groups[0]!.locked, true)
        assert.equal(
          reusedHarness.groups[1]!.tabs.some(
            (tab) => tab.label === 'actions.ts',
          ),
          true,
        )
        assert.equal(reusedChat.focused(), true)

        terminal.dispose()
        await placement.release()
      } finally {
        await reusedHarness.close()
      }
    },
  )

  await t.test(
    'refuses adoption when Cursor ignores focusFirstEditorGroup beside Agent chat and leaves Column 1 locked',
    async () => {
      const ignoredHarness = await workspaceHarness(false, true)
      ignoredHarness.acknowledgeContext()
      await ignoredHarness.reader.attach(ignoredHarness.service)
      readerSeams(ignoredHarness).stopOwnTimer()
      ignoredHarness.useHostAppName('Cursor')
      ignoredHarness.leavePaneFocusUnreportedBesideChat()
      ignoredHarness.useNativeLayout({
        orientation: 0,
        groups: [{ size: 1100 }],
      })
      ignoredHarness.focusMutableDraft('actions.ts', 1)
      const ignoredChat = ignoredHarness.addSeparateEditorPart()
      ignoredChat.focusTab()
      const originalExecuteCommand =
        ignoredHarness.editor.commands.executeCommand
      let terminal: RunOutputTerminal | undefined
      try {
        const placement =
          await ignoredHarness.reader.presentation.prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Script output ign00001'
        terminal = new RunOutputTerminal({
          name: terminalName,
          editor: ignoredHarness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)
        ignoredChat.focusTab()

        // Simulate Cursor ignoring focusFirstEditorGroup while unlocking Column 1 for adoption: unlockEditorGroup then hits the unlocked Agent chat group and produces no lock-change report
        ignoredHarness.editor.commands.executeCommand = async (...args) => {
          if (args[0] === 'workbench.action.focusFirstEditorGroup')
            return undefined
          return originalExecuteCommand.apply(
            ignoredHarness.editor.commands,
            args,
          )
        }

        // Act + Assert: assertStaleChatUnlockReported refuses instead of assuming Column 1 unlocked
        await assert.rejects(
          async () =>
            await ignoredHarness.reader.presentation.createViewport(
              'live-adopt-ignored-focus',
              () => {},
              () => {},
              'normal',
            ),
          /Native focus changed before the reused Application group could be unlocked/,
        )
        assert.equal(ignoredHarness.groups.length, 3)
        assert.equal(ignoredHarness.groups[0]!.locked, true)
        assert.equal(Boolean(ignoredHarness.groups[2]!.locked), false)

        ignoredHarness.editor.commands.executeCommand = originalExecuteCommand
        terminal.dispose()
        await placement.release()
      } finally {
        ignoredHarness.editor.commands.executeCommand = originalExecuteCommand
        terminal?.dispose()
        await ignoredHarness.close()
      }
    },
  )

  await t.test(
    'rejects adoption and preserves learner focus when the learner edits Column 2 during post-borrow grid measurement',
    async () => {
      const editHarness = await workspaceHarness(false, true)
      editHarness.acknowledgeContext()
      await editHarness.reader.attach(editHarness.service)
      readerSeams(editHarness).stopOwnTimer()
      editHarness.useHostAppName('Cursor')
      editHarness.leavePaneFocusUnreportedBesideChat()
      editHarness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      editHarness.focusMutableDraft('actions.ts', 1)
      const editChat = editHarness.addSeparateEditorPart()
      editChat.focusTab()
      const originalExecuteCommand = editHarness.editor.commands.executeCommand
      let terminal: RunOutputTerminal | undefined
      try {
        const placement =
          await editHarness.reader.presentation.prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Script output edit0001'
        terminal = new RunOutputTerminal({
          name: terminalName,
          editor: editHarness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)
        editChat.focusTab()

        // Mutate Column 2's active text editor document version right as readMainEditorGrid reads its post-borrow layout
        let layoutReadCount = 0
        editHarness.editor.commands.executeCommand = async (...args) => {
          if (args[0] === 'vscode.getEditorLayout') {
            layoutReadCount += 1
            if (layoutReadCount === 2) {
              const active = editHarness.editor.window.activeTextEditor as
                { document: { version: number } } | undefined
              if (active) active.document.version += 1
            }
          }
          return originalExecuteCommand.apply(editHarness.editor.commands, args)
        }

        // Act + Assert: concurrent learner edit in Column 2 aborts adoption and yields focus to Column 2 instead of returning to chat
        await assert.rejects(
          async () =>
            await editHarness.reader.presentation.createViewport(
              'live-adopt-concurrent-edit',
              () => {},
              () => {},
              'normal',
            ),
          /content or selection changed during scope measurement/,
        )
        assert.equal(editHarness.groups.length, 3)
        assert.equal(editHarness.groups[0]!.locked, true)
        assert.equal(
          editHarness.panelColumn('codebook.scopedBrowser'),
          undefined,
        )
        assert.equal(editChat.focused(), false)

        editHarness.editor.commands.executeCommand = originalExecuteCommand
        terminal.dispose()
        await placement.release()
      } finally {
        editHarness.editor.commands.executeCommand = originalExecuteCommand
        terminal?.dispose()
        await editHarness.close()
      }
    },
  )

  await t.test(
    'adopts sole main Column-1 output terminal beside focused Cursor Agent chat',
    async () => {
      const soleChatHarness = await workspaceHarness(false, true)
      soleChatHarness.acknowledgeContext()
      await soleChatHarness.reader.attach(soleChatHarness.service)
      readerSeams(soleChatHarness).stopOwnTimer()
      soleChatHarness.useHostAppName('Cursor')
      soleChatHarness.leavePaneFocusUnreportedBesideChat()
      soleChatHarness.useNativeLayout({
        orientation: 0,
        groups: [{ size: 1100 }],
      })
      soleChatHarness.focusMutableDraft('actions.ts', 1)
      const soleChat = soleChatHarness.addSeparateEditorPart()
      soleChat.focusTab()
      try {
        const placement =
          await soleChatHarness.reader.presentation
            .prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Script output solechat'
        const terminal = new RunOutputTerminal({
          name: terminalName,
          editor: soleChatHarness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)
        // Close Column 2 so main editor has only Column 1 (owned terminal) beside Column 2 (Agent chat)
        await soleChatHarness.editor.window.tabGroups.close(
          soleChatHarness.groups[1]!,
          true,
        )
        soleChat.focusTab()
        assert.equal(soleChatHarness.groups.length, 2)

        // Act: adopt sole Column 1 output-terminal group beside focused Agent chat
        await soleChatHarness.reader.presentation.createViewport(
          'live-adopt-sole-chat',
          () => {},
          () => {},
          'normal',
        )

        // Assert: Column 1 adopted and right-hand stop-file destination created in Column 2 beside chat in Column 3
        assert.equal(soleChatHarness.panelColumn('codebook.scopedBrowser'), 1)
        assert.equal(soleChatHarness.groups[0]!.locked, true)
        assert.equal(soleChatHarness.groups.length, 3)
        assert.equal(soleChat.focused(), true)

        terminal.dispose()
        await placement.release()
      } finally {
        await soleChatHarness.close()
      }
    },
  )

  await t.test(
    'does not borrow a VS Code floating editor window beside a sole main Column-1 output terminal',
    async () => {
      const floatingHarness = await workspaceHarness(false)
      await floatingHarness.reader.attach(floatingHarness.service)
      readerSeams(floatingHarness).stopOwnTimer()
      floatingHarness.useNativeLayout({
        orientation: 0,
        groups: [{ size: 1100 }],
      })
      floatingHarness.focusMutableDraft('actions.ts', 1)
      try {
        const placement =
          await floatingHarness.reader.presentation
            .prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Script output float123'
        const terminal = new RunOutputTerminal({
          name: terminalName,
          editor: floatingHarness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)
        // Close Column 2 so main window has only Column 1 (owned terminal), then open a 2-group VS Code floating window
        await floatingHarness.editor.window.tabGroups.close(
          floatingHarness.groups[1]!,
          true,
        )
        const floating = floatingHarness.addFloatingEditorWindow([
          'notes.ts',
          'readme.md',
        ])
        floating.focus(0)
        // Main window view click names Column 1 (no activeTextEditor) beside a 2-group floating window: adoption succeeds on the 1-group main window without touching notes.ts or readme.md
        floating.clickMainWindowView()
        const showsBefore = floatingHarness.textDocumentShows().length
        await floatingHarness.reader.presentation.createViewport(
          'live-adopt-beside-floating',
          () => {},
          () => {},
          'normal',
        )
        assert.equal(floatingHarness.panelColumn('codebook.scopedBrowser'), 1)
        assert.equal(
          floatingHarness
            .textDocumentShows()
            .slice(showsBefore)
            .some(
              (show) => show.name === 'notes.ts' || show.name === 'readme.md',
            ),
          false,
        )

        terminal.dispose()
        await placement.release()
      } finally {
        await floatingHarness.close()
      }
    },
  )

  await t.test(
    'does not mistake a trailing empty VS Code floating group for a chat part or borrow notes.ts from the floating window',
    async () => {
      const emptyFloatHarness = await workspaceHarness(false)
      await emptyFloatHarness.reader.attach(emptyFloatHarness.service)
      readerSeams(emptyFloatHarness).stopOwnTimer()
      emptyFloatHarness.useNativeLayout({
        orientation: 0,
        groups: [{ size: 1100 }],
      })
      emptyFloatHarness.focusMutableDraft('actions.ts', 1)
      const originalExecuteCommand =
        emptyFloatHarness.editor.commands.executeCommand
      let terminal: RunOutputTerminal | undefined
      try {
        const placement =
          await emptyFloatHarness.reader.presentation
            .prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Script output float456'
        terminal = new RunOutputTerminal({
          name: terminalName,
          editor: emptyFloatHarness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)
        await emptyFloatHarness.editor.window.tabGroups.close(
          emptyFloatHarness.groups[1]!,
          true,
        )
        const floating = emptyFloatHarness.addFloatingEditorWindow([
          'notes.ts',
          'readme.md',
        ])
        // Empty Column 3 in the floating window so it holds no editor tabs; in plain VS Code (no TabInputChat) it must NOT be treated as a separate chat part
        emptyFloatHarness.groups[2]!.tabs.length = 0
        emptyFloatHarness.groups[2]!.activeTab = undefined
        floating.focus(0)
        floating.clickMainWindowView()
        const showsBefore = emptyFloatHarness.textDocumentShows().length
        const abort = new AbortController()
        let fellThroughToFirstGroupFocus = false
        emptyFloatHarness.editor.commands.executeCommand = async (...args) => {
          if (args[0] === 'workbench.action.focusFirstEditorGroup') {
            fellThroughToFirstGroupFocus = true
            abort.abort()
          }
          return originalExecuteCommand.apply(
            emptyFloatHarness.editor.commands,
            args,
          )
        }
        await assert.rejects(
          async () =>
            await emptyFloatHarness.reader.presentation.createViewport(
              'live-adopt-empty-floating',
              () => {},
              () => {},
              'normal',
              abort.signal,
            ),
        )
        assert.equal(fellThroughToFirstGroupFocus, true)
        assert.equal(
          emptyFloatHarness
            .textDocumentShows()
            .slice(showsBefore)
            .some(
              (show) => show.name === 'notes.ts' || show.name === 'readme.md',
            ),
          false,
        )

        emptyFloatHarness.editor.commands.executeCommand =
          originalExecuteCommand
        terminal.dispose()
        await placement.release()
      } finally {
        emptyFloatHarness.editor.commands.executeCommand =
          originalExecuteCommand
        terminal?.dispose()
        await emptyFloatHarness.close()
      }
    },
  )
})

// Value: protects=deferred StudyWorkspace output-terminal placement.release() queued behind a blocked layout operation, re-verifying ownership inside withRetirementQueue so empty still-owned columns retire cleanly (even across StudyWorkspace.close()), Study-adopted columns stay locked, and columns where the learner opened their own file stay open and unlocked; fails_when=deferred retirement drops cleanup of an empty owned column (including during StudyWorkspace.close()), closes a column adopted by Study, or closes/leaves locked a column holding a learner tab after withLayout unblocks; why_new=Cycle 0174 Task 2 + OCR review round (Cycle 0173 PR #437 hosted CodeRabbit Major on openRunOutputTerminal.ts:87); seam=holds one pending layout command (`vscode.getEditorLayout`) to block `StudyWorkspace.withLayout` deterministically while `placement.release()` queues behind it; no_claim=real VS Code extension host IPC scheduling
test('deferred output-terminal placement.release() queued behind a blocked layout op retires empty owned columns and preserves adopted or learner-held columns once unblocked', async (t) => {
  await t.test(
    'retires an empty still-owned Column 1 once the blocking layout op unblocks',
    async () => {
      const harness = await workspaceHarness(false)
      await harness.reader.attach(harness.service)
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harness.focusMutableDraft('actions.ts', 1)
      const originalExecuteCommand = harness.editor.commands.executeCommand
      let releaseLayoutRead: (() => void) | undefined
      const blockerAbort = new AbortController()
      let terminal: RunOutputTerminal | undefined
      let blockingReserve: Promise<unknown> | undefined
      let backgroundRelease: Promise<void> | undefined
      try {
        const placement =
          await harness.reader.presentation.prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Server output defer001'
        terminal = new RunOutputTerminal({
          name: terminalName,
          editor: harness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)
        assert.equal(harness.groups.length, 2)

        // Hold StudyWorkspace.withLayout busy via a second aborted prepareOutputTerminalPlace blocked on getEditorLayout
        let layoutHeld = false
        const layoutEntered = new Promise<void>((resolve) => {
          harness.editor.commands.executeCommand = async (...args) => {
            if (!layoutHeld && args[0] === 'vscode.getEditorLayout') {
              layoutHeld = true
              resolve()
              await new Promise<void>((done) => {
                releaseLayoutRead = done
              })
            }
            return originalExecuteCommand.apply(harness.editor.commands, args)
          }
        })
        blockingReserve = harness.reader.presentation
          .prepareOutputTerminalPlace!(blockerAbort.signal).catch(
          () => undefined,
        )
        await layoutEntered

        // Dispose terminal and start background placement.release() while withLayout is blocked
        terminal.dispose()
        assert.equal(harness.groups[0]!.tabs.length, 0)
        let releaseDone = false
        backgroundRelease = placement.release().then(() => {
          releaseDone = true
        })
        await Promise.resolve()
        assert.equal(releaseDone, false)
        assert.equal(harness.groups.length, 2)

        // Unblock and abort the blocking layout op: deferred retirement enters withRetirementQueue, re-verifies ownership, and retires empty Column 1 cleanly
        harness.editor.commands.executeCommand = originalExecuteCommand
        blockerAbort.abort()
        releaseLayoutRead?.()
        releaseLayoutRead = undefined
        await Promise.all([blockingReserve, backgroundRelease])
        assert.equal(releaseDone, true)
        assert.equal(harness.groups.length, 1)
        assert.equal(
          harness.groups[0]!.tabs.some((tab) => tab.label === 'actions.ts'),
          true,
        )
      } finally {
        harness.editor.commands.executeCommand = originalExecuteCommand
        blockerAbort.abort()
        releaseLayoutRead?.()
        terminal?.dispose()
        await Promise.allSettled([blockingReserve, backgroundRelease])
        await harness.close()
      }
    },
  )

  await t.test(
    'preserves Column 1 when Study adopts it while deferred release waits behind withLayout',
    async () => {
      const harness = await workspaceHarness(false, true)
      harness.acknowledgeContext()
      await harness.reader.attach(harness.service)
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harness.focusMutableDraft('actions.ts', 1)
      const originalExecuteCommand = harness.editor.commands.executeCommand
      let releaseLayoutRead: (() => void) | undefined
      let terminal: RunOutputTerminal | undefined
      let adoptingViewport: Promise<unknown> | undefined
      let backgroundRelease: Promise<void> | undefined
      try {
        const placement =
          await harness.reader.presentation.prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Server output defer002'
        terminal = new RunOutputTerminal({
          name: terminalName,
          editor: harness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)

        // Hold createViewport (which adopts Column 1) inside withLayout at its first getEditorLayout
        let layoutHeld = false
        const layoutEntered = new Promise<void>((resolve) => {
          harness.editor.commands.executeCommand = async (...args) => {
            if (!layoutHeld && args[0] === 'vscode.getEditorLayout') {
              layoutHeld = true
              resolve()
              await new Promise<void>((done) => {
                releaseLayoutRead = done
              })
            }
            return originalExecuteCommand.apply(harness.editor.commands, args)
          }
        })
        adoptingViewport = Promise.resolve(
          harness.reader.presentation.createViewport(
            'live-adopt-while-releasing',
            () => {},
            () => {},
            'normal',
          ),
        )
        await layoutEntered

        // While Study adoption holds withLayout, server stops: terminal disposes and placement.release() queues behind adoption
        terminal.dispose()
        assert.equal(harness.groups[0]!.tabs.length, 0)
        let releaseDone = false
        backgroundRelease = placement.release().then(() => {
          releaseDone = true
        })
        await Promise.resolve()
        assert.equal(releaseDone, false)

        // Unblock adoption: Study claims Column 1 as applicationGroup, then deferred release re-verifies ownership and leaves Application locked in Column 1
        harness.editor.commands.executeCommand = originalExecuteCommand
        releaseLayoutRead?.()
        releaseLayoutRead = undefined
        await Promise.all([adoptingViewport, backgroundRelease])
        assert.equal(releaseDone, true)
        assert.equal(harness.groups.length, 2)
        assert.equal(harness.groups[0]!.locked, true)
        assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
        assert.equal(
          harness.groups[1]!.tabs.some((tab) => tab.label === 'actions.ts'),
          true,
        )
      } finally {
        harness.editor.commands.executeCommand = originalExecuteCommand
        releaseLayoutRead?.()
        terminal?.dispose()
        await Promise.allSettled([adoptingViewport, backgroundRelease])
        await harness.close()
      }
    },
  )

  await t.test(
    'preserves and unlocks Column 1 when the learner opens a file there while deferred release waits behind withLayout',
    async () => {
      const harness = await workspaceHarness(false)
      await harness.reader.attach(harness.service)
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harness.focusMutableDraft('actions.ts', 1)
      const originalExecuteCommand = harness.editor.commands.executeCommand
      let releaseLayoutRead: (() => void) | undefined
      const blockerAbort = new AbortController()
      let terminal: RunOutputTerminal | undefined
      let blockingReserve: Promise<unknown> | undefined
      let backgroundRelease: Promise<void> | undefined
      try {
        const placement =
          await harness.reader.presentation.prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Server output defer003'
        terminal = new RunOutputTerminal({
          name: terminalName,
          editor: harness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)
        assert.equal(harness.groups.length, 2)
        assert.equal(harness.groups[0]!.locked, true)

        let layoutHeld = false
        const layoutEntered = new Promise<void>((resolve) => {
          harness.editor.commands.executeCommand = async (...args) => {
            if (!layoutHeld && args[0] === 'vscode.getEditorLayout') {
              layoutHeld = true
              resolve()
              await new Promise<void>((done) => {
                releaseLayoutRead = done
              })
            }
            return originalExecuteCommand.apply(harness.editor.commands, args)
          }
        })
        blockingReserve = harness.reader.presentation
          .prepareOutputTerminalPlace!(blockerAbort.signal).catch(
          () => undefined,
        )
        await layoutEntered

        // Dispose terminal, queue deferred release, and simulate the learner opening notes.ts inside Column 1 before withLayout unblocks
        terminal.dispose()
        assert.equal(harness.groups[0]!.tabs.length, 0)
        backgroundRelease = placement.release()
        await Promise.resolve()
        harness.focusMutableDraft('notes.ts', 1)
        assert.equal(
          harness.groups[0]!.tabs.some((tab) => tab.label === 'notes.ts'),
          true,
        )

        harness.editor.commands.executeCommand = originalExecuteCommand
        blockerAbort.abort()
        releaseLayoutRead?.()
        releaseLayoutRead = undefined
        await Promise.all([blockingReserve, backgroundRelease])

        // Assert: Column 1 stays open with the learner's notes.ts tab and is unlocked
        assert.equal(harness.groups.length, 2)
        assert.equal(
          harness.groups[0]!.tabs.some((tab) => tab.label === 'notes.ts'),
          true,
        )
        assert.equal(harness.groups[0]!.locked, false)
      } finally {
        harness.editor.commands.executeCommand = originalExecuteCommand
        blockerAbort.abort()
        releaseLayoutRead?.()
        terminal?.dispose()
        await Promise.allSettled([blockingReserve, backgroundRelease])
        await harness.close()
      }
    },
  )

  await t.test(
    'still retires an empty owned Column 1 when StudyWorkspace.close() runs while deferred release is queued',
    async () => {
      const harness = await workspaceHarness(false)
      await harness.reader.attach(harness.service)
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harness.focusMutableDraft('actions.ts', 1)
      const originalExecuteCommand = harness.editor.commands.executeCommand
      let releaseLayoutRead: (() => void) | undefined
      const blockerAbort = new AbortController()
      let terminal: RunOutputTerminal | undefined
      let blockingReserve: Promise<unknown> | undefined
      let backgroundRelease: Promise<void> | undefined
      let closePromise: Promise<unknown> | undefined
      try {
        const placement =
          await harness.reader.presentation.prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Server output defer004'
        terminal = new RunOutputTerminal({
          name: terminalName,
          editor: harness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)
        assert.equal(harness.groups.length, 2)

        let layoutHeld = false
        const layoutEntered = new Promise<void>((resolve) => {
          harness.editor.commands.executeCommand = async (...args) => {
            if (!layoutHeld && args[0] === 'vscode.getEditorLayout') {
              layoutHeld = true
              resolve()
              await new Promise<void>((done) => {
                releaseLayoutRead = done
              })
            }
            return originalExecuteCommand.apply(harness.editor.commands, args)
          }
        })
        blockingReserve = harness.reader.presentation
          .prepareOutputTerminalPlace!(blockerAbort.signal).catch(
          () => undefined,
        )
        await layoutEntered

        // Queue deferred release, then invoke StudyWorkspace.close() while the blocking layout read still holds arranging
        terminal.dispose()
        assert.equal(harness.groups[0]!.tabs.length, 0)
        backgroundRelease = placement.release()
        await Promise.resolve()
        closePromise = harness.reader.close()

        // Unblock the layout read: withRetirementQueue ignores StudyWorkspace.close()'s lifetime bump and retires empty Column 1 cleanly instead of stranding it locked
        harness.editor.commands.executeCommand = originalExecuteCommand
        blockerAbort.abort()
        releaseLayoutRead?.()
        releaseLayoutRead = undefined
        await Promise.all([blockingReserve, backgroundRelease, closePromise])

        assert.equal(harness.groups.length, 1)
        assert.equal(
          harness.groups[0]!.tabs.some((tab) => tab.label === 'actions.ts'),
          true,
        )
      } finally {
        harness.editor.commands.executeCommand = originalExecuteCommand
        blockerAbort.abort()
        releaseLayoutRead?.()
        terminal?.dispose()
        await Promise.allSettled([
          blockingReserve,
          backgroundRelease,
          closePromise,
        ])
        await harness.close()
      }
    },
  )

  await t.test(
    'StudyWorkspace.close() unlocks a sole surviving empty locked output-terminal column instead of stranding it locked',
    async () => {
      const harness = await workspaceHarness(false)
      await harness.reader.attach(harness.service)
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harness.focusMutableDraft('actions.ts', 1)
      let terminal: RunOutputTerminal | undefined
      try {
        const placement =
          await harness.reader.presentation.prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Server output sole0001'
        terminal = new RunOutputTerminal({
          name: terminalName,
          editor: harness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)
        // Close Column 2 so Column 1 (locked owned terminal) is the sole surviving main editor group, then dispose terminal before calling StudyWorkspace.close()
        await harness.editor.window.tabGroups.close(harness.groups[1]!, true)
        assert.equal(harness.groups.length, 1)
        assert.equal(harness.groups[0]!.locked, true)
        terminal.dispose()
        assert.equal(harness.groups[0]!.tabs.length, 0)

        // Act: StudyWorkspace.close() runs before placement.release()
        await harness.reader.close()

        // Assert: sole surviving Column 1 was unlocked before its identity rotated
        assert.equal(harness.groups.length, 1)
        assert.equal(harness.groups[0]!.locked, false)

        await placement.release()
        assert.equal(harness.groups[0]!.locked, false)
      } finally {
        terminal?.dispose()
        await harness.close()
      }
    },
  )

  await t.test(
    'aborted prepareOutputTerminalPlace() wakes immediately while StudyWorkspace.withLayout is blocked',
    async () => {
      const harness = await workspaceHarness(false)
      await harness.reader.attach(harness.service)
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harness.focusMutableDraft('actions.ts', 1)
      const originalExecuteCommand = harness.editor.commands.executeCommand
      let releaseLayoutRead: (() => void) | undefined
      const blockerAbort = new AbortController()
      let blockingReserve: Promise<unknown> | undefined
      try {
        let layoutHeld = false
        const layoutEntered = new Promise<void>((resolve) => {
          harness.editor.commands.executeCommand = async (...args) => {
            if (!layoutHeld && args[0] === 'vscode.getEditorLayout') {
              layoutHeld = true
              resolve()
              await new Promise<void>((done) => {
                releaseLayoutRead = done
              })
            }
            return originalExecuteCommand.apply(harness.editor.commands, args)
          }
        })
        blockingReserve = harness.reader.presentation
          .prepareOutputTerminalPlace!(blockerAbort.signal).catch(
          () => undefined,
        )
        await layoutEntered

        // Queue a second prepareOutputTerminalPlace behind the wedged layout command, then abort it: it must reject immediately while the blocker stays held
        const queuedAbort = new AbortController()
        const queuedReserve = harness.reader.presentation
          .prepareOutputTerminalPlace!(queuedAbort.signal)
        await Promise.resolve()
        queuedAbort.abort(new Error('stop requested while queued'))
        await assert.rejects(queuedReserve, /stop requested while queued/)
        assert.ok(releaseLayoutRead)

        // Now release the blocker cleanly
        harness.editor.commands.executeCommand = originalExecuteCommand
        blockerAbort.abort()
        releaseLayoutRead?.()
        releaseLayoutRead = undefined
        await blockingReserve
      } finally {
        harness.editor.commands.executeCommand = originalExecuteCommand
        blockerAbort.abort()
        releaseLayoutRead?.()
        await Promise.allSettled([blockingReserve])
        await harness.close()
      }
    },
  )

  await t.test(
    'overlapping reused-Application reservation skips deferred re-lock from an earlier run while Run 2 holds Column 1 unlocked, and does not borrow a Cursor floating window beside Agent chat',
    async () => {
      const harness = await workspaceHarness(false, true)
      harness.acknowledgeContext()
      await harness.reader.attach(harness.service)
      readerSeams(harness).stopOwnTimer()
      harness.useHostAppName('Cursor')
      harness.replaceGroupObjectsOnTabChanges()
      harness.leavePaneFocusUnreportedBesideChat()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harness.focusMutableDraft('actions.ts', 1)
      const chat = harness.addSeparateEditorPart()
      chat.focusTab()
      let terminal2: RunOutputTerminal | undefined
      try {
        // Open Application in Column 1 (locked), then reserve Run 1 (unlocks Column 1) while window loses focus before release()
        await harness.reader.presentation.createViewport(
          'live-overlap-base',
          () => {},
          () => {},
          'normal',
        )
        assert.equal(harness.groups[0]!.locked, true)

        const placement1 =
          await harness.reader.presentation.prepareOutputTerminalPlace!()
        assert.equal(harness.groups[0]!.locked, false)

        // Run 2 reserves the same already-unlocked Application group while Cursor Agent chat holds focus (verifying unlockedReusedApplicationGroups allows Run 2 without stale-unlock failure)
        chat.focusTab()
        const placement2 =
          await harness.reader.presentation.prepareOutputTerminalPlace!()
        assert.equal(harness.groups[0]!.locked, false)

        // Run 1 releases while Run 2 still holds Column 1 unlocked (both unfocused and refocused): hasOtherReusedTerminalUnlock must skip re-locking Column 1 and schedule no stale focus-return re-lock
        harness.changeWindowFocus(false)
        await placement1.release()
        assert.equal(harness.groups[0]!.locked, false)
        harness.changeWindowFocus(true)
        await Promise.resolve()
        assert.equal(harness.groups[0]!.locked, false)

        const terminalName2 = 'Codebook · Script output run20001'
        terminal2 = new RunOutputTerminal({
          name: terminalName2,
          editor: harness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement2.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal2.ready(new AbortController().signal)
        await placement2.finalizeAfterOpen(undefined, terminalName2)
        assert.equal(harness.groups[0]!.locked, true)
        assert.equal(chat.focused(), true)

        // Opening an unrelated floating editor window must NOT break existing captured-source grid measurement either
        harness.addFloatingEditorWindow(['notes.ts'])
        chat.focusTab()
        await harness.reader.presentation.createViewport(
          'live-beside-unrelated-floating',
          () => {},
          () => {},
          'normal',
        )
        assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)

        terminal2.dispose()
        await placement2.release()
      } finally {
        terminal2?.dispose()
        await harness.close()
      }
    },
  )

  await t.test(
    'does not borrow a floating window with notes.ts + Chat beside a sole main Column-1 output terminal',
    async () => {
      const floatChatHarness = await workspaceHarness(false)
      await floatChatHarness.reader.attach(floatChatHarness.service)
      readerSeams(floatChatHarness).stopOwnTimer()
      floatChatHarness.useNativeLayout({
        orientation: 0,
        groups: [{ size: 1100 }],
      })
      floatChatHarness.focusMutableDraft('actions.ts', 1)
      const originalExecuteCommand =
        floatChatHarness.editor.commands.executeCommand
      let terminal: RunOutputTerminal | undefined
      try {
        const placement =
          await floatChatHarness.reader.presentation
            .prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Script output fltchat1'
        terminal = new RunOutputTerminal({
          name: terminalName,
          editor: floatChatHarness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)
        // Close Column 2 so main window has only Column 1 (owned terminal), then open a floating window with notes.ts (Col 2) and a separate Chat tab (Col 3)
        await floatChatHarness.editor.window.tabGroups.close(
          floatChatHarness.groups[1]!,
          true,
        )
        floatChatHarness.addFloatingEditorWindow(['notes.ts'])
        const chatPart = floatChatHarness.addSeparateEditorPart()
        chatPart.focusTab()
        const showsBefore = floatChatHarness.textDocumentShows().length
        const abort = new AbortController()
        let fellThroughToFirstGroupFocus = false
        floatChatHarness.editor.commands.executeCommand = async (...args) => {
          if (args[0] === 'workbench.action.focusFirstEditorGroup') {
            fellThroughToFirstGroupFocus = true
            abort.abort()
          }
          return originalExecuteCommand.apply(
            floatChatHarness.editor.commands,
            args,
          )
        }
        await assert.rejects(
          async () =>
            await floatChatHarness.reader.presentation.createViewport(
              'live-adopt-floating-with-chat',
              () => {},
              () => {},
              'normal',
              abort.signal,
            ),
        )
        assert.equal(fellThroughToFirstGroupFocus, true)
        assert.equal(
          floatChatHarness
            .textDocumentShows()
            .slice(showsBefore)
            .some((show) => show.name === 'notes.ts'),
          false,
        )

        floatChatHarness.editor.commands.executeCommand = originalExecuteCommand
        terminal.dispose()
        await placement.release()
      } finally {
        floatChatHarness.editor.commands.executeCommand = originalExecuteCommand
        terminal?.dispose()
        await floatChatHarness.close()
      }
    },
  )

  await t.test(
    'StudyWorkspace.dispose() still retires empty created groups and unlocks a sole surviving locked output-terminal column',
    async () => {
      // Arrange: sole main column locked by an output terminal with workbench.editor.closeEmptyGroups disabled
      const harness = await workspaceHarness(false)
      await harness.reader.attach(harness.service)
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harness.focusMutableDraft('actions.ts', 1)
      let terminal: RunOutputTerminal | undefined
      try {
        const placement =
          await harness.reader.presentation.prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Script output disp0001'
        terminal = new RunOutputTerminal({
          name: terminalName,
          editor: harness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await terminal.ready(new AbortController().signal)
        await placement.finalizeAfterOpen(undefined, terminalName)
        await harness.editor.window.tabGroups.close(harness.groups[1]!, true)
        assert.equal(harness.groups.length, 1)
        assert.equal(harness.groups[0]!.locked, true)
        terminal.dispose()

        // Act: start placement.release() while dispose() sets disposed = true before close() drains; interrupted queued retirement must preserve tracking so dispose()'s close-time pass still unlocks Column 1
        const queuedRelease = placement.release()
        await harness.reader.dispose()
        await queuedRelease

        // Assert: sole empty column was unlocked cleanly instead of orphaned by finishOwnedOutputTerminalRetirement catch
        assert.equal(harness.groups[0]!.locked, false)
      } finally {
        terminal?.dispose()
        await harness.close()
      }
    },
  )

  await t.test(
    'in Cursor, does not borrow an untracked floating window even after stale reused applicationGroup.count, and keeps empty Column-2 identity across stop-file wrapper replacement',
    async () => {
      // Arrange (Case A): Cursor with 2 main columns, open Application (records count = 2), close main Col 2, add floating notes.ts in Col 2 + Agent chat in Col 3
      const floatHarness = await workspaceHarness(false, true)
      floatHarness.acknowledgeContext()
      await floatHarness.reader.attach(floatHarness.service)
      readerSeams(floatHarness).stopOwnTimer()
      floatHarness.useHostAppName('Cursor')
      floatHarness.replaceGroupObjectsOnTabChanges()
      floatHarness.leavePaneFocusUnreportedBesideChat()
      floatHarness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      floatHarness.focusMutableDraft('actions.ts', 1)
      const chatA = floatHarness.addSeparateEditorPart()
      chatA.focusTab()
      const origCmdA = floatHarness.editor.commands.executeCommand
      let termA: RunOutputTerminal | undefined
      try {
        await floatHarness.reader.presentation.createViewport(
          'live-stale-count-base',
          () => {},
          () => {},
          'normal',
        )
        // Close main Column 2 so main window now has 1 group, then open floating notes.ts before Agent chat
        await floatHarness.editor.window.tabGroups.close(
          floatHarness.groups[1]!,
          true,
        )
        const placementA =
          await floatHarness.reader.presentation.prepareOutputTerminalPlace!()
        const nameA = 'Codebook · Script output stale001'
        termA = new RunOutputTerminal({
          name: nameA,
          editor: floatHarness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placementA.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await termA.ready(new AbortController().signal)
        await placementA.finalizeAfterOpen(undefined, nameA)
        // Close Application and Column 2 stop destination if created, leaving only Col 1 owned terminal + floating notes.ts + Agent chat
        while (floatHarness.groups.length > 2) {
          await floatHarness.editor.window.tabGroups.close(
            floatHarness.groups[1]!,
            true,
          )
        }
        floatHarness.addFloatingEditorWindow(['notes.ts'])
        // Move floating window column ahead of Agent chat column so notes.ts sits between Col 1 and Chat
        const chatGroup = floatHarness.groups.find((group) =>
          group.tabs.some((tab) => tab.label.includes('Agent')),
        )!
        const floatGroup = floatHarness.groups.find((group) =>
          group.tabs.some((tab) => tab.label === 'notes.ts'),
        )!
        const chatIndex = floatHarness.groups.indexOf(chatGroup)
        const floatIndex = floatHarness.groups.indexOf(floatGroup)
        if (floatIndex > chatIndex) {
          floatHarness.groups.splice(floatIndex, 1)
          floatHarness.groups.splice(chatIndex, 0, floatGroup)
          floatHarness.groups.forEach((group, idx) => {
            group.viewColumn = idx + 1
          })
        }
        chatA.focusTab()
        const showsBefore = floatHarness.textDocumentShows().length
        const abortA = new AbortController()
        let fellThroughA = false
        floatHarness.editor.commands.executeCommand = async (...args) => {
          if (args[0] === 'workbench.action.focusFirstEditorGroup') {
            fellThroughA = true
            abortA.abort()
          }
          return origCmdA.apply(floatHarness.editor.commands, args)
        }
        await assert.rejects(
          async () =>
            await floatHarness.reader.presentation.createViewport(
              'live-stale-count-refuse',
              () => {},
              () => {},
              'normal',
              abortA.signal,
            ),
        )
        assert.equal(fellThroughA, true)
        assert.equal(
          floatHarness
            .textDocumentShows()
            .slice(showsBefore)
            .some((show) => show.name === 'notes.ts'),
          false,
        )
        floatHarness.editor.commands.executeCommand = origCmdA
        termA.dispose()
        await placementA.release()
      } finally {
        floatHarness.editor.commands.executeCommand = origCmdA
        termA?.dispose()
        await floatHarness.close()
      }

      // Arrange (Case B): Cursor after Close All Editors beside Agent chat -> createOutputTerminalStopDestination creates empty Col 2 -> opening stop file replaces all TabGroup wrappers -> Col 2 keeps knownMainEditorGroupIdentities and adopts Col 1 cleanly
      const wrapHarness = await workspaceHarness(false, true)
      wrapHarness.acknowledgeContext()
      await wrapHarness.reader.attach(wrapHarness.service)
      readerSeams(wrapHarness).stopOwnTimer()
      wrapHarness.useHostAppName('Cursor')
      wrapHarness.replaceGroupObjectsOnTabChanges()
      wrapHarness.leavePaneFocusUnreportedBesideChat()
      wrapHarness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      wrapHarness.closeEmptiedGroupAtInsertion()
      wrapHarness.groups[0]!.tabs.splice(0)
      wrapHarness.groups[0]!.activeTab = undefined
      const chatB = wrapHarness.addSeparateEditorPart()
      chatB.focusTab()
      let termB: RunOutputTerminal | undefined
      try {
        const placementB =
          await wrapHarness.reader.presentation.prepareOutputTerminalPlace!()
        const nameB = 'Codebook · Script output wrap0001'
        termB = new RunOutputTerminal({
          name: nameB,
          editor: wrapHarness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placementB.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await termB.ready(new AbortController().signal)
        await placementB.finalizeAfterOpen(undefined, nameB)
        // Column 2 was created empty by createOutputTerminalStopDestination; open stop file there (triggers full Cursor wrapper replacement)
        const col2 = wrapHarness.groups.find((group) => group.viewColumn === 2)
        assert.ok(col2)
        assert.equal(col2.tabs.length, 0)
        wrapHarness.focusMutableDraft('actions.ts', 2)
        chatB.focusTab()

        // Act (Case B): Study opens Application adopting Column 1 beside Column 2 stop file
        await wrapHarness.reader.presentation.createViewport(
          'live-wrap-adopt',
          () => {},
          () => {},
          'normal',
        )

        // Assert (Case B): Column 2 kept its verified main-editor identity across wrapper replacement, adoption succeeded in Col 1, and chat kept focus
        assert.equal(wrapHarness.panelColumn('codebook.scopedBrowser'), 1)
        assert.equal(chatB.focused(), true)
        termB.dispose()
        await placementB.release()
      } finally {
        termB?.dispose()
        await wrapHarness.close()
      }
    },
  )

  await t.test(
    'overlapping reused-Application finalization keeps Column 1 unlocked until Run 2 finishes, and aborted unlock still records unlocked state for Run 2 under Cursor stale chat focus',
    async () => {
      const harness = await workspaceHarness(false, true)
      harness.acknowledgeContext()
      await harness.reader.attach(harness.service)
      readerSeams(harness).stopOwnTimer()
      harness.useHostAppName('Cursor')
      harness.replaceGroupObjectsOnTabChanges()
      harness.leavePaneFocusUnreportedBesideChat()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harness.focusMutableDraft('actions.ts', 1)
      const chat = harness.addSeparateEditorPart()
      chat.focusTab()
      const origCmd = harness.editor.commands.executeCommand
      let term1: RunOutputTerminal | undefined
      let term2: RunOutputTerminal | undefined
      try {
        await harness.reader.presentation.createViewport(
          'live-finalize-overlap-base',
          () => {},
          () => {},
          'normal',
        )
        assert.equal(harness.groups[0]!.locked, true)

        // Case A: Run 1 and Run 2 both reserve Col 1; Run 1 finalizes BEFORE Run 2 opens its terminal -> Col 1 must remain unlocked until Run 2 finalizes
        const p1 =
          await harness.reader.presentation.prepareOutputTerminalPlace!()
        const p2 =
          await harness.reader.presentation.prepareOutputTerminalPlace!()
        const name1 = 'Codebook · Script output ovl10001'
        term1 = new RunOutputTerminal({
          name: name1,
          editor: harness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: p1.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await term1.ready(new AbortController().signal)
        await p1.finalizeAfterOpen(undefined, name1)
        assert.equal(harness.groups[0]!.locked, false)

        const name2 = 'Codebook · Script output ovl20002'
        term2 = new RunOutputTerminal({
          name: name2,
          editor: harness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: p2.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await term2.ready(new AbortController().signal)
        await p2.finalizeAfterOpen(undefined, name2)
        assert.equal(harness.groups[0]!.locked, true)

        term1.dispose()
        term2.dispose()
        // Case A2: After Run 2 locks Column 1, releasing Run 1 must preserve Cursor Agent chat focus and NEVER re-lock a learner's manual unlock
        chat.focusTab()
        await p1.release()
        assert.equal(chat.focused(), true)
        assert.equal(harness.groups[0]!.locked, true)
        await p2.release()

        // Case B: Run 3 aborts right after unlockEditorGroup while window is unfocused (deferred relock leaves group unlocked); Run 4 must succeed under Cursor stale chat focus
        const abort3 = new AbortController()
        let abortedAfterUnlock = false
        harness.editor.commands.executeCommand = async (...args) => {
          const result = await origCmd.apply(harness.editor.commands, args)
          if (
            !abortedAfterUnlock &&
            args[0] === 'workbench.action.unlockEditorGroup'
          ) {
            abortedAfterUnlock = true
            harness.changeWindowFocus(false)
            abort3.abort(new Error('cancelled right after unlock'))
          }
          return result
        }
        chat.focusTab()
        await assert.rejects(
          harness.reader.presentation.prepareOutputTerminalPlace!(
            abort3.signal,
          ),
          /cancelled right after unlock/,
        )
        harness.editor.commands.executeCommand = origCmd
        assert.equal(harness.groups[0]!.locked, false)

        // Window regains focus and Run 4 reserves the still-unlocked group under Cursor stale chat focus; dismissing Run 4's terminal before finalization must reject finalization AND still re-lock Column 1 during release()
        harness.changeWindowFocus(true)
        chat.focusTab()
        const p4 =
          await harness.reader.presentation.prepareOutputTerminalPlace!()
        p4.noteTerminalClosed?.()
        await assert.rejects(
          () =>
            p4.finalizeAfterOpen(undefined, 'Codebook · Script output dism4'),
          /closed before its column could be locked/,
        )
        await p4.release()
        assert.equal(harness.groups[0]!.locked, true)
      } finally {
        harness.editor.commands.executeCommand = origCmd
        term1?.dispose()
        term2?.dispose()
        await harness.close()
      }
    },
  )

  await t.test(
    'manual terminal dismissal with a same-name learner terminal unlocks Column 1 without waiting, and deferred stale-chat retries cap at 2 while keeping ownership for explicit close()',
    async () => {
      // Arrange (Case A): newly allocated Column 1 with run terminal + learner same-name terminal
      const harnessA = await workspaceHarness(false)
      await harnessA.reader.attach(harnessA.service)
      readerSeams(harnessA).stopOwnTimer()
      harnessA.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harnessA.focusMutableDraft('actions.ts', 1)
      let termA: RunOutputTerminal | undefined
      try {
        const placementA =
          await harnessA.reader.presentation.prepareOutputTerminalPlace!()
        const label = 'Codebook · Script output same0001'
        termA = new RunOutputTerminal({
          name: label,
          editor: harnessA.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placementA.viewColumn, preserveFocus: true },
          strictSequence: false,
          onUnexpectedClose: () => placementA.noteTerminalClosed?.(),
        })
        await termA.ready(new AbortController().signal)
        await placementA.finalizeAfterOpen(undefined, label)
        // Learner opens another terminal with the exact same label in Column 1, then manually closes Codebook's terminal (triggers noteTerminalClosed)
        const learnerTab = harnessA.focusEditorTerminal(1)
        learnerTab.label = label
        termA.dispose()
        placementA.noteTerminalClosed?.()
        // Act (Case A): release() must unlock Column 1 immediately while preserving the learner's same-name terminal
        await placementA.release()
        assert.equal(harnessA.groups[0]!.locked, false)
        assert.equal(harnessA.groups[0]!.tabs.length, 1)
      } finally {
        termA?.dispose()
        await harnessA.close()
      }

      // Arrange (Case B): Cursor with locked Column 1 output terminal manually unlocked while stale chat focus leaves unlockEditorGroup unreported
      const harnessB = await workspaceHarness(false)
      await harnessB.reader.attach(harnessB.service)
      readerSeams(harnessB).stopOwnTimer()
      harnessB.useHostAppName('Cursor')
      harnessB.replaceGroupObjectsOnTabChanges()
      harnessB.leavePaneFocusUnreportedBesideChat()
      harnessB.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harnessB.focusMutableDraft('actions.ts', 1)
      const chatB = harnessB.addSeparateEditorPart()
      chatB.focusTab()
      const origCmdB = harnessB.editor.commands.executeCommand
      let termB: RunOutputTerminal | undefined
      try {
        const placementB =
          await harnessB.reader.presentation.prepareOutputTerminalPlace!()
        const labelB = 'Codebook · Script output cap00001'
        termB = new RunOutputTerminal({
          name: labelB,
          editor: harnessB.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placementB.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await termB.ready(new AbortController().signal)
        await placementB.finalizeAfterOpen(undefined, labelB)
        // Keep a non-text learner terminal in Column 1 (so Cursor keeps stale chat focus on focusFirstEditorGroup), close Column 2 so Column 1 is the sole main column, and suppress unlockEditorGroup reports
        harnessB.focusEditorTerminal(1)
        const col2B = harnessB.groups.find(
          (group) =>
            group.viewColumn === 2 &&
            !group.tabs.some((tab) => tab.label.includes('Agent')),
        )
        if (col2B) await harnessB.editor.window.tabGroups.close(col2B, true)
        let unlockCalls = 0
        let focusFirstCalls = 0
        let suppressUnlock = true
        harnessB.editor.commands.executeCommand = async (...args) => {
          if (args[0] === 'workbench.action.focusFirstEditorGroup')
            focusFirstCalls += 1
          if (args[0] === 'workbench.action.unlockEditorGroup') {
            unlockCalls += 1
            if (suppressUnlock) return undefined
          }
          return origCmdB.apply(harnessB.editor.commands, args)
        }
        chatB.focusTab()
        termB.dispose()
        // Attempt 1 during release()
        await placementB.release()
        assert.equal(unlockCalls, 1)
        // Attempt 2 on window focus return
        harnessB.changeWindowFocus(false)
        harnessB.changeWindowFocus(true)
        await waitUntil(
          () => unlockCalls === 2,
          'second stale unlock attempt',
          500,
        )
        // Wait for Attempt 2's retirement turn to settle completely before testing Cycle 3
        await waitUntil(
          () => harnessB.windowFocusListeners() === 0,
          'retry cap clears window focus listener',
          500,
        )
        // Cycle 3 must NOT auto-schedule a third focus-stealing attempt (0 focusFirstEditorGroup calls, 0 unlockCalls)
        const focusBeforeCycle3 = focusFirstCalls
        harnessB.changeWindowFocus(false)
        harnessB.changeWindowFocus(true)
        assert.equal(focusFirstCalls, focusBeforeCycle3)
        assert.equal(unlockCalls, 2)
        // Explicit close() still retains ownership and unlocks Column 1 once unlock succeeds
        suppressUnlock = false
        await harnessB.reader.close()
        assert.equal(unlockCalls, 3)
        assert.equal(harnessB.groups[0]!.locked, false)
      } finally {
        harnessB.editor.commands.executeCommand = origCmdB
        termB?.dispose()
        await harnessB.close()
      }
    },
  )

  await t.test(
    'does not steal focus back to Cursor chat when learner switches to a non-text tab after a Column-2 output-terminal borrow, and returns focus to chat when StudyWorkspace.open() refuses after borrowing Column 2',
    async () => {
      // Arrange (Case A): Cursor with Col 1 owned output terminal, Col 2 actions.ts, Col 3 Agent chat focused; learner switches to non-text editor terminal in Col 2 while activeTextEditor lingers
      const harnessA = await workspaceHarness(false, true)
      harnessA.acknowledgeContext()
      await harnessA.reader.attach(harnessA.service)
      readerSeams(harnessA).stopOwnTimer()
      harnessA.useHostAppName('Cursor')
      harnessA.replaceGroupObjectsOnTabChanges()
      harnessA.leavePaneFocusUnreportedBesideChat()
      harnessA.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harnessA.focusMutableDraft('actions.ts', 1)
      const chatA = harnessA.addSeparateEditorPart()
      chatA.focusTab()
      const origCmdA = harnessA.editor.commands.executeCommand
      let termA: RunOutputTerminal | undefined
      try {
        const placementA =
          await harnessA.reader.presentation.prepareOutputTerminalPlace!()
        const nameA = 'Codebook · Script output nontxt01'
        termA = new RunOutputTerminal({
          name: nameA,
          editor: harnessA.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placementA.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await termA.ready(new AbortController().signal)
        await placementA.finalizeAfterOpen(undefined, nameA)
        chatA.focusTab()
        let switchedToLearnerTerminal = false
        harnessA.editor.commands.executeCommand = async (...args) => {
          const result = await origCmdA.apply(harnessA.editor.commands, args)
          if (
            !switchedToLearnerTerminal &&
            args[0] === 'vscode.getEditorLayout' &&
            harnessA.editor.window.activeTextEditor !== undefined
          ) {
            switchedToLearnerTerminal = true
            harnessA.focusEditorTerminal(2, true)
          }
          return result
        }
        await assert.rejects(
          async () =>
            await harnessA.reader.presentation.createViewport(
              'live-nontxt-keep-focus',
              () => {},
              () => {},
              'normal',
            ),
        )
        assert.equal(switchedToLearnerTerminal, true)
        assert.equal(chatA.focused(), false)
        harnessA.editor.commands.executeCommand = origCmdA
        termA.dispose()
        await placementA.release()
      } finally {
        harnessA.editor.commands.executeCommand = origCmdA
        termA?.dispose()
        await harnessA.close()
      }

      // Arrange (Case B): captured source moved into a floating window at Column 3 while main window layout reads 1 group -> assertBorrowedSourceInMeasuredGrid rejects it
      const harnessB = await workspaceHarness(false, true)
      harnessB.acknowledgeContext()
      await harnessB.reader.attach(harnessB.service)
      readerSeams(harnessB).stopOwnTimer()
      harnessB.useHostAppName('Cursor')
      harnessB.leavePaneFocusUnreportedBesideChat()
      harnessB.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harnessB.focusMutableDraft('actions.ts', 1)
      const chatB = harnessB.addSeparateEditorPart()
      chatB.focusTab()
      const origCmdB = harnessB.editor.commands.executeCommand
      try {
        await harnessB.reader.presentation.createViewport(
          'live-captured-float-base',
          () => {},
          () => {},
          'normal',
        )
        // Move captured source into floating window at Column 3 (closing Column 2) and make getEditorLayout report 1 group when floating window is focused
        await harnessB.editor.window.tabGroups.close(harnessB.groups[1]!, true)
        harnessB.addFloatingEditorWindow(['actions.ts'])
        chatB.focusTab()
        harnessB.editor.commands.executeCommand = async (...args) => {
          if (args[0] === 'vscode.getEditorLayout')
            return { orientation: 0, groups: [{ size: 800 }] }
          return origCmdB.apply(harnessB.editor.commands, args)
        }
        await assert.rejects(
          async () =>
            await harnessB.reader.presentation.createViewport(
              'live-captured-float-reject',
              () => {},
              () => {},
              'normal',
            ),
        )
      } finally {
        harnessB.editor.commands.executeCommand = origCmdB
        await harnessB.close()
      }

      // Arrange (Case C): StudyWorkspace.open() in Cursor borrows Column 2 beside Column-1 owned output terminal and then refuses -> focus must still return to Cursor Agent chat
      const harnessC = await workspaceHarness(false, true)
      harnessC.acknowledgeContext()
      await harnessC.reader.attach(harnessC.service)
      readerSeams(harnessC).stopOwnTimer()
      harnessC.useHostAppName('Cursor')
      harnessC.replaceGroupObjectsOnTabChanges()
      harnessC.leavePaneFocusUnreportedBesideChat()
      harnessC.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harnessC.focusMutableDraft('actions.ts', 1)
      const chatC = harnessC.addSeparateEditorPart()
      chatC.focusTab()
      const origCmdC = harnessC.editor.commands.executeCommand
      let termC: RunOutputTerminal | undefined
      try {
        harnessC.service.start({
          instanceId: harnessC.service.instanceId,
          profile: 'repository-browser',
          configuration: harnessC.configuration,
          key: 'openref',
        })
        const liveRecord = [...harnessC.service.records.values()][0]!
        await liveRecord.preparation
        const placementC =
          await harnessC.reader.presentation.prepareOutputTerminalPlace!()
        const nameC = 'Codebook · Script output openref1'
        termC = new RunOutputTerminal({
          name: nameC,
          editor: harnessC.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placementC.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await termC.ready(new AbortController().signal)
        await placementC.finalizeAfterOpen(undefined, nameC)
        chatC.focusTab()
        let layoutReadCount = 0
        let refusedAfterGridRead = false
        harnessC.editor.commands.executeCommand = async (...args) => {
          if (args[0] === 'vscode.getEditorLayout') {
            layoutReadCount += 1
            if (layoutReadCount >= 2 && !refusedAfterGridRead) {
              refusedAfterGridRead = true
              throw new Error('simulated layout refusal after borrow')
            }
          }
          return origCmdC.apply(harnessC.editor.commands, args)
        }
        await assert.rejects(
          () => harnessC.reader.open(),
          /simulated layout refusal after borrow/,
        )
        assert.equal(refusedAfterGridRead, true)
        assert.equal(chatC.focused(), true)
        harnessC.editor.commands.executeCommand = origCmdC
        termC.dispose()
        await placementC.release()
      } finally {
        harnessC.editor.commands.executeCommand = origCmdC
        termC?.dispose()
        await harnessC.close()
      }

      // Arrange (Case D): unrelated floating editor window in Column 4 beside Column-1 owned output terminal, verified Column-2 source, and Column-3 Agent chat must NOT block Study adoption
      const harnessD = await workspaceHarness(false, true)
      harnessD.acknowledgeContext()
      await harnessD.reader.attach(harnessD.service)
      readerSeams(harnessD).stopOwnTimer()
      harnessD.useHostAppName('Cursor')
      harnessD.replaceGroupObjectsOnTabChanges()
      harnessD.leavePaneFocusUnreportedBesideChat()
      harnessD.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harnessD.focusMutableDraft('actions.ts', 1)
      const chatD = harnessD.addSeparateEditorPart()
      chatD.focusTab()
      let termD: RunOutputTerminal | undefined
      try {
        const placementD =
          await harnessD.reader.presentation.prepareOutputTerminalPlace!()
        const nameD = 'Codebook · Script output floatok1'
        termD = new RunOutputTerminal({
          name: nameD,
          editor: harnessD.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placementD.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await termD.ready(new AbortController().signal)
        await placementD.finalizeAfterOpen(undefined, nameD)
        harnessD.addFloatingEditorWindow(['notes.ts'])
        // Keep contiguous view columns [1 (terminal), 2 (actions.ts), 3 (Agent chat), 4 (floating notes.ts)] because `nativeGroup(4, true)` shifts separateEditorPart past a gap at 3.
        const chatGroupD = harnessD.groups.find((group) =>
          group.tabs.some((tab) => tab.label.includes('Agent')),
        )!
        const floatGroupD = harnessD.groups.find((group) =>
          group.tabs.some((tab) => tab.label === 'notes.ts'),
        )!
        chatGroupD.viewColumn = 3
        floatGroupD.viewColumn = 4
        chatD.focusTab()
        await harnessD.reader.presentation.createViewport(
          'live-adopt-beside-unrelated-float',
          () => {},
          () => {},
          'normal',
        )
        assert.equal(harnessD.panelColumn('codebook.scopedBrowser'), 1)
        assert.equal(chatD.focused(), true)
        termD.dispose()
        await placementD.release()
      } finally {
        termD?.dispose()
        await harnessD.close()
      }

      // Arrange (Case E): pty.close() fires BEFORE async tab removal (simulating VS Code firing pty.close() a tick before removing the Tab object) -> retirement must wait for the tab removal and retire the empty column instead of unlocking prematurely
      const harnessE = await workspaceHarness(false)
      await harnessE.reader.attach(harnessE.service)
      readerSeams(harnessE).stopOwnTimer()
      harnessE.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      harnessE.focusMutableDraft('actions.ts', 1)
      let termE: RunOutputTerminal | undefined
      try {
        const placementE =
          await harnessE.reader.presentation.prepareOutputTerminalPlace!()
        const nameE = 'Codebook · Script output async001'
        termE = new RunOutputTerminal({
          name: nameE,
          editor: harnessE.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placementE.viewColumn, preserveFocus: true },
          strictSequence: false,
        })
        await termE.ready(new AbortController().signal)
        await placementE.finalizeAfterOpen(undefined, nameE)
        assert.equal(harnessE.groups.length, 2)
        // Fire noteTerminalClosed() (as pty.close() does) BEFORE the terminal tab disappears, then start release() and dispose the terminal tab asynchronously after a micro-delay
        placementE.noteTerminalClosed?.()
        let releaseDone = false
        const releasingE = placementE.release().then(() => {
          releaseDone = true
        })
        await Promise.resolve()
        await Promise.resolve()
        assert.equal(releaseDone, false)
        assert.equal(harnessE.groups.length, 2)
        // Now VS Code removes the terminal tab -> release() wakes and retires the empty Column 1 cleanly
        termE.dispose()
        await releasingE
        assert.equal(harnessE.groups.length, 1)
      } finally {
        termE?.dispose()
        await harnessE.close()
      }
    },
  )

  await t.test(
    'finalizes and adopts a freshly allocated Cursor Column 1 output terminal auto-locked by workbench.editor.autoLockGroups while rejecting unreported locks when terminalEditor auto-lock is disabled',
    async () => {
      // Arrange (Case 1): Cursor 3.34.8 multi-group layout (actions.ts + Agent chat, no Study open) where workbench.editor.autoLockGroups auto-locks the single terminalEditor tab in Column 1 on open, making workbench.action.lockEditorGroup a no-op with reported: false while activeTextEditor is undefined
      const autoHarness = await workspaceHarness(false)
      await autoHarness.reader.attach(autoHarness.service)
      readerSeams(autoHarness).stopOwnTimer()
      autoHarness.useHostAppName('Cursor')
      autoHarness.replaceGroupObjectsOnTabChanges()
      autoHarness.leavePaneFocusUnreportedBesideChat()
      autoHarness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      autoHarness.focusMutableDraft('actions.ts', 1)
      const autoChat = autoHarness.addSeparateEditorPart()
      autoChat.focusTab()
      let autoTerm: RunOutputTerminal | undefined
      try {
        // Act: allocate Column 1, open terminal, simulate VS Code/Cursor autoLockGroups locking Column 1 on openEditor, finalize, then adopt Column 1 for Study
        const placement =
          await autoHarness.reader.presentation.prepareOutputTerminalPlace!()
        const terminalName = 'Codebook · Test output autolock1'
        autoTerm = new RunOutputTerminal({
          name: terminalName,
          editor: autoHarness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement.viewColumn, preserveFocus: false },
          strictSequence: false,
        })
        await autoTerm.ready(new AbortController().signal)
        const col1Group = autoHarness.groups.find(
          (group) => group.viewColumn === 1,
        )!
        col1Group.locked = true
        await autoHarness.editor.commands.executeCommand(
          'workbench.action.focusFirstEditorGroup',
        )
        await placement.finalizeAfterOpen(undefined, terminalName)

        // Assert: finalizeAfterOpen accepted the auto-locked Column 1 without throwing, kept actions.ts in Column 2, and returned focus to Agent chat
        assert.equal(
          autoHarness.groups.find((group) => group.viewColumn === 1)?.locked,
          true,
        )
        assert.equal(
          autoHarness.groups
            .find((group) => group.viewColumn === 2)
            ?.tabs.some((tab) => tab.label === 'actions.ts'),
          true,
        )
        assert.equal(autoChat.focused(), true)

        // Act: open Study while Column 1 holds the auto-locked output terminal and Agent chat holds focus -> adopts Column 1 cleanly
        await autoHarness.reader.presentation.createViewport(
          'live-adopt-autolocked-terminal',
          () => {},
          () => {},
          'normal',
        )
        assert.equal(autoHarness.panelColumn('codebook.scopedBrowser'), 1)
        assert.equal(autoChat.focused(), true)
        autoTerm.dispose()
        await placement.release()
      } finally {
        autoTerm?.dispose()
        await autoHarness.close()
      }

      // Arrange (Case 1B): Cursor Close All Editors beside Agent chat (mainGroupCount === 1, tabGroups.all.length === 2 -> host still auto-locks Column 1 because editorPartsView.groups.length > 1)
      const soleAutoHarness = await workspaceHarness(false)
      await soleAutoHarness.reader.attach(soleAutoHarness.service)
      readerSeams(soleAutoHarness).stopOwnTimer()
      soleAutoHarness.useHostAppName('Cursor')
      soleAutoHarness.replaceGroupObjectsOnTabChanges()
      soleAutoHarness.leavePaneFocusUnreportedBesideChat()
      soleAutoHarness.useNativeLayout({
        orientation: 0,
        groups: [{ size: 1100 }],
      })
      soleAutoHarness.closeEmptiedGroupAtInsertion()
      soleAutoHarness.groups[0]!.tabs.splice(0)
      soleAutoHarness.groups[0]!.activeTab = undefined
      const soleAutoChat = soleAutoHarness.addSeparateEditorPart()
      soleAutoChat.focusTab()
      let soleAutoTerm: RunOutputTerminal | undefined
      try {
        const placementSole =
          await soleAutoHarness.reader.presentation
            .prepareOutputTerminalPlace!()
        const nameSole = 'Codebook · Test output autolock1b'
        soleAutoTerm = new RunOutputTerminal({
          name: nameSole,
          editor: soleAutoHarness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: {
            viewColumn: placementSole.viewColumn,
            preserveFocus: false,
          },
          strictSequence: false,
        })
        await soleAutoTerm.ready(new AbortController().signal)
        const soleCol1 = soleAutoHarness.groups.find(
          (group) => group.viewColumn === 1,
        )!
        soleCol1.locked = true
        await soleAutoHarness.editor.commands.executeCommand(
          'workbench.action.focusFirstEditorGroup',
        )
        await placementSole.finalizeAfterOpen(undefined, nameSole)
        assert.equal(
          soleAutoHarness.groups.find((group) => group.viewColumn === 1)
            ?.locked,
          true,
        )
        assert.equal(soleAutoChat.focused(), true)
        soleAutoTerm.dispose()
        await placementSole.release()
      } finally {
        soleAutoTerm?.dispose()
        await soleAutoHarness.close()
      }

      // Arrange (Case 1C): Terminal opened in a sole group (`tabGroups.all.length === 1`, so host did NOT auto-lock), then a separate chat group appears before retry -> must reject instead of falsely confirming auto-lock
      const topologyShiftHarness = await workspaceHarness(false)
      await topologyShiftHarness.reader.attach(topologyShiftHarness.service)
      readerSeams(topologyShiftHarness).stopOwnTimer()
      topologyShiftHarness.useHostAppName('Cursor')
      topologyShiftHarness.replaceGroupObjectsOnTabChanges()
      topologyShiftHarness.leavePaneFocusUnreportedBesideChat()
      topologyShiftHarness.useNativeLayout({
        orientation: 0,
        groups: [{ size: 1100 }],
      })
      const soleDraft = topologyShiftHarness.focusMutableDraft('actions.ts', 1)
      topologyShiftHarness.closeEmptiedGroupAtInsertion()
      for (const tab of topologyShiftHarness.groups.flatMap((group) => [
        ...group.tabs,
      ]))
        if (tab !== soleDraft.tab) topologyShiftHarness.closeTabByHand(tab)
      topologyShiftHarness.closeTabByHand(soleDraft.tab)
      let topologyShiftTerm: RunOutputTerminal | undefined
      const origTopoExecute =
        topologyShiftHarness.editor.commands.executeCommand.bind(
          topologyShiftHarness.editor.commands,
        )
      try {
        const placementTopo =
          await topologyShiftHarness.reader.presentation
            .prepareOutputTerminalPlace!()
        assert.equal(topologyShiftHarness.groups.length, 1)
        const nameTopo = 'Codebook · Test output autolock1c'
        topologyShiftTerm = new RunOutputTerminal({
          name: nameTopo,
          editor:
            topologyShiftHarness.editor as unknown as ConstructorParameters<
              typeof RunOutputTerminal
            >[0]['editor'],
          location: {
            viewColumn: placementTopo.viewColumn,
            preserveFocus: false,
          },
          strictSequence: false,
        })
        await topologyShiftTerm.ready(new AbortController().signal)
        assert.equal(topologyShiftHarness.groups.length, 1)
        let lockAttempts = 0
        topologyShiftHarness.editor.commands.executeCommand = async (
          command: string,
          ...args: unknown[]
        ): Promise<unknown> => {
          if (command === 'workbench.action.lockEditorGroup') {
            lockAttempts++
            if (lockAttempts === 1) {
              // Simulate a separate chat group opening right as Attempt 1 runs, leaving Column 1 unlocked and unreported
              topologyShiftHarness.addSeparateEditorPart()
              return undefined
            }
            // Attempt 2 also reports no lock change while Cursor reports stale chat focus behind Column 1
            return undefined
          }
          return origTopoExecute(command, ...args)
        }
        await assert.rejects(
          () => placementTopo.finalizeAfterOpen(undefined, nameTopo),
          /Native focus changed before the output terminal group could be locked\./,
        )
        assert.equal(lockAttempts, 2)
        const topoCol1 = topologyShiftHarness.groups.find(
          (group) => group.viewColumn === 1,
        )
        assert.ok(topoCol1)
        assert.equal(Boolean(topoCol1.locked), false)
        topologyShiftTerm.dispose()
        await placementTopo.release()
      } finally {
        topologyShiftHarness.editor.commands.executeCommand = origTopoExecute
        topologyShiftTerm?.dispose()
        await topologyShiftHarness.close()
      }

      // Arrange (Case 2): When workbench.editor.autoLockGroups disables terminalEditor (either `{ terminalEditor: false }` or a non-object value like `false`), an unreported lock under Cursor N62 stale chat focus must still reject
      for (const disabledValue of [{ terminalEditor: false }, false]) {
        const disabledHarness = await workspaceHarness(false)
        await disabledHarness.reader.attach(disabledHarness.service)
        readerSeams(disabledHarness).stopOwnTimer()
        disabledHarness.useHostAppName('Cursor')
        disabledHarness.replaceGroupObjectsOnTabChanges()
        disabledHarness.leavePaneFocusUnreportedBesideChat()
        disabledHarness.useNativeLayout({
          orientation: 0,
          groups: [{ size: 1100 }],
        })
        disabledHarness.focusMutableDraft('actions.ts', 1)
        const disabledChat = disabledHarness.addSeparateEditorPart()
        disabledChat.focusTab()
        const origGetConfig = disabledHarness.editor.workspace.getConfiguration
        const origDisabledCmd = disabledHarness.editor.commands.executeCommand
        let disabledTerm: RunOutputTerminal | undefined
        try {
          disabledHarness.editor.workspace.getConfiguration = (
            section: string,
          ) => {
            const base = origGetConfig(section)
            if (section !== 'workbench.editor') return base
            return {
              ...base,
              get: (key: string) =>
                key === 'autoLockGroups' ? disabledValue : base.get(key),
            }
          }
          const placement2 =
            await disabledHarness.reader.presentation
              .prepareOutputTerminalPlace!()
          const name2 = 'Codebook · Test output autolock2'
          disabledTerm = new RunOutputTerminal({
            name: name2,
            editor: disabledHarness.editor as unknown as ConstructorParameters<
              typeof RunOutputTerminal
            >[0]['editor'],
            location: {
              viewColumn: placement2.viewColumn,
              preserveFocus: false,
            },
            strictSequence: false,
          })
          await disabledTerm.ready(new AbortController().signal)
          await disabledHarness.editor.commands.executeCommand(
            'workbench.action.focusFirstEditorGroup',
          )
          // Simulate Cursor ignoring focusFirstEditorGroup so lockEditorGroup hits an already-locked chat part and reports nothing
          disabledHarness.editor.commands.executeCommand = async (...args) => {
            if (
              args[0] === 'workbench.action.focusFirstEditorGroup' ||
              args[0] === 'workbench.action.lockEditorGroup'
            )
              return undefined
            return origDisabledCmd.apply(disabledHarness.editor.commands, args)
          }
          await assert.rejects(
            async () => await placement2.finalizeAfterOpen(undefined, name2),
            /Native focus changed before the output terminal group could be locked\./,
          )
          disabledHarness.editor.commands.executeCommand = origDisabledCmd
          disabledTerm.dispose()
          await placement2.release()
        } finally {
          disabledHarness.editor.workspace.getConfiguration = origGetConfig
          disabledHarness.editor.commands.executeCommand = origDisabledCmd
          disabledTerm?.dispose()
          await disabledHarness.close()
        }
      }

      // Arrange (Case 3): Attempt 1 misdirects lockEditorGroup onto unlocked Column 2 (actions.ts) while Column 1 was auto-locked; after rollback unlocks Column 2, activeTabGroup returns to Column 1 (staleChatName === true on Attempt 2), exercising isRetryOutputTerminalLockConfirmed's auto-lock branch cleanly
      const retryHarness = await workspaceHarness(false)
      await retryHarness.reader.attach(retryHarness.service)
      readerSeams(retryHarness).stopOwnTimer()
      retryHarness.useHostAppName('Cursor')
      retryHarness.replaceGroupObjectsOnTabChanges()
      retryHarness.leavePaneFocusUnreportedBesideChat()
      retryHarness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
      retryHarness.focusMutableDraft('actions.ts', 1)
      const retryChat = retryHarness.addSeparateEditorPart()
      retryChat.focusTab()
      const origRetryCmd = retryHarness.editor.commands.executeCommand
      let retryTerm: RunOutputTerminal | undefined
      try {
        const placement3 =
          await retryHarness.reader.presentation.prepareOutputTerminalPlace!()
        const name3 = 'Codebook · Test output autolock3'
        retryTerm = new RunOutputTerminal({
          name: name3,
          editor: retryHarness.editor as unknown as ConstructorParameters<
            typeof RunOutputTerminal
          >[0]['editor'],
          location: { viewColumn: placement3.viewColumn, preserveFocus: false },
          strictSequence: false,
        })
        await retryTerm.ready(new AbortController().signal)
        const col1Group3 = retryHarness.groups.find(
          (group) => group.viewColumn === 1,
        )!
        col1Group3.locked = true
        await retryHarness.editor.commands.executeCommand(
          'workbench.action.focusFirstEditorGroup',
        )
        let lockAttempt = 0
        retryHarness.editor.commands.executeCommand = async (...args) => {
          if (args[0] === 'workbench.action.lockEditorGroup') {
            lockAttempt += 1
            if (lockAttempt === 1) {
              // Simulate Attempt 1 misdirecting onto unlocked Column 2
              await origRetryCmd.call(
                retryHarness.editor.commands,
                'workbench.action.focusSecondEditorGroup',
              )
            }
          }
          const result = await origRetryCmd.apply(
            retryHarness.editor.commands,
            args,
          )
          if (args[0] === 'workbench.action.unlockEditorGroup') {
            // Return activeTabGroup to Column 1 (with activeTextEditor === undefined) right after Column 2 rollback so Attempt 2 enters focusTabGroupByIdentity under Cursor N62 staleChatName === true
            await origRetryCmd.call(
              retryHarness.editor.commands,
              'workbench.action.focusFirstEditorGroup',
            )
          }
          return result
        }
        await placement3.finalizeAfterOpen(undefined, name3)
        assert.equal(
          retryHarness.groups.find((group) => group.viewColumn === 1)?.locked,
          true,
        )
        assert.equal(
          retryHarness.groups.find((group) => group.viewColumn === 2)?.locked,
          false,
        )
        assert.equal(lockAttempt, 2)
        retryHarness.editor.commands.executeCommand = origRetryCmd
        retryTerm.dispose()
        await placement3.release()
      } finally {
        retryHarness.editor.commands.executeCommand = origRetryCmd
        retryTerm?.dispose()
        await retryHarness.close()
      }
    },
  )
})
