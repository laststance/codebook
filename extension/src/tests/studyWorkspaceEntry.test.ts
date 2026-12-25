import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { CodebookDiagnostic } from '../utils/formatCodebookDiagnostic'
import { textEditorFocusState } from '../utils/textEditorFocusState'

import {
  readerSeams,
  recordedReaderHarness,
  saveOneStopNodeHistory,
  workspaceHarness,
} from './studyWorkspaceHarness'
import {
  advanceClockUntil,
  advanceClockUntilSettled,
  enableFakeClock,
  resetFakeClock,
} from './utils/fakeClock'

for (const replaceWrappers of [false, true])
  test(`MCP-first App preparation reserves its own locked group and preserves both learner groups${replaceWrappers ? ' across native wrapper replacement' : ''}`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    await harness.reader.attach(harness.service)
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({
      orientation: 0,
      groups: [{ size: 3 }, { size: 2 }],
    })
    const first = harness.focusMutableDraft('first-notes.txt', 1),
      second = harness.focusMutableDraft('second-notes.txt', 2),
      firstInputs = harness.groups[0]!.tabs.map((tab) => tab.input),
      secondInputs = harness.groups[1]!.tabs.map((tab) => tab.input)
    if (replaceWrappers) harness.replaceGroupObjectsOnTabChanges()
    try {
      // Act
      const viewport = await harness.reader.presentation.createViewport(
        'owned-first',
        () => {},
        () => {},
        'normal',
      )

      // Assert
      assert.equal(harness.groups.length, 3)
      assert.equal(harness.groups[0]!.locked, true)
      assert.equal(harness.groups[0]!.tabs.length, 1)
      assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
      assert.deepEqual(
        harness.groups[1]!.tabs.map((tab) => tab.input),
        firstInputs,
      )
      assert.deepEqual(
        harness.groups[2]!.tabs.map((tab) => tab.input),
        secondInputs,
      )
      assert.equal(first.document.getText(), 'Original learner draft.\n')
      assert.equal(second.document.getText(), 'Original learner draft.\n')
      assert.equal(
        harness.groups[1]!.tabs.some((tab) => tab.isDirty),
        true,
      )
      assert.equal(
        harness.groups[2]!.tabs.some((tab) => tab.isDirty),
        true,
      )
      const commandsBeforeReuse = harness.commands.length
      await harness.reader.presentation.createViewport(
        'owned-second',
        () => {},
        () => {},
        'normal',
      )
      assert.equal(harness.groups.length, 3)
      assert.deepEqual(
        harness.commands
          .slice(commandsBeforeReuse)
          .filter(
            (command) =>
              command === 'workbench.action.newGroupLeft' ||
              command === 'workbench.action.lockEditorGroup',
          ),
        [],
      )
      // A superseded runtime cannot retire its successor's pane or group.
      viewport.close()
      assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
      await harness.reader.close()
      assert.equal(harness.groups.length, 2)
      assert.deepEqual(
        harness.groups[0]!.tabs.map((tab) => tab.input),
        firstInputs,
      )
      assert.deepEqual(
        harness.groups[1]!.tabs.map((tab) => tab.input),
        secondInputs,
      )
      assert.deepEqual(harness.editorLayout(), {
        orientation: 0,
        groups: [{ size: 3 }, { size: 2 }],
      })
    } finally {
      await harness.close()
    }
  })

for (const gesture of ['navigation-command', 'click'] as const)
  test(`a native Call Stack ${gesture} keeps its input and source visible beside the prepared App`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    await harness.reader.attach(harness.service)
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({ orientation: 1, groups: [{}] })
    harness.focusMutableDraft('learner-notes.txt', 1)
    try {
      await harness.reader.presentation.createViewport(
        'native-frame',
        () => {},
        () => {},
        'normal',
      )
      harness.pauseDebugger({ focusesEditorOnBreak: false })
      if (gesture === 'click') harness.focusView()

      // Act
      const source = harness.selectStackFrame('framework.ts', 1, gesture)
      assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
      assert.equal(
        harness.groups[0]!.activeTab?.input instanceof
          harness.editor.TabInputWebview,
        true,
      )
      await harness.revealApplicationPaneOverPausedFile()

      // Assert
      assert.equal(
        harness.groups[1]!.activeTab?.input instanceof
          harness.editor.TabInputText,
        true,
      )
      assert.equal(source.getText(), 'Original learner draft.\n')
      assert.equal(harness.keyboardOnBody(), false)
      assert.equal(harness.keyboardInView(), gesture === 'click')
      assert.equal(harness.groups[0]!.tabs.length, 1)
    } finally {
      await harness.close()
    }
  })

// protects=OCR-M5 (Cycle 0062 review): a repository run's Application preparation beside a focused preview that is no text editor (an image opened by one click) places the pane in its own group and keeps the image open, as an extension run's does (task 1); fails_when=the preparation refuses with the foreign-preview sentence, the pane replaces the image, or it stays a preview, whose place the editor gives to the file of the run's first stop
test('a repository run’s App preparation beside a focused image preview places the pane in its own group and keeps the image open', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  try {
    harness.focusMutableDraft('first-notes.txt', 1)
    const image = harness.addOpaqueTab('diagram.png', 1)
    image.isPreview = true
    harness.focusOpaqueTab(image)
    // Act
    const viewport = await harness.reader.presentation.createViewport(
      'image-preview-repository-run',
      () => {},
      () => {},
      'normal',
    )
    // Assert
    assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
    assert.equal(image.isPreview, false)
    assert.equal(
      harness.groups.find((group) => group.tabs.includes(image))?.viewColumn,
      2,
    )
    assert.deepEqual(harness.tabCloseRequests(), [])
    viewport.close()
  } finally {
    await harness.close()
  }
})

test('an existing App lease is reusable while an unrelated native layout read remains pending', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
  harness.focusMutableDraft('source.txt', 1)
  let arranging: Promise<unknown> | undefined,
    successor: Promise<unknown> | undefined,
    release = (): void => {}
  try {
    await harness.reader.presentation.createViewport(
      'first',
      () => {},
      () => {},
      'normal',
    )
    const held = harness.holdNextCommand('vscode.getEditorLayout')
    release = held.release
    arranging = harness.reader.arrangeRepository(new AbortController().signal)
    await held.started
    const commandsBeforeReuse = [...harness.commands]
    let acquired = false

    // Act
    successor = Promise.resolve(
      harness.reader.presentation.createViewport(
        'second',
        () => {},
        () => {},
        'normal',
      ),
    ).then(() => {
      acquired = true
    })
    await waitUntil(
      () => acquired,
      'existing App acquisition without joining layout',
      1_000,
    )

    // Assert
    assert.equal(acquired, true)
    assert.deepEqual(harness.commands, commandsBeforeReuse)
    assert.equal(harness.groups.length, 3)
    assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
  } finally {
    release()
    await Promise.allSettled([arranging, successor])
    await harness.close()
  }
})

test('Close releases the owned App while its preparation waits for native chat command discovery', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
  const source = harness.focusMutableDraft('original.txt', 1),
    chat = harness.addSeparateEditorPart()
  chat.focusTab()
  let releaseCatalog = (): void => {},
    enterCatalog = (): void => {},
    preparing: Promise<unknown> | undefined
  const catalog = new Promise<void>((resolve) => {
      releaseCatalog = resolve
    }),
    entered = new Promise<void>((resolve) => {
      enterCatalog = resolve
    }),
    getCommands = harness.editor.commands.getCommands
  context.mock.method(harness.editor.commands, 'getCommands', async () => {
    enterCatalog()
    await catalog
    return getCommands()
  })
  try {
    preparing = Promise.resolve(
      harness.reader.presentation.createViewport(
        'catalog-wait',
        () => {},
        () => {},
        'normal',
      ),
    )
    const refused = assert.rejects(preparing, /study workspace was closed/)
    await entered
    const commandsBeforeClose = harness.commands.length
    let closed = false

    // Act: discovery has issued no keyboard command and cannot hold the layout queue against Close.
    const closing = harness.reader.close().then(() => {
      closed = true
    })
    await waitUntil(
      () => closed,
      'Close before chat discovery returns',
      1_000,
    ).catch(() => undefined)
    const closedBeforeDiscovery = closed
    releaseCatalog()
    await Promise.all([closing, refused])

    // Assert
    assert.equal(closedBeforeDiscovery, true)
    assert.equal(harness.panelColumn('codebook.scopedBrowser'), undefined)
    assert.equal(harness.groups.length, 3)
    assert.equal(source.document.getText(), 'Original learner draft.\n')
    assert.equal(source.tab.isDirty, true)
    assert.deepEqual(
      harness.commands
        .slice(commandsBeforeClose)
        .filter((command) => command === 'composer.focusComposer'),
      [],
    )
  } finally {
    releaseCatalog()
    await preparing?.catch(() => undefined)
    context.mock.restoreAll()
    await harness.close()
  }
})

for (const cancellation of ['before reservation', 'after allocation'] as const)
  test(`cancelling App preparation ${cancellation} leaves original groups and creates no viewport`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    await harness.reader.attach(harness.service)
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    const first = harness.focusMutableDraft('first.txt', 1),
      second = harness.focusMutableDraft('second.txt', 2),
      abort = new AbortController(),
      held =
        cancellation === 'after allocation'
          ? harness.holdNextCommand('workbench.action.lockEditorGroup')
          : undefined
    try {
      if (!held) abort.abort(new Error('Preparation cancelled.'))

      // Act
      const preparing = Promise.resolve(
          harness.reader.presentation.createViewport(
            'cancelled',
            () => {},
            () => {},
            'normal',
            abort.signal,
          ),
        ),
        refused = assert.rejects(preparing, /Preparation cancelled\./)
      if (held) {
        await held.started
        assert.equal(harness.groups.length, 3)
        abort.abort(new Error('Preparation cancelled.'))
        held.release()
      }
      await refused

      // Assert
      assert.equal(harness.groups.length, 2)
      assert.equal(harness.panelColumn('codebook.scopedBrowser'), undefined)
      assert.equal(first.document.getText(), 'Original learner draft.\n')
      assert.equal(second.document.getText(), 'Original learner draft.\n')
      assert.deepEqual(
        harness.groups.map((group) => group.locked ?? false),
        [false, false],
      )
    } finally {
      held?.release()
      await harness.close()
    }
  })

test('a learner-adopted App group keeps its document and layout when background reveal is refused and the reader closes', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({
    orientation: 0,
    groups: [{ size: 3 }, { size: 2 }],
  })
  harness.focusMutableDraft('original.txt', 1)
  try {
    await harness.reader.presentation.createViewport(
      'adopted',
      () => {},
      () => {},
      'normal',
    )
    const adopted = harness.focusMutableDraft('adopted.txt', 1),
      retainedLayout = harness.editorLayout()

    // Act
    await assert.rejects(
      harness.revealApplicationPaneOverPausedFile(),
      /Application ownership changed/,
    )
    assert.equal(harness.keyboardOnBody(), false)
    assert.equal(
      harness.editor.window.activeTextEditor?.document.uri.toString(),
      adopted.document.uri.toString(),
    )
    await harness.reader.close()

    // Assert
    assert.equal(harness.groups.length, 3)
    assert.equal(
      harness.groups[0]!.activeTab?.input instanceof
        harness.editor.TabInputText,
      true,
    )
    assert.equal(adopted.document.getText(), 'Original learner draft.\n')
    assert.equal(adopted.tab.isDirty, true)
    assert.deepEqual(harness.editorLayout(), retainedLayout)
  } finally {
    await harness.close()
  }
})

test('an ambiguous duplicate App tab stays visible and receives no background reveal of the earlier panel', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.focusMutableDraft('original.txt', 1)
  try {
    await harness.reader.presentation.createViewport(
      'duplicate-app',
      () => {},
      () => {},
      'normal',
    )
    const replacement = harness.editor.window.createWebviewPanel(
      'codebook.scopedBrowser',
      'Other Application',
      { viewColumn: 1, preserveFocus: false },
    )
    replacement.reveal(1, false)
    const revealsBefore = harness.panelReveals()

    // Act
    await assert.rejects(
      harness.revealApplicationPaneOverPausedFile(),
      /Application ownership changed/,
    )

    // Assert
    assert.deepEqual(harness.panelReveals(), revealsBefore)
    assert.equal(replacement.visible, true)
    assert.equal(replacement.active, true)
    assert.equal(harness.keyboardOnBody(), false)
  } finally {
    await harness.close()
  }
})

test('failed App focus grants no cleanup authority over a newly reported group without an observed identity', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
  const source = harness.focusMutableDraft('original.txt', 1)
  // The learner's notes in the second group are the active editor, so the preparation focuses the first group before it allocates (row 612: an active first group is not focused at all).
  harness.focusMutableDraft('learner-notes.txt', 2)
  const held = harness.holdNextCommand('workbench.action.focusFirstEditorGroup')
  let preparing: Promise<unknown> | undefined
  try {
    preparing = Promise.resolve(
      harness.reader.presentation.createViewport(
        'failed-focus',
        () => {},
        () => {},
        'normal',
      ),
    )
    const refused = assert.rejects(preparing, /Native layout command failed/)
    await held.started
    // An SDK group that the ownership observer has not seen remains foreign, even when it is empty.
    const foreign = { viewColumn: 3, tabs: [] }
    harness.groups.push(foreign)
    harness.failNextCommand('workbench.action.focusFirstEditorGroup')

    // Act
    held.release()
    await refused

    // Assert
    assert.equal(harness.groups.includes(foreign), true)
    assert.equal(harness.groups.length, 3)
    assert.equal(harness.panelColumn('codebook.scopedBrowser'), undefined)
    assert.equal(source.document.getText(), 'Original learner draft.\n')
    assert.equal(harness.keyboardOnBody(), false)
  } finally {
    held.release()
    await preparing?.catch(() => undefined)
    await harness.close()
  }
})

for (const entry of ['idle Live selection', 'cold Live reopening'])
  test(`starting a run after ${entry} preserves the separate chat keyboard without rearranging its prepared panes`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    await harness.reader.attach(harness.service)
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
    harness.groups.at(-1)!.tabs = []
    harness.groups.at(-1)!.activeTab = undefined
    const chat = harness.addSeparateEditorPart()
    harness.replaceGroupObjectsOnTabChanges()
    try {
      harness.focusMutableDraft('actions.ts', 1)
      await harness.reader.open()
      const overview = harness.reader.presentationState()
      assert.equal(overview.reader.contentTab, 'overview')
      assert.equal(overview.panes.contextColumn, 3)
      chat.focusTab()
      await harness.reader.returnToCurrent({
        presentationId: overview.presentationId,
        expectedRevision: overview.reader.contentRevision,
      })
      assert.equal(chat.focused(), true)
      // Reopening the explicitly selected Live screen must prepare it before any run exists too.
      if (entry === 'cold Live reopening') {
        await harness.reader.close()
        await harness.reader.open()
      }
      const prepared = harness.reader.presentationState()
      chat.focusTab()
      const commandsBeforeStart = harness.commands.length,
        sourcesBeforeStart = harness.textDocumentShows().length

      // Act
      harness.service.start({
        instanceId: harness.service.instanceId,
        profile: 'repository-browser',
        configuration: harness.configuration,
        key: randomUUID(),
      })
      await [...harness.service.records.values()][0]!.preparation
      await readerSeams(harness).refresh()

      // Assert
      assert.equal(prepared.reader.contentTab, 'live')
      assert.equal(prepared.reader.followingCurrentRun, true)
      assert.equal(prepared.layoutConfirmed, true)
      assert.equal(prepared.panes.appColumn, 1)
      assert.equal(prepared.panes.sourceColumn, 2)
      assert.equal(prepared.panes.contextColumn, undefined)
      assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
      assert.equal(chat.focused(), true)
      assert.deepEqual(
        harness
          .textDocumentShows()
          .slice(sourcesBeforeStart)
          .filter((shown) => !shown.preserveFocus),
        [],
      )
      assert.deepEqual(
        harness.commands
          .slice(commandsBeforeStart)
          .filter(
            (command) =>
              command === 'vscode.setEditorLayout' ||
              command === 'workbench.action.focusFirstEditorGroup',
          ),
        [],
      )
    } finally {
      await harness.close()
    }
  })

// Value: protects=the Study composition of a reader whose explicit Live intent was spent: the learner's Return to the current run asked for the Live composition before any run, a run then started and was stopped by the Close, and the next Open of that stopped run arranges the Study as for any stopped run, with its Study pane; fails_when=the Return's intent never ends, so every later Open that follows the current run arranges the Live composition without the Study pane, also for a run that stopped long ago (Cycle 0046 OCR1-8); why_new=Cycle 0046 OCR1-8; seam=workspaceHarness with the controlled runtime (the service's start and its preparation), readerSeams stopOwnTimer and refresh, the reader's open, returnToCurrent and close, presentationState
test('an Open after a Return to the current run whose run then started and stopped arranges the Study composition with its Study pane again', async () => {
  // Arrange: the learner opened the Study and returned it to the current run before any run existed; a run then started, and the Close stopped it.
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.groups.at(-1)!.tabs = []
  harness.groups.at(-1)!.activeTab = undefined
  try {
    harness.focusMutableDraft('actions.ts', 1)
    await harness.reader.open()
    const overview = harness.reader.presentationState()
    await harness.reader.returnToCurrent({
      presentationId: overview.presentationId,
      expectedRevision: overview.reader.contentRevision,
    })
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })
    const run = [...harness.service.records.values()][0]!
    await run.preparation
    await readerSeams(harness).refresh()
    await harness.reader.close()

    // Act
    await harness.reader.open()

    // Assert: the run is stopped, and the Open arranged the Study composition with its Study pane.
    const reopened = harness.reader.presentationState()
    assert.deepEqual(
      {
        runStopped: run.stopped,
        followingCurrentRun: reopened.reader.followingCurrentRun,
        contextColumn: reopened.panes.contextColumn,
        studyPaneColumn: harness.panelColumn('codebook.studyContext'),
      },
      {
        runStopped: true,
        followingCurrentRun: true,
        contextColumn: 3,
        studyPaneColumn: 3,
      },
    )
  } finally {
    await harness.close()
  }
})

test('Close during Live preparation keeps its keyboard settlement without an obsolete return to the separate chat', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.groups.at(-1)!.tabs = []
  harness.groups.at(-1)!.activeTab = undefined
  const chat = harness.addSeparateEditorPart()
  let releaseArrangement = (): void => {}
  try {
    harness.focusMutableDraft('actions.ts', 1)
    await harness.reader.open()
    chat.focusTab()
    const state = harness.reader.presentationState(),
      arrangement = harness.holdNextLayoutResponse()
    releaseArrangement = arrangement.release
    const returning = harness.reader.returnToCurrent({
        presentationId: state.presentationId,
        expectedRevision: state.reader.contentRevision,
      }),
      refused = assert.rejects(returning, /workspace was closed/)
    await arrangement.started
    const commandsBeforeClose = harness.commands.length

    // Act
    const closing = harness.reader.close()
    arrangement.release()
    await refused
    await closing

    // Assert
    assert.equal(harness.reader.presentationState().state, 'closed')
    assert.deepEqual(
      harness.commands
        .slice(commandsBeforeClose)
        .filter((command) => command === 'composer.focusComposer'),
      [],
    )
  } finally {
    releaseArrangement()
    await harness.close()
  }
})

test('Close while Live return waits for a Node preview leaves the closed reader revision unchanged', async () => {
  // Arrange
  const harness = await workspaceHarness()
  readerSeams(harness).stopOwnTimer()
  let releasePreview = (): void => {}
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.open()
    harness.receiveContext({
      type: 'node-history',
      revision: harness.postedMessages().at(-1)!.revision,
      studyId: history.studyId,
    })
    await waitUntil(
      () =>
        harness.reader.inspect().view?.nodeHistory?.header.studyId ===
          history.studyId && !harness.reader.inspect().view?.loading,
      'the selected Node history is ready',
      1_000,
    )
    const preview = harness.holdNextTabCloseResponse(),
      state = harness.reader.presentationState()
    releasePreview = preview.release
    const returning = harness.reader
      .returnToCurrent({
        presentationId: state.presentationId,
        expectedRevision: state.reader.contentRevision,
      })
      .then(
        () => 'completed',
        () => 'cancelled',
      )
    await preview.started

    // Act
    await harness.reader.close()
    const closedRevision =
      harness.reader.presentationState().reader.contentRevision
    preview.release()
    const outcome = await returning

    // Assert
    assert.equal(outcome, 'cancelled')
    assert.equal(harness.reader.presentationState().state, 'closed')
    assert.equal(
      harness.reader.presentationState().reader.contentRevision -
        closedRevision,
      0,
    )
  } finally {
    releasePreview()
    await harness.close()
  }
})

for (const newerAction of [
  'Close',
  'a new source choice',
  'a same-source selection',
  'another window',
])
  test(`Live return waiting for the native command catalog preserves ${newerAction}`, async (context) => {
    // Arrange
    const harness = await workspaceHarness(false)
    await harness.reader.attach(harness.service)
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
    harness.groups.at(-1)!.tabs = []
    harness.groups.at(-1)!.activeTab = undefined
    const chat = harness.addSeparateEditorPart()
    let releaseCatalog = (): void => {},
      enteredCatalog = (): void => {}
    const catalogEntered = new Promise<void>((resolve) => {
        enteredCatalog = resolve
      }),
      catalog = new Promise<void>((resolve) => {
        releaseCatalog = resolve
      })
    try {
      harness.focusMutableDraft('actions.ts', 1)
      await harness.reader.open()
      chat.focusTab()
      const originalCommands = harness.editor.commands.getCommands
      context.mock.method(harness.editor.commands, 'getCommands', async () => {
        enteredCatalog()
        await catalog
        return originalCommands()
      })
      const state = harness.reader.presentationState(),
        returning = harness.reader
          .returnToCurrent({
            presentationId: state.presentationId,
            expectedRevision: state.reader.contentRevision,
          })
          .then(
            () => 'completed',
            () => 'cancelled',
          )
      await catalogEntered
      const commandsBeforeChoice = harness.commands.length

      // Act
      if (newerAction === 'Close') await harness.reader.close()
      else if (newerAction === 'a new source choice')
        harness.focusMutableDraft('newer-choice.ts', 1)
      else if (newerAction === 'a same-source selection') {
        // Dedicated App preparation can finish on App; genuine source input must select the retained visible source first.
        const source = harness.editor.window.visibleTextEditors.find(
          (editor) =>
            editor.document.uri.toString() ===
              harness.reader.inspect().sourceUri &&
            editor.viewColumn ===
              harness.reader.presentationState().panes.sourceColumn,
        )
        assert.ok(source)
        harness.focusExistingSource(source)
        harness.changeFocusedSourceSelection(46)
      } else harness.changeWindowFocus(false)
      releaseCatalog()
      const outcome = await returning

      // Assert
      assert.equal(outcome, newerAction === 'Close' ? 'cancelled' : 'completed')
      assert.deepEqual(
        harness.commands
          .slice(commandsBeforeChoice)
          .filter((command) => command === 'composer.focusComposer'),
        [],
      )
      if (newerAction === 'Close')
        assert.equal(harness.reader.presentationState().state, 'closed')
      else if (newerAction === 'a new source choice') {
        assert.equal(chat.focused(), false)
        assert.equal(
          harness
            .focusedSource()
            ?.document.uri.path.endsWith('/newer-choice.ts'),
          true,
        )
      } else if (newerAction === 'a same-source selection')
        assert.equal(harness.focusedSource()?.selections[0]?.active.line, 46)
    } finally {
      releaseCatalog()
      context.mock.restoreAll()
      await harness.close()
    }
  })

