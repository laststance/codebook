import * as vscode from 'vscode'

import {
  HIDDEN_SIDE_BAR_MIN_GAIN_PX,
  PRESENTATION_READY_TIMEOUT_MS,
} from '../constants'
import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { editorAreaWidthPx } from '../utils/editorAreaWidthPx'
import { editorLayoutGroupCount } from '../utils/editorLayoutGroupCount'
import { isSameEditorLayoutShape } from '../utils/isSameEditorLayoutShape'
import { maximizedEditorAreaWidthPx } from '../utils/maximizedEditorAreaWidthPx'

import type { MaximizedReadHost } from './maximizedReadHost'

/**
 * Gives a Read or an Enlarge the whole editor area: it measures the side bars and the group sizes, maximizes the pane's group, and shows the side bars again at the end.
 *
 * {@link StudyWorkspace.readStudyPane} and {@link StudyWorkspace.enlargePresentationPanel} call it; {@link StudyWorkspace.close} ends what is still on.
 *
 * @example
 * private readonly maximizedRead = new MaximizedRead(createMaximizedReadHost(this))
 */
export class MaximizedRead {
  constructor(private readonly host: MaximizedReadHost) {}

  /** What {@link rememberSideBarsBeforeRead} and {@link rememberAuxiliaryBarAtRead} measured when a Read began, for {@link showSideBarsHiddenByRead}. `undefined` while no reading is pending, and during a reading whose editor area gave no width at all: {@link maximizeForRead} then hides no side bar. */
  sideBarsBeforeRead?: {
    /** Whether the primary side bar is shown again when the reading ends: it was open before the Read, or the measurement hid it and the read after that gave no width. */
    primaryVisible: boolean
    /** The editor area's width without the primary side bar; `undefined` when that read gave none: the reading then hides no other bar and shows only the primary one again. */
    widthWithoutPrimaryPx?: number
    /** Whether the secondary side bar was open before the Read, from the editor area the Read's maximization left; `undefined` when that read gave no width, and {@link sideBarShowCommands} measures it when the reading ends. */
    auxiliaryVisible?: boolean
  }

  /**
   * Measures which side bars are open before {@link maximizeForRead} maximizes a pane, and hides the primary one for that measurement.
   * The editor's maximize command hides both side bars and no command of the editor brings them back when the maximization ends; the extension API does not say which bars are open. The editor area between the bars tells it: the area grows when a bar is hidden. The primary side bar is hidden here, which the maximize command would do next anyway, and the area is read before and after; {@link rememberAuxiliaryBarAtRead} reads it once more when the maximization has hidden the secondary bar too.
   * @returns The main editor's layout as it was read before anything was hidden, kept as {@link StudyWorkspace.layoutBeforeReading} ({@link isMainEditorLayout}; `undefined` when the read failed or another editor part may have answered). By then {@link sideBarsBeforeRead} holds the measurement; or it is `undefined` because the editor area gave no width (a grid whose top level is rows, as in the live and the replay arrangement), and no bar is hidden for a measurement that cannot be made; or, when the read after hiding the primary side bar gave no width, a record without that width that shows the primary side bar again when the reading ends, because the measurement hid it and cannot tell whether it was open.
   * @example
   * ```ts
   * await this.rememberSideBarsBeforeRead() // sideBarsBeforeRead => { primaryVisible: true, widthWithoutPrimaryPx: 874 } for columns of 363 + 297 beside a side bar of 214
   * ```
   */
  async rememberSideBarsBeforeRead(): Promise<unknown> {
    this.sideBarsBeforeRead = undefined
    const layout = await this.host.readEditorLayout()
    const widthPx = editorAreaWidthPx(layout)
    // The same read tells the sizes of the groups before the reading, for a Read that has to begin with the editor's Expand.
    const layoutBeforeRead = this.isMainEditorLayout(layout)
      ? layout
      : undefined
    // Without a width nothing can be compared: the primary side bar stays as the learner has it.
    if (widthPx === undefined) return layoutBeforeRead
    await this.host
      .executeEditorCommand('workbench.action.closeSidebar')
      .then(undefined, () => undefined)
    const widthWithoutPrimaryPx = await this.readEditorAreaWidthPx()
    // The measurement hid the primary side bar and cannot tell whether it was open: the end of the reading shows it again rather than leave the learner's bar away.
    if (widthWithoutPrimaryPx === undefined) {
      this.sideBarsBeforeRead = { primaryVisible: true }
      return layoutBeforeRead
    }
    this.sideBarsBeforeRead = {
      primaryVisible: this.hasSideBarGain(widthWithoutPrimaryPx, widthPx),
      widthWithoutPrimaryPx,
    }
    return layoutBeforeRead
  }

