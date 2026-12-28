import * as vscode from 'vscode'

import {
  MILLISECONDS_PER_SECOND,
  PRESENTATION_READY_TIMEOUT_MS,
  STUDY_EDITOR_GROUP_COUNT,
} from '../constants'
import { UnreportedEditorFocusError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyWorkspace } from '../studyWorkspace'
import { editorLayoutGroupCount } from '../utils/editorLayoutGroupCount'
import { editorShowsDocument } from '../utils/editorShowsDocument'
import { editorTabInputKinds } from '../utils/editorTabInputKinds'
import { focusEditorGroupCommand } from '../utils/focusEditorGroupCommand'
import { holdsEditorTab } from '../utils/holdsEditorTab'
import { isCodebookPaneViewType } from '../utils/isCodebookPaneViewType'
import { isDiffTabOfDocument } from '../utils/isDiffTabOfDocument'
import {
  type RefusalGroupView,
  describePlacementRefusal,
} from '../utils/placementRefusalReport'
import { textEditorColumn } from '../utils/textEditorColumn'
import { unreportedEditorFocusObstacle } from '../utils/unreportedEditorFocusObstacle'

import type { MeasurementBorrowHost } from './measurementBorrowHost'
import type { PlacementReport } from './placementReport'

/**
 * Tells whether the editor names the main editor's grid, and finds the source editor a measurement can borrow the focus of when another editor part, like Cursor's chat, is named instead.
 *
 * {@link MainEditorMeasurement} borrows and gives back through it, and passive layout reads ask it whether an answer counts. It has no field of its own.
 *
 * @example
 * private readonly measurementBorrow = new MeasurementBorrow(createMeasurementBorrowHost(this))
 */
export class MeasurementBorrow {
  constructor(private readonly host: MeasurementBorrowHost) {}

  /** Identifies main native focus for passive reads and {@link StudyWorkspace.readMainEditorGrid}; stale TabGroup focus alone cannot prove a part. @example this.hasMainEditorFocus(1) */
  hasMainEditorFocus(groupCount: number): boolean {
    const column = vscode.window.tabGroups.activeTabGroup.viewColumn
    return (
      this.hasFocusWithinColumns(groupCount) &&
      // A column beyond the first proves the main editor only while no other part holds editors (row 689); the count is one a layout read measured, so every group beyond it is another part's (row 716).
      (column === vscode.ViewColumn.One ||
        this.holdsOnlyChatsBeyond(groupCount))
    )
  }

  /**
   * Says whether the group the editor names is among the first `columnBound` columns and its text editor or Codebook pane has the focus; the first half of {@link hasMainEditorFocus}, and alone the check {@link readPassivePresentationLayout} makes before its read, whose bound is the Study's group count and no measured count: row 689's rule that the groups beyond it are another part's would count the main editor's own fourth group, with the learner's file, as another part's editors (Cycle 0046 row 716).
   * @param columnBound - The highest column the named group may stand in.
   * @returns `true` when the named group's column is within the bound and its text editor (a side of a diff editor placed by its diff's group, row 709) or an owned Codebook pane in it has the focus; `false` otherwise.
   * @example this.hasFocusWithinColumns(STUDY_EDITOR_GROUP_COUNT) // => true while auth.ts in the second of four main groups has the keyboard
   */
  private hasFocusWithinColumns(columnBound: number): boolean {
    const { viewColumn: column, activeTab } =
      vscode.window.tabGroups.activeTabGroup
    const input = activeTab?.input
    // Fresh webview wrappers optimistically report active before a native tab exists; require the owned active input too.
    const ownedPanelFocused =
      input instanceof vscode.TabInputWebview &&
      [
        { panel: this.host.app, kind: 'codebook.scopedBrowser' },
        { panel: this.host.contextPanel, kind: 'codebook.studyContext' },
      ].some(
        ({ panel, kind }) =>
          panel?.active &&
          panel.viewColumn === column &&
          isCodebookPaneViewType(input.viewType, kind),
      )
    return (
      column >= vscode.ViewColumn.One &&
      column <= columnBound &&
      // A side of a diff editor has no view column of its own; its diff's group places it (row 709).
      Boolean(
        this.textEditorColumnOf(vscode.window.activeTextEditor, columnBound) ===
          column || ownedPanelFocused,
      )
    )
  }

