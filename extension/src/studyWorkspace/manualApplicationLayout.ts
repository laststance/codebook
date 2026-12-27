import * as vscode from 'vscode'

import type { PresentationIntent } from '../presentationSchemas'
import type { StudyWorkspace } from '../studyWorkspace'
import { editorLayoutGroupCount } from '../utils/editorLayoutGroupCount'
import { hasGroupAtMinimumSize } from '../utils/hasGroupAtMinimumSize'
import { isCollapsedEditorLayout } from '../utils/isCollapsedEditorLayout'
import { isProportionalEditorLayout } from '../utils/isProportionalEditorLayout'
import { spaceGroupsAtOneSize } from '../utils/spaceGroupsAtOneSize'

import { isKeyboardWithheld } from './chatOpenKeyboard'
import type { ManualApplicationLayoutHost } from './manualApplicationLayoutHost'
import type { RecordedSourceReturn } from './support'

/**
 * Recognizes the layout the learner arranged by hand for the Application and its source, keeps it when the Study workspace opens again, and spaces it where a group got too small.
 *
 * {@link StudyArrangement} asks it before it measures, and a replay that opens into standing panes; Reset Application Layout ends it. It has no field of its own.
 *
 * @example
 * private readonly manualApplicationLayout = new ManualApplicationLayout(createManualApplicationLayoutHost(this))
 */
export class ManualApplicationLayout {
  constructor(private readonly host: ManualApplicationLayoutHost) {}

  /** Reports whether an Enlarge or Read maximization state owns the current editor sizes, so manual-layout preservation must not overwrite or adopt expanded sizes. */
  hasActiveEnlargeOrRead(): boolean {
    return Boolean(
      this.host.enlargedLayoutReceipt ||
      this.host.maximizedByRead ||
      this.host.groupSizesBeforeExpand,
    )
  }

  /**
   * Resets an adopted manual Application layout back to the original side-by-side layout prepared for its group before explicit Restore runs; called by {@link PresentationGuards.admitPresentation} and {@link PresentationGuards.restoreStudyArrangement}.
   * Returns a rollback callback (no-op for non-restore actions) so a failed or aborted Restore never leaves the adopted manual layout overwritten.
   * @param action - The presentation intent action; only `'restore'` resets the stored layout.
   * @example const rollback = this.resetApplicationLayoutToDefault(input.action)
   */
  resetApplicationLayoutToDefault(
    action: PresentationIntent['action'],
  ): () => void {
    const owned = this.host.applicationGroup
    if (action !== 'restore' || !owned || owned.defaultLayout === undefined)
      return () => undefined
    const previous = owned.layout
    const priorReceipt = this.host.layoutReceipt
    owned.layout = owned.defaultLayout
    return (): void => {
      if (
        this.host.applicationGroup === owned &&
        (!this.host.layoutReceipt || this.host.layoutReceipt === priorReceipt)
      )
        owned.layout = previous
    }
  }

