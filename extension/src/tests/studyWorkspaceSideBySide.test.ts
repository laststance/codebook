import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { LIVE_EDITOR_LAYOUT, STUDY_PRESENTATIONS } from '../constants'
import { RunOutputTerminal } from '../nodeTestOutputTerminal'

import {
  readerSeams,
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import { parseHostTrace, type ParsedHostTrace } from './utils/hostTraceReplay'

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

// Value: protects=preserving a learner's manual orientation toggle and sash resize across subsequent live runs and replay opens when reusing an open Application pane, while spacing squeezed 220 px splits and letting explicit Restore reset to side-by-side default; fails_when=Run 2 or replay open overwrites a manual vertical toggle or custom widths, leaves a 220 px squeezed split unspaced, or Restore fails to return to side-by-side; no_claim=native mouse sash dragging
test('manual orientation toggle and sash resize persist across subsequent live runs and replay opens until explicit Restore', async () => {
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

    // Act 1: learner manually toggles to vertical stack (400 / 400), returns to live, then reopens replay
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 1,
      groups: [{ size: 400 }, { size: 400 }],
    })
    const commandsBeforeReturn1 = harness.commands.length
    const state1 = harness.reader.presentationState()
    await harness.reader.returnToCurrent({
      presentationId: state1.presentationId,
      expectedRevision: state1.reader.contentRevision,
    })
    const commandsBeforeReplayReuse = harness.commands.length
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert 1: vertical manual layout preserved across both live return and replay reopen without calling vscode.setEditorLayout
    assert.deepEqual(harness.editorLayout(), {
      orientation: 1,
      groups: [{ size: 400 }, { size: 400 }],
    })
    assert.equal(
      harness.commands
        .slice(commandsBeforeReturn1)
        .includes('vscode.setEditorLayout'),
      false,
    )
    assert.equal(
      harness.commands
        .slice(commandsBeforeReplayReuse)
        .includes('vscode.setEditorLayout'),
      false,
    )

    // Act 2: learner resizes horizontally to custom widths (320 / 780) and returns to live run (reusing open Application pane)
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 0,
      groups: [{ size: 320 }, { size: 780 }],
    })
    const commandsBeforeLiveReuse = harness.commands.length
    const state2 = harness.reader.presentationState()
    await harness.reader.returnToCurrent({
      presentationId: state2.presentationId,
      expectedRevision: state2.reader.contentRevision,
    })

    // Assert 2: custom widths preserved without calling vscode.setEditorLayout
    assert.deepEqual(harness.editorLayout(), {
      orientation: 0,
      groups: [{ size: 320 }, { size: 780 }],
    })
    assert.equal(
      harness.commands
        .slice(commandsBeforeLiveReuse)
        .includes('vscode.setEditorLayout'),
      false,
    )

    // Act 3: learner squeezes left column to 220 px minimum beside 880 px sibling -> reopening replay spaces only the squeezed split
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 0,
      groups: [{ size: 220 }, { size: 880 }],
    })
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert 3: squeezed split spaced evenly (550 / 550)
    assert.deepEqual(harness.editorLayout(), {
      orientation: 0,
      groups: [{ size: 550 }, { size: 550 }],
    })

    // Act 4: learner toggles vertical again, then clicks explicit Restore Study workspace layout
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 1,
      groups: [{ size: 350 }, { size: 450 }],
    })
    await harness.reader.action('arrange')

    // Assert 4: explicit Restore resets back to side-by-side horizontal default (orientation: 0)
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

