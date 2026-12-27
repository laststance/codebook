import * as vscode from 'vscode'

import {
  PLACEMENT_REFUSED_RECOVERY,
  PRESENTATION_READY_TIMEOUT_MS,
} from '../constants'
import { PlacementRefusalError, StudyError } from '../errors'
import type { PlaybackBundle } from '../playbackController'
import type {
  PresentationIntent,
  PresentationRequester,
  PresentationState,
} from '../presentationSchemas'
import type { BrowserViewport } from '../runtimeSupport/browserViewport'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyWorkspace } from '../studyWorkspace'
import { retainEditorReadingPosition } from '../utils/retainEditorReadingPosition'

import type { PreparationKeyboard } from './preparationKeyboard'
import type { PresentationChangeHost } from './presentationChangeHost'
import type { ForeignTabFocusReturn } from './presentationGuards'
import { NO_SOURCE_SHOW_ECHO, type SourceShowEchoGuard } from './sourceShowEcho'
import { FIRST_REPLAY_POSITION_WARNING } from './support'

type PlacementGuard = ReturnType<StudyWorkspace['retainPresentationPlacement']>

/** One admitted presentation change; {@link StudyWorkspace.performPresentation} fills it. */
interface PresentationChangeRequest {
  readonly input: PresentationIntent
  readonly transition: NonNullable<StudyWorkspace['presentationTransition']>
  /** Gives the focus back to the learner's editor or pane that had it. */
  readonly restoreFocus:
    ReturnType<StudyWorkspace['capturePresentationFocus']> | undefined
  /** Gives the keyboard back to a tab outside the Study that had it. */
  readonly returnForeignFocus: ForeignTabFocusReturn
  readonly requester: PresentationRequester
}

/** The source as the learner read it before the panes moved. */
interface SourceReading {
  readonly editor: vscode.TextEditor | undefined
  readonly observationId: string | undefined
  readonly selections: readonly vscode.Selection[] | undefined
  readonly restore: ReturnType<typeof retainEditorReadingPosition>
}

/** The study, moment and view leases the panes show, which the placement must not find changed. */
interface TransferredEvidence {
  readonly selection: string
  readonly bundle: PlaybackBundle | undefined
  /** The shown viewport: the recording's, or the live run's. */
  readonly viewport: BrowserViewport | undefined
  /** Live history and replay can share Application; both leases must drain before the old pane is retired. */
  readonly viewports: readonly BrowserViewport[]
}

/**
 * One change of the presentation: it transfers only stable shared state into the new placement, with renderer waits outside the layout queue and preference persistence after confirmation, each phase read on its own.
 *
 * {@link StudyWorkspace.performPresentation} makes one for an admitted change and runs it. A phase ends at an await and the next one begins with the check that follows it.
 *
 * @example
 * return new PresentationChange(this.presentationChangeHost, request).run()
 */
export class PresentationChange {
  private readonly signal: AbortSignal
  private readonly lifetime: number
  /** Read before any native effect: an agent's selection gives the keyboard back only to a place the learner is known to work in, or to the chat of another editor part (row 613). */
  private readonly agentSelection:
    { knowsLearnersPlace: boolean; returnsToForeignTab: boolean } | undefined
  /** What a refusal after a borrow of the measurement gives back (row 718): the place that had the keyboard, read before any effect as the focus return captured it (a pane before a file, row 726). */
  private readonly refusal: {
    borrowsBefore: number
    learnerSignBefore: number | undefined
    keyboardHolder: ReturnType<PreparationKeyboard['keyboardHolderAtChange']>
  }
  private readonly previousMode: StudyWorkspace['presentationMode']
  /** Counts this change's own placement out once it ends (AD27). */
  private endPlacing: (() => void) | undefined
  private evidenceConfirmed = false
  private restoreFocusAttempted = false
  private assertViewportOwnership: (() => void) | undefined
  /** Refuses once the panes, groups or focus changed since the guard was armed; armed anew after every effect of the change's own. */
  private assertRetainedPlacement: PlacementGuard | undefined
  private readonly heldViewports: (() => void)[] = []
  /** The placed source's focus check, once the source has the keyboard. */
  private assertSourceFocus: (() => void) | undefined
  private sourceEcho: SourceShowEchoGuard = NO_SOURCE_SHOW_ECHO

