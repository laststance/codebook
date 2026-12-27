import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  takeUnreportedListenerErrors,
  workspaceHarness,
} from './studyWorkspaceHarness'

// Value: protects=the fake extension context keeping profile state like the editor's Memento, so a reader that writes a Date, a Map or reads with a default is tested against what the editor does; fails_when=the fake answers undefined for a missing key whose default was given, or keeps a Date or Map that the editor would turn into text or an empty object; why_new=F376 (the fake ignored the default and used structuredClone); seam=the harness's fake globalState and workspaceState; no_claim=the persistence of the real Memento across restarts
test('the fake profile state answers a default for a missing key and keeps JSON only', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const { globalState } = harness

    // Act
    await globalState.update('written-date', new Date(0))
    await globalState.update('written-map', new Map([['a', 1]]))
    await globalState.update('removed', 1)
    await globalState.update('removed', undefined)

    // Assert
    assert.equal(globalState.get('missing', 'fallback'), 'fallback')
    assert.equal(globalState.get('written-date'), '1970-01-01T00:00:00.000Z')
    assert.deepEqual(globalState.get('written-map'), {})
    assert.equal(globalState.get('removed', 'fallback'), 'fallback')
  } finally {
    await harness.close()
  }
})

// Value: protects=the visible text editors event of the fake editor following every close of a tab, the learner's Close Editor included, and one throwing listener not ending the editor operation or silencing the listeners after it; fails_when=Close Editor changes the visible editors without telling the listeners, or a listener's throw stops the close or the later listeners; why_new=F376 (only a show and a close request told them, and a throw reached the caller); seam=the harness's fake window.onDidChangeVisibleTextEditors and the Close Editor command; no_claim=the extension host's delivery delay
test('the fake editor tells every visible-editors listener of a Close Editor and isolates one that throws', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.expectVisibleEditorListenerErrors()
    harness.focusMutableDraft('closing.txt', 1)
    let laterListenerCalls = 0
    const throwing = harness.editor.window.onDidChangeVisibleTextEditors(() => {
      throw new Error('Listener failed.')
    })
    const later = harness.editor.window.onDidChangeVisibleTextEditors(() => {
      laterListenerCalls++
    })

    // Act
    await harness.editor.commands.executeCommand(
      'workbench.action.closeActiveEditor',
    )
    throwing.dispose()
    later.dispose()

    // Assert
    assert.equal(laterListenerCalls, 1)
    assert.deepEqual(
      harness.visibleEditorListenerErrors.map((error) => String(error)),
      ['Error: Listener failed.'],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a click into another editor group being announced as a change of the tab groups naming the group left and the group entered, as the editor does; fails_when=activateEditorGroup changes the active group without the event, so code that follows the group changes never sees a learner's click in a test; why_new=F376 (activateEditorGroup fired no tab-group change); seam=the harness's activateEditorGroup and fake window.tabGroups.onDidChangeTabGroups; no_claim=the order of this event against the active text editor event
test('activating another editor group is announced as a tab group change', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.focusMutableDraft('first.txt', 1)
    harness.focusMutableDraft('second.txt', 2)
    harness.activateEditorGroup(1)
    const changedColumns: number[][] = []
    const subscription = harness.editor.window.tabGroups.onDidChangeTabGroups(
      (event) => changedColumns.push(event.changed.map((g) => g.viewColumn)),
    )

    // Act
    harness.activateEditorGroup(2)
    subscription.dispose()

    // Assert
    assert.deepEqual(changedColumns, [[1, 2]])
  } finally {
    await harness.close()
  }
})

// Value: protects=the hand-driven slot clock firing a timer that another timer sets while the clock moves, when it falls due inside the same span, so a deadline armed by a firing callback is not skipped by a test; fails_when=the clock fires only the timers set before the move; why_new=F376 (elapseSlotClock walked a snapshot of the timers); seam=the harness's manual slot clock and the reader's slot timers; no_claim=the real timer's drift
test('the hand-driven slot clock fires a timer that a firing timer sets inside the same span', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useManualSlotClock()
    const fired: string[] = []
    const slotTimers = harness.reader['slotTimers']
    slotTimers.set(() => {
      fired.push('first')
      slotTimers.set(() => fired.push('second'), 50)
    }, 100)

    // Act
    harness.elapseSlotClock(200)

    // Assert
    assert.deepEqual(fired, ['first', 'second'])
  } finally {
    await harness.close()
  }
})

