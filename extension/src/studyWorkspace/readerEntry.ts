import * as vscode from 'vscode'

import {
  PRESENTATION_READY_TIMEOUT_MS,
  STUDY_PRESENTATIONS,
} from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyWorkspace } from '../studyWorkspace'
import { editorLayoutGroupCount } from '../utils/editorLayoutGroupCount'

import type { ForeignTabFocusReturn } from './presentationGuards'
import type { ReaderEntryHost } from './readerEntryHost'
import { FIRST_REPLAY_POSITION_WARNING } from './support'

type LayoutReceipt = StudyWorkspace['layoutReceipt']

/**
 * What an entry into the reader serves, which decides what it may place: a study, a visit from the Repository Wiki, or a change of the presentation.
 * Made by the caller of {@link StudyWorkspace.open}.
 * @example 'repository' // the learner chose a saved observation in the Wiki
 */
export type StudyEntryOrigin = 'repository' | 'study' | 'presentation'

/** What one entry into the reader was asked for; {@link StudyWorkspace.open} fills it. */
export interface ReaderEntryRequest {
  readonly signal: AbortSignal | undefined
  /** The navigation and placement contract of the entry. */
  readonly origin: StudyEntryOrigin
  readonly preserveRecordingKeyboard: boolean
  /** Whether an agent asked for the entry. */
  readonly forAgent: boolean
  /** The reader's lifetime at the request; a Close ends it. */
  readonly lifetime: number
  /** The entry's own number; a newer Open takes the next one. */
  readonly number: number
  /** The number of the last saved study that was chosen before the entry. */
  readonly historyRequest: number
  /** Whether the reader was closed. */
  readonly firstOpen: boolean
}

/**
 * The cancellation {@link EntryKeyboardReturn} hands an Application preparation when a selection owns the final return to the foreign tab (the Agent chat) whose keyboard the entry's first measurement borrowed (row 643): the preparation then captures and runs no focus return of its own, and the selection's return, which runs after the open, gives the chat its keyboard back. Nothing of the entry is retired by it.
 * @example selectionOwnsForeignReturn() // does nothing
 */
const selectionOwnsForeignReturn = (): void => {}

/**
 * The keyboard an entry owes to another editor part: an entry takes the keyboard from no editor part that holds it (an agent chat), so what a measurement borrows goes back at the end. A selection or restore (a presentation's entry) returns it itself, after its own last layout read.
 *
 * {@link ReaderEntry} makes one before its first effect.
 *
 * @example
 * const keyboard = new EntryKeyboardReturn(host, request)
 * await keyboard.giveBack()
 */
class EntryKeyboardReturn {
  /** The return to the tab that had the keyboard; cleared once an Application preparation gave it back. */
  private returnForeignFocus: ForeignTabFocusReturn
  private readonly borrowsBefore: number
  /** Whether this entry notes its own refusal for the learner's newer input; a presentation's entry leaves that to the presentation (row 736). */
  private ownsLearnerRefusal: boolean
  /** The return of the chat whose keyboard the entry's first measurement borrowed ({@link StudyWorkspace.measureBeforePanesBesideForeignTab}). */
  private borrowedFromForeignTab: ForeignTabFocusReturn
  /** Set when the preparation this entry waited for gave Cursor's Agent chat its keyboard back and no foreign tab was remembered: the learner's last sign in an editor then, which a later one revokes. */
  private chatReturnAfterWait?: { learnerSignAtMs: number | undefined }

  constructor(
    private readonly host: ReaderEntryHost,
    private readonly entry: ReaderEntryRequest,
  ) {
    this.returnForeignFocus =
      entry.origin === 'presentation' ? undefined : this.capture()
    this.borrowsBefore = host.focusBorrowCount()
    this.ownsLearnerRefusal = this.returnForeignFocus !== undefined
    if (this.ownsLearnerRefusal) host.presentationYieldedToLearner = false
  }

  /** Remembers the tab outside the Study that has the keyboard now, if any. @example this.returnForeignFocus = this.capture() */
  private capture(): ForeignTabFocusReturn {
    return this.host.retainForeignTabFocus(
      undefined,
      false,
      this.entry.origin === 'repository',
      true,
    )
  }

  /**
   * Measures the main editor before a cold entry creates any pane beside a chat, and keeps the chat's return when that borrowed its keyboard.
   * @example await keyboard.measureBeforePanes()
   */
  async measureBeforePanes(): Promise<void> {
    this.borrowedFromForeignTab =
      await this.host.measureBeforePanesBesideForeignTab(
        this.entry.signal,
        this.entry.lifetime,
      )
  }

