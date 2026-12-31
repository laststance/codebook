import * as vscode from 'vscode'

import {
  CONTROL_RETIRING_MESSAGE_TYPES,
  SUMMARY_CHOICE_DROPPED_NOTICE_PREFIX,
  SUMMARY_CHOICE_DROPPED_REASON_CLOSED,
  SUMMARY_CHOICE_DROPPED_REASON_CLOSING,
  SUMMARY_CHOICE_DROPPED_REASON_COMPOSITION_LEFT,
} from '../constants'
import { StudyError } from '../errors'
import { SHORTCUT_LIST_VIEWS } from '../keyboardShortcutsCommand'
import { answerShortcutListRequest } from '../utils/answerShortcutListRequest'
import { nodeHistoryStepTarget } from '../utils/nodeHistoryStepTarget'
import { extensionStepTarget } from '../utils/projectExtensionReplayViews'
import { replayNoStep } from '../utils/replayRefusals'
import { showPlainNotice } from '../utils/showPlainNotice'

import {
  messageSchema,
  type PaneMessage,
  type PaneMessageOf,
  type ReaderAction,
} from './paneMessageSchemas'
import type { PaneMessagesHost } from './paneMessagesHost'
import type { PaneMessageOwner } from './summarySurfaces'
import { NODE_HISTORY_READER_PAGE_SIZE } from './support'

/**
 * Which of the reader's two panes a page is built for or a message comes from: `context` explains the study (the Study pane, or the Learning summary), `moments` is the bottom panel with the replay's controls.
 * Made where the webview is created; each message of that webview carries it on.
 * @example 'moments'
 */
export type StudyPaneKind = 'context' | 'moments'

/** What a pane reports by itself: that its document is there and what it shows. A report changes no study, so it is taken whatever the reader does. */
type PaneReport = PaneMessageOf<
  | 'ready'
  | 'presentation-pose'
  | 'presentation-pose-restored'
  | 'presentation-pose-invalidated'
  | 'rendered'
>
/** What a page tells of itself and not of the study it shows: its keyboard, its size, and the press on Open Replay, which answers a chat's open whatever stands. It is taken before the reader is initialized. */
type PageReport = PaneMessageOf<
  'codebook-focus-receipt' | 'pane-focus' | 'strip-size' | 'open-replay'
>
/** What the learner, or a pane for them, asks the reader to do. */
type PaneControl = Exclude<PaneMessage, PaneReport | PageReport>
/** The controls that name the study the pane shows; one of an earlier revision is refused. */
type StudyControl = Exclude<
  PaneControl,
  PaneMessageOf<'presentation' | 'step-understanding'>
>
/** The controls of a selected test replay. */
type ReplayControl = PaneMessageOf<
  | 'node-history-understanding'
  | 'node-history-material'
  | 'node-history-page'
  | 'node-history-step'
  | 'node-history-event'
  | 'node-history-stop'
  | 'node-history-playback'
>

const PANE_REPORT_TYPES: ReadonlySet<PaneMessage['type']> = new Set<
  PaneReport['type']
>([
  'ready',
  'presentation-pose',
  'presentation-pose-restored',
  'presentation-pose-invalidated',
  'rendered',
])

/** What a captured reading position repeats of the request it answers ({@link PaneMessages.takePose}). */
const POSE_REQUEST_FIELDS = [
  'captureId',
  'presentationId',
  'expectedRevision',
  'revision',
  'itemId',
  'sourceHash',
  'studyId',
  'observationId',
  'contentTab',
] as const

/** Tells a pane's own report from a control. @example isPaneReport({ type: 'ready' }) // => true */
function isPaneReport(message: PaneMessage): message is PaneReport {
  return PANE_REPORT_TYPES.has(message.type)
}

/**
 * Validates and carries out what the reader's panes send, one method for each message, so the pane protocol is read apart from the reader that serves it.
 *
 * The workspace builds one in a field initialiser with a host from {@link createPaneMessagesHost}; `receive` stays on the workspace as a one-line delegate.
 *
 * @example
 * private readonly paneMessages = new PaneMessages(createPaneMessagesHost(this))
 */
export class PaneMessages {
  constructor(private readonly host: PaneMessagesHost) {}