// Value: protects=a throwing visible-editors listener of the product failing the workspace test whose editor operation made it throw, without replacing the failure that test already has and without failing twice when the harness closes twice; fails_when=close throws the listener errors (a test that closes in finally loses its own assertion error, and a second close throws again), or keeps the error without ever handing it to the afterEach hook; why_new=Cycle 0050 F405 (F391's close threw an AggregateError after teardown); seam=the harness's close, takeUnreportedListenerErrors and the afterEach hook that reports what it hands over; no_claim=the extension host's log of the error
test('a visible-editors listener that throws is handed to the failure hook once and close neither throws nor throws again', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.focusMutableDraft('closing.txt', 1)
  const throwing = harness.editor.window.onDidChangeVisibleTextEditors(() => {
    throw new Error('Listener failed.')
  })
  await harness.editor.commands.executeCommand(
    'workbench.action.closeActiveEditor',
  )
  throwing.dispose()

  // Act
  await harness.close()
  await harness.close()
  const handedOver = takeUnreportedListenerErrors().map(String)

  // Assert
  assert.deepEqual(handedOver, ['Error: Listener failed.'])
  assert.deepEqual(takeUnreportedListenerErrors(), [])
})

// Value: protects=the fake workspace state answering a stored null as the editor's Memento does, so a reader that stores null is tested against the real answer and not the default; fails_when=the fake treats a stored null like a missing key and answers the default; why_new=Cycle 0050 F399 (workspaceState.get used ?? defaultValue); seam=the harness's fake workspaceState; no_claim=the persistence of the real Memento across restarts
test('the fake workspace state answers a stored null and the default only for a missing key', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const { workspaceState } = harness

    // Act
    await workspaceState.update('stored-null', null)
    await workspaceState.update('stored-zero', 0)

    // Assert
    assert.equal(workspaceState.get('stored-null', 'fallback'), null)
    assert.equal(workspaceState.get('stored-zero', 'fallback'), 0)
    assert.equal(workspaceState.get('missing', 'fallback'), 'fallback')
  } finally {
    await harness.close()
  }
})

// Value: protects=the fake editor's numbered tab command reporting what the editor reports: a tab that was not in front comes to the front with the active text editor and the visible editors following, and a reselect of the tab in front reports nothing; fails_when=the command changes the front tab with no active-editor or visible-editors report, or reports a reselect, so a test of the reader's reaction to Cursor's own tab switch sees a state the editor never produces; why_new=Cycle 0072 task 5 review round (CodeRabbit r12 and r13c); seam=the harness's fake window.onDidChangeActiveTextEditor, window.onDidChangeVisibleTextEditors and the openEditorAtIndex command; no_claim=the extension host's delivery delay
test('the fake editor reports the active and visible editors when a numbered tab command changes the front tab and nothing for a reselect', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.focusMutableDraft('first.ts', 1)
    harness.focusMutableDraft('second.ts', 1)
    const reports: string[] = []
    const active = harness.editor.window.onDidChangeActiveTextEditor(
      (editor) => {
        reports.push(`active ${editor?.document.uri.path.split('/').at(-1)}`)
      },
    )
    const visible = harness.editor.window.onDidChangeVisibleTextEditors(() => {
      reports.push('visible')
    })

    // Act
    await harness.editor.commands.executeCommand(
      'workbench.action.openEditorAtIndex1',
    )
    const afterSwitch = [...reports]
    await harness.editor.commands.executeCommand(
      'workbench.action.openEditorAtIndex1',
    )
    active.dispose()
    visible.dispose()

    // Assert
    assert.deepEqual(afterSwitch, ['active first.ts', 'visible'])
    assert.deepEqual(reports, afterSwitch)
  } finally {
    await harness.close()
  }
})