  constructor(
    private readonly host: PresentationChangeHost,
    private readonly request: PresentationChangeRequest,
  ) {
    this.signal = request.transition.cancellation.signal
    this.lifetime = host.lifetime
    this.agentSelection =
      request.requester === 'agent'
        ? {
            knowsLearnersPlace: host.knowsKeyboardPlaceAtAdmission(),
            returnsToForeignTab: request.returnForeignFocus !== undefined,
          }
        : undefined
    this.refusal = {
      borrowsBefore: host.focusBorrowCount(),
      learnerSignBefore: host.learnerWorkedInEditorAtMs,
      keyboardHolder: host.keyboardHolderAtChange(),
    }
    this.previousMode = host.presentationMode
    this.assertRetainedPlacement = host.opened ? this.armGuard() : undefined
  }

  /**
   * Runs the change to its confirmed presentation, or gives back what it took.
   * @returns The presentation's state.
   * @throws A `StudyError` that says why the presentation was not confirmed; the prior mode is retained.
   * @example const state = await change.run()
   */
  async run(): Promise<PresentationState> {
    const { input, transition } = this.request
    this.host.presentationMovedFocus = false
    this.host.presentationYieldedToLearner = false
    const windowFocus = this.savesPreferenceOnly()
      ? undefined
      : this.watchWorkWindow()
    try {
      if (!this.savesPreferenceOnly()) {
        const isOpening = await this.openReader()
        this.assertCurrent()
        if (this.hasEnteredComposition(isOpening))
          return await this.answerEnteredComposition()
        const reading = await this.captureReading()
        const evidence = await this.movePanes(isOpening)
        await this.restoreReading(reading, evidence)
        await this.confirm()
      }
      await this.host.savePresentationPreference(input.mode, transition.id)
      this.assertCurrent()
      return await this.answer()
    } catch (error) {
      await this.giveFocusBackAfterFailure()
      if (transition.id === this.host.presentationId) {
        if (!this.host.presentationConfirmed)
          this.host.presentationMode = this.previousMode
        this.host.presentationReason = String(error)
        this.host.publish()
      }
      throw this.refusalOf(error)
    } finally {
      windowFocus?.dispose()
      this.releaseViewports()
      this.endPlacing?.()
      // The placement's echo reads no change once the presentation ended, confirmed or not.
      this.host.armedSourceShowEcho = undefined
      this.host.presentationEditorScope = undefined
      this.host.presentationMovedFocus = false
      this.host.presentationYieldedToLearner = false
      this.host.presentationPoseRequest = undefined
      this.host.presentationPose = undefined
      this.host.presentationPoseRestored = undefined
    }
  }

  /** Says whether the change only saves the preference of the current layout and moves nothing. @example if (!this.savesPreferenceOnly()) … */
  private savesPreferenceOnly(): boolean {
    return this.request.input.action === 'save-preference'
  }

  /** Ends the change once the learner leaves the work window. @returns The subscription. @example const windowFocus = this.watchWorkWindow() */
  private watchWorkWindow(): vscode.Disposable {
    const { transition } = this.request
    return vscode.window.onDidChangeWindowState((state) => {
      if (
        state.focused ||
        this.host.presentationTransition !== transition ||
        this.host.lifetime !== this.lifetime
      )
        return
      // Leaving the work window revokes this operation, including catch-path focus recovery.
      this.host.presentationMovedFocus = false
      transition.cancellation.abort(
        new StudyError(
          'PRESENTATION_UNAVAILABLE',
          'The Codebook work window lost focus; its presentation was not confirmed.',
        ),
      )
    })
  }

