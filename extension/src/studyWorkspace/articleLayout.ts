import * as vscode from 'vscode'

import {
  HORIZONTAL_EDITOR_ORIENTATION,
  LEARNER_SELECTION_KINDS,
  REPOSITORY_MIN_EDITOR_GROUP_COUNT,
} from '../constants'
import type { RepositorySelection } from '../learnerSchemas'
import type {
  RepositoryFocusTarget,
  RepositoryKeyboardReturn,
  RepositoryLayoutFocus,
} from '../repositoryReader'
import type { StudyWorkspace } from '../studyWorkspace'
import { editorInputState } from '../utils/editorInputState'
import { isProportionalEditorLayout } from '../utils/isProportionalEditorLayout'
import { textEditorFocusState } from '../utils/textEditorFocusState'

import type { ArticleLayoutHost } from './articleLayoutHost'
import type { ChatKeyboardReturnCause } from './support'

/**
 * Arranges the editor for a Wiki article and checks the way back to it: it splits the main editor for a first Wiki, keeps the article's layout when evidence opens the Study workspace, and tells whether that layout can come back.
 *
 * The Wiki reader reaches it through {@link StudyWorkspace.arrangeRepository}; {@link StudyWorkspace.restoreRepositoryLayout} carries out the return with its answers.
 *
 * @example
 * private readonly articleLayout = new ArticleLayout(createArticleLayoutHost(this))
 */
export class ArticleLayout {
  constructor(private readonly host: ArticleLayoutHost) {}

  /**
   * Arranges the Wiki's layout for {@link RepositoryReader.open} ({@link arrangeRepositoryLayout}) and answers how to give back the keyboard its measurement may borrow, captured before any effect.
   * A cold arrangement refused for another cause than a learner's change gives that keyboard back itself before it throws, since the reader gets no return to ask then: beside Cursor's chat part the measurement left the keyboard in the learner's file of the first group (C58 c58-cu-2c, row 660); a newer choice of the learner keeps its keyboard ({@link arrangeRepositoryLayout}).
   * @param signal - Cancellation of the Wiki entry.
   * @param returnSelection - The article of an actual Return, whose saved native arrangement is restored.
   * @param focus - The reader's focus receipts for the layout work.
   * @returns The keyboard return the reader asks after an agent's Wiki is shown (codebook_open_book, row 620).
   * @throws What the arrangement refused with, once the borrowed keyboard is given back.
   * @example const keyboardReturn = await workspace.arrangeRepository(signal) // await keyboardReturn() => true
   */
  async arrangeRepository(
    signal: AbortSignal,
    returnSelection?: RepositorySelection,
    focus?: RepositoryLayoutFocus,
  ): Promise<RepositoryKeyboardReturn | undefined> {
    const keyboardReturn = this.captureRepositoryKeyboardReturn()
    await this.arrangeRepositoryLayout(
      signal,
      returnSelection,
      focus,
      keyboardReturn,
    )
    return keyboardReturn
  }

  /**
   * Captures, before a Wiki arrangement's first effect, how to give back the keyboard its measurement may borrow ({@link StudyWorkspace.readMainEditorGrid} focuses the first group beside another editor part, Cursor's chat); {@link arrangeRepository} answers it to {@link RepositoryReader.open}, which asks it once an agent's Wiki is shown (codebook_open_book, row 620).
   * @returns The return: `true` when no measurement borrowed the keyboard, when the measurement gave every keyboard it borrowed back itself to the Study pane or the text editor that had it ({@link StudyWorkspace.mainEditorFocusReturns}; the Wiki created in front of that editor afterwards hides it, and the reader's covered-editor settle decides then, row 719), when that pane or editor has the keyboard again, or when the foreign tab that had it (Cursor's chat tab) got it back ({@link StudyWorkspace.retainForeignTabFocus}); `false` when it stays where the measurement left it.
   * Its argument names why a chat gets its keyboard back, for its sentence ({@link CHAT_KEYBOARD_RETURNED_MESSAGES}): {@link arrangeRepositoryLayout} passes `'refusedArrangement'` for a refused layout (Cycle 0046 row 736); left out, the return's own rule tells the arrangement's sentence after the measurement's borrow.
   * @example const keyboardReturn = this.captureRepositoryKeyboardReturn() // await keyboardReturn() => true after composer.focusComposer
   */
  private captureRepositoryKeyboardReturn(): (
    toldCause?: ChatKeyboardReturnCause,
  ) => Promise<boolean> {
    const borrowsBefore = this.host.mainEditorFocusBorrows,
      returnsBefore = this.host.mainEditorFocusReturns,
      giveBack = this.host.retainForeignTabFocus(undefined),
      isPlaceFocusedAgain = this.retainEditorKeyboardPlace()
    return async (toldCause?: ChatKeyboardReturnCause): Promise<boolean> => {
      if (this.host.mainEditorFocusBorrows === borrowsBefore) return true
      // The measurement gave each borrowed keyboard back itself, before the Wiki was created in front of the editor that got it (row 719).
      if (
        this.host.mainEditorFocusBorrows - borrowsBefore ===
        this.host.mainEditorFocusReturns - returnsBefore
      )
        return true
      // Without a foreign tab the learner had a Study pane or a text editor, which the measurement focuses again only in the main editor.
      return giveBack
        ? giveBack(false, undefined, toldCause).catch(() => false)
        : isPlaceFocusedAgain()
    }
  }