  /**
   * Accepts only bounded named UI messages, rejecting stale controls before dispatch; the first half takes a pane's own reports, {@link control} what the learner asks for.
   * @param value - The raw message.
   * @param origin - The pane family the webview belongs to.
   * @param owner - The panel or view whose webview sent the message; `undefined` for a message the reader delivers itself.
   * @throws When the message is unknown, or its control is refused or fails.
   * @example await this.receive(message, 'context', panel)
   */
  async receive(
    value: unknown,
    origin: StudyPaneKind,
    owner?: PaneMessageOwner,
  ): Promise<void> {
    if (this.isMessageOwnerRetired(origin, owner)) {
      this.noteDroppedSummaryChoice(value, owner)
      return
    }
    // The list changes nothing, so it is shown whatever the reader does.
    const openedBy =
      origin === 'moments' ? SHORTCUT_LIST_VIEWS.strip : undefined
    if (answerShortcutListRequest(vscode.commands, value, openedBy)) return
    const parsed = messageSchema.safeParse(value)
    if (!parsed.success) throw new Error('Unsupported reader message.')
    const message = parsed.data
    if (this.takesPageReport(message, origin, owner)) return
    await this.host.initialize()
    // Initialization can outlive a panel handoff; retired renderers never acknowledge or control its successor.
    if (this.isMessageOwnerRetired(origin, owner)) {
      this.noteDroppedSummaryChoice(value, owner)
      return
    }
    if (isPaneReport(message)) this.takeReport(message, origin)
    else await this.control(message, owner)
  }

  /**
   * Says whether a webview message comes from a pane the reader no longer answers: a renderer a handoff retired, or the Learning summary while the Study workspace is closed or has left the summary composition; called twice by {@link receive}, before and after its initialization.
   * @param origin - The pane family the webview belongs to.
   * @param owner - The panel or view whose webview sent the message; `undefined` for a message the reader delivers itself.
   * @returns `true` when the message is to be dropped.
   * @example if (this.isMessageOwnerRetired('context', owner)) return
   */
  private isMessageOwnerRetired(
    origin: StudyPaneKind,
    owner?: PaneMessageOwner,
  ): boolean {
    return Boolean(
      owner &&
      (owner !==
        (origin === 'moments'
          ? this.host.moments
          : this.host.summaryComposition
            ? this.host.summaryView
            : this.host.contextPanel) ||
        (owner === this.host.summaryView &&
          (!this.host.opened ||
            !this.host.summaryComposition ||
            this.host.closing))),
    )
  }

  /**
   * Writes one Output › Codebook entry, and shows the learner one non-modal information notice with the same reason, for a learner's choice (a Saved studies entry, a tab or an item) that the Learning summary sent while the Study workspace was closed, closing or had left the summary composition, so a dropped choice leaves a trace and a notice instead of nothing (N55-F4, Cycle 0056 tasks 17 and the local review); called by {@link receive} when {@link isMessageOwnerRetired} drops a message.
   * The pane that sent the choice is released by {@link StudyWorkspace.receivePaneMessage}'s reply, which is posted whether or not the message was carried out. A renderer a handoff retired is no learner's choice and writes nothing.
   * @param value - The raw message that was dropped.
   * @param owner - The view that sent it.
   * @example this.noteDroppedSummaryChoice(message, owner)
   */
  private noteDroppedSummaryChoice(
    value: unknown,
    owner?: PaneMessageOwner,
  ): void {
    if (!owner || owner !== this.host.summaryView) return
    const parsed = messageSchema.safeParse(value)
    if (
      !parsed.success ||
      !CONTROL_RETIRING_MESSAGE_TYPES.has(parsed.data.type)
    )
      return
    // The reason the gate dropped it: closing wins, then closed, else the composition was left.
    const reason = this.host.closing
      ? SUMMARY_CHOICE_DROPPED_REASON_CLOSING
      : this.host.opened
        ? SUMMARY_CHOICE_DROPPED_REASON_COMPOSITION_LEFT
        : SUMMARY_CHOICE_DROPPED_REASON_CLOSED
    this.host.diagnostics?.log({
      surface: 'choice:dropped',
      ...('studyId' in parsed.data && typeof parsed.data.studyId === 'string'
        ? { studyId: parsed.data.studyId }
        : {}),
      cause: `The "${parsed.data.type}" choice from the Learning summary was not carried out: ${reason}`,
    })
    // The learner sees every drop; the editor replaces an identical visible notification instead of stacking it. Every drop also has its Output entry above.
    void showPlainNotice(
      vscode.window,
      'information',
      `${SUMMARY_CHOICE_DROPPED_NOTICE_PREFIX}${reason}`,
    )
  }