  /**
   * Says whether an answer of the editor's layout read is the main editor's and not another editor part's; asked by {@link rememberSideBarsBeforeRead} before a layout is kept for the end of a reading and by {@link StudyWorkspace.giveGroupSizesBackAfterExpand} before one is applied.
   * The editor answers a layout read, and applies a layout, for the editor part that has the focus (Cursor's Agent chat as a tab has a part of its own): a layout noted or applied there would give that part the main editor's groups.
   * @param layout - What `vscode.getEditorLayout` answered.
   * @returns `true` when the layout counts exactly the groups the editor's tab model names (one editor part), and when the main editor is known to have the focus ({@link MeasurementBorrow.hasMainEditorFocus}); `false` otherwise, and for an answer that is no layout.
   * @example this.isMainEditorLayout({ orientation: 1, groups: [{ size: 344 }, { size: 343 }] }) // => true in VS Code with two editor groups
   */
  isMainEditorLayout(layout: unknown): boolean {
    const count = editorLayoutGroupCount(layout)
    return (
      count !== undefined &&
      (count === vscode.window.tabGroups.all.length ||
        this.host.hasMainEditorFocus(count))
    )
  }

  /**
   * Says whether the editor's groups are still those a layout was noted for, in the main editor; asked by {@link StudyWorkspace.giveGroupSizesBackAfterExpand} before it applies that layout.
   * @param before - The main editor's layout as it was noted before a reading.
   * @param now - What the editor's layout read answers now.
   * @returns `true` when the answer of now is the main editor's ({@link isMainEditorLayout}) and names the same groups in the same splits ({@link isSameEditorLayoutShape}); `false` when another editor part may have answered and when a group was opened, closed or moved since.
   * @example this.hasMainEditorGroupsOf({ orientation: 1, groups: [{ size: 344 }, { size: 343 }] }, { orientation: 1, groups: [{ size: 617 }, { size: 70 }] }) // => true
   */
  hasMainEditorGroupsOf(before: unknown, now: unknown): boolean {
    return this.isMainEditorLayout(now) && isSameEditorLayoutShape(before, now)
  }

  /**
   * Measures whether the secondary side bar was open before a Read, right after the Read's maximize command hid it; called by {@link StudyWorkspace.beginReadingMaximized} once for each reading that hid both bars.
   * The editor area is read at the Read itself and compared with its width without the primary side bar a moment before, so a window the learner resizes during the reading does not count as a side bar. That read goes through the maximized layout, in which the editor answers every hidden group with the width it had while visible: only the widest column, which is the maximized group's and has the whole area, is read ({@link readMaximizedEditorAreaWidthPx}).
   * @returns Once {@link sideBarsBeforeRead} says whether the secondary bar was open; left without that answer when the area gave no width, and {@link sideBarShowCommands} measures it when the reading ends.
   * @example
   * ```ts
   * await this.rememberAuxiliaryBarAtRead() // sideBarsBeforeRead.auxiliaryVisible => true for an area of 1335 that was 874 without the primary side bar
   * ```
   */
  async rememberAuxiliaryBarAtRead(): Promise<void> {
    const before = this.sideBarsBeforeRead
    // Only a reading whose maximization hid both bars has a secondary bar to measure.
    if (before?.widthWithoutPrimaryPx === undefined) return
    const maximizedWidthPx = await this.readMaximizedEditorAreaWidthPx()
    if (maximizedWidthPx === undefined) return
    before.auxiliaryVisible = this.hasSideBarGain(
      maximizedWidthPx,
      before.widthWithoutPrimaryPx,
    )
  }

  /**
   * Reads the width of the editor area while the Read's maximization is on, for {@link rememberAuxiliaryBarAtRead}.
   * @returns The width {@link maximizedEditorAreaWidthPx} finds in the widest column of the layout, or `undefined` when the layout has no columns at its top level or the read failed.
   * @example
   * ```ts
   * const maximizedWidthPx = await this.readMaximizedEditorAreaWidthPx() // => 1335 for a maximized Application group in a window of that width with both side bars hidden
   * ```
   */
  private async readMaximizedEditorAreaWidthPx(): Promise<number | undefined> {
    return maximizedEditorAreaWidthPx(
      await this.host
        .executeEditorCommand<unknown>('vscode.getEditorLayout')
        .then(undefined, () => undefined),
    )
  }

