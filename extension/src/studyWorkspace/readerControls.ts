import { join } from 'node:path'

import * as vscode from 'vscode'

import type { StudyId } from '../domainTypes'
import type { StudyRecord, StudyService } from '../service'
import type { StudyWorkspace } from '../studyWorkspace'
import { configuredObservationPosition } from '../utils/configuredObservationPosition'
import { normalizeNativeSourceText } from '../utils/normalizeNativeSourceText'

import type { ReaderAction } from './paneMessageSchemas'
import type { ReaderControlsHost } from './readerControlsHost'

type PlaybackState = ReturnType<
  NonNullable<StudyWorkspace['playback']>['state']
>

/**
 * Carries out the learner's controls, one method for each, whether a pane's button, an editor command or a chat asked for it.
 *
 * The workspace builds one in a field initialiser with a host from {@link createReaderControlsHost}; `action` stays on the workspace as a one-line delegate.
 *
 * @example
 * private readonly readerControls = new ReaderControls(createReaderControlsHost(this))
 */
export class ReaderControls {
  /** What each control does; `fromPane` says that a pane's button asked for it. */
  private readonly handlers: Record<
    ReaderAction,
    (fromPane: boolean) => Thenable<unknown> | void
  > = {
    run: () =>
      this.controlRun(() => {
        throw new Error(
          'Ask your editor agent to prepare a study in the open repository.',
        )
      }),
    click: () =>
      this.controlRun(() => {
        const { record, service } = this.currentRun()
        return this.host.clickNextAction(service, record)
      }),
    continue: () => this.controlRun((displayed) => this.continueRun(displayed)),
    stop: () => this.controlRun(() => this.stopRun()),
    connect: () => this.host.controls.connect(),
    'return-current': async () => {
      // The learner's Return supersedes every test replay entry still waiting for its turn (Cycle 0052 task 12).
      this.host.supersedeReplayEntries()
      await this.host.returnCurrentSelection()
      await this.host.renewReceiptOfReturnedSource('learner')
    },
    'return-wiki': (fromPane) => this.returnToArticle(fromPane),
    'open-article': () => this.openArticle(),
    // A test replay's source is its recorded-source slot; the Study's own selection shows no article source (F156), so Focus source fronts the slot (F383).
    source: () =>
      this.host.testReplayHoldsComposition()
        ? this.host.focusNodeSourceSlot()
        : this.showSelectedSource(),
    'current-file': () => this.openCurrentFile(),
    'focus-app': (fromPane) => this.host.focusApplication(fromPane),
    'focus-context': () => this.focusExplanation(),
    'read-app': () => this.host.readStudyPane('app'),
    'read-source': () => this.host.readStudyPane('source'),
    'read-context': () => this.host.readStudyPane('context'),
    'enlarge-app': () => {
      if (!this.host.app)
        throw new Error('Open an application observation before enlarging it.')
      return this.host.enlargePresentationPanel(this.host.app)
    },
    'enlarge-context': () => {
      if (!this.host.contextPanel)
        throw new Error('Open a study explanation before enlarging it.')
      return this.host.enlargePresentationPanel(this.host.contextPanel)
    },
    outline: () =>
      this.host.executeEditorCommand('codebook.learningOutline.focus'),
    arrange: (fromPane) => this.host.restoreLayoutOfControl(fromPane),
    retry: () => this.retry(),
    'reload-recording': (fromPane) => this.reloadRecording(fromPane),
    'show-variables': () => this.showVariables(),
    'show-explanation': () => this.showExplanation(),
  }

  constructor(private readonly host: ReaderControlsHost) {}

  /**
   * Handles explicit learner input, preserving revision identity through awaits.
   * @param action - The control.
   * @param fromPane - A validated Study-pane action permits Return to hand focus to Wiki; a command preserves its native input.
   * @returns Once the control ended.
   * @throws While the presentation changes (except for Stop), and the control's own refusal.
   * @example await this.action('continue')
   */
  async action(action: ReaderAction, fromPane = false): Promise<void> {
    if (action !== 'stop') this.host.assertPresentationIdle()
    const { lifetime } = this.host
    this.host.assertLifetime(lifetime)
    await this.host.initialize()
    this.host.assertLifetime(lifetime)
    await this.handlers[action](fromPane)
  }

