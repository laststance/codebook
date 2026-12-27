import * as vscode from 'vscode'

import {
  CLOSE_GROUP_SETTLE_MS,
  PRESENTATION_READY_TIMEOUT_MS,
  REPOSITORY_SOURCE_SCHEME,
  RUN_CLOSED_PANE_KEYBOARD_MESSAGE,
  STUDY_CLOSE_KEYBOARD_MESSAGE,
  replayTabsKeptMessage,
} from '../constants'
import { KEYBOARD_OWNER_ANSWER_TIMEOUT_MS } from '../runtimeSupport/constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyWorkspace } from '../studyWorkspace'
import { editorLayoutGroupCount } from '../utils/editorLayoutGroupCount'
import { emptyGroupsGoneSince } from '../utils/emptyGroupsGoneSince'
import { isProportionalEditorLayout } from '../utils/isProportionalEditorLayout'
import { readWebviewFocus } from '../utils/readWebviewFocus'
import { sanitizeCause } from '../utils/sanitizeCause'
import { showPlainNotice } from '../utils/showPlainNotice'
import { withoutEditorLayoutLeaves } from '../utils/withoutEditorLayoutLeaves'

import type { ForeignTabFocusReturn } from './presentationGuards'
import { tellKeyboardNoticeOnce } from './support'
import type { WorkspaceClosingHost } from './workspaceClosingHost'

/**
 * Decides what a close leaves behind: which tabs and groups are the reader's own and go, which layout the learner gets back, and who has the keyboard afterwards; the same for the pane a run leaves when no Study workspace is open.
 *
 * {@link StudyWorkspace.closePanes} and {@link StudyWorkspace.finishClose} ask it step by step; an Open notes here what the close has to give back.
 *
 * @example
 * private readonly workspaceClosing = new WorkspaceClosing(createWorkspaceClosingHost(this))
 */
export class WorkspaceClosing {
  constructor(private readonly host: WorkspaceClosingHost) {}

