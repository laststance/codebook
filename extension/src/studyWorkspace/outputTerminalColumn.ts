import * as vscode from 'vscode'

import {
  GRID_RECORD_SETTLE_MS,
  OUTPUT_TERMINAL_TAB_CLOSED_FIRST_MS,
  OUTPUT_TERMINAL_TAB_PUBLICATION_TIMEOUT_MS,
  PRESENTATION_READY_TIMEOUT_MS,
  STUDY_PRESENTATIONS,
} from '../constants'
import {
  OutputTerminalFocusLostError,
  type OutputTerminalPlacement,
} from '../nodeTestOutputTerminal'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyWorkspace } from '../studyWorkspace'
import { columnsWithoutFirst } from '../utils/columnsWithoutFirst'
import { editorLayoutGroupCount } from '../utils/editorLayoutGroupCount'
import { focusEditorGroupCommand } from '../utils/focusEditorGroupCommand'
import { hasGroupAtMinimumSize } from '../utils/hasGroupAtMinimumSize'
import { isChatEditorTabInput } from '../utils/isChatEditorTabInput'
import { isProportionalEditorLayout } from '../utils/isProportionalEditorLayout'
import { isSameEditorLayoutShape } from '../utils/isSameEditorLayoutShape'
import { toPixelEditorLayout } from '../utils/toPixelEditorLayout'

import type { ApplicationEditorGroup } from './applicationEditorGroup'
import { type KeptTurn, createKeptTurn } from './createKeptTurn'
import type { OutputTerminalColumnHost } from './outputTerminalColumnHost'
import type { PreparationKeyboard } from './preparationKeyboard'

/** Mutable ownership record tracked across output-terminal retirement, lock repair, and delayed tab-close callbacks. */
interface OutputTerminalRetirementState {
  readonly identity: symbol
  readonly onlyEditorPart: boolean
  readonly sourceFocusTookKeyboard: boolean
  readonly returnFocus: ReturnType<
    PreparationKeyboard['captureApplicationPreparationReturn']
  >
  readonly priorTerminalCounts: ReadonlyMap<string, number>
  expectedTerminalLabel: string | undefined
  ownedTerminalLabel: string | undefined
  readonly finalized: boolean
  locked: boolean
  /** Count of focused stale-chat unlock attempts that returned no native lock-change report so a manually unlocked group never enters an infinite focus-stealing retry loop. */
  focusedStaleUnlockAttempts?: number
  /** Whether this reservation's output terminal was already confirmed dismissed via `onUnexpectedClose` / `pty.close()`. */
  terminalClosed?: boolean
  /** Whether `tabGroups.onDidChangeTabs` confirmed removal of a matching terminal tab for this reservation's close (preventing early unlock before an async tab removal while letting a learner's same-name terminal unlock once our tab leaves). */
  ownedTabRemoved?: boolean
  /** Timestamp of the most recent matching terminal-tab close event in this group so `pty.close()` arriving right after tab removal recognizes the tab is already gone. */
  lastMatchingTabClosedAtMs?: number
  /** Whether a single window-focus re-lock repair listener is currently scheduled for this reused reservation. */
  relockScheduled?: boolean
  /** Whether a single window-focus unlock repair listener is currently scheduled for this newly allocated column. */
  unlockRetryScheduled?: boolean
  /** Whether a single delayed tab/group close retirement listener pair is currently scheduled for this column. */
  delayedRetireScheduled?: boolean
  /** The main editor's grid before this column was added beside two or more columns, whose widths come back once it is gone ({@link OutputTerminalColumn.giveColumnsOfBeforeOutputBack}). */
  readonly layoutBefore?: unknown
  /** The grid with this column in it, once the column was complete ({@link OutputTerminalColumn.noteOutputColumn}). */
  layoutWithColumn?: unknown
}

/** Mutable ownership record tracked across output-terminal finalization inside and outside the layout queue. */
interface OutputTerminalFinalizationState extends Omit<
  OutputTerminalRetirementState,
  'finalized'
> {
  readonly token?: symbol
  readonly reused: boolean
  /** Whether multiple tab groups existed when this fresh terminal opened (matching VS Code/Cursor's `editorPartsView.groups.length > 1` auto-lock gate at opening time). */
  openedWithMultipleGroups?: boolean
  mainGroupCount: number
  finalized: boolean
  released: boolean
}

/** Mutable ownership record tracked across reused-Application output-terminal re-lock and focus-return repair. */
interface ReusedOutputTerminalRelockState {
  readonly identity: symbol
  readonly token?: symbol
  readonly onlyEditorPart: boolean
  readonly sourceFocusTookKeyboard: boolean
  readonly returnFocus: ReturnType<
    PreparationKeyboard['captureApplicationPreparationReturn']
  >
  readonly finalized: boolean
  locked: boolean
  relockScheduled?: boolean
}

/** Result returned by output-terminal retirement helpers inside the layout queue. */
interface OutputTerminalRetirementResult {
  restoreFocus?: ReturnType<
    PreparationKeyboard['createPreparationFocusRestore']
  >
  keepTracking: boolean
}

/**
 * Places the output terminal of a run without a page in a column of its own, locks that column, gives the learner's columns their widths beside it, and removes it once it is empty.
 *
 * {@link StudyWorkspace} asks it when a run opens its terminal, when an Application takes that column over, and when the Study workspace closes. It owns the record of the columns it created and of their terminals; the Application's group stays the workspace's.
 *
 * @example
 * private readonly outputTerminalColumn = new OutputTerminalColumn(createOutputTerminalColumnHost(this))
 */
export class OutputTerminalColumn {
  constructor(private readonly host: OutputTerminalColumnHost) {}

  /** Waits for the groups to settle before the record follows them ({@link scheduleRecordOfGrid}). */
  private recordOfGridTimer?: NodeJS.Timeout
  /** Newly allocated empty left columns owned by active non-page output terminals (`identity -> verified terminal label`), so Cursor's group-object replacements keep their identity across terminal open and close. */
  readonly ownedOutputTerminalGroups = new Map<symbol, string | undefined>()
  /** Tracked retirement state per newly allocated output-terminal column so `StudyWorkspace.close()` unlocks sole empty columns safely instead of calling bare in-place identity rotation. */
  private readonly ownedOutputTerminalStates = new Map<
    symbol,
    OutputTerminalRetirementState
  >()
  /** Reference-counted verified live output-terminal labels per group identity across both newly allocated and reused Application groups so focus proof and N62 focus return recognize every owned output terminal without making reused Application groups retirable. */
  private readonly ownedOutputTerminalLabels = new Map<
    symbol,
    Map<string, number>
  >()
  /** Active unfinalized reused-Application terminal reservations per group identity so a timed-out earlier run's deferred re-lock never locks the group while a newer run holds it unlocked. */
  private readonly activeReusedTerminalUnlocks = new Map<symbol, Set<symbol>>()
  /** The latest run's output column with the main editor's grid that Codebook left with it, which tells whether the learner sized the columns since ({@link gridOfOutput}); beside two or more columns also the grid before it, which an Application that takes the column gives back at its end ({@link noteLayoutBeforeAdoption}). */
  private latestOutputColumn?: {
    readonly identity: symbol
    readonly layoutBefore?: unknown
    readonly layoutWithColumn: unknown
  }

  /** Reports whether the group matching `identity` currently exists and contains its verified live output terminal tab (never adopting unfinalized or learner-only terminals). */
  private groupHasLiveTerminalTab(identity: symbol): boolean {
    const expected = this.ownedOutputTerminalGroups.get(identity)
    if (expected === undefined) return false
    const group = this.findTabGroupByIdentity(identity)
    if (!group) return false
    return this.terminalTabLabelsInGroup(group).includes(expected)
  }

  /** Reports whether `identity` currently occupies `ViewColumn.One` under a Column-1 Application presentation mode. */
  private isOwnedColumnOneTerminalGroup(identity: symbol): boolean {
    if (
      STUDY_PRESENTATIONS[this.host.presentationMode].appColumn !==
      vscode.ViewColumn.One
    )
      return false
    const group = this.findTabGroupByIdentity(identity)
    return group !== undefined && group.viewColumn === vscode.ViewColumn.One
  }

  /** Reports whether an owned output-terminal group in Column 1 holds its live terminal tab and can be adopted (no Application panel yet, or Application already sitting inside it). */
  private canAdoptOutputTerminalGroup(identity: symbol): boolean {
    if (!this.isOwnedColumnOneTerminalGroup(identity)) return false
    if (!this.groupHasLiveTerminalTab(identity)) return false
    return (
      !this.host.app || this.host.isPanelInOwnedGroup(this.host.app, identity)
    )
  }

  /** Finds an active owned output-terminal group in Column 1 eligible for Study live entry so Column 1 is reused instead of inserting a third column. */
  activeOwnedOutputTerminalGroupForStudy():
    { group: vscode.TabGroup; identity: symbol } | undefined {
    if (!this.ownedOutputTerminalGroups.size) return undefined
    const identity = [...this.ownedOutputTerminalGroups.keys()].find(
      (candidate) => this.canAdoptOutputTerminalGroup(candidate),
    )
    if (!identity) return undefined
    const group = this.findTabGroupByIdentity(identity)
    return group ? { group, identity } : undefined
  }