// Value: protects=what the agent reads when the learner closes the Study workspace while the agent's Return Current runs: the Close retired the reader the agent named (its lifetime and presentation identity), so the Return refuses as an identity that ended before it is refused, and the agent rediscovers the reader; fails_when=returnToCurrent goes on to ask for a displayed source after the Close and refuses with EVIDENCE_UNAVAILABLE "Current source is not displayed in the native reader. Inspect its error and retry explicitly.", an error the Close did not make; why_new=Cycle 0046 row 697 (a closed Study, reached by a Close during the Return); seam=workspaceHarness with Cursor's chat part, the reader's returnToCurrent held at the native command catalog (getCommands), and Close
test('a Return Current during which the learner closes the Study workspace refuses because the named reader lifetime ended, not for a source error', async (context) => {
  // Arrange: the Study is open beside Cursor's chat; the Return waits for the editor's command catalog.
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.groups.at(-1)!.tabs = []
  harness.groups.at(-1)!.activeTab = undefined
  const chat = harness.addSeparateEditorPart()
  let releaseCatalog = (): void => {},
    enteredCatalog = (): void => {}
  const catalogEntered = new Promise<void>((resolve) => {
      enteredCatalog = resolve
    }),
    catalog = new Promise<void>((resolve) => {
      releaseCatalog = resolve
    })
  try {
    harness.focusMutableDraft('actions.ts', 1)
    await harness.reader.open()
    chat.focusTab()
    const originalCommands = harness.editor.commands.getCommands
    context.mock.method(harness.editor.commands, 'getCommands', async () => {
      enteredCatalog()
      await catalog
      return originalCommands()
    })
    const state = harness.reader.presentationState(),
      returning = harness.reader
        .returnToCurrent({
          presentationId: state.presentationId,
          expectedRevision: state.reader.contentRevision,
        })
        .then(
          () => 'completed',
          (error: unknown) => ({
            code: Reflect.get(Object(error), 'code'),
            message: Reflect.get(Object(error), 'message'),
          }),
        )
    await catalogEntered

    // Act
    await harness.reader.close()
    releaseCatalog()
    const outcome = await returning

    // Assert
    assert.deepEqual(outcome, {
      code: 'PRESENTATION_INSTANCE_GONE',
      message: 'The named reader lifetime has ended.',
    })
  } finally {
    releaseCatalog()
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=a Return Current that arranged the Live panes beside Cursor's chat when the editor rejects the chat's focus command at the Return's end: the Return still answers with its Live arrangement, and the rejection does not become the Return's failure; fails_when=the give-back to the chat in the Return's finally is awaited without a catch, so the rejected Focus Agent turns the arranged Return into a failure with "Native layout command failed" (Cycle 0046 OCR1-5); why_new=Cycle 0046 OCR1-5; seam=workspaceHarness with Cursor's chat part and its focusTab, failNextCommand('composer.focusComposer'), the reader's open and returnToCurrent, presentationState
test('a Return Current beside Cursor’s chat whose Focus Agent the editor rejects at the end still answers with its Live arrangement', async () => {
  // Arrange: the Study is open beside Cursor's chat, which has the keyboard; the editor will reject the chat's focus command.
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.groups.at(-1)!.tabs = []
  harness.groups.at(-1)!.activeTab = undefined
  const chat = harness.addSeparateEditorPart()
  try {
    harness.focusMutableDraft('actions.ts', 1)
    await harness.reader.open()
    chat.focusTab()
    harness.failNextCommand('composer.focusComposer')
    const state = harness.reader.presentationState()

    // Act
    const answer = await harness.reader
      .returnToCurrent({
        presentationId: state.presentationId,
        expectedRevision: state.reader.contentRevision,
      })
      .then(
        () => 'returned',
        (error: unknown) => String(error),
      )

    // Assert: the Return answered, Focus Agent was asked once, and the Live arrangement stands confirmed.
    const after = harness.reader.presentationState()
    assert.deepEqual(
      {
        answer,
        focusAgentRuns: harness.commands.filter(
          (command) => command === 'composer.focusComposer',
        ).length,
        contentTab: after.reader.contentTab,
        layoutConfirmed: after.layoutConfirmed,
        appColumn: after.panes.appColumn,
      },
      {
        answer: 'returned',
        focusAgentRuns: 1,
        contentTab: 'live',
        layoutConfirmed: true,
        appColumn: 1,
      },
    )
  } finally {
    await harness.close()
  }
})

test('first Study entry from one editor group keeps empty Context separate from the application', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  const draft = harness.addForeignDraft(1)
  try {
    // Act
    await harness.reader.open()

    // Assert
    assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
    assert.equal(harness.panelColumn('codebook.studyContext'), 3)
    assert.deepEqual(harness.editorLayout(), {
      orientation: 0,
      groups: [{ size: 0.35 }, { size: 0.35 }, { size: 0.3 }],
    })
    assert.equal(harness.groups[0]!.tabs.includes(draft), true)
    assert.equal(draft.isDirty, true)
    assert.equal(harness.reader.inspect().view!.errors.length, 0)
    assert.equal(harness.runtimes.length, 0)
  } finally {
    await harness.close()
  }
})

test('cold Wiki entry reserves a second main pane without treating the separate chat part as its destination', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
  const chat = harness.addSeparateEditorPart(),
    draft = harness.focusMutableDraft()
  try {
    // Act
    await harness.reader.arrangeRepository(new AbortController().signal)

    // Assert
    assert.equal(harness.groups.length, 3)
    assert.deepEqual(harness.groups[1]!.tabs, [])
    assert.equal(harness.groups[2]!.tabs.includes(chat.tab), true)
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.equal(harness.runtimes.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's file in front of the first group while a cold Wiki layout borrows that group's focus beside another editor part to measure the main editor: a newer selection or edit there during the borrow refuses the layout through the reader's focus receipt and stays as the learner made it, with the keyboard, and an unchanged borrow leaves that file the keyboard; fails_when=the borrow takes the learner's newer selection or edit for its own and restores the old reading position over it; why_new=Cycle 0046 row 663 (rework: the chat part has the keyboard now, so the measurement still borrows the first group; from original-notes.txt in front of the second group, the origin these tests had, the measurement borrows nothing, so their unchanged case no longer gives that file its keyboard back after a borrow: it never left it, see studyWorkspaceFocus's tests from the learner's file in the second group); seam=workspaceHarness with addSeparateEditorPart and its focus, focusMutableDraft in columns 1 and 2, holdNextPrimaryFocusResponse and holdNextCommand on the layout read
for (const boundary of [
  'layout measurement',
  'primary focus response',
] as const)
  for (const interaction of ['selection', 'edit', 'none'] as const)
    test(
      interaction === 'none'
        ? `cold Wiki scope from the chat leaves the borrowed first group's file the keyboard after unchanged ${boundary}`
        : `cold Wiki scope preserves a newer primary ${interaction} during ${boundary}`,
      async () => {
        // Arrange: the chat part has the keyboard; primary-notes.txt is in front of the first group and original-notes.txt of the second.
        const harness = await workspaceHarness(false)
        harness.useNativeLayout({
          orientation: 0,
          groups: [{ size: 490 }, { size: 490 }],
        })
        const chat = harness.addSeparateEditorPart()
        const primary = harness.focusMutableDraft('primary-notes.txt', 1),
          original = harness.focusMutableDraft('original-notes.txt', 2)
        chat.focus()
        // The reader's own focus receipts, as RepositoryReader.open hands them over: a refusal they show as the learner's change leaves the keyboard where the learner has it.
        const receipts: ReturnType<typeof harness.retainRepositoryFocus>[] = []
        const focus = {
          begin(): void {},
          retainCurrentFocus(
            acquire?: Parameters<typeof harness.retainRepositoryFocus>[0],
          ) {
            const receipt = harness.retainRepositoryFocus(acquire)
            receipts.push(receipt)
            return receipt
          },
        }
        const firstRead =
          boundary === 'primary focus response'
            ? harness.holdNextPrimaryFocusResponse()
            : harness.holdNextCommand('vscode.getEditorLayout')
        const opening = harness.reader.arrangeRepository(
          new AbortController().signal,
          undefined,
          focus,
        )
        void opening.catch(() => undefined)
        let releaseMeasured = (): void => {}
        try {
          await firstRead.started
          const measured =
            boundary === 'primary focus response'
              ? firstRead
              : harness.holdNextCommand('vscode.getEditorLayout')
          releaseMeasured = measured.release
          if (boundary === 'layout measurement') {
            firstRead.release()
            await measured.started
          }
          assert.equal(
            harness.focusedSource()?.document.uri.toString(),
            primary.document.uri.toString(),
          )

          // Act
          if (interaction === 'selection')
            primary.editor.selections = [
              {
                anchor: primary.editor.selections[0]!.active.with(27, 0),
                active: primary.editor.selections[0]!.active.with(27, 0),
              },
            ]
          if (interaction === 'edit')
            primary.replaceContent('New learner text.\n')
          measured.release()

          // Assert
          if (interaction === 'none') {
            await opening
            assert.equal(
              harness.focusedSource()?.document.uri.toString(),
              primary.document.uri.toString(),
            )
          } else {
            // The reader's receipt sees the learner's newer selection or edit first, as in RepositoryReader.open.
            await assert.rejects(opening, {
              message:
                'Native focus changed during repository navigation; the newer learner focus was preserved.',
            })
            assert.equal(
              harness.focusedSource()?.document.uri.toString(),
              primary.document.uri.toString(),
            )
            assert.equal(
              primary.editor.selections[0]!.active.line,
              interaction === 'selection' ? 27 : 22,
            )
            assert.equal(
              primary.document.getText(),
              interaction === 'edit'
                ? 'New learner text.\n'
                : 'Original learner draft.\n',
            )
          }
          assert.equal(
            harness.commands.includes('vscode.setEditorLayout'),
            false,
          )
          assert.deepEqual(chat.layout(), {
            orientation: 1,
            groups: [{ size: 743 }],
          })
          assert.equal(original.document.getText(), 'Original learner draft.\n')
          assert.equal(harness.runtimes.length, 0)
        } finally {
          firstRead.release()
          releaseMeasured()
          await opening.catch(() => undefined)
          for (const receipt of receipts) receipt.dispose()
          await harness.close()
        }
      },
    )

test('first Study entry reserves all three main panes when a separate chat part already occupies a global column', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
  const chat = harness.addSeparateEditorPart(),
    draft = harness.focusMutableDraft()
  try {
    // Act
    await harness.reader.open()

    // Assert
    assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
    assert.equal(harness.panelColumn('codebook.studyContext'), 3)
    assert.equal(harness.groups.length, 4)
    assert.equal(harness.groups[3]!.tabs.includes(chat.tab), true)
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
    assert.equal(draft.tab.isDirty, true)
    assert.equal(harness.reader.inspect().view!.errors.length, 0)
    assert.equal(harness.runtimes.length, 0)
  } finally {
    await harness.close()
  }
})

test('a second cold Open Study reports busy without creating Context before the first native reservation completes', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
  const chat = harness.addSeparateEditorPart(),
    draft = harness.focusMutableDraft()
  const held = harness.holdNextCommand('vscode.getEditorLayout'),
    first = harness.reader.open()
  let second: Promise<unknown> | undefined
  const refreshProgress = harness.reader['refreshProgress'].bind(harness.reader)
  try {
    await held.started
    let prepared = (): void => {}
    const preparation = new Promise<void>((resolve) => {
      prepared = resolve
    })
    harness.reader['refreshProgress'] = async (): Promise<void> => {
      await refreshProgress()
      prepared()
    }

    // Act
    second = harness.reader.open().catch((error) => error)
    await Promise.race([preparation, second])
    await new Promise<void>((resolve) => setImmediate(resolve))

    // Assert
    assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
    assert.equal(harness.reader.inspect().sourceUri, undefined)
    assert.deepEqual(harness.editorLayout(), {
      orientation: 0,
      groups: [{}, {}],
    })
    assert.equal(harness.groups.length, 3)
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    const duplicate = await second
    assert.ok(duplicate instanceof Error && 'code' in duplicate)
    assert.equal(duplicate.code, 'BUSY')
    held.release()
    await first
    assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
    assert.equal(harness.panelColumn('codebook.studyContext'), 3)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.equal(harness.groups[3]!.tabs.includes(chat.tab), true)
    assert.equal(harness.runtimes.length, 0)
  } finally {
    held.release()
    await Promise.allSettled([first, second])
    harness.reader['refreshProgress'] = refreshProgress
    await harness.close()
  }
})

test('a duplicate Open Study during initialization reports busy while the first entry remains usable', async () => {
  // Arrange
  const harness = await workspaceHarness(false),
    initialize = harness.reader['initialize'].bind(harness.reader)
  let release = (): void => {},
    initializeCalls = 0
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  harness.reader['initialize'] = async (): Promise<void> => {
    initializeCalls++
    await held
    await initialize()
  }
  const first = harness.reader.open()
  let second: Promise<unknown> | undefined
  try {
    // Act
    second = harness.reader.open().catch((error) => error)
    await new Promise<void>((resolve) => setImmediate(resolve))

    // Assert
    assert.equal(initializeCalls, 1)
    assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
    const duplicate = await second
    assert.ok(duplicate instanceof Error && 'code' in duplicate)
    assert.equal(duplicate.code, 'BUSY')
    release()
    await first
    assert.equal(harness.reader.inspect().opened, true)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(harness.runtimes.length, 0)
  } finally {
    release()
    await Promise.allSettled([first, second])
    harness.reader['initialize'] = initialize
    await harness.close()
  }
})

// Value: protects=a cancelled Open Study reporting its own cancellation while it waits for an abandoned first entry; fails_when=the wait reports busy for a waiter whose own request was cancelled; why_new=Cycle 0034 O2 tests cover the release and the bound, not a cancelled waiter; seam=none
test('an Open Study cancelled while it waits for an abandoned first entry leaves with its own cancellation instead of reporting busy', async () => {
  // Arrange: the first entry was abandoned inside a native layout call that ignores cancellation, and a second entry waits for it.
  const harness = await workspaceHarness(false)
  const entry = harness.holdNextCommand('vscode.getEditorLayout'),
    abandonedEntry = new AbortController(),
    waitingEntry = new AbortController()
  const first = harness.reader
    .open(abandonedEntry.signal)
    .catch((error: unknown) => error)
  let second: Promise<unknown> | undefined
  try {
    await entry.started
    abandonedEntry.abort(new Error('First entry abandoned'))
    second = harness.reader
      .open(waitingEntry.signal)
      .catch((error: unknown) => error)
    await new Promise<void>((resolve) => setImmediate(resolve))

    // Act: the abandoned entry stays held, so only the waiter's own cancellation can settle it before the next macrotask.
    waitingEntry.abort(new Error('Second entry cancelled'))
    const outcome = await Promise.race([
      second,
      new Promise<string>((resolve) =>
        setImmediate(() => resolve('still waiting for the abandoned entry')),
      ),
    ])

    // Assert
    // The waiter leaves on its own cancellation, not when the five-second wait for the abandoned entry runs out.
    assert.equal(String(outcome), 'Error: Second entry cancelled')
  } finally {
    entry.release()
    await Promise.allSettled([first, second])
    await harness.close()
  }
})

// Value: protects=Open Study refusing to run beside a presentation change that began while it waited for an abandoned first entry; fails_when=open() checks idleness only before that wait; why_new=Cycle 0044 (0034-C5); seam=returningCurrent set as a presentation change would set it
test('an Open Study waiting for an abandoned first entry is refused when a presentation change starts during the wait', async () => {
  // Arrange: the first entry was abandoned inside a native layout call that ignores cancellation, and a second entry waits for it.
  const harness = await workspaceHarness(false)
  const entry = harness.holdNextCommand('vscode.getEditorLayout'),
    abandonedEntry = new AbortController()
  const first = harness.reader
    .open(abandonedEntry.signal)
    .catch((error: unknown) => error)
  let second: Promise<unknown> | undefined
  try {
    await entry.started
    abandonedEntry.abort(new Error('First entry abandoned'))
    second = harness.reader.open().catch((error: unknown) => error)
    await new Promise<void>((resolve) => setImmediate(resolve))

    // Act: a presentation change starts while the second entry waits, then the abandoned entry finishes.
    harness.reader['returningCurrent'] = 'learner'
    entry.release()
    const outcome = await second

    // Assert
    assert.ok(outcome instanceof Error && 'code' in outcome)
    assert.equal(outcome.code, 'PRESENTATION_UNAVAILABLE')
  } finally {
    harness.reader['returningCurrent'] = undefined
    entry.release()
    await Promise.allSettled([first, second])
    await harness.close()
  }
})

test('a failed cold initialization allows the next explicit Open Study to retry', async () => {
  // Arrange
  const harness = await workspaceHarness(false),
    initialize = harness.reader['initialize'].bind(harness.reader)
  harness.reader['initialize'] = async () => {
    throw new Error('Learning storage is temporarily unavailable.')
  }
  try {
    // Act
    await assert.rejects(
      harness.reader.open(),
      /Learning storage is temporarily unavailable/,
    )
    harness.reader['initialize'] = initialize
    await harness.reader.open()

    // Assert
    assert.equal(harness.reader.inspect().opened, true)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(harness.runtimes.length, 0)
  } finally {
    harness.reader['initialize'] = initialize
    await harness.close()
  }
})

test('background refresh cannot open captured source into Application before cold Study reserves its panes', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
  const chat = harness.addSeparateEditorPart(),
    draft = harness.focusMutableDraft()
  const arrange = harness.reader['arrange'].bind(harness.reader)
  let refreshed = false
  harness.reader['arrange'] = async (
    ...arguments_: Parameters<typeof arrange>
  ): Promise<void> => {
    // Run the ordinary polling callback after admission but before the initial native reservation.
    if (!refreshed) {
      refreshed = true
      await harness.reader['refresh']()
    }
    return arrange(...arguments_)
  }
  try {
    // Act
    await harness.reader.open()
    // Assert
    assert.deepEqual(
      { ...harness.reader.presentationState().panes },
      { appColumn: 1, sourceColumn: 2, contextColumn: 3 },
    )
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    assert.equal(harness.runtimes.length, 0)
  } finally {
    harness.reader['arrange'] = arrange
    await harness.close()
  }
})

test('first Study cannot confirm a learner source move that covers Application during final arrangement', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}, {}] })
  const arrange = harness.reader['arrange'].bind(harness.reader)
  harness.reader['arrange'] = async (
    ...arguments_: Parameters<typeof arrange>
  ): Promise<void> => {
    // The source is rendered before the final grid receipt; a learner move must not become successful placement.
    harness.moveSource(1)
    return arrange(...arguments_)
  }
  try {
    // Act
    await harness.reader.open()
    // Assert
    assert.deepEqual(
      { ...harness.reader.presentationState().panes },
      { appColumn: 1, sourceColumn: 1, contextColumn: 3 },
    )
    assert.equal(harness.reader.presentationState().layoutConfirmed, false)
    assert.equal(harness.runtimes.length, 0)
  } finally {
    harness.reader['arrange'] = arrange
    await harness.close()
  }
})

test('first Study entry waits for its explanation focus before confirming the final native layout', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
  const chat = harness.addSeparateEditorPart(),
    draft = harness.focusMutableDraft()
  harness.deferPanelFocus('codebook.studyContext', 1)
  try {
    // Act
    await harness.reader.open()
    // Assert
    assert.equal(harness.focusedPanel(), 'codebook.studyContext')
    assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
    assert.equal(harness.panelColumn('codebook.studyContext'), 3)
    assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    assert.equal(harness.reader.inspect().view!.errors.length, 0)
  } finally {
    await harness.close()
  }
})

test('first Study entry confirms a visible explanation in the only editor part without a Context focus acknowledgement', async () => {
  // Arrange: another tab keeps native focus even after the Context tab becomes visible.
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
  const draft = harness.focusMutableDraft()
  harness.onNextPanel('codebook.studyContext', (panel) => {
    const reveal = panel.reveal.bind(panel)
    panel.reveal = (column, preserveFocus): void => {
      reveal(column, preserveFocus)
      draft.focus()
    }
  })
  try {
    // Act
    await harness.reader.open()
    // Assert: the owned three-pane layout is measured without adopting an unconfirmed focus receipt.
    assert.equal(harness.panelColumn('codebook.studyContext'), 3)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.notEqual(harness.focusedPanel(), 'codebook.studyContext')
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
  } finally {
    await harness.close()
  }
})

test('first Study entry refuses an unfocused explanation when a second editor part makes scope ambiguous', async () => {
  // Arrange: a separate chat editor part makes tab visibility insufficient to identify the main grid.
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
  harness.addSeparateEditorPart()
  const draft = harness.focusMutableDraft()
  harness.onNextPanel('codebook.studyContext', (panel) => {
    const reveal = panel.reveal.bind(panel)
    panel.reveal = (column, preserveFocus): void => {
      reveal(column, preserveFocus)
      draft.focus()
    }
  })
  try {
    // Act / Assert: no layout proof is granted after the requested native focus fails.
    await assert.rejects(
      harness.reader.open(),
      /Study explanation native focus/,
    )
    assert.equal(harness.reader.presentationState().layoutConfirmed, false)
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
  } finally {
    await harness.close()
  }
})