  /**
   * Keeps which pane says it has the keyboard; a report of another pane changes nothing. Called by {@link receive} before the reader is initialized.
   * @param focused - Whether the pane's document has the keyboard.
   * @param owner - The panel or view that reports it.
   * @example this.notePaneFocus(true, summaryView)
   */
  private notePaneFocus(
    focused: boolean,
    owner: PaneMessageOwner | undefined,
  ): void {
    if (owner === undefined) return
    // Kept for the moment the summary's view is hidden.
    if (owner === this.host.summaryView) this.host.summaryHeldFocus = focused
    // The Study pane's report is kept for an Arrange or an Enlarge, which leave a pane alone that has the keyboard.
    if (owner === this.host.contextPanel)
      this.host.studyPaneReportsKeyboard = focused
    // Only the currently registered bottom document can establish recording-entry input ownership.
    if (owner === this.host.moments) this.host.noteMomentsKeyboard(focused)
  }

  /**
   * Takes what a page tells of itself; the first thing {@link receive} asks of a valid message.
   * @param message - The message.
   * @param origin - The pane family that sent it.
   * @param owner - The panel or view that sent it.
   * @returns Whether it was such a report, and is dealt with.
   * @example this.takesPageReport({ type: 'pane-focus', focused: true }, 'context', summaryView) // => true
   */
  private takesPageReport(
    message: PaneMessage,
    origin: StudyPaneKind,
    owner: PaneMessageOwner | undefined,
  ): message is PageReport {
    switch (message.type) {
      case 'pane-focus':
        this.notePaneFocus(message.focused, owner)
        return true
      case 'open-replay':
        this.host.openAwaitedReplay(message.studyId)
        return true
      case 'strip-size': {
        const { type: _type, ...size } = message
        // Only the page of the bottom panel stands in a panel.
        if (origin === 'moments') this.host.replayPanelHeight.noteStrip(size)
        return true
      }
      default:
        // Only an operation-local listener can accept a validated receipt; it never acknowledges rendering or a learner action.
        return message.type === 'codebook-focus-receipt'
    }
  }

  /**
   * Takes what a pane reports by itself; called by {@link receive}. Only the Study pane or the Learning summary (`context`) reports a reading position or a rendered study.
   * @param message - The report.
   * @param origin - The pane family that sent it.
   * @example this.takeReport({ type: 'ready' }, 'context')
   */
  private takeReport(message: PaneReport, origin: StudyPaneKind): void {
    if (message.type === 'ready') {
      // The page that has just loaded shows the Saved studies list, whose rows start with the names read for the Learning Library.
      this.host.savedReplays.wantNames()
      this.host.lastPublished = undefined
      this.host.publish()
      return
    }
    if (origin !== 'context') return
    switch (message.type) {
      case 'presentation-pose':
        this.takePose(message)
        return
      case 'presentation-pose-restored':
        if (
          this.host.presentationTransition &&
          message.captureId === this.host.presentationPose?.captureId
        )
          this.host.presentationPoseRestored = message.captureId
        return
      case 'presentation-pose-invalidated':
        this.retireInvalidatedPose(message)
        return
      case 'rendered':
        this.noteRendered(message)
    }
  }

  /**
   * Keeps the reading position a pane captured for the running presentation change, when it answers that change's own request for the study shown now.
   * @param message - The captured position.
   * @example this.takePose(message)
   */
  private takePose(message: PaneMessageOf<'presentation-pose'>): void {
    const request = this.host.presentationPoseRequest,
      view = this.host.message(),
      model = view.model
    const answersRequest =
      request !== undefined &&
      POSE_REQUEST_FIELDS.every((field) => message[field] === request[field])
    const isOfShownStudy =
      message.revision === this.host.revision &&
      message.itemId === model.selection.itemId &&
      message.sourceHash === model.source.hash &&
      message.studyId === model.selection.studyId &&
      message.observationId === model.observation?.id &&
      message.contentTab === (view.contentTab ?? model.selection.tab)
    if (this.host.presentationTransition && answersRequest && isOfShownStudy)
      this.host.presentationPose = message
  }