  /**
   * Gives the panes that stand now a layout receipt of their own, when the receipt still speaks of the panes before Codebook changed them itself: a browser replay took over a test replay's panes, or a pane or source that had been closed came back.
   * Why: an entry into a standing composition arranges nothing, so the receipt of the panes before it stayed, and the Learning summary told a layout that stands right as wrong for as long as the replay was open (Cycle 0200 task 5d).
   * Called by {@link StudyArrangement.settlesOwnedLayout} for such an entry, inside the layout queue, and by {@link renewReceiptOfReturnedSource}. It moves and resizes nothing. A pane outside its column, an enlarged pane and a layout that cannot be measured keep the receipt, so nothing is confirmed that nobody checked.
   * @param readLayout - Measures the main editor, with the keyboard where the editor needs it; a chat's replay that may not take it yet is measured without ({@link isKeyboardWithheld}).
   * @param assertCurrent - Throws when the entry is no longer the current one.
   * @throws What `assertCurrent` throws; a failed measurement leaves the receipt as it is.
   * @example await this.renewReceiptOfStandingPanes(() => this.host.readPassivePresentationLayout(), assertCurrent)
   */
  async renewReceiptOfStandingPanes(
    readLayout: () => Promise<unknown>,
    assertCurrent: () => void,
  ): Promise<void> {
    if (
      this.hasActiveEnlargeOrRead() ||
      !this.host.presentationReceipts.standsUnderEarlierReceipt()
    )
      return
    // The replay opens without its receipt too: the summary then says that the layout is not confirmed.
    const layout = await (
      isKeyboardWithheld()
        ? this.host.readPassivePresentationLayout()
        : readLayout()
    ).catch(() => undefined)
    assertCurrent()
    if (
      editorLayoutGroupCount(layout) === undefined ||
      isCollapsedEditorLayout(layout) ||
      // The learner may have moved a pane while the editor answered.
      !this.host.presentationReceipts.standsUnderEarlierReceipt()
    )
      return
    const owned = this.host.reusableOwnedApplicationGroup()
    // The Application's own record of the grid follows when it speaks of these columns; a column the learner added is theirs.
    if (owned && this.hasOpenLayoutCount(layout, owned.count))
      owned.layout = layout
    // A line about the layout stays: this very display may have told it (a tab that the editor did not close).
    this.host.writeMeasuredReceipt(layout, this.host.studyPanePositions())
  }

  /**
   * Renews the receipt after Codebook showed a source again that the learner asked for, whose old column had closed with the source's tab.
   * Called by {@link ReplayOpening.presentPlayback} once a moment's source is shown, and by {@link ReaderControls.handlers} and {@link ReaderControls.showSelectedSource} after **Focus source** and **Return to current pause**: none of them opens the reader, so nothing arranges the panes after the show.
   * It measures without taking the keyboard: the learner may be pressing a step in the Learning Outline.
   * @param recordedSourceReturn - How the show was asked for; only `learner` renews, so a moment that nobody asked for never confirms columns the learner changed while it loaded.
   * @param signal - The presentation's cancellation; omitted for a control of the learner's.
   * @example await this.renewReceiptOfReturnedSource('learner', signal) // after Open replay of a replay whose source tab the learner had closed
   */
  async renewReceiptOfReturnedSource(
    recordedSourceReturn: RecordedSourceReturn | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    if (
      recordedSourceReturn !== 'learner' ||
      !this.host.presentationReceipts.standsUnderEarlierReceipt()
    )
      return
    await this.host.withLayout(signal, async (_lifetime, assertCurrent) =>
      this.renewReceiptOfStandingPanes(
        () => this.host.readPassivePresentationLayout(),
        assertCurrent,
      ),
    )
  }

  /** Returns Study pane positions when Application is open and occupies a distinct editor group from source; otherwise `undefined`. */
  private separateApplicationAndSourcePanes():
    ReturnType<StudyWorkspace['studyPanePositions']> | undefined {
    const panes = this.host.studyPanePositions()
    if (panes.appColumn === undefined) return undefined
    if (
      panes.sourceColumn !== undefined &&
      panes.appColumn === panes.sourceColumn
    )
      return undefined
    return panes
  }

  /** Checks whether the measured main grid keeps the expected owned group count without collapsing any leaf; used by {@link preservableManualLayoutPanes}. */
  private matchesPreservableManualGrid(
    owned: NonNullable<StudyWorkspace['applicationGroup']>,
    grid: Awaited<ReturnType<StudyWorkspace['readMainEditorGrid']>>,
    retainedGroups: readonly vscode.TabGroup[],
  ): boolean {
    return (
      retainedGroups.length === owned.count &&
      editorLayoutGroupCount(grid.layout) === owned.count &&
      !isCollapsedEditorLayout(grid.layout)
    )
  }