  /** Reads confirmation without borrowing focus for {@link StudyWorkspace.readPresentationState} and same-mode selection; unknown scope is not a main-grid mismatch. @example await this.readPassivePresentationLayout() */
  async readPassivePresentationLayout(): Promise<unknown> {
    // The Study's group count bounds the focus before the read; the measured count, after it, decides another part (row 716).
    const mainFocused = this.hasFocusWithinColumns(STUDY_EDITOR_GROUP_COUNT),
      assertRetained = this.host.retainPresentationPlacement(
        'readPassivePresentationLayout/assertRetained',
      )
    const layout = await this.host.executeEditorCommand<unknown>(
        'vscode.getEditorLayout',
      ),
      count = editorLayoutGroupCount(layout)
    // A focus change while the command waits makes its returned part ambiguous even if the leaf count happens to match.
    try {
      assertRetained()
    } catch {
      return undefined
    }
    return count === vscode.window.tabGroups.all.length ||
      (count !== undefined &&
        mainFocused &&
        this.host.hasMainEditorFocus(count))
      ? layout
      : undefined
  }

  /**
   * Says whether the active text editor is the one in front of a group among the first `groupCount` columns, which proves that the editor part answering a layout read is the main editor; asked by {@link MainEditorMeasurement.isMainEditorActive} and {@link PresentationGuards.isFirstGroupEditorUnderAnotherPartsName} before it borrows the main editor's focus, for every column the read measured (rows 655 and 663: a learner's file in front of the second group with the keyboard proves the main part as the first group's does, and a borrow gave the first group's file the keyboard and then showed the learner's file again with `preserveFocus` false).
   * Beside Cursor's chat part no text editor is active while the chat part is the active part (Cursor 3.23.12 `workbench.desktop.main.js` 17264:2840, 17264:3411), and the layout read answers for the active part (17501:90249). After a measurement's own borrow Cursor reports the first group's file as the active text editor while it goes on naming the chat's group ({@link hasMainEditorFocus} then reads no main focus), so without this proof every later measurement borrowed the first group again and gave its file the keyboard back with `showTextDocument(preserveFocus: false)` (C58 c58-5-cu-cold, +408 ms).
   * @param groupCount - The number of groups the layout read counted.
   * @returns `true` when the active text editor's column is among those groups and that column's group shows the editor's document in front; `false` without an active text editor, beyond them, or for a document its group does not show in front.
   * @example this.isActiveTextEditorInFrontOfGroup(2) // => true while sign-in-form.tsx, in front of the first group, is the active text editor
   */
  isActiveTextEditorInFrontOfGroup(groupCount: number): boolean {
    const editor = vscode.window.activeTextEditor,
      // A side of a diff editor has no view column of its own; its diff's group places it (row 709).
      column = this.textEditorColumnOf(editor, groupCount)
    if (!editor || column === undefined || column > groupCount) return false
    // A column beyond the first proves the main editor only while no other part holds editors (row 689).
    if (
      column > vscode.ViewColumn.One &&
      !this.holdsOnlyChatsBeyond(groupCount)
    )
      return false
    const front = vscode.window.tabGroups.all.find(
        (group) => group.viewColumn === column,
      )?.activeTab?.input,
      uri = editor.document.uri.toString()
    // The front tab shows the editor's document as a text editor, or as a side of a diff (row 688).
    return (
      (front instanceof vscode.TabInputText && front.uri.toString() === uri) ||
      isDiffTabOfDocument(front, uri, Reflect.get(vscode, 'TabInputTextDiff'))
    )
  }