  /**
   * Remembers the Study pane or the text editor that has the keyboard now, for {@link captureRepositoryKeyboardReturn}'s return to ask later whether the measurement of {@link StudyWorkspace.readMainEditorGrid} gave it its focus back (it does so only for a place of the main editor).
   * @returns The question: `true` while that pane is the active editor again, or while the active text editor shows the same document, selections and column as before; `false` otherwise, and when neither had the keyboard.
   * @example const isPlaceFocusedAgain = this.retainEditorKeyboardPlace() // isPlaceFocusedAgain() => true once the measurement restored the learner's file in column 2
   */
  private retainEditorKeyboardPlace(): () => boolean {
    const paneBefore = [this.host.app, this.host.contextPanel].find(
        (panel) => panel?.active,
      ),
      editorBefore = vscode.window.activeTextEditor,
      editorStateBefore = textEditorFocusState(editorBefore)
    return (): boolean =>
      Boolean(paneBefore?.active) ||
      (editorBefore !== undefined &&
        textEditorFocusState(vscode.window.activeTextEditor) ===
          editorStateBefore)
  }

  /**
   * Restores the actual article's native layout on Return; ordinary {@link RepositoryReader.open} keeps the existing owned-entry policy. A cold layout refused while the reader's focus receipt still holds (no learner's change caused the refusal) gives back the keyboard its measurement borrowed before it throws (row 660), and a chat is told that nothing was arranged (row 736).
   * @param signal - Cancellation of the Wiki entry.
   * @param returnSelection - The article of an actual Return, whose saved native arrangement is restored.
   * @param focus - The reader's focus receipts for the layout work.
   * @param keyboardReturn - The return {@link arrangeRepository} captured before any effect ({@link captureRepositoryKeyboardReturn}).
   * @throws What the layout refused with, once a borrowed keyboard is given back.
   * @example await this.arrangeRepositoryLayout(signal, selection)
   */
  private async arrangeRepositoryLayout(
    signal: AbortSignal,
    returnSelection?: RepositorySelection,
    focus?: RepositoryLayoutFocus,
    keyboardReturn?: ReturnType<
      ArticleLayout['captureRepositoryKeyboardReturn']
    >,
  ): Promise<void> {
    this.host.assertPresentationIdle()
    if (returnSelection && this.host.repositoryLayoutOrigin) {
      await this.host.restoreRepositoryLayout(returnSelection, signal, focus)
      return
    }
    // A cold Wiki has no owned Study receipt yet, but its column Two must be a real main-grid leaf.
    if (!this.host.opened && !this.host.layoutReceipt) {
      await this.host.initialize()
      signal.throwIfAborted()
      this.host.installReaders()
      await this.host.withLayout(signal, async (_lifetime, assertCurrent) => {
        focus?.begin()
        let retainedFocus = focus?.retainCurrentFocus?.()
        const assertColdCurrent = (): void => {
          assertCurrent()
          retainedFocus?.assertRetained()
        }
        try {
          await this.arrangeColdRepositoryGrid(
            signal,
            focus,
            assertColdCurrent,
            (acquire) => {
              // Scope may deliberately borrow primary focus; only its existing verified handoff can replace this receipt.
              assertColdCurrent()
              retainedFocus?.dispose()
              retainedFocus = acquire
                ? focus?.retainCurrentFocus?.(acquire)
                : undefined
            },
            () => {
              retainedFocus ??= focus?.retainCurrentFocus?.()
            },
          )
        } catch (error) {
          // A refusal no learner's change caused gives back the keyboard the measurement borrowed; a learner's newer focus keeps it (row 660), and so does a newer entry or a Close that ended this one (Cycle 0046 CR4-4).
          if (
            keyboardReturn &&
            !this.host.hasLearnerChange(retainedFocus) &&
            this.host.isLayoutEntryCurrent(assertCurrent)
          )
            await keyboardReturn('refusedArrangement').catch(() => false)
          throw error
        }
      })
      return
    }
    await this.host.arrange(signal, 'repository', true, focus)
  }