  /**
   * Runs one control of the live run at a time and tells a refusal on the control's line; called for Run, Click, Continue and Stop.
   * @param carryOut - The control, given the study the learner saw when they pressed it.
   * @throws While another control is pending, and whatever the control refused with.
   * @example await this.controlRun(() => this.stopRun())
   */
  private async controlRun(
    carryOut: (
      displayed: ReturnType<StudyWorkspace['message']>['model'],
    ) => Promise<unknown> | void,
  ): Promise<void> {
    if (this.host.busy)
      throw new Error('A study control request is already pending.')
    const displayed = this.host.message().model
    const control = Symbol('study control')
    this.host.busy = control
    this.host.publish()
    try {
      await carryOut(displayed)
      this.host.errors.delete('control')
      // A live-run action that succeeded also answers an earlier refused replay control, as it did while both shared one key.
      this.host.errors.delete('replay-control')
    } catch (error) {
      this.host.report('control', error)
      throw error
    } finally {
      // A Click that waited for the learner ended its section already: a Stop admitted meanwhile keeps its own.
      if (this.host.busy === control) this.host.busy = undefined
      await this.host.refresh()
      this.host.publish()
    }
  }

  /** Names the run a control acts on. @throws When only saved history is open: reading it never starts a run. @example const { record, service } = this.currentRun() */
  private currentRun(): { service: StudyService; record: StudyRecord } {
    const { service } = this.host,
      record = this.host.currentRecord()
    if (!service || !record)
      throw new Error(
        'No current runtime. Reading saved history never starts one.',
      )
    return { service, record }
  }

  /**
   * Continues the run from the pause the learner has inspected.
   * @param displayed - The study the learner saw.
   * @throws When the current pause is not drawn yet, or the shown moment is no current pause.
   * @example await this.continueRun(this.host.message().model)
   */
  private continueRun(
    displayed: ReturnType<StudyWorkspace['message']>['model'],
  ): Promise<unknown> {
    const { service } = this.currentRun(),
      { lastRendered } = this.host
    const isPauseDrawn =
      this.host.liveComposition ||
      (lastRendered?.revision === this.host.revision &&
        lastRendered.snapshotUri === displayed.observation?.snapshotUri)
    if (
      !this.host.sourceReady() ||
      !displayed.continueArguments ||
      !isPauseDrawn
    )
      throw new Error('Inspect the current pause before continuing.')
    return service.continue(displayed.continueArguments)
  }

  /** Stops the run and saves what it left. @example await this.stopRun() */
  private async stopRun(): Promise<void> {
    const { record, service } = this.currentRun()
    await service.stop({ instanceId: service.instanceId, runId: record.id })
    await this.host.checkpointStoppedRun(service, record)
  }

  /**
   * Returns to the Wiki article the study was opened from.
   * @param fromPane - Whether a pane's button asked, which hands the focus to the Wiki.
   * @throws When the shown study was not opened from an article.
   * @example await this.returnToArticle(true)
   */
  private async returnToArticle(fromPane: boolean): Promise<void> {
    if (
      !this.host.controls.returnToRepository ||
      !this.host.repositoryOrigin ||
      this.host.repositoryOrigin.studyId !== this.host.selection.studyId
    )
      throw new Error('No article return location exists for this study.')
    const origin = this.host.repositoryOrigin,
      { lifetime } = this.host,
      selectionRevision = this.host.readerSelectionRevision,
      refusalsBefore = this.host.controlRefusals
    await this.host.controls.returnToRepository(origin.selection, !fromPane)
    // A successful current Return answers its earlier refusal without clearing another operation's newer error.
    if (
      this.host.opened &&
      this.host.lifetime === lifetime &&
      this.host.readerSelectionRevision === selectionRevision &&
      this.host.repositoryOrigin === origin &&
      this.host.controlRefusals === refusalsBefore &&
      this.host.errors.delete('control')
    )
      this.host.publish()
  }