// Value: protects=Codebook: Open Study Workspace in Cursor 3.27.22 after Developer: Reload Window, where the Agent chat's group stays the active tab group while the placed Context pane holds the keyboard: the entry answers instead of ending with the error dialog "Timed out waiting for Study explanation native focus", the Context pane stays at column 3 and the chat's group stays the one the editor names; fails_when=the wait for the Context pane's native focus accepts only the pane's own group as the active tab group or a layout read that counts every tab group, while the editor's layout counts the main editor's groups only and the chat's group stands beyond them, so a pane that is placed and visible never satisfies it; why_new=Cycle 0072 task 2 (Cursor 3.27.22 exthost log codebook.openStudyWorkspace; the focus here is one the editor attributes to the chat's group); seam=addSeparateEditorPart (Cursor's chat part), focusTab, nameChatGroupWhilePaneHoldsKeyboard, the reader's open (entry of an arranged workspace); no_claim=that the native pending sentence is reproduced here (it is not: the fake editor leaves nothing pending after this refusal, so this test guards the path and does not fail on the earlier code), the real Cursor's answer (native Cursor trial)
test('Open Study Workspace in Cursor after a reload answers while the Agent chat group stays the named active group', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
  const chat = harness.addSeparateEditorPart()
  harness.focusMutableDraft('learner-notes.ts', 1)
  try {
    await harness.reader.open()
    chat.focusTab()
    harness.nameChatGroupWhilePaneHoldsKeyboard('codebook.studyContext')
    const commandsBefore = harness.commands.length

    // Act
    await harness.reader.open()

    // Assert
    assert.equal(harness.panelColumn('codebook.studyContext'), 3)
    assert.equal(
      harness.editor.window.tabGroups.activeTabGroup.tabs.includes(chat.tab),
      true,
    )
    assert.deepEqual(
      harness.commands
        .slice(commandsBefore)
        .filter((command) => /^workbench\.action\.focus.*Group/.test(command)),
      [],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=Codebook: Open Study Workspace in Cursor 3.27.22 right after Developer: Reload Window (native probe 07:54: no pane restored, column 1 empty, the learner's group at column 2, the Agent chat's group at column 3; after the arrangement the editor names the Application's group active again while the Context pane stands visible in column 3, the layout counts 3 groups and the tab model 4): the entry answers instead of ending with the error dialog "Timed out waiting for Study explanation native focus", confirms the layout and runs no focus command naming the Agent chat's group; fails_when=the wait for the Context pane's native focus accepts only the pane's own group as the active tab group or a layout count equal to every tab group, so the chat's group beyond the measured main groups keeps a visible, placed pane from ever satisfying it; why_new=Cycle 0072 task 2 (native cold-open sequence; the test above it models the pane holding the keyboard under the chat's name); seam=addSeparateEditorPart (Cursor's chat part), leaveEmptyGroup, focusMutableDraft in column 2, onNextPanel with activatePaneByHand (the editor names the Application's group after the Context reveal), the reader's cold open; no_claim=what moved the active group back to column 1 (unmodelled cause), the real Cursor's answer (native Cursor trial)
test('Open Study Workspace in Cursor right after a reload answers although the editor names the Application group active and the Agent chat group stands beyond the main grid', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  const chat = harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  harness.onNextPanel('codebook.studyContext', (panel) => {
    const reveal = panel.reveal.bind(panel)
    panel.reveal = (column, preserveFocus): void => {
      reveal(column, preserveFocus)
      // Cursor names the Application's group active again right after the Context pane took the focus.
      if (!preserveFocus) harness.activatePaneByHand('codebook.scopedBrowser')
    }
  })
  const commandsBefore = harness.commands.length
  try {
    // Act
    await harness.reader.open()

    // Assert
    assert.equal(harness.panelColumn('codebook.studyContext'), 3)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(chat.focused(), false)
    assert.deepEqual(
      harness.commands
        .slice(commandsBefore)
        .filter((command) => /^workbench\.action\.focus.*Group/.test(command)),
      [],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the first Open Study Workspace after Developer: Reload Window in Cursor 3.27.22 with the Agent chat open (native C72-2, candidate 81c749f1, 01:14:02): the entry places its panes and confirms the layout although the editor names the Application's group active again a few milliseconds after the Study pane took the focus, with no input of the learner's and no effect of Codebook's, and a later Arrange answers; fails_when=the placement guard of the main-grid read takes that move between two of Codebook's own panes for the learner's change and refuses with "Native pane, group or focus changed while presentation waited; the learner arrangement was preserved.", which leaves the entry's presentation transition pending so the next Arrange answers "A presentation change or reader close is pending."; why_new=Cycle 0072 task 2 follow-up (the cold-open test above forces the naming before the guard arms; here it comes while the guard waits); seam=addSeparateEditorPart, leaveEmptyGroup, focusMutableDraft in column 2, onNextPanel with a delayed activatePaneByHand, the reader's cold open and arrange; no_claim=what makes Cursor name the Application's group, the real Cursor's answer (native Cursor trial)
test('Open Study Workspace in Cursor right after a reload is not refused when the editor names the Application group active while the main grid is read, and a later Arrange answers', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  const chat = harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  // Cursor names the Application's group active a few milliseconds after the main-grid read armed its placement guard.
  let waitedForFocus = false,
    reportInjected = false
  const retainPlacement = harness.reader['retainPresentationPlacement'].bind(
    harness.reader,
  )
  harness.reader['retainPresentationPlacement'] = (
    callSite,
    ...rest
  ): (() => void) => {
    const assertRetained = retainPlacement(callSite, ...rest)
    if (callSite === 'open/assertPlacement') waitedForFocus = true
    if (waitedForFocus && callSite === 'readMainEditorGrid/assertInitial') {
      waitedForFocus = false
      queueMicrotask(() => {
        reportInjected = true
        harness.activatePaneByHand('codebook.scopedBrowser')
      })
    }
    return assertRetained
  }
  try {
    // Act
    await harness.reader.open()
    await harness.reader.action('arrange')

    // Assert
    // The report the test is about came; without it the entry would pass for nothing.
    assert.equal(reportInjected, true)
    assert.equal(harness.panelColumn('codebook.studyContext'), 3)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(chat.focused(), false)
  } finally {
    await harness.close()
  }
})

for (const { named, kinds } of [
  {
    named: 'the Application’s group',
    kinds: ['codebook.scopedBrowser'],
  },
  {
    named: 'the Application’s group and then the Study’s',
    kinds: ['codebook.scopedBrowser', 'codebook.studyContext'],
  },
] as const)
  // Value: protects=Open Study Workspace in Cursor 3.32.24 when the editor names the Application's group active while the main grid is read, with the tab-group event first and the panes' own reports after it (Issue 398 Task 4, a window reloaded with a replay open: refused with "Failed checks: app active, context active"), and when it then names the Study's group in the same order: the entry confirms its layout; fails_when=the placement guard takes the panes' states of the moment between those messages as the baseline, so their later reports read as the learner's change, or it expects the Application to be the active one whichever group was named; no_claim=what makes Cursor name the Application's group, the real Cursor's answer (native Cursor trial)
  test(`Open Study Workspace in Cursor is not refused when the panes report their active states after the group event that names ${named}`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    harness.useHostAppName('Cursor')
    harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
    harness.addSeparateEditorPart()
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('cards.tsx', 2)
    let waitedForFocus = false,
      reportInjected = false
    const retainPlacement = harness.reader['retainPresentationPlacement'].bind(
      harness.reader,
    )
    harness.reader['retainPresentationPlacement'] = (
      callSite,
      ...rest
    ): (() => void) => {
      const assertRetained = retainPlacement(callSite, ...rest)
      if (callSite === 'open/assertPlacement') waitedForFocus = true
      if (waitedForFocus && callSite === 'readMainEditorGrid/assertInitial') {
        waitedForFocus = false
        queueMicrotask(() => {
          reportInjected = true
          // Each group event reaches the guard before the panes report, and the layout read answers after all of them.
          for (const kind of kinds) harness.activatePaneGroupBeforePanes(kind)()
        })
      }
      return assertRetained
    }
    try {
      // Act
      await harness.reader.open()

      // Assert
      assert.equal(reportInjected, true)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    } finally {
      await harness.close()
    }
  })

for (const { host, appName } of [
  { host: 'Devin Desktop', appName: 'Devin' },
  { host: 'VS Code', appName: 'Visual Studio Code' },
] as const)
  // Value: protects=Open Study Workspace in Devin Desktop 3.15.14 from a window with one empty group, when the editor names the Application's group active while the main grid is read, with the tab-group event first and the panes' own reports after it and no input of the learner's (Issue 398 Task 22, native: refused with "Failed checks: app active, context active", the group's change 39 ms after the guard armed and the panes' reports 1 ms later), and in VS Code, whose editor core Devin Desktop shares: the entry confirms its layout; fails_when=only Cursor expects the panes' reports that follow their group's, so in another editor those reports read as the learner's change and the entry is refused; why_new=Task 4's tests send that order in Cursor only; seam=the fake editor reports only the pane a step reveals, while the extension host's update names every webview, so the test sends the Application's report of the Study pane's focus before the grid read arms (the native refusal's failed checks show the Application had reported itself inactive then); no_claim=what makes the editor name the Application's group, and whether VS Code sends that order (native trials)
  test(`Open Study Workspace in ${host} is not refused when the panes report their active states after the group event that names the Application’s group`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    harness.useHostAppName(appName)
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    harness.leaveEmptyGroup(1)
    const logged: CodebookDiagnostic[] = []
    harness.reader.diagnostics = {
      log: (entry) => logged.push(entry),
      show: () => undefined,
    }
    let waitedForFocus = false,
      reportInjected = false
    const retainPlacement = harness.reader['retainPresentationPlacement'].bind(
      harness.reader,
    )
    harness.reader['retainPresentationPlacement'] = (
      callSite,
      ...rest
    ): (() => void) => {
      const isGridReadAfterFocus =
        waitedForFocus && callSite === 'readMainEditorGrid/assertInitial'
      if (isGridReadAfterFocus) {
        waitedForFocus = false
        // The editor reported the Application inactive once the Study pane took the focus, before this guard armed.
        harness
          .nativePanels()
          .find((panel) => panel.kind === 'codebook.scopedBrowser')
          ?.notifyViewState()
      }
      const assertRetained = retainPlacement(callSite, ...rest)
      if (callSite === 'open/assertPlacement') waitedForFocus = true
      if (isGridReadAfterFocus)
        queueMicrotask(() => {
          reportInjected = true
          // The group event reaches the guard before the panes report, and the layout read answers after both.
          harness.activatePaneGroupBeforePanes('codebook.scopedBrowser')()
        })
      return assertRetained
    }
    try {
      // Act
      const outcome = await harness.reader.open().then(
        () => 'arranged',
        (error: Error) => error.message,
      )

      // Assert
      // A refusal's call site and failed checks come first, so a failing run names them.
      assert.deepEqual(
        logged
          .filter((entry) => entry.surface === 'presentation:placement-refused')
          .map((entry) => entry.cause.split('\n').slice(1, 3)),
        [],
      )
      assert.equal(outcome, 'arranged')
      assert.equal(reportInjected, true)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    } finally {
      await harness.close()
    }
  })

for (const { host, change, names } of [
  {
    host: 'Visual Studio Code',
    change:
      'the panes report after the Application’s group is named, long after Codebook’s last own effect',
    names: 'the learner’s click into the Application',
  },
  {
    host: 'Cursor',
    change: 'the chat takes the keyboard after the panes reported',
    names: 'the learner’s click into the Agent chat',
  },
] as const)
  // Value: protects=what an entry still refuses while it measures the grid, beside the reports it accepts right after Codebook's own step: in VS Code the learner's click into the Application long after Codebook's last own effect, in the order of messages Devin Desktop also sends for Codebook's own step (Issue 398 Task 22), and in Cursor the Agent chat's click, after the panes reported, which shows only in the Application's own report, which Cursor 3.27.22 also sends as noise within 1.5 s of Codebook's own effects; fails_when=the pane's report that follows its group's is accepted at any time, or the state a pane reported before its group's change counts again after that pane reported; no_claim=the real editors' answers (native trials)
  test(`an entry in ${host} refuses ${names} while it measures the grid (${change})`, async (context) => {
    // Arrange
    const harness = await workspaceHarness(false)
    harness.useHostAppName(host)
    harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
    const chat = harness.addSeparateEditorPart()
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('cards.tsx', 2)
    let waitedForFocus = false
    const retainPlacement = harness.reader['retainPresentationPlacement'].bind(
      harness.reader,
    )
    harness.reader['retainPresentationPlacement'] = (
      callSite,
      ...rest
    ): (() => void) => {
      const assertRetained = retainPlacement(callSite, ...rest)
      if (callSite === 'open/assertPlacement') waitedForFocus = true
      if (waitedForFocus && callSite === 'readMainEditorGrid/assertInitial') {
        waitedForFocus = false
        queueMicrotask(() => {
          // Past the time in which the editor's reports of Codebook's own step are accepted.
          const afterOwnEffectMs = performance.now() + 10_000
          // In VS Code the learner clicks into the Application that late; in Cursor the Application's group is named right after Codebook's step, and the chat's click comes that late.
          if (host !== 'Cursor')
            context.mock.method(performance, 'now', () => afterOwnEffectMs)
          harness.activatePaneGroupBeforePanes('codebook.scopedBrowser')()
          if (host === 'Cursor') {
            context.mock.method(performance, 'now', () => afterOwnEffectMs)
            chat.focus()
          }
          setImmediate(() => context.mock.restoreAll())
        })
      }
      return assertRetained
    }
    try {
      // Act
      const opening = harness.reader.open()

      // Assert
      await assert.rejects(
        opening,
        /Native pane, group or focus changed while presentation waited; the learner arrangement was preserved\./,
      )
    } finally {
      context.mock.restoreAll()
      await harness.close()
    }
  })

// Value: protects=a learner's click into the pane in front after Cursor only gave every group a new object while an entry's guard stands: nothing was reported, so the click is refused; fails_when=a rebuilt group object counts as a report of another own pane and the pane's later activation is expected; no_claim=when Cursor rebuilds its groups
test('a placement guard of an entry in Cursor refuses a click into the pane in front after the groups were rebuilt', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  const chat = harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  try {
    await harness.reader.open()
    harness.replaceGroupObjectsOnTabChanges()
    harness.activatePaneByHand('codebook.scopedBrowser')
    // The chat takes the keyboard, and Cursor goes on naming the Application's group.
    chat.focus()
    harness.reader['acceptingOwnPaneFocusReports']++
    const assertRetained = harness.reader['retainPresentationPlacement'](
      'readMainEditorGrid/assertInitial',
    )
    harness.rewrapGroupObjects()
    assertRetained()

    // Act
    harness.activatePaneByHand('codebook.scopedBrowser')

    // Assert
    assert.throws(
      assertRetained,
      /Native pane, group or focus changed while presentation waited/,
    )
  } finally {
    harness.reader['acceptingOwnPaneFocusReports'] = 0
    await harness.close()
  }
})

// Value: protects=a learner's click into the Application while an entry in Cursor measures the grid, after Cursor named the Application's group active while the Agent chat had the keyboard and both panes reported themselves inactive: the focus left no pane of Codebook's, so no handoff between its own panes was seen and the guard refuses the click, as it did before it took the panes' late reports (pass 1, outside voice finding 5); fails_when=every adopted change of the active group in Cursor expects the pane of the named group to report itself active next, so the learner's click into the Application passes for that report and the entry arranges over it; no_claim=what makes Cursor name the Application's group while the chat has the keyboard, the real Cursor's answer (native Cursor trial)
test('a placement guard of an entry in Cursor refuses a click into the Application after Cursor named its group while the Agent chat had the keyboard', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  const chat = harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  try {
    await harness.reader.open()
    // The chat takes the keyboard: both panes report themselves inactive, and Cursor goes on naming the Study pane's group.
    chat.focus()
    harness.reader['acceptingOwnPaneFocusReports']++
    const assertRetained = harness.reader['retainPresentationPlacement'](
      'readMainEditorGrid/assertInitial',
    )
    // Cursor names the Application's group, and the guard asserts before the panes report.
    const reportPanes = harness.activatePaneGroupBeforePanes(
      'codebook.scopedBrowser',
    )
    assertRetained()

    // Act
    harness.activatePaneByHand('codebook.scopedBrowser')
    reportPanes()

    // Assert
    assert.throws(
      assertRetained,
      /Native pane, group or focus changed while presentation waited; the learner arrangement was preserved\./,
    )
  } finally {
    harness.reader['acceptingOwnPaneFocusReports'] = 0
    await harness.close()
  }
})

// Value: protects=the learner's click from the Study pane into the Application while an entry in Cursor measures the grid long after Codebook's last own step: Cursor names the Application's group before the panes report, the same messages as Codebook's own handoff, and the guard refuses the click (pass 1, Codex structured review); fails_when=a handoff between the own panes is taken for Codebook's at any time, so the learner's click passes for the panes' late reports and the entry arranges over it; no_claim=that the window matches Cursor's real timing (OWN_EFFECT_NOISE_WINDOW_MS, native Cursor trial)
test('a placement guard of an entry in Cursor refuses a click from the Study pane into the Application long after Codebook’s last own effect', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  try {
    // The entry leaves the keyboard in the Study pane.
    await harness.reader.open()
    harness.reader['acceptingOwnPaneFocusReports']++
    const assertRetained = harness.reader['retainPresentationPlacement'](
      'readMainEditorGrid/assertInitial',
    )
    // The learner's click comes ten seconds after the last thing Codebook did.
    const clickAtMs = performance.now() + 10_000
    context.mock.method(performance, 'now', () => clickAtMs)

    // Act
    // Cursor names the Application's group, the guard asserts, and the panes report after it.
    const reportPanes = harness.activatePaneGroupBeforePanes(
      'codebook.scopedBrowser',
    )
    assertRetained()
    reportPanes()

    // Assert
    assert.throws(
      assertRetained,
      /Native pane, group or focus changed while presentation waited; the learner arrangement was preserved\./,
    )
  } finally {
    context.mock.restoreAll()
    harness.reader['acceptingOwnPaneFocusReports'] = 0
    await harness.close()
  }
})

// Value: protects=Codebook's own handoff from the Study pane to the Application in Cursor when a report of the Study pane that leaves its active state as it was (a change of its column or visibility) comes between the group event and the pane's own report: the guard goes on comparing the state the Study pane reported before (pass 1, adversarial native finding 3); fails_when=every view-state report counts as the pane's report of the group's change, so the guard expects the Study pane inactive before it was told and refuses the entry with "Failed checks: context active"; no_claim=which reports Cursor sends between those messages (native Cursor trial)
test('a placement guard of an entry in Cursor keeps comparing the Study pane’s earlier state through its report that leaves the active state as it was', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  try {
    // The entry leaves the keyboard in the Study pane.
    await harness.reader.open()
    const study = harness
      .nativePanels()
      .find((panel) => panel.kind === 'codebook.studyContext')
    assert.ok(study)
    harness.reader['acceptingOwnPaneFocusReports']++
    const assertRetained = harness.reader['retainPresentationPlacement'](
      'readMainEditorGrid/assertInitial',
    )
    // Cursor names the Application's group right after Codebook's own step, and the guard asserts before the panes report.
    harness.activatePaneGroupBeforePanes('codebook.scopedBrowser')
    assertRetained()

    // Act
    // The Study pane reports again, still active.
    study.notifyViewState()

    // Assert
    assert.doesNotThrow(assertRetained)
  } finally {
    harness.reader['acceptingOwnPaneFocusReports'] = 0
    await harness.close()
  }
})

// Value: protects=Codebook's own handoff from the Application to the Study pane in Cursor when a report of a Study pane the reader retired comes between the group event and the current Study pane's own report, inactive where that retired pane last reported itself active: the guard goes on comparing the state the current Study pane reported before (pass 1, adversarial native finding 3); fails_when=a retired pane's report counts as the current pane's, so the guard expects the Study pane active before it was told and refuses the entry with "Failed checks: context active"; no_claim=when Cursor sends a retired pane's report (native Cursor trial)
test('a placement guard of an entry in Cursor keeps comparing the Study pane’s earlier state through a report of a retired Study pane', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  try {
    // The first entry leaves the keyboard in its Study pane, which reports itself active.
    await harness.reader.open()
    const retiredStudy = harness
      .nativePanels()
      .find((panel) => panel.kind === 'codebook.studyContext')
    assert.ok(retiredStudy)
    // Close and Open retire that Study pane, and the new Application has the keyboard.
    await harness.reader.close()
    await harness.reader.open()
    assert.equal(harness.nativePanels().includes(retiredStudy), false)
    harness.activatePaneByHand('codebook.scopedBrowser')
    harness.reader['acceptingOwnPaneFocusReports']++
    const assertRetained = harness.reader['retainPresentationPlacement'](
      'readMainEditorGrid/assertInitial',
    )
    // Cursor names the Study pane's group right after Codebook's own step, and the guard asserts before the panes report.
    harness.activatePaneGroupBeforePanes('codebook.studyContext')
    assertRetained()

    // Act
    // The retired Study pane reports itself inactive, as the current one still does.
    retiredStudy.notifyViewState()

    // Assert
    assert.doesNotThrow(assertRetained)
  } finally {
    harness.reader['acceptingOwnPaneFocusReports'] = 0
    await harness.close()
  }
})

// Value: protects=Codebook: Arrange Study Workspace after an Open Study Workspace that the learner's own click refused (native C72-2, 01:14:40 and 01:15:32: the command answered "A presentation change or reader close is pending. Read its state before another control." twice, 80 s apart, until Close and Open recovered it): a learner who clicks one of their text tabs while the entry reads the main grid keeps that focus, the entry reports the learner's change, and the next Arrange answers instead of finding a presentation change still pending; fails_when=the refused entry leaves its presentation transition or operation pending, so every later control is refused with the pending sentence; why_new=Cycle 0072 task 2 follow-up (the refusal path of the entry); seam=addSeparateEditorPart, leaveEmptyGroup, focusMutableDraft (the learner's click during the read), the wrapped placement guard, the reader's open and action; no_claim=that the native pending sentence is reproduced here (it is not: the fake editor leaves nothing pending after this refusal, so this test guards the path and does not fail on the earlier code), the real Cursor's answer (native Cursor trial)
test('Arrange Study Workspace answers after an Open Study Workspace was refused by the learner clicking a text tab during the main-grid read', async () => {
  // Arrange
  const harness = await recordedReaderHarness()
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  let waitedForFocus = false
  const retainPlacement = harness.reader['retainPresentationPlacement'].bind(
    harness.reader,
  )
  harness.reader['retainPresentationPlacement'] = (
    callSite,
    ...rest
  ): (() => void) => {
    const assertRetained = retainPlacement(callSite, ...rest)
    if (callSite === 'open/assertPlacement') waitedForFocus = true
    if (waitedForFocus && callSite === 'readMainEditorGrid/assertInitial') {
      waitedForFocus = false
      // The learner clicks into their own text tab right after the guard armed.
      queueMicrotask(() => harness.focusMutableDraft('cards.tsx', 2))
    }
    return assertRetained
  }
  try {
    await assert.rejects(
      harness.reader.open(),
      /Native pane, group or focus changed while presentation waited/,
    )

    harness.controller.command({
      studyId: harness.studyId,
      action: 'open',
      expectedRevision: harness.controller.state().revision,
    })
    await harness.controller.settle()
    // Act
    const outcome = await harness.reader.action('arrange').then(
      () => 'answered',
      (error: unknown) => String(error),
    )

    // Assert
    assert.equal(outcome, 'answered')
  } finally {
    await harness.close()
  }
})

// Value: protects=the Output diagnostic of a control refused with "A presentation change or reader close is pending." (native C72-2: Arrange refused for 80 s after a refused cold entry with nothing in the log to say what was pending): the entry names the presentation transition that is held, the method that set it and its age, and says the operation, busy, refreshing and arranging markers apart; fails_when=the refusal is thrown without a presentation:pending-refused entry, or the entry omits the held marker or its owner; why_new=Cycle 0072 task 2 diagnostic; seam=holdNextCommand on the layout read of a Restore, changePresentation, assertPresentationIdle through reader.action, the diagnostics log; no_claim=which marker the native refusal held
test('a control refused as pending writes an Output entry naming the held presentation transition and its owner', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  const logged: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  let release = (): void => {}
  try {
    await harness.reader.open()
    const held = harness.holdNextCommand('vscode.getEditorLayout')
    release = held.release
    const state = harness.reader.presentationState()
    const transfer = harness.reader.changePresentation({
      presentationId: state.presentationId,
      expectedRevision: state.presentationControlRevision,
      mode: 'living-book',
      action: 'select',
    })
    const settled = transfer.then(
      () => undefined,
      () => undefined,
    )
    await held.started

    // Act
    const refusal = await harness.reader.action('arrange').then(
      () => 'answered',
      (error: unknown) => String(error),
    )

    // Assert
    assert.match(refusal, /A presentation change or reader close is pending/)
    const entry = logged.find(
      (candidate) => candidate.surface === 'presentation:pending-refused',
    )
    assert.match(
      entry?.cause ?? '',
      /^presentationTransition: set by StudyWorkspace\.\S+ \d+ ms ago/,
    )
    release()
    await settled
  } finally {
    release()
    await harness.close()
  }
})

// Value: protects=the markers the pending-refusal entry tells apart: a reader close and a Live Return are named as refusing a control with the method that set them and their age, while a held presentation operation and the control, refresh and arrange markers are named as not part of the refusal (a native block of 80 s showed nothing of what held it); fails_when=the entry omits a marker that refuses, or names one that does not refuse as if it did, so the next native block is read from the wrong marker; why_new=Cycle 0072 task 2 diagnostic (the transition case above covers one marker of seven); seam=the reader's marker setters, assertPresentationIdle and the diagnostics log; no_claim=which marker a native refusal held, and a marker set by a real close or Live Return
test('a control refused as pending names every marker that refuses and says apart those that are not part of the refusal', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  const logged: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  try {
    await harness.reader.open()
    harness.reader['closing'] = true
    harness.reader['returningCurrent'] = 'agent'
    harness.reader['presentationOperation'] = new Promise<never>(
      () => undefined,
    )
    harness.reader['busy'] = Symbol('control')

    // Act
    const refusal = (() => {
      try {
        harness.reader.assertPresentationIdle()
        return 'idle'
      } catch (error) {
        return String(error)
      }
    })()

    // Assert
    assert.match(refusal, /A presentation change or reader close is pending/)
    const entry = logged.find(
      (candidate) => candidate.surface === 'presentation:pending-refused',
    )
    assert.match(
      entry?.cause ?? '',
      /^closing: set by \S+ \d+ ms ago\nreturningCurrent: set by \S+ \d+ ms ago\npresentationOperation \(not part of the refusal\): set by \S+ \d+ ms ago\nbusy: set \(not part of the refusal\)$/,
    )
  } finally {
    harness.reader['closing'] = false
    harness.reader['returningCurrent'] = undefined
    harness.reader['presentationOperation'] = undefined
    harness.reader['busy'] = undefined
    await harness.close()
  }
})

// Value: protects=the pending-refusal entry keeps the Output channel's sanitized-cause contract when a marker was set from an anonymous function, whose stack frame names a file location under the home directory instead of a method; fails_when=the entry writes that location unsanitized, so a private path reaches Output › Codebook, which learners copy into public reports; why_new=Cycle 0072 /ship pass 1 (native adversarial review, finding 5); seam=the reader's closing setter called from an anonymous callback, assertPresentationIdle, the diagnostics log; no_claim=which owners real markers have (named methods today)
test('a control refused as pending writes no home-directory path when a marker was set from an anonymous function', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  const logged: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  try {
    await harness.reader.open()
    // The callback has no name, so its stack frame is this test file's location under the home directory.
    ;[true].forEach((isClosing) => {
      harness.reader['closing'] = isClosing
    })

    // Act
    assert.throws(
      () => harness.reader.assertPresentationIdle(),
      /A presentation change or reader close is pending/,
    )

    // Assert
    const cause =
      logged.find(
        (candidate) => candidate.surface === 'presentation:pending-refused',
      )?.cause ?? ''
    assert.match(cause, /^closing: set by \S+ \d+ ms ago$/)
    assert.equal(cause.includes(homedir()), false)
  } finally {
    harness.reader['closing'] = false
    await harness.close()
  }
})