  /**
   * Measures the main editor for a cold Wiki and splits it into the Wiki's two columns where it has fewer; the body of {@link arrangeRepositoryLayout}'s cold path, inside its layout queue.
   * `vscode.setEditorLayout` acts on the active part (VS Code 1.149.0 `EditorParts.applyLayout`), so a keyboard the measurement borrowed from a text editor of VS Code's floating window stays in the main editor's first group while the split runs, and goes back to that editor afterwards, also when the split is refused (Cycle 0161 P7).
   * @param signal - Cancellation of the Wiki entry.
   * @param focus - The reader's focus receipts, for the citation a measurement may acquire.
   * @param assertColdCurrent - The queue's check together with the reader's current focus receipt.
   * @param beforeScopeFocus - Hands the reader a measurement's announced focus target ({@link StudyWorkspace.readMainEditorGrid}).
   * @param retainFocusAfterMeasurement - Takes a receipt once the measurement ended, where none was handed over.
   * @throws When the grid changed, or the editor could not reserve the Wiki's columns.
   * @example await this.arrangeColdRepositoryGrid(signal, focus, assertColdCurrent, beforeScopeFocus, retainFocusAfterMeasurement)
   */
  private async arrangeColdRepositoryGrid(
    signal: AbortSignal,
    focus: RepositoryLayoutFocus | undefined,
    assertColdCurrent: () => void,
    beforeScopeFocus: (acquire?: RepositoryFocusTarget) => void,
    retainFocusAfterMeasurement: () => void,
  ): Promise<void> {
    const grid = await this.host.readMainEditorGrid(
      signal,
      assertColdCurrent,
      focus?.acquireSourceFocus,
      beforeScopeFocus,
      true,
    )
    let mainGroupCount = grid.groups.length
    try {
      grid.assertUnchanged()
      retainFocusAfterMeasurement()
      assertColdCurrent()
      if (mainGroupCount < REPOSITORY_MIN_EDITOR_GROUP_COUNT)
        await this.reserveRepositoryColumns(grid, assertColdCurrent, () => {
          mainGroupCount = REPOSITORY_MIN_EDITOR_GROUP_COUNT
        })
    } catch (error) {
      // A refusal gives the kept keyboard back too, unless the entry went stale or the learner moved, which the queue's check names; the refusal itself is what the learner is told.
      await Promise.resolve()
        .then(() => {
          assertColdCurrent()
          return grid.returnKeyboardBeyondMain(mainGroupCount)
        })
        .catch(() => undefined)
      throw error
    }
    await grid.returnKeyboardBeyondMain(mainGroupCount)
  }

  /**
   * Splits the main editor into the Wiki's columns by one layout command and checks that the editor took it as given and left every other part as it was; the layout step of {@link arrangeColdRepositoryGrid}.
   * @param grid - The main editor as {@link StudyWorkspace.readMainEditorGrid} measured it.
   * @param assertColdCurrent - The queue's check together with the reader's current focus receipt.
   * @param noteLayoutApplied - Called once the editor answered the layout command, so a refusal after it gives the keyboard back with the main editor's new count of columns.
   * @throws When the grid changed, or the editor could not reserve the Wiki's columns.
   * @example await this.reserveRepositoryColumns(grid, assertColdCurrent, () => {})
   */
  private async reserveRepositoryColumns(
    grid: Awaited<ReturnType<StudyWorkspace['readMainEditorGrid']>>,
    assertColdCurrent: () => void,
    noteLayoutApplied: () => void,
  ): Promise<void> {
    const layout = {
      orientation: HORIZONTAL_EDITOR_ORIENTATION,
      groups: Array.from({ length: REPOSITORY_MIN_EDITOR_GROUP_COUNT }, () => ({
        size: 1,
      })),
    }
    grid.assertUnchanged()
    await this.host.executeEditorCommand('vscode.setEditorLayout', layout)
    noteLayoutApplied()
    assertColdCurrent()
    grid.assertFocused()
    const actual = await this.host.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    assertColdCurrent()
    grid.assertFocused()
    if (
      !isProportionalEditorLayout(layout, actual) ||
      !grid.preservesOtherParts(REPOSITORY_MIN_EDITOR_GROUP_COUNT)
    )
      throw new Error(
        'The editor could not reserve separate Wiki/source panes; existing tabs were preserved.',
      )
  }