  /** Opens the Wiki article a study explains. @throws When no study with an article is shown. @example await this.openArticle() */
  private openArticle(): Promise<void> {
    const study = this.host.selectedStudy()
    if (!this.host.controls.openArticle || !study)
      throw new Error('Configured article unavailable.')
    const { bookId, revision, nodeId } = study.configuration.book
    return this.host.controls.openArticle({
      bookId,
      revision,
      nodeId,
      anchorIndex: 0,
    })
  }

  /**
   * Loads the shown recording again. A recording whose Application stands behind another tab is loaded into a layout that would cover it again, so the Restore the status line names comes first.
   * A Restore that was refused leaves the tab in front of the Application: the load would end behind it or idle, so the refusal stays shown as the layout line and the learner's next press loads.
   * @param fromPane - Whether a pane's button asked.
   * @example await this.reloadRecording(true)
   */
  private async reloadRecording(fromPane: boolean): Promise<void> {
    if (
      (await this.host.restoreLayoutOfCoveredApplication(fromPane)) !==
      'still-covered'
    )
      await this.host.reloadShownRecording()
  }

  /** Shows the source of the selection again and takes its column into the layout receipt. @example await this.showSelectedSource() */
  private async showSelectedSource(): Promise<void> {
    await this.host.renderSelection(false)
    await this.host.renewReceiptOfReturnedSource('learner')
  }

  /** Gives the explanation the keyboard: the Learning summary, or the Study pane, which a Study composition that lost it (closed, or to an earlier Live composition) gets back (F208). @example await this.focusExplanation() */
  private focusExplanation(): Promise<void> | void {
    if (this.host.summaryComposition) return this.host.showLearningSummary()
    if (!this.host.contextPanel && !this.host.liveComposition)
      return this.host.open()
    this.host.revealPane(this.host.contextPanel, undefined, false)
  }

  /** Opens the explanation that waited for the learner's guess, and with it the values the debugger held back at the moment the replay opened at. @example await this.showExplanation() */
  private async showExplanation(): Promise<void> {
    const areValuesHeld = this.host.heldExplanation.show(
      this.host.shownReplayFigures(),
    )
    this.host.publish()
    if (areValuesHeld) await this.host.showHeldValues()
  }

  /** Opens Run and Debug with the recorded values: one click replaces opening Run and Debug, expanding Variables and expanding its first scope by hand. @example await this.showVariables() */
  private async showVariables(): Promise<void> {
    this.host.isShowingNativeVariables = true
    try {
      await this.host.showNativeVariables()
    } finally {
      this.host.isShowingNativeVariables = false
    }
  }

  /**
   * Opens the workspace file of the shown source beside it, and tells when it differs from the capture.
   * @example await this.openCurrentFile()
   */
  private async openCurrentFile(): Promise<void> {
    const study = this.host.selectedStudy(),
      { lifetime } = this.host
    const path =
      study !== undefined
        ? join(
            this.host.repositorySources!.workspace,
            configuredObservationPosition(
              study,
              this.host.message().model.observation?.id,
            ).path,
          )
        : this.host.baselines![
            this.host.message().model.selectedItem.participant
          ].path
    const document = await vscode.workspace.openTextDocument(
      vscode.Uri.file(path),
    )
    this.host.assertLifetime(lifetime)
    if (
      normalizeNativeSourceText(document.getText()) !==
      normalizeNativeSourceText(this.host.message().model.source.text)
    )
      this.host.report(
        'source',
        new Error(
          'Current file differs from the selected captured source. The captured document remains unchanged.',
        ),
      )
    await this.host.showTextDocumentNoted(document, {
      viewColumn: vscode.ViewColumn.Beside,
      preview: false,
    })
  }