  /**
   * Ends a presentation change whose captured reading position the learner has moved since; the newer input stays.
   * @param message - The pane's report about its captured position.
   * @example this.retireInvalidatedPose(message)
   */
  private retireInvalidatedPose(
    message: PaneMessageOf<'presentation-pose-invalidated'>,
  ): void {
    if (
      this.host.presentationTransition &&
      message.captureId === this.host.presentationPoseRequest?.captureId
    ) {
      this.host.yieldFocusToLearner()
      this.host.presentationTransition.cancellation.abort(
        new StudyError(
          'PRESENTATION_UNAVAILABLE',
          'The explanation reading position changed during placement; the newer learner input was preserved.',
        ),
      )
    }
  }

  /**
   * Remembers the study a pane has drawn, which the waits for a matching presentation read; a pane that still shows an earlier study or replay moment is not taken.
   * @param message - The pane's report.
   * @example this.noteRendered(message)
   */
  private noteRendered(message: PaneMessageOf<'rendered'>): void {
    const selected = this.host.message().model
    if (
      !this.host.message().loading &&
      message.revision === this.host.revision &&
      message.itemId === selected.selection.itemId &&
      message.snapshotUri === selected.observation?.snapshotUri &&
      (!this.host.recordingActive ||
        message.presentationRevision ===
          this.host.playback?.state().presentationRevision)
    )
      this.host.lastRendered = message
  }

  /**
   * Admits what the learner asked for and carries it out; the second half of {@link receive}. Each check stands where it is because the ones after it would refuse a control it still answers.
   * @param message - The control.
   * @param owner - The panel or view that sent it.
   * @throws When the reader changes its presentation, or the pane shows an earlier study.
   * @example await this.control(message, owner)
   */
  private async control(
    message: PaneControl,
    owner: PaneMessageOwner | undefined,
  ): Promise<void> {
    if (message.type === 'presentation') {
      // Layout recovery owns its diagnostic; generic controls keep their separate failure receipt.
      try {
        await this.host.changePresentation(message)
      } catch (error) {
        this.host.report('presentation', error)
      }
      return
    }
    // A request for a study's files that the pane sent by itself names its study and changes nothing, so it is answered whatever the reader shows by now. Refused like a control the learner pressed on a view that has changed, it would put a line into the pane for nothing the learner did. Only a window without a Trash answers it so: with a Trash the message is a deletion and keeps every check.
    if (
      message.type === 'delete-study' &&
      message.unprompted &&
      this.host.studyRemovalAvailability() === 'no-trash'
    ) {
      await this.removeStudy(message)
      return
    }
    if (!(message.type === 'action' && message.action === 'stop'))
      this.host.assertPresentationIdle()
    // A step's check names its refusal on its own step's state line, so it is handled before the generic revision refusal.
    if (message.type === 'step-understanding') {
      await this.host.receiveStepUnderstanding(message)
      return
    }
    if (message.revision !== this.host.revision)
      throw new Error(
        'The displayed study changed. Inspect the current view before acting.',
      )
    // A move of the replay may change the selected step; the step decisions are read again, so a repaired or externally changed file shows without reopening the replay.
    if (
      message.type === 'playback' ||
      message.type === 'select' ||
      message.type.startsWith('node-history-')
    ) {
      this.host.stepUnderstanding.refresh()
      void this.host.giveColumnToMovedReplay(message.type)
    }
    await this.carryOut(message, owner)
  }

  /**
   * Carries out an admitted control of the shown study; the last step of {@link control}.
   * @param message - The control.
   * @param owner - The panel or view that sent it.
   * @returns The control's own promise, or nothing for one that ends at once.
   * @example await this.carryOut({ type: 'select', revision, itemId }, owner)
   */
  private carryOut(
    message: StudyControl,
    owner: PaneMessageOwner | undefined,
  ): Promise<void> | void {
    switch (message.type) {
      case 'action':
        return this.runAction(message.action)
      case 'select':
        return this.host.select(message.itemId)
      case 'tab':
        return this.showTab(message.tab)
      case 'playback':
        return this.controlRecording(message)
      case 'understanding':
        return this.host.understand(message.understood)
      case 'delete-study':
        return this.removeStudy(message)
      case 'copy-study-files':
        return this.host.copyStudyFiles(
          message.studyId,
          owner?.webview,
          message.profile,
          message.targetKind,
        )
      case 'history':
        // Choosing another entry retires the last removal's outcome line.
        this.host.dismissStudyRemoval()
        return this.host.openChosenStudy(message)
      case 'node-history':
        this.host.dismissStudyRemoval()
        this.answerReplayRefusal()
        return this.openReplay(message)
      default:
        this.answerReplayRefusal()
        return this.controlReplay(message)
    }
  }

