/**
 * Placement guards against the editor's own late reports and the learner's clicks (Cycle 0158, Issue 398):
 * - Task 15: the first view-state report of an Application the entry created comes after a guard armed (VS Code 1.148.0 and Cursor 3.32.24, 1–8 ms after arming).
 * - Task 20: a learner's click from the Study pane into the Application, long after Codebook's last own effect, that the panes already reported when the guard asserts.
 * - Task 21: Codebook's own handoff that a busy editor reports long after Codebook issued the step but before it answered it; a reveal with the focus is answered by the pane's report of itself as active, not by one of it as only visible, and a pane the editor closed answers it at once (pass 3, outside voice finding 5).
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

/** When the learner's click comes after the editor answered Codebook's own last step: three seconds are past the noise window of an answer (1,500 ms) but within the wait for an answer (5,000 ms), ten seconds are past both. */
const CLICKS_AFTER_ANSWER = [
  { delayMs: 3_000, words: 'three seconds' },
  { delayMs: 10_000, words: 'ten seconds' },
] as const

for (const { delayMs, words } of CLICKS_AFTER_ANSWER)
  // Value: protects=a click from the Study pane into the Application in Cursor, 3 s after the editor answered Codebook's own last step, is refused as the learner's; fails_when=an effect (command, shown document, reveal with the focus) is never answered, so it counts as Codebook's own for the whole 5 s answer wait; why_new=the 10 s click is past every bound and passes with no answer given, so only the 3 s row tells an answered effect from an unanswered one; seam=none; no_claim=the real Cursor's timing (a fake editor stands in for it, a native Cursor trial covers it)
  test(`a placement guard of an entry in Cursor refuses a click from the Study pane into the Application ${words} after the editor answered Codebook’s own last step`, async (context) => {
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
      await harness.reader['executeEditorCommand'](
        'workbench.action.keepEditor',
      )
      harness.reader['acceptingOwnPaneFocusReports']++
      const assertRetained = harness.reader['retainPresentationPlacement'](
        'readMainEditorGrid/assertInitial',
      )
      const clickAtMs = performance.now() + delayMs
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

// Value: protects=an entry in Cursor takes the Application's report of Codebook's own reveal with the focus, sent 1,600 ms later, as no learner change; fails_when=a reveal that gives an inactive pane the focus is answered when issued, so the late report reads as a click and the entry refuses; why_new=the 1,600 ms test holds a command, and no test holds a reveal, whose answer is the pane's own report; seam=none; no_claim=the real Cursor's timing (the fake editor sends the report late, a native Cursor trial covers it)
test('a placement guard of an entry in Cursor takes the Application’s report of Codebook’s own reveal with the focus that a busy editor sends 1,600 ms after the reveal', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  try {
    // The entry leaves the keyboard in the Study pane, so the Application reads inactive.
    await harness.reader.open()
    const application = harness.reader['app']
    assert.ok(application)
    // The busy editor sends no report of the reveal until the click's own reports.
    context.mock.method(application, 'reveal', () => undefined)
    harness.reader['revealPane'](application, undefined, false)
    harness.reader['acceptingOwnPaneFocusReports']++
    const assertRetained = harness.reader['retainPresentationPlacement'](
      'readMainEditorGrid/assertInitial',
    )
    // The busy editor reports the reveal's effect 1,600 ms after Codebook issued it.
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
    harness.reader['acceptingOwnPaneFocusReports'] = 0
    await harness.close()
  }
})

// Value: protects=an entry in Cursor takes the Application's report of itself active after Codebook's own reveal with the focus, sent 1,800 ms after the reveal, as no learner change, although the pane reported only that it is visible 100 ms after the reveal (pass 3, outside voice finding 5); fails_when=the pane's first report of any state answers the reveal, so the 1,500 ms window runs from the visibility report and the activation report 1,700 ms later reads as a click: the entry refuses with "Failed checks: app active, context active" and no learner input; why_new=the 1,600 ms reveal test sends the activation as the pane's only report, so no test tells a report of a pane that is not active from the report that gives it the keyboard; seam=none; no_claim=the real Cursor's timing (the fake editor sends both reports late, a native Cursor trial covers it)
test('a placement guard of an entry in Cursor takes the Application’s report of itself active after Codebook’s own reveal with the focus that a busy editor sends 1,800 ms after the reveal, 1,700 ms after the pane reported only that it is visible', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  try {
    // The entry leaves the keyboard in the Study pane, so the Application reads inactive.
    await harness.reader.open()
    const application = harness.reader['app']
    assert.ok(application)
    const applicationReports = harness
      .nativePanels()
      .find((panel) => panel.kind === 'codebook.scopedBrowser')
    assert.ok(applicationReports)
    // The busy editor sends no report of the reveal until the two reports below.
    context.mock.method(application, 'reveal', () => undefined)
    const revealedAtMs = performance.now()
    harness.reader['revealPane'](application, undefined, false)
    harness.reader['acceptingOwnPaneFocusReports']++
    const assertRetained = harness.reader['retainPresentationPlacement'](
      'readMainEditorGrid/assertInitial',
    )
    let nowMs = revealedAtMs + 100
    context.mock.method(performance, 'now', () => nowMs)

    // Act
    // The pane comes to the front of its group and reports that it is visible, not yet active.
    applicationReports.notifyViewState()
    // 1,800 ms after the reveal Cursor names the Application's group, the guard asserts, and the panes report after it.
    nowMs = revealedAtMs + 1_800
    const reportPanes = harness.activatePaneGroupBeforePanes(
      'codebook.scopedBrowser',
    )
    assertRetained()
    reportPanes()

    // Assert
    assert.doesNotThrow(assertRetained)
  } finally {
    context.mock.restoreAll()
    harness.reader['acceptingOwnPaneFocusReports'] = 0
    await harness.close()
  }
})