  /**
   * Finds a safe original-group destination before {@link StudyWorkspace.parkApplicationForRepository} issues any native move.
   * @param saved - Original article groups retained before Study entry.
   * @param groups - Current main groups from the caller's guarded layout read.
   * @returns The current owner and destination, or undefined when manual/adopted topology must remain untouched.
   * @example const plan = this.applicationParkingPlan(saved, grid.groups)
   */
  applicationParkingPlan(
    saved: NonNullable<StudyWorkspace['repositoryLayoutOrigin']>,
    groups: readonly vscode.TabGroup[],
  ) {
    const owned = this.host.applicationGroup,
      panel = this.host.app
    if (!owned || !panel) return undefined
    const allocationIdentity = this.applicationAllocationToPark(
      owned,
      panel,
      groups,
      saved.groups.length,
    )
    if (!allocationIdentity) return undefined
    const originals = this.originalArticleGroups(
      saved,
      groups,
      vscode.ViewColumn.One,
      true,
    )
    if (!originals) return undefined
    const activeColumn =
        vscode.window.activeTextEditor?.viewColumn ??
        vscode.window.tabGroups.activeTabGroup.viewColumn,
      destination = originals.find((group) =>
        owned.parked
          ? this.host.editorGroupIdentities.get(group) === owned.identity &&
            group.viewColumn === panel.viewColumn
          : group.viewColumn !== activeColumn,
      )
    if (!destination) return undefined
    const destinationIdentity = this.host.editorGroupIdentities.get(destination)
    if (!destinationIdentity) return undefined
    return {
      owned,
      panel,
      allocationIdentity,
      destination,
      destinationIdentity,
    }
  }

  /**
   * Resolves the same original article groups before and after {@link StudyWorkspace.parkApplicationForRepository}'s one-group contraction.
   * @param saved - The original group identities and columns captured before Study entry.
   * @param groups - Current main groups before insertion is removed, or all native groups afterward.
   * @param columnShift - The one inserted App column before removal; zero after it drains.
   * @param requireUnique - Preparation rejects duplicate identity matches; final confirmation preserves its original first-match policy.
   * @returns Original groups in their saved order, or undefined when identity, cardinality or column validation fails.
   * @example const originals = this.originalArticleGroups(saved, groups, vscode.ViewColumn.One, true)
   */
  originalArticleGroups(
    saved: NonNullable<StudyWorkspace['repositoryLayoutOrigin']>,
    groups: readonly vscode.TabGroup[],
    columnShift: number,
    requireUnique: boolean,
  ): vscode.TabGroup[] | undefined {
    const originals: vscode.TabGroup[] = []
    // Each original keeps its own identity and expected shifted column; no nearby substitute is adopted.
    for (const original of saved.groups) {
      const identity = this.host.editorGroupIdentities.get(original.group)
      if (!identity) return undefined
      const matches = groups.filter(
        (group) => this.host.editorGroupIdentities.get(group) === identity,
      )
      if (requireUnique && matches.length !== 1) return undefined
      const actual = matches[0]
      if (actual?.viewColumn !== original.column + columnShift) return undefined
      originals.push(actual)
    }
    return originals
  }

  /**
   * Admits only the owned live allocation or its empty pending retirement for {@link applicationParkingPlan}.
   * @param owned - The current App owner, captured synchronously by the caller.
   * @param panel - The current retained App, never a replacement renderer.
   * @param groups - The measured main groups including the added allocation.
   * @param originalCount - Main groups in the original article layout.
   * @returns The known allocation identity, or undefined when topology or its contents were adopted.
   * @example const identity = this.applicationAllocationToPark(owned, panel, groups, saved.groups.length)
   */
  private applicationAllocationToPark(
    owned: NonNullable<StudyWorkspace['applicationGroup']>,
    panel: vscode.WebviewPanel,
    groups: readonly vscode.TabGroup[],
    originalCount: number,
  ): symbol | undefined {
    const allocationIdentity = this.applicationAllocationIdentity(owned)
    if (!allocationIdentity) return undefined
    const allocated = groups.find(
      (group) =>
        this.host.editorGroupIdentities.get(group) === allocationIdentity,
    )
    // A partial Return may resume its known empty allocation; no adopted or manually moved group is contracted.
    if (
      !allocated ||
      allocated.viewColumn !== vscode.ViewColumn.One ||
      groups.length !== originalCount + 1
    )
      return undefined
    const validAllocation = owned.parked
      ? allocated.tabs.length === 0
      : this.isUnsharedApplicationGroup(allocated, panel)
    if (!validAllocation) return undefined
    return allocationIdentity
  }

