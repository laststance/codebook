import * as vscode from 'vscode'

import {
  OWN_EFFECT_ANSWER_WAIT_MS,
  REFUSAL_REPORT_EFFECTS,
  REFUSAL_REPORT_GROUP_TABS,
  SHOWN_DOCUMENTS_KEPT,
} from '../constants'
import { PlacementRefusalError } from '../errors'
import type { StudyWorkspace } from '../studyWorkspace'
import { answerWhenSettled } from '../utils/answerWhenSettled'
import { describePaneIdentity } from '../utils/describePaneIdentity'
import {
  PlacementEventLog,
  type RefusalEditorView,
  type RefusalEvent,
  type RefusalGroupView,
  type RefusalTabView,
  describePlacementRefusal,
} from '../utils/placementRefusalReport'
import { sanitizeCause } from '../utils/sanitizeCause'

import {
  assertKeyboardMayMove,
  movesKeyboard,
  refusalOfKeyboardMove,
} from './chatOpenKeyboard'
import type { PlacementReportHost } from './placementReportHost'
import type { STUDY_PANE_KINDS } from './support'

/** The editor commands {@link PlacementReport.executeEditorCommand} runs without noting them as Codebook's own effects, because they change nothing: the layout read and the context-key write. */
const UNNOTED_EDITOR_COMMANDS: ReadonlySet<string> = new Set([
  'vscode.getEditorLayout',
  'setContext',
])

/**
 * Runs the editor commands, reveals and closes of Codebook, notes each as Codebook's own effect, and words what a refused placement saw meanwhile, so that a report tells the learner's change from Codebook's.
 *
 * The editor commands and reveals of {@link StudyWorkspace} and its parts go through it; {@link StudyWorkspace.retainPresentationPlacement} reads its notes.
 *
 * @example
 * private readonly placementReport = new PlacementReport(createPlacementReportHost(this))
 */
export class PlacementReport {
  constructor(private readonly host: PlacementReportHost) {}

  /**
   * The answers of Codebook's own reveals with the focus that wait for their pane to report itself active, each with the time Codebook issued the reveal ({@link revealPane}). The pane's report of itself as active answers them ({@link StudyWorkspace.notePlacementViewState}), and so does its disposal, since it reports nothing more then ({@link answerPaneFocus}); a report of it as inactive, which a reveal that brings it to the front sends first, leaves them waiting.
   * {@link revealPane} drops the entries whose answer wait ({@link OWN_EFFECT_ANSWER_WAIT_MS}) is over, which answer nothing any more ({@link OwnEffectAnswers.issue}), so reveals the editor never answers do not pile up for the pane's lifetime.
   */
  private readonly paneFocusAnswers = new WeakMap<
    vscode.WebviewPanel,
    { issuedAtMs: number; answer: (answeredAtMs: number) => void }[]
  >()
  /** The documents this host itself showed with `showTextDocument`, newest last and bounded, so a guard can tell a text editor or tab that Codebook's own step put in front from the learner's pick ({@link StudyWorkspace.isCodebookOwnFocus}, Cycle 0072 native C72-2). */
  readonly documentsShownByCodebook: { atMs: number; uri: string }[] = []
  /** The native effects this host itself issued (reveals, disposals, editor commands, shown documents), for {@link refusePlacement}'s report (N55-F4). */
  private readonly placementEffects = new PlacementEventLog(
    REFUSAL_REPORT_EFFECTS,
  )
  /** The panes Codebook closed itself ({@link disposePane}); the learner closed every other one, and {@link StudyWorkspace.layoutBeforeOpen} goes with an Application pane they closed beside a closed reader. */
  readonly panesDisposedHere = new WeakSet<vscode.WebviewPanel>()

