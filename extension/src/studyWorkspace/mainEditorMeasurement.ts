import * as vscode from 'vscode'

import {
  PRESENTATION_FOCUS_COMMAND_PROBE_MS,
  PRESENTATION_READY_TIMEOUT_MS,
} from '../constants'
import { StudyError, UnreportedEditorFocusError } from '../errors'
import type { RepositoryFocusTarget } from '../repositoryReader'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { editorLayoutGroupCount } from '../utils/editorLayoutGroupCount'
import { emptyFirstGroupObstacle } from '../utils/emptyFirstGroupObstacle'
import { foreignPreviewObstacle } from '../utils/foreignPreviewObstacle'
import { isCodebookPaneViewType } from '../utils/isCodebookPaneViewType'
import { isDiffTabOfDocument } from '../utils/isDiffTabOfDocument'
import { retainEditorReadingPosition } from '../utils/retainEditorReadingPosition'

import { assertKeyboardMayMove } from './chatOpenKeyboard'
import type { MainEditorMeasurementHost } from './mainEditorMeasurementHost'
import type { MeasurementBorrow } from './measurementBorrow'
import type { PlacementReport } from './placementReport'
import { tabsWithGroups } from './support'

/** What one measurement of the main editor was asked for; {@link StudyWorkspace.readMainEditorGrid} fills it. */
interface MainEditorMeasurementRequest {
  readonly signal: AbortSignal | undefined
  /** The caller's check that its entry is still current. */
  readonly assertCurrent: () => void
  /** Takes the main editor's keyboard through the requested citation where the first group has no identifiable tab. */
  readonly acquireSourceFocus: (() => Promise<() => void>) | undefined
  /** Hands the reader a measurement's announced focus target. */
  readonly beforeScopeFocus:
    ((acquire?: RepositoryFocusTarget) => void) | undefined
  readonly keepKeyboardBeyondMain: boolean
}

/**
 * The measured main editor: its leaves may take owned grid effects, while the remaining parts keep an unchanged count and content and are never adopted as owned panes.
 * Made by {@link StudyWorkspace.readMainEditorGrid}, once per arrangement.
 * @example grid.groups.length // => 2 for an Application beside its source, whatever Cursor's Agent part holds
 */
export interface MainEditorGrid {
  readonly layout: unknown
  readonly groups: vscode.TabGroup[]
  /** Refuses once the panes, groups or focus changed since the measurement. */
  readonly assertUnchanged: () => void
  /** Refuses once the citation that took the keyboard for the measurement lost it. */
  readonly assertFocused: () => void
  /** Gives back the keyboard kept for the caller beyond the main editor; does nothing when none was kept. */
  readonly returnKeyboardBeyondMain: (mainGroupCount: number) => Promise<void>
  /** Says whether the other editor parts still hold what they held, behind a main editor of `mainCount` groups. */
  readonly preservesOtherParts: (mainCount: number) => boolean
}

/** Tells whether a tab input still is the one read before: the same text file, or the same kind of webview. @example isSameNativeInput(firstInput, currentInput) */
function isSameNativeInput(before: unknown, now: unknown): boolean {
  return (
    (before instanceof vscode.TabInputText &&
      now instanceof vscode.TabInputText &&
      before.uri.toString() === now.uri.toString()) ||
    (before instanceof vscode.TabInputWebview &&
      now instanceof vscode.TabInputWebview &&
      before.viewType === now.viewType)
  )
}

/** Finds the main editor's first group; the editors list groups in the order they were made, so it is known by its column. @example firstEditorGroup()?.activeTab */
function firstEditorGroup(): vscode.TabGroup | undefined {
  return vscode.window.tabGroups.all.find(
    (group) => group.viewColumn === vscode.ViewColumn.One,
  )
}

/** What had the keyboard before a borrow: the Study's pane or the text editor, with that editor's state then. */
interface LearnersFocus {
  readonly panel: vscode.WebviewPanel | undefined
  readonly editor: vscode.TextEditor | undefined
  readonly documentVersion: number | undefined
  readonly selections: readonly vscode.Selection[] | undefined
  readonly wasPreview: boolean
  readonly restoreReading: ReturnType<typeof retainEditorReadingPosition>
}

/** The tab in front of the first group, which a borrow focuses. */
interface FirstEditorTab {
  readonly group: vscode.TabGroup | undefined
  readonly input: unknown
  /** The visible text editor of a text file. */
  readonly editor: vscode.TextEditor | undefined
  /** Whether the editor reports the tab's focus in a way the measurement knows: a text file or one of the Study's panes. */
  readonly isIdentifiable: boolean
}

/** The text and selections of an editor, to tell a learner's edit or cursor from the measurement's own focus. */
interface TextEditorState {
  readonly version: number | undefined
  readonly selections: string | undefined
}

/** Writes down an editor's text version and selections. @example textEditorState(vscode.window.activeTextEditor).selections */
function textEditorState(
  editor: vscode.TextEditor | undefined,
): TextEditorState {
  return {
    version: editor?.document.version,
    selections: JSON.stringify(editor?.selections),
  }
}

/** Reads what has the keyboard now. @param panes - The Study's panes. @example const previous = learnersFocus([app, contextPanel]) */
function learnersFocus(
  panes: readonly (vscode.WebviewPanel | undefined)[],
): LearnersFocus {
  const editor = vscode.window.activeTextEditor
  return {
    panel: panes.find((pane) => pane?.active),
    editor,
    documentVersion: editor?.document.version,
    selections: editor?.selections,
    wasPreview:
      vscode.window.tabGroups.activeTabGroup.activeTab?.isPreview ?? false,
    restoreReading: retainEditorReadingPosition(editor),
  }
}