// Value: protects=the fake Cursor sending a show into another group, or into another part, to the main editor's last active group while the Agent chat holds the keyboard, and honoring the same show once the main editor holds the keyboard or the requested group is the last active one, as Cursor 3.30.14 did in Cycle 0134 Step 0; fails_when=the model honors every requested column, so a test of the stop files' destination passes although Cursor opens them in the Application's group, or it redirects a show of the last active group too; why_new=Cycle 0134 D25 (Cursor opened an extension run's stop files in front of its view); seam=the harness's redirectShowsBesideChatToLastActiveGroup, fake showTextDocument and focus commands; no_claim=Cursor's rule for every column it redirects (one native show into column 1 with column 2 last active was honored; the model redirects it), or the timing of its focus reports
test('the fake Cursor opens a show beside the chat in the main editor’s last active group and honors it after a focus command', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.focusMutableDraft('first.ts', 1)
    harness.focusMutableDraft('second.ts', 2)
    harness.redirectShowsBesideChatToLastActiveGroup()
    const chat = harness.addSeparateEditorPart()
    for (const name of [
      'redirected.ts',
      'honored-after-first-focus.ts',
      'honored-after-second-focus.ts',
      'beyond-the-main-groups.ts',
      'into-the-chat-group.ts',
    ])
      await writeFile(join(harness.directory, name), 'export {}\n')
    const show = async (name: string, viewColumn: number): Promise<void> => {
      await harness.editor.window.showTextDocument(
        harness.editor.Uri.file(join(harness.directory, name)),
        { viewColumn, preserveFocus: true, preview: false },
      )
    }
    const columnHolding = (name: string): number | undefined =>
      harness.groups.find((group) =>
        group.tabs.some((tab) => tab.label === name),
      )?.viewColumn
    const { commands } = harness.editor
    const chatColumn = harness.groups.length

    // Act
    // The main editor's first group was the last active one when the chat took the keyboard.
    await commands.executeCommand('workbench.action.focusFirstEditorGroup')
    chat.focus()
    await show('redirected.ts', 2)
    const stopFileColumn = harness.debuggerOpensStopFile('unopened-stop.ts', 2)
    // The main editor holds the keyboard: the same show is honored.
    await commands.executeCommand('workbench.action.focusFirstEditorGroup')
    await show('honored-after-first-focus.ts', 2)
    // The second group is the last active one when the chat takes the keyboard back.
    await commands.executeCommand('workbench.action.focusSecondEditorGroup')
    chat.focus()
    await show('honored-after-second-focus.ts', 2)
    // A column past the main editor's groups, which Cursor opens in its Agent part first, ends in the last active group too.
    await show('beyond-the-main-groups.ts', 9)
    // A show into the chat part's real column (the third group) ends in the last active group too.
    await show('into-the-chat-group.ts', chatColumn)

    // Assert
    assert.equal(columnHolding('redirected.ts'), 1)
    assert.equal(stopFileColumn, 1)
    assert.equal(columnHolding('honored-after-first-focus.ts'), 2)
    assert.equal(columnHolding('honored-after-second-focus.ts'), 2)
    assert.equal(columnHolding('beyond-the-main-groups.ts'), 2)
    assert.equal(columnHolding('into-the-chat-group.ts'), 2)
    assert.equal(harness.lastActiveMainColumn(), 2)
  } finally {
    await harness.close()
  }
})

// Value: protects=the fake Cursor's last active main group following the learner's click into a file of a main group, as the editor's does, so a show the chat redirects lands where the learner worked; fails_when=a learner's selection of a file leaves the earlier group as the last active one, so a test of the stop files' destination passes or fails for a group the learner never left; why_new=Cycle 0134 review round (the learner selecting the Application or a file before the next run); seam=the harness's focusMutableDraft and the chat part's focus; no_claim=Cursor's rule for a selection made through a tab strip or a command
test('the fake Cursor treats the group of the file the learner selected as the main editor’s last active group', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.focusMutableDraft('first.ts', 1)
    harness.redirectShowsBesideChatToLastActiveGroup()
    const chat = harness.addSeparateEditorPart()
    chat.focus()

    // Act
    harness.focusMutableDraft('second.ts', 2)
    chat.focus()

    // Assert
    assert.equal(harness.lastActiveMainColumn(), 2)
  } finally {
    await harness.close()
  }
})