  /**
   * Maximizes the active editor group for a Read; called by {@link StudyWorkspace.readStudyPane} once the pane to read has the focus.
   * A reading whose side bars were measured uses the editor's command that also hides both bars, and its end shows the hidden ones again. A reading without a measurement leaves the side bars as they are, because a bar hidden then could not be told from one the learner keeps closed: Expand ends an earlier maximization, and the toggle then maximizes the active group between the bars.
   * @param assertReadFocus - Throws when the learner or the window took the focus from the pane being read; asked after each step that can let it happen.
   * @returns Once the editor answered the maximize command.
   * @throws What `assertReadFocus` throws, and a rejection of the editor's maximize command; when this Read would have begun the reading, the side bar its measurement hid is shown again first.
   * @example
   * ```ts
   * await this.maximizeForRead(assertReadFocus) // three-pane columns: both side bars hidden; live or replay rows: the side bars stay
   * ```
   */
  async maximizeForRead(assertReadFocus: () => void): Promise<void> {
    // Which side bars are open is measured once per reading; from then on the reading is ended by Restore or Close, which show the hidden ones again.
    if (this.host.maximizedByRead) {
      await this.maximizeActiveGroupForRead(assertReadFocus)
      return
    }
    await this.host.beginReadingMaximized(assertReadFocus)
  }

  /**
   * Runs the editor commands that maximize the active group for a Read; called by {@link StudyWorkspace.beginReadingMaximized} once the side bars were measured or found unmeasurable, and by {@link maximizeForRead} for a Read during a reading.
   * @param assertReadFocus - Throws when the learner or the window took the focus from the pane being read.
   * @returns Once the editor answered: both side bars hidden for a reading whose primary side bar was measured ({@link sideBarsBeforeRead} with its width), or the side bars left as they are after Expand and the maximize toggle.
   * @throws What `assertReadFocus` throws, and a rejection of an editor command.
   * @example
   * ```ts
   * await this.maximizeActiveGroupForRead(assertReadFocus)
   * ```
   */
  async maximizeActiveGroupForRead(assertReadFocus: () => void): Promise<void> {
    // A measured reading hides both side bars with the group's maximization; one whose measurement failed after hiding the primary bar leaves the secondary bar alone.
    if (this.sideBarsBeforeRead?.widthWithoutPrimaryPx !== undefined) {
      await this.host.executeEditorCommand(
        'workbench.action.maximizeEditorHideSidebar',
      )
      return
    }
    // Expand ends an earlier maximization, which the editor does not report, and leaves every other group at its minimum size: the sizes the reading began with are kept, to be given back when it ends.
    await this.host.expandKeepingGroupSizes(this.host.layoutBeforeReading)
    await this.maximizeAfterExpand(assertReadFocus, async () => {
      assertReadFocus()
      await this.host.executeEditorCommand(
        'workbench.action.toggleMaximizeEditorGroup',
      )
    })
  }

  /**
   * Ends a maximization of the reader's with the editor's Expand and keeps the sizes of before; called by the live branch of {@link StudyWorkspace.admitPresentation} and by {@link PresentationGuards.restoreStudyArrangement} before they arrange, and by {@link StudyWorkspace.endEnlargementAtClose} where the editor will not end the maximization by itself.
   * A reading that hid the side bars maximized without resizing a group, so this Expand is the first that takes sizes: the layout the reading began with is kept for {@link StudyWorkspace.giveGroupSizesBackAfterExpand}, which a Restore runs where its arrangement applied nothing and a Close before it closes the panes. After a Read or an Enlarge that began with Expand the sizes are kept already. Without a reading and without kept sizes (a group the learner maximized by hand) nothing can be kept: the editor does not answer the sizes of before a maximization.
   * @returns Once the editor answered the Expand.
   * @throws A rejection of the editor's Expand.
   * @example await this.expandToEndMaximization()
   */
  async expandToEndMaximization(): Promise<void> {
    await this.host.expandKeepingGroupSizes(
      this.host.maximizedByRead ? this.host.layoutBeforeReading : undefined,
    )
  }