  /** Returns the current Study pane positions when the measured grid matches `owned.count`, is not collapsed, and keeps Application separate from source; otherwise `undefined`. */
  private preservableManualLayoutPanes(
    owned: NonNullable<StudyWorkspace['applicationGroup']>,
    grid: Awaited<ReturnType<StudyWorkspace['readMainEditorGrid']>>,
    retainedGroups: readonly vscode.TabGroup[],
    groupCount: number,
  ): ReturnType<StudyWorkspace['studyPanePositions']> | undefined {
    if (
      !this.matchesPreservableManualGrid(owned, grid, retainedGroups) ||
      !grid.preservesOtherParts(groupCount)
    )
      return undefined
    return this.separateApplicationAndSourcePanes()
  }

  /** Verifies the settled layout kept `owned.count`, cleared every minimum-size squeeze, and stayed proportional to `spaced`. */
  private isSettledSpacedLayoutShape(
    owned: NonNullable<StudyWorkspace['applicationGroup']>,
    spaced: unknown,
    settled: unknown,
  ): boolean {
    return (
      editorLayoutGroupCount(settled) === owned.count &&
      !hasGroupAtMinimumSize(settled) &&
      isProportionalEditorLayout(spaced, settled)
    )
  }

  /** Verifies native groups and Study pane positions did not change while spacing a squeezed manual layout. */
  private keptGroupsAfterSpacing(
    owned: NonNullable<StudyWorkspace['applicationGroup']>,
    groupsBefore: {
      group: vscode.TabGroup
      column: vscode.ViewColumn
    }[],
    panes: ReturnType<StudyWorkspace['studyPanePositions']>,
  ): boolean {
    return (
      this.host.applicationGroup === owned &&
      this.host.sameEditorGroups(groupsBefore, vscode.window.tabGroups.all) &&
      this.host.sameStudyPanePositions(panes)
    )
  }

  /** Spaces a squeezed manual layout (220 px column or 70 px row beside a larger sibling), verifies the settled layout and native groups remained intact, and adopts it; returns `'refused'` when native groups or panes changed during spacing so {@link StudyWorkspace.arrange} stops instead of writing against a stale grid. */
  async spaceSqueezedManualLayout(
    owned: NonNullable<StudyWorkspace['applicationGroup']>,
    gridLayout: unknown,
    panes: ReturnType<StudyWorkspace['studyPanePositions']>,
    assertCurrent: () => void,
  ): Promise<'preserved' | 'refused' | 'fallthrough'> {
    const spaced = spaceGroupsAtOneSize(gridLayout)
    if (!spaced) return 'fallthrough'
    const groupsBefore = vscode.window.tabGroups.all.map((group) => ({
      group,
      column: group.viewColumn,
    }))
    await this.host.executeEditorCommand('vscode.setEditorLayout', spaced)
    assertCurrent()
    const settled = await this.host.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    assertCurrent()
    if (
      !this.isSettledSpacedLayoutShape(owned, spaced, settled) ||
      !this.keptGroupsAfterSpacing(owned, groupsBefore, panes)
    )
      return 'refused'
    this.host.adoptManualApplicationLayout(
      owned,
      settled,
      this.host.studyPanePositions(),
    )
    return 'preserved'
  }

  /** Reports whether `layout` holds exactly `count` groups with no collapsed leaf; used by {@link reconcilableManualLayoutTarget}. */
  private hasOpenLayoutCount(layout: unknown, count: number): boolean {
    return (
      editorLayoutGroupCount(layout) === count &&
      !isCollapsedEditorLayout(layout)
    )
  }

  /** Validates a passively read layout against the reusable Application group and distinct Application/source panes; returns both when reconcilable. */
  private reconcilableManualLayoutTarget(layout: unknown):
    | {
        owned: NonNullable<StudyWorkspace['applicationGroup']>
        panes: ReturnType<StudyWorkspace['studyPanePositions']>
      }
    | undefined {
    const owned = this.host.reusableOwnedApplicationGroup()
    if (!owned || !this.hasOpenLayoutCount(layout, owned.count))
      return undefined
    const panes = this.separateApplicationAndSourcePanes()
    return panes ? { owned, panes } : undefined
  }

