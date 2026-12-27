import * as vscode from 'vscode'

import {
  EDITOR_GROUPS_PRESERVED_MESSAGE,
  HORIZONTAL_EDITOR_ORIENTATION,
  STUDY_PRESENTATIONS,
} from '../constants'
import type {
  RepositoryFocusTarget,
  RepositoryLayoutFocus,
} from '../repositoryReader'
import type { StudyLayoutMode } from '../utils/isBalancedEditorLayout'
import { isProportionalEditorLayout } from '../utils/isProportionalEditorLayout'
import { layoutKeepsEveryGroup } from '../utils/layoutKeepsEveryGroup'
import { toPixelEditorLayout } from '../utils/toPixelEditorLayout'

import type { MainEditorGrid } from './mainEditorMeasurement'
import type { StudyArrangementHost } from './studyArrangementHost'

/** What one arrangement was asked for, inside its turn of the layout queue; {@link StudyWorkspace.arrange} fills it. */
interface StudyArrangementRequest {
  readonly signal: AbortSignal | undefined
  /** The Study's layout, or the Wiki's even groups. */
  readonly mode: StudyLayoutMode
  /** Whether only a layout Codebook owns may be replaced. */
  readonly ownedOnly: boolean
  readonly focus: RepositoryLayoutFocus | undefined
  readonly beforeScopeFocus:
    ((acquire?: RepositoryFocusTarget) => void) | undefined
  /** The group of a Study pane the caller has just closed. */
  readonly retiredContextGroup: vscode.TabGroup | undefined
  readonly preserveManualLayout: boolean
  readonly lifetime: number
  /** The layout queue's check that the turn is still wanted. */
  readonly assertCurrent: () => void
}

/** How far the editor has closed a retired Study pane: its tab first, then the group that tab left empty. */
type RetirementStage = 'tab' | 'group' | 'gone'

/** The measured groups an arrangement keeps. */
interface RetainedGrid {
  readonly grid: MainEditorGrid
  /** How many groups the mode has. */
  readonly groupCount: number
  readonly groups: readonly vscode.TabGroup[]
  /** Whether the retired Study pane's empty group goes with the arrangement. */
  readonly retiresContext: boolean
}

/**
 * One arrangement of the reader's editor groups: it measures the main editor, refuses to touch the learner's groups, applies the mode's layout and takes the editor's own answer as the receipt.
 *
 * {@link StudyWorkspace.arrange} makes one for each turn of the layout queue and runs it.
 *
 * @example
 * await this.withLayout(signal, (lifetime, assertCurrent) => new StudyArrangement(host, { …, lifetime, assertCurrent }).run())
 */
export class StudyArrangement {
  /** The identity of the retired pane's group: Cursor gives every group a new object with each tab change, so the group is known by it as well as by its object. */
  private retiredIdentity: symbol | undefined

  constructor(
    private readonly host: StudyArrangementHost,
    private readonly request: StudyArrangementRequest,
  ) {}

  /**
   * Arranges the groups, or keeps them where the learner's stand.
   * @returns Once the layout is confirmed, kept, or its refusal was told on the layout line.
   * @throws When the entry is no longer current or the main editor cannot be measured.
   * @example await arrangement.run()
   */
  async run(): Promise<void> {
    const { assertCurrent, focus, ownedOnly, retiredContextGroup, signal } =
      this.request
    // A retained Study layout still queues Wiki entry; hand off its original focus before reading or returning early.
    focus?.begin()
    if (ownedOnly && (await this.settlesOwnedLayout())) return
    this.retiredIdentity =
      retiredContextGroup &&
      this.host.editorGroupIdentities.get(retiredContextGroup)
    // The editor closes a disposed pane's tab a moment after dispose(); a grid measured before that would still count the retired Study group as occupied, so the one measurement waits for it.
    if (retiredContextGroup && this.host.hasRetiredStudyPaneTab()) {
      await this.host.retiredStudyPaneClosed(signal)
      assertCurrent()
    }
    const retained = this.retainedGridOf(await this.measure())
    if (!retained) {
      this.host.layoutReceipt = undefined
      this.host.report('layout', new Error(EDITOR_GROUPS_PRESERVED_MESSAGE))
      return
    }
    this.host.layoutReceipt = undefined
    assertCurrent()
    retained.grid.assertUnchanged()
    if (!(await this.keepsManualLayout(retained))) await this.apply(retained)
  }