  /**
   * Describes the active text editor for a refusal report: its file name (sanitized) and column, or none; called by {@link StudyWorkspace.watchLearnerViewDuringApplicationMove} and {@link refusePlacement}.
   * @param editor - The active text editor, if any.
   * @returns The view, or `undefined` for none; {@link describePlacementRefusal} words it and cuts a long name.
   * @example this.describeActiveEditor(vscode.window.activeTextEditor) // => { name: 'cards.tsx', viewColumn: 2 }
   */
  describeActiveEditor(
    editor: vscode.TextEditor | undefined,
  ): RefusalEditorView {
    if (!editor) return undefined
    const name = editor.document.uri.path.split('/').at(-1) ?? ''
    return {
      name: sanitizeCause(name, this.host.privateRoots()),
      viewColumn: editor.viewColumn,
    }
  }

  /**
   * Notes the moment and the editor groups a placement guard starts waiting at, so {@link refusePlacement} can say what changed; called by each of the placement guards when it is armed.
   * The groups are kept raw and cheap (labels are not sanitized here): a guard is armed far more often than it refuses, and {@link refusePlacement} sanitizes the snapshot only when it reports.
   * @param guard - The guard's name, as the report names it.
   * @param callSite - The caller's short name, when the guard has several callers ({@link StudyWorkspace.retainPresentationPlacement}).
   * @returns The arm time, the groups then and the tab that had the focus, with raw labels and bounded.
   * @example const armed = this.armPlacementReport('retainPresentationPlacement', 'open/assertPlacement')
   */
  armPlacementReport(
    guard: string,
    callSite?: string,
  ): {
    guard: string
    callSite?: string
    armedAtMs: number
    before: RefusalGroupView[]
    reportsFocus: true
    focusedTab: RefusalTabView | undefined
  } {
    return {
      guard,
      ...(callSite === undefined ? {} : { callSite }),
      armedAtMs: performance.now(),
      before: this.refusalGroupViews(),
      reportsFocus: true,
      focusedTab: this.refusalTabView(
        vscode.window.tabGroups.activeTabGroup.activeTab,
      ),
    }
  }

  /**
   * Describes one tab as a refusal report keeps it: the raw label, the input kind and the preview and pinned flags; called by {@link refusalGroupViews} and {@link armPlacementReport}.
   * @param tab - The tab, or `undefined` for a group that shows none.
   * @returns The view, or `undefined`; the label still needs {@link sanitizeRefusalGroups}'s treatment before it is shown.
   * @example this.refusalTabView(group.activeTab) // => { label: 'auth.ts', kind: 'text', isPreview: false, isPinned: false }
   */
  private refusalTabView(tab: vscode.Tab): RefusalTabView
  private refusalTabView(
    tab: vscode.Tab | undefined,
  ): RefusalTabView | undefined
  private refusalTabView(
    tab: vscode.Tab | undefined,
  ): RefusalTabView | undefined {
    if (!tab) return undefined
    return {
      label: tab.label,
      kind:
        tab.input instanceof vscode.TabInputText
          ? 'text'
          : tab.input instanceof vscode.TabInputWebview
            ? `webview ${tab.input.viewType}`
            : tab.input instanceof vscode.TabInputTextDiff
              ? 'diff'
              : 'other',
      isPreview: tab.isPreview,
      isPinned: tab.isPinned,
    }
  }

  /**
   * Describes the editor groups as a refusal report keeps them: column, active flag and each tab's raw label (bounded in count) and input kind; called by {@link armPlacementReport} and {@link refusePlacement}.
   * @returns One view per group; the labels still need {@link sanitizeRefusalGroups} before they are shown.
   * @example this.refusalGroupViews() // => [{ viewColumn: 1, isActive: true, tabs: [{ label: 'auth.ts', kind: 'text' }] }]
   */
  refusalGroupViews(): RefusalGroupView[] {
    const active = vscode.window.tabGroups.activeTabGroup
    return vscode.window.tabGroups.all.map((group) => {
      const activeTab = this.refusalTabView(group.activeTab)
      return {
        viewColumn: group.viewColumn,
        isActive: group === active,
        tabs: group.tabs.slice(0, REFUSAL_REPORT_GROUP_TABS).map((tab) => {
          const { label, kind } = this.refusalTabView(tab)
          return { label, kind }
        }),
        ...(activeTab ? { activeTab } : {}),
      }
    })
  }