// Value: protects=Codebook: Arrange Study Workspace after a presentation change that was refused while Cursor's Focus Agent gives the Agent chat its keyboard back and never answers (the audit of native C72-2: the refused change waited for that command with its presentation transition still set, so every control answered "A presentation change or reader close is pending." until Close and Open): the focus return is given up after the presentation deadline, logged as presentation:focus-return-timed-out, the transition is released and the next Arrange answers; fails_when=the failure path awaits an unanswered editor command with no deadline and keeps the transition set; why_new=Cycle 0072 task 2 (code-level hazard of the failure path); seam=recordedReaderHarness, addSeparateEditorPart and focusTab, changeEditorLayout (the layout differs from the receipt), holdNextCommand on composer.focusComposer, changePresentation, the fake clock, the diagnostics log; no_claim=that this was the native cause of the 80 s block
test('a refused presentation change releases its transition when the chat focus return never answers, and a later Arrange answers', async (context) => {
  // Arrange
  const harness = await recordedReaderHarness()
  const logged: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.groups.at(-1)!.tabs = []
  harness.groups.at(-1)!.activeTab = undefined
  const chat = harness.addSeparateEditorPart()
  harness.leavePaneFocusUnreportedBesideChat()
  harness.ignoresFirstGroupFocusCommandBesideChat()
  const held = harness.holdNextCommand('composer.focusComposer')
  try {
    harness.focusMutableDraft('actions.ts', 1)
    await harness.reader.open()
    harness.focusMutableDraft('auth.ts', 2)
    chat.focusTab()
    await harness.reader.readPresentationState()
    harness.changeEditorLayout({
      orientation: 1,
      groups: [{ size: 0.7 }, { size: 0.3 }],
    })
    const state = harness.reader.presentationState()
    enableFakeClock(context)
    const change = harness.reader
      .changePresentation({
        presentationId: state.presentationId,
        expectedRevision: state.presentationControlRevision,
        mode: 'study-workspace',
        action: 'restore',
      })
      .then(
        () => 'restored',
        (error: unknown) => String(error),
      )
    // Throws when the held focus return never starts, so a regression fails here and does not hang.
    await advanceClockUntilSettled(context, held.started, 20_000)
    const whileHeld = await harness.reader.action('arrange').then(
      () => 'answered',
      (error: unknown) => String(error),
    )

    // Act
    const releasedAfterMs = await advanceClockUntil(
      context,
      () => harness.reader['presentationTransition'] === undefined,
      6_000,
    )
    // `advanceClockUntil` answers undefined at its limit: a transition still set after the 5 s deadline fails here and does not hang.
    assert.equal(releasedAfterMs !== undefined, true)
    assert.equal(harness.reader['presentationTransition'], undefined)
    await change
    const afterDeadline = await harness.reader.action('arrange').then(
      () => 'answered',
      (error: unknown) => String(error),
    )

    // Assert
    assert.match(whileHeld, /A presentation change or reader close is pending/)
    assert.equal(afterDeadline, 'answered')
    assert.equal(
      logged.some(
        (entry) => entry.surface === 'presentation:focus-return-timed-out',
      ),
      true,
    )
  } finally {
    resetFakeClock(context)
    held.release()
    await harness.close()
  }
})

// Value: protects=the entry's acceptance of Cursor's own-pane focus report (the Application's group named active after the Study pane took the focus) while two Opens overlap: the Open that finishes first must not end the acceptance of the one still arranging; fails_when=the acceptance is a flag that the first finished arrangement clears, so the second Open's guard refuses Cursor's report with "Native pane, group or focus changed while presentation waited"; why_new=Cycle 0072 task 2, CodeRabbit pass 6 minor 1; seam=arrangeForEntry with the reader's arrange held, the acceptance count; no_claim=the real Cursor's answer (native Cursor trial)
test('an entry keeps accepting the editor’s own-pane focus report while another entry’s arrangement has finished', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  const releases: (() => void)[] = []
  const entries: Promise<unknown>[] = []
  harness.reader['arrange'] = (): Promise<void> =>
    new Promise<void>((resolve) => releases.push(resolve))
  try {
    const first = harness.reader['arrangeForEntry'](undefined, false, undefined)
    const second = harness.reader['arrangeForEntry'](
      undefined,
      false,
      undefined,
    )
    entries.push(first, second)

    // Act
    releases[0]!()
    await first

    // Assert
    assert.equal(harness.reader['acceptingOwnPaneFocusReports'], 1)
    releases[1]!()
    await second
    assert.equal(harness.reader['acceptingOwnPaneFocusReports'], 0)
  } finally {
    // Release every held arrangement, so a failed assertion cannot leave an entry pending and hang the close.
    for (const release of releases) release()
    await Promise.allSettled(entries)
    await harness.close()
  }
})

// Value: protects=a learner who moves to a Repository Wiki tab in another group while an entry arranges (text editor unchanged): that move is the learner's and is refused, not taken for Cursor's report of the Application and Study panes; fails_when=the own-pane check accepts every Codebook pane, the Repository Wiki among them, so the guard adopts the learner's move as its new focus baseline; why_new=Cycle 0072 task 2, CodeRabbit pass 6 minor 2; seam=adoptOwnPaneFocusReport with fake groups whose front tab is a Codebook webview; no_claim=the real Cursor's answer (native Cursor trial)
test('an entry takes the editor’s move to the Application pane for its own report and a move to a Repository Wiki pane for the learner’s', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  const baseline = {
    nativeGroup: {},
    focusedGroup: undefined,
    retainedFocus: {
      editor: textEditorFocusState(
        harness.editor.window.activeTextEditor as never,
      ),
      group: undefined,
    },
  }
  const groupShowing = (viewType: string): never =>
    ({
      activeTab: { input: new harness.editor.TabInputWebview(viewType) },
    }) as never
  try {
    // Act
    const toWiki = harness.reader['adoptOwnPaneFocusReport'](
      true,
      groupShowing('mainThreadWebview-codebook.repositoryWiki'),
      baseline as never,
    )
    const toApplication = harness.reader['adoptOwnPaneFocusReport'](
      true,
      groupShowing('mainThreadWebview-codebook.scopedBrowser'),
      baseline as never,
    )

    // Assert
    assert.equal(toWiki, baseline)
    assert.notEqual(toApplication, baseline)
  } finally {
    await harness.close()
  }
})

// Value: protects=the bounded focus return telling its own deadline from any other failure of the editor's command: a command that rejects (even with a message that reads like the deadline) still throws as before, and a command that never answers ends the wait with false, logged as presentation:focus-return-timed-out with the words that the command may still complete later; fails_when=the deadline is recognised by its message, so a rejection that happens to carry it is swallowed as a timeout, or the diagnostic claims the focus was left where it is; why_new=Cycle 0072 task 2, CodeRabbit pass 7 minor; seam=runFocusReturnCommand with a stubbed executeEditorCommand, the fake clock, the diagnostics log; no_claim=the real Cursor's answer (native Cursor trial)
test('a focus return command that rejects still throws, and one that never answers ends the wait without claiming where the focus stays', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  const logged: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  try {
    harness.reader['executeEditorCommand'] = (): never =>
      Promise.reject(
        new Error(
          'Timed out waiting for the focus return composer.focusComposer',
        ),
      ) as never
    const rejected = await harness.reader['runFocusReturnCommand'](
      'composer.focusComposer',
      undefined,
      false,
    ).catch((error: unknown) => String(error))
    harness.reader['executeEditorCommand'] = (): never =>
      new Promise(() => undefined) as never
    enableFakeClock(context)
    const never = harness.reader['runFocusReturnCommand'](
      'composer.focusComposer',
      undefined,
      false,
    )

    // Act
    // Throws when the 5 s deadline never ends the wait, so a regression fails here and does not hang.
    await advanceClockUntilSettled(context, never, 6_000)
    const result = await never

    // Assert
    assert.match(String(rejected), /Timed out waiting for the focus return/)
    assert.equal(result, false)
    const entry = logged.find(
      (candidate) =>
        candidate.surface === 'presentation:focus-return-timed-out',
    )
    assert.match(entry?.cause ?? '', /may still complete later/)
    assert.doesNotMatch(entry?.cause ?? '', /left where it is/)
  } finally {
    resetFakeClock(context)
    await harness.close()
  }
})

// Value: protects=a learner who clicks an Application tab that an earlier extension host left behind (the editor kept it when the entry closed leftovers) while an entry arranges: that move is the learner's and the guard's baseline does not move, while Cursor's own report of the live Application is still taken; fails_when=the own-pane check looks at the view type only, so the dead tab passes for one of this reader's panes; why_new=Cycle 0072 task 2, CodeRabbit pass 11 minor; seam=leaveDeadCodebookPane noted as inherited after the cold open, adoptOwnPaneFocusReport on the groups of the dead tab and of the live Application; no_claim=the real Cursor's answer (native Cursor trial)
test('an entry refuses the learner’s move to a dead Application tab of an earlier host and still takes the editor’s report of the live Application', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.focusMutableDraft('cards.tsx', 1)
  try {
    await harness.reader.open()
    // The earlier host's Application tab stands in the learner's group, noted as left over.
    const deadTab = harness.leaveDeadCodebookPane('codebook.scopedBrowser', 2)
    harness.reader['noteInheritedPaneTab'](deadTab as never)
    const groupAt = (column: number): never =>
      harness.editor.window.tabGroups.all.find(
        (group) => group.viewColumn === column,
      ) as never
    harness.activatePaneByHand('codebook.scopedBrowser')
    const liveColumn = harness.panelColumn('codebook.scopedBrowser')
    assert.ok(liveColumn)
    // The text editor state is the one both reports leave unchanged.
    const baseline = {
      nativeGroup: {},
      focusedGroup: undefined,
      retainedFocus: {
        editor: textEditorFocusState(
          harness.editor.window.activeTextEditor as never,
        ),
        group: undefined,
      },
    }

    // Act
    const toDead = harness.reader['adoptOwnPaneFocusReport'](
      true,
      groupAt(2),
      baseline as never,
    )
    const toLive = harness.reader['adoptOwnPaneFocusReport'](
      true,
      groupAt(liveColumn),
      baseline as never,
    )

    // Assert
    assert.equal(toDead, baseline)
    assert.notEqual(toLive, baseline)
  } finally {
    await harness.close()
  }
})

test('first Study entry accepts its application tab registering during the initial native layout read', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
  const chat = harness.addSeparateEditorPart(),
    draft = harness.focusMutableDraft()
  harness.delayPanelRegistration('codebook.scopedBrowser', true)
  try {
    // Act
    await harness.reader.open()
    // Assert
    assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
    assert.equal(harness.panelColumn('codebook.studyContext'), 3)
    assert.equal(harness.groups.length, 4)
    assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    assert.equal(harness.reader.inspect().view!.errors.length, 0)
    assert.equal(harness.runtimes.length, 0)
  } finally {
    await harness.close()
  }
})

for (const textReceipt of [
  'retained',
  'cleared',
  'cleared before registration',
  'cleared during layout',
] as const)
  test(`cold Study opens from Wiki when the covered background text receipt is ${textReceipt}`, async () => {
    // Arrange: ordinary VS Code keeps the most recent text editor while Wiki owns another group.
    const harness = await workspaceHarness(false)
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
    const draft = harness.focusMutableDraft(),
      held = harness.holdTextFocusClear('codebook.repositoryWiki')
    const wiki = harness.openWiki(),
      registerPanel = harness.delayPanelRegistration('codebook.scopedBrowser')
    const layout =
      textReceipt === 'cleared during layout'
        ? harness.holdNextCommand('vscode.getEditorLayout')
        : undefined
    const opening = harness.reader.open()
    void opening.catch(() => undefined)
    try {
      await waitUntil(
        () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
        'pending native application',
        1_000,
      )
      assert.equal(harness.groups[1]!.activeTab, wiki.nativeTab)
      assert.equal(harness.focusedSource(), draft.editor)
      // Act: creation covers that background editor without changing the native Wiki tab.
      if (textReceipt === 'cleared before registration') {
        held.release()
        await waitUntil(
          () => harness.focusedSource() === undefined,
          'early background text clear',
          1_000,
        )
      }
      registerPanel()
      if (textReceipt === 'cleared') {
        held.release()
        await Promise.resolve()
      }
      if (layout) {
        await layout.started
        held.release()
        await waitUntil(
          () => harness.focusedSource() === undefined,
          'late background text clear',
          1_000,
        )
        layout.release()
      }
      await opening
      // Assert
      assert.equal(harness.reader.presentationState().state, 'open')
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
      assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
      assert.equal(harness.panelColumn('codebook.studyContext'), 3)
      assert.equal(
        harness.groups.some((group) => group.tabs.includes(wiki.nativeTab)),
        true,
      )
      assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
      assert.equal(draft.document.getText(), 'Original learner draft.\n')
      assert.equal(harness.reader.inspect().view!.errors.length, 0)
      assert.equal(harness.runtimes.length, 0)
    } finally {
      held.release()
      registerPanel()
      layout?.release()
      await opening.catch(() => undefined)
      await harness.close()
    }
  })

for (const clearAt of ['before registration', 'during layout'] as const)
  for (const departure of [
    'different webview',
    'webview roundtrip',
    'different text',
    'text roundtrip',
  ] as const)
    test(`cold Wiki-to-Study layout preserves ${departure} when background text clears ${clearAt}`, async () => {
      // Arrange
      const harness = await workspaceHarness(false)
      harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
      const draft = harness.focusMutableDraft(),
        otherWiki = harness.openWiki()
      draft.focus()
      const held = harness.holdTextFocusClear('codebook.repositoryWiki'),
        wiki = harness.openWiki()
      const registerPanel = harness.delayPanelRegistration(
          'codebook.scopedBrowser',
        ),
        layout = harness.holdNextCommand('vscode.getEditorLayout')
      const opening = harness.reader.open(),
        rejected = assert.rejects(
          opening,
          /Native pane, group or focus changed/,
        )
      try {
        await waitUntil(
          () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
          'pending native application',
          1_000,
        )
        if (clearAt === 'before registration') {
          held.release()
          await waitUntil(
            () => harness.focusedSource() === undefined,
            'early background text clear',
            1_000,
          )
        }
        registerPanel()
        await layout.started
        // Act: the clear belongs to background coverage, but the native Wiki tab no longer belongs to this Open.
        held.release()
        await waitUntil(
          () => harness.focusedSource() === undefined,
          'late background text clear',
          1_000,
        )
        if (departure.includes('text')) draft.focus()
        else harness.focusExistingWebviewTab(otherWiki.nativeTab)
        if (departure.endsWith('roundtrip'))
          harness.focusExistingWebviewTab(wiki.nativeTab)
        layout.release()
        await rejected
        // Assert
        assert.equal(
          harness.groups[1]!.activeTab,
          departure === 'different webview'
            ? otherWiki.nativeTab
            : wiki.nativeTab,
        )
        assert.equal(harness.groups[1]!.tabs.includes(wiki.nativeTab), true)
        assert.equal(harness.commands.includes('vscode.setEditorLayout'), false)
        assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
        assert.equal(harness.reader.presentationState().state, 'closed')
        assert.equal(draft.document.getText(), 'Original learner draft.\n')
        assert.equal(harness.runtimes.length, 0)
      } finally {
        held.release()
        registerPanel()
        layout.release()
        await opening.catch(() => undefined)
        await harness.close()
      }
    })

for (const replaceAt of ['registration', 'layout'] as const)
  test(`cold Study rejects closing Wiki and opening a lookalike during ${replaceAt}`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    const draft = harness.focusMutableDraft(),
      held = harness.holdTextFocusClear('codebook.repositoryWiki'),
      wiki = harness.openWiki()
    const registerPanel = harness.delayPanelRegistration(
      'codebook.scopedBrowser',
    )
    const layout =
      replaceAt === 'layout'
        ? harness.holdNextCommand('vscode.getEditorLayout')
        : undefined
    const opening = harness.reader.open(),
      rejected = assert.rejects(opening, /Native pane|Native panes/)
    try {
      await waitUntil(
        () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
        'pending native application',
        1_000,
      )
      held.release()
      await waitUntil(
        () => harness.focusedSource() === undefined,
        'background text clear',
        1_000,
      )
      if (layout) {
        registerPanel()
        await layout.started
      }
      // Act: identical type/title/content cannot confer the closed tab's focus ownership on a new tab.
      const replacement = harness.replaceActiveWebviewTab()
      registerPanel()
      layout?.release()
      await rejected
      // Assert
      assert.equal(harness.groups[1]!.activeTab, replacement)
      assert.equal(harness.groups[1]!.tabs.includes(wiki.nativeTab), false)
      assert.equal(harness.commands.includes('vscode.setEditorLayout'), false)
      assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
      assert.equal(harness.reader.presentationState().state, 'closed')
      assert.equal(draft.document.getText(), 'Original learner draft.\n')
      assert.equal(harness.runtimes.length, 0)
    } finally {
      held.release()
      registerPanel()
      layout?.release()
      await opening.catch(() => undefined)
      await harness.close()
    }
  })

test('failed cold application creation releases temporary native listeners and preserves learner panes', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  const draft = harness.focusMutableDraft(),
    listeners = harness.focusListenerCount()
  harness.failNextPanelCreation('codebook.scopedBrowser')
  try {
    // Act
    await assert.rejects(
      harness.reader.open(),
      /Injected native panel creation failure/,
    )
    // Assert
    assert.equal(harness.focusListenerCount(), listeners)
    assert.equal(harness.groups[0]!.activeTab, draft.tab)
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.equal(harness.counts().panels, 0)
    assert.equal(harness.runtimes.length, 0)
    assert.equal(harness.reader.presentationState().state, 'closed')
  } finally {
    await harness.close()
  }
})

test('presentation preserves a replacement Wiki while its prior background source receipt remains visible', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  let releaseCapture = (): void => {},
    releaseText = (): void => {},
    changing: Promise<unknown> | undefined
  try {
    await harness.reader.open()
    const draft = harness.focusMutableDraft('background-notes.txt', 1)
    const held = harness.holdTextFocusClear('codebook.repositoryWiki')
    releaseText = held.release
    harness.openWiki()
    const panel = harness.reader['contextPanel']
    assert.ok(panel)
    const originalPost = panel.webview.postMessage.bind(panel.webview),
      state = harness.reader.presentationState()
    let observed!: () => void
    const captureStarted = new Promise<void>((resolve) => {
      observed = resolve
    })
    panel.webview.postMessage = (message) => {
      if (message.type !== 'capture-presentation-pose')
        return originalPost(message)
      releaseCapture = (): void => {
        void originalPost(message)
      }
      observed()
      return Promise.resolve(true)
    }
    changing = harness.reader.changePresentation({
      presentationId: state.presentationId,
      expectedRevision: state.presentationControlRevision,
      mode: 'living-book',
      action: 'select',
    })
    const rejected = assert.rejects(changing, {
      code: 'PRESENTATION_UNAVAILABLE',
      causeDetail: /Native pane, group or focus changed/,
      // The chat is told the real controls and that nothing was started, never an invented command (native trial N70a).
      recoveryOverride:
        /no run was started.*choose Restore Study workspace layout in the Study pane.*run Codebook: Open Study Workspace/,
    })
    await captureStarted
    const commandsBeforeDeparture = [...harness.commands]
    // Act: a group wrapper can legitimately refresh after a learner closes the old Wiki and opens a new one.
    const replacement = harness.replaceActiveWebviewTab()
    harness.replaceEditorGroup('wrapper', 2)
    releaseCapture()
    await rejected
    // Assert
    assert.equal(harness.groups[1]!.activeTab, replacement)
    assert.equal(harness.reader.presentationState().mode, 'study-workspace')
    assert.equal(harness.presentationPreferences.size, 0)
    assert.equal(harness.runtimes.length, 0)
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.deepEqual(harness.commands, commandsBeforeDeparture)
  } finally {
    releaseCapture()
    releaseText()
    await changing?.catch(() => undefined)
    await harness.close()
  }
})

for (const refreshAt of ['registration', 'layout'] as const)
  test(`cold Study accepts a verified Wiki group and tab wrapper refresh during ${refreshAt}`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    const draft = harness.focusMutableDraft(),
      held = harness.holdTextFocusClear('codebook.repositoryWiki')
    const wiki = harness.openWiki()
    const registerPanel = harness.delayPanelRegistration(
      'codebook.scopedBrowser',
    )
    const layout =
      refreshAt === 'layout'
        ? harness.holdNextCommand('vscode.getEditorLayout')
        : undefined
    const opening = harness.reader.open()
    void opening.catch(() => undefined)
    try {
      await waitUntil(
        () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
        'pending native application',
        1_000,
      )
      held.release()
      await waitUntil(
        () => harness.focusedSource() === undefined,
        'background text clear',
        1_000,
      )
      if (layout) {
        registerPanel()
        await layout.started
      }
      // Act: the host reports changed wrappers without closing or opening the underlying Wiki tab.
      wiki.refreshTabWrapper()
      harness.replaceEditorGroup('wrapper', 2)
      registerPanel()
      layout?.release()
      await opening
      // Assert
      assert.equal(harness.reader.presentationState().state, 'open')
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
      assert.equal(draft.document.getText(), 'Original learner draft.\n')
      assert.equal(harness.reader.inspect().view!.errors.length, 0)
      assert.equal(harness.runtimes.length, 0)
    } finally {
      held.release()
      registerPanel()
      layout?.release()
      await opening.catch(() => undefined)
      await harness.close()
    }
  })

test('cold Wiki-to-Study registration rejects clearing text in a group the new application does not cover', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}, {}] })
  const draft = harness.focusMutableDraft('third-group-notes.txt', 3),
    held = harness.holdTextFocusClear('codebook.repositoryWiki')
  const wiki = harness.openWiki(),
    registerPanel = harness.delayPanelRegistration('codebook.scopedBrowser')
  const opening = harness.reader.open(),
    rejected = assert.rejects(opening, /Native panes or learner focus changed/)
  try {
    await waitUntil(
      () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
      'pending native application',
      1_000,
    )
    // Act: this clear cannot be explained by the requested first-column application.
    registerPanel()
    held.release()
    await rejected
    // Assert
    assert.equal(harness.groups[1]!.activeTab, wiki.nativeTab)
    assert.equal(harness.groups[2]!.activeTab, draft.tab)
    assert.equal(harness.commands.includes('vscode.setEditorLayout'), false)
    assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
    assert.equal(harness.reader.presentationState().state, 'closed')
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.equal(harness.runtimes.length, 0)
  } finally {
    held.release()
    registerPanel()
    await opening.catch(() => undefined)
    await harness.close()
  }
})

for (const departure of [
  'different webview',
  'webview roundtrip',
  'different text',
  'text roundtrip',
] as const)
  test(`${departure} during cold Wiki-to-Study registration preserves the newer learner choice`, async () => {
    // Arrange: both webviews already exist, so switching them does not change tab contents or group count.
    const harness = await workspaceHarness(false)
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    const otherDraft = harness.focusMutableDraft('other-notes.txt', 2),
      source = harness.focusMutableDraft()
    const otherWiki = harness.openWiki()
    source.focus()
    const held = harness.holdTextFocusClear('codebook.repositoryWiki'),
      wiki = harness.openWiki()
    const registerPanel = harness.delayPanelRegistration(
      'codebook.scopedBrowser',
    )
    const opening = harness.reader.open()
    const rejected = assert.rejects(
      opening,
      /Native panes or learner focus changed/,
    )
    try {
      await waitUntil(
        () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
        'pending native application',
        1_000,
      )
      // Act: deliver an actual tab-only event; unchanged background text cannot hide a newer webview choice.
      if (departure.includes('text')) otherDraft.focus()
      else harness.focusExistingWebviewTab(otherWiki.nativeTab)
      if (departure.endsWith('roundtrip'))
        harness.focusExistingWebviewTab(wiki.nativeTab)
      registerPanel()
      await rejected
      // Assert
      assert.equal(harness.commands.includes('vscode.setEditorLayout'), false)
      assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
      assert.equal(harness.reader.presentationState().state, 'closed')
      assert.equal(source.document.getText(), 'Original learner draft.\n')
      assert.equal(otherDraft.document.getText(), 'Original learner draft.\n')
      assert.equal(harness.groups[1]!.tabs.includes(otherDraft.tab), true)
      assert.equal(harness.runtimes.length, 0)
    } finally {
      held.release()
      registerPanel()
      await opening.catch(() => undefined)
      await harness.close()
    }
  })

test('first Study entry does not resize chat while a new application panel only reports optimistic focus', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
  const chat = harness.addSeparateEditorPart(),
    draft = harness.focusMutableDraft()
  const registerPanel = harness.delayPanelRegistration('codebook.scopedBrowser')
  chat.focus()
  const opening = harness.reader.open()
  void opening.catch(() => undefined)
  try {
    // Act
    await waitUntil(
      () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
      'pending native application',
      1_000,
    )
    // Assert: the main editor was measured before the pane existed, with the one focus hand-over to the learner's file (Cycle 0045 S1-F3; the hand-over followed the pane's registration before). The pane's provisional wrapper flags authorize no layout command against the chat part.
    const focusHandOvers = (): number =>
      harness.commands.filter(
        (command) => command === 'workbench.action.focusFirstEditorGroup',
      ).length
    assert.equal(focusHandOvers(), 1)
    assert.equal(harness.commands.includes('vscode.setEditorLayout'), false)
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    registerPanel()
    await opening
    assert.equal(focusHandOvers(), 1)
    assert.equal(harness.panelColumn('codebook.studyContext'), 3)
    assert.equal(harness.groups[3]!.tabs.includes(chat.tab), true)
    assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    // The chat, which held the keyboard when the entry began, has it again.
    assert.equal(chat.focused(), true)
  } finally {
    registerPanel()
    await opening.catch(() => undefined)
    await harness.close()
  }
})