/**
 * Reads the tab in front of the first group. Existing primary text is retained before issuing focus; command response latency cannot adopt newer learner input.
 * @returns The tab with its group.
 * @throws When a text file is in front without a visible editor.
 * @example const first = firstEditorTab()
 */
function firstEditorTab(): FirstEditorTab {
  const group = firstEditorGroup(),
    input = group?.activeTab?.input
  if (!(input instanceof vscode.TabInputText)) {
    const isIdentifiable =
      input instanceof vscode.TabInputWebview &&
      isCodebookPaneViewType(
        input.viewType,
        'codebook.scopedBrowser',
        'codebook.studyContext',
      )
    return { group, input, editor: undefined, isIdentifiable }
  }
  const editor = vscode.window.visibleTextEditors.find(
    (visible) =>
      visible.viewColumn === vscode.ViewColumn.One &&
      visible.document.uri.toString() === input.uri.toString(),
  )
  if (!editor)
    throw new Error(
      'The primary text editor could not be retained safely before scope measurement. Focus it explicitly and try again.',
    )
  return { group, input, editor, isIdentifiable: true }
}

/** Writes down what groups hold, to compare another editor part before and after an arrangement. @example contentsOf(outside) */
function contentsOf(groups: readonly vscode.TabGroup[]): string {
  return JSON.stringify(
    groups.map((group) =>
      group.tabs.map((tab) => [
        tab.label,
        tab.input,
        tab.isDirty,
        tab.isPreview,
        tab.isPinned,
      ]),
    ),
  )
}

/**
 * One borrow of the main editor's keyboard: with several editor parts the layout read answers for the active one, so the measurement focuses the first group, waits for a report that proves it, reads the layout and gives the keyboard back to the pane or text editor that had it.
 *
 * {@link MainEditorMeasurement} makes one when the active part is not proven to be the main editor.
 *
 * @example
 * const borrow = new MainEditorFocusBorrow(host, request, 2)
 * await borrow.take()
 * const { count, layout } = await borrow.remeasure()
 */
class MainEditorFocusBorrow {
  /** What had the keyboard, to give it back. */
  private readonly previous: LearnersFocus
  private readonly assertGroups: () => void
  private readonly first: FirstEditorTab
  /** Whether the requested citation takes the keyboard: empty/opaque primary panes need the actual requested citation, never a disposable placeholder or unobserved command result. */
  private readonly usesCitation: boolean
  /** The captured source the measurement focuses instead of the first group: beside another editor part that holds the keyboard (Cursor's chat), the editor reports the focus a text editor takes and not the focus a Codebook pane or output terminal takes. */
  private readonly borrowedSource: ReturnType<
    MeasurementBorrow['findGridMeasurementSourceBorrow']
  >
  /** The state of the text editor the borrow focuses, the first group's file or the captured source (row 740), before its command; the learner's edit or selection in it meanwhile is newer intent. */
  private readonly borrowed: TextEditorState
  /** The column the editor named active before the borrow. */
  private readonly namedColumn: vscode.ViewColumn
  /** The refusal report's window opens with its snapshot, so the events of the borrow and focus commands are in it (F404). */
  private readonly armed: {
    atMs: number
    before: ReturnType<PlacementReport['refusalGroupViews']>
  }
  private didLearnerChangeFirstTab = false
  /** Cursor's Agent chat group (another part, named active before the borrow) can take the keyboard back a few milliseconds after the first group's focus command: the first group's Codebook pane then reports itself active only for a moment and never while the wait looks (Cycle 0060, N60). That report is the main editor's focus report, kept here as a latch; the post-wait layout read must still answer for the main editor. */
  private paneFocusReportedBesideChat = false
  /** Refuses once the citation that took the keyboard lost it. */
  assertAcquired: () => void = () => {}
  /** The give-back of a keyboard kept beyond the main editor, set where the borrow found a text editor of another part. */
  returnKeyboardBeyondMain: MainEditorGrid['returnKeyboardBeyondMain'] =
    async () => {}

  /**
   * Captures the learner's focus and the tab the borrow will focus, before any command.
   * @param host - The workspace.
   * @param request - The measurement's request.
   * @param mainGroupCount - How many groups the first layout read answered.
   * @throws When the first group's text file has no visible editor to give back, or the first group is empty beside another editor part.
   */
  constructor(
    private readonly host: MainEditorMeasurementHost,
    private readonly request: MainEditorMeasurementRequest,
    private readonly mainGroupCount: number,
  ) {
    this.previous = learnersFocus([host.app, host.contextPanel])
    this.assertGroups = host.retainPresentationPlacement(
      'readMainEditorGrid/assertGroups',
      false,
    )
    this.first = firstEditorTab()
    this.usesCitation = Boolean(
      request.acquireSourceFocus && !this.first.isIdentifiable,
    )
    this.borrowedSource =
      !this.usesCitation && !this.previous.panel && !this.previous.editor
        ? host.findGridMeasurementSourceBorrow(
            this.first.group,
            this.first.input,
            this.first.isIdentifiable,
          )
        : undefined
    this.borrowed = textEditorState(
      this.first.editor ?? this.borrowedSource?.editor,
    )
    this.namedColumn = vscode.window.tabGroups.activeTabGroup.viewColumn
    this.armed = {
      atMs: performance.now(),
      before: host.refusalGroupViews(),
    }
    this.assertFirstGroupReportsFocus()
  }