  /**
   * Gives the keyboard back to the text editor that had it before a layout read borrowed the main editor's first group ({@link StudyWorkspace.readMainEditorGrid}): a text editor in front of its group is shown again, and a side of a diff editor gets it through its group's numbered focus command ({@link focusEditorGroupCommand}), which keeps the diff in front; `showTextDocument` of a diff's document opens a plain text tab of it in front of the diff in both editors (Cycle 0046 row 688). The group's focus gives its active editor, the diff, the keyboard (the group view's `focus()`, VS Code 1.140.0 `workbench.desktop.main.js` 1106:74902; Cursor 3.23.12 17501:37250), and the extension host reports the side that has it as the active text editor.
   * @param editor - The text editor that had the keyboard.
   * @param column - That editor's column, which the read after the borrow measured as the main editor's: its own, or for a side of a diff, which both editors report without one, its diff's group's ({@link textEditorColumnOf}, row 709).
   * @param preview - Whether that editor's tab was a preview tab, which its display keeps.
   * @param signal - The measurement's cancellation.
   * @returns The text editor that has the keyboard again, for the caller's checks of its document, column and selections.
   * @throws When the diff's group focus does not report that editor within {@link PRESENTATION_READY_TIMEOUT_MS}.
   * @example const restored = await this.showBorrowedTextEditorAgain(editor, 2, false, signal) // the diff of auth.ts in front of column 2 has the keyboard again
   */
  async showBorrowedTextEditorAgain(
    editor: vscode.TextEditor,
    column: number,
    preview: boolean,
    signal: AbortSignal | undefined,
  ): Promise<vscode.TextEditor> {
    const front = vscode.window.tabGroups.all.find(
        (group) => group.viewColumn === column,
      )?.activeTab?.input,
      command = isDiffTabOfDocument(
        front,
        editor.document.uri.toString(),
        Reflect.get(vscode, 'TabInputTextDiff'),
      )
        ? focusEditorGroupCommand(column)
        : undefined
    // A text editor in front of its group is shown again as before.
    if (!command)
      return this.host.showTextDocumentNoted(editor.document, {
        viewColumn: column,
        preserveFocus: false,
        preview,
      })
    await this.host.executeEditorCommand(command)
    await waitUntil(
      () =>
        editorShowsDocument(
          vscode.window.activeTextEditor,
          editor.document.uri,
        ) &&
        this.textEditorColumnOf(vscode.window.activeTextEditor, column) ===
          column,
      "the diff editor's focus",
      PRESENTATION_READY_TIMEOUT_MS,
      signal,
    )
    const focused = vscode.window.activeTextEditor
    if (!focused)
      throw new Error('The diff editor did not report the keyboard focus.')
    return focused
  }

  /**
   * Names the view column of a text editor among the first `groupCount` columns, also of a side of a diff editor, which both editors report with no view column ({@link textEditorColumn}, Cycle 0046 row 709); asked by {@link hasMainEditorFocus}, {@link isActiveTextEditorInFrontOfGroup}, {@link MainEditorFocusBorrow.giveBack}'s give-back, {@link showBorrowedTextEditorAgain} and {@link StudyWorkspace.giveKeyboardBackBeyondMainEditor}.
   * @param editor - The text editor, if any.
   * @param groupCount - The number of groups a layout read counted, which bounds the diff's group; left out, every group counts, for a diff of VS Code's floating window beyond the measured main editor (row 720).
   * @returns The editor's own column, the column of the one counted group that shows it in a diff in front, or `undefined`.
   * @example this.textEditorColumnOf(vscode.window.activeTextEditor, 2) // => 2 while the learner's diff of auth.ts in front of the second group has the keyboard
   */
  textEditorColumnOf(
    editor: vscode.TextEditor | undefined,
    groupCount?: number,
  ): number | undefined {
    return textEditorColumn(
      editor,
      vscode.window.tabGroups.all,
      Reflect.get(vscode, 'TabInputTextDiff'),
      groupCount,
    )
  }