  /**
   * Runs the steps of a Read or an Enlarge that follow its Expand and end in the maximize toggle, and gives the groups their sizes back when one of them fails; called by {@link maximizeActiveGroupForRead} and {@link StudyWorkspace.enlargePresentationPanel} right after {@link StudyWorkspace.expandKeepingGroupSizes}.
   * A Read or an Enlarge that is refused there leaves the groups at the sizes the Expand gave them, with nothing maximized and nothing that would end later.
   * @param assertUnchanged - Throws when the learner or the window took the focus or changed the panes since the caller began; a learner who did keeps the groups as they are, and the sizes stay kept for the next Restore or the Close.
   * @param maximize - The caller's steps after its Expand.
   * @returns Once the steps are done.
   * @throws What a step throws, after the sizes were given back or left kept.
   * @example await this.maximizeAfterExpand(assertReadFocus, async () => { await this.host.executeEditorCommand('workbench.action.toggleMaximizeEditorGroup') })
   */
  async maximizeAfterExpand(
    assertUnchanged: () => void,
    maximize: () => Promise<void>,
  ): Promise<void> {
    try {
      await maximize()
    } catch (error) {
      await this.host
        .giveGroupSizesBackAfterExpand(assertUnchanged)
        .catch(() => undefined)
      throw error
    }
  }

  /**
   * Finds the layout an Enlarge keeps as the sizes of before its Expand; asked by {@link StudyWorkspace.enlargePresentationPanel} once the pane to enlarge has the focus.
   * @param confirmedLayout - What the Enlarge read of a confirmed arrangement ({@link MeasurementBorrow.readPassivePresentationLayout}), `undefined` without one.
   * @returns What is kept already, when an earlier Read or Enlarge is still owed for. During a reading, the layout the reading began with ({@link StudyWorkspace.layoutBeforeReading}): the grid is maximized then and answers other sizes. Otherwise the layout the Enlarge read, or the editor's layout read now when it is the main editor's ({@link readMainEditorLayout}); `undefined` when it is not or the read failed.
   * @example const layoutBefore = await this.groupSizesBeforeEnlarge(before)
   */
  async groupSizesBeforeEnlarge(confirmedLayout: unknown): Promise<unknown> {
    if (this.host.groupSizesBeforeExpand !== undefined)
      return this.host.groupSizesBeforeExpand
    if (this.host.maximizedByRead) return this.host.layoutBeforeReading
    return confirmedLayout ?? (await this.readMainEditorLayout())
  }

  /**
   * Reads the editor's layout and keeps it only when it is the main editor's; asked by {@link groupSizesBeforeEnlarge} for an Enlarge that read no confirmed arrangement.
   * @returns What `vscode.getEditorLayout` answered when {@link isMainEditorLayout} holds for it; `undefined` when another editor part may have answered or the read failed.
   * @example const layout = await this.readMainEditorLayout() // => { orientation: 1, groups: [{ size: 344 }, { size: 343 }] }
   */
  private async readMainEditorLayout(): Promise<unknown> {
    const layout = await this.host.readEditorLayout()
    return this.isMainEditorLayout(layout) ? layout : undefined
  }

  /**
   * Says, when a presentation change is admitted and before any of its effects, whether the learner is known to type where the keyboard is: the Study pane's own report, or a fresh sign of the learner's hand in the active text editor ({@link PreparationKeyboard.knowsLearnersPlace}); asked by the live branch of {@link StudyWorkspace.admitPresentation} and by {@link PresentationGuards.restoreStudyArrangement} for {@link PresentationGuards.endReadForAdmission}, and by {@link PresentationGuards.arrangeComposition} and {@link PresentationGuards.restoreStudyArrangement} for an agent's selection (row 613).
   * @returns `true` for such a report or sign; `false` otherwise, also for the Application pane, whose page sends no report.
   * @example this.knowsKeyboardPlaceAtAdmission() // => true while the Study pane reports its keyboard
   */
  knowsKeyboardPlaceAtAdmission(): boolean {
    return this.host.knowsLearnersPlace(
      [this.host.app, this.host.contextPanel].find((panel) => panel?.active),
    )
  }

