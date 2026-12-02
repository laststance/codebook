/**
 * Placement guards against the editor's own late reports and the learner's clicks (Cycle 0158, Issue 398):
 * - Task 15: the first view-state report of an Application the entry created comes after a guard armed (VS Code 1.148.0 and Cursor 3.32.24, 1–8 ms after arming).
 * - Task 20: a learner's click from the Study pane into the Application, long after Codebook's last own effect, that the panes already reported when the guard asserts.
 * - Task 21: Codebook's own handoff that a busy editor reports long after Codebook issued the step but before it answered it.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { CodebookDiagnostic } from '../utils/formatCodebookDiagnostic'

import { workspaceHarness } from './studyWorkspaceHarness'

/** The words of every placement refusal. */
const PLACEMENT_REFUSAL =
  /Native pane, group or focus changed while presentation waited; the learner arrangement was preserved\./

for (const host of ['Visual Studio Code', 'Cursor'] as const)
  // Value: protects=Open Study Workspace in a window whose first presentation creates the Application (after a reload no pane survives: Codebook registers no serializer), when the editor's first view-state report of the new pane, inactive, comes right after the grid read's guard armed (Issue 398 Task 15: VS Code 1.148.0 and Cursor 3.32.24 refused with "Failed checks: source, app active", the report 1–8 ms after arming, no own effect); fails_when=the guard takes the extension host's creation value of the pane (active) as what the pane reported, so the editor's first report reads as the learner's change and the entry refuses; no_claim=the editor's own timing of the report (native checks of Issue 398), and the replay entry's summary composition, where the source check failed too
  test(`Open Study Workspace in ${host} arranges although the editor reports the new Application only after the grid read's guard armed`, async () => {
    // Arrange
    const harness = await workspaceHarness(false)
    harness.useHostAppName(host)
    harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
    if (host === 'Cursor') harness.addSeparateEditorPart()
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 2)
    const logged: CodebookDiagnostic[] = []
    harness.reader.diagnostics = {
      log: (entry) => logged.push(entry),
      show: () => undefined,
    }
    const creation = harness.holdNewPaneFirstReport('codebook.scopedBrowser')
    let reportedAfterArming = false
    const retainPlacement = harness.reader['retainPresentationPlacement'].bind(
      harness.reader,
    )
    harness.reader['retainPresentationPlacement'] = (
      callSite,
      ...rest
    ): (() => void) => {
      const assertRetained = retainPlacement(callSite, ...rest)
      const hasApplication = harness
        .nativePanels()
        .some((panel) => panel.kind === 'codebook.scopedBrowser')
      if (
        !reportedAfterArming &&
        hasApplication &&
        callSite === 'readMainEditorGrid/assertInitial'
      ) {
        reportedAfterArming = true
        // The editor's first report of the new Application reaches the extension host right after the guard armed.
        queueMicrotask(() => creation.report())
      }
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
      assert.equal(reportedAfterArming, true)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    } finally {
      await harness.close()
    }
  })