test('chat focus acquired during application registration prevents first Study from arranging either editor part', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
  const chat = harness.addSeparateEditorPart(),
    draft = harness.focusMutableDraft()
  const registerPanel = harness.delayPanelRegistration('codebook.scopedBrowser')
  const opening = harness.reader.open()
  const rejected = assert.rejects(
    opening,
    /learner focus changed while the new application registered/,
  )
  try {
    // Act
    await waitUntil(
      () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
      'pending native application',
      1_000,
    )
    chat.focus()
    registerPanel()
    await rejected
    // Assert
    assert.equal(chat.focused(), true)
    assert.equal(harness.commands.includes('vscode.setEditorLayout'), false)
    assert.equal(
      harness.commands.includes('workbench.action.focusFirstEditorGroup'),
      false,
    )
    assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
  } finally {
    registerPanel()
    await opening.catch(() => undefined)
    await harness.close()
  }
})

for (const change of ['foreign tab', 'replacement group'] as const)
  test(`a ${change} during application registration prevents first Study from adopting the changed layout`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
    const chat = harness.addSeparateEditorPart(),
      draft = harness.focusMutableDraft()
    const registerPanel = harness.delayPanelRegistration(
      'codebook.scopedBrowser',
    )
    const opening = harness.reader.open()
    const rejected = assert.rejects(
      opening,
      /Native panes or learner focus changed/,
    )
    try {
      // Act
      await waitUntil(
        () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
        'pending native application',
        1_000,
      )
      if (change === 'foreign tab') harness.addForeignDraft(1)
      else harness.resyncEditorGroups('replace')
      registerPanel()
      await rejected
      // Assert
      assert.equal(harness.commands.includes('vscode.setEditorLayout'), false)
      assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
      assert.deepEqual(chat.layout(), {
        orientation: 1,
        groups: [{ size: 743 }],
      })
      assert.equal(draft.document.getText(), 'Original learner draft.\n')
      assert.equal(harness.runtimes.length, 0)
    } finally {
      registerPanel()
      await opening.catch(() => undefined)
      await harness.close()
    }
  })

for (const retirement of ['cancel', 'Close'] as const)
  test(`${retirement} during application registration cannot reserve panes after the late native tab appears`, async () => {
    // Arrange
    const harness = await workspaceHarness(false),
      cancellation = new AbortController()
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
    const chat = harness.addSeparateEditorPart(),
      draft = harness.focusMutableDraft()
    const registerPanel = harness.delayPanelRegistration(
      'codebook.scopedBrowser',
    )
    const opening = harness.reader.open(cancellation.signal)
    const rejected = assert.rejects(
      opening,
      retirement === 'cancel' ? /abort/i : /closed/i,
    )
    try {
      // Act
      await waitUntil(
        () => harness.panelColumn('codebook.scopedBrowser') !== undefined,
        'pending native application',
        1_000,
      )
      if (retirement === 'cancel') cancellation.abort()
      const closing =
        retirement === 'Close' ? harness.reader.close() : Promise.resolve()
      registerPanel()
      await rejected
      await closing
      // Assert
      assert.equal(harness.commands.includes('vscode.setEditorLayout'), false)
      assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
      assert.deepEqual(chat.layout(), {
        orientation: 1,
        groups: [{ size: 743 }],
      })
      assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
      assert.equal(draft.document.getText(), 'Original learner draft.\n')
    } finally {
      await opening.catch(() => undefined)
      await harness.close()
    }
  })

test('an existing three-pane Study can restore its presentation while preserving a separate chat part', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}, {}] })
  const chat = harness.addSeparateEditorPart()
  try {
    await harness.reader.open()
    const presentation = harness.reader.presentationState()

    // Act
    const result = await harness.reader.changePresentation({
      presentationId: presentation.presentationId,
      expectedRevision: presentation.presentationControlRevision,
      mode: 'living-book',
      action: 'restore',
    })

    // Assert
    assert.equal(result.mode, 'living-book')
    assert.equal(result.layoutConfirmed, true)
    assert.equal(harness.groups.length, 4)
    assert.equal(harness.groups[3]!.tabs.includes(chat.tab), true)
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    assert.equal(harness.runtimes.length, 0)
  } finally {
    await harness.close()
  }
})

test('Wiki entry from a retained Study keeps Context focus when the native primary webview emits a late focus event', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}, {}] })
  const chat = harness.addSeparateEditorPart(),
    draft = harness.focusMutableDraft()
  await harness.reader.open()
  harness.deferPrimaryFocusEcho()
  try {
    // Act
    await harness.reader.arrangeRepository(new AbortController().signal)
    // Assert
    assert.deepEqual(harness.editorLayout(), {
      orientation: 0,
      groups: [{}, {}, {}],
    })
    assert.equal(harness.focusedPanel(), 'codebook.studyContext')
    assert.equal(harness.groups.length, 4)
    assert.equal(harness.groups[3]!.tabs.includes(chat.tab), true)
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.equal(harness.runtimes.length, 0)
  } finally {
    await harness.close()
  }
})

test('Wiki entry from focused chat preserves its separate pane when its layout read reports a stale matching main grid', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}, {}] })
  const chat = harness.addSeparateEditorPart()
  const draft = harness.focusMutableDraft()
  await harness.reader.open()
  chat.focus()
  // Fault injection changes only the API report; the separate part still contains exactly one real native group.
  harness.reportSeparatePartLayout({
    orientation: 0,
    groups: [{ size: 0.35 }, { size: 0.35 }, { size: 0.3 }],
  })
  try {
    // Act
    await harness.reader.arrangeRepository(new AbortController().signal)
    // Assert
    assert.deepEqual(harness.editorLayout(), {
      orientation: 0,
      groups: [{}, {}, {}],
    })
    // Explicit Wiki navigation establishes main focus; foreign chat contents and geometry remain untouched.
    assert.equal(chat.focused(), false)
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    assert.equal(harness.groups.length, 4)
    assert.equal(harness.groups[3]!.tabs.includes(chat.tab), true)
    assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.equal(harness.runtimes.length, 0)
  } finally {
    await harness.close()
  }
})

test('a real fourth main pane remains learner-owned even when its tab list is empty and a separate chat part exists', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({
    orientation: 0,
    groups: [{ size: 220 }, { size: 220 }, { size: 220 }, { size: 220 }],
  })
  const chat = harness.addSeparateEditorPart(),
    draft = harness.focusMutableDraft(),
    originalLayout = harness.editorLayout()
  try {
    // Act
    await harness.reader.open()

    // Assert
    assert.deepEqual(harness.editorLayout(), originalLayout)
    assert.equal(harness.groups.length, 5)
    assert.deepEqual(harness.groups[3]!.tabs, [])
    assert.equal(harness.groups[4]!.tabs.includes(chat.tab), true)
    assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.equal(harness.commands.includes('vscode.setEditorLayout'), false)
    assert.equal(
      harness.reader
        .inspect()
        .view!.errors.some((error) =>
          error.includes('Existing editor groups were preserved'),
        ),
      true,
    )
  } finally {
    await harness.close()
  }
})

test('cold Wiki entry from the focused chat measures and reserves only the main editor grid', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
  const chat = harness.addSeparateEditorPart(),
    draft = harness.focusMutableDraft()
  const receipts: ReturnType<typeof harness.retainRepositoryFocus>[] = []
  chat.focus()
  try {
    // Act
    await harness.reader.arrangeRepository(
      new AbortController().signal,
      undefined,
      {
        begin() {},
        retainCurrentFocus(acquire) {
          const receipt = harness.retainRepositoryFocus(acquire)
          receipts.push(receipt)
          return receipt
        },
      },
    )
    // Assert
    assert.equal(harness.groups.length, 3)
    assert.equal(harness.groups[2]!.tabs.includes(chat.tab), true)
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    assert.equal(
      harness.commands.filter(
        (command) => command === 'workbench.action.focusFirstEditorGroup',
      ).length,
      1,
    )
    assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.equal(harness.runtimes.length, 0)
  } finally {
    for (const receipt of receipts) receipt.dispose()
    await harness.close()
  }
})

for (const primary of ['blank', 'settings'] as const)
  test(`cold Wiki resolves ${primary} primary focus through its real citation while retaining the draft and chat part`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    harness.useNativeLayout({
      orientation: 1,
      groups: [{ size: 330 }, { size: 330 }],
    })
    const original = harness.groups[0]!,
      opaqueTab = harness.useOpaquePrimary(primary),
      draft = harness.addForeignDraft(2)
    const chat = harness.addSeparateEditorPart()
    chat.focus()
    let acquisitions = 0
    try {
      // Act
      await harness.reader.arrangeRepository(
        new AbortController().signal,
        undefined,
        {
          begin() {},
          acquireSourceFocus: async () => {
            acquisitions++
            harness.focusMutableDraft()
            return (): void => {
              assert.equal(chat.focused(), false)
            }
          },
          retainCurrentFocus() {
            const focused = chat.focused()
            let disposed = false
            return {
              dispose(): void {
                disposed = true
              },
              assertRetained(): void {
                assert.equal(disposed, false)
                assert.equal(chat.focused(), focused)
              },
            }
          },
        },
      )
      // Assert
      assert.equal(acquisitions, 1)
      assert.equal(harness.groups[0], original)
      if (opaqueTab) assert.equal(original.tabs.includes(opaqueTab), true)
      assert.equal(harness.groups[1]!.tabs.includes(draft), true)
      assert.equal(draft.isDirty, true)
      assert.equal(harness.groups[2]!.tabs.includes(chat.tab), true)
      assert.deepEqual(chat.layout(), {
        orientation: 1,
        groups: [{ size: 743 }],
      })
      assert.equal(harness.commands.includes('vscode.setEditorLayout'), false)
      assert.equal(harness.runtimes.length, 0)
    } finally {
      await harness.close()
    }
  })

test('opening Wiki after Study acquires its citation from a Settings-focused main pane without changing chat or drafts', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
  const chat = harness.addSeparateEditorPart(),
    draft = harness.focusMutableDraft()
  await harness.reader.open()
  const retainedTabs = [...harness.groups[0]!.tabs],
    settings = harness.useOpaquePrimary('settings')
  harness.groups[0]!.tabs.push(...retainedTabs)
  chat.focus()
  let acquisitions = 0
  try {
    // Act
    await harness.reader.arrangeRepository(
      new AbortController().signal,
      undefined,
      {
        begin() {},
        acquireSourceFocus: async () => {
          acquisitions++
          harness.focusMutableDraft()
          return (): void => {
            assert.equal(chat.focused(), false)
          }
        },
      },
    )
    // Assert
    assert.equal(acquisitions, 1)
    assert.equal(harness.groups.length, 4)
    assert.equal(harness.groups[0]!.tabs.includes(settings!), true)
    assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.equal(harness.groups[3]!.tabs.includes(chat.tab), true)
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    assert.deepEqual(harness.editorLayout(), {
      orientation: 0,
      groups: [{}, {}, {}],
    })
    assert.equal(harness.runtimes.length, 0)
  } finally {
    await harness.close()
  }
})

for (const primary of ['application', 'text'])
  test(`a learner tab selected while borrowing ${primary} primary focus prevents a late Wiki arrangement or focus restoration`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}, {}] })
    const chat = harness.addSeparateEditorPart(),
      draft = harness.focusMutableDraft()
    await harness.reader.open()
    if (primary === 'text') harness.focusMutableDraft('primary.ts')
    harness.movePanel('codebook.studyContext', 3)
    // A manual geometry change invalidates the retained scope proof and requires an observable primary-focus measurement.
    harness.changeEditorLayout({
      orientation: 1,
      groups: [{ size: 200 }, { size: 300 }, { size: 400 }],
    })
    const original = harness.editorLayout(),
      mutations = harness.commands.filter(
        (command) => command === 'vscode.setEditorLayout',
      ).length
    const held = harness.holdNextCommand(
      'workbench.action.focusFirstEditorGroup',
    )
    const arranging = harness.reader.arrangeRepository(
        new AbortController().signal,
      ),
      rejected = assert.rejects(arranging, /primary editor selection changed/i)
    try {
      // Act
      await held.started
      draft.focus()
      held.release()
      await rejected
      // Assert
      assert.equal(harness.groups[0]!.activeTab, draft.tab)
      assert.equal(harness.focusedPanel(), undefined)
      assert.deepEqual(harness.editorLayout(), original)
      assert.equal(
        harness.commands.filter(
          (command) => command === 'vscode.setEditorLayout',
        ).length,
        mutations,
      )
      assert.equal(draft.document.getText(), 'Original learner draft.\n')
      assert.deepEqual(chat.layout(), {
        orientation: 1,
        groups: [{ size: 743 }],
      })
      assert.equal(harness.runtimes.length, 0)
    } finally {
      held.release()
      await arranging.catch(() => {})
      await harness.close()
    }
  })

test('a queued Wiki after Study preserves later learner focus before measuring an owned layout', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
  const draft = harness.focusMutableDraft(),
    chat = harness.addSeparateEditorPart()
  await harness.reader.open()
  const original = harness.editorLayout(),
    mutations = harness.commands.filter(
      (command) => command === 'vscode.setEditorLayout',
    ).length
  const held = harness.holdNextCommand('vscode.getEditorLayout')
  const earlier = harness.reader.arrangeRepository(
      new AbortController().signal,
    ),
    earlierRejected = assert.rejects(earlier, /changed/)
  await held.started
  let retained = true,
    starts = 0
  const queued = harness.reader.arrangeRepository(
    new AbortController().signal,
    undefined,
    {
      begin() {
        starts++
        if (!retained) throw new Error('Original learner focus changed.')
      },
    },
  )
  const queuedRejected = assert.rejects(
    queued,
    /Original learner focus changed/,
  )
  try {
    // Act
    retained = false
    chat.focus()
    held.release()
    await earlierRejected
    await queuedRejected
    // Assert
    assert.equal(starts, 1)
    assert.equal(chat.focused(), true)
    assert.deepEqual(harness.editorLayout(), original)
    assert.equal(
      harness.commands.filter((command) => command === 'vscode.setEditorLayout')
        .length,
      mutations,
    )
    assert.equal(harness.groups[0]!.tabs.includes(draft.tab), true)
    assert.equal(draft.document.getText(), 'Original learner draft.\n')
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
    assert.equal(harness.runtimes.length, 0)
  } finally {
    held.release()
    await Promise.allSettled([earlier, queued])
    await harness.close()
  }
})

test('cold Wiki retains ordinary text focus without invoking the optional cited-source acquisition', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
  harness.focusMutableDraft()
  const chat = harness.addSeparateEditorPart()
  let acquisitions = 0
  try {
    // Act
    await harness.reader.arrangeRepository(
      new AbortController().signal,
      undefined,
      {
        begin() {},
        acquireSourceFocus: async () => {
          acquisitions++
          return (): void => {}
        },
      },
    )
    // Assert
    assert.equal(acquisitions, 0)
    assert.equal(harness.groups.length, 3)
    assert.deepEqual(chat.layout(), { orientation: 1, groups: [{ size: 743 }] })
  } finally {
    await harness.close()
  }
})

/** Counts the tabs of one Codebook pane kind, in the registered or the main-thread form, for the dead-pane entry tests. @example codebookPaneTabs(harness, 'codebook.scopedBrowser') // 1 */
const codebookPaneTabs = (
  harness: Awaited<ReturnType<typeof workspaceHarness>>,
  kind: 'codebook.scopedBrowser' | 'codebook.studyContext',
): number =>
  harness.groups
    .flatMap((group) => group.tabs)
    .filter(
      (tab) =>
        'viewType' in tab.input &&
        [kind, `mainThreadWebview-${kind}`].includes(tab.input.viewType),
    ).length

test('a Learning Outline click after an extension-host restart closes the old host’s dead panes and opens one Application and one Study pane', async () => {
  // Arrange: the old host's Application pane is the visible tab of column 1, its Study pane sits in column 3 behind the focused learner draft, and the new Application panel registers a moment after it is created.
  const harness = await workspaceHarness()
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}, {}] })
  try {
    const articleSource = harness.groups[0]!.tabs[0]!,
      wiki = harness.groups[1]!.tabs[0]!
    const deadApplication = harness.leaveDeadCodebookPane(
        'codebook.scopedBrowser',
        1,
      ),
      deadStudy = harness.leaveDeadCodebookPane('codebook.studyContext', 3)
    const draft = harness.focusMutableDraft('mutable-notes.txt', 3)
    harness.delayPanelRegistration('codebook.scopedBrowser', true)
    // Act
    await harness.reader.select('repository/workspace/overview')
    // Assert
    const tabs = harness.groups.flatMap((group) => group.tabs)
    assert.equal(harness.reader.presentationState().state, 'open')
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(tabs.includes(deadApplication), false)
    assert.equal(tabs.includes(deadStudy), false)
    assert.equal(codebookPaneTabs(harness, 'codebook.scopedBrowser'), 1)
    assert.equal(codebookPaneTabs(harness, 'codebook.studyContext'), 1)
    assert.equal(tabs.includes(draft.tab), true)
    assert.equal(tabs.includes(articleSource), true)
    assert.equal(tabs.includes(wiki), true)
    assert.equal(harness.reader.inspect().view!.errors.length, 0)
  } finally {
    await harness.close()
  }
})

test('opening a recording after an extension-host restart closes the old host’s dead Application pane and presents the recording in one Application pane', async () => {
  // Arrange: the old host's Application pane is the visible tab of column 1 and a captured source it left has focus in column 2; the new Application panel registers a moment after it is created.
  const harness = await recordedReaderHarness(true)
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
  try {
    const articleSource = harness.groups[0]!.tabs[0]!,
      wiki = harness.groups[1]!.tabs[0]!
    const deadApplication = harness.leaveDeadCodebookPane(
      'codebook.scopedBrowser',
      1,
    )
    harness.restoreLeftoverCapturedSource({ column: 2 })
    harness.delayPanelRegistration('codebook.scopedBrowser', true)
    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    // Assert: a recording uses the summary sidebar, so the editor area holds the Application pane and no Study pane.
    const tabs = harness.groups.flatMap((group) => group.tabs)
    assert.equal(harness.reader.presentationState().state, 'open')
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(tabs.includes(deadApplication), false)
    assert.equal(codebookPaneTabs(harness, 'codebook.scopedBrowser'), 1)
    assert.equal(codebookPaneTabs(harness, 'codebook.studyContext'), 0)
    assert.equal(tabs.includes(articleSource), true)
    assert.equal(tabs.includes(wiki), true)
    assert.equal(harness.reader.inspect().view!.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=a cold open asks the editor to close the dead panes and goes on when the editor keeps one; fails_when=the cold open no longer sends the close request, or stops over the refusal; why_new=Cycle 0044 0037-D8: the earlier assertions held without the close step and with a fake editor that closed all tabs or none; seam=leaveDeadCodebookPane refuseClose, tabCloseRequests
test('a dead Codebook pane the editor refuses to close does not stop the Study workspace from opening', async () => {
  // Arrange: the editor keeps the dead Application pane of column 1, as it may for a tab it cannot release, and lets the dead Study pane of column 3 close.
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}, {}] })
  try {
    const deadApplication = harness.leaveDeadCodebookPane(
        'codebook.scopedBrowser',
        1,
        { refuseClose: true },
      ),
      deadStudy = harness.leaveDeadCodebookPane('codebook.studyContext', 3)
    const draft = harness.focusMutableDraft('mutable-notes.txt', 3)
    // Act
    await harness.reader.open()
    // Assert: the reader opens beside the pane that stayed.
    const tabs = harness.groups.flatMap((group) => group.tabs)
    assert.deepEqual(harness.tabCloseRequests()[0], [
      deadApplication,
      deadStudy,
    ])
    assert.equal(harness.reader.presentationState().state, 'open')
    assert.equal(tabs.includes(deadApplication), true)
    assert.equal(tabs.includes(deadStudy), false)
    assert.equal(tabs.includes(draft.tab), true)
    assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
    assert.equal(harness.panelColumn('codebook.studyContext'), 3)
  } finally {
    await harness.close()
  }
})

// Value: protects=a cold open goes on when the editor rejects its close request; fails_when=the rejection of the close request ends the open; why_new=Cycle 0044 0037-D8: the fake editor could refuse a close but never reject the request; seam=rejectNextTabClose
test('a close request the editor rejects does not stop the Study workspace from opening', async () => {
  // Arrange: the editor rejects the close request, as it does when the request is cancelled.
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}, {}] })
  try {
    const deadStudy = harness.leaveDeadCodebookPane('codebook.studyContext', 3)
    harness.focusMutableDraft('mutable-notes.txt', 3)
    harness.rejectNextTabClose()
    // Act
    await harness.reader.open()
    // Assert
    assert.deepEqual(harness.tabCloseRequests()[0], [deadStudy])
    assert.equal(harness.reader.presentationState().state, 'open')
    assert.equal(
      harness.groups.flatMap((group) => group.tabs).includes(deadStudy),
      true,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a cold open that is not a selection closes the captured-source tabs an earlier session left, and keeps another workspace's; fails_when=only the dead panes are closed at a cold open; why_new=Cycle 0044 0037-I2: the leftover captured-source tab was closed by a selection only; seam=restoreLeftoverCapturedSource
test('a Learning Outline click after an extension-host restart closes the leftover captured-source tab of an earlier session', async () => {
  // Arrange: column 2 holds a leftover captured source of this workspace and one of another workspace, both inactive; the learner's draft has focus in column 3.
  const harness = await workspaceHarness()
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}, {}] })
  try {
    const leftover = harness.restoreLeftoverCapturedSource({
        active: false,
        column: 2,
      }),
      foreign = harness.restoreLeftoverCapturedSource({
        active: false,
        authority: 'f'.repeat(64),
        column: 2,
      })
    const draft = harness.focusMutableDraft('mutable-notes.txt', 3)
    // Act
    await harness.reader.select('repository/workspace/overview')
    // Assert
    const tabs = harness.groups.flatMap((group) => group.tabs)
    assert.equal(harness.reader.presentationState().state, 'open')
    assert.equal(tabs.includes(leftover), false)
    assert.equal(tabs.includes(foreign), true)
    assert.equal(tabs.includes(draft.tab), true)
  } finally {
    await harness.close()
  }
})

// Value: protects=keyboard focus is in the new Study pane after a cold open closed the dead pane that had focus; fails_when=the cold open ends with focus on no Codebook pane after the close; why_new=Cycle 0044 0037-F6, 0037-D8: no cold open started with the dead pane focused; seam=leaveDeadCodebookPane focused, focusedPanel
test('a Learning Outline click with the old host’s dead Study pane focused ends with keyboard focus in the new Study pane', async () => {
  // Arrange: the old host's Study pane has focus as the only tab of column 3.
  const harness = await workspaceHarness()
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}, {}] })
  try {
    const deadStudy = harness.leaveDeadCodebookPane(
      'codebook.studyContext',
      3,
      {
        focused: true,
      },
    )
    // Act
    await harness.reader.select('repository/workspace/overview')
    // Assert
    assert.equal(harness.reader.presentationState().state, 'open')
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(
      harness.groups.flatMap((group) => group.tabs).includes(deadStudy),
      false,
    )
    assert.equal(harness.focusedPanel(), 'codebook.studyContext')
  } finally {
    await harness.close()
  }
})

