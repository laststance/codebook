import * as vscode from 'vscode'

import { APPLICATION_REGISTRATION_REFUSAL_MESSAGE } from '../constants'
import { groupAwaitingPaneTab } from '../utils/groupAwaitingPaneTab'

import type { ApplicationRegistrationHost } from './applicationRegistrationHost'

/** Names the kind of a tab's webview; `undefined` for any other tab. @example webviewKindOf(focusedTab) // => the view type of the Repository Wiki while its tab has the focus */
function webviewKindOf(tab: vscode.Tab | undefined): string | undefined {
  return tab?.input instanceof vscode.TabInputWebview
    ? tab.input.viewType
    : undefined
}

/** Reads where the learner's focus is before the Application pane is created; kept by {@link ApplicationRegistration}. @example focusNow().source // => 'file:///repo/src/auth.ts' */
function focusNow() {
  const group = vscode.window.tabGroups.activeTabGroup,
    editor = vscode.window.activeTextEditor
  return {
    group,
    column: group.viewColumn,
    tab: group.activeTab,
    /** The kind of the focused tab's webview, if it is one. */
    webviewKind: webviewKindOf(group.activeTab),
    /** The address and column of the text editor the editor reports active. */
    source: editor?.document.uri.toString(),
    sourceColumn: editor?.viewColumn,
  }
}

/**
 * The registration of a new Application pane: from before the pane is created until the editor shows its tab, it tells the editor's own steps (a group for the pane, a corrected name of the active group) from a change of the learner, which refuses the placement.
 *
 * {@link StudyWorkspace.ensureApp} makes one before it creates the pane; {@link StudyWorkspace.confirmInitialAppRegistration} asks it at every tab and group change.
 *
 * @example
 * const registration = new ApplicationRegistration(host, 1) // before createWebviewPanel
 * registration.isReady(panel) // => true once the pane's tab is in front of its group
 */
export class ApplicationRegistration {
  /** The groups before the pane, with everything they hold but Application panes. */
  private readonly previous: {
    column: vscode.ViewColumn
    contents: string
  }[]
  private readonly focused = focusNow()
  private readonly focusedGroupIdentity: symbol | undefined
  /** Whether the focused webview's tab closed: a close/open replacement cannot inherit its authority through its view type. */
  private focusedWebviewClosed = false
  private learnerTabVisited = false
  private readonly openedGroups: vscode.TabGroup[] = []
  private readonly closedGroups: vscode.TabGroup[] = []
  private readonly changes: vscode.Disposable[]

  constructor(
    private readonly host: ApplicationRegistrationHost,
    private readonly appColumn: vscode.ViewColumn,
  ) {
    this.previous = vscode.window.tabGroups.all.map((group) => ({
      column: group.viewColumn,
      contents: this.contentsOf(group),
    }))
    this.focusedGroupIdentity = host.editorGroupIdentities.get(
      this.focused.group,
    )
    this.changes = [
      vscode.window.tabGroups.onDidChangeTabGroups((event) => {
        this.openedGroups.push(...event.opened)
        this.closedGroups.push(...event.closed)
        this.noticeLearnerTab()
        host.confirmInitialAppRegistration()
      }),
      vscode.window.tabGroups.onDidChangeTabs((event) => {
        this.focusedWebviewClosed ||=
          this.focused.webviewKind !== undefined &&
          event.closed.some(
            (tab) => webviewKindOf(tab) === this.focused.webviewKind,
          )
        this.noticeLearnerTab()
        host.confirmInitialAppRegistration()
      }),
    ]
  }

  /** Ends the watch, once the pane is registered, closed or could not be created. @example registration.dispose() */
  dispose(): void {
    for (const change of this.changes) change.dispose()
  }

  /** Says whether a tab is an Application pane's. @example this.isApplication(tab) */
  private isApplication(tab: vscode.Tab): boolean {
    return this.host.isCodebookPaneInput(tab.input, 'codebook.scopedBrowser')
  }

  /** Writes down what a group holds beside an Application pane. @example this.contentsOf(group) // => '[]' for a group with nothing else */
  private contentsOf(group: vscode.TabGroup): string {
    return JSON.stringify(
      group.tabs
        .filter((tab) => !this.isApplication(tab))
        .map((tab) => [
          tab.label,
          tab.input,
          tab.isDirty,
          tab.isPreview,
          tab.isPinned,
        ]),
    )
  }