  /**
   * Sanitizes the tab labels of a refusal snapshot (home, storage and repository paths and control characters removed) for the Output entry; called by {@link refusePlacement} for the groups before and after, and by nothing else, so a guard that does not refuse sanitizes nothing.
   * @param groups - Groups from {@link refusalGroupViews}.
   * @returns The same groups with sanitized labels.
   * @example this.sanitizeRefusalGroups(this.refusalGroupViews())
   */
  sanitizeRefusalGroups(
    groups: readonly RefusalGroupView[],
  ): RefusalGroupView[] {
    const roots = this.host.privateRoots()
    return groups.map((group) => ({
      ...group,
      tabs: group.tabs.map((tab) => ({
        ...tab,
        label: sanitizeCause(tab.label, roots),
      })),
      ...(group.activeTab
        ? {
            activeTab: {
              ...group.activeTab,
              label: sanitizeCause(group.activeTab.label, roots),
            },
          }
        : {}),
    }))
  }

  /**
   * Sanitizes one tab of a refusal report like {@link sanitizeRefusalGroups} does its groups'; called by {@link refusePlacement} for the focused tab and the active tab.
   * @param tab - The tab view, or `undefined`.
   * @returns The same view with a sanitized label.
   * @example this.sanitizeRefusalTab(armed.focusedTab)
   */
  private sanitizeRefusalTab(
    tab: RefusalTabView | undefined,
  ): RefusalTabView | undefined {
    return tab
      ? { ...tab, label: sanitizeCause(tab.label, this.host.privateRoots()) }
      : undefined
  }

  /**
   * Sanitizes the free text of timed notes (tab labels in a tab operation, for one) before a refusal report shows them; called by {@link refusePlacement}.
   * @param notes - Notes from {@link StudyWorkspace.placementEvents} or {@link placementEffects}.
   * @returns The same notes with sanitized texts.
   * @example this.sanitizeRefusalNotes(this.host.placementEvents.since(armedAtMs))
   */
  sanitizeRefusalNotes(notes: readonly RefusalEvent[]): RefusalEvent[] {
    const roots = this.host.privateRoots()
    return notes.map((note) => ({
      ...note,
      what: sanitizeCause(note.what, roots),
    }))
  }

  /**
   * Writes one Output › Codebook entry that names the refusing guard and what it saw, and returns the refusal the guard throws; called by the placement guards in place of their bare error (F382).
   * The sentence the learner reads is unchanged; the entry carries the guard's call site and failed checks when it names them, the groups before and after with each group's front tab, the focused tab at arming against the active tab now, the editor's events since the guard was armed (group changes, tab operations, pane view-state changes, the active text editor) and the native effects Codebook itself issued since then (N55-F4, Cycle 0056 task 17).
   * @param armed - What {@link armPlacementReport} noted.
   * @param failedChecks - The comparisons that failed, when the guard keeps them apart.
   * @param editorAtArming - The active text editor at arming, wrapped ({@link describeActiveEditor}); the entry then also names the one at the refusal.
   * @returns A {@link PlacementRefusalError} with the refusal sentence; the presentation boundary words it with `PLACEMENT_REFUSED_RECOVERY`.
   * @example throw this.refusePlacement(armed, ['focus group'])
   */
  refusePlacement(
    armed: {
      guard: string
      callSite?: string
      armedAtMs: number
      before: RefusalGroupView[]
      /** `true` for an arm that noted the focused tab ({@link armPlacementReport}); the report then lists the focus at arming and at refusal. */
      reportsFocus?: true
      focusedTab?: RefusalTabView | undefined
    },
    failedChecks?: readonly string[],
    editorAtArming?: { view: RefusalEditorView },
  ): Error {
    this.writePlacementRefusal(armed, failedChecks, editorAtArming)
    // A marked error, so the presentation boundary words it with the recovery that names real controls.
    return new PlacementRefusalError(
      'Native pane, group or focus changed while presentation waited; the learner arrangement was preserved.',
    )
  }