  /** Applies spacing or layout adoption for a validated passively read layout target; called by {@link reconcileManualLayoutOnRetainedEntry}. */
  private async applyRetainedManualLayout(
    target: {
      owned: NonNullable<StudyWorkspace['applicationGroup']>
      panes: ReturnType<StudyWorkspace['studyPanePositions']>
    },
    layout: unknown,
    assertCurrent: () => void,
  ): Promise<void> {
    if (hasGroupAtMinimumSize(layout)) {
      await this.spaceSqueezedManualLayout(
        target.owned,
        layout,
        target.panes,
        assertCurrent,
      )
      return
    }
    const currentSignature = this.host.layoutReceipt
      ? this.host.layoutReceipt.signature
      : undefined
    if (JSON.stringify(layout) !== currentSignature)
      this.host.adoptManualApplicationLayout(target.owned, layout, target.panes)
  }

  /**
   * Passively reconciles a manual orientation toggle, sash resize, or 220 px/70 px squeeze on same-composition replay switches and live re-entries without borrowing focus from Cursor's Agent chat.
   */
  private async reconcileManualLayoutOnRetainedEntry(
    assertCurrent: () => void,
  ): Promise<void> {
    if (!vscode.window.state.focused) return
    const layout = await this.host.readPassivePresentationLayout()
    assertCurrent()
    if (layout === undefined) return
    const target = this.reconcilableManualLayoutTarget(layout)
    if (!target) return
    await this.applyRetainedManualLayout(target, layout, assertCurrent)
  }

  /** Returns `true` when both the current grid and `owned.layout` already match the group's default layout, so normal arrangement can run unchanged. */
  private matchesUnchangedDefaultLayout(
    owned: NonNullable<StudyWorkspace['applicationGroup']>,
    gridLayout: unknown,
  ): boolean {
    const defaultLayout = this.host.defaultApplicationLayout(owned)
    return (
      isProportionalEditorLayout(defaultLayout, gridLayout) &&
      isProportionalEditorLayout(owned.layout, gridLayout)
    )
  }

  /** Resolves the reusable Application group and Study pane positions eligible for manual-layout preservation; used by {@link tryPreserveManualApplicationLayout}. */
  private preservableManualTarget(
    grid: Awaited<ReturnType<StudyWorkspace['readMainEditorGrid']>>,
    retainedGroups: readonly vscode.TabGroup[],
    groupCount: number,
  ):
    | {
        owned: NonNullable<StudyWorkspace['applicationGroup']>
        panes: ReturnType<StudyWorkspace['studyPanePositions']>
      }
    | undefined {
    const owned = this.host.reusableOwnedApplicationGroup()
    if (!owned) return undefined
    const panes = this.preservableManualLayoutPanes(
      owned,
      grid,
      retainedGroups,
      groupCount,
    )
    return panes ? { owned, panes } : undefined
  }