  /**
   * Shows the side bars again that a Read's maximize command hid, when Codebook ends that maximization; called after `workbench.action.minimizeOtherEditors` by {@link PresentationGuards.endReadForAdmission} (the live branch of {@link StudyWorkspace.admitPresentation} and {@link PresentationGuards.restoreStudyArrangement}), {@link StudyWorkspace.enlargePresentationPanel} and {@link StudyWorkspace.close}, and by {@link StudyWorkspace.beginReadingMaximized} for a Read that was refused after its measurement.
   * Only the bars {@link sideBarShowCommands} names are shown: those that were open before the Read, and the primary one when the learner opened it during the reading. A reading without a measurement hid no bar and shows none. The editor's commands that show a bar leave an open bar as it is and give the bar the keyboard, which the active editor group gets back. They do so in a window without the focus too, and beside a chat that had the keyboard as a tab of another editor part: {@link StudyWorkspace.close} settles both ({@link StudyWorkspace.endEnlargementAtClose}).
   * @returns `true` when a bar was shown and the active editor group focused again, `false` when no Read's measurement was pending or no bar is to be shown.
   * @example
   * ```ts
   * await this.host.executeEditorCommand('workbench.action.minimizeOtherEditors')
   * this.host.maximizedByRead = false
   * await this.showSideBarsHiddenByRead()
   * ```
   */
  async showSideBarsHiddenByRead(): Promise<boolean> {
    const before = this.sideBarsBeforeRead
    if (!before) return false
    this.sideBarsBeforeRead = undefined
    const showCommands = await this.sideBarShowCommands(before)
    const run = (command: string): Thenable<unknown> =>
      this.host.executeEditorCommand(command).then(undefined, () => undefined)
    for (const command of showCommands) await run(command)
    if (!showCommands.length) return false
    await run('workbench.action.focusActiveEditorGroup')
    return true
  }

  /**
   * Says whether the editor area grew by a hidden side bar between two reads; asked by {@link rememberSideBarsBeforeRead}, {@link rememberAuxiliaryBarAtRead} and {@link sideBarShowCommands}.
   * @param widerPx - The editor area's width that is expected to be the wider one, `undefined` when it could not be read.
   * @param narrowerPx - The width it is compared with, `undefined` when it could not be read.
   * @returns `true` when the first width exceeds the second by more than {@link HIDDEN_SIDE_BAR_MIN_GAIN_PX}; `false` when it does not, and when either width is unknown.
   * @example this.hasSideBarGain(874, 660) // => true
   */
  hasSideBarGain(
    widerPx: number | undefined,
    narrowerPx: number | undefined,
  ): boolean {
    return (
      widerPx !== undefined &&
      narrowerPx !== undefined &&
      widerPx - narrowerPx > HIDDEN_SIDE_BAR_MIN_GAIN_PX
    )
  }

  /**
   * Lists the editor commands that show the side bars a Read hid, in the order {@link showSideBarsHiddenByRead} runs them: the secondary bar first, then the primary one.
   * What the Read measured decides without another read: the secondary bar measured at the Read ({@link rememberAuxiliaryBarAtRead}), and the primary bar alone for a reading whose measurement failed after hiding it. Only when the secondary bar could not be measured at the Read is the editor area read now: the secondary bar was open when the area is wider than it was without the primary bar alone. An area that did not grow says nothing while the learner may have opened a bar during the reading, which takes that width away again: {@link sideBarsHiddenAtSecondLook} then hides the primary bar once more and reads the area again, which tells both whether the secondary bar is still hidden and whether the primary one was open.
   * @param before - What {@link rememberSideBarsBeforeRead} and {@link rememberAuxiliaryBarAtRead} measured.
   * @returns One command for each bar that was open before the Read and for a primary bar the learner opened during it; an empty list when both were closed. A bar whose state could not be measured is left out, except the primary bar the measurement itself hid.
   * @example
   * ```ts
   * await this.sideBarShowCommands({ primaryVisible: true, widthWithoutPrimaryPx: 874, auxiliaryVisible: false }) // => ['workbench.action.focusSideBar']
   * await this.sideBarShowCommands({ primaryVisible: true }) // => ['workbench.action.focusSideBar'] after a measurement that failed once it had hidden the primary bar
   * ```
   */
  private async sideBarShowCommands(
    before: NonNullable<MaximizedRead['sideBarsBeforeRead']>,
  ): Promise<string[]> {
    // A reading whose measurement failed after hiding the primary bar left the secondary bar as it was.
    if (before.widthWithoutPrimaryPx === undefined)
      return this.commandsShowingSideBars({
        auxiliary: false,
        primary: before.primaryVisible,
      })
    // Measured at the Read, the secondary bar's state does not depend on the window's width now.
    if (before.auxiliaryVisible !== undefined)
      return this.commandsShowingSideBars({
        auxiliary: before.auxiliaryVisible,
        primary: before.primaryVisible,
      })
    const widthPx = await this.readEditorAreaWidthPx()
    // A wider area says that the secondary bar was open and is still hidden; anything else needs a second look.
    const hidden = this.hasSideBarGain(widthPx, before.widthWithoutPrimaryPx)
      ? { auxiliary: true, primary: before.primaryVisible }
      : await this.sideBarsHiddenAtSecondLook(before, widthPx)
    return this.commandsShowingSideBars(hidden)
  }