// Value: protects=the fake editor opening a webview as VS Code 1.148.0 does in a window whose only group is empty and locked (Issue 398 attempt a11): it adds a group beside that one, which keeps the focus, reports the group before the webview's tab and tells the webview its column last, so an entry that leaves the lock on is refused in a test too; fails_when=the fake opens the webview in the locked group, or reports its tab with the group; no_claim=the delays between the reports, and Cursor and Devin Desktop, whose takes hold no such opening
test('the fake editor opens a webview beside the only group while that group is empty and locked', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    harness.leaveEmptyLockedGroup(1)
    const reports: string[] = []
    const arranged = (): string =>
      harness.groups
        .map(
          (group) =>
            `${group.viewColumn}${group.locked ? ' locked' : ''} [${group.tabs.map((tab) => tab.label).join()}]`,
        )
        .join(', ')
    const { tabGroups } = harness.editor.window
    tabGroups.onDidChangeTabGroups((event) => {
      for (const group of event.opened)
        reports.push(`group ${group.viewColumn} opened: ${arranged()}`)
    })
    tabGroups.onDidChangeTabs((event) => {
      for (const tab of event.opened)
        reports.push(`${tab.label} opened: ${arranged()}`)
      for (const tab of event.changed)
        reports.push(`${tab.label} shown, panel column ${panel.viewColumn}`)
    })

    // Act
    const panel = harness.editor.window.createWebviewPanel(
      'codebook.scopedBrowser',
      'codebook · Application',
      { viewColumn: 1, preserveFocus: true },
    )
    await waitUntil(
      () => panel.viewColumn === 2,
      'the panel beside the locked group',
      1_000,
    )

    // Assert
    assert.deepEqual(reports, [
      'group 2 opened: 1 locked [], 2 []',
      'codebook · Application opened: 1 locked [], 2 [codebook · Application]',
      'codebook · Application shown, panel column 1',
    ])
    assert.equal(tabGroups.activeTabGroup.viewColumn, 1)
  } finally {
    await harness.close()
  }
})

