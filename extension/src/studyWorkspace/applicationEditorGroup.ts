import * as vscode from 'vscode'

import {
  APPLICATION_TAB_KEEP_PROBE_MS,
  HORIZONTAL_EDITOR_ORIENTATION,
  LIVE_EDITOR_LAYOUT,
  PRESENTATION_READY_TIMEOUT_MS,
} from '../constants'
import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyWorkspace } from '../studyWorkspace'
import { columnsAfterChange } from '../utils/columnsAfterChange'
import { editorLayoutGroupCount } from '../utils/editorLayoutGroupCount'
import { focusEditorGroupCommand } from '../utils/focusEditorGroupCommand'
import { hasGroupAtMinimumSize } from '../utils/hasGroupAtMinimumSize'
import { isSameEditorLayoutShape } from '../utils/isSameEditorLayoutShape'
import { listsEveryTabGroup } from '../utils/listsEveryTabGroup'
import { spaceGroupsAtOneSize } from '../utils/spaceGroupsAtOneSize'
import { tabModelShapeText } from '../utils/tabModelShapeText'
import { toPixelEditorLayout } from '../utils/toPixelEditorLayout'

import type { ApplicationEditorGroupHost } from './applicationEditorGroupHost'

/**
 * Prepares the editor group the Application pane stands in: it reuses the group that is there or reserves a new one in the first column, places the pane in it, locks it, and names it for everyone who asks.
 *
 * {@link StudyWorkspace.leaseApplicationViewport} and an entry of the Study workspace prepare the group here. Which group is the Application's now ({@link StudyWorkspace.applicationGroup}) stays the workspace's, because a parked Application, a close and an output terminal change it as well.
 *
 * @example
 * private readonly applicationEditorGroup = new ApplicationEditorGroup(createApplicationEditorGroupHost(this))
 */
export class ApplicationEditorGroup {
  constructor(private readonly host: ApplicationEditorGroupHost) {}

  /** The Application preparations that are running ({@link prepareApplicationGroup}, from its start to the end of its focus return); {@link StudyWorkspace.open} waits for them before it changes the composition, because a Study pane that closes between their effects shifts the groups they read (Cycle 0134 N2). */
  readonly applicationPreparations = new Set<Promise<unknown>>()

  /**
   * Reserves one new locked main group before live/replay App acquisition; explicit entry and the viewport factory share this layout-serialized path.
   * @param signal - Cancellation of the reader entry or runtime preparation.
   * @param retiredContextGroup - An empty group created for the reader's prior Context, never a learner group.
   * @param manualEntry - Explicit Open may reconcile a parked App's later manual placement; background acquisition cannot borrow focus for it.
   * @param cancelEntryFocusReturn - Supplied when {@link StudyWorkspace.open} owns the final foreign focus return; retire that older return when later learner input wins.
   * @param forAgentRun - `true` for a live run's viewport ({@link StudyWorkspace.presentation}'s `createViewport`), which an agent starts while the learner may be typing in a chat view, and for an entry an agent asked for ({@link StudyWorkspace.open}, row 613): beside such a view the focus return gives the keyboard only to a place the learner is known to work in ({@link PreparationKeyboard.captureApplicationPreparationReturn}, row 612).
   * @param placesStopFileDestination - Whether the preparation makes the stop files' destination the main editor's last active group ({@link RunStopFiles.prepareStopFileDestination}); by default a live run's lease (`forAgentRun` without `manualEntry`), and `true` from {@link StudyWorkspace.open} for the Live entry of an agent's run and from the recording's viewport factory when it allocates a new Application group (`ReplayOpening.ensureReplayViewport`), whose recorded source would otherwise land in front of it beside Cursor's Agent part.
   * @returns The registered App in its new owned group, or its learner-chosen group on explicit manual reentry; original groups remain separate.
   * @throws When native scope, original groups or current lifetime cannot be retained safely.
   * @example const panel = await this.prepareApplicationGroup(signal)
   */
  prepareApplicationGroup(
    signal?: AbortSignal,
    retiredContextGroup?: vscode.TabGroup,
    manualEntry = false,
    cancelEntryFocusReturn?: () => void,
    forAgentRun = false,
    placesStopFileDestination = forAgentRun && !manualEntry,
  ): Promise<vscode.WebviewPanel> {
    const running = this.runApplicationPreparation(
      signal,
      retiredContextGroup,
      manualEntry,
      cancelEntryFocusReturn,
      forAgentRun,
      placesStopFileDestination,
    )
    // Tracked until its focus return ended, whether it resolved or failed: {@link StudyWorkspace.open} waits for it before it changes the composition.
    const tracked = running.then(
      () => undefined,
      () => undefined,
    )
    this.applicationPreparations.add(tracked)
    void tracked.then(() => this.applicationPreparations.delete(tracked))
    return running
  }

  /**
   * Runs the Application preparation that {@link prepareApplicationGroup} tracks; the parameters are its own.
   * @param signal - Cancellation of the reader entry or runtime preparation.
   * @param retiredContextGroup - An empty group created for the reader's prior Context.
   * @param manualEntry - Whether an explicit Open reconciles a parked App.
   * @param cancelEntryFocusReturn - Supplied when {@link StudyWorkspace.open} owns the final foreign focus return.
   * @param forAgentRun - Whether an agent asked for the preparation.
   * @param placesStopFileDestination - Whether the preparation makes the stop files' destination the main editor's last active group ({@link RunStopFiles.prepareStopFileDestination}): a live run's lease, the reader's Live entry of an agent's run ({@link StudyWorkspace.open}), and a recording's new Application group.
   * @returns The registered App.
   * @throws When native scope, original groups or current lifetime cannot be retained safely.
   * @example const panel = await this.runApplicationPreparation(signal, undefined, false, undefined, true, true)
   */
  private async runApplicationPreparation(
    signal: AbortSignal | undefined,
    retiredContextGroup: vscode.TabGroup | undefined,
    manualEntry: boolean,
    cancelEntryFocusReturn: (() => void) | undefined,
    forAgentRun: boolean,
    placesStopFileDestination: boolean,
  ): Promise<vscode.WebviewPanel> {
    signal?.throwIfAborted()
    this.host.assertLifetime(this.host.lifetime)
    // A closed reader's first preparation, as an agent's run right after Developer: Reload Window, retires the earlier window's proven leftovers before it allocates (row 609).
    const { proofKeptKeyboard, chatReturn } =
      await this.retireLeftoversBeforePreparation(signal)
    // The preparation's own focus return gives the tab a leftover proof took the keyboard from its keyboard back, and so does the caller that owns the final return; any other end gives it back here (row 646).
    let owedChatReturn = cancelEntryFocusReturn ? undefined : chatReturn
    try {
      // The debugger's file would take the place of a preview beside the Application.
      if (placesStopFileDestination)
        await this.host.keepPreviewsForPanes(signal)
      // A first acquisition cannot register beside an earlier host's leftover pane.
      if (!this.host.app && this.host.deadPaneTabs().length)
        await this.retirePreviousApplicationPanes(signal)
      // An explicit entry takes the pane where it stands when it left the group Codebook allocated (F208).
      if (manualEntry) this.adoptDisplacedApplication()
      const existing = this.existingApplicationForPreparation(
        manualEntry,
        retiredContextGroup,
      )
      if (existing) {
        // A live run that reuses the kept view still makes the stop files' destination the last active main group before the keyboard goes back (D25, D24).
        if (
          !placesStopFileDestination ||
          !this.host.keptApplicationNeedsStopFileDestination(existing)
        )
          return existing
        const restoreFocus = await this.host.withLayout(
          signal,
          async (_lifetime, assertCurrent) =>
            await this.host.prepareRetainedStopFileDestination(
              signal,
              existing,
              {
                assertCurrent,
                cancelEntryFocusReturn,
                chatReturn,
                placesStopFileDestination: true,
              },
            ),
        )
        if (restoreFocus) owedChatReturn = undefined
        await restoreFocus?.({ proofKeptKeyboard, forAgentRun })
        return existing
      }
      // The new column is made beside the first one, where a preview refuses the focus it needs.
      await this.host.keepPreviewsForPanes(signal)
      await this.host.letMovedOutputGoForReplay()
      const preparation = await this.host.withLayout(
        signal,
        async (lifetime, assertCurrent) =>
          await this.prepareApplicationLayout(signal, {
            lifetime,
            assertCurrent,
            retiredContextGroup,
            cancelEntryFocusReturn,
            chatReturn,
            // A live run's lease, the reader's Live entry of an agent's run and a recording's new Application group place the destination for their source; the learner's other entries do not.
            placesStopFileDestination,
          }),
      )
      if (preparation.restoreFocus) owedChatReturn = undefined
      // Native command discovery remains outside the queue so Close can drain accepted placement.
      await preparation
        .restoreFocus?.({ proofKeptKeyboard, forAgentRun })
        .catch(async (error: unknown) => {
          // A focus return refused after this preparation placed its own Application leaves no Application group behind, as a refusal inside the layout queue does (row 659); a pane an Open made while this preparation waited for the queue is not this preparation's (Cycle 0046 OCR1-7).
          if (preparation.created)
            await this.host
              .retireRefusedPreparationApplication(preparation.panel)
              .catch(() => undefined)
          throw error
        })
      return preparation.panel
    } finally {
      await owedChatReturn?.(true, undefined, 'leftoverProof').catch(
        () => false,
      )
    }
  }