  /**
   * Tells the learner which tabs of a replay the editor kept when a run started; called by {@link StudyWorkspace.closePanes} for that run.
   * Why the run goes on: a reader that stopped in the middle of its Close went on showing the replay beside the live run, and a refused run would cost the learner their question for a tab they can close with one click.
   * @param error - What the refused close threw, for Output › Codebook.
   * @example this.tellTabsKeptAtRunStart(error)
   */
  tellTabsKeptAtRunStart(error: unknown): void {
    const kept = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => this.host.ownsCapturedSourceTab(tab))
      .map((tab) => `"${tab.label}"`)
    this.host.diagnostics?.log({
      surface: 'layout:replay-tab-kept',
      cause: sanitizeCause(error, this.host.privateRoots()),
    })
    // A pane of Codebook's own is disposed right after, so only a recorded source can stay.
    if (kept.length)
      void showPlainNotice(
        vscode.window,
        'warning',
        replayTabsKeptMessage(kept),
      )
  }

  /**
   * Closes current reader-owned tabs by native group before panel disposal; called by {@link StudyWorkspace.closePanes} to preserve actual learner input when the editor grid contracts.
   * A nonempty learner group preserves focus; an ending owned group in a focused window uses the host's actual editor-part DOM guard to restore editor keyboard without taking terminal/sidebar-chat input.
   * @returns Once no current owned tab remains, rereading groups and ownership after each native answer.
   * @throws When the editor refuses a captured source or pane close, or rebuilt same-kind panes are indistinguishable; remaining panels stay intact.
   * @example await this.closeOwnedEditorTabs()
   */
  async closeOwnedEditorTabs(): Promise<void> {
    // A prior close can remove/reorder groups or rebuild every tab object; dispatch only from the current native model.
    while (true) {
      const group = vscode.window.tabGroups.all.find((candidate) =>
        candidate.tabs.some((tab) => this.ownsClosingTab(candidate, tab)),
      )
      if (!group) return
      const tabs = group.tabs.filter((tab) => this.ownsClosingTab(group, tab))
      this.assertUnambiguousClosingTabs(tabs)
      // Resample window focus beside every dispatch: a learner tab or an inactive window suppresses native group-restoration focus.
      const preserveFocus = this.preservesFocusAtGroupClose(group, tabs)
      if (!(await vscode.window.tabGroups.close(tabs, preserveFocus)))
        throw new Error('Some Study workspace readers could not close.')
    }
  }

  /**
   * Chooses the native focus flag synchronously beside {@link closeOwnedEditorTabs}'s dispatch, keeping its current group/window checks without an await boundary.
   * @param group - The freshly selected native group.
   * @param tabs - Its current owned set; any tab outside this set belongs to the learner.
   * @returns Whether remaining learner tabs or an unfocused window suppress native restoration.
   * @example this.preservesFocusAtGroupClose(group, tabs)
   */
  private preservesFocusAtGroupClose(
    group: vscode.TabGroup,
    tabs: readonly vscode.Tab[],
  ): boolean {
    return group.tabs.length !== tabs.length || !vscode.window.state.focused
  }

  /**
   * Limits {@link closeOwnedEditorTabs} to captured source, a current panel's native group, and a Repository Wiki copy in a group Codebook created for this Study ({@link isWikiCopyInCreatedGroup}), so rebuilt inherited tabs cannot become owned by their view type alone; {@link emptiesEditorGroupAtClose} predicts the groups that close empties by the same rule.
   * @param group - The current native group of the tab, reread after every awaited close.
   * @param tab - A current native tab, never a saved wrapper.
   * @returns Whether this reader owns the source, holds the pane in the tab's current column, or the tab is a Wiki copy in one of its created groups.
   * @example this.ownsClosingTab(group, tab) // => false for an inherited Study tab beside this reader's Study in another group
   */
  private ownsClosingTab(group: vscode.TabGroup, tab: vscode.Tab): boolean {
    return (
      (this.host.isOwnPaneOrSourceTab(tab) &&
        (this.host.ownsCapturedSourceTab(tab) ||
          this.closingPanelOf(tab)?.viewColumn === group.viewColumn)) ||
      this.isWikiCopyInCreatedGroup(group, tab)
    )
  }

  /**
   * Tells whether a tab is an unpinned copy of a cited source the Repository Wiki of this workspace showed (`codebook-repository-source`) standing in a group Codebook created for this Study: the Application's own group, the Study Context's, or the captured source's ({@link retireEmptyCreatedGroups} names the same groups); asked by {@link ownsClosingTab}, so Close retires such a copy with the Study's own tabs and the group goes with them (Cycle 0046 row 682).
   * The Wiki shows a citation into the first column, which is the Application's own group while the Study stands there (VS Code c59-vs-444 and c59-vs-567), and a created Source group can hold one too (Cursor c59-5-cu-cold); without this a group Codebook created stayed after Close with the copy alone, still locked, and Close Repository Wiki keeps a copy that is its group's only tab. A pinned copy is the learner's and keeps its group.
   * @param group - The tab's current native group.
   * @param tab - A current native tab.
   * @returns `true` for such a copy in such a group; `false` in a learner's group, also beside a parked Application, and before the library exists.
   * @example this.isWikiCopyInCreatedGroup(applicationGroup, citedCopyTab) // => true while the Study's Application stands in its own group
   */
  private isWikiCopyInCreatedGroup(
    group: vscode.TabGroup,
    tab: vscode.Tab,
  ): boolean {
    const identity = this.host.editorGroupIdentities.get(group)
    return (
      identity !== undefined &&
      !tab.isPinned &&
      tab.input instanceof vscode.TabInputText &&
      tab.input.uri.scheme === REPOSITORY_SOURCE_SCHEME &&
      tab.input.uri.authority === this.host.library?.workspaceKey &&
      this.createdGroupIdentities().has(identity)
    )
  }

  /**
   * Names the groups Codebook created for this Study and may retire: the Application's group while it is its own (a parked Application stands in a learner's group), its allocation still to retire, the groups its record names, the Study Context's created group and the captured source's; read by {@link isWikiCopyInCreatedGroup}.
   * @returns The identities of those groups; empty while none stands.
   * @example this.createdGroupIdentities().has(this.host.editorGroupIdentities.get(group)!) // => true for the Application's own group
   */
  private createdGroupIdentities(): ReadonlySet<symbol> {
    const owned = this.host.applicationGroup
    const identities = [
      owned?.parked ? undefined : owned?.identity,
      owned?.retiringIdentity,
      ...this.host.recordedStudyGroups,
      this.host.readerCreatedContextGroup,
      this.host.sourceDerivedGroup?.identity,
    ]
    return new Set(
      identities.filter(
        (identity): identity is symbol => identity !== undefined,
      ),
    )
  }

  /**
   * Finds the panel receipt for an already ownership-filtered pane tab; {@link ownsClosingTab} compares its column with the current native group.
   * @param tab - A pane input admitted by {@link StudyWorkspace.isOwnPaneOrSourceTab}.
   * @returns The current Application or Study panel, or undefined after native disposal.
   * @example this.closingPanelOf(applicationTab) // => this.host.app
   */
  private closingPanelOf(tab: vscode.Tab): vscode.WebviewPanel | undefined {
    return this.host.isCodebookPaneInput(tab.input, 'codebook.scopedBrowser')
      ? this.host.app
      : this.host.contextPanel
  }

  /**
   * Refuses indistinguishable same-kind pane wrappers before {@link closeOwnedEditorTabs} can delete another host's pane.
   * @param tabs - Only the current candidate owned set for one group; captured source tabs can occur more than once.
   * @throws When multiple pane tabs fit the same live panel receipt; every candidate of that group stays open.
   * @example this.assertUnambiguousClosingTabs(tabs)
   */
  private assertUnambiguousClosingTabs(tabs: readonly vscode.Tab[]): void {
    // Native restored inputs can prefix the view type; compare the same normalized kinds ownership already accepts.
    const kinds = tabs.flatMap((tab) => {
      if (this.host.isCodebookPaneInput(tab.input, 'codebook.scopedBrowser'))
        return ['application']
      if (this.host.isCodebookPaneInput(tab.input, 'codebook.studyContext'))
        return ['context']
      return []
    })
    if (new Set(kinds).size !== kinds.length)
      throw new Error(
        'Codebook cannot distinguish its current pane tab from another pane of the same kind. The remaining panes were left open. Keep the pane you need, close the duplicate Codebook pane tab, then try Close Study Workspace again.',
      )
  }

  /**
   * Says whether every tab group the editor names is a group of the main editor, in a window that has the focus; asked by {@link StudyWorkspace.finishClose}, before it closes anything, when the editor names neither a text editor nor a Study pane as active.
   * With one editor part the keyboard is then in the tab in front of the active group (the editor's Settings, an image, another extension's page), in the terminal or in a view, as it is beside a learner's own file, and Close settles it the same way. With another editor part (Cursor's Agent chat as a tab) that state reads the same as the chat holding the keyboard while the editor goes on naming a main group, and Close leaves it alone.
   * @returns `true` when the window is focused and the editor's layout counts exactly the groups its tab model names; `false` when the tab model names more (a group of another editor part), when the layout cannot be read, in a window without the focus, where nothing is settled anyway, and for a reader that closes with its extension host ({@link StudyWorkspace.dispose}), which asks the editor nothing more.
   * @example
   * ```ts
   * await this.namesOnlyMainEditorGroups() // => true in VS Code with a Settings page in front, false beside Cursor's chat tab
   * ```
   */
  async namesOnlyMainEditorGroups(): Promise<boolean> {
    if (this.host.disposed || !vscode.window.state.focused) return false
    const layout = await this.host
      .executeEditorCommand<unknown>('vscode.getEditorLayout')
      .then(undefined, () => undefined)
    return editorLayoutGroupCount(layout) === vscode.window.tabGroups.all.length
  }

  /**
   * Says whether {@link StudyWorkspace.closePanes} closes anything of the reader's in the editor area; asked by {@link StudyWorkspace.closePanes} before it disposes the panes, to know whether the editor will rebuild its grid.
   * @param closedSourceTabs - How many captured source tabs this close is about to close; pane fields may clear during their native close.
   * @returns `true` when a captured source tab was closed or a pane is still open to be closed; `false` for a reader that had nothing open.
   * @example this.closesPaneOrSource(tabs.length) // => false for a Close made while the Study workspace is not open
   */
  closesPaneOrSource(closedSourceTabs: number): boolean {
    return (
      closedSourceTabs > 0 || Boolean(this.host.contextPanel ?? this.host.app)
    )
  }

  /**
   * Says whether {@link StudyWorkspace.closePanes} gives the active editor group the keyboard at its end and tells the learner where it is; asked by {@link StudyWorkspace.closePanes} once the panes are disposed.
   * A close that showed a side bar a Read hid always does, also while the reader is being disposed and in a window without the focus: the editor's command that shows a bar gave that bar the keyboard, so the keyboard has moved already, and the panes that close afterwards would leave it on no element. Any other close does in a focused window when closing the panes can leave the keyboard nowhere and the close is one that settles it ({@link settlesKeyboardAtThisClose}). A window without the focus is otherwise left alone.
   * @param leavesKeyboardNowhere - Whether closing the panes can leave the keyboard on no element, at a close that settles it.
   * @param movedKeyboardToSideBar - Whether this close showed a side bar a Read hid and did not give the keyboard back to the chat ({@link StudyWorkspace.endEnlargementAtClose}).
   * @returns `true` when a side bar took the keyboard, and in a focused window when the keyboard could be left nowhere; `false` otherwise.
   * @example this.movesKeyboardAfterClose(true, false) // => false in a window without the focus
   */
  movesKeyboardAfterClose(
    leavesKeyboardNowhere: boolean,
    movedKeyboardToSideBar: boolean,
  ): boolean {
    if (movedKeyboardToSideBar) return true
    return vscode.window.state.focused && leavesKeyboardNowhere
  }

  /**
   * Says whether this close is one that gives the keyboard an element again after it closed the panes; asked by {@link StudyWorkspace.closePanes}.
   * A Close the learner asked for is. A reader that closes with its disposal (the extension host ends, or the workspace folders changed) moves no keyboard beside a learner's own file, because no learner asked for that close and the keyboard may be in the terminal or a chat; it does when one of its own panes or its captured source was the active editor, which the disposal takes away: the keyboard would be left on no element.
   * @param closesActiveEditor - Whether one of the reader's panes or its captured source was the active editor when the close began ({@link hasOwnActiveEditor}).
   * @returns `true` for a Close that is no disposal, and for a disposal that closes the active editor; `false` for a disposal beside a learner's own file or a page of the editor.
   * @example this.settlesKeyboardAtThisClose(false) // => false while the reader is being disposed beside the learner's file
   */
  settlesKeyboardAtThisClose(closesActiveEditor: boolean): boolean {
    return !this.host.disposed || closesActiveEditor
  }

  /**
   * Says whether the editor's active editor is one of the reader's own: a Study pane, the Application pane, or the captured source; asked by {@link StudyWorkspace.close} before it closes anything.
   * @returns `true` when one of the two panes is active or the active text editor shows the captured source; `false` for a learner's own file, another tab and none.
   * @example const closesActiveEditor = this.hasOwnActiveEditor()
   */
  hasOwnActiveEditor(): boolean {
    const activeDocument = this.host.activeTextDocumentUri()
    // No active text editor is no captured source, also while no source was ever shown (OCR1-11).
    return (
      this.host.hasActiveStudyPane() ||
      (activeDocument !== undefined &&
        activeDocument === this.host.sourceUri?.toString())
    )
  }

  /**
   * Closes the Application pane a live run leaves behind when no Study workspace shows its history, and gives the keyboard an element again when that pane had it; called by the lease's `released` of {@link StudyWorkspace.presentation} at the run's end, while the reader is closed or has no study to show.
   * A pane that is closed while it has the keyboard leaves the keyboard on the page body: a key the learner presses then goes nowhere until they click (Cursor 3.23.12 at the end of a run of five stops, measured natively on 2026-10-07: the extension host named a text editor as active, the workbench page had no focus). So when the pane was the editor's active editor in the focused window, the active editor group gets the keyboard once the pane's tab and the group it may have left empty are gone, by the rule of a Close ({@link giveActiveGroupKeyboardAfterClose}), and the learner is told once in an editor session with {@link RUN_CLOSED_PANE_KEYBOARD_MESSAGE}.
   * Native active-tab flags do not prove keyboard ownership beside a terminal, view or side-view chat. The current owned document is inspected without focus effects through {@link readWebviewFocus}: an explicit false leaves outside typing alone, while an unavailable receipt keeps the guarded native fallback. A newer lease, reader opening or document is never retired after the inspection wait. A window without the focus is left alone.
   * The editor may refuse to close the group the pane leaves empty, or remove it late: that refusal is reported on the reader's layout line and ends nothing else, so the keyboard is still settled; the group stays this reader's ({@link StudyWorkspace.applicationGroup}), and the next preparation or Close retires it again ({@link StudyWorkspace.releaseApplicationGroup}, Cycle 0046 OCR1-3).
   * @returns Once the pane is disposed and, where it had the keyboard, the focus command was answered.
   * @throws What the keyboard's inspection or settle threw; the caller reports it.
   * @example else void this.closeApplicationPaneOfEndedRun().catch((error) => this.host.report('reader', error))
   */
  async closeApplicationPaneOfEndedRun(): Promise<void> {
    const panel = this.host.app
    if (!panel) return
    // Read before the pane goes: afterwards the editor names whatever tab took its place.
    const wasOpened = this.host.opened,
      readerOpenNumber = this.host.readerOpenNumber,
      documentHtml = panel.webview.html,
      heldKeyboard = await this.keyboardAtEndedApplication(panel)
    // Inspection can outlive a new live lease, reader opening or renderer replacement.
    if (
      !this.mayCloseEndedApplication(
        panel,
        wasOpened,
        readerOpenNumber,
        documentHtml,
      )
    )
      return
    this.host.disposePane(panel)
    // A refused or late group close is told and keeps the keyboard's settle below.
    await this.host
      .releaseApplicationGroup()
      .catch((error: unknown) => this.host.report('layout', error))
    await this.host.giveColumnsOfBeforeRunBack()
    if (heldKeyboard) await this.host.settleKeyboardAfterRunClosedPane()
  }

  /**
   * Resolves ambiguous native-active keyboard ownership without revealing a pane; {@link closeApplicationPaneOfEndedRun} asks before retirement.
   * @returns `false` for a noncandidate or an explicit unfocused document; native fallback when the observation is unavailable.
   * @example await this.keyboardAtEndedApplication(panel) // => false while its side-view chat has the keyboard
   */
  private async keyboardAtEndedApplication(
    panel: vscode.WebviewPanel,
  ): Promise<boolean> {
    if (!this.holdsKeyboardInFocusedWindow(panel)) return false
    const documentFocused = await readWebviewFocus(
      panel,
      KEYBOARD_OWNER_ANSWER_TIMEOUT_MS,
    )
    // A pane disposed during the observation has no keyboard left to settle here.
    return (
      this.host.app === panel &&
      this.holdsKeyboardInFocusedWindow(panel) &&
      documentFocused !== false
    )
  }

  /**
   * Keeps an old run's asynchronous keyboard inspection from retiring a newer Application owner; {@link closeApplicationPaneOfEndedRun} checks it before disposal.
   * @param panel - The original run's Application handle.
   * @param wasOpened - Whether the reader was open before this inspection began.
   * @param readerOpenNumber - The last Open request before inspection; cold entry claims it before awaiting progress.
   * @param documentHtml - The exact document being inspected, before another renderer could replace it.
   * @returns `true` while the same unleased pane and reader state still belong to this ending.
   * @example this.mayCloseEndedApplication(panel, false, request, html) // => false after a new run leases that pane
   */
  private mayCloseEndedApplication(
    panel: vscode.WebviewPanel,
    wasOpened: boolean,
    readerOpenNumber: number,
    documentHtml: string,
  ): boolean {
    return (
      this.isUnleasedReaderAtEnd(wasOpened) &&
      this.isCurrentReaderEntryAtEnd(readerOpenNumber) &&
      this.host.app === panel &&
      panel.webview.html === documentHtml
    )
  }

  /**
   * Protects a presentation or cold Open before its opened flag changes; {@link mayCloseEndedApplication} checks this immediately before retirement.
   * @param readerOpenNumber - The Open request counter captured before the old inspection yielded.
   * @returns `true` when no presentation or cold-entry reservation owns the pane and no newer Open was claimed.
   * @example this.isCurrentReaderEntryAtEnd(request) // => false while a newer select waits for initialization
   */
  private isCurrentReaderEntryAtEnd(readerOpenNumber: number): boolean {
    return (
      this.host.presentationTransition === undefined &&
      !this.host.sourceEntryPending &&
      this.host.readerOpenNumber === readerOpenNumber
    )
  }

  /**
   * Rejects a newer runtime or reader opening after an old ending yielded; {@link mayCloseEndedApplication} checks this ownership half.
   * @returns `true` while no newer lease or reader opening took ownership.
   * @example this.isUnleasedReaderAtEnd(false) // => false after a new live viewport is created
   */
  private isUnleasedReaderAtEnd(wasOpened: boolean): boolean {
    return (
      this.host.viewport === undefined &&
      this.host.leaseId === undefined &&
      this.host.opened === wasOpened
    )
  }

  /**
   * Says whether one of the reader's panes is the editor's active editor in a window that has the focus, which is all the reader can know of a pane that has the keyboard; asked by {@link closeApplicationPaneOfEndedRun} before it disposes the pane.
   * @param panel - The Application pane or the Study pane.
   * @returns `true` when the window is focused and {@link StudyWorkspace.isEditorsActivePane} holds; `false` otherwise.
   * @example const heldKeyboard = this.holdsKeyboardInFocusedWindow(panel)
   */
  private holdsKeyboardInFocusedWindow(panel: vscode.WebviewPanel): boolean {
    return vscode.window.state.focused && this.host.isEditorsActivePane(panel)
  }

  /**
   * Gives the active editor group the keyboard once the Application pane a run's end closed is gone, and tells the learner; the second half of {@link closeApplicationPaneOfEndedRun}, for a pane that had the keyboard.
   * @returns Once the focus command was answered; with nothing run when the window lost focus during the close, a newer run made its pane (it has its own reveal), or the reader is closing (a close settles the keyboard by its own rule).
   * @example if (heldKeyboard) await this.settleKeyboardAfterRunClosedPane()
   */
  async settleKeyboardAfterRunClosedPane(): Promise<void> {
    await this.closedPanesGone('codebook.scopedBrowser')
    // Native tab removal can outlast the learner leaving this window; the earlier focus sample no longer owns its keyboard.
    if (this.host.app || this.host.closing || !vscode.window.state.focused)
      return
    await this.host
      .executeEditorCommand('workbench.action.focusActiveEditorGroup')
      .then(undefined, () => undefined)
    this.tellKeyboardAfterRunClosedPane()
  }

  /**
   * Tells the learner, once in an editor session, that the active editor group has the keyboard after a run's end closed the Application pane; called by {@link settleKeyboardAfterRunClosedPane}.
   * @example this.tellKeyboardAfterRunClosedPane()
   */
  private tellKeyboardAfterRunClosedPane(): void {
    tellKeyboardNoticeOnce('runEnd', RUN_CLOSED_PANE_KEYBOARD_MESSAGE)
  }

  /**
   * Detects a native group change that already ended Read/Enlarge maximization; {@link StudyWorkspace.endEnlargementAtClose} then preserves the learner's new grid.
   * @returns True only when a stable current main grid has a different group count from the remembered expanded layout.
   * @example if (await this.nativeGroupChangeEndedRead()) this.host.groupSizesBeforeExpand = undefined
   */
  async nativeGroupChangeEndedRead(): Promise<boolean> {
    const beforeCount = editorLayoutGroupCount(this.host.groupSizesBeforeExpand)
    if (beforeCount === undefined) return false
    const groups = vscode.window.tabGroups.all.map((group) => ({
      group,
      column: group.viewColumn,
    }))
    // Unchanged native group identities need no extra read; an added main group and a closed foreign group can keep the same total count.
    if (
      this.host.layoutReceipt &&
      this.host.sameEditorGroups(
        this.host.layoutReceipt.groups,
        vscode.window.tabGroups.all,
      )
    )
      return false
    const layout = await this.host.readEditorLayout()
    return (
      this.host.sameEditorGroups(groups, vscode.window.tabGroups.all) &&
      this.host.isMainEditorLayout(layout) &&
      editorLayoutGroupCount(layout) !== beforeCount
    )
  }

  /**
   * Says whether {@link StudyWorkspace.close} finds something of a Read or an Enlarge to end; asked by {@link StudyWorkspace.endEnlargementAtClose} before it runs anything.
   * @returns `true` while a reading is on ({@link StudyWorkspace.maximizedByRead}) and while sizes an Expand of the reader's took are still kept ({@link StudyWorkspace.groupSizesBeforeExpand}): an Enlarge whose maximization is on, or a Read or an Enlarge that a refused Restore left expanded. `false` otherwise.
   * @example if (!this.hasEnlargementToEndAtClose()) return false
   */
  hasEnlargementToEndAtClose(): boolean {
    return (
      this.host.maximizedByRead ||
      this.host.groupSizesBeforeExpand !== undefined
    )
  }

  /**
   * Says whether the editor ends a Read's maximization by itself while {@link StudyWorkspace.close} closes the panes, so that no command has to end it; asked by {@link StudyWorkspace.endEnlargementAtClose}.
   * Both editors leave a maximization when a group is removed from their grid and show the hidden groups again at the sizes they had before it (VS Code 1.140 and Cursor 3.23, the grid's `removeView`: `this.hasMaximizedView()&&this.exitMaximizedView()`), without moving the keyboard. The one command that ends a maximization whatever its state is the editor's Expand, which then gives the active group all the room and leaves every other group at its minimum size: after it the learner's own groups stay that way when the panes are gone (344 and 343 px before the Study workspace, 617 and 70 px after a Read and Close; measured natively on 2026-10-07 in VS Code 1.140.0 for Linux). A Restore runs Expand too, and gets its sizes from the arrangement it applies afterwards, which a Close has not. The editor's toggle would leave the sizes alone, but it maximizes a group when the learner or the editor has ended the Read's maximization already, which the editor does not report.
   * @returns `true` when this close empties an editor group that the editor then removes ({@link emptiesEditorGroupAtClose}) and the side bars are not measured at the end of the Read; `false` when no group will go, so that the maximization would stay, when {@link MaximizedRead.sideBarShowCommands} has to read the editor area, which it reads from a grid that is not maximized, and while sizes are kept for a Read or an Enlarge that began with Expand ({@link StudyWorkspace.giveGroupSizesBackAfterExpand}): what the editor would bring back there are the sizes the Expand left.
   * @example if (!this.editorEndsReadMaximizationAtClose()) await this.expandToEndMaximization()
   */
  editorEndsReadMaximizationAtClose(): boolean {
    // A Read or an Enlarge that began with Expand has sizes to give back, which are applied to a grid that is not maximized.
    if (this.host.groupSizesBeforeExpand !== undefined) return false
    return (
      !this.measuresSideBarsAtEndOfRead() && this.emptiesEditorGroupAtClose()
    )
  }

  /**
   * Says whether the end of the reading has to measure the secondary side bar; asked by {@link editorEndsReadMaximizationAtClose}.
   * @returns `true` for a reading whose maximization hid both bars and whose secondary bar could not be measured at the Read: {@link MaximizedRead.sideBarShowCommands} then reads the editor area, from the columns of a grid that is not maximized; `false` otherwise.
   * @example this.measuresSideBarsAtEndOfRead() // => false after a Read that measured both bars
   */
  private measuresSideBarsAtEndOfRead(): boolean {
    const before = this.host.sideBarsBeforeRead
    return (
      before?.widthWithoutPrimaryPx !== undefined &&
      before.auxiliaryVisible === undefined
    )
  }

  /**
   * Says whether {@link StudyWorkspace.close} leaves an editor group empty that the editor then removes; asked by {@link editorEndsReadMaximizationAtClose} before anything is closed.
   * @returns `true` when the learner has not turned `workbench.editor.closeEmptyGroups` off and a group holds nothing but tabs this close closes ({@link ownsClosingTab}, the rule {@link closeOwnedEditorTabs} closes by): this reader's panes in their own columns, its captured sources, and the Repository Wiki's copies in a group Codebook created; `false` when every such tab shares its group with a tab that stays, when the setting is off (an emptied group then stays), and for a group whose only tabs are panes of an earlier extension host, which this close does not close.
   * @example this.emptiesEditorGroupAtClose() // => true for the three-pane Study workspace, whose Study pane has a group of its own
   */
  private emptiesEditorGroupAtClose(): boolean {
    // The prediction counts a tab by the same rule the close closes it by, so a group the close empties is never read as one that stays (OCR1-12).
    return (
      this.closesEmptyEditorGroups() &&
      vscode.window.tabGroups.all.some(
        (group) =>
          group.tabs.length > 0 &&
          group.tabs.every((tab) => this.ownsClosingTab(group, tab)),
      )
    )
  }

  /**
   * Reads whether the editor removes a group its last tab left; asked by {@link emptiesEditorGroupAtClose} and {@link emptiedGroupsClosed}.
   * @returns `true` unless the learner turned `workbench.editor.closeEmptyGroups` off.
   * @example if (!this.closesEmptyEditorGroups()) return
   */
  closesEmptyEditorGroups(): boolean {
    return (
      vscode.workspace
        .getConfiguration('workbench.editor')
        .get<boolean>('closeEmptyGroups') !== false
    )
  }

  /**
   * Gives the keyboard back to the chat that had it when {@link StudyWorkspace.close} began, after that close showed a side bar a Read hid; the last step of {@link StudyWorkspace.endEnlargementAtClose}.
   * The return is made as at a pause ({@link StudyWorkspace.retainForeignTabFocus}, called with `true`): the reader knows that the bar's command took the keyboard and does not ask the editor where it is, and only a tab that is known to lie outside the main editor gets it, through {@link CURSOR_FOCUS_AGENT_COMMAND}. A tab of the main editor that is no text editor (the editor's Settings) gets nothing back: the editor reads the same for it whether the keyboard was in that page or in a chat beside it.
   * A chat that gets the keyboard back is told once with {@link CHAT_KEYBOARD_RETURNED_MESSAGES}' `close` sentence (row 649): Cursor keeps its chat part the active editor part after a click into the terminal or a side-bar view (Cursor 3.23.12 `workbench.desktop.main.js` 17501:84373, 17501:88693), so the learner may have run Close from the terminal, and the group focus that follows the bars already gives the chat part's group, the active part's active group, the keyboard (17388:4895). VS Code's chat editor tab in a floating window, whose group gets its numbered focus command, is told the same.
   * @param giveKeyboardBackToChat - What {@link StudyWorkspace.retainForeignTabFocus} answered when the close began.
   * @returns `true` when the chat's focus command ran; `false` without a remembered tab, for a tab that is not known to be the chat's, in a window without the focus, in a host without a command for its chat, and when the editor refused the layout read or the command.
   * @example return !(await this.returnsKeyboardToChatAfterSideBars(giveKeyboardBackToChat))
   */
  async returnsKeyboardToChatAfterSideBars(
    giveKeyboardBackToChat: ForeignTabFocusReturn,
  ): Promise<boolean> {
    if (!giveKeyboardBackToChat) return false
    // A return the editor refuses leaves the keyboard to the active editor group, and the learner is told; a return to the chat is told with the Close's own sentence, since the editor reads the same whether that chat or the terminal or a view had the keyboard (row 649).
    return giveKeyboardBackToChat(true, undefined, 'close').catch(() => false)
  }

  /**
   * Gives the active editor group the keyboard once {@link StudyWorkspace.closePanes} has closed the panes and the captured source, and tells the learner where it is; called by {@link StudyWorkspace.closePanes} when {@link movesKeyboardAfterClose} says so.
   * The focus command waits until the editor has closed the disposed panes' tabs and removed the groups they left empty: a group focused before that is the one that still shows a closing pane, and the keyboard goes with that tab a moment later; and the removal of a group rebuilds the editor grid, which takes the keyboard from the editor that had it.
   * The learner is told every time ({@link tellKeyboardAfterClose}): a pane, the captured source or the learner's own file was the active editor, so that the keyboard may have come from the terminal, a view or a chat, or a side bar took it when the close showed the bars a Read hid. A notification shown in a window without the focus is kept by both editors until that window has the focus again, where its time to stay begins, so a learner who was in another application reads it on returning.
   * @returns Once the focus command was answered.
   * @example await this.giveActiveGroupKeyboardAfterClose()
   */
  async giveActiveGroupKeyboardAfterClose(): Promise<void> {
    await this.closedPanesGone()
    await this.host
      .executeEditorCommand('workbench.action.focusActiveEditorGroup')
      .then(undefined, () => undefined)
    this.tellKeyboardAfterClose()
  }

  /**
   * Waits until the editor has closed the tabs of the panes the reader disposed and removed the groups they left empty; called by {@link StudyWorkspace.giveLayoutOfBeforeOpenBack} before it reads the groups that remain, by {@link giveActiveGroupKeyboardAfterClose} before its focus command, and by {@link closeApplicationPaneOfEndedRun} for the Application pane alone.
   * @param kinds - The view types of the panes that were disposed; left out, both of the reader's panes. A kind the reader still holds a pane of must not be named: its live tab would be waited for.
   * @returns Once no tab of a disposed pane is left, or after {@link PRESENTATION_READY_TIMEOUT_MS}, and once {@link emptiedGroupsClosed} returned.
   * @example await this.closedPanesGone()
   */
  async closedPanesGone(
    ...kinds: ('codebook.scopedBrowser' | 'codebook.studyContext')[]
  ): Promise<void> {
    const closedKinds = kinds.length
      ? kinds
      : (['codebook.scopedBrowser', 'codebook.studyContext'] as const)
    await waitUntil(
      () => !this.host.hasUnownedPaneTab(...closedKinds),
      "the closed panes' tabs to leave their groups",
      PRESENTATION_READY_TIMEOUT_MS,
    ).catch(() => undefined)
    await this.emptiedGroupsClosed()
  }

  /**
   * Notes the learner's own layout, what a Close gives back, from the first measurement of a first Open; called by {@link ReaderEntry.measureReservation} inside its first layout step.
   * An App group Codebook already allocated (an MCP-first or retained preparation) is part of that measurement, so it is not the learner's layout and stays unnoted; {@link ApplicationEditorGroup.reserveApplicationGroup} noted the layout before its own allocation.
   * @param firstOpen - Whether this Open opens a reader that was closed.
   * @param grid - The main editor as {@link StudyWorkspace.readMainEditorGrid} measured it.
   * @example this.noteLayoutAtFirstOpen(firstOpen, grid) // notes nothing while an allocated App group exists
   */
  noteLayoutAtFirstOpen(
    firstOpen: boolean,
    grid: { layout: unknown; groups: readonly vscode.TabGroup[] },
  ): void {
    if (firstOpen && !this.host.applicationGroup)
      this.host.noteLayoutBeforeOpen(grid.layout, grid.groups)
  }

  /**
   * Validates original-layout restoration synchronously; called by {@link StudyWorkspace.giveLayoutOfBeforeOpenBack} immediately before its native command.
   * Keeping the complete-group check beside the effect prevents another promise continuation from hiding a newer group behind an old layout count.
   * @param before - The original learner layout and tabs retained before Open.
   * @param layout - The completed native layout reply.
   * @param groups - Every group and column captured before that read.
   * @returns The layout to apply ({@link layoutOfBeforeOpenOwed}) only when the complete group model is unchanged; `undefined` otherwise.
   * @example const layout = this.layoutOfBeforeOpenToRestore(before, now, groups) // => the learner's layout of before, or undefined
   */
  layoutOfBeforeOpenToRestore(
    before: NonNullable<StudyWorkspace['layoutBeforeOpen']>,
    layout: unknown,
    groups: Parameters<StudyWorkspace['sameEditorGroups']>[0],
  ): unknown {
    return this.host.sameEditorGroups(groups, vscode.window.tabGroups.all)
      ? this.layoutOfBeforeOpenOwed(before, layout)
      : undefined
  }

  /**
   * Gives the layout of before the Open that is to be applied now; asked by {@link layoutOfBeforeOpenToRestore} with the layout the editor answers once the panes are gone.
   * The main editor's groups must still be the learner's groups of before ({@link emptyGroupsGoneSince}); an empty group of before the editor removed in front of groups that stay is left out of the layout ({@link withoutEditorLayoutLeaves}, row 639), and one it removed at the end is made again by the layout.
   * @param before - What {@link StudyWorkspace.noteLayoutBeforeOpen} noted.
   * @param now - The editor's layout now.
   * @returns The learner's layout of before, without the groups that are gone, when the answer is the main editor's, the groups are the learner's and the layout differs in its splits or proportions; `undefined` otherwise.
   * @example const layout = this.layoutOfBeforeOpenOwed(before, now) // => { orientation: 1, groups: [{ size: 349 }, { size: 109 }] } once the editor removed the leftover row in front of them
   */
  private layoutOfBeforeOpenOwed(
    before: NonNullable<StudyWorkspace['layoutBeforeOpen']>,
    now: unknown,
  ): unknown {
    const count = editorLayoutGroupCount(now)
    if (count === undefined || !this.host.isMainEditorLayout(now))
      return undefined
    const learnersNow = vscode.window.tabGroups.all
      .toSorted((left, right) => left.viewColumn - right.viewColumn)
      .slice(0, count)
      .map((group) => this.host.learnersTabKeysOf(group))
    const gone = emptyGroupsGoneSince(before.groups, learnersNow)
    if (!gone) return undefined
    const layout = withoutEditorLayoutLeaves(before.layout, new Set(gone))
    return isProportionalEditorLayout(layout, now) ? undefined : layout
  }

  /**
   * Waits, bounded by {@link CLOSE_GROUP_SETTLE_MS}, until the editor has removed the groups the closed tabs left empty; called by {@link closedPanesGone}.
   * @returns At once when the learner turned `workbench.editor.closeEmptyGroups` off (an emptied group then stays), when no group is empty or only one group is left; otherwise when the empty groups are gone or the bound passed.
   * @example await this.emptiedGroupsClosed()
   */
  private async emptiedGroupsClosed(): Promise<void> {
    if (!this.closesEmptyEditorGroups()) return
    await waitUntil(
      () =>
        vscode.window.tabGroups.all.length <= 1 ||
        vscode.window.tabGroups.all.every((group) => group.tabs.length > 0),
      'the emptied editor groups to close',
      CLOSE_GROUP_SETTLE_MS,
    ).catch(() => undefined)
  }

  /**
   * Tells the learner, once in an editor session, that {@link StudyWorkspace.close} gave the active editor group the keyboard; called by {@link giveActiveGroupKeyboardAfterClose}.
   * The keyboard may have been in the terminal, a view or a side-view chat before the Command Palette, or a side bar took it when the close showed the bars a Read hid; the editor does not say, so the learner is told where it is now. The mark is the editor session's ({@link keyboardNoticesTold}), not this reader's.
   * @example this.tellKeyboardAfterClose()
   */
  private tellKeyboardAfterClose(): void {
    tellKeyboardNoticeOnce('close', STUDY_CLOSE_KEYBOARD_MESSAGE)
  }
}