// Value: protects=keyboard focus is moved to the learning summary after a recording's cold open closed the dead pane that had focus; fails_when=the recording entry no longer focuses its summary view after the close, so focus stays where the closed pane was; why_new=Cycle 0044 0037-F6: no recording was opened with the dead pane focused; seam=leaveDeadCodebookPane focused, commands
test('opening a recording with the old host’s dead Application pane focused ends with keyboard focus moved to the learning summary', async () => {
  // Arrange: the old host's Application pane has focus in column 1.
  const harness = await recordedReaderHarness(true)
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
  try {
    const deadApplication = harness.leaveDeadCodebookPane(
      'codebook.scopedBrowser',
      1,
      { focused: true },
    )
    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    // Assert: the summary view was focused after the dead pane's close request.
    assert.equal(
      harness.groups.flatMap((group) => group.tabs).includes(deadApplication),
      false,
    )
    assert.deepEqual(harness.tabCloseRequests()[0], [deadApplication])
    assert.equal(
      harness.commands.includes('codebook.learningSummary.focus'),
      true,
    )
    assert.equal(harness.summary.visible, true)
    assert.equal(harness.reader.inspect().view!.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=a cold open closes the old host's dead Repository Wiki pane; fails_when=only the Application and Study view types count as Codebook panes; why_new=Cycle 0044 0037-N6b: no test left a dead Wiki pane; seam=leaveDeadCodebookPane 'codebook.repositoryWiki'
test('a Learning Outline click after an extension-host restart closes the old host’s dead Repository Wiki pane', async () => {
  // Arrange: the old host's Repository Wiki pane has focus in the only group; this host's Wiki reader has no panel.
  const harness = await workspaceHarness()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  try {
    const deadWiki = harness.leaveDeadCodebookPane(
      'codebook.repositoryWiki',
      1,
      { focused: true },
    )
    // Act
    await harness.reader.select('repository/workspace/overview')
    // Assert
    assert.equal(harness.reader.presentationState().state, 'open')
    assert.equal(
      harness.groups.flatMap((group) => group.tabs).includes(deadWiki),
      false,
    )
    assert.deepEqual(harness.tabCloseRequests()[0], [deadWiki])
  } finally {
    await harness.close()
  }
})

// Value: protects=a cold open places its panes in columns 1 and 3 after the dead pane's close removed the first editor group and renumbered the others; fails_when=the cold open keeps column numbers it read before the close; why_new=Cycle 0044 0037-PR4: the cold-open tests kept every group; seam=leaveDeadCodebookPane, useOpaquePrimary
test('a Learning Outline click places the panes after closing the dead Application pane removed the first editor group', async () => {
  // Arrange: the old host's Application pane is the only tab of column 1; the learner's draft has focus in column 2 and column 3 is empty.
  const harness = await workspaceHarness()
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}, {}] })
  try {
    harness.useOpaquePrimary('blank')
    const deadApplication = harness.leaveDeadCodebookPane(
      'codebook.scopedBrowser',
      1,
    )
    const draft = harness.focusMutableDraft('mutable-notes.txt', 2)
    // Act
    await harness.reader.select('repository/workspace/overview')
    // Assert
    const tabs = harness.groups.flatMap((group) => group.tabs)
    assert.equal(harness.reader.presentationState().state, 'open')
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(tabs.includes(deadApplication), false)
    assert.equal(tabs.includes(draft.tab), true)
    assert.equal(harness.groups.length, 3)
    assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
    assert.equal(harness.panelColumn('codebook.studyContext'), 3)
    assert.equal(harness.reader.inspect().view!.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=a live entry from the Study layout in a window the learner has not split; fails_when=the arrangement counts the Study pane's group while the editor has not yet closed the disposed pane's tab, and reports "Existing editor groups were preserved" with the layout left unconfirmed; why_new=native run of 2026-10-04 (live entry of run 92c27590, a16-panel-scroll.png); seam=workspace harness closing a disposed panel's tab one task later
test('a live entry from the Study layout arranges the application above the source when the editor closes the retired Study pane a moment after its disposal', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
    await harness.reader.open()
    const groupsOfStudyLayout = harness.groups.length
    harness.closeDisposedPanelTabsLater()
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })
    await [...harness.service.records.values()][0]!.preparation

    // Act
    await harness.reader.open()

    // Assert
    assert.equal(groupsOfStudyLayout, 3)
    assert.equal(harness.reader.inspect().view!.errors.join(' | '), '')
    assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
    assert.equal(harness.groups.length, 2)
    assert.equal(harness.reader.inspect().presentation.layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

for (const besideChat of [false, true])
  // Value: protects=retirement before native measurement and one final arrangement measurement; fails_when=a disposed Context tab is measured or arrange repeats its initial read while the chat does not hold the keyboard (a keyboard borrowed from the chat reads the layout once more within the same measurement); why_new=Cycle 0045 SP-5 with PC-3.8, reconciled with dedicated App preparation; the tab's close held until the final arrangement began, so its wait is reached (Cycle 0050 F240); the reader's own refresh began a second Live entry while the run prepared, whose final arrangement started after the explicit open returned on a loaded machine (Cycle 0147 FT3); seam=passthrough native-command and arrange observers installed before the run starts, the final arrangement told by the context pane it retires (F154), the reader's own refresh timer stopped so the explicit open is the run's only Live entry; no_claim=a Live entry the reader's own refresh begins, and its keyboard return
  test(`live entry waits for retired Study tabs before measurement and measures its final arrangement once${besideChat ? ', returning the keyboard to chat' : ''}`, async () => {
    // Arrange: native tab retirement is delayed, and App preparation has its own separate measurements.
    const harness = await workspaceHarness()
    const executeCommand = harness.editor.commands.executeCommand,
      arrange = harness.reader['arrange'],
      readsWithRetiredTab: boolean[] = [],
      chatKeyboardAtReads: boolean[] = [],
      startedArrangements: Promise<void>[] = [],
      arrangements: {
        retiresContextPane: boolean
        commands: string[]
        readsWithRetiredTab: boolean[]
        chatKeyboardAtReads: boolean[]
      }[] = []
    try {
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
      const chat = besideChat ? harness.addSeparateEditorPart() : undefined
      await harness.reader.open()
      harness.closeDisposedPanelTabsLater()
      // The editor closes the retired Study context tab only once the final arrangement began, so that arrangement meets the tab and must wait for its close (F240).
      harness.holdDisposedPanelTabCloses()
      // The reader's own refresh would begin a second Live entry while the run prepares (F154); on a loaded machine that entry's final arrangement started after the explicit open below returned, and its start knew no chat keyboard to give back (Cycle 0147 FT3). With its timer stopped, the explicit open is the run's only Live entry.
      readerSeams(harness).stopOwnTimer()
      harness.letStartsLeaveStudy()
      // Observe actual native effects without changing their arguments, responses or timing, from before the run starts.
      harness.editor.commands.executeCommand = async (...args) => {
        if (args[0] === 'vscode.getEditorLayout') {
          chatKeyboardAtReads.push(chat?.focused() === true)
          readsWithRetiredTab.push(
            harness.groups.some((group) =>
              group.tabs.some(
                (tab) =>
                  tab.input instanceof harness.editor.TabInputWebview &&
                  tab.input.viewType === 'codebook.studyContext',
              ),
            ),
          )
        }
        return executeCommand.call(harness.editor.commands, ...args)
      }
      harness.reader['arrange'] = (...args): Promise<void> => {
        const started = (async (): Promise<void> => {
          const start = harness.commands.length,
            readsStart = readsWithRetiredTab.length
          // The learner types in the chat when the final arrangement begins beside it: the measurement then meets a chat that holds the keyboard, which is the premise of the extra layout read asserted below.
          if (args[5] !== undefined) chat?.focusTab()
          const arranged = arrange.apply(harness.reader, args)
          // The arrangement that retires the context pane runs up to its wait for the tab's close in this turn; the editor closes the tab in the next one.
          if (args[5] !== undefined)
            setImmediate(() => harness.closePendingDisposedPanelTabs())
          try {
            await arranged
          } finally {
            arrangements.push({
              // The final arrangement of a live entry is the one that retires the Study context pane (its sixth argument).
              retiresContextPane: args[5] !== undefined,
              commands: harness.commands.slice(start),
              readsWithRetiredTab: readsWithRetiredTab.slice(readsStart),
              chatKeyboardAtReads: chatKeyboardAtReads.slice(readsStart),
            })
          }
        })()
        // Every arrangement the reader started is awaited before the assertions: one still running on a loaded machine is waited for, never counted as missing.
        startedArrangements.push(started)
        return started
      }
      harness.service.start({
        instanceId: harness.service.instanceId,
        profile: 'repository-browser',
        configuration: harness.configuration,
        key: randomUUID(),
      })
      await [...harness.service.records.values()][0]!.preparation
      // Name the actual chat tab so this entry owns its final focus return.
      chat?.focusTab()
      const commandsBefore = harness.commands.length

      // Act
      await harness.reader.open()
      // An arrangement the open did not wait for (F154) still finishes before anything is asserted.
      await Promise.all(startedArrangements)

      // Assert: preparation owns its extra reads; the final arrangement measures only once after retirement.
      assert.equal(harness.reader.inspect().view!.errors.join(' | '), '')
      assert.equal(harness.reader.inspect().presentation.layoutConfirmed, true)
      assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
      const finalArrangements = arrangements.filter(
        (arrangement) => arrangement.retiresContextPane,
      )
      assert.equal(finalArrangements.length, 1)
      const {
        commands,
        readsWithRetiredTab: finalReads,
        chatKeyboardAtReads: finalChatKeyboardAtReads,
      } = finalArrangements[0]!
      assert.equal(finalReads.length > 0, true)
      assert.equal(finalReads.includes(true), false)
      const batch = commands.indexOf('runCommands')
      assert.notEqual(batch, -1)
      // The measurement beside the chat's editor part reads the layout once more after it borrowed the main editor's first group (readMainEditorGrid), when the keyboard was with the chat as the measurement began; that second read belongs to the same measurement.
      const layoutReadsBeforeBatch = commands
        .slice(0, batch)
        .filter((command) => command === 'vscode.getEditorLayout').length
      // The premise: the chat holds the keyboard at the first read exactly when the arrangement stands beside the chat.
      assert.equal(finalChatKeyboardAtReads[0], besideChat)
      assert.equal(layoutReadsBeforeBatch, besideChat ? 2 : 1)
      if (chat) {
        assert.equal(chat.focused(), true)
        assert.deepEqual(
          harness.commands
            .slice(commandsBefore)
            .filter((command) => command === 'composer.focusComposer'),
          ['composer.focusComposer'],
        )
      }
    } finally {
      harness.editor.commands.executeCommand = executeCommand
      harness.reader['arrange'] = arrange
      await harness.close()
    }
  })

// Value: protects=a live entry measuring the layout only after the editor closed the retired Study tab, when the close comes while the reader first waits for it; fails_when=the entry reads the layout while the retired Study tab is still open (the first wait for it is gone); why_new=Cycle 0064 task 94 (D5): the late-close test above reaches the arrangement's own wait only after two timeouts, so the early close is its counterpart; seam=passthrough layout-read observer and the reader's wait for the retired tab, which releases the held close
test('live entry measures the layout only after the editor closed the retired Study tab it first waited for', async () => {
  // Arrange: the editor closes the retired Study context tab as soon as the reader first waits for it.
  const harness = await workspaceHarness()
  const executeCommand = harness.editor.commands.executeCommand,
    retiredStudyPaneClosed = harness.reader['retiredStudyPaneClosed'],
    prepareApplicationGroup = harness.reader['prepareApplicationGroup'],
    layoutReadsWithRetiredTab: boolean[] = [],
    retiredTabAtApplicationPreparation: boolean[] = []
  const hasRetiredTab = (): boolean =>
    harness.groups.some((group) =>
      group.tabs.some(
        (tab) =>
          tab.input instanceof harness.editor.TabInputWebview &&
          tab.input.viewType === 'codebook.studyContext',
      ),
    )
  let waitsForRetiredTab = 0
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
    await harness.reader.open()
    harness.closeDisposedPanelTabsLater()
    harness.holdDisposedPanelTabCloses()
    harness.editor.commands.executeCommand = async (...args) => {
      if (args[0] === 'vscode.getEditorLayout')
        layoutReadsWithRetiredTab.push(hasRetiredTab())
      return executeCommand.call(harness.editor.commands, ...args)
    }
    harness.reader['retiredStudyPaneClosed'] = (...args): Promise<void> => {
      waitsForRetiredTab += 1
      // The editor closes the tab in the turn after the reader began waiting for it.
      setImmediate(() => harness.closePendingDisposedPanelTabs())
      return retiredStudyPaneClosed.apply(harness.reader, args)
    }
    harness.reader['prepareApplicationGroup'] = (...args) => {
      retiredTabAtApplicationPreparation.push(hasRetiredTab())
      return prepareApplicationGroup.apply(harness.reader, args)
    }
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })
    await [...harness.service.records.values()][0]!.preparation
    const readsBefore = layoutReadsWithRetiredTab.length,
      preparationsBefore = retiredTabAtApplicationPreparation.length

    // Act
    await harness.reader.open()

    // Assert: no layout read of the entry met the retired tab, and the entry waited for it.
    assert.equal(harness.reader.inspect().view!.errors.join(' | '), '')
    assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
    assert.equal(waitsForRetiredTab > 0, true)
    const readsOfEntry = layoutReadsWithRetiredTab.slice(readsBefore)
    assert.equal(readsOfEntry.length > 0, true)
    assert.equal(readsOfEntry.includes(true), false)
    // The entry prepares the Application group only once the retired tab is gone.
    const preparationsOfEntry =
      retiredTabAtApplicationPreparation.slice(preparationsBefore)
    assert.equal(preparationsOfEntry.length > 0, true)
    assert.equal(preparationsOfEntry.includes(true), false)
  } finally {
    harness.editor.commands.executeCommand = executeCommand
    harness.reader['retiredStudyPaneClosed'] = retiredStudyPaneClosed
    harness.reader['prepareApplicationGroup'] = prepareApplicationGroup
    await harness.close()
  }
})

// Value: protects=the layout confirmation of a live run surviving Cursor's habit of giving every editor group a new object with each tab change; fails_when=a replaced group object without a known tab (the Agent chat's group) or without any tab counts as another group, so the receipt the entry took no longer matches and the run reaches ready with "The native editor layout receipt no longer matches the Study panes."; why_new=Cycle 0045 NF-6 (observed on candidate 13 in Cursor 3.23.12: five such events during one entry, no receipt at ready); seam=workspace harness with a separate editor part and the fake editor's group object replacement
test('a live entry in Cursor stays confirmed when the editor rebuilds the source group as its placeholder source tab closes', async () => {
  // Arrange: Cursor: the Agent chat is a tab of its own editor part, and every tab that opens, closes or comes to the front gives all editor groups new objects. The reader shows the confirmed Study layout.
  const harness = await workspaceHarness()
  // The test enters the run with its own refresh: a tick of the reader's timer while the run prepares would enter the run first, and the test's own refresh would answer while the layout is still being arranged.
  readerSeams(harness).stopOwnTimer()
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
    const chat = harness.addSeparateEditorPart()
    harness.replaceGroupObjectsOnTabChanges()
    await harness.reader.open()
    const before = harness.reader.inspect().presentation,
      sourceGroupBefore = harness.groups.find((group) => group.viewColumn === 2)
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })
    await [...harness.service.records.values()][0]!.preparation

    // Act
    await harness.reader.open()

    // Assert
    const ready = harness.reader.inspect().presentation,
      sourceGroup = harness.groups.find((group) => group.viewColumn === 2)
    assert.equal(before.layoutConfirmed, true)
    assert.equal(harness.reader.inspect().view!.errors.join(' | '), '')
    assert.equal(ready.layoutConfirmed, true)
    assert.equal(ready.reason, undefined)
    assert.equal(ready.panes.appColumn, 1)
    assert.equal(ready.panes.sourceColumn, 2)
    assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
    // The editor rebuilt the source group: it is another object in the same column, and the chat keeps its tab in the group behind the two panes.
    assert.notEqual(sourceGroup, sourceGroupBefore)
    assert.equal(
      harness.groups.find((group) => group.tabs.includes(chat.tab))?.viewColumn,
      3,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the layout confirmation of a live run that starts from the three-pane Study layout an agent's selection arranged in Cursor; fails_when=the entry closes the context pane and its group, the editor replaces every group object with each of those tab changes, and the run reaches ready with "The native editor layout receipt no longer matches the Study panes." and no layout receipt; why_new=Cycle 0045 NF-6, open again after the second native round (owed check 2, take o2b: confirmed before the start, no receipt at ready; the first part's test entered from a reader the test opened itself, with the Application pane in front); seam=workspace harness with a separate editor part, the fake editor's group object replacement and the reader's refresh
test("a live entry from the three-pane Study layout stays confirmed when the context pane's group closes and the editor replaces every group object", async () => {
  // Arrange: as the editor API reported it in Cursor before the start: a selection made with the learner's file focused arranged the three panes, the Application pane shares the first group with that file, the captured source is in the second, the Study pane in the third and the Agent chat's group is the fourth.
  const harness = await workspaceHarness()
  // The test enters the run with its own refresh: a tick of the reader's timer just before it would enter the run first, and the assertions would read a layout that is still being arranged.
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.groups.at(-1)!.tabs = []
  harness.groups.at(-1)!.activeTab = undefined
  const chat = harness.addSeparateEditorPart()
  harness.replaceGroupObjectsOnTabChanges()
  try {
    const learnerFile = harness.focusMutableDraft('actions.ts', 1)
    const closed = harness.reader.presentationState()
    const selected = await harness.reader.changePresentation({
      presentationId: closed.presentationId,
      expectedRevision: closed.presentationControlRevision,
      mode: 'study-workspace',
      action: 'select',
    })
    const firstGroupBefore = harness.groups.find(
      (group) => group.viewColumn === 1,
    )
    // Cursor closes the context pane's tab, and then its group, a moment after the entry disposed the pane: while the entry measures the main editor.
    harness.closeDisposedPanelTabsDuringLayoutRead()
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })
    await [...harness.service.records.values()][0]!.preparation

    // Act: the reader's own refresh enters the run, as it does after an agent's start.
    await readerSeams(harness)
      .refresh()
      .catch(() => undefined)

    // Assert
    const ready = harness.reader.inspect().presentation
    assert.equal(selected.layoutConfirmed, true)
    assert.equal(selected.panes.contextColumn, 3)
    assert.equal(firstGroupBefore?.tabs.includes(learnerFile.tab), true)
    assert.equal(readerSeams(harness).isLiveArrangement(), true)
    assert.deepEqual(readerSeams(harness).errorLines(), [])
    assert.equal(ready.layoutConfirmed, true)
    assert.equal(ready.reason, undefined)
    assert.equal(ready.panes.appColumn, 1)
    assert.equal(ready.panes.sourceColumn, 2)
    assert.equal(ready.panes.contextColumn, undefined)
    assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
    assert.equal(harness.groups.length, 4)
    assert.equal(
      harness.groups
        .find((group) => group.viewColumn === 2)!
        .tabs.includes(learnerFile.tab),
      true,
    )
    assert.equal(learnerFile.document.getText(), 'Original learner draft.\n')
    assert.equal(learnerFile.tab.isDirty, true)
    // Only the created Context group retires; the dedicated App and both original main groups remain before chat.
    assert.equal(
      harness.groups.find((group) => group.tabs.includes(chat.tab))?.viewColumn,
      4,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=Open replay during a live run: the learner reaches the test replay's transport, position and summary in the summary composition (the Learning summary in the chat's place) instead of a replay shown only in the Application, the slot and the debugger; fails_when=the live composition is kept while a test replay is opening or selected, or the Study pane comes back for it; why_new=Cycle 0050 F208 (N49 Cursor part 7), changed in Cycle 0051 (DS-A, moves with D8, F123): a test replay no longer lives in the Study pane; seam=workspaceHarness with the controlled runtime, the reader's open, returnToCurrent and openLearningReplay, panelColumn, the harness's summary view
test('Open replay during a live run enters the summary composition with the test replay selected', async () => {
  // Arrange: the learner returned the Study to the current run, and a run started, so the reader stands in the Live composition without a Study pane.
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.groups.at(-1)!.tabs = []
  harness.groups.at(-1)!.activeTab = undefined
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    harness.focusMutableDraft('actions.ts', 1)
    await harness.reader.open()
    const overview = harness.reader.presentationState()
    await harness.reader.returnToCurrent({
      presentationId: overview.presentationId,
      expectedRevision: overview.reader.contentRevision,
    })
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })
    await [...harness.service.records.values()][0]!.preparation
    await readerSeams(harness).refresh()
    assert.equal(harness.panelColumn('codebook.studyContext'), undefined)

    // Act
    await harness.reader.openLearningReplay(history.studyId)

    // Assert
    assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
    assert.equal(harness.summary.visible, true)
    assert.equal(harness.postedMessages().at(-1)?.replayFamily, 'test')
    assert.equal(
      harness.reader.inspect().view?.nodeHistory?.header.studyId,
      history.studyId,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the explicit Open Study Workspace after a run left the Application pane outside the group Codebook allocated for it (a failed Return Current kept the record): the open reconciles the pane where it stands, instead of refusing with "The Application group changed"; fails_when=an explicit open takes the kept record for a background capture and throws the refusal that only a background acquisition should keep; why_new=Cycle 0050 F208 cause (b) (N49 Cursor part 7); seam=workspaceHarness with the controlled runtime, movePanel, the reader's open and returnToCurrent, panelColumn, errorLines
test('Open Study Workspace after the Application pane left its allocated group opens without the Application group refusal', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  await harness.reader.attach(harness.service)
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.groups.at(-1)!.tabs = []
  harness.groups.at(-1)!.activeTab = undefined
  try {
    harness.focusMutableDraft('actions.ts', 1)
    await harness.reader.open()
    const overview = harness.reader.presentationState()
    await harness.reader.returnToCurrent({
      presentationId: overview.presentationId,
      expectedRevision: overview.reader.contentRevision,
    })
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })
    await [...harness.service.records.values()][0]!.preparation
    await readerSeams(harness).refresh()
    const appColumn = harness.panelColumn('codebook.scopedBrowser')!
    harness.movePanel('codebook.scopedBrowser', appColumn + 1)
    assert.notEqual(harness.panelColumn('codebook.scopedBrowser'), appColumn)

    // Act
    const opening = harness.reader.open().then(
      () => 'opened',
      (error: unknown) => String(error),
    )

    // Assert
    assert.equal(await opening, 'opened')
    assert.deepEqual(readerSeams(harness).errorLines(), [])
    assert.notEqual(harness.panelColumn('codebook.scopedBrowser'), undefined)
  } finally {
    await harness.close()
  }
})

// Value: protects=Focus Explanation for a test replay whose Learning summary is hidden: the command shows the summary again so the position and summary are reachable, instead of changing nothing visible; fails_when=the focus action changes nothing, or opens the Study pane the summary composition closes; why_new=Cycle 0050 F208, changed in Cycle 0051 (DS-A and DS-E, moves with D8, F123): a test replay's content is the Learning summary's; seam=workspaceHarness, openLearningReplay, hideSummary, the reader's focus-context action, panelColumn
test('Focus Explanation shows the hidden Learning summary of a selected test replay and keeps the Study pane closed', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.reader.openLearningReplay(history.studyId)
    harness.hideSummary()

    // Act
    await harness.reader.action('focus-context')

    // Assert
    assert.equal(harness.summary.visible, true)
    assert.equal(harness.panelColumn('codebook.studyContext'), undefined)
  } finally {
    await harness.close()
  }
})

/** The `vscode.moveViews` argument that gives the Learning summary a tab of its own in the secondary side bar, as the tests below hard-code it (Cycle 0161, Issue 405, D1). */
const SUMMARY_OWN_TAB_MOVE = {
  viewIds: ['codebook.learningSummary'],
  destinationId: 'workbench.view.extension.codebookLearningSide',
}

/** The notification a profile the older release moved into the Chat container gets, with its two buttons; its text claims nothing about where the summary sits now (Cycle 0161, Issue 405, R7). */
const SUMMARY_IN_CHAT_NOTICE = {
  message:
    'Codebook can give the Learning summary a tab of its own in the secondary side bar, beside the chats, where all of it shows.',
  items: ['Move to Own Tab', 'Keep Current Place'],
}

/** The notification a profile gets, in every editor session until its button answers, when the editor refused or lacks the move, with its one button. */
const SUMMARY_MOVE_REFUSED_NOTICE = {
  message:
    'Codebook could not give the Learning summary a tab of its own in the secondary side bar. To place it yourself, choose "New Secondary Side Bar Entry" in the list that opens.',
  items: ['Move Learning Summary…'],
}

/** The notification a profile gets, in every editor session until its button answers, when the move of the summary gave no answer (the profile holds `pending`), with its one button; its text claims nothing about where the summary sits. */
const SUMMARY_MOVE_UNCONFIRMED_NOTICE = {
  message:
    'Codebook could not confirm that the Learning summary moved into a tab of its own in the secondary side bar. If it is not there, choose "New Secondary Side Bar Entry" in the list that opens to place it yourself.',
  items: ['Move Learning Summary…'],
}

/**
 * Lists the notifications the reader showed to place the Learning summary, apart from every other information message.
 * @param harness - The workspace harness whose information messages are read.
 * @returns The messages whose buttons are Codebook's two placement buttons, in the order shown.
 * @example summaryPlacementNotices(harness) // => [SUMMARY_IN_CHAT_NOTICE]
 */