  /**
   * Refuses an empty first group at once, naming it: beside another editor part it reports no keyboard focus at all (no text editor, and the editor keeps naming the group it named before), so waiting for a report would never end (row 610).
   * @throws `PRESENTATION_UNAVAILABLE` with the obstacle.
   * @example this.assertFirstGroupReportsFocus()
   */
  private assertFirstGroupReportsFocus(): void {
    if (
      !this.usesCitation &&
      !this.borrowedSource &&
      vscode.window.tabGroups.all.some(
        (group) =>
          group.viewColumn === vscode.ViewColumn.One && !group.tabs.length,
      ) &&
      !this.host.isSoleMainGroupBesideOtherPart(this.mainGroupCount)
    )
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        emptyFirstGroupObstacle(),
      )
  }

  /** Refuses once the entry is no longer current or the learner changed the panes or groups since the borrow began. @example borrow.assertStanding() */
  assertStanding(): void {
    this.request.assertCurrent()
    this.assertGroups()
  }

  /** Says whether the main editor's first group has the focus. @example this.isFirstGroupFocused() */
  private isFirstGroupFocused(): boolean {
    return this.host.hasMainEditorFocus(vscode.ViewColumn.One)
  }

  /** Tells that the captured source's text editor, which the measurement focused, is the active text editor. @example this.isSourceReported() */
  private isSourceReported(): boolean {
    const focused = vscode.window.activeTextEditor,
      source = this.borrowedSource?.editor
    return (
      source !== undefined &&
      focused?.viewColumn === source.viewColumn &&
      focused?.document.uri.toString() === source.document.uri.toString()
    )
  }

  /** Says whether the editor still names the group it named before the borrow. @example this.namesEarlierGroup() */
  private namesEarlierGroup(): boolean {
    return (
      vscode.window.tabGroups.activeTabGroup.viewColumn === this.namedColumn
    )
  }

  /**
   * Cursor reports the first group's text editor as the active text editor after the focus command and keeps naming the group it named before (the chat's) as the active tab group until a tab or group changes: that report is the main editor's focus too. Asked by the wait for the primary focus.
   * @returns `true` when the active text editor is the first group's and the editor still names the other group it named before the command.
   * @example this.isPrimaryEditorReported() // => true right after the measurement focused sign-in-form.tsx beside Cursor's chat part
   */
  private isPrimaryEditorReported(): boolean {
    return Boolean(
      this.first.editor &&
      this.host.isFirstGroupEditorOf(
        vscode.window.activeTextEditor,
        this.first.editor.document.uri.toString(),
      ) &&
      this.namedColumn !== vscode.ViewColumn.One &&
      this.namesEarlierGroup(),
    )
  }

  /**
   * Tells that a Codebook pane of the first group holds the keyboard while the editor still names a chat-only group beyond the main grid as the active tab group, which Cursor 3.27.22 does after a pane was revealed with focus (no group event for the first group arrives).
   * @param count - How many groups the main editor has.
   * @returns `true` for an active pane in the first group when every group beyond the measured columns holds chats only.
   * @example this.isPaneFocusedBesideChat(2) // => true right after the reveal of the Application pane from the Agent chat
   */
  private isPaneFocusedBesideChat(count: number): boolean {
    return [this.host.app, this.host.contextPanel].some(
      (pane) =>
        pane !== undefined &&
        this.host.viewColumnOf(pane) === vscode.ViewColumn.One &&
        pane.active &&
        vscode.window.tabGroups.activeTabGroup.viewColumn > count &&
        this.host.holdsOnlyChatsBeyond(count),
    )
  }

  /**
   * Says whether any report proves the main editor holds the keyboard after the borrow; asked by the probe after the focus command and by the wait for the primary focus.
   * @returns `true` for the first group's focus, a reported primary or captured-source text editor, the latched or current pane report beside the chat, or the sole main group beside a chat.
   * @example this.hasFocusProof() // => true once the Application pane reports itself active while the editor names the chat's group
   */
  private hasFocusProof(): boolean {
    return (
      this.isFirstGroupFocused() ||
      this.isPrimaryEditorReported() ||
      this.isSourceReported() ||
      this.paneFocusReportedBesideChat ||
      this.isPaneFocusedBesideChat(this.mainGroupCount) ||
      this.host.isSoleMainGroupBesideOtherPart(this.mainGroupCount)
    )
  }

  /**
   * Names the focus the borrow announces: the captured source it shows.
   * Cursor reports the captured source the borrow showed with the keyboard as the active text editor and keeps naming the group it named before (its chat part's) until a tab or group changes, as after the focus command (rows 673 and 674): that report under the stale name is the measurement's focus too, so a focus watch that waits for the source's group to be named does not take it for the learner's change (Cycle 0046 row 739).
   * @param source - The captured source's editor.
   * @returns The target the reader's focus receipt watches.
   * @example this.focusOfSource(source)
   */
  private focusOfSource(source: vscode.TextEditor): RepositoryFocusTarget {
    return {
      matchesEditor: () => this.isSourceReported(),
      matchesGroup: () => {
        if (
          this.isSourceReported() &&
          this.namedColumn !== source.viewColumn &&
          this.namesEarlierGroup()
        )
          return true
        const group = vscode.window.tabGroups.activeTabGroup,
          input = group.activeTab?.input
        return (
          group.viewColumn === source.viewColumn &&
          input instanceof vscode.TabInputText &&
          input.uri.toString() === source.document.uri.toString()
        )
      },
    }
  }

  /**
   * Names the focus the borrow announces: the first group's front tab.
   * @returns The target the reader's focus receipt watches.
   * @example this.focusOfFirstTab()
   */
  private focusOfFirstTab(): RepositoryFocusTarget {
    const { editor: primaryEditor } = this.first
    return {
      matchesEditor: () => {
        const focused = vscode.window.activeTextEditor
        // Latch the captured primary target before its command; an away-and-back event must survive the delayed response.
        return primaryEditor
          ? focused?.document.uri.toString() ===
              primaryEditor.document.uri.toString() &&
              focused.viewColumn === vscode.ViewColumn.One &&
              this.isBorrowedStateOf(focused)
          : this.isFirstGroupFocused()
      },
      // Cursor reports the first group's text editor and still names the group it named before (the chat's) until its tab model is rebuilt: that is this measurement's focus too, as for the wait below (row 660).
      namesStaleGroup: () => this.isPrimaryEditorReported(),
      matchesGroup: () => {
        if (this.isPrimaryEditorReported()) return true
        const group = vscode.window.tabGroups.activeTabGroup
        return (
          group.viewColumn === vscode.ViewColumn.One &&
          isSameNativeInput(this.first.input, group.activeTab?.input)
        )
      },
    }
  }

  /** Says whether an editor still has the text and selections the borrow found. @example this.isBorrowedStateOf(editor) */
  private isBorrowedStateOf(editor: vscode.TextEditor): boolean {
    const { selections, version } = textEditorState(editor)
    return (
      version === this.borrowed.version &&
      selections === this.borrowed.selections
    )
  }

  /** Says whether the first group's own tab is focused while the editor named another part's group: only then a pane there needs more than the focus command. @example this.focusesFirstTabFromOtherPart() */
  private focusesFirstTabFromOtherPart(): boolean {
    return (
      !this.usesCitation &&
      !this.borrowedSource &&
      this.namedColumn > this.mainGroupCount
    )
  }

  /**
   * Finds the Study's pane in front of the first group: Cursor 3.27.22 treats `workbench.action.focusFirstEditorGroup` as a no-op while the Agent chat's own editor part holds the keyboard, so such a pane is revealed with focus instead (C64 task 4, measured natively).
   * @returns The pane, or `undefined` when the focus command is enough.
   * @example const pane = this.paneInFirstGroup()
   */
  private paneInFirstGroup(): vscode.WebviewPanel | undefined {
    const { input: firstInput } = this.first
    if (
      !this.focusesFirstTabFromOtherPart() ||
      !(firstInput instanceof vscode.TabInputWebview)
    )
      return undefined
    return [this.host.app, this.host.contextPanel].find(
      (pane) =>
        pane !== undefined &&
        this.host.viewColumnOf(pane) === vscode.ViewColumn.One &&
        isCodebookPaneViewType(firstInput.viewType, pane.viewType),
    )
  }

  /** Latches the momentary focus report of a pane in the first group beside a chat ({@link paneFocusReportedBesideChat}). @returns The subscriptions. @example const watches = this.watchPanes() */
  private watchPanes(): vscode.Disposable[] {
    if (!this.focusesFirstTabFromOtherPart() || !this.first.isIdentifiable)
      return []
    return [this.host.app, this.host.contextPanel].flatMap((pane) =>
      pane
        ? [
            pane.onDidChangeViewState(() => {
              if (pane.active && pane.viewColumn === vscode.ViewColumn.One)
                this.paneFocusReportedBesideChat = true
            }),
          ]
        : [],
    )
  }

  /**
   * Focuses the main editor and waits until a report proves it.
   * @throws When the learner chose another tab meanwhile, or no report came within {@link PRESENTATION_READY_TIMEOUT_MS}.
   * @example await borrow.take()
   */
  async take(): Promise<void> {
    const { acquireSourceFocus, beforeScopeFocus, signal } = this.request,
      paneInFirstGroup = this.paneInFirstGroup(),
      source = this.borrowedSource?.editor
    const announced = source
      ? this.focusOfSource(source)
      : this.focusOfFirstTab()
    beforeScopeFocus?.(this.usesCitation ? undefined : announced)
    // Created after the check above, which can refuse, so a refusal leaves no view-state listener behind.
    const paneFocusWatches = this.watchPanes()
    const endWatches = (): void => {
      for (const watch of paneFocusWatches) watch.dispose()
    }
    this.host.mainEditorFocusBorrows++
    // How long the probe after the focus command waited; the only time of the borrow that counts against the primary-focus wait.
    let probeElapsedMs = 0
    this.host.firstGroupFrontAtBorrow = undefined
    this.host.borrowedSourceAtMeasurement = undefined
    try {
      if (this.usesCitation) {
        this.assertAcquired = await acquireSourceFocus!()
        this.assertStanding()
        this.assertAcquired()
      } else if (source) {
        this.host.noteBorrowedMeasurementSource(this.borrowedSource)
        await this.host.showTextDocumentNoted(source.document, {
          viewColumn: source.viewColumn,
          preserveFocus: false,
          preview: this.host.isSourceBorrowPreviewTab(source),
        })
        this.assertStanding()
      } else {
        await this.host.executeEditorCommand(
          'workbench.action.focusFirstEditorGroup',
        )
        this.assertStanding()
        if (paneInFirstGroup)
          probeElapsedMs = await this.revealUnlessFocused(paneInFirstGroup)
      }
    } catch (error) {
      // A failed borrow ends its watch; the wait below ends the others.
      endWatches()
      throw error
    }
    // What the borrow left in front of the first group, for a refused change's give-back (row 728).
    this.host.firstGroupFrontAtBorrow = this.host.frontTabOfFirstGroup()
    await waitUntil(
      () => {
        this.assertFirstTabKept()
        return this.hasFocusProof()
      },
      'identifiable primary editor focus',
      // Only the probe after the focus command belongs to the same bound, so a refusal still comes after PRESENTATION_READY_TIMEOUT_MS in all; the time the command, the source show or the citation focus took stays outside it.
      Math.max(0, PRESENTATION_READY_TIMEOUT_MS - probeElapsedMs),
      signal,
    )
      .finally(endWatches)
      .catch((error: unknown) => {
        signal?.throwIfAborted()
        // Only the expired wait is renamed; a learner focus change keeps its own refusal.
        if (this.didLearnerChangeFirstTab) throw error
        throw this.missingReport()
      })
  }

  /** Refuses once another tab came to the front of the first group: group focus preserves its active tab, so a different tab belongs to the learner, not this temporary focus request. @example this.assertFirstTabKept() */
  private assertFirstTabKept(): void {
    if (
      this.usesCitation ||
      !this.first.isIdentifiable ||
      isSameNativeInput(this.first.input, firstEditorGroup()?.activeTab?.input)
    )
      return
    this.didLearnerChangeFirstTab = true
    this.refuseForLearner(
      'The primary editor selection changed during scope measurement; the newer learner focus was preserved.',
    )
  }

  /** Leaves the focus to the learner and ends the measurement. @throws The refusal. @example this.refuseForLearner('…') */
  private refuseForLearner(message: string): never {
    this.host.yieldFocusToLearner()
    throw new Error(message)
  }

  /**
   * Words the refusal of a focus the editor never reported: Cursor never reports primary focus beside a learner's preview tab, so that tab and its remedy are named instead of a bare timeout.
   * @returns The refusal to throw.
   * @example throw this.missingReport()
   */
  private missingReport(): Error {
    const foreignPreview = tabsWithGroups().find(
      ({ group, tab }) =>
        group.viewColumn <= this.mainGroupCount &&
        tab.isPreview &&
        !this.host.isCodebookPaneInput(tab.input) &&
        !this.host.isCapturedSourceInput(tab.input),
    )
    if (!foreignPreview) return this.unreportedFocus()
    return new StudyError(
      'PRESENTATION_UNAVAILABLE',
      foreignPreviewObstacle(
        this.host.editorTabName(foreignPreview.tab),
        foreignPreview.group.viewColumn,
      ),
    )
  }

  /** Words the refusal of a focus no report proved, and writes its report. @example throw this.unreportedFocus() */
  private unreportedFocus(): UnreportedEditorFocusError {
    return new UnreportedEditorFocusError(
      this.host.tellUnreportedEditorFocus(this.armed),
    )
  }

  /**
   * Reveals a pane of the first group with the focus when the focus command had no effect: Cursor 3.27.22 answers the command from the Agent chat with no event at all, and the reveal does move the keyboard there.
   * @param pane - The pane in front of the first group.
   * @returns How long the probe for a report waited.
   * @throws When the learner focused another group meanwhile: their newer focus keeps the keyboard, nothing is revealed and the borrow ends.
   * @example const probeElapsedMs = await this.revealUnlessFocused(pane)
   */
  private async revealUnlessFocused(
    pane: vscode.WebviewPanel,
  ): Promise<number> {
    const probeStartedMs = performance.now()
    // A learner's click into a file of another group moves neither the first group's front tab nor the layout; the active text editor event is the only trace, so it is latched for the probe's length.
    let didLearnerFocusOtherGroup = false
    const learnerFocusWatch = vscode.window.onDidChangeActiveTextEditor(
      (editor) => {
        if (editor && editor.viewColumn !== vscode.ViewColumn.One)
          didLearnerFocusOtherGroup = true
      },
    )
    const didProbeSucceed = await waitUntil(
      () => this.hasFocusProof(),
      'the first group focus command effect',
      PRESENTATION_FOCUS_COMMAND_PROBE_MS,
      this.request.signal,
    )
      .then(
        () => true,
        (probeError: unknown) => {
          // Only the expired probe is answered here; a cancellation or a failed read keeps its own error.
          if (probeError instanceof WaitTimeoutError) return false
          throw probeError
        },
      )
      .finally(() => learnerFocusWatch.dispose())
    if (didLearnerFocusOtherGroup)
      this.refuseForLearner(
        'The primary editor selection changed during scope measurement; the newer learner focus was preserved.',
      )
    // Read whether the probe passed or expired.
    const probeElapsedMs = performance.now() - probeStartedMs
    // The learner may have brought another tab to the front of the first group during the probe; then nothing is revealed, and the wait for the focus refuses for the learner's newer choice.
    const front = firstEditorGroup()?.activeTab?.input
    if (
      !didProbeSucceed &&
      this.host.viewColumnOf(pane) === vscode.ViewColumn.One &&
      front instanceof vscode.TabInputWebview &&
      isCodebookPaneViewType(front.viewType, pane.viewType)
    ) {
      // A learner's change during the probe refuses before the reveal takes the keyboard.
      this.assertStanding()
      this.host.revealPane(pane, vscode.ViewColumn.One, false)
      this.assertStanding()
    }
    return probeElapsedMs
  }

  /**
   * Reads the main editor's layout while it has the keyboard, then gives the keyboard back.
   * @returns The layout with its number of groups.
   * @throws When the read answered for another part, or the learner changed the focus, the text or the selection meanwhile.
   * @example const { count, layout } = await borrow.remeasure()
   */
  async remeasure(): Promise<{ layout: unknown; count: number }> {
    this.assertStanding()
    // The editor's own late return to the Repository Wiki's group beside the borrowed text editor is no learner change (finding 606: right after Study Close).
    const assertFocused = this.host.retainPresentationPlacement(
      'readMainEditorGrid/assertFocused',
      true,
      true,
    )
    const layout = await this.host.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    this.request.assertCurrent()
    assertFocused()
    this.assertAcquired()
    this.assertBorrowedEditorUntouched()
    const count = editorLayoutGroupCount(layout)
    if (count === undefined || count > vscode.window.tabGroups.all.length)
      throw new Error('The primary editor grid could not be measured safely.')
    this.host.assertBorrowedSourceInMeasuredGrid(
      this.borrowedSource,
      this.isSourceReported(),
      count,
      this.armed,
    )
    // Only a moment's pane report proved the focus: the read must have answered for the main editor, so every group beyond its count holds chats only; a read the chat part answered after taking the keyboard back is refused as before.
    if (
      this.paneFocusReportedBesideChat &&
      !this.isFirstGroupFocused() &&
      !this.isPrimaryEditorReported() &&
      !this.isSourceReported() &&
      !this.host.holdsOnlyChatsBeyond(count)
    )
      throw this.unreportedFocus()
    // Return only to a captured editor now proven to belong to this part; never guess a foreign chat/floating focus.
    if (!this.usesCitation) await this.giveBack(count)
    return { layout, count }
  }

  /** Refuses once the learner edited the borrowed file or moved its selection: same-file interaction is newer learner intent too; borrowed focus cannot outlive an edit or cursor selection, in the first group's file or in the captured source (row 740). @example this.assertBorrowedEditorUntouched() */
  private assertBorrowedEditorUntouched(): void {
    const borrowedEditor = this.first.editor ?? this.borrowedSource?.editor
    if (
      !borrowedEditor ||
      (borrowedEditor.document.version === this.borrowed.version &&
        textEditorState(vscode.window.activeTextEditor).selections ===
          this.borrowed.selections)
    )
      return
    this.refuseForLearner(
      `${this.first.editor ? 'The primary editor' : 'The captured source'} content or selection changed during scope measurement; the newer learner focus was preserved.`,
    )
  }

  /**
   * Gives the keyboard back to the Study's pane or the text editor that had it before the borrow; the last step of {@link remeasure}.
   * @param count - How many groups the main editor has.
   * @throws When the learner's document changed meanwhile.
   * @example await this.giveBack(2)
   */
  private async giveBack(count: number): Promise<void> {
    const { documentVersion, editor, panel } = this.previous
    if (panel?.viewColumn !== undefined && panel.viewColumn <= count) {
      await this.giveBackToPane(panel, count)
      return
    }
    // The column the borrowed editor is given back in: its own, or its diff's group's (row 709), within the measured columns or else beyond them, in VS Code's floating window (row 720).
    const column =
      this.host.textEditorColumnOf(editor, count) ??
      this.host.textEditorColumnOf(editor)
    if (!editor || column === undefined) return
    if (editor.document.version !== documentVersion)
      throw new Error(
        'The focused document changed during native scope measurement.',
      )
    if (column <= count) await this.giveBackToEditor(editor, column)
    else if (this.request.keepKeyboardBeyondMain)
      // The caller's layout command acts on the active part, which this give-back would make the floating window; the editor's column is read anew then, since the main editor's new groups move the window's groups to later columns.
      this.returnKeyboardBeyondMain = async (mainGroupCount): Promise<void> => {
        const laterColumn = this.host.textEditorColumnOf(editor)
        if (laterColumn !== undefined)
          await this.giveBackBeyondMain(editor, laterColumn, mainGroupCount)
      }
    else {
      await this.giveBackBeyondMain(editor, column, count)
      this.assertStanding()
    }
  }

  /** Gives the keyboard back to a text editor beyond the measured columns, which is another part's, VS Code's floating window's (row 708). @example await this.giveBackBeyondMain(editor, 3, 2) */
  private giveBackBeyondMain(
    editor: vscode.TextEditor,
    column: number,
    mainGroupCount: number,
  ): Promise<void> {
    return this.host.giveKeyboardBackBeyondMainEditor(
      editor,
      column,
      mainGroupCount,
      this.request.beforeScopeFocus,
      this.request.signal,
    )
  }

  /**
   * Gives the keyboard back to the Study's pane that had it.
   * @param panel - The pane.
   * @param count - How many groups the main editor has.
   * @example await this.giveBackToPane(panel, 2)
   */
  private async giveBackToPane(
    panel: vscode.WebviewPanel,
    count: number,
  ): Promise<void> {
    this.request.beforeScopeFocus?.({
      matchesEditor: () => panel.active,
      matchesGroup: () => {
        const group = vscode.window.tabGroups.activeTabGroup,
          input = group.activeTab?.input,
          kind =
            panel === this.host.app
              ? 'codebook.scopedBrowser'
              : 'codebook.studyContext'
        return (
          group.viewColumn === panel.viewColumn &&
          input instanceof vscode.TabInputWebview &&
          isCodebookPaneViewType(input.viewType, kind)
        )
      },
    })
    this.host.revealPane(panel, undefined, false)
    await waitUntil(
      () =>
        panel.active &&
        // Beside the Agent chat Cursor keeps naming the chat's group after a pane was revealed with focus: the pane's own report is the proof then.
        (vscode.window.tabGroups.activeTabGroup.viewColumn ===
          panel.viewColumn ||
          this.isPaneFocusedBesideChat(count)),
      'retained main editor focus',
      PRESENTATION_READY_TIMEOUT_MS,
      this.request.signal,
    )
    this.assertStanding()
    // The measurement gave the keyboard back itself (row 719).
    this.host.mainEditorFocusReturns++
  }

  /**
   * Gives the keyboard back to the main editor's text editor that had it, with its selection and scroll.
   * @param editor - The text editor before the borrow.
   * @param column - The column it stands in.
   * @throws When its document, or the learner's focus or selection, changed while it was shown again.
   * @example await this.giveBackToEditor(editor, 1)
   */
  private async giveBackToEditor(
    editor: vscode.TextEditor,
    column: number,
  ): Promise<void> {
    const { beforeScopeFocus, signal } = this.request,
      { documentVersion, restoreReading, selections, wasPreview } =
        this.previous,
      retainedSelections = JSON.stringify(selections)
    beforeScopeFocus?.({
      matchesEditor: () => {
        const focused = vscode.window.activeTextEditor
        // Restore only the pre-command document/selection, then retain its later events through the next cold-layout receipt.
        return (
          focused?.document.uri.toString() === editor.document.uri.toString() &&
          focused.document.version === documentVersion &&
          focused.viewColumn === editor.viewColumn &&
          JSON.stringify(focused.selections) === retainedSelections
        )
      },
      matchesGroup: () => {
        const group = vscode.window.tabGroups.activeTabGroup,
          input = group.activeTab?.input,
          uri = editor.document.uri.toString()
        // A side of a diff is back in front of its group as the diff (row 709).
        return (
          group.viewColumn === column &&
          ((input instanceof vscode.TabInputText &&
            input.uri.toString() === uri) ||
            isDiffTabOfDocument(
              input,
              uri,
              Reflect.get(vscode, 'TabInputTextDiff'),
            ))
        )
      },
    })
    const restored = await this.host.showBorrowedTextEditorAgain(
      editor,
      column,
      wasPreview,
      signal,
    )
    this.assertStanding()
    if (editor.document.version !== documentVersion)
      throw new Error(
        'The focused document changed while its native focus was restored.',
      )
    const activeEditor = vscode.window.activeTextEditor
    // Native display and its response are separate; newer input retires the still-unissued selection/reading restoration.
    if (
      activeEditor?.document.uri.toString() !==
        restored.document.uri.toString() ||
      activeEditor.viewColumn !== restored.viewColumn ||
      JSON.stringify(activeEditor.selections) !== retainedSelections ||
      JSON.stringify(restored.selections) !== retainedSelections
    )
      this.refuseForLearner(
        'Native focus or selection changed while the previous editor was restored; the newer learner state was preserved.',
      )
    if (selections) restored.selections = selections
    await restoreReading(restored, signal)
    this.assertStanding()
    // The measurement gave the keyboard back itself (row 719).
    this.host.mainEditorFocusReturns++
  }
}