  /**
   * Settles an entry that may replace only an owned layout; the first step of {@link run} for it.
   * @returns `true` when nothing is left to arrange: the layout is the mode's already, its receipt no longer holds, or a reentry's was promoted.
   * @example if (await this.settlesOwnedLayout()) return
   */
  private async settlesOwnedLayout(): Promise<boolean> {
    const { assertCurrent, mode, preserveManualLayout } = this.request,
      receipt = this.host.layoutReceipt
    if (!receipt || receipt.mode === mode) {
      await this.host.renewReceiptOfStandingPanes(
        async () =>
          (
            await this.host.readMainEditorGrid(
              this.request.signal,
              assertCurrent,
            )
          ).layout,
        assertCurrent,
      )
      await this.host.maybeReconcileRetainedStudyEntry(
        mode,
        preserveManualLayout,
        this.host.layoutReceipt,
        assertCurrent,
      )
      return true
    }
    if (
      !this.host.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all)
    ) {
      this.host.layoutReceipt = undefined
      return true
    }
    const { layout } = await this.readGrid()
    // Structure, sizes and native group identities must all still match our last completed arrangement.
    if (
      receipt !== this.host.layoutReceipt ||
      JSON.stringify(layout) !== receipt.signature ||
      !this.host.sameEditorGroups(
        receipt.groups,
        vscode.window.tabGroups.all,
      ) ||
      (receipt.mode === 'study-reentry' &&
        !this.host.sameStudyPanePositions(
          receipt.panes,
          receipt.sourceTargetColumn,
        ))
    ) {
      this.host.layoutReceipt = undefined
      return true
    }
    if (mode !== 'study' || receipt.mode !== 'study-reentry') return false
    // Reentry already restored its known Study grid; promote its validated receipt without overwriting geometry again.
    this.host.layoutReceipt = {
      ...receipt,
      mode,
      panes: this.host.studyPanePositions(),
      sourceTargetColumn: undefined,
    }
    this.host.errors.delete('layout')
    this.host.publish()
    return true
  }

  /** Reads the main editor's grid for this arrangement. @example const { layout } = await this.readGrid() */
  private readGrid(): Promise<MainEditorGrid> {
    const { assertCurrent, beforeScopeFocus, focus, signal } = this.request
    return this.host.readMainEditorGrid(
      signal,
      assertCurrent,
      focus?.acquireSourceFocus,
      beforeScopeFocus,
    )
  }

  /** Says how far the retirement of the Study pane is; `undefined` when none is being retired. @example this.retirementStage() // => 'tab' right after the pane was disposed */
  private retirementStage(): RetirementStage | undefined {
    if (!this.request.retiredContextGroup) return undefined
    if (this.host.hasRetiredStudyPaneTab()) return 'tab'
    return this.retiredIdentity !== undefined &&
      vscode.window.tabGroups.all.some(
        (group) =>
          this.host.editorGroupIdentities.get(group) === this.retiredIdentity,
      )
      ? 'group'
      : 'gone'
  }

  /**
   * Measures the main editor, and measures it again when the editor closed the retired pane's tab or its emptied group while the measurement waited: Cursor does both a moment after the pane was disposed.
   * @returns The measured grid.
   * @throws What the measurement threw, when the retirement did not advance while it waited: any other change during the measurement is the learner's and keeps its refusal.
   * @example const grid = await this.measure()
   */
  private async measure(): Promise<MainEditorGrid> {
    const stage = this.retirementStage()
    try {
      return await this.readGrid()
    } catch (error) {
      this.request.assertCurrent()
      if (stage === undefined || stage === this.retirementStage()) throw error
      return this.measure()
    }
  }

  /**
   * Chooses the groups the arrangement keeps: only the just-retired, now-empty owned summary group can disappear during live entry.
   * @param grid - The measured main editor.
   * @returns The kept groups, or `undefined` when the learner has more groups than the mode.
   * @example const retained = this.retainedGridOf(grid)
   */
  private retainedGridOf(grid: MainEditorGrid): RetainedGrid | undefined {
    const groupCount = this.host.studyGroupCount(),
      lastGroup = grid.groups.at(-1)
    const retiresContext =
      (this.host.liveComposition || this.host.summaryComposition) &&
      grid.groups.length === groupCount + 1 &&
      lastGroup !== undefined &&
      this.isRetiredGroup(lastGroup) &&
      lastGroup.tabs.length === 0
    if (grid.groups.length > groupCount && !retiresContext) return undefined
    return {
      grid,
      groupCount,
      groups: retiresContext
        ? grid.groups.filter((group) => group !== lastGroup)
        : grid.groups,
      retiresContext,
    }
  }

  /** Says whether a group is the one the retired Study pane left. @example this.isRetiredGroup(lastGroup) */
  private isRetiredGroup(group: vscode.TabGroup): boolean {
    return (
      group === this.request.retiredContextGroup ||
      (this.retiredIdentity !== undefined &&
        this.host.editorGroupIdentities.get(group) === this.retiredIdentity)
    )
  }

  /** Keeps a layout the learner arranged by hand, where the entry asks for it. @returns Whether it was kept. @example if (!(await this.keepsManualLayout(retained))) await this.apply(retained) */
  private keepsManualLayout({
    grid,
    groupCount,
    groups,
    retiresContext,
  }: RetainedGrid): Promise<boolean> {
    const { assertCurrent, mode, preserveManualLayout } = this.request
    return this.host.maybePreserveManualStudyLayout(
      mode,
      preserveManualLayout,
      retiresContext,
      grid,
      groups,
      groupCount,
      assertCurrent,
    )
  }

  /**
   * Names the Study layout to apply: an already balanced flat split stays stable; a collapsed app/source split needs native pixels to escape its minimum.
   * @param retained - The kept groups.
   * @returns The layout in proportions, or in the pixels the measured grid has.
   * @example const layout = this.studyLayoutFor(retained)
   */
  private studyLayoutFor({ grid, groupCount, groups }: RetainedGrid): unknown {
    const requested = this.host.studyLayout(),
      measured =
        this.request.mode === 'study' && groups.length === groupCount
          ? grid.layout
          : undefined
    return (this.host.liveComposition || this.host.summaryComposition) &&
      isProportionalEditorLayout(requested, measured)
      ? requested
      : (toPixelEditorLayout(requested, measured) ?? requested)
  }

  /**
   * Applies the mode's layout and takes the editor's answer as the receipt; the last step of {@link run}.
   * @param retained - The kept groups.
   * @example await this.apply(retained)
   */
  private async apply(retained: RetainedGrid): Promise<void> {
    const { assertCurrent, lifetime, mode } = this.request,
      { grid, groupCount, groups } = retained
    const studyLayout = this.studyLayoutFor(retained)
    const contextColumn =
      STUDY_PRESENTATIONS[this.host.presentationMode].contextColumn
    // Creation ownership comes from this reservation's current grid, never the original-layout note of a partial Open.
    const createsContextGroup =
      mode === 'study' &&
      !this.host.liveComposition &&
      !this.host.summaryComposition &&
      contextColumn > grid.groups.length
    // A Study layout with fewer groups than the grid keeps would merge a learner's group into its neighbour, and none at all means no confirmed receipt describes the grid (finding 591): both are refused before any native change.
    if (
      mode === 'study' &&
      !layoutKeepsEveryGroup(studyLayout, groups.length)
    ) {
      this.host.report('layout', new Error(EDITOR_GROUPS_PRESERVED_MESSAGE))
      return
    }
    // The workbench accepts both native effects together; its interim split sizes are not a receipt.
    await this.host.executeEditorCommand('runCommands', {
      commands:
        mode === 'study'
          ? [{ command: 'vscode.setEditorLayout', args: studyLayout }]
          : [
              {
                command: 'vscode.setEditorLayout',
                args: {
                  orientation: HORIZONTAL_EDITOR_ORIENTATION,
                  groups: Array.from(
                    { length: grid.groups.length },
                    () => ({}),
                  ),
                },
              },
              'workbench.action.evenEditorWidths',
            ],
    })
    if (grid.preservesOtherParts(groupCount)) {
      // Capture actual created identity before the ownership read can wait; a later replacement clears this receipt instead of being claimed by its column.
      if (createsContextGroup) this.noteCreatedContextGroup(contextColumn)
      if (mode === 'study') this.host.noteCreatedSourceGroup(grid.groups.length)
    }
    // The arrangement's sizes are the groups' own from here on: nothing an Expand of the reader's took is owed any more.
    this.host.groupSizesBeforeExpand = undefined
    // Drain the accepted batch after navigation abort, then let only a newer intent change the layout again.
    const receipt = await this.host.rememberLayout(mode, lifetime, groups)
    assertCurrent()
    // runCommands reports child failures through host notifications, so only the actual layout can certify success.
    if (
      !receipt ||
      !grid.preservesOtherParts(
        mode === 'study' ? groupCount : grid.groups.length,
      )
    ) {
      this.host.layoutReceipt = undefined
      this.host.report('layout', this.unkeptLayoutError())
      return
    }
    this.host.errors.delete('layout')
    this.host.publish()
  }

  /** Remembers the group the layout created for the Study pane, before the pane exists. @example this.noteCreatedContextGroup(3) */
  private noteCreatedContextGroup(contextColumn: vscode.ViewColumn): void {
    this.host.pendingCreatedContextColumn = contextColumn
    const created = vscode.window.tabGroups.all.find(
      (group) => group.viewColumn === contextColumn,
    )
    this.host.pendingCreatedContextGroup =
      created && this.host.editorGroupIdentities.get(created)
  }

  /** Words that the editor did not keep the applied layout. The receipt read's own failure (a changed group, a grid that never settled) is the cause; it stays readable instead of being replaced. @example this.host.report('layout', this.unkeptLayoutError()) */
  private unkeptLayoutError(): Error {
    const cause = this.host.layoutReceiptFailure
      ? ` Cause: ${this.host.layoutReceiptFailure}`
      : ''
    // The Study panes have a command that applies their layout again; the line names it.
    return new Error(
      this.request.mode === 'study'
        ? `The Codebook panes were not arranged: the editor did not keep the layout Codebook applied. Run "Codebook: Arrange Study Workspace" to apply it again.${cause}`
        : `The editor did not retain the requested Codebook layout. Use the focus commands or arrange the Codebook panes manually.${cause}`,
    )
  }
}