  /**
   * Says whether every group after the first `groupCount` columns holds no editor, only chats or tabs without input, so that a text editor in one of those columns is the main editor's; asked by {@link isActiveTextEditorInFrontOfGroup} and {@link hasMainEditorFocus} for a column beyond the first (Cycle 0046 row 689).
   * The extension API counts the groups of every editor part, the main editor's first (VS Code 1.140.0 `workbench.desktop.main.js` 699:19807, 1106:181094), and a layout read answers for the focused part (993:31655). Beside VS Code's floating window of text editors with at least as many groups as the main editor's plus one, the active text editor of that window's first group stands in a column within the count of the window's own grid, which the read answered for: a proof by that column measured the floating window as the main editor. A chat part (Cursor's Agent chat, 3.23.12 `workbench.desktop.main.js` 17269:27859; VS Code's chat moved into a floating window) holds no text editor, and the first column is always the main editor's.
   * @param groupCount - The number of groups a layout read counted.
   * @returns `true` when no group after those columns holds an editor's tab ({@link holdsEditorTab}); `false` when one does.
   * @example this.holdsOnlyChatsBeyond(2) // => false beside VS Code's floating window that shows readme.md in column 3
   */
  holdsOnlyChatsBeyond(groupCount: number): boolean {
    const editorInputKinds = editorTabInputKinds(vscode)
    return !vscode.window.tabGroups.all.some(
      (group) =>
        group.viewColumn > groupCount &&
        holdsEditorTab(group, editorInputKinds),
    )
  }

  /** Resolves the live tab group for a recorded measurement-borrow target, preferring tracked identity so left-column insertions do not break matching. */
  private findBorrowedMeasurementGroup(
    borrowed: NonNullable<StudyWorkspace['borrowedSourceAtMeasurement']>,
  ): vscode.TabGroup | undefined {
    if (borrowed.groupIdentity !== undefined)
      return this.host.findTabGroupByIdentity(borrowed.groupIdentity)
    return vscode.window.tabGroups.all.find(
      (candidate) => candidate.viewColumn === borrowed.viewColumn,
    )
  }

  /** Reports whether `group`'s front tab is a text editor showing `uri`. */
  private isFrontTextTabMatchingUri(
    group: vscode.TabGroup,
    uri: string,
  ): boolean {
    const front = group.activeTab?.input
    return front instanceof vscode.TabInputText && front.uri.toString() === uri
  }

  /** Reports whether `activeTextEditor` matches `group`'s column and `uri`. */
  private isActiveEditorMatchingGroup(
    group: vscode.TabGroup,
    uri: string,
  ): boolean {
    const activeEditor = vscode.window.activeTextEditor
    return (
      activeEditor?.viewColumn === group.viewColumn &&
      activeEditor.document.uri.toString() === uri
    )
  }

  /** Reports whether `active` names another editor part (e.g. Cursor Agent chat) while `activeTextEditor` and the borrowed group's front tab still show the borrowed file. */
  private isActiveEditorMatchingBorrowed(
    active: vscode.TabGroup,
    borrowed: NonNullable<StudyWorkspace['borrowedSourceAtMeasurement']>,
  ): boolean {
    if (!this.host.namesAnotherEditorPartsTab(active)) return false
    const group = this.findBorrowedMeasurementGroup(borrowed)
    if (!group || !this.isFrontTextTabMatchingUri(group, borrowed.uri))
      return false
    return this.isActiveEditorMatchingGroup(group, borrowed.uri)
  }

  /** Reports whether `active` is itself the borrowed group showing `borrowed.uri` in front with no contradictory `activeTextEditor` in another column. */
  private isFrontTabMatchingBorrowed(
    active: vscode.TabGroup,
    borrowed: NonNullable<StudyWorkspace['borrowedSourceAtMeasurement']>,
  ): boolean {
    const group = this.findBorrowedMeasurementGroup(borrowed)
    if (
      group !== active ||
      !this.isFrontTextTabMatchingUri(active, borrowed.uri)
    )
      return false
    return (
      vscode.window.activeTextEditor === undefined ||
      this.isActiveEditorMatchingGroup(active, borrowed.uri)
    )
  }

  /** Reports whether `active` is the Column-2+ text editor borrowed during main-editor grid measurement beside an owned output terminal (directly or under another editor part's stale name). */
  isBorrowedMeasurementSource(active: vscode.TabGroup): boolean {
    const borrowed = this.host.borrowedSourceAtMeasurement
    if (!borrowed) return false
    return (
      this.isActiveEditorMatchingBorrowed(active, borrowed) ||
      this.isFrontTabMatchingBorrowed(active, borrowed)
    )
  }