  /**
   * Writes the Output › Codebook entry of a refused placement guard (`presentation:placement-refused`); called by {@link refusePlacement} and by guards that keep their own refusal sentence ({@link StudyWorkspace.assertRetirementInput}).
   * @param armed - What {@link armPlacementReport} noted.
   * @param failedChecks - The comparisons that failed, when the guard keeps them apart.
   * @param editorAtArming - The active text editor at arming, wrapped ({@link describeActiveEditor}), when the guard notes it.
   * @example this.writePlacementRefusal(armed, ['learner input'])
   */
  writePlacementRefusal(
    armed: Parameters<PlacementReport['refusePlacement']>[0],
    failedChecks?: readonly string[],
    editorAtArming?: { view: RefusalEditorView },
  ): void {
    const nowMs = performance.now()
    const cause = describePlacementRefusal({
      guard: armed.guard,
      ...(armed.callSite === undefined ? {} : { callSite: armed.callSite }),
      ...(failedChecks === undefined ? {} : { failedChecks }),
      armedAtMs: armed.armedAtMs,
      nowMs,
      before: this.sanitizeRefusalGroups(armed.before),
      after: this.sanitizeRefusalGroups(this.refusalGroupViews()),
      ...(armed.reportsFocus
        ? {
            focus: {
              atArming: this.sanitizeRefusalTab(armed.focusedTab),
              atRefusal: this.sanitizeRefusalTab(
                this.refusalTabView(
                  vscode.window.tabGroups.activeTabGroup.activeTab,
                ),
              ),
            },
          }
        : {}),
      ...(editorAtArming === undefined
        ? {}
        : {
            editors: {
              atArming: editorAtArming.view,
              atRefusal: this.describeActiveEditor(
                vscode.window.activeTextEditor,
              ),
            },
          }),
      events: this.sanitizeRefusalNotes(
        this.host.placementEvents.since(armed.armedAtMs),
      ),
      effects: this.sanitizeRefusalNotes(
        this.placementEffects.since(armed.armedAtMs),
      ),
    })
    this.host.diagnostics?.log({
      surface: 'presentation:placement-refused',
      cause,
    })
  }

  /**
   * Notes one tab-group change for the refusal report, as columns opened, closed and changed; called by the group listener {@link StudyWorkspace.installReaders} registers.
   * @param event - The editor's change.
   * @example this.notePlacementGroupEvent(event) // records 'groups closed [2]'
   */
  notePlacementGroupEvent(event: vscode.TabGroupChangeEvent): void {
    const columns = (groups: readonly vscode.TabGroup[]): string =>
      `[${groups.map((group) => group.viewColumn).join(',')}]`
    const nowMs = performance.now()
    this.host.placementEvents.record(
      nowMs,
      `groups opened ${columns(event.opened)} closed ${columns(event.closed)} changed ${columns(event.changed)}`,
    )
    this.host.armedSourceShowEcho?.observe(nowMs)
  }

  /**
   * Notes one tab operation for the refusal report, as the labels of the tabs opened, closed and changed; called by the tab listener {@link StudyWorkspace.installReaders} registers.
   * The labels are raw here and sanitized only when a refusal reports them ({@link sanitizeRefusalNotes}).
   * @param event - The editor's change.
   * @example this.notePlacementTabEvent(event) // records 'tabs opened [] closed ["data.ts"] changed []'
   */
  notePlacementTabEvent(event: vscode.TabChangeEvent): void {
    const labels = (tabs: readonly vscode.Tab[]): string =>
      `[${tabs
        .slice(0, REFUSAL_REPORT_GROUP_TABS)
        .map((tab) => `"${tab.label}"`)
        .join(',')}]`
    const nowMs = performance.now()
    this.host.placementEvents.record(
      nowMs,
      `tabs opened ${labels(event.opened)} closed ${labels(event.closed)} changed ${labels(event.changed)}`,
    )
    // A click on a tab of another group can arrive as a tab event before its group event.
    this.host.armedSourceShowEcho?.observe(nowMs)
  }