  /**
   * Retires the earlier window's proven leftover groups before {@link prepareApplicationGroup} allocates, when a closed reader prepares its first Application (an agent's run right after Developer: Reload Window, before any Study select): the allocation would otherwise stand beside them and its record would replace the earlier one, so they were never proved again (row 609). Nothing happens for an open reader, without an earlier window's record, or when no recorded group is a leftover ({@link LeftoverGroups.retireLeftoverApplicationGroup}).
   * A proof that focused a group took the keyboard. The tab that had it before (a chat of another editor part) gets it back at the preparation's end, through the return the preparation captures ({@link PreparationKeyboard.captureApplicationPreparationReturn}), and not here: Cursor's Focus Agent answers before its chat input has the keyboard (Cursor 3.23.12 `workbench.desktop.main.js` 17914:19364, 18566:8949, 18566:8198), so a return run here gave the chat's part the focus again while the allocation that follows read its layout, and the preparation failed (C57 c57-cursor-1f and 1f2, row 646).
   * Beside Cursor's chat part the close of the focused leftover gives the next group's file the keyboard (C58: login-form.tsx for 124 ms): the editor closes a group with no focus to keep (17269:33927 `$closeGroup` → `removeGroup`), and `doRemoveEmptyGroup` focuses the group it activates whenever the page's focus was inside the editor part (17501:61528, 17501:43055). The proof cannot leave the leftover first: its layout read answers for the active part only (17501:90249) and the unlock acts on the active group (11684:15251), and any other main group's focus gives that group's file the keyboard too; a Focus Agent before the close is row 646's failure; and the allocation right after focuses the first group, that same file, anyway (row 655). So the time is bounded by the preparation, the chat gets the keyboard back at its end, and the learner is told once with {@link CHAT_KEYBOARD_RETURNED_MESSAGES}' `leftoverProof` sentence (row 657).
   * @param signal - The preparation's cancellation.
   * @returns `proofKeptKeyboard`: `true` when the proof took the keyboard and no tab is known to get it back, so the main editor keeps it (the group the removal activated), which the preparation's notice then names ({@link StudyWorkspace.tellPreparedApplicationKeyboard}); `chatReturn`: the return of the tab that had the keyboard before the proof, when the proof took it, which tells the proof's own sentence whatever cause its caller passes: that the groups were closed, or that none was (Cycle 0046 FX-D1-1).
   * @throws When the editor refuses a proved group's close, or the grid does not lose exactly that group.
   * @example const { proofKeptKeyboard, chatReturn } = await this.retireLeftoversBeforePreparation(signal) // => { proofKeptKeyboard: false, chatReturn } beside Cursor's chat
   */
  async retireLeftoversBeforePreparation(signal?: AbortSignal): Promise<{
    proofKeptKeyboard: boolean
    chatReturn: ReturnType<StudyWorkspace['retainForeignTabFocus']>
  }> {
    const giveBack = this.host.retainForeignTabFocus(undefined)
    const proof = await this.host.retireLeftoverApplicationGroup(signal)
    // Only a proof that focused a group moved the keyboard.
    if (!proof) return { proofKeptKeyboard: false, chatReturn: undefined }
    // The return tells the proof's own cause, whichever its caller names: a proof that closed nothing says so (Cycle 0046 FX-D1-1).
    const chatReturn: ReturnType<StudyWorkspace['retainForeignTabFocus']> =
      giveBack &&
      ((takenByEditor, stillCurrent) =>
        giveBack(takenByEditor, stillCurrent, proof))
    return { proofKeptKeyboard: chatReturn === undefined, chatReturn }
  }

  /**
   * Turns an Application owner whose pane left its allocated group (a Return that failed and kept the record, or a learner's move) into a manual one, so that an explicit entry reconciles the pane where it stands through {@link StudyWorkspace.prepareParkedApplication} and not with the background refusal "The Application group changed" (F208); called by {@link prepareApplicationGroup} for an explicit entry only.
   * @example if (manualEntry) this.adoptDisplacedApplication()
   */
  private adoptDisplacedApplication(): void {
    const owned = this.host.applicationGroup,
      panel = this.host.app
    if (!owned || owned.parked || !panel) return
    const group = vscode.window.tabGroups.all.find(
      (candidate) =>
        this.host.editorGroupIdentities.get(candidate) === owned.identity,
    )
    // A pane still in its allocated group needs no adoption.
    if (group?.viewColumn === panel.viewColumn) return
    owned.parked = true
    owned.manual = true
  }

  /**
   * Chooses the no-layout reuse or manual-placement refusal before {@link prepareApplicationGroup} enters its native queue.
   * @param manualEntry - Whether the caller explicitly authorizes reconciliation of a learner's App placement.
   * @param retiredContextGroup - A prior Context whose retirement still requires queued preparation.
   * @returns A completed retained App, or undefined when the existing queue must prepare it.
   * @throws When background acquisition would reconcile a manual placement without explicit entry.
   * @example const panel = this.existingApplicationForPreparation(manualEntry, retiredContextGroup)
   */
  private existingApplicationForPreparation(
    manualEntry: boolean,
    retiredContextGroup?: vscode.TabGroup,
  ): vscode.WebviewPanel | undefined {
    // A valid existing owner needs no layout acquisition; renderer work may already be draining inside that queue.
    const readyOwner = this.host.applicationGroup
    const retained =
      readyOwner?.layout === undefined
        ? undefined
        : this.preparedApplicationPanel(readyOwner)
    if (retained && !retiredContextGroup) return retained
    if (this.host.applicationGroup?.manual && !manualEntry)
      throw new Error(
        'The manually placed Application needs an explicit Study entry before capture.',
      )
    return undefined
  }