// Value: protects=Codebook's own reveal with the focus of a pane reading inactive is answered by the pane's report of itself as active and by no report before it: after a report that the pane is only visible the reveal still waits (editor reports 2,900 ms after the reveal still pass for Codebook's own step), and 1,500 ms after the report that it is active the allowance ends (pass 3, outside voice finding 5); fails_when=the pane's first report of any state answers the reveal, so the allowance ends 1,500 ms after the visibility report, or the report that it is active answers nothing, so the allowance stays open for the whole 5 s answer wait and an editor report 2,600 ms after the reveal passes; why_new=the guard tests above show the allowance at one moment each, and none follows one reveal through a visibility report and the activation report after it; seam=the reader's own-effect record (ownEffectAnswers), which the placement guards ask; no_claim=which reports the real editors send for a reveal (native trials cover it)
test('Codebook’s own reveal with the focus keeps excusing editor reports through the pane’s report that it is only visible, and stops 1,500 ms after the pane’s report that it is active', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  try {
    // The entry leaves the keyboard in the Study pane, so the Application reads inactive.
    await harness.reader.open()
    const application = harness.reader['app']
    assert.ok(application)
    const applicationReports = harness
      .nativePanels()
      .find((panel) => panel.kind === 'codebook.scopedBrowser')
    assert.ok(applicationReports)
    // The busy editor sends no report of the reveal until the two reports below, and the clock is the test's.
    context.mock.method(application, 'reveal', () => undefined)
    const revealedAtMs = performance.now()
    let nowMs = revealedAtMs
    context.mock.method(performance, 'now', () => nowMs)
    harness.reader['revealPane'](application, undefined, false)
    const ownEffects = harness.reader['ownEffectAnswers']

    // Act
    // 100 ms after the reveal the pane reports that it is visible, not yet active.
    nowMs = revealedAtMs + 100
    applicationReports.notifyViewState()
    // Read before the activation report: does a report 2,900 ms after the reveal still count as Codebook's?
    const followsAfterVisibility = ownEffects.follows(revealedAtMs + 2_900)
    // 1,000 ms after the reveal the pane reports that it is active.
    nowMs = revealedAtMs + 1_000
    harness.activatePaneByHand('codebook.scopedBrowser')

    // Assert
    // The reveal still waited after the report that the pane is visible. Reports up to 2,500 ms, 1,500 ms after the report that it is active, count as Codebook's; later ones do not.
    assert.deepEqual(
      [
        followsAfterVisibility,
        ownEffects.follows(revealedAtMs + 2_400),
        ownEffects.follows(revealedAtMs + 2_600),
      ],
      [true, true, false],
    )
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=Codebook's own reveal with the focus of a pane the editor then closed stops excusing editor reports 1,500 ms after the close, and not at the end of the 5 s answer wait: a closed pane reports nothing more, so nothing can answer the reveal (pass 3, outside voice finding 5); fails_when=the reveal waits for a report the closed pane never sends, so an editor report 2,000 ms after the reveal still passes for Codebook's own step and a learner's click then goes unrefused; why_new=every reveal test above ends with a report of the pane, and none closes a pane that waits for one; seam=the reader's own-effect record (ownEffectAnswers), which the placement guards ask; no_claim=which reports the editor sends after a pane closes (a native Cursor trial covers it)
test('Codebook’s own reveal with the focus of a pane the editor closed before it reported stops excusing editor reports 2,000 ms after the reveal', async (context) => {
  // Arrange
  const harness = await workspaceHarness(false)
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 1, groups: [{}, {}] })
  harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('cards.tsx', 2)
  try {
    // The entry leaves the keyboard in the Study pane, so the Application reads inactive.
    await harness.reader.open()
    const application = harness.reader['app']
    assert.ok(application)
    // The busy editor sends no report of the reveal, and the clock stands still, so the reveal and the close share one instant.
    context.mock.method(application, 'reveal', () => undefined)
    const revealedAtMs = performance.now()
    context.mock.method(performance, 'now', () => revealedAtMs)
    harness.reader['revealPane'](application, undefined, false)

    // Act
    // The editor closes the Application before it reports itself active.
    application.dispose()

    // Assert
    // Reports 1,000 ms after the close still count as Codebook's; reports 2,000 ms after it no longer do.
    const ownEffects = harness.reader['ownEffectAnswers']
    assert.deepEqual(
      [
        ownEffects.follows(revealedAtMs + 1_000),
        ownEffects.follows(revealedAtMs + 2_000),
      ],
      [true, false],
    )
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

/** Reveals the editor reports nothing of, so Codebook answers them when it issues them: one that keeps the keyboard, and one of the pane that has the keyboard already. */
const REVEALS_ANSWERED_WHEN_ISSUED = [
  {
    words: 'a reveal of the Application that keeps the keyboard',
    pane: 'app',
    preserveFocus: true,
  },
  {
    words:
      'a reveal with the focus of the Study pane that has the keyboard already',
    pane: 'contextPanel',
    preserveFocus: false,
  },
] as const

for (const { words, pane, preserveFocus } of REVEALS_ANSWERED_WHEN_ISSUED)
  // Value: protects=a click from the Study pane into the Application 1,600 ms after a reveal that keeps the keyboard, or of a pane that has it, is refused; fails_when=such a reveal waits for a report the editor never sends, so it counts as Codebook's own for 5 s and the learner's click passes; why_new=the answered-step rows issue commands, documents and a reveal that takes the focus, and none issues a reveal the editor does not report; seam=none; no_claim=what the real Cursor reports of such a reveal (the fake editor sends none, a native Cursor trial covers it)
  test(`a placement guard of an entry in Cursor refuses a click from the Study pane into the Application 1,600 ms after ${words}`, async (context) => {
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
      const revealed =
        pane === 'app' ? harness.reader['app'] : harness.reader['contextPanel']
      assert.ok(revealed)
      // The editor sends no report of this reveal, which changes nothing it knows.
      context.mock.method(revealed, 'reveal', () => undefined)
      harness.reader['revealPane'](revealed, undefined, preserveFocus)
      harness.reader['acceptingOwnPaneFocusReports']++
      const assertRetained = harness.reader['retainPresentationPlacement'](
        'readMainEditorGrid/assertInitial',
      )
      const clickAtMs = performance.now() + 1_600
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