  /**
   * Captures the return again from where a run's Application preparation left the keyboard: the preparation gave it back to the chat that held it when it started (a run codebook_start started), and what this entry captured at its start was the keyboard where that preparation stood mid-way, so no tab was known to return to, and the entry's own placements (the captured source's show with the keyboard) left it in the editor (Cycle 0134 N2).
   * Cursor's Agent chat got its keyboard back from that preparation while the editor named a group with no tab to return to: the entry's own placements take the keyboard again, so the entry owns a return to the chat at its end (Cycle 0134 N2 round 2).
   * @param chatReturnsBeforeWait - How often the chat had got its keyboard back before the wait.
   * @example keyboard.captureAfterPreparation(chatReturnsBeforeWait)
   */
  captureAfterPreparation(chatReturnsBeforeWait: number): void {
    if (this.entry.origin === 'presentation') return
    this.returnForeignFocus = this.capture()
    if (this.returnForeignFocus && !this.ownsLearnerRefusal) {
      this.ownsLearnerRefusal = true
      this.host.presentationYieldedToLearner = false
    }
    if (
      !this.returnForeignFocus &&
      this.host.chatPartKeyboardReturns !== chatReturnsBeforeWait
    )
      this.chatReturnAfterWait = {
        learnerSignAtMs: this.host.learnerWorkedInEditorAtMs,
      }
  }

  /**
   * Names the return that replaces the entry's own Application preparation's: the entry's final one, or the selection's after a measurement borrowed the chat's keyboard (row 643).
   * @returns What the preparation calls when it gave the keyboard back itself; `undefined` when the preparation owns its return.
   * @example keyboard.returnOwnedByEntry()
   */
  returnOwnedByEntry(): (() => void) | undefined {
    if (this.returnForeignFocus)
      return (): void => {
        this.returnForeignFocus = undefined
      }
    if (this.chatReturnAfterWait)
      return (): void => {
        this.chatReturnAfterWait = undefined
      }
    return this.borrowedFromForeignTab && selectionOwnsForeignReturn
  }

  /**
   * Gives the keyboard back at the end of an entry that arranged its panes; last, because the editor answers a layout read for the focused editor part.
   * @example await keyboard.giveBack()
   */
  async giveBack(): Promise<void> {
    await this.returnForeignFocus?.().catch(() => undefined)
    const { lifetime, number, signal } = this.entry,
      chatReturn = this.chatReturnAfterWait
    if (!chatReturn) return
    // The chat's own command gives its input the keyboard back after the entry's placements, unless the learner clicked or typed in an editor since the wait, a newer Open or Close took over, or the entry's own request was cancelled while the host listed its commands.
    await this.host.returnKeyboardToChatPart(
      () =>
        !signal?.aborted &&
        lifetime === this.host.lifetime &&
        !this.host.closing &&
        number === this.host.readerOpenNumber &&
        this.host.learnerWorkedInEditorAtMs === chatReturn.learnerSignAtMs,
    )
  }

  /**
   * Gives the keyboard a measurement borrowed back to the editor part that held it after a refused entry, told that nothing was arranged (rows 718, 731 and 736). A newer focus of the learner stays, also the one the refusal names.
   * @example await keyboard.giveBackAfterRefusal()
   */
  async giveBackAfterRefusal(): Promise<void> {
    if (
      this.host.closing ||
      this.entry.lifetime !== this.host.lifetime ||
      this.host.presentationYieldedToLearner
    )
      return
    await this.returnForeignFocus?.(
      false,
      undefined,
      this.host.focusBorrowCount() !== this.borrowsBefore
        ? 'refusedArrangement'
        : undefined,
    ).catch(() => undefined)
  }

  /** Ends the entry's note of the learner's newer input, arranged or refused. @example keyboard.end() */
  end(): void {
    if (this.ownsLearnerRefusal) this.host.presentationYieldedToLearner = false
  }
}

/**
 * One entry into the shared reader for commands, chats, recordings and the Wiki: it prepares the window, enters the composition the reader shows (Study, live run or replay), places the panes and the captured source, and confirms the layout, each phase read on its own.
 *
 * {@link StudyWorkspace.open} makes one for every admitted request and runs it. A phase ends at an await and the next one begins with the check that follows it, so no check and the effect it guards are ever apart.
 *
 * @example
 * await new ReaderEntry(this.readerEntryHost, request).run()
 */
export class ReaderEntry {
  private readonly keyboard: EntryKeyboardReturn
  /** The Application pane this entry created and has not arranged yet; a refusal closes it again. */
  private unarrangedApp: vscode.WebviewPanel | undefined
  /** Whether the entry changed the composition, and the group of the Study pane that closed with it. */
  private compositionChanged = false
  private retiredContextGroup: vscode.TabGroup | undefined
  /** The Wiki's captured layout, which this entry returns to. */
  private reentry: LayoutReceipt
  /** The reservation a composition change or a reentry from the Wiki made: the initial one, or the captured Wiki layout. */
  private compositionReservation: LayoutReceipt