for (const host of ['Visual Studio Code', 'Cursor'] as const)
  // Value: protects=the learner's click into the new Application while the first presentation's grid read waits, long after Codebook's last own effect, when the click's report is the first the editor sends of that pane: the entry refuses with the existing sentence and names the grid read (Issue 398 Task 15 control); fails_when=the first report of a new pane is taken for the editor's answer to its creation whatever it says, or the guard's baseline takes the panes' states of the click, so the entry arranges over the learner's click; no_claim=what the editor sends when a click and the creation's report come together (native checks of Issue 398)
  test(`Open Study Workspace in ${host} refuses the learner's click into the new Application that the editor reports as its first report`, async (context) => {
    // Arrange
    const harness = await workspaceHarness(false)
    harness.useHostAppName(host)
    harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
    if (host === 'Cursor') harness.addSeparateEditorPart()
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 2)
    const logged: CodebookDiagnostic[] = []
    harness.reader.diagnostics = {
      log: (entry) => logged.push(entry),
      show: () => undefined,
    }
    const creation = harness.holdNewPaneFirstReport('codebook.scopedBrowser')
    let clicked = false
    const retainPlacement = harness.reader['retainPresentationPlacement'].bind(
      harness.reader,
    )
    harness.reader['retainPresentationPlacement'] = (
      callSite,
      ...rest
    ): (() => void) => {
      const assertRetained = retainPlacement(callSite, ...rest)
      const hasApplication = harness
        .nativePanels()
        .some((panel) => panel.kind === 'codebook.scopedBrowser')
      if (
        !clicked &&
        hasApplication &&
        callSite === 'readMainEditorGrid/assertInitial'
      ) {
        clicked = true
        queueMicrotask(() => {
          // The learner's click comes ten seconds after the last thing Codebook did, and its report is the first the editor sends of the Application.
          const clickAtMs = performance.now() + 10_000
          context.mock.method(performance, 'now', () => clickAtMs)
          harness.activatePaneByHand('codebook.scopedBrowser')
          creation.report()
          context.mock.restoreAll()
        })
      }
      return assertRetained
    }
    try {
      // Act
      const opening = harness.reader.open()

      // Assert
      await assert.rejects(opening, PLACEMENT_REFUSAL)
      assert.equal(clicked, true)
      const causes = logged
        .filter((entry) => entry.surface === 'presentation:placement-refused')
        .map((entry) => entry.cause.split('\n')[1])
      assert.deepEqual(causes, ['Call site: readMainEditorGrid/assertInitial'])
    } finally {
      context.mock.restoreAll()
      await harness.close()
    }
  })

// Value: protects=the learner's click from the Study pane into the Application while an entry in Cursor reads the main grid, long after Codebook's last own effect, with the group event and both panes' reports in before the read answered (pass 2, outside voice finding 5: the layout command held, the click, the release): the grid read refuses with the existing sentence; fails_when=the guard copies the panes' states of the moment it takes the Application's group into its baseline, so the click it should refuse is compared with itself and the entry arranges over it; no_claim=the real Cursor's timing (native Cursor trial)
test('the grid read of an entry in Cursor refuses a click from the Study pane into the Application that both panes reported before the read answered', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  const logged: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  let waitedForFocus = false,
    clicked = false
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
      // The grid read's layout command answers only after the learner's click.
      const layoutRead = harness.holdNextCommand('vscode.getEditorLayout')
      void layoutRead.started.then(() => {
        // The click comes ten seconds after the last thing Codebook did; the editor reports its group and both panes before the layout.
        const clickAtMs = performance.now() + 10_000
        context.mock.method(performance, 'now', () => clickAtMs)
        harness.activatePaneByHand('codebook.scopedBrowser')
        clicked = true
        context.mock.restoreAll()
        layoutRead.release()
      })
    }
    return assertRetained
  }
  try {
    // Act
    const opening = harness.reader.open()

    // Assert
    await assert.rejects(opening, PLACEMENT_REFUSAL)
    assert.equal(clicked, true)
    const lines = logged
      .filter((entry) => entry.surface === 'presentation:placement-refused')
      .map((entry) => entry.cause.split('\n').slice(1, 3))
    assert.deepEqual(lines, [
      [
        'Call site: readMainEditorGrid/assertInitial',
        'Failed checks: app active, context active',
      ],
    ])
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=Codebook's own focus step in Cursor that a busy editor answers late: the group event and the panes' reports of the handoff from the Study pane to the Application come 1,600 ms after Codebook issued its command, before the command answered, and the grid read's guard takes them as no change of the learner's (pass 2, outside voice finding 6); fails_when=the guard measures the handoff's window from the effect's issue, so command latency alone refuses the entry with "Failed checks: app active, context active"; no_claim=how late a real editor answers (OWN_EFFECT_ANSWER_WAIT_MS bounds it; native Cursor trial)
test('a placement guard of an entry in Cursor takes the panes’ reports of Codebook’s own focus command that a busy editor sends 1,600 ms after the command, before answering it', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  // The entry leaves the keyboard in the Study pane.
  await harness.reader.open()
  const focusCommand = harness.holdNextCommand(
    'workbench.action.focusFirstEditorGroup',
  )
  const focusing = harness.reader['executeEditorCommand'](
    'workbench.action.focusFirstEditorGroup',
  )
  try {
    await focusCommand.started
    harness.reader['acceptingOwnPaneFocusReports']++
    const assertRetained = harness.reader['retainPresentationPlacement'](
      'readMainEditorGrid/assertInitial',
    )
    // The busy editor reports the step's effect 1,600 ms after Codebook issued it.
    const reportAtMs = performance.now() + 1_600
    context.mock.method(performance, 'now', () => reportAtMs)

    // Act
    // Cursor names the Application's group, the guard asserts, and the panes report after it.
    const reportPanes = harness.activatePaneGroupBeforePanes(
      'codebook.scopedBrowser',
    )
    assertRetained()
    reportPanes()

    // Assert
    assert.doesNotThrow(assertRetained)
  } finally {
    context.mock.restoreAll()
    focusCommand.release()
    await focusing
    harness.reader['acceptingOwnPaneFocusReports'] = 0
    await harness.close()
  }
})