  /**
   * Identifies pending allocated work for {@link StudyWorkspace.restoreRepositoryLayout} and {@link applicationAllocationToPark} without adopting a borrowed parking group.
   * @param owned - The caller's current App owner; absence supplies no allocation authority.
   * @returns The allocated or still-retiring group identity, otherwise undefined after parking completes.
   * @example const identity = this.applicationAllocationIdentity(this.host.applicationGroup)
   */
  applicationAllocationIdentity(
    owned: StudyWorkspace['applicationGroup'],
  ): symbol | undefined {
    if (!owned) return undefined
    return owned.parked ? owned.retiringIdentity : owned.identity
  }

  /**
   * Checks sole-App contents for {@link applicationAllocationToPark}; shared learner groups must never be contracted.
   * @param group - The already identified allocation in the measured main scope.
   * @param panel - App whose current native column must match that allocation.
   * @returns Whether this exact column contains just the Codebook App tab.
   * @example this.isUnsharedApplicationGroup(allocated, panel)
   */
  private isUnsharedApplicationGroup(
    group: vscode.TabGroup,
    panel: vscode.WebviewPanel,
  ): boolean {
    return (
      group.viewColumn === panel.viewColumn &&
      group.tabs.length === 1 &&
      this.host.isCodebookPaneInput(
        group.tabs[0]!.input,
        'codebook.scopedBrowser',
      )
    )
  }