  /**
   * Refuses once the reader, the window, the lease or the evidence of the admission is another one; asked after every await.
   * @example this.assertCurrent()
   */
  private assertCurrent(): void {
    const { transition } = this.request
    this.signal.throwIfAborted()
    this.host.assertLifetime(this.lifetime)
    this.assertViewportOwnership?.()
    if (!this.savesPreferenceOnly() && !vscode.window.state.focused) {
      this.host.presentationMovedFocus = false
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'The Codebook work window lost focus; its presentation was not confirmed.',
      )
    }
    if (transition.id !== this.host.presentationId)
      throw new StudyError(
        'PRESENTATION_INSTANCE_GONE',
        'The reader was closed during placement.',
      )
    // Admission belongs to the original request; a later ready state or pause cannot become its new baseline.
    if (
      !this.evidenceConfirmed &&
      transition.runtimeIdentity !== undefined &&
      transition.runtimeIdentity !== this.host.assertPresentationAdmission()
    )
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'The live pause changed during presentation placement.',
      )
  }

  /** Refuses once the panes, groups or focus changed since the guard was armed. @example this.assertRetained() */
  private assertRetained(): void {
    this.assertRetainedPlacement?.()
  }

  /** Takes the panes, groups and focus as they stand now for the guard's baseline. @example this.assertRetainedPlacement = this.armGuard() */
  private armGuard(): PlacementGuard {
    return this.host.retainPresentationPlacement(
      'performPresentation/assertRetainedPlacement',
    )
  }

  /** Arms the guard again after the placement: an echo of its source show can still arrive while the renderer acknowledges, and the guard takes it for the editor's. @example this.armGuardWithEcho() */
  private armGuardWithEcho(): void {
    const { sourceEcho } = this
    this.assertRetainedPlacement = this.host.retainPresentationPlacement(
      'performPresentation/assertRetainedPlacement',
      true,
      false,
      () => sourceEcho.accepts(),
    )
  }

  /**
   * Opens a closed reader for the change; the first phase of {@link run}.
   * @returns Whether this change opened it.
   * @example const isOpening = await this.openReader()
   */
  private async openReader(): Promise<boolean> {
    await this.host.initialize()
    this.assertCurrent()
    this.assertRetained()
    this.host.untoldPreparationKeyboard = undefined
    if (this.host.opened) return false
    // Decided before the open creates any pane, so a refusal leaves the window as it was.
    await this.host.assertPreviewsKept(this.signal)
    this.assertCurrent()
    await this.host.open(
      this.signal,
      'presentation',
      false,
      this.request.requester === 'agent',
    )
    return true
  }

  /** Says whether this change's own open arranged the panes of the mode the change asks for, read anew at each use. @example this.openedInRequestedMode(isOpening) */
  private openedInRequestedMode(isOpening: boolean): boolean {
    return isOpening && this.request.input.mode === this.host.presentationMode
  }

  /** Says whether the open entered a live run or a recording and arranged its two panes: no Study pane exists whose render the transfer waits for. @example if (this.hasEnteredComposition(isOpening)) … */
  private hasEnteredComposition(isOpening: boolean): boolean {
    return (
      this.host.liveComposition ||
      this.host.summaryComposition ||
      (this.openedInRequestedMode(isOpening) &&
        this.host.usesPreparedApplicationLayout())
    )
  }

  /**
   * Answers a change whose open arranged the panes already.
   * @returns The entered composition's state.
   * @example return await this.answerEnteredComposition()
   */
  private async answerEnteredComposition(): Promise<PresentationState> {
    const { input, requester, returnForeignFocus, transition } = this.request
    // A recording's source is shown by the recording's own load, which the open only began: the selection waits for it instead of refusing while it is opening. A test replay's summary composition has no recording to wait for.
    if (this.host.summaryComposition && this.host.recordingActive) {
      await this.host.settleOwnedPlayback(this.signal)
      this.assertCurrent()
    }
    const entered = this.host.confirmEnteredComposition(input)
    // A cold default Study already arranged around its prepared App; keep every original group instead of reapplying the three-leaf legacy placement.
    if (!this.host.liveComposition && !this.host.summaryComposition) {
      const assertEntry = this.host.retainPresentationPlacement(
        'performPresentation/assertEntry',
      )
      await this.host.savePresentationPreference(input.mode, transition.id)
      this.assertCurrent()
      assertEntry()
    }
    await returnForeignFocus?.().catch(() => undefined)
    this.assertCurrent()
    this.host.tellUntoldSelectionKeyboard(requester)
    return {
      ...entered,
      preference: this.host.presentationState().preference,
    }
  }

  /** Asks the Study pane to draw the study again under this change's control revision, so the wait that follows takes no earlier drawing. @example this.requestFreshRender() */
  private requestFreshRender(): void {
    this.host.lastRendered = undefined
    this.host.lastPublished = undefined
    this.host.publish()
  }

  /** Says whether the Study pane drew the study under this change's control revision. @example this.hasFreshRender() */
  private hasFreshRender(): boolean {
    return (
      this.host.lastRendered?.revision === this.host.revision &&
      this.host.lastRendered.presentationControlRevision ===
        this.host.presentationControlRevision
    )
  }

  /**
   * Settles the shown moment and captures how the learner reads it, in the source and in the Study pane; the phase after {@link openReader}.
   * @returns The source's reading; the Study pane's is kept as the reader's pose.
   * @throws When a recording has no confirmed position to transfer.
   * @example const reading = await this.captureReading()
   */
  private async captureReading(): Promise<SourceReading> {
    this.assertRetainedPlacement ??= this.armGuard()
    this.host.presentationPoseRequest = undefined
    this.host.presentationPose = undefined
    this.host.presentationPoseRestored = undefined
    this.requestFreshRender()
    const editor = this.host.sourceReady()
      ? this.visibleSourceEditor()
      : undefined
    const reading: SourceReading = {
      editor,
      observationId: this.host.message(true).model.observation?.id,
      selections: editor?.selections,
      restore: retainEditorReadingPosition(editor),
    }
    // Retire pending B and fully restore confirmed A before moving panes or adopting its evidence.
    if (this.host.recordingActive) await this.settleConfirmedMoment()
    await this.host.refreshing
    await this.host.rendering
    this.assertCurrent()
    // Pending replay work can revise the reader while restoring confirmed A; capture only that settled context.
    this.requestFreshRender()
    await waitUntil(
      () => this.hasFreshRender(),
      'reading context before capture',
      PRESENTATION_READY_TIMEOUT_MS,
      this.signal,
    )
    this.assertCurrent()
    this.assertRetained()
    await this.host.captureReadingPose(this.signal)
    return reading
  }

  /** Finds the visible editor of the source in its pane. @example const editor = this.visibleSourceEditor() */
  private visibleSourceEditor(): vscode.TextEditor | undefined {
    return vscode.window.visibleTextEditors.find(
      (editor) =>
        editor.document.uri.toString() === this.host.sourceUri?.toString() &&
        editor.viewColumn === this.host.studyPanePositions().sourceColumn,
    )
  }

  /**
   * Presents the recording's confirmed moment paused, so it can be transferred.
   * @throws Before the recording showed its first position, and when that position could not be shown again.
   * @example await this.settleConfirmedMoment()
   */
  private async settleConfirmedMoment(): Promise<void> {
    const playback = this.host.playback!
    if (!playback.bundle())
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        FIRST_REPLAY_POSITION_WARNING,
      )
    const replay = playback.state()
    // Keep a settled paused frame in place; re-presenting it can select Application over Study in Cursor.
    if (
      replay.readiness !== 'ready' ||
      replay.mode !== 'paused' ||
      replay.cleared
    ) {
      playback.hide()
      await this.host.settleOwnedPlayback(this.signal)
      this.assertCurrent()
      this.host.playback!.reveal()
      await this.host.settleOwnedPlayback(this.signal)
      this.assertCurrent()
    }
    if (
      this.host.playback!.state().readiness !== 'ready' ||
      !this.host.playback!.bundle()
    )
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'No confirmed replay position is available for transfer.',
      )
  }

  /**
   * Places the panes and shows the evidence in them again; the phase after {@link captureReading}.
   * @param isOpening - Whether this change opened the reader.
   * @returns The transferred evidence.
   * @throws When the evidence, a pane or the learner's input changed during the placement.
   * @example const evidence = await this.movePanes(isOpening)
   */
  private async movePanes(isOpening: boolean): Promise<TransferredEvidence> {
    this.assertCurrent()
    this.assertRetained()
    const evidence = this.claimEvidence()
    for (const attached of evidence.viewports) {
      this.heldViewports.push(await attached.holdPlacement(this.signal))
      this.assertCurrent()
    }
    this.assertRetained()
    // The panes this call's own open arranged stand in the mode's destinations under its receipt: the placement keeps them instead of creating them a second time, which gave an editor's activation of the Study pane's group the moment to refuse the chat's first presentation (Cycle 0158 Task 26).
    const openedPanes =
      this.openedInRequestedMode(isOpening) &&
      this.host.openArrangedPresentation()
        ? { app: this.host.app, context: this.host.contextPanel }
        : undefined
    this.endPlacing = this.host.beginPlacing()
    this.host.presentationConfirmed = false
    this.assertSourceFocus = await this.host.placePresentation(
      this.request.input.mode,
      this.signal,
      () => this.assertCurrent(),
      evidence.viewports,
      (captured, echo) => {
        this.assertSourceFocus = captured
        this.sourceEcho = echo
      },
      openedPanes,
    )
    this.assertCurrent()
    // An echo that arrived as the placement returned is given back, and an activation of the learner's since the source took the keyboard refuses, before the guard below takes the window as its baseline.
    await this.sourceEcho.giveKeyboardBack()
    this.assertCurrent()
    this.assertOwnFocus()
    // The source gets the keyboard back before the selection check when an echo arrives while the renderer acknowledges.
    this.armGuardWithEcho()
    this.releaseViewports()
    await this.showEvidence(evidence.viewport)
    return evidence
  }

  /**
   * Notes the study, moment and leases the panes show, and refuses from now on once a lease is another one.
   * @returns The evidence to transfer.
   * @example const evidence = this.claimEvidence()
   */
  private claimEvidence(): TransferredEvidence {
    const { leaseId, recordingActive, replayViewport } = this.host,
      liveViewport = this.host.viewport
    this.assertViewportOwnership = (): void => {
      if (
        this.host.viewport !== liveViewport ||
        this.host.replayViewport !== replayViewport ||
        this.host.leaseId !== leaseId
      )
        throw new Error(
          'The viewport lease changed during presentation; its replacement was preserved.',
        )
    }
    return {
      selection: JSON.stringify(this.host.selection),
      bundle: recordingActive ? this.host.playback?.bundle() : undefined,
      viewport: recordingActive ? replayViewport : liveViewport,
      viewports: [
        ...new Set(
          [liveViewport, replayViewport].filter(
            (viewport): viewport is BrowserViewport => viewport !== undefined,
          ),
        ),
      ],
    }
  }

  /** Lets the held viewports paint again; done once, after the placement or at the change's end. @example this.releaseViewports() */
  private releaseViewports(): void {
    for (const release of this.heldViewports.splice(0)) release()
  }

  /** Refuses unless the source or one of the reader's panes has the keyboard. @example this.assertOwnFocus() */
  private assertOwnFocus(): void {
    if (!this.host.app?.active && !this.host.contextPanel?.active)
      this.assertSourceFocus?.()
  }

  /**
   * Shows the evidence in the placed panes: native movement may recreate the renderer, which must acknowledge the same evidence after the lock is released.
   * @param viewport - The shown viewport, if any.
   * @example await this.showEvidence(evidence.viewport)
   */
  private async showEvidence(
    viewport: BrowserViewport | undefined,
  ): Promise<void> {
    if (this.host.recordingActive) {
      this.host.replayNeedsReveal = true
      this.host.playback!.reveal()
      await this.host.settleOwnedPlayback(this.signal)
    } else if (viewport) await viewport.restorePlacement(this.signal)
    else this.host.presentApplication(this.host.message())
  }

  /**
   * Restores the learner's reading and the keyboard in the placed panes; the phase after {@link movePanes}.
   * @param reading - The source's reading before the placement.
   * @param evidence - What the panes showed before it.
   * @throws When the study or moment changed during the placement, or the learner moved a pane or the selection.
   * @example await this.restoreReading(reading, evidence)
   */
  private async restoreReading(
    reading: SourceReading,
    evidence: TransferredEvidence,
  ): Promise<void> {
    this.assertCurrent()
    this.assertRetained()
    await this.sourceEcho.giveKeyboardBack()
    this.assertCurrent()
    // The guard armed before an echo would read the keyboard's return as a change.
    this.armGuardWithEcho()
    // Reject a learner selection before restoring the reading pose captured before native placement.
    this.assertOwnFocus()
    if (
      evidence.selection !== JSON.stringify(this.host.selection) ||
      (evidence.bundle && this.host.playback?.bundle() !== evidence.bundle)
    )
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'The run, selected item or confirmed replay changed during placement. Inspect the current state before restoring.',
      )
    await this.restoreSourceReading(reading)
    this.restoreFocusAttempted = true
    // An echo during the reading restore gets the source its keyboard back before the keyboard goes anywhere else.
    await this.sourceEcho.giveKeyboardBack()
    this.assertCurrent()
    // The echo ends before the keyboard goes elsewhere; when the source keeps it, the echo is kept through the confirmation below.
    if (!this.host.keepsKeyboardAfterAgentSelection(this.agentSelection)) {
      this.sourceEcho.retire()
      await this.request.restoreFocus?.(
        this.signal,
        this.assertSourceFocus,
        true,
      )
    }
  }

  /**
   * Certifies the native layout and the drawn study and confirms the presentation; the last phase of the transfer.
   * @throws When the layout, a pane or the learner's input changed before the confirmation.
   * @example await this.confirm()
   */
  private async confirm(): Promise<void> {
    const { input } = this.request
    this.assertCurrent()
    this.armGuardWithEcho()
    const receipt = this.host.layoutReceipt,
      actual = await this.host.executeEditorCommand<unknown>(
        'vscode.getEditorLayout',
      )
    this.assertCurrent()
    this.assertRetained()
    if (
      !receipt ||
      receipt !== this.host.layoutReceipt ||
      JSON.stringify(actual) !== receipt.signature ||
      !this.standsAt(receipt)
    )
      throw new Error(
        'Native layout changed during presentation confirmation; the manual arrangement was preserved.',
      )
    this.host.presentationMode = input.mode
    this.requestFreshRender()
    await waitUntil(
      () =>
        this.hasFreshRender() &&
        this.host.lastRendered?.presentationMode === input.mode,
      'matching presentation context',
      PRESENTATION_READY_TIMEOUT_MS,
      this.signal,
    )
    this.assertCurrent()
    this.assertRetained()
    await this.host.restoreReadingPose(this.signal)
    this.assertCurrent()
    this.assertRetained()
    // An echo during the confirmation gets the source its keyboard back before the presentation is confirmed; a pane or group the learner moved meanwhile refuses.
    const gaveKeyboardBack = await this.sourceEcho.giveKeyboardBack()
    this.assertCurrent()
    if (gaveKeyboardBack && !this.standsAt(receipt))
      throw new PlacementRefusalError(
        'Native panes changed before layout confirmation.',
      )
    this.sourceEcho.retire()
    this.evidenceConfirmed = true
    this.host.presentationConfirmed = true
    this.host.requestedPresentation = undefined
    this.host.presentationReason = undefined
  }

  /** Says whether the groups and panes stand where a receipt recorded them. @example this.standsAt(receipt) */
  private standsAt(
    receipt: NonNullable<StudyWorkspace['layoutReceipt']>,
  ): boolean {
    return (
      this.host.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all) &&
      this.host.sameStudyPanePositions(receipt.panes)
    )
  }

  /**
   * Restores the learner's selection and scroll in the source, only for that same source and observation: replay rehydration reveals the stop twice.
   * @param reading - The reading before the placement.
   * @throws When the source is no longer visible.
   * @example await this.restoreSourceReading(reading)
   */
  private async restoreSourceReading(reading: SourceReading): Promise<void> {
    if (
      !reading.editor ||
      reading.editor.document.uri.toString() !==
        this.host.sourceUri?.toString() ||
      reading.observationId !== this.host.message(true).model.observation?.id
    )
      return
    const restoredSource = this.visibleSourceEditor()
    if (!restoredSource)
      throw new Error(
        'The retained source is no longer visible after replay restoration.',
      )
    if (reading.selections) restoredSource.selections = reading.selections
    await reading.restore(restoredSource, this.signal)
    this.assertCurrent()
    this.assertRetained()
  }

  /**
   * Gives a tab outside the Study its keyboard back and answers the confirmed presentation; the last phase of {@link run}.
   * @returns The presentation's state.
   * @example return await this.answer()
   */
  private async answer(): Promise<PresentationState> {
    this.host.errors.delete('presentation')
    // Last, because the editor answers a layout read for the focused editor part: a tab that is no text editor (an agent chat) gets the focus back.
    const returnedToForeignTab = await this.request
      .returnForeignFocus?.()
      .catch(() => false)
    // An agent's selection whose remembered tab got nothing back (its group stands behind a Study pane) says where the keyboard is (row 625).
    if (this.agentSelection?.returnsToForeignTab && !returnedToForeignTab)
      this.host.tellKeyboardLeftOnSource()
    this.host.noteSourceKeyboardPlacement()
    return {
      ...this.host.presentationState(),
      state: this.host.opened ? 'open' : 'closed',
    }
  }

  /** Says whether the reader this change began in still stands, so its focus may be given back. @example this.isReaderStanding() */
  private isReaderStanding(): boolean {
    return !this.host.closing && this.lifetime === this.host.lifetime
  }

  /** Says whether a failed change left the focus in the Study before its normal restoration was attempted; a failed receipt must not incur a second full wait. @example this.leftFocusInStudy() */
  private leftFocusInStudy(): boolean {
    return (
      !this.restoreFocusAttempted &&
      this.host.presentationMovedFocus &&
      this.isReaderStanding() &&
      Boolean(
        this.host.app?.active ||
        this.host.contextPanel?.active ||
        this.assertSourceFocus,
      )
    )
  }

  /**
   * Gives back what a failed change took of the focus: to the editor or pane that had it, to the place a measurement borrowed it from, and to the tab outside the Study.
   * @example await this.giveFocusBackAfterFailure()
   */
  private async giveFocusBackAfterFailure(): Promise<void> {
    const { restoreFocus, returnForeignFocus } = this.request
    if (
      this.leftFocusInStudy() &&
      // An agent's failed selection names the place that has the keyboard now, a pane or the captured source (row 634).
      !this.host.keepsKeyboardAfterAgentSelection(this.agentSelection, () =>
        this.host.tellKeyboardPlaceAfterFailedSelection(),
      )
    )
      await restoreFocus?.(this.signal, this.assertSourceFocus).catch(
        () => undefined,
      )
    const borrowed =
        this.host.focusBorrowCount() !== this.refusal.borrowsBefore,
      { keyboardHolder } = this.refusal
    // A refusal after the measurement borrowed the main editor and before the placement moved the keyboard gives the place that had the keyboard, a pane before a file (row 726), back what the borrow took (row 718); a refusal for the learner's newer input gives nothing back (row 728).
    if (
      borrowed &&
      keyboardHolder !== undefined &&
      !this.restoreFocusAttempted &&
      !this.host.presentationMovedFocus &&
      !this.host.presentationYieldedToLearner &&
      this.isReaderStanding()
    )
      await this.host.returnBorrowedKeyboardAfterRefusal(
        restoreFocus,
        this.signal,
        keyboardHolder,
        this.agentSelection?.knowsLearnersPlace ?? true,
        this.refusal.learnerSignBefore,
      )
    // A failed change must not leave an agent chat without the focus it had; a newer focus of the learner stays, also the one a refusal names (row 732). After a borrow its sentence says that nothing was placed (row 718).
    if (this.isReaderStanding() && !this.host.presentationYieldedToLearner)
      await returnForeignFocus?.(
        false,
        undefined,
        borrowed ? 'refusedArrangement' : undefined,
      ).catch(() => undefined)
  }

  /**
   * Words a failure for the caller; a refusal with its own code is passed on.
   * @param error - What ended the change.
   * @returns The `StudyError` to throw.
   * @example throw this.refusalOf(error)
   */
  private refusalOf(error: unknown): StudyError {
    if (error instanceof StudyError) return error
    return new StudyError(
      'PRESENTATION_UNAVAILABLE',
      'The presentation was not confirmed. Prior mode is retained; inspect the actual panes and restore explicitly.',
      String(error),
      // The editor moved a group, tab or the focus meanwhile: the chat is told the real controls, not a generic retry (native trial N70a).
      error instanceof PlacementRefusalError
        ? PLACEMENT_REFUSED_RECOVERY
        : undefined,
    )
  }
}