// Value: protects=the learner's click from the Study pane into the Application in Cursor ten seconds after the editor answered Codebook's own last step (a Keep Open command, answered when it settled), with no step of Codebook's outstanding: the guard refuses it (pass 2, outside voice finding 6 control); fails_when=an answered step keeps the handoff's allowance open, so a click long after Codebook's last effect passes for the panes' late reports; no_claim=the real Cursor's timing (native Cursor trial)
test('a placement guard of an entry in Cursor refuses a click from the Study pane into the Application ten seconds after the editor answered Codebook’s own last step', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  try {
    // The entry leaves the keyboard in the Study pane, and the editor answers Codebook's own Keep Open command after it.
    await harness.reader.open()
    await harness.reader['executeEditorCommand']('workbench.action.keepEditor')
    harness.reader['acceptingOwnPaneFocusReports']++
    const assertRetained = harness.reader['retainPresentationPlacement'](
      'readMainEditorGrid/assertInitial',
    )
    const clickAtMs = performance.now() + 10_000
    context.mock.method(performance, 'now', () => clickAtMs)

    // Act
    const reportPanes = harness.activatePaneGroupBeforePanes(
      'codebook.scopedBrowser',
    )
    assertRetained()
    reportPanes()

    // Assert
    assert.throws(assertRetained, PLACEMENT_REFUSAL)
  } finally {
    context.mock.restoreAll()
    harness.reader['acceptingOwnPaneFocusReports'] = 0
    await harness.close()
  }
})

// Value: protects=the learner's click from the Study pane into the Application in Cursor while Codebook's own focus command has gone unanswered for ten seconds, past the wait for its answer: the guard refuses it (pass 2, outside voice finding 6 control); fails_when=an effect the editor never answers keeps the handoff's allowance open for good, so the learner's click at any later time passes for Codebook's handoff; no_claim=that real commands answer within the wait (OWN_EFFECT_ANSWER_WAIT_MS)
test('a placement guard of an entry in Cursor refuses a click from the Study pane into the Application once Codebook’s own focus command went unanswered past its wait', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  // The entry leaves the keyboard in the Study pane.
  await harness.reader.open()
  const focusCommand = harness.holdNextCommand(
    'workbench.action.focusFirstEditorGroup',
  )
  const focusing = harness.reader['executeEditorCommand'](
    'workbench.action.focusFirstEditorGroup',
  )
  try {
    await focusCommand.started
    harness.reader['acceptingOwnPaneFocusReports']++
    const assertRetained = harness.reader['retainPresentationPlacement'](
      'readMainEditorGrid/assertInitial',
    )
    // Ten seconds pass and the editor still has not answered the command.
    const clickAtMs = performance.now() + 10_000
    context.mock.method(performance, 'now', () => clickAtMs)

    // Act
    const reportPanes = harness.activatePaneGroupBeforePanes(
      'codebook.scopedBrowser',
    )
    assertRetained()
    reportPanes()

    // Assert
    assert.throws(assertRetained, PLACEMENT_REFUSAL)
  } finally {
    context.mock.restoreAll()
    focusCommand.release()
    await focusing
    harness.reader['acceptingOwnPaneFocusReports'] = 0
    await harness.close()
  }
})