  /**
   * Reads and writes the storage again and presents the selection anew (Retry storage / refresh).
   * @throws While an understanding is being written.
   * @example await this.retry()
   */
  private async retry(): Promise<void> {
    if (this.host.saving)
      throw new Error('Wait for the pending understanding write.')
    const failedRecordedSource =
      this.host.recordingActive && this.host.errors.has('reader')
        ? this.host.playback?.state()
        : undefined
    this.host.saving = true
    this.host.publish()
    try {
      // Source, personal progress and captured history recover independently; one unavailable input cannot block the others.
      await this.host.readBaselines().catch(() => undefined)
      await this.host.refreshCitations(true)
      // A study whose files the learner removed by hand is forgotten before the ledger is read and the selection written.
      const ledgerCleaned = await this.host.forgetStudiesRemovedByHandOrReport()
      await this.retryArchives(ledgerCleaned)
      await this.retryProgress()
    } finally {
      this.host.saving = false
      this.host.publish()
    }
    this.host.lastApplicationKey = undefined
    this.host.lastOutlineSelection = undefined
    await this.host.refresh()
    await this.presentAgain(failedRecordedSource)
  }

  /**
   * Writes the archives that wait and reads the library again; the first storage step of {@link retry}.
   * The archives are written before the selection: the library refuses a selection that names a study without its archive, and the study of a run whose archive could not be saved has none until this step writes it.
   * A failed write of an archive keeps the line of its own place, also when a forced checkpoint awaited it; the other steps' failures go to the `archive` line.
   * A forced checkpoint's write that {@link StudyWorkspace.persistArchive} ends with {@link StudyRemovedWithItsRecordingError} (the study left with its recording) throws nothing and records no failure here, so {@link StudyWorkspace.isReportedArchiveWriteFailure} is false for it: the study is forgotten and no line is told for it. Only a failure that {@link StudyWorkspace.persistArchive} did not report (a capture that changed, the list, the reconcile, the read of the selection) goes to the `archive` line.
   * @param ledgerCleaned - Whether the ledger forgot every study removed by hand; the line of one that could not be cleaned stays, although the later steps succeeded.
   * @example await this.retryArchives(true)
   */
  private async retryArchives(ledgerCleaned: boolean): Promise<void> {
    this.host.lastReportedArchiveWriteFailure = undefined
    let isArchiveWriteFailed = false
    try {
      for (const id of this.host.pendingArchives.keys())
        await this.host.persistArchive(id).catch((error: unknown) => {
          isArchiveWriteFailed = true
          throw error
        })
      // Historical interpretations remain writable after a later run becomes current.
      if (this.host.service)
        for (const record of this.host.service.records.values())
          await this.host.checkpoint(this.host.service, record, true)
      await this.host.library!.reconcile()
      this.host.catalog = await this.host.library!.list()
      if (this.host.nodeHistoryRepository) {
        await this.host.listNodeHistoryCatalog(this.host.nodeHistoryRepository)
        this.host.invalidateHandRemovedNodeSaves(
          this.host.nodeHistoryRepository,
        )
        await this.host.retireHandRemovedOpenNodeHistory(
          this.host.nodeHistoryRepository,
        )
      }
      // Room made without a removal of this reader (files removed by hand) answers a run the full library refused.
      await this.host.answerRefusedRunIfRoom(
        await this.host.combinedLibraryUsage(),
      )
      if (ledgerCleaned) {
        this.host.errors.delete('archive')
        if (!this.host.hasUnsavedHistory())
          this.host.errors.delete('history-not-saved')
      }
      if (this.host.selection.studyId)
        await this.readSelectedArchive(this.host.selection.studyId)
    } catch (error) {
      // A write of a waiting archive keeps the line of its own place, in the one sentence; a write {@link StudyWorkspace.persistArchive} reported already keeps its line as it is.
      if (isArchiveWriteFailed) this.host.reportUnsavedHistory(error)
      // A write a forced checkpoint awaited has reported that line already ({@link StudyWorkspace.persistArchive}); only another step's failure is the `archive` line's.
      else if (!this.host.isReportedArchiveWriteFailure(error))
        this.host.report('archive', error)
    }
  }

  /** Reads the selected study's archive again; Retry may finish after navigation, so only the unchanged selection accepts it. @example await this.readSelectedArchive(studyId) */
  private async readSelectedArchive(studyId: StudyId): Promise<void> {
    const { revision } = this.host
    const archive = await this.host.readSavedArchive(studyId)
    if (
      this.host.selection.studyId === studyId &&
      this.host.revision === revision &&
      archive.id !== this.host.activeArchive?.id
    )
      this.host.selectedArchive = archive
  }