  /** Reports whether `tab` belongs to Codebook inside `group` (a Codebook webview pane or that group's verified owned output terminal). */
  isCodebookOwnedGroupTab(group: vscode.TabGroup, tab: vscode.Tab): boolean {
    return (
      this.host.isCodebookPaneInput(tab.input) ||
      this.host.isOwnedOutputTerminalTab(group, tab)
    )
  }

  /** Returns the highest main-editor column strictly before Cursor's first separate Agent chat group (`2..firstChatCol-1`), or `0` in non-Cursor hosts (so VS Code floating windows, even with a floating Chat tab, are never borrowed). */
  private mainEditorColumnBoundBesideChat(): number {
    if (!this.host.isCursorHost()) return 0
    const chatColumns = vscode.window.tabGroups.all
      .filter((group) => this.host.namesAnotherEditorPartsTab(group))
      .map((group) => group.viewColumn)
    if (!chatColumns.length) return 0
    const firstChatColumn = Math.min(...chatColumns)
    return firstChatColumn > vscode.ViewColumn.Two ? firstChatColumn - 1 : 0
  }

  /** Returns the visible text editor backing `group`'s front `TabInputText` tab, if visible. */
  private findVisibleFrontTextEditor(
    group: vscode.TabGroup,
  ): vscode.TextEditor | undefined {
    const front = group.activeTab?.input
    if (!(front instanceof vscode.TabInputText)) return undefined
    const uri = front.uri.toString()
    return vscode.window.visibleTextEditors.find(
      (editor) =>
        editor.viewColumn === group.viewColumn &&
        editor.document.uri.toString() === uri,
    )
  }

  /** Reports whether the retained Application pane currently sits in Column 1. */
  private hasColumnOneApplication(): boolean {
    return (
      Boolean(this.host.applicationGroup) &&
      this.host.app?.viewColumn === vscode.ViewColumn.One
    )
  }

  /** Reports whether the currently named active tab allows borrowing the reader's captured source beside another editor part (e.g. Cursor's Agent chat). */
  private canBorrowCapturedSourceFromActiveTab(): boolean {
    if (this.hasColumnOneApplication()) return true
    return !this.host.isCodebookPaneInput(
      vscode.window.tabGroups.activeTabGroup.activeTab?.input,
      'codebook.scopedBrowser',
      'codebook.studyContext',
    )
  }

  /** Finds the visible captured-source editor to borrow when a Codebook webview pane occupies Column 1 beside another editor part. */
  private findCapturedSourceBorrow(
    firstInput: unknown,
    identifiableFirst: boolean,
  ): vscode.TextEditor | undefined {
    if (!(firstInput instanceof vscode.TabInputWebview) || !identifiableFirst)
      return undefined
    if (!this.canBorrowCapturedSourceFromActiveTab()) return undefined
    const sourceUri = this.host.sourceUri?.toString(),
      sourceColumn = this.host.studyPanePositions().sourceColumn
    return vscode.window.visibleTextEditors.find(
      (value) =>
        value.viewColumn === sourceColumn &&
        value.document.uri.toString() === sourceUri,
    )
  }

  /** Finds a visible front text editor in a verified main-editor column right of an owned Column-1 output terminal so grid measurement proves main-editor focus beside Cursor's Agent chat (before and right after Application adoption) without ever borrowing a floating editor window. */
  private findOutputTerminalMainSourceBorrow(
    firstGroup: vscode.TabGroup | undefined,
  ): vscode.TextEditor | undefined {
    if (!this.host.hasOwnedOutputTerminalInFirstGroup(firstGroup))
      return undefined
    const maxEditorColumn = this.mainEditorColumnBoundBesideChat()
    if (!maxEditorColumn) return undefined
    return vscode.window.tabGroups.all
      .filter(
        (group) =>
          group.viewColumn >= vscode.ViewColumn.Two &&
          group.viewColumn <= maxEditorColumn &&
          this.host.isKnownMainEditorGroup(group),
      )
      .sort((left, right) => left.viewColumn - right.viewColumn)
      .map((group) => this.findVisibleFrontTextEditor(group))
      .find((editor): editor is vscode.TextEditor => editor !== undefined)
  }