// Value: protects=the fake editor reporting a webview it opens beside the window's only empty locked group as opened once, also while it replaces every group object at each tab change (replaceGroupObjectsOnTabChanges, Cursor's model), so a listener that counts the editor's registrations meets one pane; fails_when=both the registration and the report of the tab in the new group report the tab opened, so a listener hears it opened twice; no_claim=that an editor replacing its group objects opens a webview beside a locked only group (VS Code 1.148.0 does and keeps its group objects; beside Cursor's Agent part the window has no only group)
test('the fake editor that replaces its group objects reports a webview opened beside the only empty locked group once', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    harness.leaveEmptyLockedGroup(1)
    harness.replaceGroupObjectsOnTabChanges()
    const reports: string[] = []
    const { tabGroups } = harness.editor.window
    tabGroups.onDidChangeTabGroups((event) => {
      for (const group of event.opened)
        reports.push(`group ${group.viewColumn} opened`)
    })
    tabGroups.onDidChangeTabs((event) => {
      for (const tab of event.opened) reports.push(`${tab.label} opened`)
      for (const tab of event.changed) reports.push(`${tab.label} shown`)
    })

    // Act
    const panel = harness.editor.window.createWebviewPanel(
      'codebook.scopedBrowser',
      'codebook · Application',
      { viewColumn: 1, preserveFocus: true },
    )
    await waitUntil(
      () => panel.viewColumn === 2,
      'the panel beside the locked group',
      1_000,
    )

    // Assert
    assert.deepEqual(reports, [
      'group 2 opened',
      'codebook · Application opened',
      'codebook · Application shown',
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=the fake editor's late report of the active text editor starting only when the close really took the tab in front of the active group; fails_when=a close request that names the focused tab, whose own close the editor refuses, but closes the front tab of another group blanks the active text editor of the file that stays open, so a test of a refused close meets an editor state no host produces; why_new=Cycle 0161 final-range review (CodeRabbit CLI, m20); seam=the harness's tabGroups.close, refuseCloseOfTabsShowing and reportTextEditorLateAfterClose; no_claim=the host's own answer to a request that closes tabs of two groups
test('the fake editor keeps reporting the focused file after a close request whose refused tab is the focused one while another group closes its front tab', async () => {
  // Arrange: two groups; the file in the active group refuses to close, and the file in front of the other group does not.
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    const closing = harness.focusMutableDraft('closing.txt', 2)
    const focused = harness.focusMutableDraft('focused.txt', 1)
    harness.reportTextEditorLateAfterClose()
    harness.refuseCloseOfTabsShowing('focused.txt')

    // Act
    const closed = await harness.editor.window.tabGroups.close(
      [focused.tab, closing.tab],
      true,
    )

    // Assert: the refused tab stays open and in front, and the other group's front tab is gone.
    assert.equal(closed, false)
    assert.equal(
      harness.editor.window.activeTextEditor?.document.uri.path
        .split('/')
        .at(-1),
      'focused.txt',
    )
    const remainingTabs = harness.editor.window.tabGroups.all.flatMap(
      (group) => group.tabs,
    )
    assert.equal(remainingTabs.includes(closing.tab), false)
    assert.equal(remainingTabs.includes(focused.tab), true)
  } finally {
    await harness.close()
  }
})

// Value: protects=the fake editor's late report of the active text editor reaching the reader once per close, in the order the editor delivers it, when a second close follows the first report while the editor's delayed report of the learner's tab is still on its way; fails_when=the timer of the first close's delayed report clears the pending state of the second close's report and tells the listeners the active text editor before the second report was delivered, so a test of the second close sees a report no host sends at that moment; why_new=Cycle 0161 final-range review (CodeRabbit CLI, F8); seam=the harness's closeTabs, reportTextEditorLateAfterClose with learnerSelects and lateTextEditorReportDeliveries; no_claim=the host's own delay between two reports
test('the fake editor does not end the pending report of a second close when the delayed report of the first close comes due', async () => {
  // Arrange: one group with notes.txt, front.txt and closing.txt in front; closing the front tab puts front.txt in front, and the learner selects notes.txt before the editor reports.
  const harness = await workspaceHarness(false)
  try {
    const notes = harness.focusMutableDraft('notes.txt')
    harness.focusMutableDraft('front.txt')
    const closing = harness.focusMutableDraft('closing.txt')
    harness.reportTextEditorLateAfterClose({ learnerSelects: 'notes.txt' })
    const reports: { file: string | undefined; deliveries: number }[] = []
    let closedSecondTab: Promise<boolean> | undefined
    const subscription = harness.editor.window.onDidChangeActiveTextEditor(
      (editor) => {
        const deliveries = harness.lateTextEditorReportDeliveries().length
        reports.push({
          file: editor?.document.uri.path.split('/').at(-1),
          deliveries,
        })
        // The first report names the tab the close put in front; the learner's tab, notes.txt, closes in the next task, before the first report's delayed follow-up is due.
        if (deliveries === 1 && !closedSecondTab)
          setImmediate(() => {
            closedSecondTab = harness.editor.window.tabGroups.close(
              [notes.tab],
              true,
            )
          })
      },
    )

    // Act
    await harness.editor.window.tabGroups.close([closing.tab], true)
    await waitUntil(
      () => harness.lateTextEditorReportDeliveries().length === 2,
      'the late report of the second close',
      2_000,
    )
    await closedSecondTab
    subscription.dispose()

    // Assert: the second report is the only one after the first close's two; nothing named the active text editor before it was delivered.
    assert.deepEqual(reports, [
      { file: 'front.txt', deliveries: 1 },
      { file: 'front.txt', deliveries: 2 },
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=the fake editor applying `vscode.setEditorLayout` to the active part, as VS Code 1.149.0 does (`EditorParts.applyLayout` calls `activePart.applyLayout`), so a test of a layout command sent while a text editor of the floating window has the keyboard sees the window's grid change and the main editor's groups stay; fails_when=the fake applies the layout to the main grid whichever window is focused, so a reader that sends the command with the keyboard in the floating window passes its test and splits the learner's floating window in the editor; why_new=Cycle 0161 P7 (CodeRabbit CLI, final range); seam=the harness's addFloatingEditorWindow and its focus, the fake vscode.setEditorLayout and the tab groups; no_claim=how the editor sizes the new group or a floating window that merges groups
test('the fake editor splits the floating window, not the main editor, when a layout command comes while a text editor of the floating window has the keyboard', async () => {
  // Arrange: the main editor has one group; the floating window holds notes.ts in its one group and has the keyboard.
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    harness.addFloatingEditorWindow(['notes.ts']).focus(0)

    // Act
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 0,
      groups: [{ size: 1 }, { size: 1 }],
    })

    // Assert: the floating window gained an empty group after notes.ts; the main editor still has its one group.
    assert.deepEqual(
      harness.groups.map((group) => ({
        column: group.viewColumn,
        tabs: group.tabs.map((tab) => tab.label),
      })),
      [
        { column: 1, tabs: ['article-source.ts'] },
        { column: 2, tabs: ['notes.ts'] },
        { column: 3, tabs: [] },
      ],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the fake editor keeping the floating window's groups after the main editor's when the main grid gains a group by `vscode.setEditorLayout` while the main window is the active part: the new group takes the next column and the window's groups move on, as the extension API counts the main editor's groups first (1.140.0 `workbench.desktop.main.js` 699:19807); fails_when=the fake takes the floating window's group for the main editor's new second group, so the main editor looks split while its second column holds notes.ts and the window has no group; why_new=Cycle 0161 P7 (CodeRabbit CLI, final range); seam=the harness's addFloatingEditorWindow, the fake vscode.setEditorLayout and the tab groups; no_claim=the new group's size
test('the fake editor puts the main editor’s new group before the floating window’s group when the main editor has the active part', async () => {
  // Arrange: the main editor has one group and the keyboard; the floating window holds notes.ts in its one group.
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    harness.addFloatingEditorWindow(['notes.ts'])

    // Act
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 0,
      groups: [{ size: 1 }, { size: 1 }],
    })

    // Assert: the main editor has two groups, the second one empty, and notes.ts moved to column 3.
    assert.deepEqual(
      harness.groups.map((group) => ({
        column: group.viewColumn,
        tabs: group.tabs.map((tab) => tab.label),
      })),
      [
        { column: 1, tabs: ['article-source.ts'] },
        { column: 2, tabs: [] },
        { column: 3, tabs: ['notes.ts'] },
      ],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the fake editor making the main window the active part again when a document is shown in the main editor with the keyboard while the floating window had it, as VS Code does when `showTextDocument` focuses a group of the main window, so a layout command that follows splits the main editor; fails_when=the fake keeps the floating window as the active part after such a show, so a reader that first takes the main editor's keyboard through a shown source still has its split land in the floating window in a test; why_new=Cycle 0161 P7 (CodeRabbit CLI, final range); seam=the harness's addFloatingEditorWindow and its focus, showTextDocument, the fake vscode.setEditorLayout and the tab groups; no_claim=the keyboard events of the focus change
test('the fake editor splits the main editor when a layout command follows a document shown with the keyboard in the main editor beside the floating window that had it', async () => {
  // Arrange: the main editor has one group; the floating window holds notes.ts and has the keyboard.
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    harness.addFloatingEditorWindow(['notes.ts']).focus(0)
    await writeFile(join(harness.directory, 'shown.ts'), 'export {}\n')

    // Act
    await harness.editor.window.showTextDocument(
      harness.editor.Uri.file(join(harness.directory, 'shown.ts')),
      { viewColumn: 1 },
    )
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 0,
      groups: [{ size: 1 }, { size: 1 }],
    })

    // Assert: the main editor gained its second group before the floating window's group, which keeps notes.ts alone.
    assert.deepEqual(
      harness.groups.map((group) => ({
        column: group.viewColumn,
        tabs: group.tabs.map((tab) => tab.label),
      })),
      [
        { column: 1, tabs: ['article-source.ts', 'shown.ts'] },
        { column: 2, tabs: [] },
        { column: 3, tabs: ['notes.ts'] },
      ],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the fake editor leaving the floating window's group alone when the main grid gains a group and then loses it by `vscode.setEditorLayout` while the main window is the active part: VS Code merges only the main part's groups (`EditorParts.applyLayout` calls `activePart.applyLayout`, 1.149.0 `editorParts.ts` 1089), so notes.ts stays in the window's group, which the extension API counts after the main editor's; fails_when=the shrink merges every group past the new count, so notes.ts moves into the main editor's group and the window's group disappears from the tab groups, and a reader that reads the learner's floating tab back after a restored layout passes its test on a state the editor never reaches; why_new=Cycle 0161 Q27 (CodeRabbit CLI, fifth final-range pass); seam=the harness's addFloatingEditorWindow, the fake vscode.setEditorLayout and the tab groups; no_claim=the sizes of the groups after the merge or a floating window that merges its own groups
test('the fake editor keeps the floating window’s tab in its own group when the main grid grows and then shrinks again', async () => {
  // Arrange: the main editor has one group; the floating window holds notes.ts in its one group.
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    harness.addFloatingEditorWindow(['notes.ts'])
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 0,
      groups: [{ size: 1 }, { size: 1 }],
    })

    // Act: the main editor takes its one group back.
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 0,
      groups: [{ size: 1 }],
    })

    // Assert: the main editor has one group, and notes.ts alone is still in the window's group, now the second column.
    assert.deepEqual(
      harness.groups.map((group) => ({
        column: group.viewColumn,
        tabs: group.tabs.map((tab) => tab.label),
      })),
      [
        { column: 1, tabs: ['article-source.ts'] },
        { column: 2, tabs: ['notes.ts'] },
      ],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the fake editor merging only the main grid's removed groups into the main grid's last kept group when the main grid shrinks beside the floating window, so the Repository Wiki tab of the removed second group joins the source tab of the first while notes.ts stays alone in the window's group; fails_when=the shrink also merges the window's group, so notes.ts joins the main editor's group next to the source and the Wiki tab; why_new=Cycle 0161 Q27 (CodeRabbit CLI, fifth final-range pass); seam=the harness's addFloatingEditorWindow, the fake vscode.setEditorLayout and the tab groups; no_claim=the sizes of the groups after the merge or a floating window that merges its own groups
test('the fake editor merges the main editor’s removed group into its first group and not the floating window’s group', async () => {
  // Arrange: the main editor has two groups, the second one showing the Repository Wiki; the floating window holds notes.ts in the group after them.
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.addFloatingEditorWindow(['notes.ts'])

    // Act: the main editor shrinks to one group.
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 0,
      groups: [{ size: 1 }],
    })

    // Assert: the removed group's tab joined the first group, and notes.ts alone is still in the window's group, now the second column.
    assert.deepEqual(
      harness.groups.map((group) => ({
        column: group.viewColumn,
        tabs: group.tabs.map((tab) => tab.label),
      })),
      [
        {
          column: 1,
          tabs: ['article-source.ts', 'codebook · Repository Wiki'],
        },
        { column: 2, tabs: ['notes.ts'] },
      ],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=layout tests with a column that is itself split: the fake newGroupLeft takes no width such a column needs, as VS Code's split view does; fails_when=every sibling is taken down to the minimum of one group (220 px), so the split column of two groups ends at 280 px and a test reads sizes no editor shows; why_new=Issue 436 comment (hosted review of PR 437); seam=useNativeLayout with a nested pair of columns; no_claim=the pixel rounding of a real grid
test('the fake editor takes no width a split column needs when a new group opens at the left', async () => {
  // Arrange: a column of 400 px and one of 500 px whose lower row holds two groups side by side.
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({
      orientation: 0,
      groups: [
        { size: 400 },
        {
          size: 500,
          groups: [
            { size: 400 },
            { size: 400, groups: [{ size: 250 }, { size: 250 }] },
          ],
        },
      ],
    })
    harness.activateEditorGroup(1)

    // Act
    await harness.editor.commands.executeCommand(
      'workbench.action.newGroupLeft',
    )

    // Assert: 220 px for the new group, and the two groups side by side keep 2 × 220 px.
    const { groups } = harness.editorLayout() as { groups: { size: number }[] }
    assert.deepEqual(
      groups.map((column) => column.size),
      [220, 240, 440],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=tests of Cursor's stop files beside a floating window: the fake newGroupRight splits the main editor's one group; fails_when=the floating window's group counts as a group of the main editor and the fake refuses the command; why_new=Issue 436 comment (hosted review of PR 437); seam=addFloatingEditorWindow; no_claim=a main editor of several groups, which the model refuses
test('the fake editor splits the main editor’s only group to the right beside a floating window', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.addFloatingEditorWindow(['notes.ts'])
    harness.activateEditorGroup(1)

    // Act
    await harness.editor.commands.executeCommand(
      'workbench.action.newGroupRight',
    )

    // Assert
    assert.deepEqual(
      harness.groups.map((group) => group.tabs.map((tab) => tab.label)),
      [['actions.ts'], [], ['notes.ts']],
    )
    assert.deepEqual(harness.editorLayout(), {
      orientation: 0,
      groups: [{ size: 550 }, { size: 550 }],
    })
  } finally {
    await harness.close()
  }
})

// Value: protects=output terminal tests around a locked column: a terminal that a locked only group sends beside it adds its column to the layout too, and closing it works after the editor gave its tab another object; fails_when=the tab model shows two columns while a layout read answers one, or the disposed terminal's tab stays because the fake looks for the first Tab object; why_new=Issue 436 comment (hosted review of PR 437); seam=createTerminal and rebuildTabObjectsNow of the fake; no_claim=a real terminal's process
test('the fake editor gives a terminal beside a locked only group a column in the layout, and closes its tab after the tab objects were made anew', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1100 }] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.groups[0]!.locked = true

    // Act
    const terminal = harness.editor.window.createTerminal({
      name: 'zsh',
      pty: {
        onDidWrite: () => ({ dispose: (): void => {} }),
        open: () => {},
        close: () => {},
      },
      location: { viewColumn: 1, preserveFocus: true },
    })

    // Assert
    assert.deepEqual(
      harness.groups.map((group) => group.tabs.map((tab) => tab.label)),
      [['actions.ts'], ['zsh']],
    )
    assert.deepEqual(harness.editorLayout(), {
      orientation: 0,
      groups: [{ size: 550 }, { size: 550 }],
    })

    // Act
    harness.rebuildTabObjectsNow()
    terminal.dispose()

    // Assert
    assert.deepEqual(
      harness.groups.flatMap((group) => group.tabs.map((tab) => tab.label)),
      ['actions.ts'],
    )
  } finally {
    await harness.close()
  }
})

// protects=every check that a press or a move shows the learner no notice, also not the one that asks for Open Replay; fails_when=the fake learner's own press of that button leaves the notice out of the list; no_claim=how long an editor shows a notice
test('the fake editor keeps the Open Replay notice that its learner presses at once', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    // Act
    const pressed = await harness.editor.window.showInformationMessage(
      'Your chat opened a replay.',
      'Open Replay',
    )

    // Assert
    assert.equal(pressed, 'Open Replay')
    assert.deepEqual(harness.informationMessages, [
      { message: 'Your chat opened a replay.', items: ['Open Replay'] },
    ])
  } finally {
    await harness.close()
  }
})

for (const [view, goTo] of [
  [
    'the chat',
    (harness: Awaited<ReturnType<typeof workspaceHarness>>): void =>
      harness.focusChatInSecondarySideBar(),
  ],
  [
    'the terminal',
    (harness: Awaited<ReturnType<typeof workspaceHarness>>): void =>
      harness.focusTerminalInBottomPanel(),
  ],
  [
    'the Call Stack',
    (harness: Awaited<ReturnType<typeof workspaceHarness>>): void =>
      harness.focusView(),
  ],
] as const)
  // protects=the tests that hold a commit message whole while a chat opens a replay; fails_when=letters typed after the keyboard went to another view still reach the message, so that a lost keyboard reads as a kept one; no_claim=a real editor's Source Control
  test(`the fake editor writes no letter into the commit message once ${view} has the keyboard`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    try {
      harness.typeInSourceControl('fix: ')
      const whileInFront = harness.typeInSourceControl('log')

      // Act
      goTo(harness)
      const afterLeaving = harness.typeInSourceControl('in')

      // Assert
      assert.equal(whileInFront, 'fix: log')
      assert.equal(afterLeaving, 'fix: log')
    } finally {
      await harness.close()
    }
  })