  /** Reads the learner's progress again and writes the decision and the selection that wait; the second storage step of {@link retry}. @example await this.retryProgress() */
  private async retryProgress(): Promise<void> {
    try {
      this.host.progress = await this.host.library!.readProgress()
      // Preserve the original item/version even when the learner has since selected another item.
      if (this.host.pendingDecision) {
        this.host.progress = await this.host.library!.decide(
          this.host.pendingDecision,
        )
        this.host.pendingDecision = undefined
      }
      await this.host.library!.select(this.host.selection)
      this.host.errors.delete('progress')
    } catch (error) {
      this.host.reportRefusedSelectionOnce(error)
    }
  }

  /**
   * Presents what the reader shows once more after the storage was read: the failed moment of a recording, the moment of a test replay, a recording that did not load, or the selected source; the last step of {@link retry}.
   * @param failedRecordedSource - The recording's state when its source had failed at the press.
   * @example await this.presentAgain(undefined)
   */
  private async presentAgain(
    failedRecordedSource: PlaybackState | undefined,
  ): Promise<void> {
    const { playback } = this.host,
      seek = this.failedSeekOf(failedRecordedSource)
    if (playback && seek) {
      playback.command(seek)
      await playback.presentationsEnded()
      await playback.saved()
      return
    }
    const history = this.host.selectedNodeHistory,
      sequence = this.host.selectedNodeHistorySequence
    if (history && sequence !== undefined && this.hasFailedReplayMoment()) {
      try {
        // Play keeps its state and a debugger the learner stopped stays stopped; a debugger that fails to start again updates its own row instead of failing the Retry.
        await this.host.requestNodeHistoryEvent(history, sequence, {
          keepOpenWithoutDebugger: true,
          keepStoppedDebugger: true,
          keepSavedPlace: true,
          publish: false,
        })
      } catch (error) {
        this.host.report('replay-debugger', error)
      }
      this.host.publish()
      return
    }
    // A same-study Reload whose recording did not load still shows its browser replay: Retry loads that recording again, as its Reload does, and renders no Study selection under the replay (Cycle 0052 task 32).
    if (!this.host.recordingActive && this.host.browserReplayShown())
      await this.host.reloadShownRecording()
    else await this.host.renderSelection(true, true)
  }

  /**
   * Names the seek that presents a failed recorded source again. Retry owns only the same failed source presentation; a newer recording or control keeps its intent.
   * @param failed - The recording's state when its source had failed at the press.
   * @returns The seek to the moment that failed, or `undefined` when nothing failed or the recording moved on.
   * @example this.failedSeekOf(undefined) // => undefined
   */
  private failedSeekOf(failed: PlaybackState | undefined):
    | {
        action: 'seek'
        studyId: StudyId
        expectedRevision: number
        positionMs: number
      }
    | undefined {
    const state = this.host.playback?.state()
    if (
      state?.readiness !== 'failed' ||
      !state.studyId ||
      state.requestedMs === undefined ||
      failed?.studyId !== state.studyId ||
      failed.revision !== state.revision
    )
      return undefined
    return {
      action: 'seek',
      studyId: state.studyId,
      expectedRevision: state.revision,
      positionMs: state.requestedMs,
    }
  }

  /**
   * Says whether Retry shows the selected test replay's moment again: a selected test replay's surfaces change only through its own selection (EN9), so Retry reopens a recorded-source slot that could not open or starts a debugger that could not start. A browser replay that holds the reader keeps its own Retry, as every test replay move refuses during it.
   * Only the replay's own rows are answered by showing its moment again; the layout, Application and reader rows keep the render (F167, D43).
   * @returns `true` while one of the replay's rows is told.
   * @example this.hasFailedReplayMoment()
   */
  private hasFailedReplayMoment(): boolean {
    return (
      !this.host.recordingActive &&
      (this.host.errors.has('history-source') ||
        this.host.errors.has('replay-debugger'))
    )
  }
}