  /** Reads the main editor grid and enforces generation and unchanged-group guards. */
  private async readVerifiedMainEditorGrid(
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<{
    readonly grid: Awaited<ReturnType<StudyWorkspace['readMainEditorGrid']>>
    readonly onlyEditorPart: boolean
  }> {
    const grid = await this.host.readMainEditorGrid(signal, assertCurrent)
    assertCurrent()
    grid.assertUnchanged()
    const onlyEditorPart = this.isOnlyEditorPart(grid.groups.length)
    return { grid, onlyEditorPart }
  }

  /**
   * Refuses to take a run's output column for Study once it is the learner's: the terminal is gone and a tab of theirs stands there. Asked by {@link ensureAppInAdoptedTerminalGroup} before the unlock and again before the claim, because the learner can close the terminal during either wait.
   * A column whose terminal closed with its run and that holds nothing of the learner's stays Study's to take.
   * @param identity - The column's group.
   * @throws When the column holds a learner's tab and no live output terminal; the column stays as it is.
   * @example this.assertTerminalColumnNotLearners(identity) // throws after the learner closed the output beside their notes.ts
   */
  private assertTerminalColumnNotLearners(identity: symbol): void {
    if (this.groupHasLiveTerminalTab(identity)) return
    const group = this.findTabGroupByIdentity(identity)
    const holdsLearnersTab = group?.tabs.some(
      (tab) =>
        !this.host.isOwnPaneOrSourceTab(tab) &&
        !this.isOwnedOutputTerminalTab(group, tab),
    )
    if (holdsLearnersTab)
      throw new Error(
        'The output terminal closed while Study was opening, and its column holds a tab of yours now. Open Study again.',
      )
  }

  /** Verifies an adopted Application panel landed in Column 1's owned terminal group before remembering it. */
  private assertAdoptedPanelInTerminalGroup(
    panel: vscode.WebviewPanel,
    identity: symbol,
  ): void {
    if (!this.host.isPanelInOwnedGroup(panel, identity))
      throw new Error(
        'The Application pane did not stay in the adopted output terminal group.',
      )
  }

  /** Places or settles the Application panel inside an active owned output-terminal group, tracking rollback state across unlock, creation, and re-lock. */
  private async ensureAppInAdoptedTerminalGroup(
    terminalGroup: {
      readonly group: vscode.TabGroup
      readonly identity: symbol
    },
    groupCount: number,
    adoption: {
      createdPanel?: vscode.WebviewPanel
      needsRelock: boolean
    },
    signal: AbortSignal | undefined,
    lifetime: number,
    assertCurrent: () => void,
  ): Promise<{
    readonly panel: vscode.WebviewPanel
    readonly created: boolean
    readonly tookKeyboard: boolean
  }> {
    if (
      this.host.app &&
      this.host.isPanelInOwnedGroup(this.host.app, terminalGroup.identity)
    ) {
      this.host.claimAdoptedTerminalApplication(
        terminalGroup.identity,
        groupCount,
      )
      await this.host.settleInitialApp(signal, lifetime)
      assertCurrent()
      return { panel: this.host.app, created: false, tookKeyboard: false }
    }
    this.assertTerminalColumnNotLearners(terminalGroup.identity)
    const onlyEditorPart = this.isOnlyEditorPart(groupCount)
    const unlockTookKeyboard = await this.unlockGroupWithRollback(
      terminalGroup.identity,
      false,
      signal,
      assertCurrent,
      !onlyEditorPart,
    )
    adoption.needsRelock = true
    this.assertTerminalColumnNotLearners(terminalGroup.identity)
    this.host.claimAdoptedTerminalApplication(
      terminalGroup.identity,
      groupCount,
    )
    const { panel, created } = await this.openAppInAdoptedTerminalGroup(
      adoption,
      signal,
      lifetime,
      assertCurrent,
    )
    this.assertAdoptedPanelInTerminalGroup(panel, terminalGroup.identity)
    const lockState = {
      identity: terminalGroup.identity,
      onlyEditorPart,
      locked: false,
    }
    const lockTookKeyboard = await this.lockOwnedOutputTerminalGroup(
      lockState,
      signal,
      assertCurrent,
    )
    adoption.needsRelock = false
    return {
      panel,
      created,
      tookKeyboard: unlockTookKeyboard || lockTookKeyboard,
    }
  }

  /** Prepares a right-hand stop-file destination beside an adopted terminal group when needed and returns the post-destination layout and main-group count. */
  private async finishAdoptedTerminalDestination(
    panel: vscode.WebviewPanel,
    grid: Awaited<ReturnType<StudyWorkspace['readMainEditorGrid']>>,
    onlyEditorPart: boolean,
    placesStopFileDestination: boolean | undefined,
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<{
    readonly layout: unknown
    readonly count: number
    readonly tookKeyboard: boolean
  }> {
    if (
      !placesStopFileDestination ||
      !this.host.stopFileDestinationApplies(onlyEditorPart)
    )
      return {
        layout: grid.layout,
        count: grid.groups.length,
        tookKeyboard: false,
      }
    const createdGroups = await this.host.prepareStopFileDestination(
      panel,
      signal,
      assertCurrent,
    )
    const layout = await this.host.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    assertCurrent()
    return {
      layout,
      count: grid.groups.length + createdGroups,
      tookKeyboard: true,
    }
  }

  /** Reports whether any step of terminal-group adoption borrowed keyboard focus without returning it itself. */
  private didAdoptionTakeKeyboard(
    borrowsBefore: number,
    returnsBefore: number,
    appTookKeyboard: boolean,
    destinationTookKeyboard: boolean,
  ): boolean {
    const netMeasurementBorrows =
      this.host.mainEditorFocusBorrows -
      borrowsBefore -
      (this.host.mainEditorFocusReturns - returnsBefore)
    if (netMeasurementBorrows > 0) return true
    return appTookKeyboard || destinationTookKeyboard
  }

  /**
   * Notes what a Close gives back when the Application takes a run's output column: the learner's columns as they were before the output came, not as the run left them; called by {@link adoptOutputTerminalGroupForApplication}.
   * Why: the output's own end gives those widths back as its column goes ({@link giveColumnsOfBeforeOutputBack}), but here the column stays and becomes the Application's, so the learner's 900 beside 400 px came back in the shares of the run's three columns.
   * A grid the learner changed since the output came is theirs, and is noted as it is.
   * @param identity - The output's column.
   * @param grid - The main editor as it was just measured, with that column in front.
   * @example this.noteLayoutBeforeAdoption(terminalGroup.identity, grid)
   */
  private noteLayoutBeforeAdoption(
    identity: symbol,
    grid: { layout: unknown; groups: readonly vscode.TabGroup[] },
  ): void {
    const column = this.latestOutputColumn
    if (
      column?.identity === identity &&
      column.layoutBefore &&
      isProportionalEditorLayout(column.layoutWithColumn, grid.layout)
    )
      this.host.noteLayoutBeforeOpen(column.layoutBefore, grid.groups.slice(1))
    else this.host.noteLayoutBeforeOpen(grid.layout, grid.groups)
  }

  /**
   * Gives the grid a run's output made of a window of one column, while the reader confirmed no layout of its own; read by {@link adoptOutputTerminalGroupForApplication}, so that a sash the learner dragged beside the output keeps its place when a replay takes the column.
   * Beside two or more columns the learner's own widths stand there, which are not Codebook's to even.
   * @param identity - The output's column.
   * @returns The grid; `undefined` for another column and beside the learner's own columns.
   * @example this.gridOfOutput(terminalGroup.identity) // => { orientation: 0, groups: [{ size: 650 }, { size: 650 }] }
   */
  private gridOfOutput(identity: symbol): unknown {
    const column = this.latestOutputColumn
    return column?.identity === identity && !column.layoutBefore
      ? column.layoutWithColumn
      : undefined
  }

  /** Adopts an active non-page run's Column 1 output-terminal group as the Study Application group instead of inserting a second left column and displacing the output terminal; a column that moved meanwhile is no refusal, the Application then opens in a column of its own. */
  async adoptOutputTerminalGroupForApplication(
    terminalGroup: {
      readonly group: vscode.TabGroup
      readonly identity: symbol
    },
    signal: AbortSignal | undefined,
    input: Pick<
      Parameters<ApplicationEditorGroup['prepareApplicationLayout']>[1],
      | 'lifetime'
      | 'assertCurrent'
      | 'cancelEntryFocusReturn'
      | 'chatReturn'
      | 'placesStopFileDestination'
    >,
  ): Promise<
    Awaited<ReturnType<ApplicationEditorGroup['prepareApplicationLayout']>>
  > {
    const { lifetime, assertCurrent, cancelEntryFocusReturn } = input
    const existingPanel =
      this.host.app &&
      this.host.isPanelInOwnedGroup(this.host.app, terminalGroup.identity)
        ? this.host.app
        : undefined
    const returnFocus = this.host.captureApplicationPreparationReturn(
      existingPanel,
      cancelEntryFocusReturn,
      input.chatReturn,
    )
    const borrowsBefore = this.host.mainEditorFocusBorrows
    const returnsBefore = this.host.mainEditorFocusReturns
    const { grid, onlyEditorPart } = await this.readVerifiedMainEditorGrid(
      signal,
      assertCurrent,
    )
    this.noteLayoutBeforeAdoption(terminalGroup.identity, grid)
    // The output's column moved while it was measured: the Application gets a column of its own, and an ended output's column goes with its terminal.
    if (
      this.host.editorGroupIdentities.get(grid.groups[0]!) !==
      terminalGroup.identity
    )
      return this.host.reserveApplicationGroup(
        signal,
        lifetime,
        assertCurrent,
        cancelEntryFocusReturn,
        input.chatReturn,
        input.placesStopFileDestination,
      )
    const previousAppGroup = this.host.applicationGroup
    const adoption: {
      createdPanel?: vscode.WebviewPanel
      needsRelock: boolean
    } = { needsRelock: false }
    const endPlacing = this.host.beginPlacing()
    try {
      const appResult = await this.ensureAppInAdoptedTerminalGroup(
        terminalGroup,
        grid.groups.length,
        adoption,
        signal,
        lifetime,
        assertCurrent,
      )
      const destination = await this.finishAdoptedTerminalDestination(
        appResult.panel,
        grid,
        onlyEditorPart,
        input.placesStopFileDestination,
        signal,
        assertCurrent,
      )
      assertCurrent()
      this.host.rememberPreparedApplication(
        appResult.panel,
        terminalGroup.identity,
        await this.host.shareColumnsAfterChange(
          grid.layout,
          destination.layout,
          assertCurrent,
          this.gridOfOutput(terminalGroup.identity),
        ),
        destination.count,
      )
      this.host.rememberApplicationGroupMarker(terminalGroup.identity)
      const restoreFocus = cancelEntryFocusReturn
        ? undefined
        : this.host.createPreparationFocusRestore({
            signal,
            assertCurrent,
            assertPlaced: this.host.retainPresentationPlacement(
              'adoptOutputTerminalGroupForApplication/assertPlaced',
            ),
            returnFocus,
            onlyEditorPart,
            tookKeyboard: this.didAdoptionTakeKeyboard(
              borrowsBefore,
              returnsBefore,
              appResult.tookKeyboard,
              destination.tookKeyboard,
            ),
          })
      return {
        panel: appResult.panel,
        created: appResult.created,
        restoreFocus,
      }
    } catch (error) {
      await this.host.rollbackFailedTerminalAdoption(
        terminalGroup.identity,
        previousAppGroup,
        adoption.createdPanel,
        adoption.needsRelock,
      )
      throw error
    } finally {
      endPlacing()
    }
  }

  /** Creates and settles the Application panel inside an unlocked active output-terminal group, recording `adoption.createdPanel` immediately after creation so mid-settlement failure disposes it cleanly. */
  private async openAppInAdoptedTerminalGroup(
    adoption: { createdPanel?: vscode.WebviewPanel },
    signal: AbortSignal | undefined,
    lifetime: number,
    assertCurrent: () => void,
  ): Promise<{
    readonly panel: vscode.WebviewPanel
    readonly created: boolean
  }> {
    const { panel, created } = await this.host.ensureAppInQueue(assertCurrent)
    if (created) adoption.createdPanel = panel
    await this.host.settleInitialApp(signal, lifetime)
    assertCurrent()
    return { panel, created }
  }

  /**
   * Reserves an unlocked left editor column (the Application view's place) for a non-page run's live read-only output terminal, and keeps its turn of the layout queue until the run's terminal opened there and the place was completed ({@link finalizeOutputTerminalGroup}).
   * Why the turn is kept: the caller opens its terminal after the reservation answered. An entry of the Study that began in between measured the groups, saw the terminal's tab arrive and refused with "Native pane, group or focus changed while presentation waited", as if the learner had moved something; the sentence then stayed in the Study into the saved replay (Cycle 0191 native check, 12 ms apart).
   * The queue is free again once the place is completed or released, once `signal` aborts, and at the latest after {@link PRESENTATION_READY_TIMEOUT_MS}, so a caller that does neither never holds the Study.
   * Called by {@link StudyPresentation.prepareOutputTerminalPlace} from {@link OwnedNodeTestRun}, {@link OwnedNodeScriptRun} and {@link OwnedNodeServerRun}.
   * The output of an earlier run, kept since that run's end ({@link StudyWorkspace.keptOutputs}), goes first: the new one takes its column.
   * @param signal - Optional cancellation signal for reservation waits.
   * @param isBesideTabs - Whether the run asks for the place of last resort, a tab beside the ones that are there.
   * @returns An {@link OutputTerminalPlacement} describing the target column, post-open lock/focus handoff, and empty-group release.
   * @throws When the place needs the focus the work window does not have ({@link reachesOutputColumnWithoutFocus}), or left-group creation fails.
   * @example const placement = await workspace.prepareOutputTerminalPlace(signal)
   */
  async prepareOutputTerminalPlace(
    signal?: AbortSignal,
    isBesideTabs = false,
  ): Promise<OutputTerminalPlacement> {
    // A window whose focus the place needs is refused at once, also while another arrangement holds the queue, and before the earlier run's output goes.
    if (!isBesideTabs && !vscode.window.state.focused)
      await this.assertOutputColumnInReach()
    await this.host.keptOutputs.closeAll()
    if (isBesideTabs) return this.outputPlaceBesideTabs()
    // The earlier window's empty columns go before the new one comes: beside them it would be the third or the fourth.
    const leftovers = await this.retireLeftoversBeforeOutput(signal)
    const turn = createKeptTurn()
    signal?.addEventListener('abort', turn.end, { once: true })
    const reserved = new Promise<OutputTerminalPlacement>((resolve, reject) => {
      this.host
        .withLayout(signal, async (lifetime, assertCurrent) => {
          resolve(
            await this.reserveOutputTerminalPlace(
              turn,
              signal,
              { lifetime, assertCurrent },
              leftovers,
            ),
          )
          await turn.keep(assertCurrent, PRESENTATION_READY_TIMEOUT_MS)
        })
        .catch(reject)
        .finally(() => signal?.removeEventListener('abort', turn.end))
    })
    return reserved.catch(async (error: unknown) => {
      // Without a place no finalization gives the keyboard back that closing the leftovers took.
      await leftovers
        .chatReturn?.(true, undefined, 'leftoverProof')
        .catch(() => false)
      throw error
    })
  }

  /**
   * Retires the earlier window's proven leftover groups before a run's output column is placed ({@link ApplicationEditorGroup.retireLeftoversBeforePreparation}); called by {@link prepareOutputTerminalPlace}.
   * Why: a restart restores no pane, so the Application's locked column stays empty; the output then stood beside it, and the stopped source in a third column (Cycle 0195's Cursor stills).
   * An editor that refuses the close is told on the layout line and ends nothing: the run goes on beside the empty column.
   * @param signal - Cancellation of the reservation.
   * @returns What {@link ApplicationEditorGroup.retireLeftoversBeforePreparation} answers.
   * @throws The signal's reason when the run was cancelled.
   * @example const { proofKeptKeyboard, chatReturn } = await this.retireLeftoversBeforeOutput(signal)
   */
  private async retireLeftoversBeforeOutput(
    signal: AbortSignal | undefined,
  ): ReturnType<ApplicationEditorGroup['retireLeftoversBeforePreparation']> {
    try {
      return await this.host.retireLeftoversBeforePreparation(signal)
    } catch (error) {
      signal?.throwIfAborted()
      this.host.report('layout', error)
      return { proofKeptKeyboard: false, chatReturn: undefined }
    }
  }

  /**
   * Refuses a reservation of {@link prepareOutputTerminalPlace} that needs the window's focus, asked only while another window or app has it; the run then asks again once the focus is back.
   * @returns Once the place can be prepared now.
   * @throws The sentence that names the window to focus.
   * @example if (!vscode.window.state.focused) await this.assertOutputColumnInReach()
   */
  async assertOutputColumnInReach(): Promise<void> {
    if (!(await this.reachesOutputColumnWithoutFocus()))
      throw new Error(
        'Focus this Codebook window before preparing its output terminal group.',
      )
  }

  /**
   * Says whether a run's output gets its left column while another window or app has the focus; asked by {@link assertOutputColumnInReach}.
   * Why: a learner asks the chat and turns to the browser, and the run starts in a window without the focus. Only a focus command needs that focus. `newGroupLeft` and `lockEditorGroup` act on the group the editor names as active, and move the keyboard only where the editor area had it, never from the chat (VS Code 1.151.1, Devin Desktop 3.18.13 and Antigravity 2.10.0, `AbstractCreateEditorGroupAction`).
   * @returns
   * - `true` when the first group is the active one of the only editor part, so no focus command runs.
   * - `false` in Cursor, whose chat part may be the active one unlisted; beside an open Study or an earlier window's leftover, whose arrangement moves the focus; while the learner is known to work in the file in front; and while a chat or another extension's page is in front of the group, which would lose the keyboard.
   * @example await this.reachesOutputColumnWithoutFocus() // => true in VS Code with one group, after the learner typed in the side bar's chat and went to the browser
   */
  private async reachesOutputColumnWithoutFocus(): Promise<boolean> {
    if (
      this.host.isCursorHost() ||
      this.host.opened ||
      this.host.app ||
      this.host.leftoversOfEarlierWindow().length > 0 ||
      !this.isFirstGroupActiveWithoutKeptOutput() ||
      this.isKeyboardPlaceInFrontTab()
    )
      return false
    // A floating window of files is another editor part, which the commands could act in.
    return this.isOnlyEditorPart(
      editorLayoutGroupCount(await this.host.readEditorLayout()) ?? 0,
    )
  }

  /**
   * Says whether the tab in front of the active group has the keyboard, as far as the editor tells: a new group would take it, and nothing gives it back in a window without the focus. Asked by {@link reachesOutputColumnWithoutFocus}.
   * @returns `true` for the file the learner is known to work in, for a chat in an editor tab, and for a page of another extension, which can be a chat.
   * @example this.isKeyboardPlaceInFrontTab() // => false after the learner typed in the side bar's chat, with their file in front
   */
  private isKeyboardPlaceInFrontTab(): boolean {
    const inFront = vscode.window.tabGroups.activeTabGroup.activeTab?.input
    return (
      this.host.knowsLearnersPlace(undefined) ||
      isChatEditorTabInput(inFront, Reflect.get(vscode, 'TabInputChat')) ||
      this.host.isOtherExtensionsPage(inFront)
    )
  }

  /**
   * Says whether the first group is the active one, or will be once the output of the run before is gone, whose column goes with its terminal; asked by {@link reachesOutputColumnWithoutFocus}.
   * @returns `false` when another column of the learner's is the active one.
   * @example this.isFirstGroupActiveWithoutKeptOutput() // => true with an ended run's output at the left and only the source beside it
   */
  private isFirstGroupActiveWithoutKeptOutput(): boolean {
    const staying = vscode.window.tabGroups.all.filter((group) => {
      const identity = this.host.editorGroupIdentities.get(group)
      return !(
        !this.host.keptOutputs.isEmpty &&
        identity &&
        this.ownedOutputTerminalGroups.has(identity) &&
        group.tabs.length === 1
      )
    })
    const active = vscode.window.tabGroups.activeTabGroup
    return (
      staying.length === 1 ||
      (staying.includes(active) &&
        staying.every((group) => group.viewColumn >= active.viewColumn))
    )
  }

  /**
   * Measures the main editor and prepares the column of {@link prepareOutputTerminalPlace} inside its turn of the layout queue.
   * Reuses an already-open {@link StudyWorkspace.applicationGroup} when present, or the Application of an open Study once it has a group of its own ({@link claimStudyApplicationGroup}); otherwise focuses main group 1 and runs `workbench.action.newGroupLeft` so the caller can open its terminal in `ViewColumn.One` before {@link finalizeOutputTerminalGroup} locks it and returns keyboard focus.
   * @param turn - The reservation's kept turn, in which the place is completed.
   * @param signal - Cancellation of the reservation.
   * @param queued - The turn's reader lifetime, and the check that rejects once a newer navigation owns the layout.
   * @param leftovers - What {@link retireLeftoversBeforeOutput} did to the keyboard: the return it owes, or that the main editor keeps it.
   * @returns The reserved place.
   * @throws When the place needs the focus the work window does not have, or left-group creation fails.
   * @example const placement = await this.reserveOutputTerminalPlace(turn, signal, { lifetime, assertCurrent })
   */
  private async reserveOutputTerminalPlace(
    turn: KeptTurn,
    signal: AbortSignal | undefined,
    queued: { lifetime: number; assertCurrent: () => void },
    leftovers: Awaited<
      ReturnType<OutputTerminalColumn['retireLeftoversBeforeOutput']>
    >,
  ): Promise<OutputTerminalPlacement> {
    const { assertCurrent } = queued
    if (!vscode.window.state.focused) {
      await this.assertOutputColumnInReach()
      assertCurrent()
    }
    // The debugger's file would take the place of a preview beside the output.
    await this.host.keepPreviewsForPanes(signal)
    assertCurrent()
    // Capture focus return before readMainEditorGrid or unlock borrows main-editor focus from Cursor's Agent chat.
    const returnFocus = this.host.captureApplicationPreparationReturn(
      undefined,
      undefined,
      leftovers.chatReturn,
    )
    const claimTookKeyboard = await this.claimStudyApplicationGroup(
      signal,
      queued,
    )
    const reused = this.reusableApplicationGroupForTerminal()
    if (reused)
      return this.prepareReusedOutputTerminalGroup(
        turn,
        { ...reused, claimTookKeyboard },
        returnFocus,
        signal,
        assertCurrent,
      )
    const grid = await this.host.readMainEditorGrid(signal, assertCurrent)
    assertCurrent()
    grid.assertUnchanged()
    const onlyEditorPart = this.isOnlyEditorPart(grid.groups.length)
    const allocated = await this.placeOutputColumn(
      grid,
      onlyEditorPart,
      signal,
      assertCurrent,
    )
    const state = {
      identity: allocated.identity,
      reused: false,
      openedWithMultipleGroups: vscode.window.tabGroups.all.length > 1,
      onlyEditorPart,
      mainGroupCount: allocated.mainGroupCount,
      layoutBefore: allocated.layoutBefore,
      sourceFocusTookKeyboard:
        allocated.tookKeyboard || leftovers.proofKeptKeyboard,
      returnFocus,
      priorTerminalCounts: new Map<string, number>(),
      expectedTerminalLabel: undefined as string | undefined,
      ownedTerminalLabel: undefined as string | undefined,
      finalized: false,
      locked: false,
      released: false,
    }
    this.host.knownMainEditorGroupIdentities.add(allocated.identity)
    this.ownedOutputTerminalStates.set(allocated.identity, state)
    return this.createOutputTerminalPlacementHandle(
      turn,
      vscode.ViewColumn.One,
      state,
    )
  }

  /**
   * Gives a run's output its column at the left: the earlier window's lone leftover ({@link StudyWorkspace.loneLeftover}), or a new group beside the main editor's others; called by {@link reserveOutputTerminalPlace} for a run that takes no open Application's group.
   * The lone leftover is used where it stands, because no close removes a window's only group: beside a new column it would stay empty and locked, and VS Code would open the stopped source in a third one.
   * @param grid - The main editor as {@link StudyWorkspace.readMainEditorGrid} just measured it.
   * @param onlyEditorPart - Whether the main editor is the only editor part.
   * @param signal - Cancellation of the reservation.
   * @param assertCurrent - The queue's check that the reservation is still current.
   * @returns The unlocked group, the main editor's group count with it, whether the keyboard was taken, and the grid of before where its widths are owed back.
   * @throws What {@link allocateOutputTerminalGroup} and the unlock throw.
   * @example const { identity, mainGroupCount } = await this.placeOutputColumn(grid, true, signal, assertCurrent) // => a new group, 2
   */
  private async placeOutputColumn(
    grid: Awaited<ReturnType<StudyWorkspace['readMainEditorGrid']>>,
    onlyEditorPart: boolean,
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<{
    identity: symbol
    mainGroupCount: number
    tookKeyboard: boolean
    layoutBefore?: unknown
  }> {
    const leftover = this.loneLeftoverOf(grid.groups)
    if (leftover) {
      this.host.loneLeftover = undefined
      try {
        const tookKeyboard = await this.host.whilePlacing(() =>
          this.unlockGroupWithRollback(
            leftover,
            false,
            signal,
            assertCurrent,
            !onlyEditorPart,
          ),
        )
        this.ownedOutputTerminalGroups.set(leftover, undefined)
        return { identity: leftover, mainGroupCount: 1, tookKeyboard }
      } catch {
        // Beside Cursor's chat a column without a lock reports no unlock; the output then gets a column of its own.
        assertCurrent()
        signal?.throwIfAborted()
      }
    }
    const allocated = await this.allocateOutputTerminalGroup(
      grid.groups.length,
      this.snapshotTabGroupOrigins(),
      signal,
      assertCurrent,
    )
    const placed = {
      identity: allocated.identity,
      mainGroupCount:
        grid.groups.length + (allocated.hasClosedFirstOriginal ? 0 : 1),
      tookKeyboard: allocated.sourceFocusTookKeyboard,
    }
    // One group gave the new one half of its width, and gets it back by itself.
    if (grid.groups.length < 2) return placed
    await this.shareColumnsWithOutput(grid.layout, assertCurrent)
    return { ...placed, layoutBefore: grid.layout }
  }

  /**
   * Finds the empty column that stayed because it is the main editor's only group ({@link StudyWorkspace.loneLeftover}); asked by {@link placeOutputColumn}.
   * @param groups - The main editor's groups now.
   * @returns That group's identity while it is still the only one and empty; `undefined` otherwise.
   * @example this.loneLeftoverOf(grid.groups) // => undefined once the learner opened a file in it
   */
  private loneLeftoverOf(
    groups: readonly vscode.TabGroup[],
  ): symbol | undefined {
    const [group, ...others] = groups
    if (!group || others.length || group.tabs.length) return undefined
    const identity = this.host.editorGroupIdentities.get(group)
    return identity === this.host.loneLeftover ? identity : undefined
  }

  /**
   * Shares the widths of a grid Codebook arranged with the output column that just came beside it; called by {@link placeOutputColumn}. A grid Codebook never arranged is the learner's, whose columns keep what the editor gave them.
   * @param before - The grid before the column.
   * @param assertCurrent - The queue's check that the reservation is still current.
   * @throws What `assertCurrent` throws.
   * @example await this.shareColumnsWithOutput(grid.layout, assertCurrent) // 227 | 455 | 398 | 220 becomes 325 each
   */
  private async shareColumnsWithOutput(
    before: unknown,
    assertCurrent: () => void,
  ): Promise<void> {
    if (!this.host.confirmedColumns) return
    const after = await this.host.readEditorLayout()
    assertCurrent()
    await this.host.whilePlacing(() =>
      this.host.shareColumnsAfterChange(before, after, assertCurrent),
    )
  }

  /**
   * Gives a run's output the place of last resort, a tab beside the ones of the first column that shows a file, after the editor refused it a column of its own; called by {@link prepareOutputTerminalPlace}.
   * An empty column of the learner's is passed over: the editor would remove it with the terminal.
   * @returns A place that is neither locked nor released; only the terminal itself is kept after the run.
   * @example this.outputPlaceBesideTabs().viewColumn // => 2 beside an empty first column
   */
  private outputPlaceBesideTabs(): OutputTerminalPlacement {
    const column = vscode.window.tabGroups.all.find((group) =>
      group.tabs.some((tab) => Reflect.has(Object(tab.input), 'uri')),
    )
    return {
      viewColumn: column?.viewColumn ?? vscode.ViewColumn.One,
      finalizeAfterOpen: (): Promise<void> => Promise.resolve(),
      release: (): Promise<void> => Promise.resolve(),
      keepAfterRun: (close) => this.host.keptOutputs.keep(close),
    }
  }

  /** Builds the {@link OutputTerminalPlacement} handle binding finalize, release, and unexpected-close callbacks to `state`. */
  private createOutputTerminalPlacementHandle(
    turn: KeptTurn,
    viewColumn: vscode.ViewColumn,
    state: OutputTerminalFinalizationState,
  ): OutputTerminalPlacement {
    return {
      viewColumn,
      finalizeAfterOpen: (
        finalizeSignal?: AbortSignal,
        expectedTerminalName?: string,
      ): Promise<void> =>
        this.finalizeOutputTerminalGroup(
          turn,
          state,
          finalizeSignal,
          expectedTerminalName,
        ),
      release: (): Promise<void> => {
        turn.end()
        return this.releaseOutputTerminalGroup(state)
      },
      noteTerminalName: (name): void => {
        state.expectedTerminalLabel = name
      },
      noteTerminalClosed: (): void => this.noteOwnedOutputTerminalClosed(state),
      keepAfterRun: (close) => this.host.keptOutputs.keep(close),
    }
  }

  /** Finds a visible tab group by its internal {@link StudyWorkspace.editorGroupIdentities} symbol. */
  findTabGroupByIdentity(identity: symbol): vscode.TabGroup | undefined {
    return vscode.window.tabGroups.all.find(
      (candidate) =>
        this.host.editorGroupIdentities.get(candidate) === identity,
    )
  }

  /** Lists labels of editor-terminal tabs currently present in `group`. */
  private terminalTabLabelsInGroup(group: vscode.TabGroup): string[] {
    if (typeof vscode.TabInputTerminal !== 'function') return []
    return group.tabs
      .filter((tab) => tab.input instanceof vscode.TabInputTerminal)
      .map((tab) => tab.label)
  }

  /** Reports whether `identity` still belongs to the active non-parked Application group holding `this.host.app`. */
  private isReusedApplicationStillOwned(identity: symbol): boolean {
    const owned = this.host.liveOwnedApplicationGroup()
    return owned !== undefined && owned.identity === identity
  }

  /**
   * Gives the Application of an open Study a left group of its own before a run's output terminal opens, exactly as a browser run's Application gets one ({@link ApplicationEditorGroup.prepareApplicationLayout}).
   * Why: a Study opened by itself shows its Application in the learner's first group, which Codebook does not own. The terminal then got a new column beside it: four columns, the stopped source in the Application's group, and a Study that asked the learner to restore a layout they had not touched (Cycle 0192 native check).
   * Called by {@link reserveOutputTerminalPlace}; does nothing without an open Application, for one that has its group, and for a Study whose source stands in a group of the learner's.
   * @param signal - Cancellation of the reservation.
   * @param queued - The kept turn's reader lifetime and current check.
   * @returns Whether the arrangement took the keyboard, which the terminal's finalization gives back.
   * @throws What the preparation of a browser run throws, such as leftover panes; the run then opens its terminal without a reserved place.
   * @example const claimTookKeyboard = await this.claimStudyApplicationGroup(signal, { lifetime, assertCurrent })
   */
  private async claimStudyApplicationGroup(
    signal: AbortSignal | undefined,
    queued: { lifetime: number; assertCurrent: () => void },
  ): Promise<boolean> {
    if (!this.host.app || this.host.applicationGroup) return false
    // A Study that borrowed the learner's own second group has no source group to give up: its Application stays, and only the terminal's column comes and goes.
    if (!this.host.retirableSource(vscode.window.tabGroups.all)) return false
    const { restoreFocus } = await this.host.prepareApplicationLayout(signal, {
      ...queued,
      placesStopFileDestination: true,
    })
    return restoreFocus !== undefined
  }

  /** Finds an existing, non-parked {@link StudyWorkspace.applicationGroup} whose live Application webview still sits in it so a non-page run's output terminal can reuse that group without hijacking closed or learner-moved groups. */
  private reusableApplicationGroupForTerminal():
    { group: vscode.TabGroup; identity: symbol } | undefined {
    const owned = this.host.liveOwnedApplicationGroup()
    if (!owned) return undefined
    const group = this.findTabGroupByIdentity(owned.identity)
    return group ? { group, identity: owned.identity } : undefined
  }

  /**
   * Says that the main editor is the only editor part, so a command without an argument (`newGroupLeft`, the group lock and unlock) acts on the group the editor names as active, and needs no focus command before it.
   * Counting the groups proves it outside Cursor. In Cursor it proves nothing: 3.36.4 lists no group for its Agent part, names the main editor's group while the chat holds the keyboard, and then adds a new group beside the chat, which leaves the window (Cycle 0193: a run after View: Close All Editors showed no output and pushed the chat out; the probe that skipped the focus command did the same).
   * Asked by {@link StudyWorkspace.focusApplicationSourceGroup}, {@link ApplicationEditorGroup.reserveApplicationGroup}, {@link RunStopFiles.prepareRetainedStopFileDestination}, {@link readVerifiedMainEditorGrid} and the output terminal's reservation, reuse and adoption.
   * @param mainGroupCount - The main editor's measured group count.
   * @returns `true` when the listed groups are all the main editor's and the editor is not Cursor; `false` otherwise.
   * @example this.isOnlyEditorPart(1) // => true in VS Code with one group; false in Cursor, whose chat may stand beside it unlisted
   */
  isOnlyEditorPart(mainGroupCount: number): boolean {
    return (
      !this.host.isCursorHost() &&
      mainGroupCount === vscode.window.tabGroups.all.length
    )
  }

  /** Reports whether `tab` closed inside `identity` (matching `tab.group` when supplied by VS Code, or falling back to label match in simplified harnesses). */
  private isClosedTabInOwnedGroup(tab: vscode.Tab, identity: symbol): boolean {
    const tabGroup = (tab as { readonly group?: vscode.TabGroup }).group
    if (!tabGroup) return true
    return this.host.editorGroupIdentities.get(tabGroup) === identity
  }

  /** Reports whether `event.closed` contains a terminal tab matching `state`'s label in `state.identity`. */
  private closedEventMatchesOwnedTerminal(
    event: vscode.TabChangeEvent,
    state: OutputTerminalRetirementState,
  ): boolean {
    const target = state.ownedTerminalLabel ?? state.expectedTerminalLabel
    if (target === undefined) return false
    return event.closed.some(
      (tab) =>
        this.hasTerminalTabInput(tab) &&
        tab.label === target &&
        this.isClosedTabInOwnedGroup(tab, state.identity),
    )
  }

  /** Updates `state`'s tab-close tracking after `onDidChangeTabs` reported removal of a matching terminal tab. */
  private recordMatchingTabClose(
    state: OutputTerminalRetirementState,
    now: number,
  ): void {
    state.lastMatchingTabClosedAtMs = now
    if (state.terminalClosed) state.ownedTabRemoved = true
  }

  /** Records matching terminal-tab removals from `tabGroups.onDidChangeTabs` so retirement waits for async tab removal even if `pty.close()` fires first, and unlocks cleanly beside a learner's same-name terminal once our tab leaves. */
  noteClosedOutputTerminalTabs(event: vscode.TabChangeEvent): void {
    if (!this.ownedOutputTerminalStates.size || !event.closed.length) return
    const now = performance.now()
    for (const state of this.ownedOutputTerminalStates.values())
      if (this.closedEventMatchesOwnedTerminal(event, state))
        this.recordMatchingTabClose(state, now)
  }

  /** Reports whether a matching terminal-tab close event just arrived right before `pty.close()`. */
  private wasMatchingTabJustClosed(state: {
    readonly lastMatchingTabClosedAtMs?: number
  }): boolean {
    return (
      state.lastMatchingTabClosedAtMs !== undefined &&
      performance.now() - state.lastMatchingTabClosedAtMs <=
        OUTPUT_TERMINAL_TAB_CLOSED_FIRST_MS
    )
  }

  /** Clears a newly allocated group's live terminal label in {@link ownedOutputTerminalGroups} when `label` still matches. */
  private clearLiveOwnedGroupLabel(
    state: { readonly identity: symbol; readonly reused: boolean },
    label: string,
  ): void {
    if (
      !state.reused &&
      this.ownedOutputTerminalGroups.get(state.identity) === label
    )
      this.ownedOutputTerminalGroups.set(state.identity, undefined)
  }

  /** Latches confirmed terminal close (`pty.close()`) and drops live owned-label tracking immediately before `release()`, marking `ownedTabRemoved` only if tab removal was already observed right before `pty.close()`. */
  private noteOwnedOutputTerminalClosed(state: {
    readonly identity: symbol
    readonly reused: boolean
    ownedTerminalLabel: string | undefined
    terminalClosed?: boolean
    ownedTabRemoved?: boolean
    readonly lastMatchingTabClosedAtMs?: number
  }): void {
    state.terminalClosed = true
    if (this.wasMatchingTabJustClosed(state)) state.ownedTabRemoved = true
    const label = state.ownedTerminalLabel
    if (label === undefined) return
    state.ownedTerminalLabel = undefined
    this.forgetOwnedOutputTerminalLabel(state.identity, label)
    this.clearLiveOwnedGroupLabel(state, label)
  }

  /** Collects the tracked identity symbols currently assigned to groups in `current`. */
  private collectActiveGroupIdentities(
    current: readonly vscode.TabGroup[],
  ): Set<symbol> {
    const active = new Set<symbol>()
    for (const group of current) {
      const id = this.host.editorGroupIdentities.get(group)
      if (id) active.add(id)
    }
    return active
  }

  /** Drops closed group symbols from {@link StudyWorkspace.knownMainEditorGroupIdentities} and {@link StudyWorkspace.outputTerminalStopDestinationIdentities} so repeated runs do not grow the caches unboundedly. */
  pruneKnownMainEditorGroups(current: readonly vscode.TabGroup[]): void {
    if (
      !this.host.knownMainEditorGroupIdentities.size &&
      !this.host.outputTerminalStopDestinationIdentities.size
    )
      return
    const active = this.collectActiveGroupIdentities(current)
    this.pruneInactiveIdentities(
      this.host.knownMainEditorGroupIdentities,
      active,
    )
    this.pruneInactiveIdentities(
      this.host.outputTerminalStopDestinationIdentities,
      active,
    )
  }

  /** Removes every symbol in `tracked` not present in `active`. */
  private pruneInactiveIdentities(
    tracked: Set<symbol>,
    active: ReadonlySet<symbol>,
  ): void {
    for (const id of [...tracked]) if (!active.has(id)) tracked.delete(id)
  }

  /** Records a freshly created empty right-hand stop-destination column as a verified main-editor group eligible for in-place wrapper carry-over on first stop-file open. */
  rememberOutputTerminalStopDestination(
    group: vscode.TabGroup | undefined,
  ): void {
    if (!group) return
    const identity = this.host.editorGroupIdentities.get(group)
    if (!identity) return
    this.host.knownMainEditorGroupIdentities.add(identity)
    this.host.outputTerminalStopDestinationIdentities.add(identity)
  }

  /** Records verified main-editor group identities so output-terminal grid measurement never borrows a floating editor window. */
  rememberKnownMainEditorGroups(groups: readonly vscode.TabGroup[]): void {
    for (const group of groups) {
      const identity = this.host.editorGroupIdentities.get(group)
      if (identity) this.host.knownMainEditorGroupIdentities.add(identity)
    }
  }

  /** Reports whether `group` has a tracked identity previously verified to belong to the main editor part. */
  isKnownMainEditorGroup(group: vscode.TabGroup): boolean {
    const identity = this.host.editorGroupIdentities.get(group)
    return (
      identity !== undefined &&
      this.host.knownMainEditorGroupIdentities.has(identity)
    )
  }

  /** Records one verified live output-terminal label under `identity` (across both new and reused Application groups). */
  private recordOwnedOutputTerminalLabel(
    identity: symbol,
    label: string,
  ): void {
    const labels =
      this.ownedOutputTerminalLabels.get(identity) ?? new Map<string, number>()
    labels.set(label, (labels.get(label) ?? 0) + 1)
    this.ownedOutputTerminalLabels.set(identity, labels)
  }

  /** Decrements `label`'s reference count in `labels`, returning `true` when the map is now empty. */
  private decrementTrackedLabel(
    labels: Map<string, number>,
    label: string,
  ): boolean {
    const count = labels.get(label) ?? 0
    if (count > 1) labels.set(label, count - 1)
    else labels.delete(label)
    return labels.size === 0
  }

  /** Decrements one verified live output-terminal label under `identity`, deleting the map entry when empty. */
  private forgetOwnedOutputTerminalLabel(
    identity: symbol,
    label: string | undefined,
  ): void {
    if (label === undefined) return
    const labels = this.ownedOutputTerminalLabels.get(identity)
    if (labels && this.decrementTrackedLabel(labels, label))
      this.ownedOutputTerminalLabels.delete(identity)
  }

  /** Registers an unfinalized reused-Application terminal unlock token so deferred re-locks from earlier timed-out runs do not re-lock the group prematurely. */
  private registerReusedTerminalUnlock(identity: symbol, token: symbol): void {
    const active =
      this.activeReusedTerminalUnlocks.get(identity) ?? new Set<symbol>()
    active.add(token)
    this.activeReusedTerminalUnlocks.set(identity, active)
  }

  /** Clears a reused-Application terminal unlock token once finalized or released. */
  private clearReusedTerminalUnlock(
    identity: symbol,
    token: symbol | undefined,
  ): void {
    if (!token) return
    const active = this.activeReusedTerminalUnlocks.get(identity)
    if (!active) return
    active.delete(token)
    if (active.size === 0) this.activeReusedTerminalUnlocks.delete(identity)
  }

  /** Reports whether another unfinalized reused-Application reservation currently holds `identity` unlocked. */
  private hasOtherReusedTerminalUnlock(
    identity: symbol,
    token: symbol | undefined,
  ): boolean {
    const active = this.activeReusedTerminalUnlocks.get(identity)
    if (!active || active.size === 0) return false
    return [...active].some((candidate) => candidate !== token)
  }

  /** Reports whether `identity` currently matches `vscode.window.tabGroups.activeTabGroup`. */
  private isTabGroupIdentityActive(identity: symbol): boolean {
    return (
      this.host.editorGroupIdentities.get(
        vscode.window.tabGroups.activeTabGroup,
      ) === identity
    )
  }

  /** Reports whether `activeTabGroup` stayed on the same tracked group identity as `previousActive` across a forced Column-1 focus command. */
  private isSameNamedActiveGroup(
    previousActive: vscode.TabGroup,
    previousActiveIdentity: symbol | undefined,
  ): boolean {
    const current = vscode.window.tabGroups.activeTabGroup
    if (current === previousActive) return true
    return (
      previousActiveIdentity !== undefined &&
      this.host.editorGroupIdentities.get(current) === previousActiveIdentity
    )
  }

  /** Reports whether `previousActive` stayed the stale named group while `focusFirstEditorGroup` ran from a separate chat group, from Cursor N62 chat focus behind a main group, or off an active text editor onto Column 1's non-text tab. */
  private isStaleFirstGroupFocusUnreported(
    previousActive: vscode.TabGroup,
    previousActiveIdentity: symbol | undefined,
    hadExpectedOrigin: boolean,
  ): boolean {
    if (!this.isSameNamedActiveGroup(previousActive, previousActiveIdentity))
      return false
    if (this.host.namesAnotherEditorPartsTab(previousActive)) return true
    return hadExpectedOrigin && vscode.window.activeTextEditor === undefined
  }

  /** Reports whether a forced Column-1 focus command may proceed under Cursor's stale group name while the caller's subsequent checked lock/unlock confirms Column 1. */
  private isStaleChatGroupFocusEligible(
    group: vscode.TabGroup,
    allowStaleFirstGroupFocus: boolean,
    previousActive: vscode.TabGroup,
    previousActiveIdentity: symbol | undefined,
    hadExpectedOrigin: boolean,
  ): boolean {
    if (!allowStaleFirstGroupFocus || !vscode.window.state.focused) return false
    return (
      group.viewColumn === vscode.ViewColumn.One &&
      this.isStaleFirstGroupFocusUnreported(
        previousActive,
        previousActiveIdentity,
        hadExpectedOrigin,
      )
    )
  }

  /** Reports whether a Column-1 text editor directly reports keyboard focus after `focusFirstEditorGroup`. */
  private isColumnOneTextEditorFocused(group: vscode.TabGroup): boolean {
    if (group.viewColumn !== vscode.ViewColumn.One) return false
    return (
      this.host.textEditorColumnOf(
        vscode.window.activeTextEditor,
        vscode.ViewColumn.One,
      ) === vscode.ViewColumn.One
    )
  }

  /** Reports whether Cursor N62 already named `identity` before `focusFirstEditorGroup` while Agent chat held keyboard focus, requiring a lock-change report to confirm the command took effect. */
  private isUnconfirmedN62SameGroupFocus(
    identity: symbol,
    allowStaleFirstGroupFocus: boolean,
    previousActiveIdentity: symbol | undefined,
    hadChatBehindMainGroup: boolean,
  ): boolean {
    return (
      allowStaleFirstGroupFocus &&
      hadChatBehindMainGroup &&
      previousActiveIdentity === identity
    )
  }

  /** Resolves whether `identity` became active directly (by active group or Column-1 text editor) or under Cursor's opt-in stale group name after a forced Column-1 focus command. */
  private resolveFocusedTabGroupResult(
    identity: symbol,
    allowStaleFirstGroupFocus: boolean,
    previousActive: vscode.TabGroup,
    previousActiveIdentity: symbol | undefined,
    hadActiveTextEditor: boolean,
    hadChatBehindMainGroup: boolean,
  ): { active: boolean; tookKeyboard: boolean; staleChatName: boolean } {
    const currentGroup = this.findTabGroupByIdentity(identity)
    if (!currentGroup)
      return { active: false, tookKeyboard: true, staleChatName: false }
    if (this.isColumnOneTextEditorFocused(currentGroup))
      return { active: true, tookKeyboard: true, staleChatName: false }
    if (this.isTabGroupIdentityActive(identity))
      return {
        active: true,
        tookKeyboard: true,
        staleChatName: this.isUnconfirmedN62SameGroupFocus(
          identity,
          allowStaleFirstGroupFocus,
          previousActiveIdentity,
          hadChatBehindMainGroup,
        ),
      }
    const staleChatName = this.isStaleChatGroupFocusEligible(
      currentGroup,
      allowStaleFirstGroupFocus,
      previousActive,
      previousActiveIdentity,
      hadActiveTextEditor || hadChatBehindMainGroup,
    )
    return { active: staleChatName, tookKeyboard: true, staleChatName }
  }

  /** Ensures a checked unlock that relied on Cursor's stale group name received a native lock-change report rather than silently running against an ignored focus command. */
  private assertStaleChatUnlockReported(
    staleChatName: boolean,
    unlockReport: { readonly reported: boolean },
  ): void {
    if (staleChatName && !unlockReport.reported)
      throw new Error(
        'Native focus changed before the reused Application group could be unlocked for output.',
      )
  }

  /** Focuses a tab group by its tracked identity and confirms it became `activeTabGroup` before any active-group command runs; pass `forceFocus: true` beside a separate editor part and `allowStaleFirstGroupFocus: true` ONLY when a subsequent checked lock/unlock report verifies Column 1. */
  async focusTabGroupByIdentity(
    identity: symbol,
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
    forceFocus = false,
    allowStaleFirstGroupFocus = false,
  ): Promise<{
    active: boolean
    tookKeyboard: boolean
    staleChatName: boolean
  }> {
    const group = this.findTabGroupByIdentity(identity)
    if (!group)
      return { active: false, tookKeyboard: false, staleChatName: false }
    if (!forceFocus && vscode.window.tabGroups.activeTabGroup === group)
      return { active: true, tookKeyboard: false, staleChatName: false }
    const focusCommand = focusEditorGroupCommand(group.viewColumn)
    if (!focusCommand)
      return { active: false, tookKeyboard: false, staleChatName: false }
    const previousActive = vscode.window.tabGroups.activeTabGroup
    const previousActiveIdentity =
      this.host.editorGroupIdentities.get(previousActive)
    const hadActiveTextEditor = vscode.window.activeTextEditor !== undefined
    const hadChatBehindMainGroup = this.host.chatPartHasKeyboard()
    this.host.assertKeyboardMayMove(signal)
    await this.host.executeEditorCommand(focusCommand)
    assertCurrent()
    if (!this.isTabGroupIdentityActive(identity)) {
      await this.host.waitForLateGroupActivation(identity, signal)
      assertCurrent()
    }
    return this.resolveFocusedTabGroupResult(
      identity,
      allowStaleFirstGroupFocus,
      previousActive,
      previousActiveIdentity,
      hadActiveTextEditor,
      hadChatBehindMainGroup,
    )
  }

  /** Reports whether an active-group lock/unlock command changed a different (or untracked) group than `expectedIdentity`. */
  private isMisdirectedLockReport(
    report: { readonly reported: boolean; readonly identity?: symbol },
    expectedIdentity: symbol,
  ): boolean {
    return report.reported && report.identity !== expectedIdentity
  }

  /** Takes the output column's lock off the group it reached instead, an empty one of the learner's included; a group without an identity, and a refused unlock, stay as they are. */
  private async unlockTrackedForeignLock(
    identity: symbol | undefined,
  ): Promise<void> {
    if (identity === undefined) return
    await this.host
      .unlockLearnerGroupTheLockChanged(identity, () => undefined, true)
      .catch(() => undefined)
  }

  /** Verifies a best-effort rollback lock landed on `identity`, unlocking any learner group it accidentally locked instead and rejecting an unreported lock under stale chat focus. */
  private async settleBestEffortRelockReport(
    report: { readonly reported: boolean; readonly identity?: symbol },
    identity: symbol,
    staleChatName = false,
  ): Promise<boolean> {
    if (staleChatName && !report.reported) return false
    if (!this.isMisdirectedLockReport(report, identity)) return true
    await this.unlockTrackedForeignLock(report.identity)
    return false
  }

  /** Counts occurrences of each editor-terminal tab label currently in `group` so reused groups detect newly added same-name terminals accurately. */
  private countTerminalLabelsInGroup(
    group: vscode.TabGroup,
  ): Map<string, number> {
    const counts = new Map<string, number>()
    for (const label of this.terminalTabLabelsInGroup(group))
      counts.set(label, (counts.get(label) ?? 0) + 1)
    return counts
  }

  /** Focuses and checked-locks a single group identity under window-focus guard; returns `false` on command rejection, unreported stale-chat focus, or misdirected focus (rolling back any accidental learner lock). */
  private async bestEffortRelockIdentity(identity: symbol): Promise<boolean> {
    if (!vscode.window.state.focused) return false
    const refocused = await this.focusTabGroupByIdentity(
      identity,
      undefined,
      () => undefined,
      true,
      true,
    ).catch(() => ({
      active: false,
      tookKeyboard: false,
      staleChatName: false,
    }))
    if (!refocused.active) return false
    let report: { readonly reported: boolean; readonly identity?: symbol }
    try {
      report = await this.host.changeActiveEditorGroupLock(
        'workbench.action.lockEditorGroup',
        true,
      )
    } catch {
      return false
    }
    return this.settleBestEffortRelockReport(
      report,
      identity,
      refocused.staleChatName,
    )
  }

  /** Re-locks a foreign group that was accidentally unlocked when focus shifted right before `unlockEditorGroup`, always throwing on any misdirected unlock (including untracked foreign groups). */
  private async rollbackMisdirectedUnlock(
    unlockReport: { readonly reported: boolean; readonly identity?: symbol },
    expectedIdentity: symbol,
  ): Promise<void> {
    if (!this.isMisdirectedLockReport(unlockReport, expectedIdentity)) return
    if (unlockReport.identity !== undefined)
      await this.bestEffortRelockIdentity(unlockReport.identity)
    throw new Error(
      'Native focus changed before the reused Application group could be unlocked for output.',
    )
  }

  /** Verifies `identity` is still owned by Codebook before an aborted-unlock re-lock runs (checking reused Application ownership or active live output-terminal ownership). */
  private isOwnedForAbortedRelock(
    identity: symbol,
    requireReusedApplication: boolean,
  ): boolean {
    if (requireReusedApplication)
      return this.isReusedApplicationStillOwned(identity)
    return (
      this.ownedOutputTerminalGroups.has(identity) &&
      this.groupHasLiveTerminalTab(identity)
    )
  }

  /** Schedules {@link runQueuedAbortedRelock} on window-focus return so an aborted unlock re-locks inside `withLayout` and `beginPlacing`. */
  private deferAbortedRelock(
    identity: symbol,
    requireReusedApplication: boolean,
  ): void {
    this.scheduleWindowFocusRepair(
      () =>
        void this.runQueuedAbortedRelock(identity, requireReusedApplication),
    )
  }

  /** Runs a deferred aborted-unlock re-lock serialized on {@link StudyWorkspace.withRetirementQueue} and `beginPlacing`, surviving `repositoryNavigation` changes while re-verifying focus and ownership before touching locks. */
  private async runQueuedAbortedRelock(
    identity: symbol,
    requireReusedApplication: boolean,
  ): Promise<void> {
    await this.host
      .withRetirementQueue(async () => {
        const endPlacing = this.host.beginPlacing()
        try {
          await this.relockAfterAbortedUnlock(
            identity,
            requireReusedApplication,
          )
        } finally {
          endPlacing()
        }
      })
      .catch(() => undefined)
  }

  /** Attempts a best-effort re-lock for `identity`, deferring retry until window focus returns when the lock attempt lost focus; called by {@link relockAfterAbortedUnlock}. */
  private async retryOrDeferAbortedRelock(
    identity: symbol,
    requireReusedApplication: boolean,
  ): Promise<void> {
    const locked = await this.bestEffortRelockIdentity(identity)
    if (locked) {
      this.host.unlockedReusedApplicationGroups.delete(identity)
      return
    }
    if (!vscode.window.state.focused)
      this.deferAbortedRelock(identity, requireReusedApplication)
  }

  /** Reports whether a reused-Application re-lock is no longer needed because another reservation owns the unlock or the group is already re-locked. */
  private isReusedAbortedRelockUnneeded(
    identity: symbol,
    requireReusedApplication: boolean,
  ): boolean {
    if (!requireReusedApplication) return false
    return (
      !this.host.unlockedReusedApplicationGroups.has(identity) ||
      this.hasOtherReusedTerminalUnlock(identity, undefined)
    )
  }

  /** Best-effort re-lock after an unlock threw on abort/supersession before returning a placement handle; yields to newer reused-Application reservations or already-locked groups and defers retry on focus loss. */
  async relockAfterAbortedUnlock(
    identity: symbol,
    requireReusedApplication: boolean,
  ): Promise<void> {
    if (!this.isOwnedForAbortedRelock(identity, requireReusedApplication))
      return
    if (this.isReusedAbortedRelockUnneeded(identity, requireReusedApplication))
      return
    if (!vscode.window.state.focused) {
      this.deferAbortedRelock(identity, requireReusedApplication)
      return
    }
    await this.retryOrDeferAbortedRelock(identity, requireReusedApplication)
  }

  /** Focuses and unlocks `identity` for opening an owned terminal or Application tab, rolling back misdirected unlocks and re-locking on abort before returning. */
  private async unlockGroupWithRollback(
    identity: symbol,
    requireReusedApplication: boolean,
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
    forceFocus = false,
  ): Promise<boolean> {
    const focused = await this.focusTabGroupByIdentity(
      identity,
      signal,
      assertCurrent,
      forceFocus,
      forceFocus,
    )
    if (!focused.active)
      throw new Error(
        'Native focus changed before the reused Application group could be unlocked for output.',
      )
    const unlockReport = await this.host.changeActiveEditorGroupLock(
      'workbench.action.unlockEditorGroup',
      true,
    )
    if (!this.host.unlockedReusedApplicationGroups.has(identity))
      this.assertStaleChatUnlockReported(focused.staleChatName, unlockReport)
    await this.rollbackMisdirectedUnlock(unlockReport, identity)
    if (requireReusedApplication)
      this.host.unlockedReusedApplicationGroups.add(identity)
    try {
      assertCurrent()
    } catch (error) {
      await this.relockAfterAbortedUnlock(identity, requireReusedApplication)
      throw error
    }
    return focused.tookKeyboard
  }

  /** Temporarily unlocks an existing locked Application group so `createTerminal` lands inside it rather than redirecting to column 2; `finalizeAfterOpen` (and `release` on failure) re-locks it without retiring the group. */
  private async prepareReusedOutputTerminalGroup(
    turn: KeptTurn,
    {
      group: reused,
      identity,
      claimTookKeyboard,
    }: { group: vscode.TabGroup; identity: symbol; claimTookKeyboard: boolean },
    returnFocus: ReturnType<
      PreparationKeyboard['captureApplicationPreparationReturn']
    >,
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<OutputTerminalPlacement> {
    const mainGroupCount =
      this.host.applicationGroup?.count ?? vscode.window.tabGroups.all.length
    this.host.knownMainEditorGroupIdentities.add(identity)
    const onlyEditorPart = this.isOnlyEditorPart(mainGroupCount)
    const priorTerminalCounts = this.countTerminalLabelsInGroup(reused)
    const endPlacing = this.host.beginPlacing()
    let sourceFocusTookKeyboard = false
    try {
      sourceFocusTookKeyboard = await this.unlockGroupWithRollback(
        identity,
        true,
        signal,
        assertCurrent,
        !onlyEditorPart,
      )
    } finally {
      endPlacing()
    }
    const token = Symbol('reused-output-terminal-unlock')
    this.registerReusedTerminalUnlock(identity, token)
    const state = {
      identity,
      token,
      reused: true,
      onlyEditorPart,
      mainGroupCount,
      sourceFocusTookKeyboard: sourceFocusTookKeyboard || claimTookKeyboard,
      returnFocus,
      priorTerminalCounts,
      expectedTerminalLabel: undefined as string | undefined,
      ownedTerminalLabel: undefined as string | undefined,
      finalized: false,
      locked: false,
      released: false,
      relockScheduled: false,
    }
    return this.createOutputTerminalPlacementHandle(
      turn,
      reused.viewColumn,
      state,
    )
  }

  /** Captures each visible tab group's identity, column, and emptiness before a left-column insertion. */
  snapshotTabGroupOrigins(): {
    identity: symbol | undefined
    column: vscode.ViewColumn
    isEmpty: boolean
  }[] {
    return vscode.window.tabGroups.all.map((group) => ({
      identity: this.host.editorGroupIdentities.get(group),
      column: group.viewColumn,
      isEmpty: group.tabs.length === 0,
    }))
  }

  /** Inserts an unlocked left column via `workbench.action.newGroupLeft`, after focusing main group 1 in a window that has the focus; retires the empty group on failure so no orphan remains. */
  private async allocateOutputTerminalGroup(
    mainGroupCount: number,
    originals: readonly {
      identity: symbol | undefined
      column: vscode.ViewColumn
      isEmpty: boolean
    }[],
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<{
    identity: symbol
    hasClosedFirstOriginal: boolean
    sourceFocusTookKeyboard: boolean
  }> {
    let allocated: symbol | undefined
    const endPlacing = this.host.beginPlacing()
    try {
      const { identity, hasClosedFirstOriginal, sourceFocusTookKeyboard } =
        vscode.window.state.focused
          ? await this.host.insertUnlockedLeftGroup(
              mainGroupCount,
              originals,
              assertCurrent,
            )
          : await this.host.insertLeftGroupWithoutFocus(
              originals,
              assertCurrent,
            )
      allocated = identity
      this.ownedOutputTerminalGroups.set(identity, undefined)
      assertCurrent()
      this.host.assertOriginalGroupsSurvived(originals, hasClosedFirstOriginal)
      // A focus command that ran as the window lost the focus proves nothing.
      if (sourceFocusTookKeyboard && !vscode.window.state.focused)
        throw new Error(
          'Native focus changed before the output terminal group could be reserved.',
        )
      await this.host.waitForLateGroupActivation(identity, signal)
      assertCurrent()
      return { identity, hasClosedFirstOriginal, sourceFocusTookKeyboard }
    } catch (error) {
      if (allocated) {
        await this.host.retireEmptyOwnedGroup(allocated).catch(() => undefined)
        this.ownedOutputTerminalGroups.delete(allocated)
      }
      throw error
    } finally {
      endPlacing()
    }
  }

  /** Reports whether `value` is a non-null plain object record suitable for reading keyed VS Code settings such as `workbench.editor.autoLockGroups`. */
  private isPlainConfigRecord(
    value: unknown,
  ): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }

  /** Reports whether VS Code/Cursor's `workbench.editor.autoLockGroups` keeps `terminalEditor` auto-locking enabled (default `true` when unset or when the key is omitted from an object; disabled by non-object values such as `false`/`null` or `{ terminalEditor: false }`). */
  private autoLocksTerminalEditorGroups(): boolean {
    const autoLock: unknown = vscode.workspace
      .getConfiguration('workbench.editor')
      .get('autoLockGroups')
    if (autoLock === undefined) return true
    if (!this.isPlainConfigRecord(autoLock)) return false
    return (
      !Object.prototype.hasOwnProperty.call(autoLock, 'terminalEditor') ||
      autoLock['terminalEditor'] === true
    )
  }

  /** Clears `openedWithMultipleGroups` when only one tab group remained at the moment the newly opened terminal tab was observed. */
  private recordMultiGroupAutoLockEligibility(state: {
    readonly reused: boolean
    openedWithMultipleGroups?: boolean
  }): void {
    if (!state.reused)
      state.openedWithMultipleGroups = Boolean(
        state.openedWithMultipleGroups &&
        vscode.window.tabGroups.all.length > 1,
      )
  }

  /** Reports whether `state` represents a live freshly allocated Column-1 terminal group that opened and remained inside a multi-group window (matching VS Code/Cursor's `editorPartsView.groups.length > 1` auto-lock gate at terminal opening time). */
  private isNewMultiGroupOutputTerminal(state: {
    readonly reused?: boolean
    readonly terminalClosed?: boolean
    readonly openedWithMultipleGroups?: boolean
  }): boolean {
    return (
      !state.terminalClosed &&
      state.reused === false &&
      state.openedWithMultipleGroups === true &&
      vscode.window.tabGroups.all.length > 1
    )
  }

  /** Reports whether `group` holds only the single verified editor-terminal tab matching `ownedTerminalLabel`. */
  private hasOnlyOwnedTerminalTab(
    group: vscode.TabGroup,
    ownedTerminalLabel: string | undefined,
  ): boolean {
    if (ownedTerminalLabel === undefined || group.tabs.length !== 1)
      return false
    return this.terminalTabLabelsInGroup(group)[0] === ownedTerminalLabel
  }

  /** Reports whether `identity` currently resolves to the active tab group holding only the verified `ownedTerminalLabel` terminal tab. */
  private isActiveSingleOwnedTerminalGroup(
    identity: symbol,
    ownedTerminalLabel: string | undefined,
  ): boolean {
    const group = this.findTabGroupByIdentity(identity)
    if (!group || !this.isTabGroupIdentityActive(identity)) return false
    return this.hasOnlyOwnedTerminalTab(group, ownedTerminalLabel)
  }

  /** Reports whether `state` is a live, active freshly allocated multi-group single-terminal column already auto-locked by VS Code/Cursor via `workbench.editor.autoLockGroups.terminalEditor`. */
  private isAutoLockedNewOutputTerminalGroup(state: {
    readonly identity: symbol
    readonly reused?: boolean
    readonly terminalClosed?: boolean
    readonly openedWithMultipleGroups?: boolean
    readonly ownedTerminalLabel?: string
  }): boolean {
    return (
      this.isNewMultiGroupOutputTerminal(state) &&
      this.autoLocksTerminalEditorGroups() &&
      this.isActiveSingleOwnedTerminalGroup(
        state.identity,
        state.ownedTerminalLabel,
      )
    )
  }

  /** Reports whether a retried lock report confirmed locking `state.identity` (requiring an explicit report whenever focus relied on Cursor's stale group name, except after two checked lock passes confirm a live auto-locked new single-terminal column). */
  private isRetryOutputTerminalLockConfirmed(
    state: {
      readonly identity: symbol
      readonly reused?: boolean
      readonly terminalClosed?: boolean
      readonly openedWithMultipleGroups?: boolean
      readonly ownedTerminalLabel?: string
    },
    retryReport: { readonly reported: boolean; readonly identity?: symbol },
    staleChatName: boolean,
  ): boolean {
    if (retryReport.reported) return retryReport.identity === state.identity
    return !staleChatName || this.isAutoLockedNewOutputTerminalGroup(state)
  }

  /**
   * Makes the refusal of a lock of the output terminal's column: an {@link OutputTerminalFocusLostError} while another window has the focus, which a test run goes on after ({@link openNodeTestOutputTerminal}), and a plain error when the focus moved inside this window.
   * @example throw this.outputTerminalLockRefusal()
   */
  private outputTerminalLockRefusal(): Error {
    return vscode.window.state.focused
      ? new Error(
          'Native focus changed before the output terminal group could be locked.',
        )
      : new OutputTerminalFocusLostError()
  }

  /** Verifies a retried lock command landed on `state.identity`, rolling back any second misdirected learner lock. */
  private async confirmRetryOutputTerminalLock(
    state: {
      readonly identity: symbol
      readonly reused?: boolean
      readonly terminalClosed?: boolean
      readonly openedWithMultipleGroups?: boolean
      readonly ownedTerminalLabel?: string
      locked: boolean
    },
    retryReport: { readonly reported: boolean; readonly identity?: symbol },
    assertCurrent: () => void,
    staleChatName = false,
  ): Promise<boolean> {
    if (
      this.isRetryOutputTerminalLockConfirmed(state, retryReport, staleChatName)
    ) {
      state.locked = true
      this.host.unlockedReusedApplicationGroups.delete(state.identity)
      assertCurrent()
      return true
    }
    await this.unlockTrackedForeignLock(retryReport.identity)
    throw this.outputTerminalLockRefusal()
  }

  /** Unlocks a learner group accidentally locked by a misdirected lock command, then refocuses and locks the owned output-terminal group. */
  private async retryMisdirectedOutputTerminalLock(
    state: {
      readonly identity: symbol
      readonly reused?: boolean
      readonly terminalClosed?: boolean
      readonly openedWithMultipleGroups?: boolean
      readonly ownedTerminalLabel?: string
      locked: boolean
    },
    lockReport: { readonly reported: boolean; readonly identity?: symbol },
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<boolean> {
    await this.unlockTrackedForeignLock(lockReport.identity)
    assertCurrent()
    const refocused = await this.focusTabGroupByIdentity(
      state.identity,
      signal,
      assertCurrent,
      true,
      true,
    )
    if (!refocused.active) throw this.outputTerminalLockRefusal()
    const retryReport = await this.host.changeActiveEditorGroupLock(
      'workbench.action.lockEditorGroup',
      true,
    )
    return this.confirmRetryOutputTerminalLock(
      state,
      retryReport,
      assertCurrent,
      refocused.staleChatName,
    )
  }

  /** Verifies the owned output terminal group is active, locks it (aborting before locking if dismissed mid-focus during a new-group finalization), and rolls back any misdirected learner lock even on abort. */
  private async lockOwnedOutputTerminalGroup(
    state: {
      readonly identity: symbol
      readonly onlyEditorPart: boolean
      readonly reused?: boolean
      readonly openedWithMultipleGroups?: boolean
      readonly ownedTerminalLabel?: string
      readonly terminalClosed?: boolean
      locked: boolean
    },
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
    abortOnDismissal = false,
  ): Promise<boolean> {
    const focused = await this.focusTabGroupByIdentity(
      state.identity,
      signal,
      assertCurrent,
      !state.onlyEditorPart,
      !state.onlyEditorPart,
    )
    if (abortOnDismissal) this.assertTerminalNotDismissed(state)
    if (!focused.active) throw this.outputTerminalLockRefusal()
    const lockReport = await this.host.changeActiveEditorGroupLock(
      'workbench.action.lockEditorGroup',
      true,
    )
    // The second pass focuses the column, which a window without the focus never does.
    const locksWithoutFocus =
      state.onlyEditorPart && !vscode.window.state.focused
    if (
      (lockReport.reported && lockReport.identity === state.identity) ||
      // The editor locked the terminal's new column itself as it opened, so the command changed nothing.
      (locksWithoutFocus &&
        !lockReport.reported &&
        this.isAutoLockedNewOutputTerminalGroup(state))
    ) {
      state.locked = true
      this.host.unlockedReusedApplicationGroups.delete(state.identity)
      assertCurrent()
      return focused.tookKeyboard
    }
    if (locksWithoutFocus) {
      await this.unlockTrackedForeignLock(lockReport.identity)
      throw this.outputTerminalLockRefusal()
    }
    return this.retryMisdirectedOutputTerminalLock(
      state,
      lockReport,
      signal,
      assertCurrent,
    )
  }

  /** Finds a main-editor group strictly to the right of `column`, bounded by `mainGroupCount` so Cursor's separate Agent chat group is never mistaken for a source column. */
  mainSourceGroupRightOf(
    column: vscode.ViewColumn,
    mainGroupCount: number,
  ): vscode.TabGroup | undefined {
    if (mainGroupCount < 2) return undefined
    return vscode.window.tabGroups.all.find(
      (group) =>
        group.viewColumn > column && group.viewColumn <= mainGroupCount,
    )
  }

  /**
   * Finds the source column of an open Study, where the stop files of a run belong in every editor.
   * Why: the debugger opens a stop's file in the last group the learner used, which is the Study's own group right after the Study opened; the stopped source then covered the Study while the source column stood empty beside it (Cycle 0192 native check).
   * @returns The group of the Study's captured source; `undefined` without an open Study, or while its source shares a column with another pane.
   * @example this.openStudySourceGroup()?.viewColumn // => 2 beside an Application at 1 and a Study at 3
   */
  private openStudySourceGroup(): vscode.TabGroup | undefined {
    const { appColumn, sourceColumn, contextColumn } =
      this.host.studyPanePositions()
    if (contextColumn === undefined || sourceColumn === undefined)
      return undefined
    if (sourceColumn === contextColumn || sourceColumn === appColumn)
      return undefined
    return vscode.window.tabGroups.all.find(
      (group) => group.viewColumn === sourceColumn,
    )
  }

  /** Returns the group for a run's stop files: the source column of an open Study ({@link openStudySourceGroup}), else the right-hand main-editor source group beside the terminal's column when Cursor needs stop files directed beside a separate chat part; otherwise `undefined`. */
  private findOutputTerminalStopDestinationGroup(state: {
    readonly identity: symbol
    readonly onlyEditorPart: boolean
    readonly mainGroupCount: number
  }): vscode.TabGroup | undefined {
    const studySource = this.openStudySourceGroup()
    // A source the learner moved into a window of its own is no column beside the terminal.
    if (studySource && studySource.viewColumn <= state.mainGroupCount)
      return studySource
    if (!this.host.stopFileDestinationApplies(state.onlyEditorPart))
      return undefined
    const terminalGroup = this.findTabGroupByIdentity(state.identity)
    if (!terminalGroup) return undefined
    return this.mainSourceGroupRightOf(
      terminalGroup.viewColumn,
      state.mainGroupCount,
    )
  }

  /** Reports whether Cursor's sole-group Close-All-Editors state beside a separate chat part needs a right-hand source group created. */
  needsRightStopDestinationGroup(state: {
    readonly onlyEditorPart: boolean
    readonly mainGroupCount: number
  }): boolean {
    return (
      this.host.stopFileDestinationApplies(state.onlyEditorPart) &&
      state.mainGroupCount < 2
    )
  }

  /** Refreshes `state.mainGroupCount` from the active main editor grid when a separate chat part exists so closing a right-hand group before finalization never lets Cursor's Agent chat masquerade as a source column. */
  private async refreshOutputTerminalMainGroupCount(
    state: {
      readonly onlyEditorPart: boolean
      mainGroupCount: number
    },
    assertCurrent: () => void,
  ): Promise<void> {
    if (!this.host.stopFileDestinationApplies(state.onlyEditorPart)) return
    const layout = await this.host.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    assertCurrent()
    const measured = editorLayoutGroupCount(layout)
    if (measured !== undefined) state.mainGroupCount = measured
  }

  /** Focuses the group for stop files ({@link findOutputTerminalStopDestinationGroup}), or creates one after Close All Editors in Cursor beside a separate chat part, after locking the left output terminal. */
  private async focusOutputTerminalStopDestination(
    state: {
      readonly identity: symbol
      readonly onlyEditorPart: boolean
      mainGroupCount: number
    },
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<boolean> {
    await this.refreshOutputTerminalMainGroupCount(state, assertCurrent)
    const sourceGroup = this.findOutputTerminalStopDestinationGroup(state)
    if (!sourceGroup)
      return this.host.createOutputTerminalStopDestination(
        state,
        signal,
        assertCurrent,
      )
    const command = focusEditorGroupCommand(sourceGroup.viewColumn)
    if (!command) return false
    const sourceIdentity = this.host.editorGroupIdentities.get(sourceGroup)
    await this.host.executeEditorCommand(command)
    assertCurrent()
    if (sourceIdentity)
      await this.host.waitForLateGroupActivation(sourceIdentity, signal)
    assertCurrent()
    return true
  }

  /** Returns the sole newly added terminal label when `counts` grew by exactly one terminal tab over `priorTerminalCounts`; otherwise `undefined`. */
  private singleAddedTerminalLabel(
    counts: ReadonlyMap<string, number>,
    priorTerminalCounts: ReadonlyMap<string, number>,
  ): string | undefined {
    const added = [...counts.entries()].filter(
      ([label, count]) => count > (priorTerminalCounts.get(label) ?? 0),
    )
    if (added.length !== 1) return undefined
    const [label, count] = added[0]!
    return count - (priorTerminalCounts.get(label) ?? 0) === 1
      ? label
      : undefined
  }

  /** Matches a newly added terminal tab inside `group`, requiring count growth over `priorTerminalCounts` for `expectedName` and declining ambiguous multi-terminal additions otherwise. */
  private matchTerminalLabelInGroup(
    state: { readonly priorTerminalCounts: ReadonlyMap<string, number> },
    group: vscode.TabGroup,
    expectedName: string | undefined,
  ): string | undefined {
    const counts = this.countTerminalLabelsInGroup(group)
    if (expectedName === undefined)
      return this.singleAddedTerminalLabel(counts, state.priorTerminalCounts)
    const current = counts.get(expectedName) ?? 0
    return current > (state.priorTerminalCounts.get(expectedName) ?? 0)
      ? expectedName
      : undefined
  }

  /** Waits bounded for the host to publish `expectedName`'s terminal tab in `state.identity` when not yet listed synchronously after `ready()`; rethrows cancellation immediately. */
  private async waitForExpectedTerminalTab(
    state: {
      readonly identity: symbol
      readonly priorTerminalCounts: ReadonlyMap<string, number>
    },
    expectedName: string,
    signal: AbortSignal | undefined,
  ): Promise<string | undefined> {
    await waitUntil(
      () => {
        const current = this.findTabGroupByIdentity(state.identity)
        return (
          current !== undefined &&
          this.matchTerminalLabelInGroup(state, current, expectedName) !==
            undefined
        )
      },
      'owned output terminal tab publication',
      OUTPUT_TERMINAL_TAB_PUBLICATION_TIMEOUT_MS,
      signal,
    ).catch((error) => {
      if (signal?.aborted) throw error
      return undefined
    })
    const current = this.findTabGroupByIdentity(state.identity)
    return current
      ? this.matchTerminalLabelInGroup(state, current, expectedName)
      : undefined
  }

  /** Finds or awaits publication of the expected run terminal tab in `group`, revalidating cancellation, release, window focus, and ownership after any wait. */
  private async resolveVerifiedTerminalLabel(
    state: {
      readonly identity: symbol
      readonly onlyEditorPart: boolean
      readonly reused: boolean
      readonly priorTerminalCounts: ReadonlyMap<string, number>
      released: boolean
    },
    group: vscode.TabGroup,
    expectedName: string | undefined,
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<{ readonly proceeded: boolean; readonly matched?: string }> {
    const immediate = this.matchTerminalLabelInGroup(state, group, expectedName)
    if (immediate || expectedName === undefined)
      return { proceeded: true, matched: immediate }
    const awaited = await this.waitForExpectedTerminalTab(
      state,
      expectedName,
      signal,
    )
    assertCurrent()
    if (!this.recheckFinalizationGuardsAfterWait(state))
      return { proceeded: false }
    return { proceeded: true, matched: awaited }
  }

  /** Captures the verified label of the newly opened output terminal tab inside `group`, revalidating cancellation, release, window focus, and ownership after any publication wait. */
  private async verifyTerminalOpenedInGroup(
    state: {
      readonly identity: symbol
      readonly onlyEditorPart: boolean
      readonly reused: boolean
      readonly priorTerminalCounts: ReadonlyMap<string, number>
      openedWithMultipleGroups?: boolean
      expectedTerminalLabel: string | undefined
      ownedTerminalLabel: string | undefined
      released: boolean
    },
    group: vscode.TabGroup,
    expectedName: string | undefined,
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<boolean> {
    if (typeof vscode.TabInputTerminal !== 'function') return true
    const { proceeded, matched } = await this.resolveVerifiedTerminalLabel(
      state,
      group,
      expectedName,
      signal,
      assertCurrent,
    )
    if (!proceeded) return false
    if (!matched)
      throw new Error(
        'The output terminal did not open in its reserved left column.',
      )
    this.recordMultiGroupAutoLockEligibility(state)
    state.ownedTerminalLabel = matched
    this.recordOwnedOutputTerminalLabel(state.identity, matched)
    if (!state.reused)
      this.ownedOutputTerminalGroups.set(state.identity, matched)
    return true
  }

  /** Rejects finalization when this reservation's terminal was already dismissed via `onUnexpectedClose`. */
  private assertTerminalNotDismissed(state: {
    readonly terminalClosed?: boolean
  }): void {
    if (state.terminalClosed)
      throw new Error(
        'The output terminal closed before its column could be locked.',
      )
  }

  /**
   * Refuses to complete the output's column while another window or app has the focus, unless the lock needs no focus command: the column is the active group of the only editor part, and no open Study's source column has to be focused after it. Asked before and after the wait for the terminal's tab.
   * @param state - The reservation.
   * @throws The {@link OutputTerminalFocusLostError} of {@link outputTerminalLockRefusal}.
   * @example this.assertOutputLockInReach(state)
   */
  private assertOutputLockInReach(state: {
    readonly identity: symbol
    readonly onlyEditorPart: boolean
  }): void {
    if (vscode.window.state.focused) return
    if (
      !state.onlyEditorPart ||
      !this.isTabGroupIdentityActive(state.identity) ||
      this.openStudySourceGroup()
    )
      throw this.outputTerminalLockRefusal()
  }

  /** Re-validates release, terminal survival, window focus, and group/Application ownership immediately after an async terminal-publication wait. */
  private recheckFinalizationGuardsAfterWait(state: {
    readonly identity: symbol
    readonly onlyEditorPart: boolean
    readonly reused: boolean
    readonly terminalClosed?: boolean
    released: boolean
  }): boolean {
    if (state.released) return false
    this.assertTerminalNotDismissed(state)
    this.assertOutputLockInReach(state)
    this.resolveLockableOutputTerminalGroup(state)
    return true
  }

  /** Verifies the reserved output-terminal group still exists and, when reusing an Application group, still holds `this.host.app`. */
  private resolveLockableOutputTerminalGroup(state: {
    readonly identity: symbol
    readonly reused: boolean
  }): vscode.TabGroup {
    if (state.reused && !this.isReusedApplicationStillOwned(state.identity))
      throw new Error(
        'The Application group changed before the output terminal could be locked.',
      )
    const group = this.findTabGroupByIdentity(state.identity)
    if (!group)
      throw new Error(
        'The reserved output terminal group disappeared before it could be locked.',
      )
    return group
  }

  /** Guards window focus, terminal survival, reused Application ownership, group survival, and terminal landing inside the reserved group before locking. */
  private async canFinalizeOutputTerminalGroup(
    state: {
      readonly identity: symbol
      readonly onlyEditorPart: boolean
      readonly reused: boolean
      readonly priorTerminalCounts: ReadonlyMap<string, number>
      readonly terminalClosed?: boolean
      openedWithMultipleGroups?: boolean
      expectedTerminalLabel: string | undefined
      ownedTerminalLabel: string | undefined
      released: boolean
    },
    expectedName: string | undefined,
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<boolean> {
    if (expectedName !== undefined) state.expectedTerminalLabel = expectedName
    if (state.released) return false
    this.assertTerminalNotDismissed(state)
    this.assertOutputLockInReach(state)
    const group = this.resolveLockableOutputTerminalGroup(state)
    return this.verifyTerminalOpenedInGroup(
      state,
      group,
      expectedName,
      signal,
      assertCurrent,
    )
  }

  /** Locks `state`'s group unless another overlapping reused-Application reservation still requires the group to remain unlocked. */
  private lockOutputTerminalUnlessOverlapped(
    state: OutputTerminalFinalizationState,
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<boolean> {
    if (
      state.reused &&
      this.hasOtherReusedTerminalUnlock(state.identity, state.token)
    )
      return Promise.resolve(false)
    return this.lockOwnedOutputTerminalGroup(
      state,
      signal,
      assertCurrent,
      !state.reused,
    )
  }

  /** Executes the layout-queue portion of {@link finalizeOutputTerminalGroup}, returning the post-queue focus-restoration callback. */
  private async finalizeOutputTerminalInLayout(
    state: OutputTerminalFinalizationState,
    signal: AbortSignal | undefined,
    expectedName: string | undefined,
    assertCurrent: () => void,
  ): Promise<
    ReturnType<PreparationKeyboard['createPreparationFocusRestore']> | undefined
  > {
    if (
      !(await this.canFinalizeOutputTerminalGroup(
        state,
        expectedName,
        signal,
        assertCurrent,
      ))
    )
      return undefined
    const endPlacing = this.host.beginPlacing()
    try {
      const lockTookKeyboard = await this.lockOutputTerminalUnlessOverlapped(
        state,
        signal,
        assertCurrent,
      )
      this.clearReusedTerminalUnlock(state.identity, state.token)
      this.assertTerminalNotDismissed(state)
      const focusedSource = await this.focusOutputTerminalStopDestination(
        state,
        signal,
        assertCurrent,
      )
      await this.noteOutputColumn(state, assertCurrent)
      state.finalized = true
      const assertPlaced = this.host.retainPresentationPlacement(
        'finalizeOutputTerminalGroup/assertPlaced',
      )
      return this.host.createPreparationFocusRestore({
        signal,
        assertCurrent,
        assertPlaced,
        returnFocus: state.returnFocus,
        onlyEditorPart: state.onlyEditorPart,
        tookKeyboard:
          state.sourceFocusTookKeyboard || lockTookKeyboard || focusedSource,
      })
    } finally {
      endPlacing()
    }
  }

  /**
   * Keeps the grid a run's own output column stands in, and records the column for the next window as an Application's is ({@link LeftoverGroups.recordStudyGroups}): the editor restores no output terminal after a restart, only the column, empty and locked; called by {@link finalizeOutputTerminalInLayout} once the column and the group for stop files stand.
   * @param state - The reservation; one that shares the Application's group is left alone, whose group has its own record.
   * @param assertCurrent - The queue's check that the reservation is still current.
   * @throws What `assertCurrent` throws.
   * @example await this.noteOutputColumn(state, assertCurrent) // records { version: 1, column: 1, groupCount: 2, … }
   */
  private async noteOutputColumn(
    state: OutputTerminalFinalizationState,
    assertCurrent: () => void,
  ): Promise<void> {
    if (state.reused) return
    const layout = await this.host.readEditorLayout()
    assertCurrent()
    const groupCount = editorLayoutGroupCount(layout)
    // Another editor part answered, or the editor nothing: that grid is not the column's.
    if (groupCount !== state.mainGroupCount) return
    state.layoutWithColumn = layout
    this.latestOutputColumn = {
      identity: state.identity,
      layoutBefore: state.layoutBefore,
      layoutWithColumn: layout,
    }
    this.host.recordGroupsAt(
      [
        state.identity,
        ...this.host.recordedStudyGroups.filter(
          (recorded) => recorded !== state.identity,
        ),
      ],
      layout,
      groupCount,
    )
  }

  /**
   * Lets the record of Codebook's groups follow a grid the learner changed: the next window proves a leftover only in the grid the record describes, and a dragged sash or a group opened later left the empty column standing after a restart. The groups are named by their identities, so none but Codebook's own is ever written; called a moment after a change of the tabs or groups ({@link scheduleRecordOfGrid}), as a dragged sash has no event of its own.
   * The record goes once none of its groups stands. The grid is left unwritten while Codebook arranges it (its confirmation writes it), while a group is enlarged, and when the answer is not proved to be the main editor's.
   * @returns Once the record is written, or at once when Codebook has no group in this window; never rejects.
   * @example await this.followGridWithRecord() // => { version: 1, column: 1, groupCount: 3, … } after the learner split the source's column
   */
  private async followGridWithRecord(): Promise<void> {
    if (!this.host.recordedStudyGroups.length || this.arrangesOrEnlarges())
      return
    // The learner closed the panes, and the editor the columns they left: another empty column in their place is not Codebook's.
    if (
      !this.host.recordedStudyGroups.some((identity) =>
        this.findTabGroupByIdentity(identity),
      )
    )
      return this.host.clearApplicationGroupMarker()
    const groups = vscode.window.tabGroups.all.map((group) => ({
      group,
      column: group.viewColumn,
    }))
    const layout = await this.host.readEditorLayout()
    const groupCount = editorLayoutGroupCount(layout)
    if (
      groupCount === undefined ||
      hasGroupAtMinimumSize(layout) ||
      this.arrangesOrEnlarges() ||
      !this.host.sameEditorGroups(groups, vscode.window.tabGroups.all) ||
      !this.listsOnlyMainGroups(groupCount)
    )
      return
    this.host.recordGroupsAt(this.host.recordedStudyGroups, layout, groupCount)
  }

  /** Says whether the grid is Codebook's to change now, or shows an enlarged group; asked by {@link followGridWithRecord}. @example this.arrangesOrEnlarges() // => true while a run's column is placed */
  private arrangesOrEnlarges(): boolean {
    return (
      this.host.disposed ||
      this.host.closing ||
      this.host.isArrangingPresentation() ||
      this.host.hasActiveEnlargeOrRead()
    )
  }

  /**
   * Says whether the editor lists no group beyond a measured grid's but chats, so the layout read answered for the main editor and not for a floating window of files; asked by {@link LeftoverGroups.isLeftoverAt} and {@link followGridWithRecord}.
   * @param groupCount - The groups the layout read counted.
   * @returns `true` when every listed group is one of them, or holds only chats.
   * @example this.listsOnlyMainGroups(2) // => false beside VS Code's floating window that shows readme.md
   */
  listsOnlyMainGroups(groupCount: number): boolean {
    return (
      vscode.window.tabGroups.all.length === groupCount ||
      this.host.holdsOnlyChatsBeyond(groupCount)
    )
  }

  /**
   * Asks for one {@link followGridWithRecord} once the tabs and groups have settled; called by their two listeners at every change.
   * @example this.scheduleRecordOfGrid()
   */
  scheduleRecordOfGrid(): void {
    if (!this.host.recordedStudyGroups.length) return
    clearTimeout(this.recordOfGridTimer)
    this.recordOfGridTimer = setTimeout(
      () => void this.followGridWithRecord(),
      GRID_RECORD_SETTLE_MS,
    )
    this.recordOfGridTimer.unref()
  }

  /**
   * Settles what a run's output column leaves behind once it is gone: the widths of the columns beside it and its place in the record; called by {@link finishOwnedOutputTerminalRetirement} inside the retirement queue. A column that still stands (the learner's tab, or an Application, is in it) keeps both.
   * @param state - The reservation whose column was retired.
   * @example await this.settleColumnsWithoutOutput(state)
   */
  private async settleColumnsWithoutOutput(
    state: OutputTerminalRetirementState,
  ): Promise<void> {
    if (this.findTabGroupByIdentity(state.identity)) return
    await this.giveColumnsOfBeforeOutputBack(state)
    this.forgetOutputColumn(state.identity)
  }

  /**
   * Gives the columns beside a run's output the widths they had before it; called by {@link settleColumnsWithoutOutput}. The editor takes the new column's width from its neighbours and gives it to one of them when it goes, so the learner's 900 beside 400 px came back as 1,080 beside 220.
   * Only a grid that is exactly what the editor makes of the one with the column ({@link columnsWithoutFirst}) is set: every other one was changed since, and is the learner's.
   * @param state - The reservation whose column is gone.
   * @example await this.giveColumnsOfBeforeOutputBack(state) // 1080 | 220 becomes 900 | 400
   */
  private async giveColumnsOfBeforeOutputBack({
    layoutBefore,
    layoutWithColumn,
  }: OutputTerminalRetirementState): Promise<void> {
    if (!layoutBefore || !layoutWithColumn) return
    const layout = await this.host.readEditorLayout()
    if (
      !isSameEditorLayoutShape(layoutBefore, layout) ||
      isProportionalEditorLayout(layoutBefore, layout) ||
      !isProportionalEditorLayout(columnsWithoutFirst(layoutWithColumn), layout)
    )
      return
    const widths = toPixelEditorLayout(layoutBefore, layout)
    if (!widths) return
    await this.host
      .executeEditorCommand('vscode.setEditorLayout', widths)
      .then(undefined, () => undefined)
  }

  /**
   * Takes a run's output column that is gone out of the record, and writes the record again for the Study's groups when their confirmed layout still stands; called by {@link settleColumnsWithoutOutput}.
   * @param identity - The column's identity.
   * @example this.forgetOutputColumn(state.identity)
   */
  private forgetOutputColumn(identity: symbol): void {
    if (!this.host.recordedStudyGroups.includes(identity)) return
    // Neither write rejects nor is awaited; the later one wins.
    void this.host.forgetRecordedGroup(identity)
    const receipt = this.host.layoutReceipt
    if (
      receipt &&
      this.host.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all)
    )
      this.host.recordStudyGroups()
  }

  /**
   * Locks a freshly allocated or temporarily unlocked output terminal group after its terminal tab has opened inside it, focuses the group for stop files ({@link findOutputTerminalStopDestinationGroup}), and returns keyboard focus to the chat outside the layout queue.
   * It runs in the reservation's kept turn, before any waiting entry of the Study; a terminal that opened after that turn's limit gets a turn of its own.
   * @param turn - The reservation's kept turn.
   * @param state - Mutable ownership record for the output terminal group.
   * @param signal - Optional cancellation signal for finalization waits.
   * @param expectedTerminalName - Optional exact terminal name to verify inside the reserved column.
   */
  private async finalizeOutputTerminalGroup(
    turn: KeptTurn,
    state: OutputTerminalFinalizationState,
    signal?: AbortSignal,
    expectedTerminalName?: string,
  ): Promise<void> {
    if (state.released) return
    const finalize = (
      assertCurrent: () => void,
    ): ReturnType<OutputTerminalColumn['finalizeOutputTerminalInLayout']> =>
      this.finalizeOutputTerminalInLayout(
        state,
        signal,
        expectedTerminalName,
        assertCurrent,
      )
    const restoreFocus = await (turn.run(finalize) ??
      this.host.withLayout(signal, (_lifetime, assertCurrent) =>
        finalize(assertCurrent),
      ))
    if (!restoreFocus) return
    await restoreFocus({ proofKeptKeyboard: false, forAgentRun: true })
  }

  /** Removes a one-shot disposable from {@link StudyWorkspace.disposables} and disposes it so transient listeners do not accumulate over long sessions. */
  private detachWorkspaceDisposable(disposable: vscode.Disposable): void {
    disposable.dispose()
    const idx = this.host.disposables.indexOf(disposable)
    if (idx !== -1) this.host.disposables.splice(idx, 1)
  }

  /** Schedules a one-shot repair when the Codebook window regains focus after an unfocused lock or unlock was deferred (no-op after workspace disposal). */
  private scheduleWindowFocusRepair(repair: () => void): void {
    if (this.host.disposed) return
    const listener = vscode.window.onDidChangeWindowState((event) => {
      if (this.host.disposed) {
        this.detachWorkspaceDisposable(listener)
        return
      }
      if (!event.focused) return
      this.detachWorkspaceDisposable(listener)
      repair()
    })
    this.host.disposables.push(listener)
  }

  /** Computes the focus-return target and keyboard-borrow flag when re-locking a reused Application group on release. */
  private reusedRelockFocusInput(
    state: {
      readonly sourceFocusTookKeyboard: boolean
      readonly returnFocus: ReturnType<
        PreparationKeyboard['captureApplicationPreparationReturn']
      >
      readonly finalized: boolean
    },
    lockTookKeyboard: boolean,
  ): {
    readonly returnFocus: ReturnType<
      PreparationKeyboard['captureApplicationPreparationReturn']
    >
    readonly tookKeyboard: boolean
  } {
    if (state.finalized)
      return {
        returnFocus: this.host.captureApplicationPreparationReturn(
          undefined,
          undefined,
          undefined,
        ),
        tookKeyboard: lockTookKeyboard,
      }
    return {
      returnFocus: state.returnFocus,
      tookKeyboard: lockTookKeyboard || state.sourceFocusTookKeyboard,
    }
  }

  /** Schedules at most one deferred reused-Application re-lock listener on focus return while `state` remains unlocked and unfocused. */
  private scheduleReusedRelockIfUnfocused(
    state: ReusedOutputTerminalRelockState,
  ): void {
    if (state.locked || state.relockScheduled || vscode.window.state.focused)
      return
    state.relockScheduled = true
    this.scheduleWindowFocusRepair(() => {
      state.relockScheduled = false
      void this.relockReusedOutputTerminalGroup(state)
    })
  }

  /** Builds the focus-restoration callback for a reused-Application re-lock attempt (preserving chat return even when locking threw after borrowing focus). */
  private createReusedRelockFocusRestore(
    state: ReusedOutputTerminalRelockState,
    assertCurrent: () => void,
    lockTookKeyboard: boolean,
  ): ReturnType<PreparationKeyboard['createPreparationFocusRestore']> {
    const focus = this.reusedRelockFocusInput(state, lockTookKeyboard)
    return this.host.createPreparationFocusRestore({
      signal: undefined,
      assertCurrent,
      assertPlaced: this.host.retainPresentationPlacement(
        'relockReusedOutputTerminalGroup/assertPlaced',
      ),
      returnFocus: focus.returnFocus,
      onlyEditorPart: state.onlyEditorPart,
      tookKeyboard: focus.tookKeyboard,
    })
  }

  /** Attempts to re-lock a reused Application group under `beginPlacing`, preserving focus restoration if locking throws after borrowing keyboard focus. */
  private async runReusedRelockAttempt(
    state: ReusedOutputTerminalRelockState,
    assertCurrent: () => void,
  ): Promise<{
    restoreFocus?: ReturnType<
      PreparationKeyboard['createPreparationFocusRestore']
    >
    deferForFocus: boolean
  }> {
    const endPlacing = this.host.beginPlacing()
    try {
      const lockTookKeyboard = await this.lockOwnedOutputTerminalGroup(
        state,
        undefined,
        assertCurrent,
      )
      return {
        restoreFocus: this.createReusedRelockFocusRestore(
          state,
          assertCurrent,
          lockTookKeyboard,
        ),
        deferForFocus: false,
      }
    } catch {
      return {
        restoreFocus: this.createReusedRelockFocusRestore(
          state,
          assertCurrent,
          true,
        ),
        deferForFocus: !state.locked && !vscode.window.state.focused,
      }
    } finally {
      endPlacing()
    }
  }

  /** Reports whether `state` no longer owes a re-lock because it already locked or another run already re-locked `state.identity`. */
  private isReusedGroupAlreadyRelocked(
    state: ReusedOutputTerminalRelockState,
  ): boolean {
    if (state.locked) return true
    if (this.host.unlockedReusedApplicationGroups.has(state.identity))
      return false
    state.locked = true
    return true
  }

  /** Executes the queued re-lock check for a reused Application group, re-checking focus, newer reservations, and lock state inside `withRetirementQueue` and explicitly reporting whether focus-return deferral is still needed. */
  private async relockReusedOutputTerminalInLayout(
    state: ReusedOutputTerminalRelockState,
    assertCurrent: () => void,
  ): Promise<{
    restoreFocus?: ReturnType<
      PreparationKeyboard['createPreparationFocusRestore']
    >
    deferForFocus: boolean
  }> {
    if (!this.isReusedApplicationStillOwned(state.identity))
      return { deferForFocus: false }
    if (this.hasOtherReusedTerminalUnlock(state.identity, state.token))
      return { deferForFocus: false }
    if (this.isReusedGroupAlreadyRelocked(state))
      return {
        restoreFocus: this.earlyReleaseFocusReturn(state, assertCurrent),
        deferForFocus: false,
      }
    if (!vscode.window.state.focused) return { deferForFocus: true }
    return this.runReusedRelockAttempt(state, assertCurrent)
  }

  /** Re-locks a reused Application group serialized on {@link StudyWorkspace.withRetirementQueue} so `repositoryNavigation` changes cannot drop the re-lock, scheduling at most one focus-return listener when unfocused and restoring borrowed Cursor chat focus only within the same lifetime. */
  private async relockReusedOutputTerminalGroup(
    state: ReusedOutputTerminalRelockState,
  ): Promise<void> {
    if (state.locked && state.finalized) return
    const lifetimeBefore = this.host.lifetime
    const outcome = await this.host
      .withRetirementQueue((assertNotDisposed) =>
        this.relockReusedOutputTerminalInLayout(state, assertNotDisposed),
      )
      .catch(() => ({
        restoreFocus: undefined,
        deferForFocus: !state.locked && !vscode.window.state.focused,
      }))
    if (outcome.deferForFocus) this.scheduleReusedRelockIfUnfocused(state)
    if (
      outcome.restoreFocus &&
      this.canRestoreFocusAfterRetirement(lifetimeBefore)
    )
      await outcome
        .restoreFocus({ proofKeptKeyboard: false, forAgentRun: true })
        .catch(() => undefined)
  }

  /** Reports whether `group` currently contains more instances of `target` than were recorded in `priorCounts`. */
  private hasNewTargetTerminalTab(
    group: vscode.TabGroup,
    target: string,
    priorCounts: ReadonlyMap<string, number>,
  ): boolean {
    const counts = this.countTerminalLabelsInGroup(group)
    return (counts.get(target) ?? 0) > (priorCounts.get(target) ?? 0)
  }

  /** Reports whether this reservation's verified or expected run output terminal tab is still present in the owned group (returning `false` immediately once both `pty.close()` and matching tab removal are confirmed so an async tab removal is still waited for while a learner's same-name terminal never blocks unlocking). */
  private hasOwnedOutputTerminalTab(state: {
    readonly identity: symbol
    readonly priorTerminalCounts: ReadonlyMap<string, number>
    readonly expectedTerminalLabel: string | undefined
    readonly ownedTerminalLabel: string | undefined
    readonly terminalClosed?: boolean
    readonly ownedTabRemoved?: boolean
    readonly finalized: boolean
  }): boolean {
    if (state.terminalClosed && state.ownedTabRemoved) return false
    const group = this.findTabGroupByIdentity(state.identity)
    if (!group) return false
    const target = state.ownedTerminalLabel ?? state.expectedTerminalLabel
    if (target !== undefined)
      return this.hasNewTargetTerminalTab(
        group,
        target,
        state.priorTerminalCounts,
      )
    if (!state.finalized) return false
    return this.terminalTabLabelsInGroup(group).some(
      (label) => !(state.priorTerminalCounts.get(label) ?? 0),
    )
  }

  /** Runs `unlockEditorGroup` on the active owned terminal group, rolling back misdirected unlocks and counting focused stale-chat unreported attempts so manually unlocked groups do not retry indefinitely. */
  private async runCheckedOutputTerminalUnlock(
    state: {
      readonly identity: symbol
      locked: boolean
      focusedStaleUnlockAttempts?: number
    },
    staleChatName = false,
  ): Promise<void> {
    const unlockReport = await this.host.changeActiveEditorGroupLock(
      'workbench.action.unlockEditorGroup',
      true,
    )
    if (staleChatName && !unlockReport.reported) {
      if (vscode.window.state.focused)
        state.focusedStaleUnlockAttempts =
          (state.focusedStaleUnlockAttempts ?? 0) + 1
      return
    }
    if (this.isMisdirectedLockReport(unlockReport, state.identity)) {
      await this.rollbackMisdirectedUnlock(unlockReport, state.identity).catch(
        () => undefined,
      )
      return
    }
    state.locked = false
  }

  /** Unlocks a newly allocated owned output-terminal group under `beginPlacing` and window-focus guards, returning a focus-restoration callback when keyboard focus was borrowed. */
  private async unlockOwnedOutputTerminalGroup(
    state: {
      readonly identity: symbol
      readonly onlyEditorPart: boolean
      locked: boolean
    },
    assertCurrent: () => void,
  ): Promise<
    ReturnType<PreparationKeyboard['createPreparationFocusRestore']> | undefined
  > {
    if (!state.locked || !vscode.window.state.focused) return undefined
    const returnFocus = this.host.captureApplicationPreparationReturn(
      undefined,
      undefined,
      undefined,
    )
    const endPlacing = this.host.beginPlacing()
    try {
      const focused = await this.focusTabGroupByIdentity(
        state.identity,
        undefined,
        () => undefined,
        !state.onlyEditorPart,
        !state.onlyEditorPart,
      )
      // Never unlock a foreign active group if our owned group could not be focused.
      if (!focused.active) return undefined
      await this.runCheckedOutputTerminalUnlock(state, focused.staleChatName)
      return this.host.createPreparationFocusRestore({
        signal: undefined,
        assertCurrent,
        assertPlaced: this.host.retainPresentationPlacement(
          'unlockOwnedOutputTerminalGroup/assertPlaced',
        ),
        returnFocus,
        onlyEditorPart: state.onlyEditorPart,
        tookKeyboard: focused.tookKeyboard,
      })
    } finally {
      endPlacing()
    }
  }

  /** Builds a focus-restoration callback returning keyboard focus to Cursor chat when an unfinalized output-terminal reservation failed before `finalizeAfterOpen` restored it. */
  private earlyReleaseFocusReturn(
    state: {
      readonly onlyEditorPart: boolean
      readonly sourceFocusTookKeyboard: boolean
      readonly returnFocus: ReturnType<
        PreparationKeyboard['captureApplicationPreparationReturn']
      >
      readonly finalized: boolean
    },
    assertCurrent: () => void,
  ):
    | ReturnType<PreparationKeyboard['createPreparationFocusRestore']>
    | undefined {
    if (state.finalized || !state.sourceFocusTookKeyboard) return undefined
    return this.host.createPreparationFocusRestore({
      signal: undefined,
      assertCurrent,
      assertPlaced: this.host.retainPresentationPlacement(
        'earlyReleaseFocusReturn/assertPlaced',
      ),
      returnFocus: state.returnFocus,
      onlyEditorPart: state.onlyEditorPart,
      tookKeyboard: true,
    })
  }

  /** Schedules a single deduplicated retirement retry on window-focus return when an unlock could not complete yet, keeping the group tracked. */
  private deferPendingOutputTerminalUnlock(
    state: OutputTerminalRetirementState,
  ): OutputTerminalRetirementResult {
    if (!state.unlockRetryScheduled) {
      state.unlockRetryScheduled = true
      this.scheduleWindowFocusRepair(() => {
        state.unlockRetryScheduled = false
        void this.finishOwnedOutputTerminalRetirement(state)
      })
    }
    return { keepTracking: true }
  }

  /** Reports whether `state`'s column is still potentially locked and still present in the window (retained for explicit `close()` even after automatic stale-chat retries stop). */
  private hasPendingOutputTerminalUnlock(
    state: OutputTerminalRetirementState,
  ): boolean {
    return (
      state.locked && this.findTabGroupByIdentity(state.identity) !== undefined
    )
  }

  /** Reports whether `state` may auto-schedule another window-focus unlock retry (capped at 2 focused stale-chat unreported attempts so manually unlocked columns do not steal focus forever). */
  private canAutoScheduleOutputTerminalUnlock(
    state: OutputTerminalRetirementState,
  ): boolean {
    return (
      this.hasPendingOutputTerminalUnlock(state) &&
      (state.focusedStaleUnlockAttempts ?? 0) < 2
    )
  }

  /** Unlocks a surviving owned output-terminal group, retaining tracking when unlock remains unconfirmed and auto-scheduling window-focus retries only under the focused stale-chat attempt cap. */
  private async unlockOrDeferOutputTerminalColumn(
    state: OutputTerminalRetirementState,
    assertCurrent: () => void,
  ): Promise<OutputTerminalRetirementResult> {
    if (state.locked && !vscode.window.state.focused)
      return this.deferPendingOutputTerminalUnlock(state)
    const restoreFocus =
      (await this.unlockOwnedOutputTerminalGroup(state, assertCurrent)) ??
      this.earlyReleaseFocusReturn(state, assertCurrent)
    if (this.canAutoScheduleOutputTerminalUnlock(state))
      return { restoreFocus, ...this.deferPendingOutputTerminalUnlock(state) }
    return {
      restoreFocus,
      keepTracking: this.hasPendingOutputTerminalUnlock(state),
    }
  }

  /** Rotates the identity of a sole empty unlocked output-terminal group in place so future runs treat it as fresh. */
  private rotateSoleEmptyTerminalGroupInPlace(state: {
    readonly identity: symbol
    readonly locked: boolean
  }): void {
    if (state.locked) return
    const stillEmpty = this.findTabGroupByIdentity(state.identity)
    if (stillEmpty && stillEmpty.tabs.length === 0)
      this.host.retireOnlyMainGroupInPlace(stillEmpty)
  }

  /** Unlocks a sole empty main output-terminal group before rotating its identity in place, or defers to window-focus return if unfocused. */
  private async retireSoleEmptyOutputTerminalColumn(
    state: OutputTerminalRetirementState,
    assertCurrent: () => void,
  ): Promise<OutputTerminalRetirementResult> {
    const result = await this.unlockOrDeferOutputTerminalColumn(
      state,
      assertCurrent,
    )
    if (!result.keepTracking) this.rotateSoleEmptyTerminalGroupInPlace(state)
    return result
  }

  /** Closes a verified non-sole empty output-terminal column directly via `closeKnownNativeGroup` without silently calling `retireOnlyMainGroupInPlace` behind an active lock. */
  private async closeNonSoleEmptyOutputTerminalGroup(
    identity: symbol,
  ): Promise<void> {
    const current = this.findTabGroupByIdentity(identity)
    if (!current || current.tabs.length > 0) return
    await this.host.closeGroupAsIssuedRemoval(current, identity, {
      refusal: 'The editor refused to retire an empty Codebook group.',
      pending: 'owned Codebook group removal',
    })
  }

  /** Closes an empty owned output-terminal group directly via `tabGroups.close` without stealing focus, unlocking a sole surviving main group before rotating its identity. */
  private async retireEmptyOutputTerminalColumn(
    state: OutputTerminalRetirementState,
    current: vscode.TabGroup,
    assertCurrent: () => void,
  ): Promise<OutputTerminalRetirementResult> {
    const isOnly = await this.host
      .isOnlyMainEditorGroup(current)
      .catch(() => 'inconclusive' as const)
    if (isOnly === true)
      return this.retireSoleEmptyOutputTerminalColumn(state, assertCurrent)
    if (isOnly === 'inconclusive')
      return this.unlockOrDeferOutputTerminalColumn(state, assertCurrent)
    await this.closeNonSoleEmptyOutputTerminalGroup(state.identity).catch(
      () => undefined,
    )
    if (this.findTabGroupByIdentity(state.identity))
      return this.unlockOrDeferOutputTerminalColumn(state, assertCurrent)
    return {
      restoreFocus: this.earlyReleaseFocusReturn(state, assertCurrent),
      keepTracking: false,
    }
  }

  /** Handles a non-empty owned output-terminal group: defers retirement while our terminal tab is still closing, or removes Codebook's lock when the learner kept their own tab there (deferring on focus loss). */
  private async settleNonEmptyOutputTerminalColumn(
    state: OutputTerminalRetirementState,
    assertCurrent: () => void,
  ): Promise<OutputTerminalRetirementResult> {
    if (this.hasOwnedOutputTerminalTab(state)) {
      this.scheduleDelayedTerminalGroupRetire(state)
      return { keepTracking: true }
    }
    return this.unlockOrDeferOutputTerminalColumn(state, assertCurrent)
  }

  /** Schedules a single deduplicated one-shot cleanup listener across both tab and tab-group changes when a disposed terminal's tab outlives the bounded close wait so a delayed native close never strands an empty locked column (no-op after workspace disposal). */
  private scheduleDelayedTerminalGroupRetire(
    state: OutputTerminalRetirementState,
  ): void {
    if (this.host.disposed || state.delayedRetireScheduled) return
    state.delayedRetireScheduled = true
    let fired = false
    const detachBoth = (): void => {
      this.detachWorkspaceDisposable(tabListener)
      this.detachWorkspaceDisposable(groupListener)
    }
    const onChange = (): void => {
      if (this.host.disposed) {
        state.delayedRetireScheduled = false
        detachBoth()
        return
      }
      if (fired || this.hasOwnedOutputTerminalTab(state)) return
      fired = true
      state.delayedRetireScheduled = false
      detachBoth()
      void this.finishOwnedOutputTerminalRetirement(state)
    }
    const tabListener = vscode.window.tabGroups.onDidChangeTabs(onChange)
    const groupListener = vscode.window.tabGroups.onDidChangeTabGroups(onChange)
    this.host.disposables.push(tabListener, groupListener)
  }

  /** Re-verifies inside `withLayout` that `state.identity` is still owned by an active output-terminal reservation and was not adopted as Study's Application group while retirement waited. */
  private isOwnedOutputTerminalGroupRetirable(
    state: OutputTerminalRetirementState,
    current: vscode.TabGroup | undefined,
  ): current is vscode.TabGroup {
    if (!current || !this.ownedOutputTerminalGroups.has(state.identity))
      return false
    return this.host.applicationGroup?.identity !== state.identity
  }

  /** Retires an empty newly allocated group directly (without stealing focus), unlocks a sole or learner-adopted temporary group safely, or defers retirement when our terminal tab is still closing. */
  private async retireOwnedOutputTerminalGroup(
    state: OutputTerminalRetirementState,
    assertCurrent: () => void,
  ): Promise<OutputTerminalRetirementResult> {
    const current = this.findTabGroupByIdentity(state.identity)
    if (!this.isOwnedOutputTerminalGroupRetirable(state, current))
      return { keepTracking: false }
    if (current.tabs.length === 0)
      return this.retireEmptyOutputTerminalColumn(state, current, assertCurrent)
    return this.settleNonEmptyOutputTerminalColumn(state, assertCurrent)
  }

  /** Throws when retirement is stopped by workspace disposal unless teardown explicitly opted into running during `dispose()`. */
  assertRetirementQueueActive(allowDisposed: boolean): void {
    if (!allowDisposed && this.host.disposed)
      throw new Error('The study workspace was disposed.')
  }

  /** Reports whether post-retirement focus restoration may still run (suppressed after `StudyWorkspace.close()`, `dispose()`, or lifetime turnover so Close never steals keyboard focus). */
  private canRestoreFocusAfterRetirement(lifetimeBefore: number): boolean {
    if (this.host.disposed || this.host.closing) return false
    return this.host.lifetime === lifetimeBefore
  }

  /** Reports whether a failed retirement turn should defer another window-focus unlock retry. */
  private shouldDeferAfterRetirementFailure(
    state: OutputTerminalRetirementState,
    keepTracking: boolean,
  ): boolean {
    return (
      !this.host.disposed &&
      keepTracking &&
      this.canAutoScheduleOutputTerminalUnlock(state)
    )
  }

  /** Preserves tracking when a queued retirement rejects during disposal or a transient editor error so close-time teardown or a later window-focus retry can still unlock the surviving group. */
  private handleRetirementQueueFailure(
    state: OutputTerminalRetirementState,
  ): OutputTerminalRetirementResult {
    const keepTracking =
      this.findTabGroupByIdentity(state.identity) !== undefined
    if (this.shouldDeferAfterRetirementFailure(state, keepTracking))
      this.deferPendingOutputTerminalUnlock(state)
    return { keepTracking, restoreFocus: undefined }
  }

  /** Runs {@link retireOwnedOutputTerminalGroup} serialized on the layout queue, restores borrowed focus only when still in the same open lifetime, and removes the identity from {@link ownedOutputTerminalGroups} once retired. */
  private async finishOwnedOutputTerminalRetirement(
    state: OutputTerminalRetirementState,
  ): Promise<void> {
    const lifetimeBefore = this.host.lifetime
    let keepTracking = false
    try {
      const outcome = await this.host
        .withRetirementQueue(async (assertNotDisposed) => {
          const retired = await this.retireOwnedOutputTerminalGroup(
            state,
            assertNotDisposed,
          )
          await this.settleColumnsWithoutOutput(state)
          return retired
        })
        .catch(() => this.handleRetirementQueueFailure(state))
      keepTracking = outcome.keepTracking
      if (
        outcome.restoreFocus &&
        this.canRestoreFocusAfterRetirement(lifetimeBefore)
      )
        await outcome
          .restoreFocus({ proofKeptKeyboard: false, forAgentRun: true })
          .catch(() => undefined)
    } finally {
      if (!keepTracking) {
        this.ownedOutputTerminalGroups.delete(state.identity)
        this.ownedOutputTerminalStates.delete(state.identity)
      }
    }
  }

  /** Waits bounded for this reservation's disposed output terminal tab to disappear from its editor group. */
  private async waitForOwnedOutputTerminalTabClose(
    state: OutputTerminalRetirementState,
  ): Promise<void> {
    if (!this.hasOwnedOutputTerminalTab(state)) return
    await waitUntil(
      () => !this.hasOwnedOutputTerminalTab(state),
      'owned output terminal tab close',
      PRESENTATION_READY_TIMEOUT_MS,
    ).catch(() => undefined)
  }

  /**
   * Re-locks a reused Application group immediately on early failure/release, or waits bounded for a newly allocated terminal tab to disappear before retiring its empty column without stealing focus.
   * Marks newly allocated columns as retiring immediately (preventing Study adoption) while keeping `ownedOutputTerminalLabels` synced until the closing terminal tab disappears.
   * @param state - Mutable ownership record for the output terminal group.
   */
  private async releaseOutputTerminalGroup(
    state: OutputTerminalRetirementState & {
      readonly token?: symbol
      readonly reused: boolean
      released: boolean
    },
  ): Promise<void> {
    if (state.released) return
    state.released = true
    this.clearReusedTerminalUnlock(state.identity, state.token)
    if (!state.reused && this.ownedOutputTerminalGroups.has(state.identity))
      this.ownedOutputTerminalGroups.set(state.identity, undefined)
    try {
      if (state.reused) {
        await this.relockReusedOutputTerminalGroup(state)
        await this.waitForOwnedOutputTerminalTabClose(state)
        return
      }
      await this.waitForOwnedOutputTerminalTabClose(state)
    } finally {
      this.forgetOwnedOutputTerminalLabel(
        state.identity,
        state.ownedTerminalLabel,
      )
      state.ownedTerminalLabel = undefined
    }
    await this.finishOwnedOutputTerminalRetirement(state)
  }

  /** Retires empty owned output-terminal columns during `StudyWorkspace.close()` via the unlock-aware retirement path, reporting whether any close-time unlock borrowed keyboard focus. */
  async retireOwnedOutputTerminalsAtClose(
    assertActive: () => void,
  ): Promise<boolean> {
    let borrowedFocus = false
    for (const identity of [...this.ownedOutputTerminalGroups.keys()]) {
      const state = this.ownedOutputTerminalStates.get(identity)
      if (!state) continue
      const outcome = await this.retireOwnedOutputTerminalGroup(
        state,
        assertActive,
      ).catch(() => ({
        keepTracking: true as boolean,
        restoreFocus: undefined,
      }))
      if (outcome.restoreFocus) borrowedFocus = true
      if (!outcome.keepTracking) {
        this.ownedOutputTerminalGroups.delete(identity)
        this.ownedOutputTerminalStates.delete(identity)
      }
    }
    return borrowedFocus
  }

  /** Restores keyboard focus back to Cursor chat outside `withRetirementQueue` when close-time output-terminal unlocking borrowed focus from a non-disposed workspace (without showing a VS Code preparation toast). */
  async restoreCloseRetirementFocus(
    borrowedFocus: boolean,
    chatReturnBeforeRetire: ReturnType<StudyWorkspace['retainForeignTabFocus']>,
  ): Promise<void> {
    if (this.host.disposed || !borrowedFocus || !chatReturnBeforeRetire) return
    await chatReturnBeforeRetire(true).catch(() => false)
  }

  /** Reports whether `tab` holds a live `TabInputTerminal` instance (guarding hosts/mocks that omit `TabInputTerminal`). */
  private hasTerminalTabInput(tab: vscode.Tab | undefined): boolean {
    return (
      typeof vscode.TabInputTerminal === 'function' &&
      tab?.input instanceof vscode.TabInputTerminal
    )
  }

  /** Reports whether `group` holds no extra ambiguous learner terminal sharing `label` beyond `ownedCount`. */
  private isUnambiguousOwnedTerminalLabel(
    group: vscode.TabGroup,
    label: string,
    ownedCount: number,
  ): boolean {
    if (ownedCount <= 0) return false
    const matchingTabs = group.tabs.filter(
      (candidate) =>
        candidate.label === label && this.hasTerminalTabInput(candidate),
    ).length
    return matchingTabs > 0 && matchingTabs <= ownedCount
  }

  /** Returns the tracked owned output-terminal count for `label` inside `group`, or `0` when untracked. */
  private ownedOutputTerminalLabelCount(
    group: vscode.TabGroup,
    label: string,
  ): number {
    const identity = this.host.editorGroupIdentities.get(group)
    if (!identity) return 0
    return this.ownedOutputTerminalLabels.get(identity)?.get(label) ?? 0
  }

  /** Reports whether `tab` is a verified unambiguous owned live output-terminal tab of `group` (across both newly allocated and reused Application groups). */
  isOwnedOutputTerminalTab(
    group: vscode.TabGroup | undefined,
    tab: vscode.Tab | undefined,
  ): boolean {
    if (!group || !tab || !this.hasTerminalTabInput(tab)) return false
    return this.isUnambiguousOwnedTerminalLabel(
      group,
      tab.label,
      this.ownedOutputTerminalLabelCount(group, tab.label),
    )
  }

  /** Reports whether `firstGroup` shows a Codebook-owned front tab (the output terminal itself, or an Application pane that just adopted its column) while holding an owned output terminal tab. */
  hasOwnedOutputTerminalInFirstGroup(
    firstGroup: vscode.TabGroup | undefined,
  ): boolean {
    if (!firstGroup?.activeTab) return false
    if (!this.host.isCodebookOwnedGroupTab(firstGroup, firstGroup.activeTab))
      return false
    return firstGroup.tabs.some((tab) =>
      this.isOwnedOutputTerminalTab(firstGroup, tab),
    )
  }
}