  /**
   * Notes one native effect Codebook itself issues (a reveal, a disposal, an editor command, a shown document), so a refusal's report lists what this host did while its guard waited and a native take can tell an editor report that answers it from a learner's change; called by {@link executeEditorCommand}, {@link showTextDocumentNoted}, {@link revealPane} and {@link disposePane}.
   * The effect counts for the placement guards' window of Codebook's own effects until the caller gives the editor's answer ({@link StudyWorkspace.ownEffectAnswers}, Issue 398 Task 21).
   * @param what - The effect in words, with its column and `preserveFocus` where it has them.
   * @returns The effect's answer, which the caller calls with the time the editor answered it.
   * @example const answer = this.noteNativeEffect('reveal Application column 1 preserveFocus true')
   */
  private noteNativeEffect(what: string): (answeredAtMs: number) => void {
    const issuedAtMs = performance.now()
    this.placementEffects.record(issuedAtMs, what)
    return this.host.ownEffectAnswers.issue(issuedAtMs)
  }

  /**
   * Gives the answer of every reveal of a pane with the focus that waits for the pane to report itself active; called by {@link StudyWorkspace.notePlacementViewState} at a report of the pane as active and at one of a pane it can no longer read, and by the dispose listeners of {@link StudyWorkspace.bindApplicationPanel} and {@link StudyWorkspace.bindContextPanel}, since a disposed pane reports nothing more.
   * @param panel - The pane that reported itself active, or that the editor disposed.
   * @example this.answerPaneFocus(panel) // answers the reveal of the Study pane with the focus issued before
   */
  answerPaneFocus(panel: vscode.WebviewPanel): void {
    const waiting = this.paneFocusAnswers.get(panel)
    if (!waiting) return
    this.paneFocusAnswers.delete(panel)
    const answeredAtMs = performance.now()
    for (const { answer } of waiting) answer(answeredAtMs)
  }

  /**
   * Reads whether an owned pane is the editor's active one for a placement guard ({@link StudyWorkspace.retainPresentationPlacement}): the pane's own flag, except while the editor has sent no report of a new pane ({@link StudyWorkspace.panesAwaitingFirstReport}) and the tab model already holds its tab. Until that report the extension host names the new pane active whatever group has the keyboard, so the tab model answers then: the pane is active when its tab is the one the active group shows (Issue 398 Task 15: VS Code 1.148.0 and Cursor 3.32.24 reported the Application an entry had just created inactive 1–8 ms after the grid read's guard armed, which then refused).
   * @param panel - The pane, or `undefined` while there is none.
   * @param kind - The pane's view type, which its tab in the tab model carries.
   * @returns `undefined` without a pane; the tab model's answer while a new pane's tab stands in a group before the editor's first report of it; the pane's flag otherwise.
   * @example this.paneActivityForPlacement(this.app, 'codebook.scopedBrowser') // => false for a new Application in column 1 while the source in column 2 has the keyboard, before the editor's first report
   */
  paneActivityForPlacement(
    panel: vscode.WebviewPanel | undefined,
    kind: (typeof STUDY_PANE_KINDS)[number],
  ): boolean | undefined {
    // A pane the editor reported, or one it has not named active, reads as it reports itself.
    if (!panel?.active || !this.host.panesAwaitingFirstReport.has(panel))
      return panel?.active
    const isPaneTab = (tab: vscode.Tab | undefined): boolean =>
      Boolean(
        tab &&
        this.host.isCodebookPaneInput(tab.input, kind) &&
        this.host.isOwnPaneOrSourceTab(tab),
      )
    // A pane whose tab the editor has not registered yet has no front tab to read; it keeps its flag.
    if (
      !vscode.window.tabGroups.all.some((group) => group.tabs.some(isPaneTab))
    )
      return true
    return isPaneTab(vscode.window.tabGroups.activeTabGroup.activeTab)
  }