/**
 * Measures the main editor part before an arrangement or a presentation placement: which groups are its own, and what the other parts (a chat, a floating window) hold, so that an arrangement changes the first and never the second.
 *
 * {@link StudyWorkspace.readMainEditorGrid} makes one for every measurement and runs it inside the layout queue.
 *
 * @example
 * const grid = await new MainEditorMeasurement(this.mainEditorMeasurementHost, request).run()
 */
export class MainEditorMeasurement {
  constructor(
    private readonly host: MainEditorMeasurementHost,
    private readonly request: MainEditorMeasurementRequest,
  ) {}

  /**
   * Reads the grid, through a borrow of the main editor's keyboard when another part may be the active one.
   * @returns The measured grid.
   * @throws When the learner changed the focus, the panes or the groups during the measurement, or the editor answered no valid grid; what {@link assertKeyboardMayMove} throws where the grid cannot be read without the keyboard.
   * @example const grid = await measurement.run()
   */
  async run(): Promise<MainEditorGrid> {
    const { assertCurrent, signal } = this.request
    // A preview the run's own debugger opened would keep Cursor from reporting main-editor focus; keep it before anything is measured.
    await this.host.keepPreviewTabs(signal, 'run stops')
    const initialFocus = this.watchInitialFocus()
    let layout: unknown
    try {
      layout = await this.host.executeEditorCommand<unknown>(
        'vscode.getEditorLayout',
      )
      assertCurrent()
      initialFocus.assertUnchanged()
    } finally {
      initialFocus.dispose()
    }
    const count = editorLayoutGroupCount(layout)
    if (count === undefined || count > vscode.window.tabGroups.all.length)
      throw new Error(
        'The editor did not expose a valid measured grid; existing panes were preserved.',
      )
    if (this.isMainEditorActive(layout, count))
      return this.gridOf(layout, count)
    // A chat's open that may not take the keyboard yet ends here, before the learner's previews are kept for the borrow.
    assertKeyboardMayMove()
    // Cursor reports no focus of the main editor beside any preview, so the learner's are kept before the focus is borrowed.
    await this.host.keepPreviewsForPanes(signal)
    assertCurrent()
    const borrow = new MainEditorFocusBorrow(this.host, this.request, count)
    await borrow.take()
    const measured = await borrow.remeasure()
    borrow.assertStanding()
    return this.gridOf(measured.layout, measured.count, borrow)
  }