  /**
   * Preserves native input through Return's issued shifts and reentry drains; {@link StudyWorkspace.parkApplicationForRepository} and {@link captureRepositoryLayout} release their own guarded boundary.
   * @param panel - The exact App whose own movement may retain its current keyboard input.
   * @param destinationIdentity - The only original group permitted to receive that panel during this Return.
   * @returns A sticky input guard and its listener cleanup; later learner input revokes every unissued effect.
   * @example const input = this.retainArticleReturnInput(panel, destinationIdentity); input.assertRetained(); input.dispose()
   */
  retainArticleReturnInput(
    panel: vscode.WebviewPanel,
    destinationIdentity: symbol,
  ) {
    const initialGroup = vscode.window.tabGroups.activeTabGroup,
      groupIdentity = this.host.editorGroupIdentities.get(initialGroup),
      tabInput = JSON.stringify(initialGroup.activeTab?.input),
      movingFocusedPanel = panel.active,
      editor = movingFocusedPanel ? undefined : vscode.window.activeTextEditor,
      inputState = editorInputState(editor)
    // Only this App's original-to-destination move may carry panel input through Return.
    const keepsPanelInput = (
      group: vscode.TabGroup,
      currentIdentity: symbol | undefined,
    ): boolean =>
      movingFocusedPanel &&
      panel.active &&
      this.host.app === panel &&
      (currentIdentity === groupIdentity ||
        currentIdentity === destinationIdentity) &&
      this.host.isCodebookPaneInput(
        group.activeTab?.input,
        'codebook.scopedBrowser',
      )
    let revoked = false
    const observe = (): void => {
      const group = vscode.window.tabGroups.activeTabGroup,
        currentIdentity = this.host.editorGroupIdentities.get(group),
        currentEditor =
          movingFocusedPanel && panel.active
            ? undefined
            : vscode.window.activeTextEditor
      // Logical identities admit only the issued shift; a different file, selection, tab or window permanently retires this Return.
      revoked ||=
        !vscode.window.state.focused ||
        (!keepsPanelInput(group, currentIdentity) &&
          (currentIdentity !== groupIdentity ||
            JSON.stringify(group.activeTab?.input) !== tabInput)) ||
        editorInputState(currentEditor) !== inputState
    }
    const subscriptions = [
      vscode.window.onDidChangeActiveTextEditor(observe),
      vscode.window.tabGroups.onDidChangeTabs(observe),
      vscode.window.tabGroups.onDidChangeTabGroups(observe),
      vscode.window.onDidChangeWindowState(observe),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        if (event.kind !== undefined && LEARNER_SELECTION_KINDS.has(event.kind))
          revoked = true
        observe()
      }),
    ]
    return {
      assertRetained(): void {
        observe()
        if (revoked)
          throw new Error(
            'Native input changed during article Return; the newer learner focus was preserved.',
          )
      },
      dispose(): void {
        for (const subscription of subscriptions) subscription.dispose()
      },
    }
  }

  /** Says whether the window's sizes, groups and panes still are the ones a receipt recorded. @example this.standsAtReceipt(pending, layout) */
  standsAtReceipt(
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
    layout: unknown,
  ): boolean {
    return (
      JSON.stringify(layout) === receipt.signature &&
      this.host.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all) &&
      this.host.sameStudyPanePositions(
        receipt.panes,
        receipt.sourceTargetColumn,
      )
    )
  }

  /** Names the layout the panes go back to: equal group counts do not make a native-only recording's grid a source-derived arrangement. @example const targetLayout = this.layoutToReturnTo(restored) */
  layoutToReturnTo(
    restored: NonNullable<StudyWorkspace['repositoryLayoutRestored']>,
  ): unknown {
    return !this.host.hasComposition() && !restored.before.context
      ? this.host.studyLayout()
      : restored.studyLayout
  }

  /** Lists the editor's groups with their columns, as a receipt records them. @example const groups = this.groupsWithColumns() */
  groupsWithColumns(): NonNullable<StudyWorkspace['layoutReceipt']>['groups'] {
    return vscode.window.tabGroups.all.map((group) => ({
      group,
      column: group.viewColumn,
    }))
  }

  /** Captures the article before {@link StudyWorkspace.open} acquires panes, reversing only unchanged placements caused by its prior Return. @example await this.captureRepositoryLayout(signal) */
  async captureRepositoryLayout(
    signal?: AbortSignal,
  ): Promise<StudyWorkspace['layoutReceipt']> {
    const releases: (() => void)[] = [],
      entryLifetime = this.host.lifetime,
      entryRequest = this.host.readerOpenNumber,
      liveViewport = this.host.viewport,
      replayViewport = this.host.replayViewport,
      leaseId = this.host.leaseId,
      needsPlacementHold = Boolean(
        this.host.repositoryLayoutRestored && !this.host.hasComposition(),
      )
    let input: ReturnType<ArticleLayout['retainArticleReturnInput']> | undefined
    const assertEntry = (): void => {
      this.host.assertLifetime(entryLifetime)
      signal?.throwIfAborted()
      input?.assertRetained()
      if (
        entryRequest !== this.host.readerOpenNumber ||
        liveViewport !== this.host.viewport ||
        replayViewport !== this.host.replayViewport ||
        leaseId !== this.host.leaseId
      )
        throw new Error(
          'The Application owner changed during evidence reentry.',
        )
    }
    try {
      if (needsPlacementHold) {
        const focusedIdentity = this.host.editorGroupIdentities.get(
          vscode.window.tabGroups.activeTabGroup,
        )
        if (this.host.app && focusedIdentity)
          input = this.retainArticleReturnInput(this.host.app, focusedIdentity)
        const placementSignal = signal ?? new AbortController().signal
        assertEntry()
        // Drain accepted paints outside layout; neither a closed owner nor newer input can acquire the queued mutation.
        for (const viewport of new Set([liveViewport, replayViewport])) {
          if (!viewport) continue
          releases.push(await viewport.holdPlacement(placementSignal))
          assertEntry()
        }
        assertEntry()
      }
      return await this.host.withLayout(
        signal,
        async (lifetime, assertQueuedCurrent) => {
          const assertCurrent = (): void => {
            assertQueuedCurrent()
            if (needsPlacementHold) assertEntry()
          }
          assertCurrent()
          // Initial input remains guarded through queueing; only this admitted owner may borrow focus for its scope measurement.
          input?.dispose()
          input = undefined
          return await this.host.takeUpStudyLayout(
            signal,
            lifetime,
            assertCurrent,
          )
        },
      )
    } finally {
      input?.dispose()
      for (const release of releases) release()
    }
  }

  /**
   * Checks the Study-layout prerequisite for {@link StudyWorkspace.restoreRepositoryLayout}; {@link StudyWorkspace.parkApplicationForRepository} keeps its own allocation and input checks.
   * @param saved - The original article origin this Return owns.
   * @param receipt - The current Study placement or accepted partial Return receipt.
   * @param grid - The freshly measured main scope, including its outside-part guard.
   * @returns Whether current layout evidence permits the existing parking transaction to validate its native owner.
   * @example this.hasApplicationParkingLayout(saved, receipt, grid)
   */
  private hasApplicationParkingLayout(
    saved: NonNullable<StudyWorkspace['repositoryLayoutOrigin']>,
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
    grid: Awaited<ReturnType<StudyWorkspace['readMainEditorGrid']>>,
  ): boolean {
    return (
      this.isStudyLayoutUnchanged(saved, receipt, {
        layout: grid.layout,
        groups: vscode.window.tabGroups.all,
      }) &&
      (this.host.sameStudyPanePositions(
        receipt.panes,
        receipt.sourceTargetColumn,
      ) ||
        Boolean(
          this.host.applicationGroup?.parked &&
          this.host.applicationGroup.retiringIdentity,
        )) &&
      saved.preservesOtherParts(grid.groups.length)
    )
  }

  /**
   * Parks the selected App for an actual Return when the unchanged Study receipt and every preserved outside part authorize it, then measures the main editor again; one step of {@link StudyWorkspace.restoreRepositoryLayout}'s queued Return.
   * @param saved - The original article origin this Return owns.
   * @param receipt - The current Study placement or accepted partial Return receipt.
   * @param grid - The main scope measured at the start of the queued Return.
   * @param signal - Cancellation of this Return.
   * @param assertCurrent - The queued Return's lifetime, selection and lease guard.
   * @param retainInput - Keeps an accepted move's native-input guard alive until the Return ends ({@link StudyWorkspace.parkApplicationForRepository}).
   * @returns The receipt and grid the Return continues with: those of the parked layout when the App moved, otherwise the ones it was given.
   * @throws When the accepted move lost its layout receipt, and from the parking transaction itself.
   * @example const { receipt, grid } = await this.parkApplicationBeforeReturn(saved, start.receipt, measured, signal, assertCurrent, retainInput)
   */
  async parkApplicationBeforeReturn(
    saved: NonNullable<StudyWorkspace['repositoryLayoutOrigin']>,
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
    grid: Awaited<ReturnType<StudyWorkspace['readMainEditorGrid']>>,
    signal: AbortSignal,
    assertCurrent: () => void,
    retainInput: Parameters<StudyWorkspace['parkApplicationForRepository']>[3],
  ): Promise<{
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>
    grid: Awaited<ReturnType<StudyWorkspace['readMainEditorGrid']>>
  }> {
    // Parking is authorized only by the unchanged measured Study receipt and all preserved outside parts.
    if (
      !this.hasApplicationParkingLayout(saved, receipt, grid) ||
      !(await this.host.parkApplicationForRepository(
        saved,
        grid,
        assertCurrent,
        retainInput,
      ))
    )
      return { receipt, grid }
    assertCurrent()
    const parkedReceipt = this.host.layoutReceipt
    if (!parkedReceipt)
      throw new Error('The accepted Application move lost its layout receipt.')
    return {
      receipt: parkedReceipt,
      grid: await this.host.readMainEditorGrid(signal, assertCurrent),
    }
  }

  /**
   * Tells whether the saved article-origin grid is the one of a selection; asked by {@link articleReturnStart} when an actual Return begins.
   * @param saved - The reader's saved article origin, if any.
   * @param selection - The article selection the Return goes back to.
   * @returns The saved origin when it is the reader's current repository origin and names that selection, otherwise `undefined`.
   * @example const saved = this.articleOriginOf(this.host.repositoryLayoutOrigin, selection)
   */
  private articleOriginOf(
    saved: StudyWorkspace['repositoryLayoutOrigin'],
    selection: RepositorySelection,
  ): StudyWorkspace['repositoryLayoutOrigin'] {
    return saved &&
      JSON.stringify(saved.origin) ===
        JSON.stringify(this.host.repositoryOrigin) &&
      JSON.stringify(saved.origin.selection) === JSON.stringify(selection)
      ? saved
      : undefined
  }

  /**
   * Finds what an actual Return starts from; asked by {@link StudyWorkspace.restoreRepositoryLayout} after its focus handoff and before any native operation.
   * @param selection - The article selection the Return goes back to.
   * @returns The saved article origin and the Study receipt to leave, or `undefined` when either is missing; nothing is released unless an origin was saved for the selection.
   * @example
   * ```ts
   * const start = this.articleReturnStart(selection)
   * if (!start) return
   * ```
   */
  articleReturnStart(selection: RepositorySelection):
    | {
        saved: NonNullable<StudyWorkspace['repositoryLayoutOrigin']>
        receipt: NonNullable<StudyWorkspace['layoutReceipt']>
      }
    | undefined {
    const origin = this.host.repositoryLayoutOrigin,
      arranged = this.host.layoutReceipt
    const saved = this.articleOriginOf(origin, selection)
    if (!saved) return undefined
    const receipt = this.host.studyReceiptToLeave(arranged)
    return receipt && { saved, receipt }
  }

  /**
   * Says whether the measured Study layout is still the one its receipt and the saved origin describe; the first half of {@link holdsArticleReturn}.
   * @param saved - The article origin the Return started from.
   * @param receipt - The Study receipt the Return started from.
   * @param measured - The grid layout and the tab groups read after the measurement.
   * @returns `true` when origin and receipt are still the reader's, and the layout and the groups are the receipt's.
   * @example this.isStudyLayoutUnchanged(saved, receipt, { layout, groups })
   */
  private isStudyLayoutUnchanged(
    saved: NonNullable<StudyWorkspace['repositoryLayoutOrigin']>,
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
    measured: { layout: unknown; groups: readonly vscode.TabGroup[] },
  ): boolean {
    return (
      saved === this.host.repositoryLayoutOrigin &&
      receipt === this.host.layoutReceipt &&
      JSON.stringify(measured.layout) === receipt.signature &&
      this.host.sameEditorGroups(receipt.groups, measured.groups)
    )
  }

  /**
   * Says whether the main editor can contract to the saved article grid without taking anything of the learner's; the second half of {@link holdsArticleReturn}.
   * @param saved - The article origin the Return started from.
   * @param receipt - The Study receipt the Return started from.
   * @param measured - The groups of the saved columns, whether every tab of the other groups is Codebook's, and the main editor's groups.
   * @returns `true` when the saved groups and the Study panes are where they were, the extra groups hold only Codebook's tabs, and the other editor parts are preserved.
   * @example this.canContractToArticle(saved, receipt, { retained, ownsExtraTabs: true, mainGroups: grid.groups })
   */
  private canContractToArticle(
    saved: NonNullable<StudyWorkspace['repositoryLayoutOrigin']>,
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
    measured: {
      retained: readonly vscode.TabGroup[]
      ownsExtraTabs: boolean
      mainGroups: readonly vscode.TabGroup[]
    },
  ): boolean {
    return (
      this.host.sameEditorGroups(saved.groups, measured.retained) &&
      this.host.sameStudyPanePositions(
        receipt.panes,
        receipt.sourceTargetColumn,
      ) &&
      measured.ownsExtraTabs &&
      saved.preservesOtherParts(measured.mainGroups.length)
    )
  }

  /**
   * Says whether an actual Return may still set the saved article grid, judged in the turn the main editor was measured; asked by {@link StudyWorkspace.restoreRepositoryLayout}, which releases the receipt when it may not.
   * @param saved - The article origin the Return started from.
   * @param receipt - The Study receipt the Return started from.
   * @param measured - What was read after the measurement: the grid layout, the tab groups, the groups of the saved columns, whether the other groups hold only Codebook's tabs, and the main editor's groups.
   * @returns `true` when {@link isStudyLayoutUnchanged} and {@link canContractToArticle} both hold.
   * @example
   * ```ts
   * if (!this.holdsArticleReturn(saved, receipt, { layout, groups, retained, ownsExtraTabs, mainGroups: grid.groups })) return
   * ```
   */
  holdsArticleReturn(
    saved: NonNullable<StudyWorkspace['repositoryLayoutOrigin']>,
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
    measured: {
      layout: unknown
      groups: readonly vscode.TabGroup[]
      retained: readonly vscode.TabGroup[]
      ownsExtraTabs: boolean
      mainGroups: readonly vscode.TabGroup[]
    },
  ): boolean {
    return (
      this.isStudyLayoutUnchanged(saved, receipt, measured) &&
      this.canContractToArticle(saved, receipt, measured)
    )
  }

  /**
   * Gives the Study pane positions an actual Return remembers as the ones before it; read by {@link StudyWorkspace.restoreRepositoryLayout} just before it releases the receipt and sets the article grid.
   * @param receipt - The Study receipt the Return leaves.
   * @returns The pane and source destinations a cancelled reservation had verified, otherwise the positions the panes have now.
   * @example const before = this.studyPanesBeforeReturn(receipt)
   */
  studyPanesBeforeReturn(
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
  ): ReturnType<StudyWorkspace['studyPanePositions']> {
    // Source can still await display after the native grid and App move; retain that verified destination through another Return.
    const before = receipt.pendingPanes ?? this.host.studyPanePositions()
    return receipt.sourceTargetColumn === undefined
      ? before
      : { ...before, sourceColumn: receipt.sourceTargetColumn }
  }

  /**
   * Says whether the editor restored the saved article grid; asked by {@link StudyWorkspace.settleArticleReturn} with the layout the editor returned.
   * @param saved - The article origin that was set.
   * @param restoredLayout - The layout the editor reports after the set.
   * @param after - The Study pane positions read right after the set.
   * @returns `true` when the split proportions are the saved ones, the saved groups are in their columns, the other editor parts are preserved and the panes did not move since.
   * @example this.isArticleLayoutRestored(saved, restoredLayout, after)
   */
  isArticleLayoutRestored(
    saved: NonNullable<StudyWorkspace['repositoryLayoutOrigin']>,
    restoredLayout: unknown,
    after: ReturnType<StudyWorkspace['studyPanePositions']>,
  ): boolean {
    return (
      isProportionalEditorLayout(saved.layout, restoredLayout) &&
      this.host.sameEditorGroups(
        saved.groups,
        vscode.window.tabGroups.all.filter((group) =>
          saved.groups.some((entry) => entry.column === group.viewColumn),
        ),
      ) &&
      saved.preservesOtherParts(saved.groups.length) &&
      this.host.sameStudyPanePositions(after)
    )
  }
}