  /**
   * Says whether the editor has corrected a stale name: Cursor names another editor part's group (the chat's) while a text editor of the main editor has the keyboard, and the next tab change names that editor's group instead. That is no choice of the learner.
   * @param active - The group the editor names as active now.
   * @returns `true` when the editor named another part's group before (its tab is neither a webview nor a text tab, or there is none) and now names the group of the text editor that had the keyboard.
   * @example this.namesFocusedEditorGroup(vscode.window.tabGroups.activeTabGroup)
   */
  private namesFocusedEditorGroup(active: vscode.TabGroup): boolean {
    const { column, sourceColumn, tab, webviewKind } = this.focused
    return (
      webviewKind === undefined &&
      !(tab?.input instanceof vscode.TabInputText) &&
      sourceColumn !== undefined &&
      sourceColumn !== column &&
      active.viewColumn === sourceColumn
    )
  }

  /**
   * Says whether the tab the editor names now is a choice of the learner; asked for every tab or group change during the registration.
   * @param active - The group the editor names as active now.
   * @param selected - The tab that group shows.
   * @returns `true` for a tab other than the one named before that is not Codebook's Application, is not only the editor's corrected name for the text editor that had the keyboard, and was chosen while the tab named before is still open.
   * @example if (selected && this.isLearnerChoice(active, selected)) this.learnerTabVisited = true
   */
  private isLearnerChoice(
    active: vscode.TabGroup,
    selected: vscode.Tab,
  ): boolean {
    const { source, tab } = this.focused
    const isCorrectedName =
      this.namesFocusedEditorGroup(active) &&
      selected.input instanceof vscode.TabInputText &&
      selected.input.uri.toString() === source
    const isFocusedTabStillOpen =
      !tab ||
      vscode.window.tabGroups.all.some((group) => group.tabs.includes(tab))
    return (
      selected !== tab &&
      !this.isApplication(selected) &&
      !isCorrectedName &&
      isFocusedTabStillOpen
    )
  }

  /** Records a newer tab choice, so {@link StudyWorkspace.open} cannot claim a focus roundtrip: Codebook may select its new Application; another retained tab is a learner decision even after a roundtrip. @example this.noticeLearnerTab() */
  private noticeLearnerTab(): void {
    const active = vscode.window.tabGroups.activeTabGroup,
      selected = active.activeTab
    if (selected && this.isLearnerChoice(active, selected))
      this.learnerTabVisited = true
  }

  /**
   * Says whether the editor has shown the new pane: wrapper flags are optimistic, so the actual tab, column and text-focus acknowledgement are awaited before passive layout guards.
   * @param panel - The Application pane.
   * @returns `true` once the pane's tab is in front of its group.
   * @throws When the learner changed a group, a tab or the focus meanwhile.
   * @example registration.isReady(panel)
   */
  isReady(panel: vscode.WebviewPanel): boolean {
    const appGroups = vscode.window.tabGroups.all.filter((group) =>
      group.tabs.some((tab) => this.isApplication(tab)),
    )
    const appGroup = appGroups.length === 1 ? appGroups[0] : undefined
    if (
      !this.keepsLearnersGroups(appGroups.length > 0, appGroup) ||
      !this.keepsFocus(panel, appGroup)
    )
      throw new Error(APPLICATION_REGISTRATION_REFUSAL_MESSAGE)
    return (
      this.isApplicationInFront(appGroup) &&
      panel.viewColumn === appGroup?.viewColumn &&
      panel.visible &&
      // Native Application focus may retain the host's unchanged last text editor in this or another group.
      (vscode.window.tabGroups.activeTabGroup !== appGroup ||
        !vscode.window.activeTextEditor ||
        this.host.retainsApplicationSourceReceipt(
          this.focused.source,
          this.focused.sourceColumn,
        ))
    )
  }

  /** Says whether a group shows the Application pane. @example this.isApplicationInFront(appGroup) */
  private isApplicationInFront(group: vscode.TabGroup | undefined): boolean {
    return Boolean(group?.activeTab && this.isApplication(group.activeTab))
  }

  /**
   * Says whether only the newly requested pane added a group: closed/replaced groups and foreign tab changes retire creation ownership; asked by {@link isReady}.
   * @param hasApplicationTab - Whether any group shows the pane's tab already.
   * @param appGroup - The only group that does.
   * @returns `true` while every earlier group holds what it held.
   * @example this.keepsLearnersGroups(true, appGroup)
   */
  private keepsLearnersGroups(
    hasApplicationTab: boolean,
    appGroup: vscode.TabGroup | undefined,
  ): boolean {
    const current = vscode.window.tabGroups.all
    const isNewColumn = (group: vscode.TabGroup): boolean =>
      !this.previous.some((entry) => entry.column === group.viewColumn)
    const extra = current.filter(isNewColumn)
    // Until a group shows the pane's tab, the empty group the editor adds for the pane's own column stands for the pane's (a Living book layout beside one group).
    const awaitedAppGroup = hasApplicationTab
      ? appGroup
      : groupAwaitingPaneTab(extra, this.appColumn)
    return (
      !this.focusedWebviewClosed &&
      !this.learnerTabVisited &&
      this.previous.every((entry) =>
        current.some(
          (group) =>
            group.viewColumn === entry.column &&
            this.contentsOf(group) === entry.contents,
        ),
      ) &&
      extra.every(
        (group) => group === awaitedAppGroup && this.contentsOf(group) === '[]',
      ) &&
      !this.closedGroups.length &&
      this.openedGroups.every(
        (group) =>
          isNewColumn(group) &&
          group.viewColumn === awaitedAppGroup?.viewColumn,
      )
    )
  }