  /** Retires an earlier refusal of a Node history message once one is accepted outside browser replay, which no live-run action does. @example this.answerReplayRefusal() */
  private answerReplayRefusal(): void {
    if (
      !this.host.recordingActive &&
      this.host.errors.delete('node-history-control')
    )
      this.host.publish()
  }

  /** Runs a pane's button; a refused Read is told on the reading line instead of the control's. @example await this.runAction('continue') */
  private async runAction(action: ReaderAction): Promise<void> {
    if (!action.startsWith('read-')) {
      await this.host.action(action, true)
      return
    }
    try {
      await this.host.action(action)
    } catch (error) {
      this.host.report('reading', error)
    }
  }

  /** Removes a saved study, or lists its files in a window without a Trash; called for the learner's request and for the pane's own. @example await this.removeStudy(message) */
  private removeStudy(message: PaneMessageOf<'delete-study'>): Promise<void> {
    return this.host.removeSavedStudy(
      message.studyId,
      message.removalRequest,
      message.profile,
      message.targetKind,
    )
  }

  /**
   * Shows the tab the learner chose in the Study pane; Recording opens the selected study's recording, and leaving it arranges the reader again.
   * @param tab - The chosen tab.
   * @throws When Recording is chosen without a saved study.
   * @example await this.showTab('live')
   */
  private async showTab(tab: PaneMessageOf<'tab'>['tab']): Promise<void> {
    if (tab === 'recording') {
      const studyId =
        this.host.selection.studyId ??
        (await this.host.recordings!.readPreference())?.studyId
      if (!studyId)
        throw new Error('Select a saved study before opening its recording.')
      await this.host.openChosenRecording(studyId)
    } else {
      // A same-study Reload that is loading or failed shows its browser replay too: leaving it arranges the reader again (Cycle 0052 task 32).
      const wasRecording = this.host.browserReplayShown()
      this.host.leavePlayback()
      // Leaving Recording retires the line of a finished removal, as choosing another entry does: a refusal that told the learner to leave Recording first is no longer true under a delete button that can be used again.
      if (wasRecording) {
        this.host.dismissStudyRemoval()
        void this.host.endReplayViews('learner')
      }
      if (this.host.selection.tab !== tab || wasRecording)
        this.host.readerSelectionRevision++
      this.host.selection = { ...this.host.selection, tab }
      if (wasRecording) await this.host.open()
      await this.host.renderSelection()
      this.host.publish()
      await this.host.saveSelection()
    }
  }

  /**
   * Plays, pauses or seeks the open recording for the learner.
   * @param message - The playback control.
   * @throws When no recording is open, or a position is missing or given where none belongs.
   * @example this.controlRecording({ type: 'playback', action: 'pause', revision, expectedRevision })
   */
  private controlRecording(message: PaneMessageOf<'playback'>): void {
    if (!this.host.recordingActive || !this.host.selection.studyId)
      throw new Error('Open a recording before controlling playback.')
    const identity = {
      studyId: this.host.selection.studyId,
      expectedRevision: message.expectedRevision,
    }
    if (message.action === 'seek') {
      if (message.positionMs === undefined)
        throw new Error('Seek requires a recorded position.')
      this.host.playback!.command({
        ...identity,
        action: 'seek',
        positionMs: message.positionMs,
      })
      if (message.stepId)
        this.host.chosenReplayStep.note({
          studyId: identity.studyId,
          stepId: message.stepId,
          positionMs: message.positionMs,
        })
    } else {
      if (message.positionMs !== undefined)
        throw new Error('Only Seek accepts a position.')
      this.host.playback!.command({ ...identity, action: message.action })
    }
    // The control was accepted, so an earlier refusal no longer describes the replay.
    this.host.replayControlAccepted()
  }