  /**
   * Runs an editor command and notes it as one of Codebook's own effects, answered when the command settles; every command this class sends goes through here, instead of `vscode.commands.executeCommand`. The layout read and `setContext` are run the same way but are not noted as effects, because they change nothing ({@link UNNOTED_EDITOR_COMMANDS}).
   * @param command - The command id.
   * @param rest - Its arguments.
   * @returns What the editor's command returns; a rejection, with nothing sent, for a command that would take the keyboard for a chat's open the learner has not allowed yet ({@link refusalOfKeyboardMove}).
   * @example await this.executeEditorCommand('workbench.action.focusFirstEditorGroup')
   */
  executeEditorCommand<Result = unknown>(
    command: string,
    ...rest: unknown[]
  ): Thenable<Result> {
    const refusal = movesKeyboard(command, rest[0])
      ? refusalOfKeyboardMove()
      : undefined
    if (refusal) return Promise.reject(refusal)
    if (UNNOTED_EDITOR_COMMANDS.has(command))
      return vscode.commands.executeCommand<Result>(command, ...rest)
    const answer = this.noteNativeEffect(`command ${command}`)
    const result = vscode.commands.executeCommand<Result>(command, ...rest)
    answerWhenSettled(result, answer)
    return result
  }

  /**
   * Shows a document in the editor and notes it as one of Codebook's own effects, with its column and `preserveFocus`; every `showTextDocument` this class sends goes through here.
   * @param target - The document or its uri.
   * @param options - Where and how to show it.
   * @returns The editor the document is shown in; a rejection, with nothing shown, for a show with the keyboard that {@link refusalOfKeyboardMove} refuses.
   * @example await this.showTextDocumentNoted(document, { viewColumn: 2, preserveFocus: true })
   */
  showTextDocumentNoted(
    target: vscode.TextDocument | vscode.Uri,
    options?: vscode.TextDocumentShowOptions,
  ): Thenable<vscode.TextEditor> {
    const refusal = options?.preserveFocus ? undefined : refusalOfKeyboardMove()
    if (refusal) return Promise.reject(refusal)
    const answer = this.noteNativeEffect(
      `showTextDocument column ${options?.viewColumn ?? 'active'} preserveFocus ${options?.preserveFocus ?? false}`,
    )
    this.documentsShownByCodebook.push({
      atMs: performance.now(),
      uri: ('uri' in target ? target.uri : target).toString(),
    })
    if (this.documentsShownByCodebook.length > SHOWN_DOCUMENTS_KEPT)
      this.documentsShownByCodebook.shift()
    // The editor's API takes a document or its uri in one call; its typings declare them as two overloads, which a union does not match.
    const shown = vscode.window.showTextDocument(
      target as vscode.TextDocument,
      options,
    )
    answerWhenSettled(shown, answer)
    return shown
  }