  /**
   * Remembers learner departures during the first, passive read, even if the original tab is active again when its response arrives.
   * @returns The check to ask once the read answered, and the end of the watch.
   * @example const initialFocus = this.watchInitialFocus()
   */
  private watchInitialFocus(): {
    assertUnchanged: () => void
    dispose: () => void
  } {
    const assertInitial = this.host.retainPresentationPlacement(
      'readMainEditorGrid/assertInitial',
    )
    const initialInput = vscode.window.tabGroups.activeTabGroup.activeTab?.input
    const initialWebview =
      initialInput instanceof vscode.TabInputWebview
        ? initialInput.viewType
        : undefined
    let initialFocusError: unknown
    const retainInitial = (): void => {
      if (initialFocusError !== undefined) return
      try {
        assertInitial()
      } catch (error) {
        initialFocusError = error
      }
    }
    const initialChanges = [
      vscode.window.tabGroups.onDidChangeTabs((event) => {
        // Verified wrapper refresh has no close event; a new lookalike is a different learner-owned tab.
        if (
          initialWebview !== undefined &&
          event.closed.some(
            (tab) =>
              tab.input instanceof vscode.TabInputWebview &&
              tab.input.viewType === initialWebview,
          )
        )
          initialFocusError ??= new Error(
            'Native pane, group or focus changed while presentation waited; the original webview tab was closed.',
          )
        retainInitial()
      }),
      vscode.window.tabGroups.onDidChangeTabGroups(retainInitial),
      vscode.window.onDidChangeActiveTextEditor(retainInitial),
    ]
    return {
      assertUnchanged: (): void => {
        if (initialFocusError !== undefined) throw initialFocusError
        assertInitial()
      },
      dispose: (): void => {
        for (const subscription of initialChanges) subscription.dispose()
      },
    }
  }