  constructor(
    private readonly host: ReaderEntryHost,
    private readonly request: ReaderEntryRequest,
  ) {
    this.keyboard = new EntryKeyboardReturn(host, request)
  }

  /**
   * Runs the entry to its confirmed layout, or leaves the window as it found it.
   * @returns Once the reader is open and the keyboard is where it belongs.
   * @throws Why the entry was refused, cancelled or superseded; accepted native effects are kept for an explicit retry.
   * @example await entry.run()
   */
  async run(): Promise<void> {
    const { firstOpen, signal } = this.request
    // Polling and source watchers cannot reveal a reader until cold entry has reserved its native destinations.
    if (firstOpen) this.host.reserveSourceEntry(signal)
    const cancel = (): void => {
      // A cancelled first entry cannot let background refresh finish its UI, or retire a newer explicit Open.
      if (firstOpen && this.isLatest()) this.host.opened = false
    }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      await this.prepareWindow()
      await this.enterComposition()
      await this.reservePanes()
      await this.showSource()
      await this.arrangePanes()
      await this.confirmLayout()
    } catch (error) {
      this.undoRefused()
      await this.keyboard.giveBackAfterRefusal()
      throw error
    } finally {
      this.end()
      signal?.removeEventListener('abort', cancel)
      this.keyboard.end()
    }
  }

  /** Throws once the reader closed or the entry's own request was cancelled; asked after every await. @example this.assertWanted() */
  private assertWanted(): void {
    this.host.assertLifetime(this.request.lifetime)
    this.request.signal?.throwIfAborted()
  }

  /** Says whether no newer Open took over. @example if (this.isLatest()) this.host.releaseSourceEntry() */
  private isLatest(): boolean {
    return this.request.number === this.host.readerOpenNumber
  }

  /** Says whether the reader shows a live run or a replay, whose composition has no Study pane. @example if (!this.hidesStudyPane()) this.host.ensureContext() */
  private hidesStudyPane(): boolean {
    return this.host.liveComposition || this.host.summaryComposition
  }

  /**
   * Initializes the reader and clears what earlier windows left; the first phase of {@link run}, before any pane is created.
   * @example await this.prepareWindow()
   */
  private async prepareWindow(): Promise<void> {
    const { firstOpen, lifetime, signal } = this.request
    await this.host.initialize()
    this.assertWanted()
    // A recorded entry waits before any owned App allocation, while live/background acquisition keeps its immediate focus guard.
    if (this.host.recordingActive)
      await this.host.waitForRecordingWindow(signal, lifetime)
    // Panes an earlier extension host left behind would pass for this reader's own in the view-type checks below, so a cold entry closes them, with the captured-source tabs of that session, before it creates any. A tab the editor keeps does not stop the entry; the next selection names a kept pane.
    if (firstOpen) {
      // The groups an earlier window created and left after a reload are retired, on its record's proof only, before any pane is placed (finding 590) and before that window's leftover tabs close (findings 599 and 608).
      await this.host.closeLeftoverTabs(signal)
      this.assertWanted()
      await this.keyboard.measureBeforePanes()
    }
    await this.host.refreshProgress()
  }

  /**
   * Enters the composition the reader shows now, opens the reader and gives the entry its Application pane, in the group a live run or a replay prepares or beside the Study; the phase after {@link prepareWindow}. The reader counts as open in the same turn in which its panes are prepared.
   * @example await this.enterComposition()
   */
  private async enterComposition(): Promise<void> {
    const { firstOpen, forAgent, lifetime, origin, signal } = this.request
    this.assertWanted()
    // Only a change that closes the Study pane is serialized: an entry that disposes nothing changes no group a preparation reads.
    const disposesStudyPane = this.host.compositionChangeClosesStudyPane()
    const chatReturnsBeforeWait = this.host.chatPartKeyboardReturns
    const waitedForPreparation =
      disposesStudyPane &&
      (await this.host.waitForApplicationPreparations(signal, lifetime))
    if (waitedForPreparation)
      this.keyboard.captureAfterPreparation(chatReturnsBeforeWait)
    // The composition change disposes the Study pane and waits for its tab to close: a run's own Application preparation can be inside the layout queue meanwhile (a run codebook_start started leases its view while the reader's Live entry follows it), and a pane that closes between that transaction's effects shifts the groups it reads, so the view was refused as unconfirmed (Cycle 0134 N2). The change therefore runs in the queue, reading the groups only after an earlier transaction drained.
    const { compositionChanged, retiredContextGroup } = disposesStudyPane
      ? await this.host.withLayout(
          signal,
          async (_queuedLifetime, assertCurrent) => {
            const change = await this.changeComposition()
            assertCurrent()
            return change
          },
        )
      : await this.changeComposition()
    // A Close or a newer Open that completed during the wait owns the reader's state: this Open writes none of it (Cycle 0056 pt3, CX1).
    this.assertWanted()
    this.compositionChanged = compositionChanged
    this.retiredContextGroup = retiredContextGroup
    this.host.opened = true
    this.host.closing = false
    // Explicit Study after actual Return uses the same retained layout proof as a Wiki evidence link.
    this.reentry = this.returnsToWikiLayout()
      ? await this.host.captureRepositoryLayout(signal)
      : undefined
    this.assertWanted()
    this.host.installReaders()
    // A first entry that is refused before anything was arranged closes the Application pane it created.
    let createsApp = firstOpen && !this.host.app
    if (this.hidesStudyPane()) {
      await this.host.prepareApplicationGroup(
        signal,
        this.retiredContextGroup,
        true,
        this.keyboard.returnOwnedByEntry(),
        forAgent,
        this.host.entryPlacesSourceDestination(forAgent, origin),
      )
      await this.host.closeRunPreviewColumn(signal)
      await this.host.giveColumnToShownReplay(this.host.summaryComposition)
    } else
      createsApp = await this.host.createEntryApplication(signal, firstOpen)
    if (createsApp) this.unarrangedApp = this.host.app
    await this.host.settleInitialApp(signal, lifetime)
  }

  /**
   * Changes the composition for the entry. A run admitted during the waits before it makes the closed reader's recording yield too, right before the composition is planned: a closed reader has no Study pane to wait for, so no await lets that run's lease find the reader still closed after this decision (Cycle 0162 ship review, Codex P1-1).
   * @returns Whether the composition changed, and the group of a Study pane that closed.
   * @example const change = await this.changeComposition()
   */
  private async changeComposition(): ReturnType<
    StudyWorkspace['changeCompositionForEntry']
  > {
    if (this.request.firstOpen) this.host.yieldHiddenRecordingToNewerRun()
    return await this.host.changeCompositionForEntry(this.request.signal)
  }

  /** Says whether the entry comes from the Wiki or follows its Return, whose measured layout it takes up again. @example this.returnsToWikiLayout() */
  private returnsToWikiLayout(): boolean {
    const { origin } = this.request
    return (
      origin === 'repository' ||
      (origin === 'study' && Boolean(this.host.repositoryLayoutRestored))
    )
  }

  /**
   * Reserves the main editor's groups for the panes and creates the Study pane; the phase after {@link enterComposition}. It ends the claim on the window and reads the study to show.
   * @throws When the learner changed the layout during a feature switch, or the editor kept no separate groups.
   * @example await this.reservePanes()
   */
  private async reservePanes(): Promise<void> {
    const { firstOpen, signal } = this.request
    // A learner move after failed entry releases our unfinished placement, even when the same app panel survives.
    if (
      this.host.initialAppPlacement?.panel !== this.host.app ||
      this.host.initialAppPlacement?.column !== this.host.app?.viewColumn
    )
      this.host.initialAppPlacement = undefined
    const needsInitialReservation = this.mayNeedReservation()
      ? await this.measureReservation()
      : false
    this.unarrangedApp = undefined
    // Either requested destination may already name chat; reserve main panes before creating Context.
    const reservationOfEntry = needsInitialReservation
      ? await this.arrangeInitialPanes()
      : this.reentry
    this.compositionReservation =
      !this.host.liveComposition &&
      (this.compositionChanged || !firstOpen) &&
      this.host.repositoryLayoutOrigin
        ? reservationOfEntry
        : undefined
    // A cancelled reservation can already have created every main pane; finish its retained app move on explicit retry too.
    if (this.host.initialAppPlacement && !this.isApplicationInItsColumn()) {
      this.host.revealPane(this.host.app, this.applicationColumn(), true)
      await waitUntil(
        () => this.isApplicationInItsColumn(),
        'new application main pane',
        PRESENTATION_READY_TIMEOUT_MS,
        signal,
      )
      this.assertWanted()
    }
    if (!this.hidesStudyPane()) this.host.ensureContext()
    this.sealReservation()
    if (this.isLatest()) this.host.releaseSourceEntry()
    if (firstOpen && this.host.currentRecord() && this.host.selection.follow)
      this.host.selection = {
        ...this.host.selection,
        follow: true,
        tab: 'live',
      }
    await this.host.refresh(signal)
  }

  /** Names the Application's column in the current mode. @example this.applicationColumn() // => 1 */
  private applicationColumn(): vscode.ViewColumn {
    return STUDY_PRESENTATIONS[this.host.presentationMode].appColumn
  }

  /** Says whether the Application pane stands in its column. @example this.isApplicationInItsColumn() */
  private isApplicationInItsColumn(): boolean {
    return this.host.app?.viewColumn === this.applicationColumn()
  }

  /** Says whether the entry may lack a group for a pane: a first one, and one that creates the Study pane. @example if (this.mayNeedReservation()) await this.measureReservation() */
  private mayNeedReservation(): boolean {
    return (
      this.request.firstOpen ||
      (!this.hidesStudyPane() && !this.host.contextPanel)
    )
  }

  /**
   * Measures the main editor before its groups are reserved, and notes the layout a first entry found; asked by {@link reservePanes}.
   * @returns `true` when the panes need groups the main editor does not have.
   * @throws When a feature switch finds the learner's layout changed since the article was left: a feature switch cannot treat a resize since the article measurement as permission to overwrite it.
   * @example const needsInitialReservation = await this.measureReservation()
   */
  private measureReservation(): Promise<boolean> {
    const { firstOpen, signal } = this.request
    return this.host.withLayout(signal, async (_lifetime, assertCurrent) => {
      const grid = await this.host.readMainEditorGrid(signal, assertCurrent)
      if (
        this.host.isFeatureSwitchInPlace(
          this.compositionChanged,
          firstOpen,
          Boolean(this.reentry),
        ) &&
        this.host.hasLayoutChangedSinceArticle(grid.layout)
      )
        throw new Error(
          'The learner layout changed during feature entry; its current arrangement was preserved. Retry explicitly.',
        )
      this.host.noteLayoutAtFirstOpen(firstOpen, grid)
      return this.host.needsInitialPaneReservation(
        grid.groups.length,
        this.compositionChanged,
        firstOpen,
      )
    })
  }

  /**
   * Arranges the groups the panes need; called by {@link reservePanes}.
   * @returns The receipt of the arranged layout; `undefined` when the retained panes stand without one.
   * @throws When the editor kept no separate groups: a failed reservation leaves Context/source destinations ambiguous, so accepted effects are kept only for an explicit retry.
   * @example const reservation = await this.arrangeInitialPanes()
   */
  private async arrangeInitialPanes(): Promise<LayoutReceipt> {
    const { signal } = this.request
    await this.host.arrange(
      signal,
      'study',
      false,
      undefined,
      undefined,
      this.retiredContextGroup,
    )
    this.assertWanted()
    if (
      !this.host.layoutReceipt &&
      (this.host.presentationMode !== 'study-workspace' ||
        !(await this.host.hasRetainedStudyTopology(signal)))
    )
      throw new Error(
        'The editor could not reserve separate Codebook panes. Existing editor parts were preserved; retry Open Study Workspace explicitly.',
      )
    return this.host.layoutReceipt
  }

  /** Seals only our newly inserted reader before source I/O; cancellation can then restore the article without adopting learner moves. @example this.sealReservation() */
  private sealReservation(): void {
    const reservation = this.compositionReservation
    if (
      !reservation ||
      reservation !== this.host.layoutReceipt ||
      !this.host.sameEditorGroups(
        reservation.groups,
        vscode.window.tabGroups.all,
      ) ||
      !this.host.sameStudyPanePositions({
        ...reservation.panes,
        context: this.host.contextPanel,
        contextColumn: this.host.contextPanel?.viewColumn,
      })
    )
      return
    this.host.layoutReceipt = {
      ...reservation,
      mode: 'study-reentry',
      panes: this.host.studyPanePositions(),
    }
  }

  /**
   * Shows the captured source of the selection; the phase after {@link reservePanes}. Explicit entry fronts a covered source without queueing behind a still-loading Wiki selection.
   * @example await this.showSource()
   */
  private async showSource(): Promise<void> {
    const { firstOpen, forAgent, origin, signal } = this.request
    signal?.throwIfAborted()
    const sourcePlacement = this.sourcePlacement()
    await this.host.prepareSourceColumnOfStandingReplay(
      signal,
      { firstOpen, compositionChanged: this.compositionChanged },
      this.host.sourceReturnOfEntry(origin, forAgent),
    )
    await this.host.renderSelection(
      true,
      (origin === 'study' && !this.host.loading && !this.host.sourceReady()) ||
        sourcePlacement?.sourceTargetColumn !== undefined,
      signal,
      sourcePlacement
        ? {
            kind: 'reentry',
            receipt: sourcePlacement,
            // The receipt names the column of a source that is shown; the Wiki's and an agent's entry never place a tab the learner closed (Cycle 0161 review).
            keepsClosedSourceClosed: origin === 'repository' || forAgent,
          }
        : undefined,
      // A learner's own entry places the recorded source again when its tab is gone, so the render does not refuse the entry as a background move (Cycle 0161 R11, decision O4). Asked again: the source may have come back while its column was made.
      this.host.sourceReturnOfEntry(origin, forAgent),
    )
  }

  /** Names the receipt that places the source: a sealed composition reservation places the source by its reentry receipt; without the Wiki's captured layout, so does an Application group's. @example this.sourcePlacement()?.sourceTargetColumn */
  private sourcePlacement(): LayoutReceipt {
    const { layoutReceipt } = this.host
    const reentryReceipt =
      layoutReceipt?.mode === 'study-reentry' ? layoutReceipt : undefined
    if (this.compositionReservation && reentryReceipt) return reentryReceipt
    if (this.reentry === undefined && this.host.applicationGroup)
      return reentryReceipt
    return this.reentry
  }

  /**
   * Brings the Application and the Study pane to the front and arranges them; the phase after {@link showSource}. Study embeds outline and moment controls; the learner's side and bottom panels stay as arranged.
   * The arrangement captures ownership after explicit view reveals finished resizing the native workbench. Cursor and Devin Desktop name another own pane active moments after the Study pane took the focus; {@link StudyWorkspace.arrangeForEntry} makes the placement guards take that report as no change of the learner, while a learner's text tab or another group still refuses.
   * @example await this.arrangePanes()
   */
  private async arrangePanes(): Promise<void> {
    this.assertWanted()
    const { app } = this.host
    if (this.frontsApplication()) {
      // A pane that is already the tab its group shows needs no reveal: the editor would report the reveal anyway, a moment later and as a group activation, which the next guard reads as the learner's focus change (N55-F4 refusal 1, H2-a).
      if (app && !(app.visible && this.host.applicationFrontsItsGroup(app)))
        await this.frontApplication(app)
      this.assertWanted()
    }
    if (this.request.origin !== 'presentation' && this.host.contextPanel)
      await this.focusStudyPane(this.host.contextPanel)
    this.revealRecordedMoment()
    await this.host.arrangeForEntry(
      this.request.signal,
      Boolean(this.compositionReservation) ||
        (!this.request.firstOpen && !this.compositionChanged),
      this.retiredContextGroup,
    )
  }

  /** Says whether a settled Study or observation entry fronts its app; a newer Open cannot front a still-loading old selection. @example if (this.frontsApplication()) … */
  private frontsApplication(): boolean {
    const { historyRequest, origin } = this.request
    const isSettled =
      (origin === 'study' && !this.host.loading) ||
      (origin === 'repository' &&
        (!this.host.recordingActive ||
          Boolean(this.host.applicationGroup?.manual)))
    return (
      isSettled &&
      this.isLatest() &&
      historyRequest === this.host.historyRequest
    )
  }

  /**
   * Reveals the Application pane and waits until the editor reported it: the arrangement that follows would read that report as a change the learner made, so it waits, bounded, until the pane is the tab its group shows.
   * @param app - The Application pane.
   * @throws Only the entry's own cancellation; a pane the editor keeps behind another tab is no reason to end the entry.
   * @example await this.frontApplication(app)
   */
  private frontApplication(app: vscode.WebviewPanel): Promise<unknown> {
    const { signal } = this.request
    this.host.revealPane(app, undefined, true)
    return waitUntil(
      () => this.host.app !== app || this.host.applicationFrontsItsGroup(app),
      'the revealed Application pane',
      PRESENTATION_READY_TIMEOUT_MS,
      signal,
    ).catch(() => {
      signal?.throwIfAborted()
    })
  }

  /**
   * Gives the Study pane the keyboard and drains the requested native focus change before the final layout read starts a passive ownership guard; called by {@link arrangePanes}.
   * @param panel - The Study pane.
   * @example await this.focusStudyPane(panel)
   */
  private focusStudyPane(panel: vscode.WebviewPanel): Promise<unknown> {
    // Reentry without a retained layout cannot arrange anything; already manual groups must remain usable.
    const assertPlacement =
      this.request.firstOpen || this.host.layoutReceipt
        ? this.host.retainPresentationPlacement('open/assertPlacement', false)
        : (): void => {}
    this.host.revealPane(panel, undefined, false)
    return waitUntil(
      async () => {
        this.host.assertLifetime(this.request.lifetime)
        assertPlacement()
        const group = this.groupFrontedByStudyPane(panel)
        if (!group) return false
        if (panel.active && vscode.window.tabGroups.activeTabGroup === group)
          return true
        // A side chat can retain focus while the Context tab is visibly placed in the only editor part.
        const layout = await this.host.executeEditorCommand<unknown>(
          'vscode.getEditorLayout',
        )
        this.host.assertLifetime(this.request.lifetime)
        assertPlacement()
        return this.isPlacedBesideChat(group, layout)
      },
      'Study explanation native focus',
      PRESENTATION_READY_TIMEOUT_MS,
      this.request.signal,
    )
  }

  /** Finds the group whose front tab is the visible Study pane, while it is still the reader's. @example const group = this.groupFrontedByStudyPane(panel) */
  private groupFrontedByStudyPane(
    panel: vscode.WebviewPanel,
  ): vscode.TabGroup | undefined {
    const group = vscode.window.tabGroups.all.find(
      (candidate) => candidate.viewColumn === panel.viewColumn,
    )
    return this.host.contextPanel === panel &&
      panel.visible &&
      this.host.isCodebookPaneInput(
        group?.activeTab?.input,
        'codebook.studyContext',
      )
      ? group
      : undefined
  }

  /**
   * Says whether the Study pane stands in the main editor while a chat keeps the keyboard; asked by {@link focusStudyPane}.
   * Cursor 3.27.22 lists its Agent chat's group after the main editor's groups while the layout read counts the main editor's only: the groups beyond the measured ones holding just the chat stand outside the comparison, as the single editor part of VS Code has none. A learner's text editor holding the focus is no such proof: the keyboard is not in a Codebook pane or the chat then.
   * @param group - The group of the Study pane.
   * @param layout - The layout the editor answered.
   * @returns `true` when every other group is measured or holds only a chat.
   * @example this.isPlacedBesideChat(group, layout)
   */
  private isPlacedBesideChat(group: vscode.TabGroup, layout: unknown): boolean {
    const count = editorLayoutGroupCount(layout)
    return (
      count === vscode.window.tabGroups.all.length ||
      (count !== undefined &&
        !vscode.window.activeTextEditor &&
        group.viewColumn <= count &&
        this.host.holdsOnlyChatsBeyond(count))
    )
  }

  /** Presents a recording's committed moment again where the entry finds it cleared: article Return retains the viewport but clears its frame. @example this.revealRecordedMoment() */
  private revealRecordedMoment(): void {
    const { firstOpen, forAgent, origin } = this.request
    if (
      !this.host.recordingActive ||
      !(
        firstOpen ||
        !this.host.replayViewport ||
        this.host.playback?.state().cleared ||
        // Only the source tab was closed: nothing was cleared, yet the learner's entry shows the moment again with its source.
        this.host.sourceReturnOfEntry(origin, forAgent) !== undefined
      )
    )
      return
    const pendingBefore = this.host.playback?.state().presentationRevision
    this.host.revealPlaybackForEntry(origin, forAgent, firstOpen)
    const pending = this.host.playback?.state().presentationRevision
    // The reveal of a recording that was never read to its end reads it again; this entry arranges that recording's panes, so the read does not open the reader a second time.
    if (pending !== pendingBefore) this.host.recordingRevealedByEntry = pending
  }

  /**
   * Seals which groups are Codebook's, confirms the arranged layout and gives the keyboard back; the last phase of {@link run}.
   * @example await this.confirmLayout()
   */
  private async confirmLayout(): Promise<void> {
    const { firstOpen, origin, signal } = this.request
    this.assertWanted()
    // A two-group entry can create Context directly without an earlier reservation; seal that separate creation receipt after placement.
    if (this.host.layoutReceipt) this.host.sealCreatedContextPanelGroup()
    if (this.host.layoutReceipt && !this.hidesStudyPane())
      this.settleApplicationGroup()
    // The arrangement above leaves a layout it owns as it is; "Open Study Workspace" on an open reader still gives an Application group that sits at the height of its tab row its height back.
    if (!firstOpen && origin === 'study' && this.host.layoutReceipt) {
      await this.host.reapplyConfirmedLayout(this.host.layoutReceipt, true)
      this.assertWanted()
    }
    this.confirmPresentation()
    if (
      this.leavesStudyUnconfirmed() &&
      (await this.host.hasRetainedStudyTopology(signal))
    )
      await this.readUnconfirmedStudy()
    if (this.host.summaryComposition) await this.showSummary()
    if (this.isLatest()) this.host.initialAppPlacement = undefined
    await this.keyboard.giveBack()
  }

  /** Takes over what the arrangement confirmed as the presentation's state. @example this.confirmPresentation() */
  private confirmPresentation(): void {
    // Replay visibility can invalidate source readiness until its next ACK; retain layout ownership and project current readiness separately.
    // An enlarged pane needs explicit Restore; a later Open must not certify its retained grid receipt.
    if (!this.host.presentationTransition && !this.host.enlargedLayoutReceipt)
      this.host.presentationConfirmed = Boolean(this.host.layoutReceipt)
    // An entry that arranged the panes retires the lines of an earlier refused request (F389: an agent's refusal stayed in the Study pane after the learner's Open replay arranged it).
    if (
      this.host.presentationConfirmed &&
      !this.host.presentationTransition &&
      !this.host.presentationReason?.includes(FIRST_REPLAY_POSITION_WARNING)
    )
      this.host.retireRefusalLines()
  }

  /** Ends an Application group's claim once the three-pane Study is confirmed: its group became the Study pane's, or its parking is over. @example this.settleApplicationGroup() */
  private settleApplicationGroup(): void {
    const allocated = this.host.applicationGroup
    // Cold MCP preparation can donate its allocated group to the source-derived Context; retain that creation owner before releasing the App allocation. The group's Application record stays with the group ({@link recordedStudyGroups}).
    if (allocated && !allocated.parked && this.host.contextPanel) {
      const contextColumn = this.host.contextPanel.viewColumn
      const contextGroup = vscode.window.tabGroups.all.find(
        (group) =>
          group.viewColumn === contextColumn &&
          this.host.editorGroupIdentities.get(group) === allocated.identity &&
          this.host.hasSingleContextPane(group),
      )
      if (contextGroup) {
        this.host.rememberCreatedContextGroup(contextGroup.viewColumn)
        this.host.applicationGroup = undefined
      }
    }
    // A confirmed source-derived arrangement ends the old borrowed parking receipt, never the retained panel or either viewport.
    if (
      this.host.applicationGroup?.parked &&
      !this.host.applicationGroup.retiringIdentity
    )
      this.host.applicationGroup = undefined
  }

  /** Says whether a first entry's three panes stand in their columns without a confirmed layout. @example if (this.leavesStudyUnconfirmed()) await this.readUnconfirmedStudy() */
  private leavesStudyUnconfirmed(): boolean {
    return (
      !this.host.liveComposition &&
      this.request.firstOpen &&
      this.host.presentationMode === 'study-workspace' &&
      !this.host.layoutReceipt &&
      this.host.hasStudyPaneColumns()
    )
  }

  /**
   * Reads the Study pane of an unconfirmed first entry, so the learner can work: a blocked auxiliary Read must leave the retained, unconfirmed Study available for an explicit retry.
   * @example await this.readUnconfirmedStudy()
   */
  private async readUnconfirmedStudy(): Promise<void> {
    const { lifetime, signal } = this.request
    try {
      await this.host.readStudyPane('context', signal)
      this.host.errors.delete('layout')
    } catch (error) {
      signal?.throwIfAborted()
      this.host.assertLifetime(lifetime)
      this.host.report('reading', error)
    }
    this.host.publish()
  }

  /** Shows the Learning summary of a replay's composition once the work window has the focus. @example await this.showSummary() */
  private async showSummary(): Promise<void> {
    const {
      firstOpen,
      forAgent,
      lifetime,
      origin,
      preserveRecordingKeyboard,
      signal,
    } = this.request
    await this.host.waitForRecordingWindow(signal, lifetime)
    await this.host.showLearningSummary(
      signal,
      origin !== 'repository' && (firstOpen || this.compositionChanged),
      preserveRecordingKeyboard || forAgent,
      forAgent,
      this.host.isLearnersOwnReplayEntry(origin, forAgent),
    )
  }

  /** Leaves the window as a refused entry found it; called by {@link run} before the keyboard goes back. @example this.undoRefused() */
  private undoRefused(): void {
    const { firstOpen, lifetime } = this.request
    // A failed first entry remains retryable without retiring a newer Open or discarding accepted native effects.
    if (
      firstOpen &&
      this.isLatest() &&
      lifetime === this.host.lifetime &&
      !this.host.closing
    )
      this.host.opened = false
    // The refusal leaves the window as the entry found it. The pane is released first: its close handler would read the disposal as the learner closing the pane and cancel the recording load whose refusal is being answered.
    if (this.unarrangedApp && this.unarrangedApp === this.host.app) {
      this.host.app = undefined
      this.host.disposePane(this.unarrangedApp)
    }
  }

  /** Ends the entry's claims on the window, opened or refused. @example this.end() */
  private end(): void {
    if (!this.isLatest()) return
    // A first entry that ended without an open reader leaves no live or recording arrangement behind.
    if (this.request.firstOpen && !this.host.opened)
      this.host.forgetUnopenedComposition()
    this.host.borrowedSourceAtMeasurement = undefined
    this.host.releaseSourceEntry()
  }
}