  /**
   * Removes stale host panes before {@link prepareApplicationGroup} starts a first acquisition.
   * @param signal - Cancellation of the entry that owns this cleanup.
   * @throws When the reader lifetime changes, the entry is cancelled or a stale native pane refuses to close.
   * @example await this.retirePreviousApplicationPanes(signal)
   */
  private async retirePreviousApplicationPanes(
    signal?: AbortSignal,
  ): Promise<void> {
    const lifetime = this.host.lifetime
    await this.host.initialize()
    this.host.assertLifetime(lifetime)
    signal?.throwIfAborted()
    const closed = await this.host.closeLeftoverTabs(signal)
    this.host.assertLifetime(lifetime)
    signal?.throwIfAborted()
    if (closed.deadPaneKept)
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'Close the leftover Codebook panes, then retry the live explanation.',
      )
  }

  /**
   * Reconciles existing owners or selects the single fresh allocation path for {@link prepareApplicationGroup} inside its layout queue.
   * @param signal - The existing preparation cancellation.
   * @param input - Current queue lifetime/guard and the caller's Context retirement and focus-return authority; `chatReturn` is the return of the tab a leftover proof before the queue took the keyboard from ({@link retireLeftoversBeforePreparation}, row 646).
   * @returns The retained panel, whether this preparation created it (`created`, decided by {@link reserveApplicationGroup} right before its own {@link StudyWorkspace.ensureApp}; absent for a panel that was retained or reconciled), and any focus return that must run after the queue releases; its argument says whether a leftover proof before the queue took the keyboard ({@link retireLeftoversBeforePreparation}) and whether the preparation is a live run's ({@link prepareApplicationGroup}).
   * @throws When native scope, ownership or accepted-effect recovery cannot be retained.
   * @example const prepared = await this.prepareApplicationLayout(signal, input)
   */
  async prepareApplicationLayout(
    signal: AbortSignal | undefined,
    input: {
      lifetime: number
      assertCurrent: () => void
      retiredContextGroup?: vscode.TabGroup
      cancelEntryFocusReturn?: () => void
      chatReturn?: ReturnType<StudyWorkspace['retainForeignTabFocus']>
      /** `true` for a live run's lease: {@link reserveApplicationGroup} then makes the stop files' destination the main editor's last active group ({@link RunStopFiles.prepareStopFileDestination}). */
      placesStopFileDestination?: boolean
    },
  ): Promise<{
    panel: vscode.WebviewPanel
    created?: boolean
    restoreFocus?: (preparation: {
      proofKeptKeyboard: boolean
      forAgentRun: boolean
    }) => Promise<void>
  }> {
    const { assertCurrent, retiredContextGroup } = input
    if (!vscode.window.state.focused)
      throw new Error(
        'Focus this Codebook window before preparing its Application group.',
      )
    const retiredIdentity = this.preparationContextIdentity(retiredContextGroup)
    if (retiredIdentity) {
      await this.host.retiredStudyPaneClosed(signal)
      assertCurrent()
      const empty = this.emptyNativeGroup(retiredIdentity)
      // A leading Context retirement shifts the created Source too; reuse the issued-removal identity guard and drain the accepted close.
      if (empty) await this.host.retireEmptyOwnedGroup(retiredIdentity)
      assertCurrent()
    }
    // A native App close ends that panel, not the open reader; retire only its empty owned group before explicit reacquisition.
    if (this.host.applicationGroup && !this.host.app) {
      await this.host.releaseApplicationGroup()
      assertCurrent()
    }
    // A verified Return parked only the panel; its borrowed original group is not the next App allocation.
    const parked = this.host.applicationGroup
    if (parked?.parked) {
      const panel = await this.host.prepareParkedApplication(
        parked,
        signal,
        assertCurrent,
      )
      if (panel) return { panel }
    }
    return this.completeApplicationPreparation(signal, input, retiredIdentity)
  }

  /**
   * Finishes retained-owner reconciliation or delegates the one fresh allocation after {@link prepareApplicationLayout} drains prior panes.
   * @param signal - The original entry cancellation.
   * @param input - The same queue lifetime/current guard and final-focus authority.
   * @param retiredIdentity - The Context identity whose removal requires a fresh retained-layout receipt.
   * @returns The same App and any deferred focus return; no second layout queue is entered.
   * @throws The existing source-retirement, ownership or allocation failure.
   * @example return this.completeApplicationPreparation(signal, input, retiredIdentity)
   */
  private async completeApplicationPreparation(
    signal: AbortSignal | undefined,
    input: Pick<
      Parameters<ApplicationEditorGroup['prepareApplicationLayout']>[1],
      | 'lifetime'
      | 'assertCurrent'
      | 'cancelEntryFocusReturn'
      | 'chatReturn'
      | 'placesStopFileDestination'
    >,
    retiredIdentity: symbol | undefined,
  ): Promise<
    Awaited<ReturnType<ApplicationEditorGroup['prepareApplicationLayout']>>
  > {
    const { assertCurrent } = input
    const owned = this.host.applicationGroup,
      retained = owned && this.preparedApplicationPanel(owned)
    if (!owned || !retained)
      return this.prepareUnretainedApplication(signal, input)
    // A completed retained layout needs no native work unless its Context was retired.
    if (!retiredIdentity && owned.layout !== undefined)
      return {
        panel: retained,
        restoreFocus: await this.host.prepareRetainedStopFileDestination(
          signal,
          retained,
          input,
        ),
      }
    let grid = await this.host.readMainEditorGrid(signal, assertCurrent)
    assertCurrent()
    grid.assertUnchanged()
    const measuredLayout = grid.layout
    // A cancelled source copy can leave the new App alive; finish only that retained preparation on explicit retry.
    if (await this.host.retireSourceDerivedGroup(grid.groups, assertCurrent)) {
      grid = await this.host.readMainEditorGrid(signal, assertCurrent)
      assertCurrent()
      grid.assertUnchanged()
    }
    // The closed Study pane's width went to the source alone.
    const layout = await this.host.whilePlacing(() =>
      this.shareColumnsAfterChange(measuredLayout, grid.layout, assertCurrent),
    )
    this.rememberRetainedApplication(owned, retained, { ...grid, layout })
    return {
      panel: retained,
      restoreFocus: await this.host.prepareRetainedStopFileDestination(
        signal,
        retained,
        input,
      ),
    }
  }

  /** Resolves an active non-Application allocation path when no retained Application panel exists: adopts a live output-terminal group if one owns Column 1, otherwise allocates a fresh Application group. */
  private prepareUnretainedApplication(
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
    const activeTerminalGroup =
      this.host.activeOwnedOutputTerminalGroupForStudy()
    if (activeTerminalGroup)
      return this.host.adoptOutputTerminalGroupForApplication(
        activeTerminalGroup,
        signal,
        input,
      )
    return this.reserveApplicationGroup(
      signal,
      input.lifetime,
      input.assertCurrent,
      input.cancelEntryFocusReturn,
      input.chatReturn,
      input.placesStopFileDestination,
    )
  }

  /**
   * Performs the one new-group allocation transaction selected by {@link prepareApplicationLayout}; its placement flag and failure cleanup cover every issued native effect.
   * @param signal - Cancellation of this preparation.
   * @param lifetime - The queue's captured reader lifetime.
   * @param assertCurrent - Rejects later intent after accepted native effects drain.
   * @param cancelEntryFocusReturn - The caller owns the final handoff when this callback is present.
   * @param chatReturn - The return of the tab a leftover proof took the keyboard from before this reservation ({@link retireLeftoversBeforePreparation}); the reservation's focus return gives that tab the keyboard back (row 646).
   * @returns The prepared App, whether this transaction created it (`created`: no pane existed right before its {@link StudyWorkspace.ensureApp}, so a pane an Open made outside the queue meanwhile is not counted, Cycle 0046 OCR1-7), and its guarded focus return, still deferred outside the native queue.
   * @throws The original preparation or cleanup error without adopting a foreign group.
   * @example const prepared = await this.reserveApplicationGroup(signal, lifetime, assertCurrent)
   */
  async reserveApplicationGroup(
    signal: AbortSignal | undefined,
    lifetime: number,
    assertCurrent: () => void,
    cancelEntryFocusReturn?: () => void,
    chatReturn?: ReturnType<StudyWorkspace['retainForeignTabFocus']>,
    placesStopFileDestination = false,
  ): Promise<
    Awaited<ReturnType<ApplicationEditorGroup['prepareApplicationLayout']>>
  > {
    let restorePreparationFocus: Awaited<
      ReturnType<ApplicationEditorGroup['prepareApplicationLayout']>
    >['restoreFocus']
    const existingPanel = this.host.app,
      returnFocus = this.host.captureApplicationPreparationReturn(
        existingPanel,
        cancelEntryFocusReturn,
        chatReturn,
      )
    if (existingPanel) await this.host.settleInitialApp(signal, lifetime)
    const grid = await this.host.readMainEditorGrid(signal, assertCurrent)
    assertCurrent()
    grid.assertUnchanged()
    // The measured main grid accounts for every group: the main editor is the only editor part, where a chat can only be a view.
    const onlyEditorPart = this.host.isOnlyEditorPart(grid.groups.length)
    this.host.noteLayoutBeforeOpen(grid.layout, grid.groups)
    const originals = this.host.snapshotTabGroupOrigins()
    let allocated: symbol | undefined,
      createdPanel: vscode.WebviewPanel | undefined
    const endPlacing = this.host.beginPlacing()
    try {
      const {
        group,
        identity,
        hasClosedFirstOriginal,
        sourceFocusTookKeyboard,
      } = await this.host.insertUnlockedLeftGroup(
        grid.groups.length,
        originals,
        assertCurrent,
        cancelEntryFocusReturn,
        signal,
      )
      // The editor closed the empty group the insertion went beside (Cursor 3.30.14, Cycle 0133 D12): the main grid keeps its count.
      const insertedMainGroups = hasClosedFirstOriginal ? 0 : 1
      allocated = identity
      assertCurrent()
      this.assertApplicationLockTarget(group, originals, hasClosedFirstOriginal)
      const lockReport = await this.changeActiveEditorGroupLock(
        'workbench.action.lockEditorGroup',
      )
      assertCurrent()
      // Cursor can activate the group that held the keyboard again before the lock reaches it (row 644), or only after it (row 650).
      const lockTookKeyboard = await this.keepLockOnApplicationGroup(
        identity,
        lockReport,
        assertCurrent,
        signal,
      )
      // The editor reports the new group's activation after the commands answered; no guard of the preparation arms before that report, which would read it as a change the learner made (N55-F4 refusal 1, H2-b).
      await this.host.waitForLateGroupActivation(identity, signal)
      assertCurrent()
      this.host.claimApplicationAllocation(
        identity,
        grid.groups.length + insertedMainGroups,
      )
      const { panel, created } = await this.host.ensureAppInQueue(assertCurrent)
      if (created) createdPanel = panel
      const groupsRemovedByMove = this.host.watchGroupLeftByApplication(panel)
      // Move only the owned panel; none of the original groups or their lock states is modified.
      if (panel.viewColumn !== vscode.ViewColumn.One)
        await this.host.moveApplicationIntoItsGroup(
          panel,
          groupsRemovedByMove.identity,
          signal,
          assertCurrent,
        )
      await this.host.settleInitialApp(signal, lifetime)
      // Move Source only after App leaves its old group, so native preview replacement cannot dispose the retained renderer.
      const retiredSource = await this.host.retireSourceDerivedGroup(
        vscode.window.tabGroups.all.filter(
          (group) =>
            group.viewColumn <= grid.groups.length + insertedMainGroups,
        ),
        assertCurrent,
      )
      // A second editor part (Cursor's Agent chat) can send later shows into the main editor's last active group; the stop files' destination is made that group before the keyboard goes back (D25, D24).
      const createdDestinationGroups =
        placesStopFileDestination &&
        this.host.stopFileDestinationApplies(onlyEditorPart)
          ? await this.host.prepareStopFileDestination(
              panel,
              signal,
              assertCurrent,
            )
          : 0
      const assertPlaced = this.host.retainPresentationPlacement(
        'reserveApplicationGroup/assertPlaced',
      )
      let layout = await this.host.executeEditorCommand<unknown>(
        'vscode.getEditorLayout',
      )
      // Retain accepted native placement for a later Return even when this entry was cancelled; Close and newer input still revoke its proof.
      this.host.assertLifetime(lifetime)
      assertPlaced()
      // Read after the layout reply, which the editor sends after the removal of the group the pane's move emptied (row 626), or once that removal was followed (row 658).
      const removedByMove = groupsRemovedByMove.removedCount()
      // The groups the removed leftover leaves stand as the Study's columns left them; they are stacked as without it (row 639).
      if (removedByMove > 0)
        layout = await this.stackGroupsAfterLeftoverRemoval(layout, () => {
          this.host.assertLifetime(lifetime)
          assertPlaced()
        })
      // The editor halved the first column for the new one and gave a closed column's width to one neighbour.
      layout = await this.shareColumnsAfterChange(grid.layout, layout, () => {
        this.host.assertLifetime(lifetime)
        assertPlaced()
      })
      // A row the new group left at the minimum height would be expanded by its first activation, the focus return among them (row 691).
      layout = await this.stackRowsLeftAtMinimum(layout, lifetime, assertPlaced)
      const expectedCount =
        grid.groups.length +
        insertedMainGroups +
        createdDestinationGroups -
        (retiredSource ? 1 : 0) -
        removedByMove
      this.host.rememberPreparedApplication(
        panel,
        identity,
        layout,
        expectedCount,
      )
      // The record never rejects and is not awaited, so the preparation keeps its timing.
      this.host.rememberApplicationGroupMarker(identity)
      assertCurrent()
      // An entry's own final handoff replaces this return; a Live Return keeps its chat handoff too ({@link PreparationKeyboard.returnPreparationFocus}).
      if (!cancelEntryFocusReturn)
        restorePreparationFocus = this.host.createPreparationFocusRestore({
          signal,
          assertCurrent,
          assertPlaced,
          returnFocus,
          onlyEditorPart,
          tookKeyboard: sourceFocusTookKeyboard || lockTookKeyboard,
        })
      assertCurrent()
      return {
        panel,
        created: createdPanel !== undefined,
        restoreFocus: restorePreparationFocus,
      }
    } catch (error) {
      await this.host.retireFailedApplicationPreparation(
        allocated,
        createdPanel,
      )
      throw error
    } finally {
      endPlacing()
    }
  }

  /**
   * Resolves only the existing Context creation identity for {@link prepareApplicationLayout}; an active Context is never inferred as retired.
   * @param retiredContextGroup - The caller's already disposed Context group, when available.
   * @returns Its retained identity or the known empty orphan's identity.
   * @example const identity = this.preparationContextIdentity(retiredContextGroup)
   */
  private preparationContextIdentity(
    retiredContextGroup?: vscode.TabGroup,
  ): symbol | undefined {
    const contextToRetire =
      retiredContextGroup ??
      (!this.host.contextPanel
        ? vscode.window.tabGroups.all.find(
            (group) =>
              !group.tabs.length && this.host.isCreatedContextGroup(group),
          )
        : undefined)
    return (
      contextToRetire && this.host.editorGroupIdentities.get(contextToRetire)
    )
  }

  /**
   * Records a learner's current App placement for {@link prepareApplicationLayout} without allocating or changing its borrowed group.
   * @param parked - The current parked owner.
   * @param panel - The same retained App.
   * @param grid - The newly measured main scope.
   * @throws When the panel or its unique native tab cannot be identified there.
   * @example this.rememberManualApplication(parked, panel, grid)
   */
  rememberManualApplication(
    parked: NonNullable<StudyWorkspace['applicationGroup']>,
    panel: vscode.WebviewPanel,
    grid: Awaited<ReturnType<StudyWorkspace['readMainEditorGrid']>>,
  ): void {
    const tab = this.uniqueApplicationTab(),
      currentGroup =
        tab &&
        grid.groups.find(
          (group) =>
            group.viewColumn === panel.viewColumn && group.tabs.includes(tab),
        ),
      identity =
        currentGroup && this.host.editorGroupIdentities.get(currentGroup)
    if (this.host.app !== panel || !identity)
      throw new Error(
        'The manually placed Application cannot be identified in the current main editor.',
      )
    // This remains a borrowed manual group: preserve its lock, geometry and tabs without new allocation.
    parked.identity = identity
    parked.layout = grid.layout
    parked.count = grid.groups.length
  }

  /**
   * Records the retained allocation after {@link prepareApplicationLayout} drains Context/Source retirement.
   * @param owned - The owner captured before those effects.
   * @param retained - The same App panel.
   * @param grid - The verified post-retirement main layout.
   * @throws If another owner or panel replaced either captured value.
   * @example this.rememberRetainedApplication(owned, retained, grid)
   */
  /** Chooses the side-by-side default layout to preserve when retiring Context from a retained Application group. */
  private retainedDefaultLayoutFor(
    owned: NonNullable<StudyWorkspace['applicationGroup']>,
    gridLayout: unknown,
    groupCount: number,
  ): unknown {
    if (
      owned.defaultLayout !== undefined &&
      editorLayoutGroupCount(owned.defaultLayout) === groupCount
    )
      return owned.defaultLayout
    return groupCount === 2 ? LIVE_EDITOR_LAYOUT : gridLayout
  }

  private rememberRetainedApplication(
    owned: NonNullable<StudyWorkspace['applicationGroup']>,
    retained: vscode.WebviewPanel,
    grid: Awaited<ReturnType<StudyWorkspace['readMainEditorGrid']>>,
  ): void {
    // Retiring our old Context changes the main count; never retain the pre-retirement grid as the new live target.
    if (this.host.applicationGroup !== owned || this.host.app !== retained)
      throw new Error(
        'Application ownership changed during Context retirement.',
      )
    this.host.rememberApplicationGroup(
      owned.identity,
      grid.layout,
      grid.groups.length,
      this.retainedDefaultLayoutFor(owned, grid.layout, grid.groups.length),
    )
  }

  /**
   * Keeps the Application's tab open after its move, so a text preview that the editor opens later in the Application's group cannot replace it.
   *
   * Why it exists: Cursor 3.27.22 lists the tab of a pane moved into a new group as a preview, and the native debugger opens a run's stop file as a preview in that group; the new preview replaced the Application's webview and the run failed with "Owned viewport closed before cleanup" (N64p2-F2, task 67). Called through the lease of {@link StudyWorkspace.leaseApplicationViewport} when the run attaches its browser ({@link BrowserViewport.attach}), not for a Study entry: a learner's own Study pane stays as the editor shows it.
   * The extension API cannot pin a webview's tab, so the editor's Keep Open command runs, which acts on the focused editor; it runs only when that editor is the Application's own tab, so a learner's tab is never kept by it. The command acts on the workbench's active group, and the extension's active group mirrors it, so the keep runs only when the editor names the Application's group the active one (a pane that reports itself active while the editor keeps naming the Agent chat's group, as Cursor 3.27.22 does, see {@link StudyWorkspace.readMainEditorGrid}, would make the command act on the chat part's editor). When the Application's tab is a preview but another group is the active one, no command runs and the keyboard is not taken: a one-shot watch of the pane's view state and of the tab groups' changes runs the same keep once the editor names the Application's group active while its tab is still a preview in front of its group. A preview that stands behind another tab of its group (a file of the learner's opened there) keeps the watch armed, or arms it, until the learner brings it to the front. The watch ends after the keep, when the tab is no preview any more, when it left its group, when the pane is disposed, and when the run's signal aborts; a signal already aborted before the watch is armed arms nothing and returns without error. A tab that stays a preview, or a command the editor rejects, is left as it is: the move itself has succeeded.
   * A stop file that is open nowhere would still open as a preview in the Application's group; {@link RunStopFiles.openRunStopFilesBesideApplication} opens the run's stop files outside it before the first pause (task 97), so this keep is the second line of defense.
   * @param panel - The run's Application pane.
   * @param signal - The run's cancellation.
   * @param armsWatch - `false` for a caller that needs the tab kept only now, while its group holds the keyboard ({@link RunStopFiles.prepareStopFileDestination}): when the tab cannot be kept at once, no watch is armed.
   * @returns Once the tab is no preview, the editor left it one after the command, or (with `armsWatch`) the watch is armed.
   * @throws The signal's reason when the run was cancelled during the command.
   * @example await this.keepMovedApplicationTab(panel, signal)
   */
  async keepMovedApplicationTab(
    panel: vscode.WebviewPanel,
    signal: AbortSignal | undefined,
    armsWatch = true,
  ): Promise<void> {
    // Read from the current groups each time: Cursor builds every tab object anew at a tab change.
    const readOwnTab = ():
      { isPreview: boolean; isFront: boolean } | undefined => {
      const group = vscode.window.tabGroups.all.find(
        (candidate) => candidate.viewColumn === this.host.viewColumnOf(panel),
      )
      // The front tab is asked first: a group can hold more than one pane tab.
      const isPaneTab = (tab: vscode.Tab): boolean =>
        this.host.isCodebookPaneInput(tab.input, 'codebook.scopedBrowser')
      const frontTab = group?.activeTab
      if (frontTab && isPaneTab(frontTab))
        return { isPreview: frontTab.isPreview, isFront: true }
      const hiddenTab = group?.tabs.find(isPaneTab)
      return hiddenTab && { isPreview: hiddenTab.isPreview, isFront: false }
    }
    // A preview behind another tab of its group is still a preview: only the front tab can be kept.
    const isOwnPreview = (): boolean => Boolean(readOwnTab()?.isPreview)
    const isOwnPreviewInFront = (): boolean => {
      const ownTab = readOwnTab()
      return Boolean(ownTab?.isPreview && ownTab.isFront)
    }
    // Keep Open acts on the workbench's active group, which the extension's active group mirrors; the pane's own `active` flag says nothing about it.
    const holdsKeyboard = (): boolean =>
      vscode.window.tabGroups.activeTabGroup.viewColumn ===
      this.host.viewColumnOf(panel)
    const keep = async (): Promise<void> => {
      // The state may have changed between the check that armed this run and now.
      if (!isOwnPreviewInFront() || !holdsKeyboard()) return
      try {
        await this.host.executeEditorCommand('workbench.action.keepEditor')
      } catch (error) {
        // A pane the editor cannot keep is no error; only a cancelled run ends here.
        if (signal?.aborted) throw error
        return
      }
      signal?.throwIfAborted()
      // The editor reports the tab's new state after the command answered; a tab that stays a preview is not an error.
      await waitUntil(
        () => !isOwnPreview(),
        'kept application main pane',
        APPLICATION_TAB_KEEP_PROBE_MS,
        signal,
      ).catch((error: unknown) => {
        if (signal?.aborted) throw error
      })
    }
    // Only the Application's own preview is kept; any other state needs no command.
    if (!isOwnPreview()) return
    if (isOwnPreviewInFront() && holdsKeyboard()) return keep()
    // A preparation that keeps the tab for its own next step ({@link RunStopFiles.prepareStopFileDestination}) arms no watch for a later keep.
    if (!armsWatch) return
    // A run cancelled before the watch is armed never fires its abort event again: nothing is armed and no command runs, as when it aborts later.
    if (signal?.aborted) return
    // The learner works elsewhere: wait for the pane to become active instead of taking the keyboard.
    const watches: vscode.Disposable[] = []
    const stopWatching = (): void => {
      signal?.removeEventListener('abort', stopWatching)
      for (const watch of watches.splice(0)) watch.dispose()
    }
    const recheck = (): void => {
      // Kept by other means, or gone from its group: nothing is left to keep.
      if (!isOwnPreview()) return stopWatching()
      // A preview behind another tab, or in a group the editor does not name active, is kept once it is both in front and active.
      if (!isOwnPreviewInFront() || !holdsKeyboard()) return
      stopWatching()
      void keep().catch((error: unknown) => {
        if (!signal?.aborted) this.host.report('layout', error)
      })
    }
    watches.push(
      panel.onDidChangeViewState(recheck),
      // Group activation can be reported by the tab groups alone, without a view state of the pane.
      vscode.window.tabGroups.onDidChangeTabGroups(recheck),
      vscode.window.tabGroups.onDidChangeTabs(recheck),
      panel.onDidDispose(stopWatching),
    )
    signal?.addEventListener('abort', stopWatching, { once: true })
  }

  /**
   * Stacks the main editor's groups in rows of one height, the Application's own group first, once the editor removed the earlier window's leftover group the Application pane's move emptied; called by {@link reserveApplicationGroup} on row 626's path (row 639).
   * A cold Study select after Developer: Reload Window gives an unproven leftover at column 1 the pane, so the learner's second group takes the Study pane's column of the Study layout. The reservation's `workbench.action.newGroupAbove` adds above the active group (VS Code 1.140.0 `workbench.desktop.main.js` 990:31740), which splits that group's cell of the grid (1106:113133, 981:46383), here the Study layout's left column; the editor then removes the emptied leftover, and the learner's second group keeps the Study pane's column beside the Application and the source. Without the leftover the select retires the Study pane's created group at the live entry, and the groups stand in rows: the Application, the source's group, the learner's other group (C57 rounds 1a and 1b). This gives the same rows. The groups keep their order, so no group is moved or merged.
   * @param layout - The layout the editor answered after the removal.
   * @param assertPlaced - Refuses when the placement changed, after the layout command and after its read.
   * @returns The layout the editor answers after the rows are applied; the given layout when it stacks its groups already or is no layout.
   * @throws What `assertPlaced` throws.
   * @example layout = await this.stackGroupsAfterLeftoverRemoval(layout, assertPlaced) // => { orientation: 1, groups: [{ size: 229 }, { size: 229 }, { size: 229 }] }
   */
  private async stackGroupsAfterLeftoverRemoval(
    layout: unknown,
    assertPlaced: () => void,
  ): Promise<unknown> {
    const count = editorLayoutGroupCount(layout)
    if (count === undefined) return layout
    const columns = {
      orientation: HORIZONTAL_EDITOR_ORIENTATION,
      groups: Array.from({ length: count }, () => ({ size: 1 })),
    }
    if (isSameEditorLayoutShape(layout, columns)) return layout
    // Pixel columns of one width where the editor answered pixels; otherwise equal columns without sizes.
    const spaced = toPixelEditorLayout(columns, layout) ?? {
      orientation: HORIZONTAL_EDITOR_ORIENTATION,
      groups: Array.from({ length: count }, () => ({})),
    }
    await this.host.executeEditorCommand('vscode.setEditorLayout', spaced)
    assertPlaced()
    const read = await this.host.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    assertPlaced()
    return read
  }

  /**
   * Spaces any split of the main editor that has a group at the editor's minimum dimension beside a strictly larger sibling ({@link hasGroupAtMinimumSize}), before anything activates that group; called by {@link reserveApplicationGroup} once the Application stands in its group, before the layout it remembers is read.
   * @param layout - The layout the editor answered after the placement.
   * @param lifetime - The reader lifetime of the preparation; a closed reader refuses after each command.
   * @param assertPlaced - Refuses when the placement changed, after the layout command and after its read.
   * @returns The layout the editor answers after squeezed splits are spaced; the given layout when no group sits at the minimum beside a larger sibling.
   * @throws What `assertPlaced` or the lifetime check throws.
   * @example layout = await this.stackRowsLeftAtMinimum(layout, lifetime, assertPlaced)
   */
  private async stackRowsLeftAtMinimum(
    layout: unknown,
    lifetime: number,
    assertPlaced: () => void,
  ): Promise<unknown> {
    if (!hasGroupAtMinimumSize(layout)) return layout
    const spaced = spaceGroupsAtOneSize(layout)
    await this.host.executeEditorCommand('vscode.setEditorLayout', spaced)
    this.host.assertLifetime(lifetime)
    assertPlaced()
    const read = await this.host.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    this.host.assertLifetime(lifetime)
    assertPlaced()
    return read
  }

  /**
   * Identifies the newly created empty allocation for {@link reserveApplicationGroup} before cleanup authority is recorded.
   * The editor adds one group; Cursor 3.30.14 may also close the empty first group the insertion went above, in the same command ({@link hasClosedFirstOriginalGroup}), so the count then stays the same.
   * @param originals - Group identities, columns and emptiness captured before the issued insertion.
   * @returns The new first group, its existing observed identity, and whether the editor closed the empty first original group.
   * @throws When count, emptiness or provenance differs from the issued creation.
   * @example const allocation = this.newApplicationGroup(originals) // => { group, identity, hasClosedFirstOriginal: true } after Close All Editors in Cursor
   */
  newApplicationGroup(
    originals: readonly {
      identity: symbol | undefined
      column: vscode.ViewColumn
      isEmpty: boolean
    }[],
  ): {
    group: vscode.TabGroup
    identity: symbol
    hasClosedFirstOriginal: boolean
  } {
    const group = vscode.window.tabGroups.all.find(
        (candidate) => candidate.viewColumn === vscode.ViewColumn.One,
      ),
      identity = group && this.host.editorGroupIdentities.get(group),
      hasClosedFirstOriginal = this.hasClosedFirstOriginalGroup(originals)
    if (
      !group ||
      !identity ||
      group.tabs.length ||
      originals.some((original) => original.identity === identity) ||
      vscode.window.tabGroups.all.length !==
        originals.length + (hasClosedFirstOriginal ? 0 : 1)
    )
      throw new Error(
        'The editor did not create one empty owned Application group.',
      )
    return { group, identity, hasClosedFirstOriginal }
  }

  /**
   * Tells that the editor closed the empty first group the Application's insertion went above, within the same `workbench.action.newGroupAbove`; read by {@link newApplicationGroup} and passed on to {@link assertApplicationLockTarget}.
   * Cursor 3.30.14 closes a main group whose last editor's close left it empty, while it was the main editor's only group, as soon as a group is added above it, whatever its lock (Cycle 0133 D12: `/ship` pass 2 smoke S3 after **View: Close All Editors**, and two probes without Codebook, one after Close All Editors and one after closing the group's last editor). VS Code keeps such a group below the new one.
   * @param originals - The groups captured right before the insertion.
   * @returns
   * - `true` when the group at column 1 was empty and is no longer listed
   * - `false` when it is still listed, held a tab, or had no identity Codebook knows
   * @example this.hasClosedFirstOriginalGroup(originals) // => true after Close All Editors left the earlier Application group alone in Cursor's main editor
   */
  private hasClosedFirstOriginalGroup(
    originals: Parameters<ApplicationEditorGroup['newApplicationGroup']>[0],
  ): boolean {
    const first = originals.find(
      (original) => original.column === vscode.ViewColumn.One,
    )
    return Boolean(
      first?.isEmpty &&
      first.identity &&
      !vscode.window.tabGroups.all.some(
        (candidate) =>
          this.host.editorGroupIdentities.get(candidate) === first.identity,
      ),
    )
  }

  /**
   * Locks or unlocks the editor's active group and names the group whose lock changed, which the extension API cannot read otherwise; {@link reserveApplicationGroup} locks with it once, right after {@link assertApplicationLockTarget}, {@link StudyWorkspace.unlockOnlyEmptyGroup} unlocks with it and {@link StudyWorkspace.relockOnlyGroup} locks with it again, in place of the bare command. In a window with one group an activation of that group reads like a whole tab model ({@link listsEveryTabGroup}), but the editors activate a group only when another one was active (`doSetGroupActive`: VS Code 1.148.0 `workbench.desktop.main.js` 1388:111640, Cursor 3.33.4 16705:59866, Devin Desktop on VS Code 1.141.2 1945:124000), so such a model in a window that still shows one group came with no activation; none came with the command in the native takes (Issue 398).
   * The command takes no argument and locks the group the editor names as active when it runs (Cursor 3.23.12 `workbench.desktop.main.js` 11684:15251 with 11678:92962 and 11678:65035; VS Code 1.140.0 987:12723 with 981:147922). A group's lock that changes fires its model's `GROUP_LOCKED` change (kind 3) and nothing else (Cursor 17264:18055, VS Code 705:29187); the editor's tab model service has no case for that kind and sends the extension host a whole new tab model, marking as active the group the editor names at that moment, the group the lock just locked (Cursor 17269:31902 and 17269:31013, VS Code 725:7861 and 725:7244). The extension host replaces every group with it and fires one change that lists every group (Cursor `extensionHostProcess.js` 131:33177), while a group the editor only activates is sent alone (131:33740, from 17269:28251). That model is sent while the command runs, before its answer, and the extension host takes the messages in the order they were sent (48:19868), so it reaches this listener before the command's answer; a group Cursor activates after the lock reaches it only afterwards, whether or not before Codebook reads the tab model (row 650).
   * Whole tab models also come with other changes: VS Code sends one for a group's index, label or editor capabilities and an editor's disposal (VS Code 1.148.0 `MainThreadEditorTabs._updateTabsModel`, red team of Cycle 0158 pass 2), and Cursor 3.29.9 one right after its report of each tab it opens (host trace `cursor-standard-chat-closed-cursor-3.29.9`, 7,920–7,922 ms), where VS Code 1.148.0, Devin Desktop and Cursor 3.32.24 report the tab alone (traces `vscode-replay-reload-chat-open-vscode-1.148.0` at 50,477 ms, `devin-replay-reload-chat-open-devin-1.141.2` at 56,926 ms, `cursor-replay-reload-chat-open-cursor-3.32.24` at 58,697 ms). A lock change alters no group or tab ({@link tabModelShapeText}), so with `skipsChangedModels` a whole model counts only when it shows the groups and tabs the tab model showed just before it: at the group change before it, or, outside Cursor, after the tabs the editor reported alone since, as a lock that follows a learner's new tab within the command's round trip. Others came with their change and are skipped, and listening goes on until the command answers. In Cursor a model that shows only the tabs reported since is that report's rebuild, so there a lock change that follows a learner's tab that closely is skipped too: the lock stays as the command left it, and no lock reaches a group it was not meant for.
   * @param command - The editor's lock or unlock command.
   * @param skipsChangedModels - Whether a whole tab model that came with a change of a group or a tab is skipped, as {@link StudyWorkspace.unlockOnlyEmptyGroup} and {@link StudyWorkspace.relockOnlyGroup} ask (Cycle 0158 review, pass 2); {@link reserveApplicationGroup}'s lock takes the first whole model, as its native rows were verified with (rows 644, 650 and 668).
   * @returns
   * - `reported: true` with the identity of the group the first counted whole tab model during the command names as active, the group whose lock changed; the identity is `undefined` for a group Codebook does not know.
   * - `reported: false` when no such model arrived: the command changed no group, because the group it reached was locked already (a learner's lock, an earlier window's leftover), or unlocked already.
   * @example const lockReport = await this.changeActiveEditorGroupLock('workbench.action.lockEditorGroup') // => { reported: true, identity: applicationGroupIdentity } when the lock reached the new Application group
   */
  async changeActiveEditorGroupLock(
    command:
      'workbench.action.lockEditorGroup' | 'workbench.action.unlockEditorGroup',
    skipsChangedModels = false,
  ): Promise<{ reported: boolean; identity: symbol | undefined }> {
    let report: { reported: boolean; identity: symbol | undefined } = {
      reported: false,
      identity: undefined,
    }
    // The tab model at the last group change, and after the tabs the editor reported alone since.
    let shapeAtGroupChange = tabModelShapeText(vscode.window.tabGroups.all),
      shapeAfterTabs = shapeAtGroupChange
    const rebuildsAfterTabReport = this.host.isCursorHost()
    const tabListener = vscode.window.tabGroups.onDidChangeTabs(() => {
      shapeAfterTabs = tabModelShapeText(vscode.window.tabGroups.all)
    })
    const listener = vscode.window.tabGroups.onDidChangeTabGroups((event) => {
      const groups = vscode.window.tabGroups.all,
        shape = tabModelShapeText(groups)
      // In Cursor a model that shows only the tabs reported since is their rebuild, no change of its own.
      const isUnchangedModel =
        shape === shapeAtGroupChange ||
        (shape === shapeAfterTabs && !rebuildsAfterTabReport)
      shapeAtGroupChange = shape
      shapeAfterTabs = shape
      // Only the first whole tab model counts: a group activated afterwards comes alone, and names no lock; one that came with a change of a group or a tab is that change's.
      if (
        report.reported ||
        !listsEveryTabGroup(event, groups) ||
        (skipsChangedModels && !isUnchangedModel)
      )
        return
      report = {
        reported: true,
        identity: this.host.editorGroupIdentities.get(
          vscode.window.tabGroups.activeTabGroup,
        ),
      }
    })
    try {
      await this.host.executeEditorCommand(command)
    } finally {
      listener.dispose()
      tabListener.dispose()
    }
    return report
  }

  /**
   * Moves the lock of {@link reserveApplicationGroup} onto the new Application group when it reached another group; called right after {@link changeActiveEditorGroupLock}, which names the group the lock changed.
   * Cursor can activate the group that held the keyboard before the insertion (the first group, whose Application pane the reservation focused) again before the lock reaches the editor: the lock then locks that group (C57 round 1b: the learner's first group stayed locked through Close, the Application's group stood unlocked; Cycle 0046 row 644). Cursor can also activate it only after the lock reached the new group, and the tab model then names that group as the lock answers although its lock is the learner's own or none (row 650). So only the group whose lock {@link changeActiveEditorGroupLock} shows changed is unlocked again, and only while it holds a learner's tab (an earlier window's leftover keeps its own lock, row 591), whichever group the editor names as active by then ({@link unlockLearnerGroupTheLockChanged}, row 668); a lock the learner had set is never removed. Whenever the new group was not the one locked, it is focused, at column 1, and locked.
   * @param identity - The new Application group's identity ({@link newApplicationGroup}).
   * @param lockReport - What {@link changeActiveEditorGroupLock} answered for the reservation's lock.
   * @param assertCurrent - The preparation's lifetime and cancellation guard.
   * @param signal - The preparation's cancellation, by which {@link ReplayOpening.assertKeyboardMayMove} knows a chat's replay.
   * @returns `true` when the new group had to be focused, which took the keyboard; `false` when the lock reached it.
   * @throws When the new group is not the active one after its focus, and before the focus when a chat's replay needs the learner's press for it.
   * @example const lockTookKeyboard = await this.keepLockOnApplicationGroup(identity, lockReport, assertCurrent) // => false in VS Code
   */
  private async keepLockOnApplicationGroup(
    identity: symbol,
    lockReport: Awaited<
      ReturnType<ApplicationEditorGroup['changeActiveEditorGroupLock']>
    >,
    assertCurrent: () => void,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    // The lock's own tab model names the new group: the lock reached it, whatever the editor names afterwards (row 650).
    if (lockReport.reported && lockReport.identity === identity) return false
    // Only the learner's group the lock is shown to have changed gets its lock taken off again (row 644), whichever group is active by then (row 668); a lock the learner had set, or one the editor reports no change of, stays.
    if (lockReport.reported && lockReport.identity !== undefined)
      await this.unlockLearnerGroupTheLockChanged(
        lockReport.identity,
        assertCurrent,
      )
    this.host.assertKeyboardMayMove(signal)
    await this.host.executeEditorCommand(
      'workbench.action.focusFirstEditorGroup',
    )
    assertCurrent()
    if (
      this.host.editorGroupIdentities.get(
        vscode.window.tabGroups.activeTabGroup,
      ) !== identity
    )
      throw new Error(
        'Native focus changed before the new Application group could be locked.',
      )
    await this.host.executeEditorCommand('workbench.action.lockEditorGroup')
    assertCurrent()
    return true
  }

  /**
   * Takes the reservation's lock off the learner's group it reached instead of the new Application group, whichever group the editor names as active by then; called by {@link keepLockOnApplicationGroup} once {@link changeActiveEditorGroupLock} has shown which group the lock changed.
   * `workbench.action.unlockEditorGroup` takes no argument and unlocks the group the editor names as active (VS Code 1.140.0 `workbench.desktop.main.js` 987:13191, Cursor 3.23.12 11684:15730, through the same helper as the lock), so a group that is no longer the active one, because the learner or the editor activated another group after the lock answered, is focused first by its column's numbered command; the unlock then runs only while that group is the active one. The caller focuses and locks the new group right after (row 668).
   * @param changed - The identity of the group the lock changed.
   * @param assertCurrent - The preparation's lifetime and cancellation guard.
   * @param includesEmptyGroup - Whether a group without any tab is unlocked too; {@link OutputTerminalColumn.unlockTrackedForeignLock} asks for it, whose lock reports skip every tab model that came with another change.
   * @returns Once the group's lock is off, or once nothing was unlocked: for a group that is gone, holds no learner's tab (an earlier window's leftover keeps its own lock, row 591), has no numbered focus command, or is not the active one after its focus.
   * @example await this.unlockLearnerGroupTheLockChanged(lockReport.identity, assertCurrent) // the actions.ts group, at column 2, unlocked although auth.ts's group was the active one
   */
  async unlockLearnerGroupTheLockChanged(
    changed: symbol,
    assertCurrent: () => void,
    includesEmptyGroup = false,
  ): Promise<void> {
    const group = vscode.window.tabGroups.all.find(
      (candidate) => this.host.editorGroupIdentities.get(candidate) === changed,
    )
    if (!group || !this.takesBackLockOf(group, includesEmptyGroup)) return
    const isActive = (): boolean =>
      this.host.editorGroupIdentities.get(
        vscode.window.tabGroups.activeTabGroup,
      ) === changed
    // Another group is the active one: focus the changed group by its column before the unlock acts on the active group.
    if (!isActive()) {
      const focusCommand = focusEditorGroupCommand(group.viewColumn)
      if (!focusCommand) return
      await this.host.executeEditorCommand(focusCommand)
      assertCurrent()
      if (!isActive()) return
    }
    await this.host.executeEditorCommand('workbench.action.unlockEditorGroup')
  }

  /** Says whether {@link unlockLearnerGroupTheLockChanged} unlocks `group`: one with a learner's tab, and one without any tab where the caller asks for it. */
  private takesBackLockOf(
    group: vscode.TabGroup,
    includesEmptyGroup: boolean,
  ): boolean {
    return group.tabs.length === 0
      ? includesEmptyGroup
      : this.host.learnersTabKeysOf(group).length > 0
  }

  /**
   * Validates original-group survival and current native input for {@link reserveApplicationGroup} immediately before locking its new group.
   * @param group - The newly observed empty allocation.
   * @param originals - The pre-insertion identity/column snapshot.
   * @param hasClosedFirstOriginal - Whether the editor closed the empty first group the insertion went above ({@link hasClosedFirstOriginalGroup}); that group is not expected to survive.
   * @throws When original groups or native focus changed.
   * @example this.assertApplicationLockTarget(group, originals, false)
   */
  /** Verifies that every pre-insertion group survived at its expected shifted column (including auxiliary chat parts). */
  assertOriginalGroupsSurvived(
    originals: Parameters<ApplicationEditorGroup['newApplicationGroup']>[0],
    hasClosedFirstOriginal: boolean,
  ): void {
    // Every previous group must survive at its shifted column, including auxiliary chat parts; when the editor closed the empty first group the insertion went beside, the others stand at their own columns again.
    const survivors = hasClosedFirstOriginal
      ? originals.filter(
          (original) => original.column !== vscode.ViewColumn.One,
        )
      : originals
    const columnShift = hasClosedFirstOriginal ? 0 : 1
    if (
      !survivors.every((original) =>
        vscode.window.tabGroups.all.some(
          (candidate) =>
            this.host.editorGroupIdentities.get(candidate) ===
              original.identity &&
            candidate.viewColumn === original.column + columnShift,
        ),
      )
    )
      throw new Error(
        'Original editor groups changed while preparing the Application.',
      )
  }

  private assertApplicationLockTarget(
    group: vscode.TabGroup,
    originals: Parameters<ApplicationEditorGroup['newApplicationGroup']>[0],
    hasClosedFirstOriginal: boolean,
  ): void {
    this.assertOriginalGroupsSurvived(originals, hasClosedFirstOriginal)
    if (
      vscode.window.tabGroups.activeTabGroup !== group ||
      !vscode.window.state.focused
    )
      throw new Error(
        'Native focus changed before the new Application group could be locked.',
      )
  }

  /**
   * Finds a known empty group for preparation cleanup and retirement without treating two missing identities as ownership.
   * @param identity - An already observed group identity, or undefined before allocation.
   * @returns Its current empty group, if any.
   * @example const empty = this.emptyNativeGroup(allocated)
   */
  emptyNativeGroup(identity: symbol | undefined): vscode.TabGroup | undefined {
    if (identity === undefined) return undefined
    return vscode.window.tabGroups.all.find(
      (group) =>
        this.host.editorGroupIdentities.get(group) === identity &&
        !group.tabs.length,
    )
  }

  /**
   * Gives the main editor's columns their widths after Codebook added or closed one ({@link columnsAfterChange}); called by {@link reserveApplicationGroup}, {@link OutputTerminalColumn.adoptOutputTerminalGroupForApplication}, {@link completeApplicationPreparation}, {@link OutputTerminalColumn.placeOutputColumn} and {@link StudyWorkspace.closeRunPreviewColumn}, each inside the layout queue and with the main editor measured.
   * An editor that refuses the widths keeps its own: they are no reason to end a run or a replay.
   * @param before - The grid measured right before the change.
   * @param after - The grid the editor made of it.
   * @param assertPlaced - Refuses when the entry or the placement changed, after the layout command and after its read.
   * @param unconfirmed - A grid Codebook made without confirming it as the reader's layout; it counts while none is confirmed.
   * @returns The layout the editor answers then; `after` when its widths stay.
   * @throws What `assertPlaced` throws.
   * @example layout = await this.shareColumnsAfterChange(grid.layout, layout, assertPlaced) // 227 | 1073 becomes 650 | 650
   */
  async shareColumnsAfterChange(
    before: unknown,
    after: unknown,
    assertPlaced: () => void,
    unconfirmed?: unknown,
  ): Promise<unknown> {
    const shared = columnsAfterChange({
      confirmed: this.host.confirmedColumns ?? unconfirmed,
      before,
      after,
    })
    if (!shared) return after
    // A column that closed since the grid was read is not made again: the editor fills a layout with empty groups.
    if (shared.groups.length <= vscode.window.tabGroups.all.length)
      await this.host
        .executeEditorCommand('vscode.setEditorLayout', shared)
        .then(undefined, () => undefined)
    assertPlaced()
    const read = await this.host.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    assertPlaced()
    return read
  }

  /**
   * Checks panel/group retention for {@link prepareApplicationGroup}; each caller decides whether a pending allocation is admissible at its layout boundary.
   * @param owned - The current App owner read synchronously by the caller, without an intervening await.
   * @returns The retained panel, or undefined when explicit preparation must finish its placement.
   * @throws For an unacknowledged manual move or a replaced allocated group.
   * @example const retained = this.preparedApplicationPanel(owned)
   */
  private preparedApplicationPanel(
    owned: NonNullable<StudyWorkspace['applicationGroup']>,
  ): vscode.WebviewPanel | undefined {
    const panel = this.host.app
    if (!panel) return undefined
    const retained = vscode.window.tabGroups.all.find(
      (group) => this.host.editorGroupIdentities.get(group) === owned.identity,
    )
    const isInOwnedGroup = retained?.viewColumn === panel.viewColumn
    // Parked panes need a fresh allocation unless an explicit entry retained a later manual layout.
    if (owned.parked) {
      // An unacknowledged learner move cannot become a fresh background allocation; explicit Open reconciles it first.
      if (!owned.manual && !isInOwnedGroup)
        throw new Error(
          'The Application group changed. Open Study explicitly to retain its manual placement.',
        )
      return owned.manual && isInOwnedGroup ? panel : undefined
    }
    // A manual move is never repaired by background capture; explicit recovery owns that choice.
    if (!isInOwnedGroup)
      throw new Error(
        'The Application group changed. Use Codebook: Open Study Workspace, Focus Application or Restore layout explicitly.',
      )
    return panel
  }

  /**
   * Finds the single native App tab for {@link prepareApplicationGroup} and {@link assertApplicationReveal}, which must refuse duplicate renderers.
   * @returns The sole matching tab, or undefined when no App or multiple App tabs exist.
   * @example const tab = this.uniqueApplicationTab()
   */
  uniqueApplicationTab(): vscode.Tab | undefined {
    const tabs = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) =>
        this.host.isCodebookPaneInput(tab.input, 'codebook.scopedBrowser'),
      )
    return tabs.length === 1 ? tabs[0] : undefined
  }

  /**
   * Resolves the current allocated renderer's group for {@link assertApplicationReveal}; borrowed parked groups cannot authorize background placement.
   * @param panel - The actual renderer supplied by its current live or replay lease.
   * @returns Its unchanged allocated group, or undefined after replacement, parking or a manual move.
   * @example const group = this.allocatedGroupForApplication(panel)
   */
  private allocatedGroupForApplication(
    panel: vscode.WebviewPanel,
  ): vscode.TabGroup | undefined {
    const owned = this.host.applicationGroup
    if (this.host.app !== panel || !owned || owned.parked) return undefined
    const group = vscode.window.tabGroups.all.find(
      (candidate) => candidate.viewColumn === panel.viewColumn,
    )
    // Preserve the first-column admission: another same-column group cannot rescue a mismatched native receipt.
    return group &&
      this.host.editorGroupIdentities.get(group) === owned.identity
      ? group
      : undefined
  }

  /**
   * Prevents background native reveals over a later tab or moved group; current live/replay leases call this after their keyboard answer.
   * @param panel - The exact current renderer, including an admitted panel replacement.
   * @throws Before a foreign tab, closed owner or manually moved App could be covered.
   * @example this.assertApplicationReveal(panel)
   */
  assertApplicationReveal(panel: vscode.WebviewPanel): void {
    const group = this.allocatedGroupForApplication(panel)
    // Native tabs expose a view type, not a panel handle; only one current native tab can identify this renderer.
    const applicationTab = this.uniqueApplicationTab()
    if (
      !group ||
      !applicationTab ||
      !group.tabs.includes(applicationTab) ||
      // A hidden sole owned tab covers no native input; any other selected or ambiguous tab remains protected.
      (group.activeTab !== applicationTab &&
        (group.activeTab !== undefined || group.tabs.length !== 1))
    )
      throw new Error(
        'Application ownership changed. Use Codebook: Focus Application or Restore layout explicitly.',
      )
  }

  /**
   * Says whether a group is the main editor's only group, which no close removes; asked by {@link StudyWorkspace.retireEmptyOwnedGroup} before it closes an owned group.
   * The editor keeps a part's last group (VS Code's `removeGroup`), and Cursor 3.30.8 accepts the close of its main editor's only group with no group event and no change, so the retirement used to wait 5 s and refuse (Cycle 0133 D12 Step 0, run 3). The main editor's groups come first, at column 1 on ({@link MeasurementBorrow.holdsOnlyChatsBeyond}); beside another part a layout read answers for the part that has the keyboard, so the group is the only one when the editor lists no other group, or when the read counts one group and the other group is another part's ({@link MeasurementBorrow.isSoleMainGroupBesideOtherPart}: Cursor's Agent chat, or VS Code's floating window of the learner's text tabs). Beside more groups (VS Code's floating window of two or more groups, Cycle 0162 N9) the read's one group is the main editor's only while the editor names this group with no text editor active and no other group is a chat's ({@link MeasurementBorrow.namesMainEditorBesideEditorParts}); without that proof the close is asked for as before, which removes a group that is not its part's last.
   * @param group - The owned group about to be retired.
   * @param rereads - How many more layout reads a change of the listed groups during a read may start (one by default): the count answers for the grid the read began on.
   * @returns `true` when no close can remove the group; `false` when it is not the first group listed at column 1 (a floating window's group may be), the main editor has other groups, or nothing proves which part a read beside three or more groups would count; `'inconclusive'` when the groups (and beside three or more groups, the keyboard) changed during the read and again during the read once more, the group is gone after a change, or the read once more beside three or more groups finds the editor no longer naming this group, so no answer may authorize a close.
   * @example await this.isOnlyMainEditorGroup(group) // => true for the empty Application group Close All Editors left beside Cursor's Agent part, or View: Close All Editor Groups left beside VS Code's floating window of notes.ts
   */
  async isOnlyMainEditorGroup(
    group: vscode.TabGroup,
    rereads = 1,
  ): Promise<boolean | 'inconclusive'> {
    const groups = vscode.window.tabGroups.all
    // The main editor's first group: a floating window's groups count their columns from 1 too.
    if (
      groups.find(
        (candidate) => candidate.viewColumn === vscode.ViewColumn.One,
      ) !== group
    )
      return false
    const groupCount = groups.length
    if (groupCount === 1) return true
    // With a third group the read's count of one proves the main editor's grid only while the editor names this group beside parts of editors; asked before the read too, so that no read runs whose answer could prove nothing. The read once more after a change that has lost that proof (the keyboard went into a floating window and stayed) proves nothing either way, so it authorizes no close (Cycle 0162 ship review pass 3).
    if (groupCount > 2 && !this.host.namesMainEditorBesideEditorParts())
      return rereads === 0 ? 'inconclusive' : false
    const identity = this.host.editorGroupIdentities.get(group)
    const watch = this.watchEditorDuringRead(groupCount > 2)
    let layout: unknown
    try {
      layout = await this.host.executeEditorCommand<unknown>(
        'vscode.getEditorLayout',
      )
    } finally {
      watch.dispose()
    }
    // A layout the editor did not answer proves nothing.
    const layoutGroupCount = editorLayoutGroupCount(layout)
    if (layoutGroupCount === undefined) return false
    // A change while the layout was read makes its count one of the earlier editor: read once more for the group as the editor lists it now (Cursor gives a surviving group a new object when another group closes), then give up (Cycle 0162 review round and ship review).
    if (watch.changed()) {
      const current = vscode.window.tabGroups.all.find(
        (candidate) =>
          identity !== undefined &&
          this.host.editorGroupIdentities.get(candidate) === identity,
      )
      // Changed again during the read once more, or the group is gone: the count proves nothing either way, so it authorizes no close (Cycle 0162 ship review pass 2).
      if (rereads === 0 || current === undefined) return 'inconclusive'
      return this.host.isOnlyMainEditorGroup(current, rereads - 1)
    }
    return this.host.isSoleMainGroupBesideOtherPart(layoutGroupCount)
  }

  /**
   * Watches what a layout read's count depends on, from just before the read until its answer: the listed groups, and with `withFocus` every change of the named group or of the active text editor, also a round trip that is back before the answer comes; asked by {@link isOnlyMainEditorGroup}.
   * @param withFocus - Also watch the keyboard: beside three or more groups the count proves the main editor's grid only through the group the editor names ({@link MeasurementBorrow.namesMainEditorBesideEditorParts}).
   * @returns `changed`, which says `true` once a group was added, removed or moved or, with `withFocus`, once a group event or a change of the active text editor came during the read; and `dispose`, which ends the watch when the read answered.
   * @example const watch = this.watchEditorDuringRead(true); try { await read() } finally { watch.dispose() } if (watch.changed()) …
   */
  private watchEditorDuringRead(withFocus: boolean): {
    changed: () => boolean
    dispose: () => void
  } {
    const groupsAtRead = vscode.window.tabGroups.all.map((group) => ({
      group,
      column: group.viewColumn,
    }))
    let focusMoved = false
    const markFocusMoved = (): void => {
      focusMoved = true
    }
    // Beside two groups the read of one is the main editor's whichever part answered, so only the groups are watched there.
    const subscriptions = withFocus
      ? [
          vscode.window.tabGroups.onDidChangeTabGroups(markFocusMoved),
          vscode.window.onDidChangeActiveTextEditor(markFocusMoved),
        ]
      : []
    return {
      changed: (): boolean =>
        focusMoved ||
        !this.host.sameEditorGroups(groupsAtRead, vscode.window.tabGroups.all),
      dispose: (): void => {
        for (const subscription of subscriptions) subscription.dispose()
      },
    }
  }

  /**
   * Drains the accepted close for {@link StudyWorkspace.retireEmptyOwnedGroup} and {@link StudyWorkspace.retireSourceDerivedGroup} while each caller retains its own removal receipt and input guard.
   * @param group - The current group whose ownership and contents the caller has just validated.
   * @param identity - That group's existing identity; disappearance, not a command reply alone, completes retirement.
   * @param reason - Existing caller-specific refusal and pending-operation descriptions.
   * @throws When the native close is refused or its removal is not published within the existing presentation bound.
   * @example await this.closeKnownNativeGroup(group, identity, reason)
   */
  async closeKnownNativeGroup(
    group: vscode.TabGroup,
    identity: symbol,
    reason: { refusal: string; pending: string },
  ): Promise<void> {
    if (!(await vscode.window.tabGroups.close(group, true)))
      throw new Error(reason.refusal)
    await waitUntil(
      () =>
        !vscode.window.tabGroups.all.some(
          (candidate) =>
            this.host.editorGroupIdentities.get(candidate) === identity,
        ),
      reason.pending,
      PRESENTATION_READY_TIMEOUT_MS,
    )
  }

  /** Returns the active non-parked Application group when its live Application webview still sits in that native group; otherwise `undefined`. */
  liveOwnedApplicationGroup():
    NonNullable<StudyWorkspace['applicationGroup']> | undefined {
    const owned = this.host.applicationGroup
    if (!owned || owned.parked || !this.host.app) return undefined
    return this.isPanelInOwnedGroup(this.host.app, owned.identity)
      ? owned
      : undefined
  }

  /** Checks whether `panel` still sits in the native tab group matching `identity`; used by {@link liveOwnedApplicationGroup}. */
  isPanelInOwnedGroup(panel: vscode.WebviewPanel, identity: symbol): boolean {
    const appGroup = this.host.findTabGroupByIdentity(identity)
    return appGroup !== undefined && appGroup.viewColumn === panel.viewColumn
  }

  /** Returns the active owned Application group under prepared Application layout when an open Application webview still sits in its own native group; otherwise `undefined`. */
  reusableOwnedApplicationGroup():
    NonNullable<StudyWorkspace['applicationGroup']> | undefined {
    return this.host.usesPreparedApplicationLayout()
      ? this.liveOwnedApplicationGroup()
      : undefined
  }
}