  /**
   * Preserves a learner's manual orientation toggle or sash resize when a subsequent live run or replay entry reuses an already-open Application pane; called by {@link StudyWorkspace.arrange} when `preserveManualLayout` is set.
   * Spaces only a split squeezed to its axis minimum beside a wider/taller sibling ({@link hasGroupAtMinimumSize}); returns `'fallthrough'` when normal layout application should proceed, `'preserved'` when adopted, or `'refused'` when groups changed during spacing so {@link StudyWorkspace.arrange} does not overwrite them against a stale grid.
   * @param grid - Measured main editor grid from the current arrangement pass.
   * @param retainedGroups - Main groups retained after any retiring Study Context group.
   * @param groupCount - Expected Study main group count.
   * @param assertCurrent - Guard rejecting stale or cancelled layout passes.
   * @returns Whether {@link StudyWorkspace.arrange} should skip overwriting the grid (`'preserved'` or `'refused'`) or proceed (`'fallthrough'`).
   * @example if ((await this.tryPreserveManualApplicationLayout(grid, retainedGroups, groupCount, assertCurrent)) !== 'fallthrough') return
   */
  private async tryPreserveManualApplicationLayout(
    grid: Awaited<ReturnType<StudyWorkspace['readMainEditorGrid']>>,
    retainedGroups: readonly vscode.TabGroup[],
    groupCount: number,
    assertCurrent: () => void,
  ): Promise<'preserved' | 'refused' | 'fallthrough'> {
    const target = this.preservableManualTarget(
      grid,
      retainedGroups,
      groupCount,
    )
    if (!target) return 'fallthrough'
    if (hasGroupAtMinimumSize(grid.layout))
      return this.spaceSqueezedManualLayout(
        target.owned,
        grid.layout,
        target.panes,
        assertCurrent,
      )
    // Fall through to normal arrangement when both grid and owned.layout already match defaultLayout; if the learner manually returned to defaultLayout after adopting a manual layout, adopt without reverting to the stale manual layout.
    if (this.matchesUnchangedDefaultLayout(target.owned, grid.layout))
      return 'fallthrough'
    this.host.adoptManualApplicationLayout(
      target.owned,
      grid.layout,
      target.panes,
    )
    return 'preserved'
  }

  /** Verifies a retained Study receipt still matches the current native tab groups and Study pane columns. */
  private retainedReceiptMatchesNativeGroups(
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
  ): boolean {
    return (
      this.host.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all) &&
      this.host.sameStudyPanePositions(receipt.panes)
    )
  }

  /** Reports whether `mode` and `receipt` represent a retained Study entry whose native groups and pane columns still match. */
  private isRetainedStudyReceipt(
    mode: 'study' | 'repository',
    receipt: StudyWorkspace['layoutReceipt'],
  ): boolean {
    if (mode !== 'study' || !receipt || receipt.mode !== 'study') return false
    return this.retainedReceiptMatchesNativeGroups(receipt)
  }

  /** Reconciles a manual layout change on a retained Study receipt when explicit entry opts in and no Enlarge/Read state owns the sizes; called by {@link StudyArrangement.settlesOwnedLayout}. */
  async maybeReconcileRetainedStudyEntry(
    mode: 'study' | 'repository',
    preserveManualLayout: boolean,
    receipt: StudyWorkspace['layoutReceipt'],
    assertCurrent: () => void,
  ): Promise<void> {
    if (!preserveManualLayout || this.hasActiveEnlargeOrRead()) return
    if (
      !this.isRetainedStudyReceipt(mode, receipt) ||
      !this.host.reusableOwnedApplicationGroup()
    )
      return
    await this.reconcileManualLayoutOnRetainedEntry(assertCurrent)
  }

  /** Reports whether `arrange()` is eligible to preserve a manual Study layout on this pass. */
  private canPreserveManualStudyLayout(
    mode: 'study' | 'repository',
    preserveManualLayout: boolean,
    canRetireContext: boolean,
  ): boolean {
    return mode === 'study' && preserveManualLayout && !canRetireContext
  }

  /** Preserves an active manual Study layout before {@link StudyWorkspace.arrange} writes a fresh layout when eligible and no Enlarge/Read state owns the sizes. */
  async maybePreserveManualStudyLayout(
    mode: 'study' | 'repository',
    preserveManualLayout: boolean,
    canRetireContext: boolean,
    grid: Awaited<ReturnType<StudyWorkspace['readMainEditorGrid']>>,
    retainedGroups: readonly vscode.TabGroup[],
    groupCount: number,
    assertCurrent: () => void,
  ): Promise<boolean> {
    if (
      !this.canPreserveManualStudyLayout(
        mode,
        preserveManualLayout,
        canRetireContext,
      ) ||
      this.hasActiveEnlargeOrRead()
    )
      return false
    const outcome = await this.tryPreserveManualApplicationLayout(
      grid,
      retainedGroups,
      groupCount,
      assertCurrent,
    )
    return outcome !== 'fallthrough'
  }
}