  /** Selects the source text editor to borrow for grid measurement beside another editor part, distinguishing existing captured-source borrows from output-terminal-adjacent borrows. */
  findGridMeasurementSourceBorrow(
    firstGroup: vscode.TabGroup | undefined,
    firstInput: unknown,
    identifiableFirst: boolean,
  ):
    | {
        readonly editor: vscode.TextEditor
        readonly fromOutputTerminal: boolean
      }
    | undefined {
    const captured = this.findCapturedSourceBorrow(
      firstInput,
      identifiableFirst,
    )
    if (captured) return { editor: captured, fromOutputTerminal: false }
    const adjacent = this.findOutputTerminalMainSourceBorrow(firstGroup)
    return adjacent ? { editor: adjacent, fromOutputTerminal: true } : undefined
  }

  /** Preserves the preview flag of a borrowed visible text editor tab (matching URI and column) so borrowing focus for grid measurement never pins a learner's preview tab. */
  isSourceBorrowPreviewTab(editor: vscode.TextEditor): boolean {
    const group = vscode.window.tabGroups.all.find(
      (candidate) => candidate.viewColumn === editor.viewColumn,
    )
    const activeTab = group?.activeTab
    if (!(activeTab?.input instanceof vscode.TabInputText)) return false
    return (
      activeTab.input.uri.toString() === editor.document.uri.toString() &&
      Boolean(activeTab.isPreview)
    )
  }

  /** Reports whether `borrowedSource` belongs to the measured `count` main columns (rejecting floating-window captured-source borrows without rejecting unrelated floating windows sitting in higher columns beside verified main groups). */
  private isMeasuredMainSourceColumn(
    borrowedSource: {
      readonly editor: vscode.TextEditor
      readonly fromOutputTerminal: boolean
    },
    count: number,
  ): boolean {
    const column = borrowedSource.editor.viewColumn
    return column !== undefined && column <= count
  }

  /** Verifies that when a borrowed source editor proved focus, its column falls inside the measured main grid. */
  assertBorrowedSourceInMeasuredGrid(
    borrowedSource:
      | {
          readonly editor: vscode.TextEditor
          readonly fromOutputTerminal: boolean
        }
      | undefined,
    provedBySourceBorrow: boolean,
    count: number,
    focusArmed: {
      atMs: number
      before: ReturnType<PlacementReport['refusalGroupViews']>
    },
  ): void {
    if (!borrowedSource || !provedBySourceBorrow) return
    if (!this.isMeasuredMainSourceColumn(borrowedSource, count))
      throw new UnreportedEditorFocusError(
        this.tellUnreportedEditorFocus(focusArmed),
      )
  }

  /**
   * Says that the editor holds the main editor's one group with no learner's editor (empty, or holding only Codebook's own panes or verified owned output-terminal tabs) and one group of another part (or more, with the proof below), so that a layout read of either part counts one group and the main editor's grid is known without a focus report (F389). With two groups and a read of one, the second group cannot be the main editor's: two main groups would read two.
   * The other part may hold a chat only, or no tab at all (Cursor 3.30.8 keeps listing its Agent part's group after Close All Editors closed the chat's tab, Cycle 0133 D12), or the learner's own text tab (VS Code's floating window, Cycle 0161 N7: after View: Close All Editor Groups the main window keeps one empty group, which no focus command reports). Cursor reports no keyboard focus for an empty group or a Codebook pane beside its Agent chat part, and VS Code reports none for an empty group, so the wait of {@link StudyWorkspace.readMainEditorGrid} could never end for an empty main editor. With one group on each side the count a read answers is the main editor's whichever part answered, which is the proof the focus report gives elsewhere. Beside more than one other group (VS Code's floating window of two or more groups, Cycle 0162 N9) a read of one could be the floating window's, so the shape counts only while the editor names the main editor's first group with no text editor active beside parts of editors only ({@link namesMainEditorBesideEditorParts}): the read then answered for the main editor. Any other shape (a learner's tab in the first group, more groups without that name) still needs the report.
   * @param count - The group count the layout read answered.
   * @returns `true` for that shape; `false` otherwise.
   * @example this.isSoleMainGroupBesideOtherPart(1) // => true with an empty first group and Cursor's Agent chat, or VS Code's floating window that shows notes.ts, in the second
   */
  isSoleMainGroupBesideOtherPart(count: number): boolean {
    const groups = vscode.window.tabGroups.all
    if (count !== 1 || groups.length < 2) return false
    // Found by column: Cursor lists its groups in the order they were created, not by column (Cycle 0133 D12 Step 0).
    const first = groups.find(
      (group) => group.viewColumn === vscode.ViewColumn.One,
    )
    if (!first?.tabs.every((tab) => this.isCodebookOwnedGroupTab(first, tab)))
      return false
    // With two groups the read of one is the main editor's whichever part answered; with more, only the main editor's own answer is.
    return groups.length === 2 || this.namesMainEditorBesideEditorParts()
  }