  /** Opens the test replay the learner chose in Saved studies: their entry enters the summary composition and tells a failure as Open replay does (DS-A, DS-G). @throws While a browser replay is shown. @example await this.openReplay(message) */
  private openReplay(message: PaneMessageOf<'node-history'>): Promise<void> {
    if (this.host.browserReplayShown())
      throw new Error('Close browser replay before opening a test replay.')
    return this.host.openNodeHistoryFromHost(
      message.studyId,
      message.revision,
      message.profile,
    )
  }

  /** Carries out a control of the selected test replay; the replay half of {@link carryOut}. @example await this.controlReplay({ type: 'node-history-page', revision, studyId, page: 1 }) */
  private controlReplay(message: ReplayControl): Promise<void> | void {
    switch (message.type) {
      case 'node-history-understanding':
        return this.saveReplayUnderstanding(message)
      case 'node-history-material':
        return this.saveReplayMaterial(message)
      case 'node-history-page':
        return this.showReplayPage(message)
      case 'node-history-step':
        return this.stepReplay(message)
      case 'node-history-event': {
        // A step's action selects its event and that step; an event's own control, the event's first step (DS21), once the selection commits.
        return this.host.requestNodeHistoryEvent(
          this.host.replayForMove(message.studyId),
          message.sequence,
          { stepChoice: { stepId: message.stepId } },
        )
      }
      case 'node-history-stop':
        return this.inspectReplayStop(message)
      case 'node-history-playback':
        return this.controlReplayPlayback(message)
    }
  }

  /**
   * Saves whether the learner understood the selected test replay, and shows it while that replay is still selected.
   * @param message - The learner's answer.
   * @throws When a browser recording is shown, another replay is selected, or no store holds the replay.
   * @example await this.saveReplayUnderstanding(message)
   */
  private async saveReplayUnderstanding(
    message: PaneMessageOf<'node-history-understanding'>,
  ): Promise<void> {
    if (this.host.recordingActive)
      throw new Error(
        'Close browser replay before saving a separate Node test learning choice.',
      )
    if (
      !this.host.selectedNodeHistory ||
      this.host.selectedNodeHistory.header.studyId !== message.studyId
    )
      throw new Error(this.host.replayRefusal('selectBeforeUnderstanding'))
    const selectedProfile = this.host.selectedNodeHistoryProfile()
    const decisionStore = this.host.nodeHistoryStoreOf(
      message.studyId,
      selectedProfile,
    )
    if (!decisionStore) throw new Error('No Node history has this study id.')
    const decision = await decisionStore.saveLearningDecision(
      message.studyId,
      message.understood,
    )
    this.host.savedReplays.noteUnderstanding()
    if (
      this.host.selectedNodeHistory?.header.studyId === message.studyId &&
      this.host.selectedNodeHistoryProfile() === selectedProfile &&
      !this.host.closing
    ) {
      this.host.selectedNodeHistoryLearningDecision = decision
      this.host.publish()
    }
  }

  /**
   * Saves learning material the learner sent for the selected test replay.
   * @param message - The material.
   * @throws When a browser recording is shown, another replay is selected, or the service is gone.
   * @example await this.saveReplayMaterial(message)
   */
  private async saveReplayMaterial(
    message: PaneMessageOf<'node-history-material'>,
  ): Promise<void> {
    if (this.host.recordingActive)
      throw new Error(
        'Close browser replay before saving separate Node learning material.',
      )
    if (
      !this.host.selectedNodeHistory ||
      this.host.selectedNodeHistory.header.studyId !== message.studyId
    )
      throw new Error(this.host.replayRefusal('selectBeforeLearningMaterial'))
    const selectedProfile = this.host.selectedNodeHistoryProfile()
    const material = await this.host.service?.explainNodeHistory(
      {
        studyId: message.studyId,
        expectedRevision: message.expectedRevision,
        content: message.content,
        explainers: message.explainers,
      },
      selectedProfile,
    )
    if (!material)
      throw new Error(
        'Node learning material could not be saved because the Codebook service is unavailable.',
      )
  }