// Value: protects=StudyWorkspace.prepareOutputTerminalPlace two-phase left-column reservation (unlocked during terminal creation, locked in finalizeAfterOpen, source column focused beside separate chat, keyboard returned to chat, and empty group unlocked+retired on release without closing learner tabs or reused Application groups); fails_when=column 1 is locked before createTerminal causing redirection to column 2, release retires a group with a learner tab or reused Application pane, or unfocused window creates an orphan group; no_claim=real VS Code PTY rendering
test('prepareOutputTerminalPlace opens terminal in unlocked left column, locks after open, and retires only empty owned groups', async () => {
  // Arrange: 1-group editor with learner source beside a separate chat part
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
  harness.focusMutableDraft('actions.ts', 1)
  harness.addSeparateEditorPart()
  try {
    // Act: two-phase reserve -> createTerminal -> ready -> finalizeAfterOpen
    const placement =
      await harness.reader.presentation.prepareOutputTerminalPlace!()
    const terminal = new RunOutputTerminal({
      name: 'Codebook · Test output 12345678',
      editor: harness.editor as unknown as Parameters<
        (typeof RunOutputTerminal)['prototype']['ready']
      > extends never
        ? never
        : ConstructorParameters<typeof RunOutputTerminal>[0]['editor'],
      location: { viewColumn: placement.viewColumn, preserveFocus: true },
      strictSequence: false,
    })
    await terminal.ready(new AbortController().signal)
    await placement.finalizeAfterOpen()

    // Assert: opened in unlocked column 1 (not redirected), column 1 locked afterwards, actions.ts in column 2
    assert.equal(placement.viewColumn, 1)
    assert.equal(harness.createdTerminals.length, 1)
    assert.equal(harness.createdTerminals[0]!.lockedAtOpen, false)
    assert.equal(harness.createdTerminals[0]!.openedInColumn, 1)
    assert.equal(harness.groups[0]!.locked, true)
    assert.equal(
      harness.groups[1]!.tabs.some((tab) => tab.label === 'actions.ts'),
      true,
    )

    // Act: dispose terminal and release -> empty owned group 1 retires cleanly, leaving actions.ts in group 1
    terminal.dispose()
    await placement.release()

    // Assert: owned empty terminal group retired cleanly, leaving actions.ts in column 1 beside the separate chat part
    assert.equal(harness.groups.length, 2)
    assert.equal(
      harness.groups[0]!.tabs.some((tab) => tab.label === 'actions.ts'),
      true,
    )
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

    // Assert: group 1 stays because learner-notes.ts is inside it
    assert.equal(preserveHarness.groups.length, 2)
    assert.equal(
      preserveHarness.groups[0]!.tabs.some(
        (tab) => tab.label === 'learner-notes.ts',
      ),
      true,
    )
  } finally {
    await preserveHarness.close()
  }

  // Arrange: existing Application group already open -> prepareOutputTerminalPlace reuses it and release keeps it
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
    const countBefore = reuseHarness.groups.length
    const placement =
      await reuseHarness.reader.presentation.prepareOutputTerminalPlace!()
    await placement.finalizeAfterOpen()
    await placement.release()

    assert.equal(placement.viewColumn, 1)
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

// Value: protects=upgrade compatibility from Codebook 0.2.168.0 vertical `applicationGroupMarker` leftovers so an empty vertical (`orientation: 1`) group recorded before reload retires cleanly under 0.2.169.0; fails_when=changing default layout to horizontal breaks proportional leftover matching or leaves the 0.2.168.0 empty vertical group behind; no_claim=real VS Code extension host restart
test('an empty vertical applicationGroupMarker leftover from 0.2.168.0 still retires cleanly after upgrading', async () => {
  // Arrange: simulate reload after 0.2.168.0 left an empty vertical Application group in column 1 above learner file in column 2
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({
    orientation: 1,
    groups: [{ size: 420 }, { size: 420 }],
  })
  harness.focusMutableDraft('app.tsx', 2)
  harness.groups[0]!.tabs.splice(0)
  harness.groups[0]!.activeTab = undefined
  harness.groups[0]!.locked = true
  harness.applicationGroupMarkers.set('codebook.applicationGroup.v1', {
    version: 1,
    column: 1,
    count: 2,
    layout: { orientation: 1, groups: [{ size: 0.5 }, { size: 0.5 }] },
  })
  try {
    // Act: cold open of Study workspace in the upgraded session
    await harness.reader.open()

    // Assert: leftover vertical group retired cleanly and Study opened in side-by-side horizontal columns
    assert.equal(Reflect.get(Object(harness.editorLayout()), 'orientation'), 0)
    assert.equal(harness.reader.presentationState().state, 'open')
  } finally {
    await harness.close()
  }
})

// Value: protects=verified Cursor 3.34.8 and Devin 1.141.2 host-event traces for side-by-side `newGroupLeft` + two-phase unlocked editor terminal placement with chat both open and closed; fails_when=a committed trace loses `orientation: 0`, places the terminal into column 2 instead of column 1, or omits the `new-group-left` / `create-terminal-in-editor` / `lock-left-group` sequence; no_claim=VS Code host traces not yet recorded
test('committed Cursor 3.34.8 and Devin 1.141.2 side-by-side host traces confirm newGroupLeft and two-phase terminal placement in column 1', () => {
  const fixtures = [
    {
      file: 'cursor-side-by-side-terminal-chat-closed-cursor-3.34.8.jsonl',
      host: 'Cursor',
      expectedSplit: [832, 832],
      expectSourceInCol2: true,
    },
    {
      file: 'cursor-side-by-side-terminal-chat-open-cursor-3.34.8.jsonl',
      host: 'Cursor',
      expectedSplit: [448, 448],
      expectSourceInCol2: true,
    },
    {
      file: 'devin-side-by-side-terminal-chat-open-devin-1.141.2.jsonl',
      host: 'Devin',
      expectedSplit: [699, 699],
      expectSourceInCol2: true,
    },
    {
      file: 'devin-side-by-side-terminal-chat-closed-devin-1.141.2.jsonl',
      host: 'Devin',
      expectedSplit: [699, 699],
      expectSourceInCol2: false,
    },
  ] as const

  for (const fixture of fixtures) {
    // Arrange & Act
    const trace = readHostTrace(fixture.file)
    const markLabels = trace.marks.map((mark) => mark.label)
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
      const hasTerminal = Boolean(
        col1?.tabs.some((tab) => tab.input.kind === 'terminal'),
      )
      const hasCol2 = fixture.expectSourceInCol2
        ? Boolean(col2?.tabs.some((tab) => tab.label === 'actions.ts'))
        : Boolean(col2)
      return hasTerminal && hasCol2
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

    // Assert
    assert.equal(trace.header.host, fixture.host, fixture.file)
    assert.equal(markLabels.includes('new-group-left'), true, fixture.file)
    assert.equal(
      markLabels.includes('create-terminal-in-editor'),
      true,
      fixture.file,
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
      `${fixture.file}: terminal must open in column 1 beside column 2`,
    )
  }
})