const summaryPlacementNotices = (
  harness: Awaited<ReturnType<typeof workspaceHarness>>,
) =>
  harness.informationMessages.filter(
    ({ items }) =>
      items.includes('Move to Own Tab') ||
      items.includes('Move Learning Summary…'),
  )

// Value: protects=the Learning summary's place in VS Code's secondary side bar as a tab of its own, beside the chat and as wide as the column (the PNG's region 2), without overriding the learner: the learner's first Open replay in a profile moves the view into the extension's own empty container once, later opens never move it again, and a fresh profile is told nothing; fails_when=the move goes to the Chat container (`workbench.panel.chat`, where the summary shows 120-140 px under the chat), repeats at every open, runs at no open, the placement status is not kept as moved, or a notice is shown; why_new=Cycle 0161 D1 (Issue 405: E1 proved the own container in VS Code 1.149.0), replaces Cycle 0050 F209's move into the Chat container; seam=workspaceHarness (VS Code), openLearningReplay, the fake vscode.moveViews and the profile state; no_claim=the real placement: the harness fakes the host's `vscode.moveViews`, so green proves only the command and its argument, and Task 5's native check in VS Code and Devin Desktop proves the tab and its width
test('the first Open replay of a profile in VS Code gives the Learning summary a tab of its own in the secondary side bar once and later opens leave it', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')

    // Act
    await harness.reader.openLearningReplay(history.studyId)
    const afterFirst = harness.moveViewsCalls()
    await harness.reader.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(afterFirst, [SUMMARY_OWN_TAB_MOVE])
    assert.deepEqual(harness.moveViewsCalls(), [SUMMARY_OWN_TAB_MOVE])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'moved',
    )
    assert.equal(
      harness.profileState.get('codebook.summaryBesideChatMoved.v1'),
      undefined,
    )
    assert.deepEqual(summaryPlacementNotices(harness), [])
  } finally {
    await harness.close()
  }
})

// Value: protects=a learner's place for the Learning summary in a profile the older release moved into the Chat container: Codebook cannot tell its own earlier placement from a place the learner chose afterwards, so it moves nothing by itself and asks once per editor session; fails_when=the profile is moved without an answer, the offer is missing, shown twice in one session, or stores an answer nobody gave; why_new=Cycle 0161 D1 (Issue 405, owner decision O2); seam=workspaceHarness (VS Code) with the old profile key set, openLearningReplay, the harness's information messages; no_claim=what the learner sees of the notification (the harness fakes it), and whether VS Code's own notification stays up long enough to be read
test('a profile the older release moved into the Chat container is offered a tab of its own once per editor session and is not moved by itself', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.profileState.set('codebook.summaryBesideChatMoved.v1', true)
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')

    // Act
    await harness.reader.openLearningReplay(history.studyId)
    await harness.reader.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(summaryPlacementNotices(harness), [SUMMARY_IN_CHAT_NOTICE])
    assert.deepEqual(harness.moveViewsCalls(), [])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      undefined,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's answer to the Chat-container offer: pressing Move to Own Tab gives the summary its own tab once and records it, so no offer or move follows in a later editor session; fails_when=the button moves nothing, moves into the Chat container, moves again in a later session, shows the offer again in a later session, or leaves the new profile key unwritten; why_new=Cycle 0161 D1 (Issue 405, owner decision O2; R9: the first version reopened the replay with the same reader, whose per-session set hid a missing profile answer); seam=workspaceHarness (VS Code) with the old profile key set, answerInformationMessages choosing the first button, the fake vscode.moveViews, a second reader over the same profile state standing for the next editor session; no_claim=the real placement (the harness fakes `vscode.moveViews`), and how long VS Code keeps a notification
test('pressing Move to Own Tab in the Chat-container offer moves the Learning summary once and the next editor session neither moves nor offers again', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.profileState.set('codebook.summaryBesideChatMoved.v1', true)
  harness.answerInformationMessages(async ([button]) => button)
  let nextSession: ReturnType<typeof harness.createReader> | undefined
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.reader.openLearningReplay(history.studyId)
    // The first session ends only after the profile holds `moved`: the move command's call alone says nothing about the status the next session reads.
    await waitUntil(
      () =>
        harness.profileState.get('codebook.summaryOwnSideBarEntry.v1') ===
        'moved',
      'the moved status stored after the learner pressed the button',
      1_000,
    )
    await harness.reader.close()

    // Act
    nextSession = harness.createReader()
    await nextSession.attach(harness.service)
    await nextSession.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(harness.moveViewsCalls(), [SUMMARY_OWN_TAB_MOVE])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'moved',
    )
    assert.deepEqual(summaryPlacementNotices(harness), [SUMMARY_IN_CHAT_NOTICE])
  } finally {
    await nextSession?.close()
    await harness.close()
  }
})

// Value: protects=a learner's no to the Chat-container offer: pressing Keep Current Place stores the answer in the profile and moves nothing, so neither the notice nor the move returns in the next editor session; fails_when=the button moves the view, stores nothing so the notice returns, or stores the answer and still shows it in the next session; why_new=Cycle 0161 D1 (Issue 405, R7: the offer had one button, so a learner who put the summary where they want it could only close the notice, which returned in every session); seam=workspaceHarness (VS Code) with the old profile key set, answerInformationMessages choosing the Keep Current Place button, a second reader over the same profile state standing for the next editor session; no_claim=where the summary actually sits (the harness has no real views), and how long VS Code keeps a notification
test('pressing Keep Current Place in the Chat-container offer moves nothing and the next editor session shows no notice', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.profileState.set('codebook.summaryBesideChatMoved.v1', true)
  harness.answerInformationMessages(async (items) =>
    items.find((item) => item === 'Keep Current Place'),
  )
  let nextSession: ReturnType<typeof harness.createReader> | undefined
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.reader.openLearningReplay(history.studyId)
    await waitUntil(
      () =>
        harness.profileState.get('codebook.summaryOwnSideBarEntry.v1') ===
        'answered',
      'the answer stored after the learner pressed Keep Current Place',
      1_000,
    )
    await harness.reader.close()

    // Act
    nextSession = harness.createReader()
    await nextSession.attach(harness.service)
    await nextSession.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(summaryPlacementNotices(harness), [SUMMARY_IN_CHAT_NOTICE])
    assert.deepEqual(harness.moveViewsCalls(), [])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'answered',
    )
  } finally {
    await nextSession?.close()
    await harness.close()
  }
})

// Value: protects=the Chat-container offer returning until the learner answers it: an offer nobody pressed stores nothing, so the next editor session shows it again and a pressed button is the only answer; fails_when=the offer is recorded as answered when it was only shown, so a notification VS Code removed unanswered is never made again; why_new=Cycle 0161 D1 (Issue 405, owner decision O2; Cursor's offer works the same way, Cycle 0045 NF-25); seam=a second reader over the same profile state stands for the next editor session; no_claim=how long VS Code keeps an unanswered notification
test('an unanswered Chat-container offer stores nothing and is made again in the next editor session', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.profileState.set('codebook.summaryBesideChatMoved.v1', true)
  let nextSession: ReturnType<typeof harness.createReader> | undefined
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.reader.openLearningReplay(history.studyId)
    const offersInFirstSession = summaryPlacementNotices(harness).length
    await harness.reader.close()

    // Act
    nextSession = harness.createReader()
    await nextSession.attach(harness.service)
    await nextSession.openLearningReplay(history.studyId)

    // Assert
    assert.equal(offersInFirstSession, 1)
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_IN_CHAT_NOTICE,
      SUMMARY_IN_CHAT_NOTICE,
    ])
    assert.deepEqual(harness.moveViewsCalls(), [])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      undefined,
    )
  } finally {
    await nextSession?.close()
    await harness.close()
  }
})

// Value: protects=a place the learner gave the Learning summary before the first Open replay: VS Code's own Move View command opens the view where it lands and no API tells where a view stands, so a profile whose summary was shown before its first own open is asked, in every editor session until a button answers, and never moved by itself; fails_when=the first Open replay moves the shown view into the extension's container over the learner's place, tells the learner nothing, stores an answer nobody gave, or forgets the question in the next editor session; why_new=Cycle 0161 pass 2 (Codex P1 first-move-over-manual-place; the reasoning of owner decision O2 applied to a fresh profile whose summary was shown before the first open); seam=workspaceHarness (VS Code), showSummaryViewByEditor (the editor shows the view with no command of the reader), openLearningReplay, the fake vscode.moveViews, a second reader over the same profile state standing for the next editor session; no_claim=that real VS Code resolves the view when Move View opens it (the harness models the editor's first-showing contract), and where the view really sits
test('a profile whose Learning summary the editor showed before the first Open replay is asked about its own tab, not moved, in every editor session until a button answers', async () => {
  // Arrange: the learner moved the summary with the editor's own command, which opened the view where it landed.
  const harness = await workspaceHarness()
  let nextSession: ReturnType<typeof harness.createReader> | undefined
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.showSummaryViewByEditor()

    // Act
    await harness.reader.openLearningReplay(history.studyId)
    const noticesInFirstSession = summaryPlacementNotices(harness).length
    await harness.reader.close()
    nextSession = harness.createReader()
    await nextSession.attach(harness.service)
    await nextSession.openLearningReplay(history.studyId)

    // Assert
    assert.equal(noticesInFirstSession, 1)
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_IN_CHAT_NOTICE,
      SUMMARY_IN_CHAT_NOTICE,
    ])
    assert.deepEqual(harness.moveViewsCalls(), [])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'shown',
    )
  } finally {
    await nextSession?.close()
    await harness.close()
  }
})

// Value: protects=the first Open replay after an agent's open when the learner then moved the Learning summary with the editor's own Move View command (the case Codex found): an agent's open moves and asks nothing, the learner's move opens the view where it landed, and the learner's first own open then asks instead of moving the view again; fails_when=the first Open replay moves the view the learner placed, the agent's open writes a status or asks, or the offer is missing; why_new=Cycle 0161 pass 2 (Codex P1 first-move-over-manual-place, its steps in order: an agent opens a replay on a fresh profile, the learner moves the summary, the learner opens the replay); seam=recordedReaderHarness (VS Code), the service's playback (the codebook_playback handler) as the agent's open, showSummaryViewByEditor, the reader's openRecording as the learner's open, the fake vscode.moveViews; no_claim=an agent's real MCP call, and that real VS Code opens the view where Move View puts it (modeled by showSummaryViewByEditor)
test("an agent's replay open followed by the learner moving the Learning summary with the editor's own command leaves the first Open replay asking and not moving", async () => {
  // Arrange: a saved recording, the reader closed, the profile fresh.
  const harness = await recordedReaderHarness()
  try {
    await harness.reader.close()
    harness.service.playback({
      instanceId: harness.service.instanceId,
      studyId: harness.studyId,
      action: 'open',
      expectedRevision: harness.controller.state().revision,
    })
    await harness.controller.settle()
    const placementAfterAgent = {
      moves: harness.moveViewsCalls().length,
      notices: summaryPlacementNotices(harness).length,
      status: harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
    }
    await harness.showSummaryViewByEditor()

    // Act
    await harness.reader.openRecording(harness.studyId)

    // Assert
    assert.deepEqual(placementAfterAgent, {
      moves: 0,
      notices: 0,
      status: undefined,
    })
    assert.deepEqual(harness.moveViewsCalls(), [])
    assert.deepEqual(summaryPlacementNotices(harness), [SUMMARY_IN_CHAT_NOTICE])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'shown',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's yes to the offer for a Learning summary shown before the first Open replay: pressing Move to Own Tab gives the summary its own tab once and records it, so no offer or move follows in a later editor session; fails_when=the button moves nothing, moves again in a later session, shows the offer again in a later session, or leaves the status at shown; why_new=Cycle 0161 pass 2 (Codex P1 first-move-over-manual-place); seam=workspaceHarness (VS Code), showSummaryViewByEditor, answerInformationMessages choosing the first button, a second reader over the same profile state standing for the next editor session; no_claim=the real placement (the harness fakes `vscode.moveViews`)
test('pressing Move to Own Tab in the offer for a Learning summary shown before the first Open replay moves it once and the next editor session neither moves nor asks', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.answerInformationMessages(async ([button]) => button)
  let nextSession: ReturnType<typeof harness.createReader> | undefined
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.showSummaryViewByEditor()
    await harness.reader.openLearningReplay(history.studyId)
    // The first session ends only after the profile holds `moved`: the move command's call alone says nothing about the status the next session reads.
    await waitUntil(
      () =>
        harness.profileState.get('codebook.summaryOwnSideBarEntry.v1') ===
        'moved',
      'the moved status stored after the learner pressed the button',
      1_000,
    )
    await harness.reader.close()

    // Act
    nextSession = harness.createReader()
    await nextSession.attach(harness.service)
    await nextSession.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(harness.moveViewsCalls(), [SUMMARY_OWN_TAB_MOVE])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'moved',
    )
    assert.deepEqual(summaryPlacementNotices(harness), [SUMMARY_IN_CHAT_NOTICE])
  } finally {
    await nextSession?.close()
    await harness.close()
  }
})

// Value: protects=the learner's no to the offer for a Learning summary shown before the first Open replay: pressing Keep Current Place stores the answer and moves nothing, so neither the offer nor the move returns in the next editor session; fails_when=the button moves the view, stores nothing so the offer returns, or stores the answer and still asks in the next session; why_new=Cycle 0161 pass 2 (Codex P1 first-move-over-manual-place); seam=workspaceHarness (VS Code), showSummaryViewByEditor, answerInformationMessages choosing the Keep Current Place button, a second reader over the same profile state standing for the next editor session; no_claim=where the summary sits (the harness has no real views)
test('pressing Keep Current Place in the offer for a Learning summary shown before the first Open replay moves nothing and the next editor session shows no notice', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.answerInformationMessages(async (items) =>
    items.find((item) => item === 'Keep Current Place'),
  )
  let nextSession: ReturnType<typeof harness.createReader> | undefined
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.showSummaryViewByEditor()
    await harness.reader.openLearningReplay(history.studyId)
    await waitUntil(
      () =>
        harness.profileState.get('codebook.summaryOwnSideBarEntry.v1') ===
        'answered',
      'the answer stored after the learner pressed Keep Current Place',
      1_000,
    )
    await harness.reader.close()

    // Act
    nextSession = harness.createReader()
    await nextSession.attach(harness.service)
    await nextSession.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(summaryPlacementNotices(harness), [SUMMARY_IN_CHAT_NOTICE])
    assert.deepEqual(harness.moveViewsCalls(), [])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'answered',
    )
  } finally {
    await nextSession?.close()
    await harness.close()
  }
})