  /**
   * Says whether the first read answered for the main editor. A single part accounts for every group. With multiple parts, TabGroups.activeTabGroup alone can be stale; the file in front of any measured main column as the active text editor proves the main editor the active part, so a borrow would only take that file's keyboard to the first group and show it again (rows 655 and 663).
   * @param layout - The layout the editor answered.
   * @param count - How many groups it has.
   * @returns `true` when no borrow is needed.
   * @example if (this.isMainEditorActive(layout, count)) …
   */
  private isMainEditorActive(layout: unknown, count: number): boolean {
    if (count >= vscode.window.tabGroups.all.length) return true
    const receipt = this.host.layoutReceipt
    // A retained measured grid plus native focus proves its part without a primary-webview focus echo overtaking restoration.
    const isRetainedGridFocused =
      receipt !== undefined &&
      receipt.signature === JSON.stringify(layout) &&
      this.host.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all) &&
      this.host.hasMainEditorFocus(count)
    return (
      isRetainedGridFocused ||
      this.host.hasMainEditorFocus(vscode.ViewColumn.One) ||
      this.host.isActiveTextEditorInFrontOfGroup(count)
    )
  }

  /**
   * Tells the main editor's groups from the other parts' and arms the checks an arrangement asks; the last step of {@link run}.
   * @param layout - The measured layout.
   * @param count - How many groups the main editor has.
   * @param borrow - The borrow the measurement needed, if any.
   * @returns The measured grid.
   * @throws When the columns do not tell the parts apart.
   * @example return this.gridOf(layout, 2)
   */
  private gridOf(
    layout: unknown,
    count: number,
    borrow?: MainEditorFocusBorrow,
  ): MainEditorGrid {
    const groups = [...vscode.window.tabGroups.all],
      separateParts = count < groups.length
    // View columns address the measured main part; API collection order is not a membership or ownership receipt. Every editor lists its groups in the order they were made, so a column opened at the left comes last.
    const ordered = groups.toSorted(
      (left, right) => left.viewColumn - right.viewColumn,
    )
    if (
      separateParts &&
      ordered.some(
        (group, index) => group.viewColumn !== index + vscode.ViewColumn.One,
      )
    )
      throw new Error(
        'The editor did not expose unambiguous primary group columns; existing panes were preserved.',
      )
    // Without another part every group is the main editor's; Cursor 3.36.6 leaves its chat's part out of the list.
    const mainGroups = separateParts
      ? ordered.filter((group) => group.viewColumn <= count)
      : ordered
    this.host.rememberKnownMainEditorGroups(mainGroups)
    const outside = separateParts
      ? ordered.filter((group) => group.viewColumn > count)
      : []
    const outsideOffsets = outside.map((group) => group.viewColumn - count)
    const outsideContents = contentsOf(outside),
      assertPlacement = this.host.retainPresentationPlacement(
        'readMainEditorGrid/assertPlacement',
      ),
      assertAcquired = borrow?.assertAcquired ?? ((): void => {})
    return {
      layout,
      groups: mainGroups,
      assertUnchanged: (): void => {
        assertPlacement()
        assertAcquired()
      },
      assertFocused: assertAcquired,
      returnKeyboardBeyondMain:
        borrow?.returnKeyboardBeyondMain ?? (async (): Promise<void> => {}),
      preservesOtherParts: (mainCount) => {
        const currentOutside = vscode.window.tabGroups.all
          .filter((group) => group.viewColumn > mainCount)
          .toSorted((left, right) => left.viewColumn - right.viewColumn)
        return (
          vscode.window.tabGroups.all.length === mainCount + outside.length &&
          contentsOf(currentOutside) === outsideContents &&
          currentOutside.every(
            (group, index) =>
              group.viewColumn === mainCount + outsideOffsets[index]!,
          )
        )
      },
    }
  }
}