  /**
   * Says whether the focus is where it was, or where only the new pane or the editor's corrected name moved it; asked by {@link isReady}.
   * @param panel - The Application pane.
   * @param appGroup - The group that shows it.
   * @returns `true` when the learner moved no focus.
   * @example this.keepsFocus(panel, appGroup)
   */
  private keepsFocus(
    panel: vscode.WebviewPanel,
    appGroup: vscode.TabGroup | undefined,
  ): boolean {
    const active = vscode.window.tabGroups.activeTabGroup,
      source = vscode.window.activeTextEditor?.document.uri.toString(),
      hasSameSource = source === this.focused.source,
      showsNewPane = active === appGroup && this.isApplicationInFront(active)
    // The corrected name shows the group of the editor that had the keyboard, with that editor or the new pane that covers it.
    if (
      this.namesFocusedEditorGroup(active) &&
      (hasSameSource || (source === undefined && showsNewPane))
    )
      return true
    if (active.viewColumn !== this.focused.column) return false
    if (this.focused.webviewKind === undefined)
      return (
        hasSameSource || (showsNewPane && panel.active && source === undefined)
      )
    return (
      this.keepsFocusedWebview(active, panel, appGroup) ||
      // A webview chat in the same group may be covered by the requested Application without learner navigation.
      (active === this.focused.group &&
        showsNewPane &&
        panel.active &&
        hasSameSource)
    )
  }

  /**
   * Says whether the focused webview still is in front, over the same text editor or over the one the new pane covers; asked by {@link keepsFocus}.
   * @param active - The group the editor names as active now.
   * @param panel - The Application pane.
   * @param appGroup - The group that shows it.
   * @returns `true` when only the pane may have changed what the editor reports behind the webview.
   * @example this.keepsFocusedWebview(active, panel, appGroup)
   */
  private keepsFocusedWebview(
    active: vscode.TabGroup,
    panel: vscode.WebviewPanel,
    appGroup: vscode.TabGroup | undefined,
  ): boolean {
    const source = vscode.window.activeTextEditor?.document.uri.toString()
    return (
      this.isFocusedWebviewIn(active) &&
      (source === this.focused.source ||
        (source === undefined && this.coversBackgroundSource(panel, appGroup)))
    )
  }

  /** Says whether the pane's column is the one of the text editor behind the focused webview: native Wiki focus can survive when covering its background source clears VS Code's last text editor. @example this.coversBackgroundSource(panel, appGroup) */
  private coversBackgroundSource(
    panel: vscode.WebviewPanel,
    appGroup: vscode.TabGroup | undefined,
  ): boolean {
    const { column, sourceColumn } = this.focused
    return (
      sourceColumn !== undefined &&
      // Asked last: a pane that was closed meanwhile answers no question about its column but throws.
      sourceColumn === (appGroup?.viewColumn ?? panel.viewColumn) &&
      sourceColumn !== column
    )
  }

  /**
   * Says whether a group still shows the focused webview's tab, also as a new tab object of the same group.
   * @param active - The group the editor names as active now.
   * @returns `true` for the same tab, or the group's only webview of that kind before and after the editor rebuilt the group.
   * @example this.isFocusedWebviewIn(active)
   */
  private isFocusedWebviewIn(active: vscode.TabGroup): boolean {
    const { group, tab, webviewKind } = this.focused
    if (active.activeTab === tab) return true
    const countOfKind = (tabs: readonly vscode.Tab[]): number =>
      tabs.filter((candidate) => webviewKindOf(candidate) === webviewKind)
        .length
    return Boolean(
      active !== group &&
      this.focusedGroupIdentity &&
      this.focusedGroupIdentity ===
        this.host.editorGroupIdentities.get(active) &&
      active.activeTab &&
      webviewKindOf(active.activeTab) === webviewKind &&
      countOfKind(group.tabs) === 1 &&
      countOfKind(active.tabs) === 1,
    )
  }
}