  /**
   * Reveals an owned pane and notes it as one of Codebook's own effects, with its column and `preserveFocus`. A reveal that gives the focus to a pane reading inactive is answered by the pane's report of itself as active ({@link answerPaneFocus}), which a busy editor may send late and after a report of the pane as only visible; any other reveal is answered at once, since the editor may send no report of it (a pane that has the focus already reports no change).
   * @param panel - The pane; `undefined` reveals nothing, as the optional call it replaces did.
   * @param column - The column to reveal it in; `undefined` keeps the pane's own.
   * @param preserveFocus - Whether the reveal leaves the keyboard where it is.
   * @throws What {@link assertKeyboardMayMove} throws for a reveal with the keyboard.
   * @example this.revealPane(this.app, 1, true)
   */
  revealPane(
    panel: vscode.WebviewPanel | undefined,
    column: vscode.ViewColumn | undefined,
    preserveFocus: boolean,
  ): void {
    if (!panel) return
    if (!preserveFocus) assertKeyboardMayMove()
    const answer = this.noteNativeEffect(
      `reveal ${describePaneIdentity(panel)} to column ${column ?? 'own'} preserveFocus ${preserveFocus}`,
    )
    // Only a reveal that makes an inactive pane active is sure to be reported; it is registered first, since a report can come within the reveal.
    if (preserveFocus || panel.active) answer(performance.now())
    else {
      const issuedAtMs = performance.now()
      this.paneFocusAnswers.set(panel, [
        // An earlier reveal's answer past its wait answers nothing any more ({@link OwnEffectAnswers.issue}), so it is dropped, and reveals the pane never reports do not pile up for its lifetime.
        ...(this.paneFocusAnswers.get(panel) ?? []).filter(
          (waiting) =>
            issuedAtMs - waiting.issuedAtMs <= OWN_EFFECT_ANSWER_WAIT_MS,
        ),
        { issuedAtMs, answer },
      ])
    }
    panel.reveal(column, preserveFocus)
  }

  /**
   * Disposes an owned pane and notes it as one of Codebook's own effects, answered at once, with the pane's type and column ({@link describePaneIdentity}).
   * @param panel - The pane; `undefined` disposes nothing.
   * @example this.disposePane(this.contextPanel)
   */
  disposePane(panel: vscode.WebviewPanel | undefined): void {
    if (!panel) return
    this.noteNativeEffect(`dispose ${describePaneIdentity(panel)}`)(
      performance.now(),
    )
    this.panesDisposedHere.add(panel)
    panel.dispose()
  }

  /**
   * Says whether two tabs carry the same label and the same dirty, preview and pinned flags: what a tab without a known input is described by; asked by {@link PresentationGuards.retainsEditorTabs} when it counts the equal tabs that precede one.
   * @param candidate - A tab of the same group.
   * @param tab - The tab that is being named.
   * @returns `true` when the label and the three flags are equal.
   * @example this.hasSameTabState(secondChatTab, firstChatTab) // => true for two chat tabs labelled alike
   */
  hasSameTabState(candidate: vscode.Tab, tab: vscode.Tab): boolean {
    return (
      candidate.label === tab.label &&
      candidate.isDirty === tab.isDirty &&
      candidate.isPreview === tab.isPreview &&
      candidate.isPinned === tab.isPinned
    )
  }

  /**
   * Confirms a named native tab across wrapper refreshes for {@link PreparationKeyboard.retainPreparationPrimaryInput}'s source acknowledgement.
   * @param before - The tab the host named before borrowing primary-source input.
   * @param after - The tab the host still names after the source reports focus.
   * @returns Whether both tabs exist and keep their label, flags and exact serialized native input.
   * @example this.hasSameNativeTab(namedTab, current.activeTab)
   */
  hasSameNativeTab(
    before: vscode.Tab | undefined,
    after: vscode.Tab | undefined,
  ): boolean {
    return Boolean(
      before &&
      after &&
      this.hasSameTabState(before, after) &&
      JSON.stringify(before.input) === JSON.stringify(after.input),
    )
  }

  /** Checks stable group identity and grid position before {@link StudyWorkspace.arrange} changes an owned layout. @example this.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all) */
  sameEditorGroups(
    previous: NonNullable<StudyWorkspace['layoutReceipt']>['groups'],
    current: readonly vscode.TabGroup[],
  ): boolean {
    return (
      previous.length === current.length &&
      previous.every(({ group, column }) => {
        const identity = this.host.editorGroupIdentities.get(group)
        return (
          identity !== undefined &&
          current.some(
            (candidate) =>
              this.host.editorGroupIdentities.get(candidate) === identity &&
              candidate.viewColumn === column,
          )
        )
      })
    )
  }
}