  /**
   * Names the editor commands that show the given side bars, in the order {@link showSideBarsHiddenByRead} runs them: the secondary bar first, then the primary one; called by {@link sideBarShowCommands} once it knows which bars a Read hid.
   * @param hidden - Which bars are to be shown again.
   * @returns One command for each bar to show; an empty list when neither is.
   * @example
   * ```ts
   * this.commandsShowingSideBars({ auxiliary: true, primary: false }) // => ['workbench.action.focusAuxiliaryBar']
   * ```
   */
  private commandsShowingSideBars(hidden: {
    auxiliary: boolean
    primary: boolean
  }): string[] {
    return [
      ...(hidden.auxiliary ? ['workbench.action.focusAuxiliaryBar'] : []),
      ...(hidden.primary ? ['workbench.action.focusSideBar'] : []),
    ]
  }

  /**
   * Hides the primary side bar once more and measures again which bars are to be shown, for {@link sideBarShowCommands} when the editor area did not grow since the Read: the secondary bar was closed then, or a bar the learner opened during the reading takes the gained width away.
   * @param before - What {@link rememberSideBarsBeforeRead} measured.
   * @param widthPx - The editor area's width at the end of the reading, `undefined` when it could not be read.
   * @returns `auxiliary`: whether the secondary bar was open before the Read and is hidden still; `primary`: whether the primary bar was open before the Read or was opened by the learner during it (and hidden by this look). Without a width only the primary bar's measured state is known, and the secondary bar is left alone.
   * @example
   * ```ts
   * await this.sideBarsHiddenAtSecondLook({ primaryVisible: false, widthWithoutPrimaryPx: 1035 }, 1035) // => { auxiliary: true, primary: true } after the learner opened a primary bar as wide as the secondary one
   * ```
   */
  private async sideBarsHiddenAtSecondLook(
    before: NonNullable<MaximizedRead['sideBarsBeforeRead']>,
    widthPx: number | undefined,
  ): Promise<{ auxiliary: boolean; primary: boolean }> {
    if (widthPx === undefined)
      return { auxiliary: false, primary: before.primaryVisible }
    await this.host
      .executeEditorCommand('workbench.action.closeSidebar')
      .then(undefined, () => undefined)
    const widthWithoutPrimaryPx = await this.readEditorAreaWidthPx()
    return {
      auxiliary: this.hasSideBarGain(
        widthWithoutPrimaryPx,
        before.widthWithoutPrimaryPx,
      ),
      primary:
        before.primaryVisible ||
        this.hasSideBarGain(widthWithoutPrimaryPx, widthPx),
    }
  }

  /**
   * Reads the width of the editor area for {@link rememberSideBarsBeforeRead} and {@link sideBarShowCommands}.
   * @returns The width {@link editorAreaWidthPx} finds in the editor's layout, or `undefined` when the layout has no columns at its top level or the read failed.
   * @example
   * ```ts
   * const widthPx = await this.readEditorAreaWidthPx() // => 660 for the three-pane Study layout between Cursor's two side bars
   * ```
   */
  async readEditorAreaWidthPx(): Promise<number | undefined> {
    return editorAreaWidthPx(await this.host.readEditorLayout())
  }