// Value: protects=the Learning summary being noticed when the editor shows it again: a view that was hidden and then shown by the editor, in a profile that holds no placement status, is recorded as shown, so the first Open replay asks instead of moving; fails_when=only the first showing of the view is recorded, so a view the editor resolved earlier and shows again is moved over the learner's place; why_new=Cycle 0161 pass 2 (Codex P1 first-move-over-manual-place: the visibility event is the second way the view's showing reaches the reader); seam=workspaceHarness (VS Code), the learner's first open (which resolves the view), a profile reset to one with no status, hideSummary and showSummaryViewByEditor (the visibility events); no_claim=that the real editor reaches this order with a status-less profile (the harness resets the profile to reach it)
test('a Learning summary the editor shows again after hiding it is recorded as shown in a profile that holds no placement status', async () => {
  // Arrange: the learner's first open resolved the view; the profile is then reset to one with no status, and the view is hidden.
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.reader.openLearningReplay(history.studyId)
    harness.profileState.clear()
    harness.hideSummary()

    // Act
    await harness.showSummaryViewByEditor()

    // Assert
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'shown',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the older release's profile staying asked by its own flag when the editor shows the summary: the shown record is only for a profile without a status and without that flag, so the offer, its text and its answers stay those of the Chat-container offer; fails_when=the shown view overwrites the older release's flag state with a status of this release, or the profile is moved; why_new=Cycle 0161 pass 2 (Codex P1 first-move-over-manual-place; keeps owner decision O2's offer unchanged); seam=workspaceHarness (VS Code) with the old profile key set, showSummaryViewByEditor, openLearningReplay; no_claim=the learner's answer (the Chat-container offer's own tests pin it)
test('a profile of the older release whose summary the editor showed is still asked by its own flag and gets no status of this release', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.profileState.set('codebook.summaryBesideChatMoved.v1', true)
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.showSummaryViewByEditor()

    // Act
    await harness.reader.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(summaryPlacementNotices(harness), [SUMMARY_IN_CHAT_NOTICE])
    assert.deepEqual(harness.moveViewsCalls(), [])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      undefined,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=Cursor's profile staying free of this release's placement status: Cursor never moves the summary and gets its own offer, so a summary the editor showed there writes no status; fails_when=the shown record is written in Cursor; why_new=Cycle 0161 pass 2 (Codex P1 first-move-over-manual-place; Cursor unchanged); seam=workspaceHarness with useHostAppName('Cursor'), showSummaryViewByEditor; no_claim=Cursor's own Move View offer (it has its own tests)
test('a Learning summary the editor showed in Cursor writes no placement status', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.useHostAppName('Cursor')
  try {
    // Act
    await harness.showSummaryViewByEditor()

    // Assert
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      undefined,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=Cursor's Learning summary staying in its own Activity Bar container: Cursor rejects an extension's secondary side bar view and puts such a container into its primary side bar, so moving views there is not Codebook's to do, and the VS Code offer is not Cursor's; fails_when=the move runs in Cursor, the new profile key is written there, or the own-tab offer is shown there, for a fresh profile or for one the older release moved; why_new=Cycle 0050 F209 and D31, extended by Cycle 0161 D1 (Issue 405: the new move and offer are VS Code and Devin Desktop only); seam=workspaceHarness with useHostAppName('Cursor'), openLearningReplay; no_claim=Cursor's own Move View list (its placement offer has its own tests)
for (const profile of ['a fresh profile', 'a profile of the older release'])
  test(`the first Open replay in Cursor moves no view and offers no own tab for ${profile}`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    harness.useHostAppName('Cursor')
    if (profile === 'a profile of the older release')
      harness.profileState.set('codebook.summaryBesideChatMoved.v1', true)
    try {
      const history = await saveOneStopNodeHistory(
        harness.service.nodeHistoryStore!,
      )
      await harness.reader.action('retry')

      // Act
      await harness.reader.openLearningReplay(history.studyId)

      // Assert
      assert.deepEqual(harness.moveViewsCalls(), [])
      assert.equal(
        harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
        undefined,
      )
      assert.deepEqual(
        harness.informationMessages.filter(({ items }) =>
          items.includes('Move to Own Tab'),
        ),
        [],
      )
    } finally {
      await harness.close()
    }
  })

// Value: protects=an agent's entry never placing or asking about the Learning summary: only the learner's own open gives it a tab of its own or offers it, so an agent's codebook_presentation or codebook_playback open moves no view of the learner's window and shows no notification; fails_when=the agent's entry (showLearningSummary with keepsViewsInFront) moves the view, writes the new profile key, or shows the Chat-container offer; why_new=Cycle 0161 D1 (Issue 405, fix item 4: the guard of F209 had no test); seam=recordedReaderHarness (VS Code), showLearningSummary(undefined, true, true, true) as open's forAgent entry calls it, a profile reset to the older release's key after the learner's own open, the learner's own openRecording of the same replay as the control (an action that only shows the summary asks nothing: its own tests in studyWorkspaceEntrySummaryMove.test.ts); no_claim=an agent's real MCP call (the harness calls the reader's method the call reaches)
test("an agent's entry moves no view and makes no offer, and the learner's entry makes the offer", async () => {
  // Arrange: the learner's own open already gave the summary its tab, and the profile is reset to one the older release moved.
  const harness = await recordedReaderHarness()
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.profileState.clear()
    harness.profileState.set('codebook.summaryBesideChatMoved.v1', true)
    const movesBefore = harness.moveViewsCalls().length

    // Act
    await harness.reader.showLearningSummary(undefined, true, true, true)
    const noticesAfterAgent = summaryPlacementNotices(harness).length
    const movesAfterAgent = harness.moveViewsCalls().length
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert
    assert.equal(movesBefore, 1)
    assert.equal(movesAfterAgent, 1)
    assert.equal(noticesAfterAgent, 0)
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      undefined,
    )
    assert.deepEqual(summaryPlacementNotices(harness), [SUMMARY_IN_CHAT_NOTICE])
  } finally {
    await harness.close()
  }
})

// Value: protects=the first move of the Learning summary staying with the learner's own replay entry: a Wiki evidence link that opens a replay on a fresh VS Code profile shows the summary but moves no view and asks nothing, and the profile records that the summary was shown, as after an agent's open the learner followed, so a Wiki visit never consumes the profile's first move; fails_when=the Wiki's open moves the summary into its own side bar tab, leaves `pending` or `moved` in the profile, or shows a placement notice; why_new=Cycle 0161 pass 3 (Codex P1 wiki-load-moves-summary: the load carries origin repository and no agent flag, so the move ran for it); seam=recordedReaderHarness (VS Code), the reader's openRecording with origin repository, the controller's load, the fake vscode.moveViews and the profile state; no_claim=the Wiki's own observation lookup (only the recording's open is made, with the Wiki's origin), that real VS Code leaves the view where it stands (the harness fakes the focus command), and a click on a real Wiki evidence link
test('a Wiki evidence open of a replay on a fresh VS Code profile shows the Learning summary, moves no view, asks nothing and records that it was shown', async () => {
  // Arrange: a saved recording, the profile fresh, the summary not shown yet.
  const harness = await recordedReaderHarness()
  try {
    assert.equal(harness.summary.visible, false)

    // Act: the Wiki opens the recording as the evidence of an observation.
    await harness.reader.openRecording(harness.studyId, undefined, 'repository')
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        summaryVisible: harness.summary.visible,
        moves: harness.moveViewsCalls(),
        notices: summaryPlacementNotices(harness),
        status: harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      },
      { summaryVisible: true, moves: [], notices: [], status: 'shown' },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's first own Open replay after a Wiki evidence open showed the Learning summary: the editor showed the view before the learner's own open and no API tells where it stands, so the learner's open asks instead of moving; fails_when=the Wiki's open spent the profile's first move so the learner's own open neither moves nor asks, the learner's own open moves the view the Wiki's open showed, or the question is not the one for a summary shown before the first open; why_new=Cycle 0161 pass 3 (Codex P1 wiki-load-moves-summary; the reasoning of owner decision O2 applied to the Wiki's reveal); seam=recordedReaderHarness (VS Code), the reader's openRecording first with origin repository and then as the learner's open of the same recording, the fake vscode.moveViews, the harness's information messages; no_claim=the notification the learner sees (the harness fakes it) and the learner's choice in it (its own tests)
test("the learner's own Open replay after a Wiki evidence open asks about the Learning summary's own tab instead of moving it", async () => {
  // Arrange: the Wiki opened the recording and showed the summary.
  const harness = await recordedReaderHarness()
  try {
    await harness.reader.openRecording(harness.studyId, undefined, 'repository')
    await harness.controller.settle()

    // Act: the learner opens the same replay with Open replay.
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert
    assert.deepEqual(harness.moveViewsCalls(), [])
    assert.deepEqual(summaryPlacementNotices(harness), [SUMMARY_IN_CHAT_NOTICE])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'shown',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a host that does not register the internal vscode.moveViews command: the replay still opens, the summary stays in the Activity Bar, one Output › Codebook entry names the refusal, the move is not tried again at every open, and the learner is told once how to place the summary by hand; fails_when=the refusal fails the open, is silent, repeats at each open, or leaves no notice that names the editor's New Secondary Side Bar Entry; why_new=Cycle 0050 F209 and D31 (the command and the container id are internal to VS Code), extended by Cycle 0161 D1 (Issue 405, owner decision O1: a refused move says so); seam=workspaceHarness removeHostCommands('vscode.moveViews'), diagnostics, the harness's information messages; no_claim=a host that registers the command and refuses it with another message (the fake rejects with the host's own "not found" wording)
test('a host without vscode.moveViews still opens the replay, reports the refusal once to the Output channel and tells the learner how to place the summary', async () => {
  // Arrange
  const harness = await workspaceHarness()
  const logged: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  harness.removeHostCommands('vscode.moveViews')
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')

    // Act
    await harness.reader.openLearningReplay(history.studyId)
    await harness.reader.openLearningReplay(history.studyId)

    // Assert
    assert.equal(
      harness.reader.inspect().view?.nodeHistory?.header.studyId,
      history.studyId,
    )
    assert.deepEqual(
      logged.map((entry) => entry.surface),
      ['layout:summary-own-side-bar-entry'],
    )
    assert.match(logged[0]!.cause, /vscode\.moveViews/)
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'refused',
    )
    assert.deepEqual(harness.moveViewsCalls(), [])
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_MOVE_REFUSED_NOTICE,
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's way to place the summary by hand staying reachable after a refused move: the notice returns once in every later editor session until its button answers, and the move itself is never tried again; fails_when=the notice is shown once ever (the refusal is forgotten with the editor session), or a later open runs vscode.moveViews again (a second Output › Codebook entry); why_new=Cycle 0161 D1 (Issue 405, R8: the README says the notice comes once per editor session, the code showed it once per profile; the first reader's per-session set hid it); seam=workspaceHarness removeHostCommands('vscode.moveViews'), a second reader over the same profile state standing for the next editor session, a diagnostics log on each reader; no_claim=that a learner who never presses the button wants the notice every session (that is the contract), and a host that registers the command and refuses it with another message
test('after a refused move the next editor session tells the learner how to place the summary again and does not try the move again', async () => {
  // Arrange
  const harness = await workspaceHarness()
  const loggedInFirstSession: CodebookDiagnostic[] = []
  const loggedInNextSession: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => loggedInFirstSession.push(entry),
    show: () => undefined,
  }
  harness.removeHostCommands('vscode.moveViews')
  let nextSession: ReturnType<typeof harness.createReader> | undefined
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.reader.openLearningReplay(history.studyId)
    await harness.reader.close()

    // Act
    nextSession = harness.createReader()
    nextSession.diagnostics = {
      log: (entry) => loggedInNextSession.push(entry),
      show: () => undefined,
    }
    await nextSession.attach(harness.service)
    await nextSession.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_MOVE_REFUSED_NOTICE,
      SUMMARY_MOVE_REFUSED_NOTICE,
    ])
    assert.deepEqual(
      loggedInFirstSession.map((entry) => entry.surface),
      ['layout:summary-own-side-bar-entry'],
    )
    assert.deepEqual(loggedInNextSession, [])
    assert.deepEqual(harness.moveViewsCalls(), [])
  } finally {
    await nextSession?.close()
    await harness.close()
  }
})

// Value: protects=the end of the refused-move notice: pressing its button opens the editor's Move View list and counts as the answer, so a later editor session tells nothing and tries no move; fails_when=the button leaves the refusal in the profile (the notice returns in every session for ever), removes it before the list opened, or the next session moves or tells again; why_new=Cycle 0161 D1 (Issue 405, R8: once the notice stays reachable it must also end); seam=workspaceHarness removeHostCommands('vscode.moveViews'), answerInformationMessages choosing the button, a second reader over the same profile state standing for the next editor session; no_claim=the list's own entries (the editor draws it), and whether the learner then placed the summary
test('after the learner pressed the button of the refused-move notice a later editor session tells nothing and tries no move', async () => {
  // Arrange
  const harness = await workspaceHarness()
  const loggedInNextSession: CodebookDiagnostic[] = []
  harness.removeHostCommands('vscode.moveViews')
  harness.answerInformationMessages(async ([button]) => button)
  let nextSession: ReturnType<typeof harness.createReader> | undefined
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.reader.openLearningReplay(history.studyId)
    await waitUntil(
      () =>
        harness.commands.includes('workbench.action.moveFocusedView') &&
        harness.profileState.get('codebook.summaryOwnSideBarEntry.v1') ===
          'answered',
      'the Move View list opened and the answer stored after the learner pressed the button',
      1_000,
    )
    await harness.reader.close()

    // Act
    nextSession = harness.createReader()
    nextSession.diagnostics = {
      log: (entry) => loggedInNextSession.push(entry),
      show: () => undefined,
    }
    await nextSession.attach(harness.service)
    await nextSession.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_MOVE_REFUSED_NOTICE,
    ])
    assert.deepEqual(loggedInNextSession, [])
    assert.equal(
      harness.commands.filter(
        (command) => command === 'workbench.action.moveFocusedView',
      ).length,
      1,
    )
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'answered',
    )
  } finally {
    await nextSession?.close()
    await harness.close()
  }
})

// Value: protects=the learner's way out after a refused move: the notice's button opens the editor's own Move View list for the Learning summary, where New Secondary Side Bar Entry places it; fails_when=the button runs nothing, or runs the refused vscode.moveViews again; why_new=Cycle 0161 D1 (Issue 405, owner decision O1); seam=workspaceHarness removeHostCommands('vscode.moveViews'), answerInformationMessages choosing the button, the recorded commands; no_claim=the list's own entries (the editor draws it) and that the learner picks New Secondary Side Bar Entry
test('pressing the button of the notice after a refused move opens the editor’s Move View list for the Learning summary', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.removeHostCommands('vscode.moveViews')
  harness.answerInformationMessages(async ([button]) => button)
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')

    // Act
    await harness.reader.openLearningReplay(history.studyId)
    await waitUntil(
      () => harness.commands.includes('workbench.action.moveFocusedView'),
      'the Move View list for the Learning summary',
      1_000,
    )

    // Assert
    assert.equal(
      harness.commands.filter(
        (command) => command === 'workbench.action.moveFocusedView',
      ).length,
      1,
    )
    assert.deepEqual(harness.moveViewsCalls(), [])
  } finally {
    await harness.close()
  }
})

// Value: protects=a profile that cannot store the refused status: the failed write is one more Output line, the replay still opens and the notice still comes; the status stays `pending`, which the next editor session answers with the unconfirmed-move notice; fails_when=the rejected write fails the open, is not logged, or loses the notice; why_new=the catch of that write had no test; seam=removeHostCommands('vscode.moveViews'), globalState.update rejecting the refused status; no_claim=the next session itself (the test of the unconfirmed-move notice covers a `pending` profile)
test('a profile that cannot store the refused-move answer still opens the replay, logs the failed write and tells the learner once', async () => {
  // Arrange
  const harness = await workspaceHarness()
  const logged: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  harness.removeHostCommands('vscode.moveViews')
  const storeInProfile = harness.globalState.update
  harness.globalState.update = async (key, value): Promise<void> => {
    if (key === 'codebook.summaryOwnSideBarEntry.v1' && value === 'refused')
      throw new Error('profile storage is read-only')
    return storeInProfile(key, value)
  }
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')

    // Act
    await harness.reader.openLearningReplay(history.studyId)

    // Assert
    assert.equal(
      harness.reader.inspect().view?.nodeHistory?.header.studyId,
      history.studyId,
    )
    assert.deepEqual(
      logged.map((entry) => entry.surface),
      [
        'layout:summary-own-side-bar-entry',
        'layout:summary-own-side-bar-entry',
      ],
    )
    assert.match(logged[0]!.cause, /vscode\.moveViews/)
    assert.match(logged[1]!.cause, /profile storage is read-only/)
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'pending',
    )
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_MOVE_REFUSED_NOTICE,
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=a profile that does not keep the own-tab key gets no move, so the move cannot repeat at every open, and the refusal is logged and told; fails_when=the move runs without a stored key, or the lost key passes silently; why_new=the read-back of the key had no test; seam=globalState.update dropping that key; no_claim=a profile that stores the key later
test('a profile that does not keep the own-tab key gets no move, an Output line and the refused-move notice', async () => {
  // Arrange
  const harness = await workspaceHarness()
  const logged: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  const storeInProfile = harness.globalState.update
  harness.globalState.update = async (key, value): Promise<void> => {
    // The write is accepted and nothing is kept, as a profile that loses a write does.
    if (key === 'codebook.summaryOwnSideBarEntry.v1') return
    return storeInProfile(key, value)
  }
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')

    // Act
    await harness.reader.openLearningReplay(history.studyId)

    // Assert
    assert.equal(
      harness.reader.inspect().view?.nodeHistory?.header.studyId,
      history.studyId,
    )
    assert.deepEqual(harness.moveViewsCalls(), [])
    // The learner's open reaches the move from two entries, so the same line may come more than once; the move itself never runs.
    assert.deepEqual(
      [...new Set(logged.map((entry) => entry.surface))],
      ['layout:summary-own-side-bar-entry'],
    )
    assert.match(
      logged[0]!.cause,
      /profile status of the summary move was not saved/,
    )
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_MOVE_REFUSED_NOTICE,
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=Move to Own Tab on a host that refuses the move: the refused-move notice follows with its way out, and no reader error is shown; fails_when=the failed move escapes as a reader error, the notice is missing, or the keys are not kept; why_new=Move to Own Tab had a test for success only; seam=old profile key, removeHostCommands('vscode.moveViews'), answerInformationMessages pressing Move to Own Tab; no_claim=the Move View list the second button opens (its own test)
test('pressing Move to Own Tab on a host that refuses the move leads to the refused-move notice and no reader error', async () => {
  // Arrange
  const harness = await workspaceHarness()
  const logged: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  harness.profileState.set('codebook.summaryBesideChatMoved.v1', true)
  harness.removeHostCommands('vscode.moveViews')
  harness.answerInformationMessages(async (items) =>
    items.find((item) => item === 'Move to Own Tab'),
  )
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')

    // Act
    await harness.reader.openLearningReplay(history.studyId)
    await waitUntil(
      () =>
        harness.profileState.get('codebook.summaryOwnSideBarEntry.v1') ===
        'refused',
      'the refused-move answer stored after the learner pressed Move to Own Tab',
      1_000,
    )

    // Assert
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_IN_CHAT_NOTICE,
      SUMMARY_MOVE_REFUSED_NOTICE,
    ])
    assert.deepEqual(harness.moveViewsCalls(), [])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'refused',
    )
    assert.deepEqual(
      logged.map((entry) => entry.surface),
      ['layout:summary-own-side-bar-entry'],
    )
    assert.deepEqual([...harness.reader.inspect().view!.errors], [])
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's way to place the Learning summary when a move gave no answer: the placement status is written before vscode.moveViews runs, so a profile whose move was cut off (here: the editor ended before the closing write was stored) holds `pending`, and the next editor session tells the learner how to place the summary instead of moving it again or saying nothing; fails_when=the next session stays silent (the profile only says the move was tried), moves the summary a second time, tells in the session that made the move itself, or words a move nobody saw refused as a refusal; why_new=Cycle 0161 pass 1 (outside voice finding 7: the moved flag was saved before the move, and an editor that ended between the two lost both the move and the notice); seam=workspaceHarness (VS Code), globalState.update dropping the closing `moved` write as an editor that ended after the command returned does, a second reader over the same profile state standing for the next editor session; no_claim=a move cut off inside the editor's own command (the fake `vscode.moveViews` returns at once, so the stored `pending` is what such a cut leaves, not the cut itself), and where the summary then sits (the harness has no real views)
test('a move whose answer was never stored leaves the next editor session telling the learner how to place the summary and moving nothing again', async () => {
  // Arrange
  const harness = await workspaceHarness()
  const storeInProfile = harness.globalState.update
  harness.globalState.update = async (key, value): Promise<void> => {
    // The editor ended after the command returned: the closing write is never stored.
    if (key === 'codebook.summaryOwnSideBarEntry.v1' && value === 'moved')
      return
    return storeInProfile(key, value)
  }
  let nextSession: ReturnType<typeof harness.createReader> | undefined
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.reader.openLearningReplay(history.studyId)
    await harness.reader.close()

    // Act
    nextSession = harness.createReader()
    await nextSession.attach(harness.service)
    await nextSession.openLearningReplay(history.studyId)

    // Assert
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'pending',
    )
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_MOVE_UNCONFIRMED_NOTICE,
    ])
    assert.deepEqual(harness.moveViewsCalls(), [SUMMARY_OWN_TAB_MOVE])
    assert.deepEqual([...(nextSession.inspect().view?.errors ?? [])], [])
  } finally {
    await nextSession?.close()
    await harness.close()
  }
})

// Value: protects=the move running once per profile: the profile holds `pending` before vscode.moveViews runs and still while the editor has not answered the command, so an editor that ends during the move cannot repeat it, and holds `moved` only once the command returned; fails_when=the status is written after the move or not at all, `moved` is stored as soon as the command is issued (before the editor answered it), or the closing status is never stored; why_new=Cycle 0161 pass 1 (outside voice finding 7, the order of the write and the move), hardened by the final-range CodeRabbit CLI pass 2 (m12: a count of one move says the command was issued, not that it returned); seam=workspaceHarness (VS Code), globalState.update logging each write of the placement status with the number of vscode.moveViews calls made so far, holdNextCommand('vscode.moveViews') answered by the test after the status was read; no_claim=what the editor does inside the command, and a second profile write path (there is none: one key holds the status)
test('the profile holds the pending status before vscode.moveViews runs and until it answered, and the moved status after it returned', async () => {
  // Arrange
  const harness = await workspaceHarness()
  const placementWrites: { status: unknown; movesSoFar: number }[] = []
  const storeInProfile = harness.globalState.update
  harness.globalState.update = async (key, value): Promise<void> => {
    if (key === 'codebook.summaryOwnSideBarEntry.v1')
      placementWrites.push({
        status: value,
        movesSoFar: harness.moveViewsCalls().length,
      })
    return storeInProfile(key, value)
  }
  const held = harness.holdNextCommand('vscode.moveViews')
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')

    // Act
    const opening = harness.reader.openLearningReplay(history.studyId)
    // The rejection of an Open that fails early is observed from its start; `await opening` below rethrows it.
    opening.catch(() => undefined)
    await waitUntil(
      () => harness.moveViewsCalls().length === 1,
      'the Open to issue vscode.moveViews',
      5_000,
    )
    // Turns for a status that a regression would store right after issuing the command.
    for (let turn = 0; turn < 3; turn++)
      await new Promise<void>((resolve) => setImmediate(resolve))
    const placementWritesWhileCommandHeld = [...placementWrites]
    const statusWhileCommandHeld = harness.profileState.get(
      'codebook.summaryOwnSideBarEntry.v1',
    )
    held.release()
    await opening

    // Assert
    assert.deepEqual(placementWritesWhileCommandHeld, [
      { status: 'pending', movesSoFar: 0 },
    ])
    assert.equal(statusWhileCommandHeld, 'pending')
    assert.deepEqual(placementWrites, [
      { status: 'pending', movesSoFar: 0 },
      { status: 'moved', movesSoFar: 1 },
    ])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'moved',
    )
  } finally {
    held.release()
    await harness.close()
  }
})

// Value: protects=the learner's own placement after a notice told how to make it: when the first write of the placement status is lost but the refusal is stored, the next editor session tells the learner again and never moves the summary by itself, so a place the learner chose in between stays; fails_when=the next session moves the summary because the refusal is ignored while the first write is missing; why_new=Cycle 0161 pass 1 (Codex structured finding, partial profile write: the refusal sat under a second key that the next open ignored); seam=workspaceHarness (VS Code), globalState.update losing only the first write of the placement status, a second reader over the same profile state standing for the next editor session; no_claim=a profile that loses every write (its own test above: no move, no status), and what the learner placed between the sessions
test('a lost first status write cannot make the next editor session move the summary after the learner was told to place it by hand', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let hasLostFirstWrite = false
  const storeInProfile = harness.globalState.update
  harness.globalState.update = async (key, value): Promise<void> => {
    // The first write of the placement status is accepted and nothing is kept; later writes are stored.
    if (key === 'codebook.summaryOwnSideBarEntry.v1' && !hasLostFirstWrite) {
      hasLostFirstWrite = true
      return
    }
    return storeInProfile(key, value)
  }
  let nextSession: ReturnType<typeof harness.createReader> | undefined
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.reader.openLearningReplay(history.studyId)
    await harness.reader.close()

    // Act
    nextSession = harness.createReader()
    await nextSession.attach(harness.service)
    await nextSession.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_MOVE_REFUSED_NOTICE,
      SUMMARY_MOVE_REFUSED_NOTICE,
    ])
    assert.deepEqual(harness.moveViewsCalls(), [])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'refused',
    )
  } finally {
    await nextSession?.close()
    await harness.close()
  }
})

// Value: protects=the learner's way to place the summary after a move gave no answer: the unconfirmed-move notice's button opens the editor's Move View list and counts as the answer, so a later editor session tells nothing and moves nothing; fails_when=the button runs nothing, runs the move again, or leaves the `pending` status so the notice returns for ever; why_new=Cycle 0161 pass 1 (outside voice finding 7: the new notice needs its own ending); seam=workspaceHarness (VS Code) with the profile holding `pending` as an editor that ended during the move leaves it, answerInformationMessages choosing the button, a second reader over the same profile state; no_claim=the list's own entries (the editor draws it), and that the profile reached `pending` in a real cut-off move (the test above stores it the same way)
test('pressing the button of the unconfirmed-move notice opens the Move View list and the next editor session tells nothing and moves nothing', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.profileState.set('codebook.summaryOwnSideBarEntry.v1', 'pending')
  harness.answerInformationMessages(async ([button]) => button)
  let nextSession: ReturnType<typeof harness.createReader> | undefined
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.reader.openLearningReplay(history.studyId)
    await waitUntil(
      () =>
        harness.commands.includes('workbench.action.moveFocusedView') &&
        harness.profileState.get('codebook.summaryOwnSideBarEntry.v1') ===
          'answered',
      'the Move View list opened and the answer stored after the learner pressed the button',
      1_000,
    )
    await harness.reader.close()

    // Act
    nextSession = harness.createReader()
    await nextSession.attach(harness.service)
    await nextSession.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_MOVE_UNCONFIRMED_NOTICE,
    ])
    assert.equal(
      harness.commands.filter(
        (command) => command === 'workbench.action.moveFocusedView',
      ).length,
      1,
    )
    assert.deepEqual(harness.moveViewsCalls(), [])
  } finally {
    await nextSession?.close()
    await harness.close()
  }
})

// Value: protects=the refused-move notice surviving a Move View list that cannot open: the failure shows as one layout error, the status is not marked answered, and the next editor session tells the learner again; fails_when=the answer is stored before the list opened (the notice is lost for good), the failure is swallowed (no layout error), or the next session stays silent; why_new=Cycle 0161 pass 1 (testing reader: the docstring of the answer promised this and no test made workbench.action.moveFocusedView reject); seam=removeHostCommands('vscode.moveViews', 'workbench.action.moveFocusedView') (both fail as the editor does for a missing command), answerInformationMessages answering the first notice only, a second reader over the same profile state; no_claim=the real Move View list, and a host that registers the command and rejects it with another message (the fake rejects with the editor's "not found" wording)
test('when the Move View list of the refused-move notice cannot open, one layout error shows, the status stays refused and the next editor session tells the learner again', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.removeHostCommands(
    'vscode.moveViews',
    'workbench.action.moveFocusedView',
  )
  let hasPressedButton = false
  harness.answerInformationMessages(async ([button]) => {
    if (hasPressedButton) return undefined
    hasPressedButton = true
    return button
  })
  let nextSession: ReturnType<typeof harness.createReader> | undefined
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.reader.openLearningReplay(history.studyId)
    await waitUntil(
      () => (harness.reader.inspect().view?.errors.length ?? 0) > 0,
      'the layout error after the Move View list failed to open',
      1_000,
    )
    const errorsAfterButton = [...harness.reader.inspect().view!.errors]
    await harness.reader.close()

    // Act
    nextSession = harness.createReader()
    await nextSession.attach(harness.service)
    await nextSession.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(errorsAfterButton, [
      "Error: command 'workbench.action.moveFocusedView' not found",
    ])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'refused',
    )
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_MOVE_REFUSED_NOTICE,
      SUMMARY_MOVE_REFUSED_NOTICE,
    ])
  } finally {
    await nextSession?.close()
    await harness.close()
  }
})

// Value: protects=a profile that holds a placement status this release does not know (a newer Codebook's): the summary stays where it is, nothing is moved and nothing is told, so a downgrade never overrides a place the newer release or the learner chose; fails_when=an unknown status runs the move or tells a notice; why_new=Cycle 0161 pass 1 (the single status key: the value a profile holds is no longer a flag); seam=workspaceHarness (VS Code) with the profile status set to a value of no known release, openLearningReplay; no_claim=what any newer release writes (the value here is made up)
test('a profile that holds a placement status this release does not know gets no move and no notice', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.profileState.set(
    'codebook.summaryOwnSideBarEntry.v1',
    'written-by-a-newer-release',
  )
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')

    // Act
    await harness.reader.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(harness.moveViewsCalls(), [])
    assert.deepEqual(summaryPlacementNotices(harness), [])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'written-by-a-newer-release',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=Open replay from a closed reader showing only the replay's own recorded-source slot: the Study's article selection opens no source tab and no captured-source warning beside it; fails_when=the entry renders the article's source first (a `Captured-overview` tab and "Configured source is unavailable") before the replay opens; why_new=Cycle 0050 F156 (PR-B2 spike, both hosts); seam=workspaceHarness, openLearningReplay, the fake tab model
test('Open replay from a closed reader opens no source tab of the Study’s article beside the replay’s slot', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')

    // Act
    await harness.reader.openLearningReplay(history.studyId)

    // Assert
    const sourceTabs = harness.groups
      .flatMap((group) => group.tabs)
      .map((tab) => tab.label)
      .filter((label) => label.startsWith('Captured-'))
    assert.deepEqual(sourceTabs, ['Captured-theme.ts'])
    assert.deepEqual([...(harness.reader.inspect().view?.errors ?? [])], [])
  } finally {
    await harness.close()
  }
})

for (const row of [
  {
    kind: 'history-position',
    method: 'readReaderPosition',
    line: 'reader position file unreadable',
  },
  {
    kind: 'history-learning',
    method: 'readLearningMaterial',
    line: 'learning material file unreadable',
  },
] as const)
  // Value: protects=the Study pane's lines of a retired test replay not staying beside the current run: the row of a reader position or a learning material that could not be read belongs to the replay and goes when the learner returns to Live; fails_when=the retire clears the source row only, so the retired replay's `history-position` and `history-learning` rows survive a return to Live; why_new=Cycle 0050 F178 (sideways sweep of F164, present on main); seam=workspaceHarness, a rejecting NodeTestHistoryStore read, the reader's return-current action, errorLines
  test(`returning to Live removes the retired test replay’s ${row.kind} row`, async (context) => {
    // Arrange
    const harness = await workspaceHarness()
    try {
      const store = harness.service.nodeHistoryStore!
      const history = await saveOneStopNodeHistory(store)
      await harness.reader.action('retry')
      context.mock.method(store, row.method, async () => {
        throw new Error(row.line)
      })
      await harness.reader.openLearningReplay(history.studyId)
      assert.equal(readerSeams(harness).errorLines().includes(row.line), true)

      // Act
      await harness.reader.action('return-current')

      // Assert
      assert.equal(readerSeams(harness).errorLines().includes(row.line), false)
    } finally {
      context.mock.restoreAll()
      await harness.close()
    }
  })

// Value: protects=a Close Study Workspace that completes while an Open waits for a retired Study tab's close staying closed: the stale Open writes none of its state over the Close; fails_when=the Open sets opened and clears closing after the wait, so the reader reports open with no panes and its next Open skips the first-open work (Codex adversarial and structured CX1, Cycle 0056 pt3); why_new=open() wrote opened and closing before it rechecked its lifetime; seam=holdDisposedPanelTabCloses for the Study context tab, the live run that makes the Open dispose the Study pane, a Close completed meanwhile; no_claim=the native tab model
test('a Close that completes while an Open waits for the retired Study tab leaves the reader closed', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
    await harness.reader.open()
    harness.closeDisposedPanelTabsLater()
    harness.holdDisposedPanelTabCloses()
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })
    await [...harness.service.records.values()][0]!.preparation
    // No AbortSignal: a Return to Live and a command Open wait this way.
    const opening = harness.reader.open().then(
      () => 'opened',
      (error: unknown) => String(error),
    )
    await waitUntil(
      () => harness.reader['hasRetiredStudyPaneTab'](),
      'the Open disposes the Study pane and waits for its tab to close',
      5_000,
    )

    // Act: the Close completes while the Open waits, then the editor closes the tab.
    // The Close drains the editor for the native bound; the faked clock passes it.
    // Keep the faked clock active until `opening` also settles: if `opening`'s `waitUntil`
    // schedules a poll timer while the clock is faked, resetting the clock early orphans it.
    const closing = harness.reader.close()
    enableFakeClock(context)
    await advanceClockUntilSettled(context, closing, 10_000)
    await closing
    harness.closePendingDisposedPanelTabs()
    await advanceClockUntilSettled(context, opening, 10_000)
    await opening
    resetFakeClock(context)

    // Assert
    assert.deepEqual(
      [
        harness.reader.inspect().opened,
        harness.reader.inspect().view?.readerClosed,
      ],
      [false, true],
    )
  } finally {
    resetFakeClock(context)
    await harness.close()
  }
})