  /**
   * Says whether a layout read answers for the main editor because the editor names the main editor's first group, with no text editor active, beside other parts that hold editors only; asked by {@link ApplicationEditorGroup.isOnlyMainEditorGroup} and {@link isSoleMainGroupBesideOtherPart} beside VS Code's floating window of two or more groups (Cycle 0162 N9).
   * VS Code answers a layout read and names its active group for one part, the focused window's (`EditorParts.getLayout` and `activeGroup` both read `activePart`, 1.149.0), and renews the name an extension reads when focus arrives in a part or, from another window, anywhere in a window (`registerEditorPartListeners`, `onDidFocusInWindow`); a text editor that is active while the named group shows none marks a name not renewed. A chat part can hold the keyboard while a main group stays named (Cursor's Agent part: a click into the chat renames no group, Cycle 0046 row 702), so beside a group of chats or of no tab ({@link holdsEditorTab} `false`: Cursor's Agent part, also when Close All Editors left it with no tab, or VS Code's chat moved into a window) the name proves nothing.
   * @returns `true` when the named group is the first group listed at column 1, no text editor is active and every other group holds an editor's tab; `false` otherwise.
   * @example this.namesMainEditorBesideEditorParts() // => true after the learner closed the Recorded application tab in VS Code's main window, with notes.ts and readme.md open in two groups of a floating window
   */
  namesMainEditorBesideEditorParts(): boolean {
    const groups = vscode.window.tabGroups.all
    const first = groups.find(
      (group) => group.viewColumn === vscode.ViewColumn.One,
    )
    const editorInputKinds = editorTabInputKinds(vscode)
    return (
      vscode.window.tabGroups.activeTabGroup === first &&
      vscode.window.activeTextEditor === undefined &&
      groups.every(
        (group) => group === first || holdsEditorTab(group, editorInputKinds),
      )
    )
  }

  /**
   * Writes one Output › Codebook entry for a main editor that reported no keyboard focus, and returns the refusal sentence the entry throws; called by {@link MainEditorFocusBorrow.unreportedFocus} when its wait ends (F389).
   * The entry's tab labels and events are sanitized as {@link PlacementReport.refusePlacement}'s are, so no home, storage or repository path reaches Output.
   * The entry names the groups and tabs before the first group was focused and now, so the next native take tells what the first group held while the editor reported nothing.
   * @param armed - The time the wait began and the groups before the focus command.
   * @returns The sentence {@link unreportedEditorFocusObstacle} words.
   * @example throw new UnreportedEditorFocusError(this.tellUnreportedEditorFocus(armed))
   */
  tellUnreportedEditorFocus(armed: {
    atMs: number
    before: RefusalGroupView[]
  }): string {
    this.host.diagnostics?.log({
      surface: 'presentation:focus-unreported',
      cause: describePlacementRefusal({
        guard: 'main editor focus report',
        armedAtMs: armed.atMs,
        nowMs: performance.now(),
        before: this.host.sanitizeRefusalGroups(armed.before),
        after: this.host.sanitizeRefusalGroups(this.host.refusalGroupViews()),
        events: this.host.sanitizeRefusalNotes(
          this.host.placementEvents.since(armed.atMs),
        ),
      }),
    })
    return unreportedEditorFocusObstacle(
      PRESENTATION_READY_TIMEOUT_MS / MILLISECONDS_PER_SECOND,
    )
  }
}