  /**
   * Fronts the captured source with the keyboard for {@link StudyWorkspace.readStudyPane}: an existing native tab is shown again without a selection, so a learner's cursor and scroll stay in place.
   * @param signal - The Read's cancellation.
   * @param assertReadFocus - Refuses once the work window lost the focus.
   * @param assertPlacement - Refuses once a pane moved.
   * @throws When the source is not visible in its native pane afterwards.
   * @example await this.readCapturedSource(readSignal, assertReadFocus, assertPlacement)
   */
  async readCapturedSource(
    signal: AbortSignal,
    assertReadFocus: () => void,
    assertPlacement: () => void,
  ): Promise<void> {
    const sourceColumn = this.host.studyPanePositions().sourceColumn
    if (this.host.sourceReady() && this.host.sourceUri && sourceColumn) {
      // Reopen the existing native tab without a selection so a learner's cursor and scroll stay in place.
      const originalTab = this.host.trackFocusedStudyPane(false)
      let document: vscode.TextDocument
      try {
        document = await vscode.workspace.openTextDocument(this.host.sourceUri)
        assertReadFocus()
        originalTab.assertCurrent()
        assertPlacement()
      } finally {
        originalTab.dispose()
      }
      await this.host.showTextDocumentNoted(document, {
        viewColumn: sourceColumn,
        preserveFocus: false,
        preview: false,
      })
      assertReadFocus()
    } else {
      assertReadFocus()
      await this.host.renderSelection(false, false, signal)
      assertReadFocus()
    }
    if (
      !this.host.sourceReady() ||
      vscode.window.activeTextEditor?.document.uri.toString() !==
        this.host.sourceUri?.toString()
    )
      throw new StudyError(
        'EVIDENCE_UNAVAILABLE',
        'The selected captured source is not visible in its native pane.',
      )
  }

  /**
   * Fronts the Application or the Study pane with the keyboard for {@link StudyWorkspace.readStudyPane}. At minimum widths the offscreen webview cannot acknowledge inner focus until its owned tab is maximized.
   * @param region - The pane.
   * @param signal - The Read's cancellation.
   * @param assertReadFocus - Refuses once the work window lost the focus.
   * @throws When the pane is closed or does not come to the front.
   * @example await this.frontPaneForRead('app', readSignal, assertReadFocus)
   */
  async frontPaneForRead(
    region: 'app' | 'context',
    signal: AbortSignal,
    assertReadFocus: () => void,
  ): Promise<void> {
    const panel = region === 'app' ? this.host.app : this.host.contextPanel
    if (!panel)
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'The requested Study pane is unavailable. Open Study and try again.',
      )
    const kind =
      region === 'app' ? 'codebook.scopedBrowser' : 'codebook.studyContext'
    assertReadFocus()
    this.host.revealPane(panel, undefined, false)
    await waitUntil(
      () => {
        const group = vscode.window.tabGroups.activeTabGroup,
          input = group.activeTab?.input
        return (
          group.viewColumn === panel.viewColumn &&
          this.host.isCodebookPaneInput(input, kind) &&
          panel.visible
        )
      },
      'owned Study pane tab',
      PRESENTATION_READY_TIMEOUT_MS,
      signal,
    )
  }

  /**
   * Names an opaque reading tab across wrapper refreshes for {@link readingFocusOrigin}.
   * @param group - The native group containing the tab.
   * @param tab - Its selected tab, when one exists.
   * @returns Its position, label and state, or undefined without a selected tab.
   * @example const key = this.readingTabKey(group, group.activeTab)
   */
  readingTabKey(
    group: vscode.TabGroup,
    tab: vscode.Tab | undefined,
  ): string | undefined {
    if (!tab) return undefined
    return JSON.stringify([
      group.viewColumn,
      group.tabs.indexOf(tab),
      tab.label,
      tab.isDirty,
      tab.isPreview,
      tab.isPinned,
    ])
  }

  /**
   * Captures the logical opaque tab before Read borrows focus; used by {@link StudyWorkspace.readStudyPane} and {@link StudyWorkspace.trackFocusedStudyPane}.
   * @returns The existing group identity and opaque-tab key; known native inputs have no fallback key.
   * @example const origin = this.readingFocusOrigin()
   */
  readingFocusOrigin() {
    const group = vscode.window.tabGroups.activeTabGroup
    const tab = group.activeTab
    const opaque =
      tab !== undefined &&
      ![vscode.TabInputText, vscode.TabInputWebview].some(
        (inputType) => tab.input instanceof inputType,
      )
    return {
      opaque,
      groupIdentity: this.host.editorGroupIdentities.get(group),
      tabKey: opaque ? this.readingTabKey(group, tab) : undefined,
    }
  }
}