  /** Shows a page of the selected test replay's events. @throws When another replay is selected or the page does not exist. @example this.showReplayPage({ type: 'node-history-page', revision, studyId, page: 1 }) */
  private showReplayPage(message: PaneMessageOf<'node-history-page'>): void {
    if (this.host.selectedNodeHistory?.header.studyId !== message.studyId)
      throw new Error(this.host.replayRefusal('selectBeforePaging'))
    const pageCount = Math.max(
      1,
      Math.ceil(
        this.host.selectedNodeHistory.entries.length /
          NODE_HISTORY_READER_PAGE_SIZE,
      ),
    )
    if (message.page >= pageCount)
      throw new Error(this.host.replayRefusal('pageUnavailable'))
    this.host.selectedNodeHistoryPage = message.page
    this.host.publish()
  }

  /**
   * Moves the selected test replay to its next or previous event or stop.
   * @param message - The direction and the unit of the move.
   * @throws When the replay is not the selected one, or has no such event.
   * @example await this.stepReplay({ type: 'node-history-step', revision, studyId, direction: 'next' })
   */
  private stepReplay(
    message: PaneMessageOf<'node-history-step'>,
  ): Promise<void> {
    const history = this.host.replayForMove(message.studyId)
    const current =
      this.host.requestedNodeHistorySequence ??
      this.host.selectedNodeHistorySequence
    // An Extension replay's entries follow its timeline, whose order is not always the journal's sequence order.
    const target = this.host.selectedExtensionReplay
      ? extensionStepTarget(
          history.entries,
          current,
          message.direction,
          message.unit ?? 'event',
        )
      : nodeHistoryStepTarget(
          history.entries,
          current,
          message.direction,
          message.unit,
        )
    if (target === undefined)
      throw new Error(
        replayNoStep(this.host.replayKind(), message.direction, message.unit),
      )
    // Next and Previous show the event's first step (DS21), once the move commits.
    return this.host.requestNodeHistoryEvent(history, target, {
      stepChoice: { stepId: undefined },
    })
  }

  /**
   * Shows a recorded stop in the native debugger (Inspect).
   * @param message - The stop's event.
   * @throws When a browser recording is shown, another replay is selected, or the event is no stop.
   * @example await this.inspectReplayStop({ type: 'node-history-stop', revision, studyId, sequence: 24 })
   */
  private inspectReplayStop(
    message: PaneMessageOf<'node-history-stop'>,
  ): Promise<void> {
    if (this.host.recordingActive)
      throw new Error(this.host.replayRefusal('closeBrowserBeforeInspecting'))
    const history = this.host.selectedNodeHistory
    if (!history || history.header.studyId !== message.studyId)
      throw new Error(this.host.replayRefusal('selectSavedBeforeInspecting'))
    if (
      history.entries.find((entry) => entry.sequence === message.sequence)
        ?.type !== 'stop' &&
      !this.host.extensionStopEntryAt(history, message.sequence)
    )
      throw new Error(this.host.replayRefusal('eventNotAStop'))
    return this.host.requestNodeHistoryEvent(history, message.sequence, {
      requireDebugger: true,
    })
  }

  /**
   * Plays, pauses or seeks the selected test replay.
   * @param message - The playback control.
   * @throws When a browser recording is shown, another replay is selected, or a position is missing or given where none belongs.
   * @example await this.controlReplayPlayback({ type: 'node-history-playback', revision, studyId, action: 'play' })
   */
  private async controlReplayPlayback(
    message: PaneMessageOf<'node-history-playback'>,
  ): Promise<void> {
    if (this.host.recordingActive)
      throw new Error(this.host.replayRefusal('closeBrowserBeforeControlling'))
    if (
      this.host.selectedNodeHistory?.header.studyId !== message.studyId ||
      !this.host.nodeHistoryPlaybackController
    )
      throw new Error(this.host.replayRefusal('selectSavedBeforeControlling'))
    if (message.action !== 'seek' && message.positionMs !== undefined)
      throw new Error(this.host.replayRefusal('positionOnlyForSeek'))
    if (message.action === 'play')
      this.host.nodeHistoryPlaybackController.play()
    else if (message.action === 'pause')
      this.host.nodeHistoryPlaybackController.pause()
    else if (message.action === 'seek') {
      if (message.positionMs === undefined)
        throw new Error(this.host.replayRefusal('seekNeedsTime'))
      await this.host.nodeHistoryPlaybackController.seek(message.positionMs)
      this.host.republishAfterNodeHistorySeek()
    }
  }
}
