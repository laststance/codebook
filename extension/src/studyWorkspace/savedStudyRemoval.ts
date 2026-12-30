import { join } from 'node:path'

import * as vscode from 'vscode'

import {
  AGENT_STORAGE_DIRECTORY,
  NODE_TEST_PROFILE,
  STUDY_REMOVAL_REFUSALS,
  STUDY_REMOVAL_REFUSALS_WITHOUT_TRASH,
  STUDY_REMOVAL_WITHOUT_TRASH_MESSAGE,
} from '../constants'
import type { StudyId } from '../domainTypes'
import type {
  LearningLibrary,
  NamedUnconfirmedWriters,
  StudyRemoval,
  UnconfirmedWriterRule,
} from '../learningLibrary'
import type {
  NodeHistoryRepository,
  NodeHistoryProfile,
} from '../nodeHistoryRepository'
import {
  NODE_HISTORY_PROFILES,
  isNodeHistoryProfile,
} from '../nodeHistoryRepository'
import type { NodeHistorySummary } from '../nodeHistorySummary'
import type { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import type { RetainedStudy } from '../retainedStudySchemas'
import type { StudyRecord, StudyRemovalExclusion } from '../service'
import type { StudyCatalogEntry } from '../studySchemas'
import type { StudyWorkspace } from '../studyWorkspace'
import { STUDY_UI_OPTIONS } from '../ui/constants'
import type { StudyFilesCopied, StudyRemovalView } from '../ui/studyHtml'
import { evidenceInUseElsewhere } from '../utils/evidenceInUseElsewhere'
import type { StudyRemovalAvailability } from '../utils/fullLibraryMessage'
import { initialStudyRemovalAvailability } from '../utils/initialStudyRemovalAvailability'
import { isFromNewerCodebook } from '../utils/isFromNewerCodebook'
import { libraryHasRoom } from '../utils/libraryHasRoom'
import { sanitizeCause } from '../utils/sanitizeCause'
import { savedStudyIdentityLine } from '../utils/savedStudyIdentityLine'
import { studyEvidenceDirectory } from '../utils/studyEvidenceDirectory'
import {
  nodeReplayRecordingRefusal,
  nodeReplayRemovalRefusal,
  studyRemovalMessages,
} from '../utils/studyRemovalMessages'
import { thrownMessage } from '../utils/thrownMessage'
import { unconfirmedWritersInLocalTime } from '../utils/unconfirmedWritersInLocalTime'

import type { SavedStudyRemovalHost } from './savedStudyRemovalHost'

/**
 * Which of the two stores a saved study to delete or to copy stands in: `browser` for a page's recording, `node` for the history of any other run, a Rust or a PHP test's too.
 * Made by the Study pane for the chosen study ({@link studyClient}), or by {@link SavedStudyRemoval.resolveRemovalTarget} when the caller does not know it.
 * @example 'node' // the replay of a `rust-test` run
 */
export type RemovedStudyKind = 'browser' | 'node'

/** Snapshot of workspace lifecycle and debugger ownership taken before deleting a non-browser replay so post-deletion transitions abort cleanly if the reader closes, moves on, opens a browser Recording, or returns to Live. */
export type NonBrowserRemovalTransitionGuard = {
  readonly lifetime: number
  readonly choiceGeneration: number
  historyRequest: number
  readonly retiredDebugger: StudyWorkspace['replayDebuggers']['current']
}

/**
 * Moves a saved study or replay to the Trash: it names the target, asks the learner, holds every write of that study while its files move, and shows the neighbour or the outcome.
 *
 * {@link StudyWorkspace} calls it for Delete in the Study pane and in the Learning Library, for files the learner removed by hand, and when a run was refused for lack of room. It alone writes the state of a removal; the selection stays the workspace's.
 *
 * @example
 * private readonly savedStudyRemoval = new SavedStudyRemoval(createSavedStudyRemovalHost(this))
 */
export class SavedStudyRemoval {
  constructor(private readonly host: SavedStudyRemovalHost) {}

  /** The learner's last removal of a saved study, from its confirmation dialog to its outcome; while it is `moving`, its study is neither written nor opened. */
  studyRemoval?: StudyRemovalView
  /** Settles, without a rejection, once the files of the study a confirmed removal is taking to the Trash have moved or stayed (the removal left `moving`); a {@link StudyWorkspace.checkpoint} of that study waits for it, not for the study shown afterwards. */
  studyMove?: Promise<void>
  /** Settles {@link studyMove}; called when the removal's outcome is settled and again when the removal ends. */
  private releaseStudyMove?: () => void
  /** Counts the completed removals that still show the study that follows; an entry chosen meanwhile does not retire the outcome line the learner has not read yet. */
  private removalFollowersShowing = 0
  /** The current run when the last removal ended; a later run retires that removal's outcome line. */
  private studyRemovalRunId?: string
  /** The number the asking pane gave the delete request whose removal is in progress or was answered last; absent for a request without a number. */
  private studyRemovalRequest?: number
  /** Whether {@link removeSavedStudy} has taken a delete request and not ended it yet; set before its first `await`, so a second request delivered in the same turn is refused before {@link askStudyRemoval} marks the removal `confirming`. */
  private studyRemovalTaken = false
  /** Settles, without a rejection, when the first check of the delete request that is taken has ended (see {@link studyRemovalTaken}); a request for a study's files in a window without a Trash waits for it instead of being dropped. `undefined` while no request is being checked. */
  private studyRemovalCheck?: Promise<void>
  /** The refused run for which a removal made room; its "did not start" line is no longer shown. */
  answeredRunRefusalId?: string

  /** Says whether a removal is waiting for its confirmation or moving files; only one removal runs at a time. @example if (this.studyRemovalInProgress()) return */
  private studyRemovalInProgress(): boolean {
    const status = this.studyRemoval?.status
    return status === 'confirming' || status === 'moving'
  }

  /** Says whether a delete request must return without effect: another one is being checked ({@link studyRemovalTaken}), waits for its confirmation or moves files; asked by {@link removeSavedStudy} before its first `await`. @example if (this.studyRemovalTakenOrInProgress()) return */
  private studyRemovalTakenOrInProgress(): boolean {
    return this.studyRemovalTaken || this.studyRemovalInProgress()
  }

  /** Lets {@link StudyWorkspace.checkpoint} skip a study before any capture: one on its way to the Trash, or one whose material is already saved unless the checkpoint is forced. @example if (this.skipsCheckpoint(id, signature, force)) return */
  skipsCheckpoint(
    studyId: StudyId,
    signature: string,
    force: boolean,
  ): boolean {
    return (
      this.host.movingStudyId() === studyId ||
      (!force && this.host.archiveSignatures.get(studyId) === signature)
    )
  }

  /**
   * Says whether this window's last write of a study succeeded with this material and no write of it is waiting or running; called by {@link StudyWorkspace.retire} before its forced checkpoint.
   * A forced checkpoint of such a study would capture the same content again and change only its `savedAt`, which the Saved studies list prints and sorts by.
   * @param studyId - The study a checkpoint is asked for.
   * @param signature - The material signature of its run now.
   * @returns `true` only for a receipt of this window that says `saved` for the same signature, with nothing pending.
   * @example if (this.isSavedUnchanged(id, signature)) continue
   */
  isSavedUnchanged(studyId: StudyId, signature: string): boolean {
    const receipt = this.host.historyReceipts.get(studyId)
    return (
      receipt?.status === 'saved' &&
      receipt.signature === signature &&
      this.hasNoArchiveWriteOutstanding(studyId)
    )
  }

  /**
   * Says whether this window has no write of a study waiting or running; asked by {@link isSavedUnchanged} once the receipt says `saved` for the same material.
   * @param studyId - The study a checkpoint is asked for.
   * @returns `true` when neither a pending archive nor a running write of that study exists.
   * @example this.hasNoArchiveWriteOutstanding(studyId) // => false while its archive is being written
   */
  private hasNoArchiveWriteOutstanding(studyId: StudyId): boolean {
    return (
      !this.host.pendingArchives.has(studyId) &&
      !this.host.archiveWrites.has(studyId)
    )
  }

  /**
   * Settles for {@link StudyWorkspace.checkpoint} what becomes of a capture, or of its failure, that ended while a confirmed removal of its study is in progress: waits until the files are settled, then lets {@link StudyWorkspace.discardsCapture} judge it.
   * A checkpoint the removal itself waits for cannot wait in turn (each would wait for the other for ever). Its capture is kept: {@link StudyWorkspace.persistArchive} leaves it unwritten while the study is moving, and the removal drops it when something moved ({@link StudyWorkspace.forgetRemovedStudy}) or writes it when nothing did ({@link resumeHeldBackWrite}).
   * @param studyId - The study the checkpoint captured.
   * @param record - The run of that study.
   * @param isAwaitedByRemoval - Whether the removal waits for the checkpoint's caller, see {@link StudyWorkspace.checkpoint}.
   * @returns Whether the capture was dropped.
   * @example if (await this.dropsCaptureAfterMove(id, record, false)) return
   */
  async dropsCaptureAfterMove(
    studyId: StudyId,
    record: StudyRecord,
    isAwaitedByRemoval: boolean,
  ): Promise<boolean> {
    if (this.host.movingStudyId() === studyId) {
      if (isAwaitedByRemoval) return false
      await this.studyMove
    }
    return this.host.discardsCapture(studyId, record)
  }

  /**
   * Finds this window's run that still holds its saved study: one that goes on, or that nobody released and whose history is not sealed.
   * A run whose program has ended and whose sealed history is listed holds nothing more, although the chat has not called `codebook_stop` yet: the learner sees "Recording finished" and no run to stop, so {@link releaseOverRunOf} releases it when they delete its replay.
   * @returns The run; `undefined` when every saved study can be removed as far as runs go.
   * @example this.unstoppedRun() // => undefined once the Bash script has ended and its replay is listed
   */
  unstoppedRun(): StudyRecord | undefined {
    if (!this.host.service) return undefined
    return [...this.host.service.records.values()].find(
      (record) => !record.stopped && !this.isOverWithSealedHistory(record),
    )
  }

  /**
   * Says whether a run without a page is over with a history that is sealed on disk; asked by {@link unstoppedRun}. A browser run seals its recording only as it is released, so it never is.
   * @param record - A run of this window.
   * @example this.isOverWithSealedHistory(bashRecord) // => false while the script stands at a stop
   */
  private isOverWithSealedHistory(record: StudyRecord): boolean {
    const { profile } = record,
      service = this.host.service
    if (!service || !isNodeHistoryProfile(profile)) return false
    const isSealed = this.nodeHistoryCatalogFor(profile).some(
      (history) =>
        history.studyId === `${service.instanceId}_${record.id}` &&
        history.status !== 'recording',
    )
    if (!isSealed) return false
    const { state } = service.state(record)
    return STUDY_UI_OPTIONS.overRunStates.some((over) => over === state)
  }

  /**
   * Releases a run that is over before the learner's delete moves its replay, as `codebook_stop` does; called by {@link moveNonBrowserReplay} after the learner confirmed.
   * A release that fails is reported and does not stop the delete: the history is sealed, and the run stays for Stop to try again.
   * @param studyId - The replay's study id.
   * @param profile - Its profile; a run of another profile that shares the id is left alone.
   * @example await this.releaseOverRunOf(studyId, 'bash-script')
   */
  private async releaseOverRunOf(
    studyId: StudyId,
    profile: NodeHistoryProfile,
  ): Promise<void> {
    const record = this.recordOfStudy(studyId)
    if (!this.host.service || record?.profile !== profile || record.stopped)
      return
    try {
      await this.host.service.stop({
        instanceId: this.host.service.instanceId,
        runId: record.id,
      })
    } catch (error) {
      this.host.report('control', error)
    }
  }

  /** Names the saved study of this window's run that has not stopped; that study cannot be removed. @example this.unstoppedStudyId() // => 'instance_run' while a run is live */
  unstoppedStudyId(): StudyId | undefined {
    const unstopped = this.unstoppedRun()
    return unstopped && this.host.service
      ? `${this.host.service.instanceId}_${unstopped.id}`
      : undefined
  }

  /**
   * Retires the outcome line of a finished removal when the learner chooses another entry or a run starts; a removal that is still confirming or moving is kept.
   * @returns Whether a line was retired, so the caller knows to publish.
   * @example if (this.dismissStudyRemoval()) this.host.publish()
   */
  dismissStudyRemoval(): boolean {
    if (
      !this.studyRemoval ||
      this.studyRemovalInProgress() ||
      this.removalFollowersShowing > 0
    )
      return false
    this.studyRemoval = undefined
    return true
  }

  /** Retires a finished removal's outcome line once another run than the one it ended under is current; called on every reader refresh. @example this.retireRemovalOutcomeOfEarlierRun(this.host.currentRecord()?.id) */
  retireRemovalOutcomeOfEarlierRun(currentRunId?: string): void {
    if (currentRunId === this.studyRemovalRunId) return
    if (this.dismissStudyRemoval()) this.host.publish()
  }

  /**
   * Returns the listed catalog summaries for one non-browser history profile.
   * Called by {@link resolveRemovalTarget} and {@link listedStudyCount} so all profiles stay in one table.
   * @param profile - Exact non-browser history profile.
   * @returns Listed summaries of that profile.
   */
  nodeHistoryCatalogFor(
    profile: NodeHistoryProfile,
  ): readonly NodeHistorySummary[] {
    const catalogs: Record<NodeHistoryProfile, readonly NodeHistorySummary[]> =
      {
        'node-test': this.host.nodeHistoryCatalog,
        'node-server': this.host.nodeServerHistoryCatalog,
        'chrome-extension': this.host.nodeExtensionHistoryCatalog,
        'node-script': this.host.nodeScriptHistoryCatalog,
        'rust-test': this.host.nodeRustTestHistoryCatalog,
        'rust-bin': this.host.nodeRustBinHistoryCatalog,
        'swift-test': this.host.nodeSwiftTestHistoryCatalog,
        'bash-script': this.host.nodeBashScriptHistoryCatalog,
        'php-test': this.host.nodePhpTestHistoryCatalog,
      }
    return catalogs[profile]
  }

  /** Reports whether the reader currently displays the exact `(profile, studyId)` non-browser replay. */
  isSelectedNodeHistory(
    profile: NodeHistoryProfile,
    studyId: StudyId,
  ): boolean {
    return (
      this.host.selectedNodeHistory?.header.studyId === studyId &&
      this.host.selectedNodeHistoryProfile() === profile
    )
  }

  /**
   * Resolves a removal or file-listing target to an exact browser study or profile-bound non-browser replay.
   * When `profile` is omitted, delegates to {@link resolveOmittedProfileTarget} so duplicate `studyId` entries across stores are refused as `ambiguous`.
   * @param studyId - Target study id.
   * @param profile - Optional non-browser profile from the pane.
   * @returns Resolved target, `ambiguous`, or `missing`.
   */
  resolveRemovalTarget(
    studyId: StudyId,
    profile?: NodeHistoryProfile,
    targetKind?: RemovedStudyKind,
  ):
    | { kind: 'browser'; entry: StudyCatalogEntry }
    | { kind: 'node'; profile: NodeHistoryProfile; summary: NodeHistorySummary }
    | { kind: 'ambiguous' }
    | { kind: 'missing' } {
    if (targetKind === 'browser') {
      if (profile) return { kind: 'missing' }
      const browser = this.host.catalog.find((entry) => entry.id === studyId)
      return browser ? { kind: 'browser', entry: browser } : { kind: 'missing' }
    }
    if (!profile)
      return this.resolveOmittedProfileTarget(studyId, targetKind !== 'node')
    const summary = this.nodeHistoryCatalogFor(profile).find(
      (candidate) => candidate.studyId === studyId,
    )
    return summary ? { kind: 'node', profile, summary } : { kind: 'missing' }
  }

  /** Resolves a removal target when `profile` is omitted, excluding browser studies when `includeBrowser` is `false` (`targetKind: 'node'`), and refusing any `studyId` held by more than one catalog or store. */
  private resolveOmittedProfileTarget(
    studyId: StudyId,
    includeBrowser: boolean,
  ):
    | { kind: 'browser'; entry: StudyCatalogEntry }
    | { kind: 'node'; profile: NodeHistoryProfile; summary: NodeHistorySummary }
    | { kind: 'ambiguous' }
    | { kind: 'missing' } {
    if (
      this.host.nodeHistoryRepository?.resolveUnique(studyId).status ===
      'ambiguous'
    )
      return { kind: 'ambiguous' }
    const browser = includeBrowser
      ? this.host.catalog.find((entry) => entry.id === studyId)
      : undefined
    const nodeMatches = NODE_HISTORY_PROFILES.flatMap((candidateProfile) => {
      const summary = this.nodeHistoryCatalogFor(candidateProfile).find(
        (candidate) => candidate.studyId === studyId,
      )
      return summary ? [{ profile: candidateProfile, summary }] : []
    })
    const total = (browser ? 1 : 0) + nodeMatches.length
    if (total === 0) return { kind: 'missing' }
    if (total > 1) return { kind: 'ambiguous' }
    return nodeMatches.length === 1
      ? { kind: 'node', ...nodeMatches[0]! }
      : { kind: 'browser', entry: browser! }
  }

  /**
   * Says why a saved study or non-browser replay cannot be removed right now; checked before and after confirmation.
   * @param studyId - The entry the learner chose in Saved studies.
   * @param profile - Exact non-browser profile when known from the pane.
   * @returns The refusal sentence, or `undefined` when the entry can be removed or listed.
   */
  private studyRemovalRefusal(
    studyId: StudyId,
    profile?: NodeHistoryProfile,
    targetKind?: RemovedStudyKind,
  ): string | undefined {
    const sentences =
      this.host.studyRemovalAvailability() === 'no-trash'
        ? STUDY_REMOVAL_REFUSALS_WITHOUT_TRASH
        : STUDY_REMOVAL_REFUSALS
    const target = this.host.resolveRemovalTarget(studyId, profile, targetKind)
    if (target.kind === 'ambiguous') return sentences.ambiguousStudyId
    if (target.kind === 'node')
      return this.nodeReplayRemovalPrecheck(target.profile, target.summary)
    const unstopped = this.unstoppedRun()
    const browserLiveMatches =
      this.unstoppedStudyId() === studyId &&
      (!unstopped || !isNodeHistoryProfile(unstopped.profile))
    const refusals: [applies: boolean, sentence: string][] = [
      [this.studyOpening(), sentences.studyOpening],
      [target.kind === 'missing', sentences.unavailable],
      [
        target.kind === 'browser' && target.entry.format === 'newer',
        sentences.newerFormat,
      ],
      [browserLiveMatches, sentences.runNotStopped],
      [this.recordingOpenOrOpening(), sentences.recordingOpen],
    ]
    return refusals.find(([applies]) => applies)?.[1]
  }

  /**
   * Checks whether a non-browser replay can be deleted or have its files listed right now.
   * Allows deleting the currently open replay (retired cleanly after confirmation), while still refusing while another entry is opening, while this replay's run still records, or while browser Recording is open.
   * @param profile - Non-browser profile of the replay.
   * @param summary - Listed summary of the replay.
   * @returns Refusal sentence, or `undefined` when eligible.
   */
  private nodeReplayRemovalPrecheck(
    profile: NodeHistoryProfile,
    summary: NodeHistorySummary,
  ): string | undefined {
    const withoutTrash = this.host.studyRemovalAvailability() === 'no-trash'
    const sentences = withoutTrash
      ? STUDY_REMOVAL_REFUSALS_WITHOUT_TRASH
      : STUDY_REMOVAL_REFUSALS
    if (this.studyOpening()) return sentences.studyOpening
    if (isFromNewerCodebook(summary)) return sentences.newerFormat
    const record = this.recordOfStudy(summary.studyId)
    const liveRunMatches =
      this.unstoppedStudyId() === summary.studyId && record?.profile === profile
    if (summary.status === 'recording' || liveRunMatches)
      return nodeReplayRecordingRefusal(profile, withoutTrash)
    if (this.recordingOpenOrOpening()) return sentences.recordingOpen
    return undefined
  }

  /** Key used in {@link StudyWorkspace.listedStudyFiles} and `message.studyFiles` so non-browser entries never collide with browser studies or other profiles sharing a study id. */
  studyFilesKey(studyId: StudyId, profile?: NodeHistoryProfile): string {
    return profile ? `${profile}:${studyId}` : studyId
  }

  /** Says whether a saved study or a Node test history the learner chose is still opening; until it is shown, a removal's neighbour and a delete request give way to it. @example if (this.studyOpening()) return */
  studyOpening(): boolean {
    return (
      this.host.pendingHistory !== undefined ||
      this.host.pendingNodeHistory !== undefined
    )
  }

  /** Says whether Recording is open (a loaded recording, or a same-study Reload that is loading or failed: {@link StudyWorkspace.browserReplayShown}), or an accepted open is still loading: the controller reports the load from the moment it accepts the open, before the reader marks Recording as active. @example if (this.recordingOpenOrOpening()) return STUDY_REMOVAL_REFUSALS.recordingOpen */
  private recordingOpenOrOpening(): boolean {
    // A same-study Reload whose load failed still shows its browser replay, whose Reload and Retry need its study (Cycle 0052 task 33).
    return (
      this.host.browserReplayShown() ||
      this.host.playback?.state().readiness === 'loading'
    )
  }

  /**
   * Adds the number of the delete request a removal state answers, so the asking pane tells its own answer from an earlier one with the same words; called for every state the reader publishes.
   * @param view - The removal state without a request number.
   * @returns The state with `request` when the pane numbered its request, otherwise the state as it is.
   * @example this.withRemovalRequest({ status: 'refused', studyId, text }) // => { status: 'refused', studyId, text, request: 2 }
   */
  private withRemovalRequest(view: StudyRemovalView): StudyRemovalView {
    return this.studyRemovalRequest === undefined
      ? view
      : { ...view, request: this.studyRemovalRequest }
  }

  /** Publishes a removal's outcome with its request number and remembers the run it ended under, so a later run retires the line. @example this.settleStudyRemoval({ status: 'refused', studyId, text }) */
  settleStudyRemoval(outcome: StudyRemovalView): void {
    this.studyRemoval = this.withRemovalRequest(outcome)
    this.studyRemovalRunId = this.host.currentRecord()?.id
    // The files are settled; a checkpoint that waited for them goes on.
    this.releaseStudyMove?.()
    this.host.publish()
  }

  /**
   * Refuses a removal that cannot run right now and shows the sentence under the delete button.
   * @returns Whether the removal was refused.
   * @example if (this.refuseStudyRemoval(studyId, profile)) return
   */
  private refuseStudyRemoval(
    studyId: StudyId,
    profile?: NodeHistoryProfile,
    targetKind?: RemovedStudyKind,
  ): boolean {
    const refusal = this.studyRemovalRefusal(studyId, profile, targetKind)
    if (!refusal) return false
    const target = this.host.resolveRemovalTarget(studyId, profile, targetKind)
    const resolvedProfile = target.kind === 'node' ? target.profile : profile
    this.settleStudyRemoval({
      status: 'refused',
      studyId,
      ...(resolvedProfile ? { profile: resolvedProfile } : {}),
      text: refusal,
    })
    return true
  }

  /**
   * Tells whether this window can remove a saved study: what the attached service recorded, or what the window itself says while no service is attached; read for every full-library refusal, every delete request and every Study message.
   * @returns `no-trash` in a WSL remote window, `trash-refused` after the Trash refused a move in this session (until a later removal moves its study), otherwise `available`.
   * @example if (this.studyRemovalAvailability() === 'no-trash') return
   */
  studyRemovalAvailability(): StudyRemovalAvailability {
    return (
      this.host.service?.studyRemovalAvailability ??
      initialStudyRemovalAvailability(vscode.env.remoteName)
    )
  }

  /**
   * Answers a delete request in a window without a Trash: no dialog opens and nothing is moved or deleted; the status line says so and carries the study's files, from the removal's own path list, for removal by hand, and {@link StudyWorkspace.listedStudyFiles} keeps that list for the panes that chose the study. Called by {@link studyRemovalConfirmed} after the refusals that hold in every window.
   * @param studyId - The entry the learner chose, already known to be a listed study of a stopped run.
   * @returns Whether the request was answered this way.
   * @example if (await this.refuseRemovalWithoutTrash(studyId)) return false
   */
  private async refuseRemovalWithoutTrash(
    studyId: StudyId,
    profile?: NodeHistoryProfile,
    targetKind?: RemovedStudyKind,
  ): Promise<boolean> {
    if (this.host.studyRemovalAvailability() !== 'no-trash') return false
    const target = this.host.resolveRemovalTarget(studyId, profile, targetKind)
    const resolvedProfile = target.kind === 'node' ? target.profile : profile
    const files = await this.listStudyFilesOrRefuse(studyId, resolvedProfile)
    if (!files) return true
    // Kept by target key: the answer below is replaced by the next pane's request for another entry.
    this.host.listedStudyFiles.set(
      this.studyFilesKey(studyId, resolvedProfile),
      files,
    )
    this.settleStudyRemoval({
      status: 'refused',
      studyId,
      ...(resolvedProfile ? { profile: resolvedProfile } : {}),
      text: STUDY_REMOVAL_WITHOUT_TRASH_MESSAGE,
      files,
    })
    return true
  }

  /**
   * Lists the files of one study or non-browser replay for its removal by hand, and answers the request itself when the listing fails; called by {@link refuseRemovalWithoutTrash}.
   * @param studyId - The entry the learner chose.
   * @param profile - Non-browser profile when listing a non-browser replay.
   * @returns The study's files, or `undefined` when the listing failed and the refusal is published.
   */
  private async listStudyFilesOrRefuse(
    studyId: StudyId,
    profile?: NodeHistoryProfile,
  ): Promise<string[] | undefined> {
    try {
      const repository = this.host.nodeHistoryRepository
      if (profile && repository) {
        const store = repository.storeFor(profile).store
        return store.holdsHistoryFolder(studyId)
          ? [store.historyDirectory(studyId)]
          : []
      }
      const evidence = await this.studyEvidenceToMove(studyId)
      return await this.host.library!.studyFiles(studyId, evidence.directory)
    } catch (error) {
      this.settleStudyRemoval({
        status: 'refused',
        studyId,
        ...(profile ? { profile } : {}),
        text: studyRemovalMessages().filesNotListed(thrownMessage(error)),
      })
      return undefined
    }
  }

  /**
   * Copies the files the reader listed for the removal by hand of one study to the clipboard and tells the asking pane what became of it; called by {@link PaneMessages.carryOut} for the pane's `copy-study-files` message.
   * @param studyId - The study the pane shows the list of.
   * @param asking - The webview that sent the request; a caller that is no pane gets no answer.
   * @param profile - Non-browser profile when copying listed paths for a non-browser replay.
   */
  async copyStudyFiles(
    studyId: StudyId,
    asking?: Pick<vscode.Webview, 'postMessage'>,
    profile?: NodeHistoryProfile,
    targetKind?: RemovedStudyKind,
  ): Promise<void> {
    const answer = await this.writeStudyFilesToClipboard(
      studyId,
      profile,
      targetKind,
    )
    void asking?.postMessage(answer)
  }

  /**
   * Writes the files the reader listed for the removal by hand of one study to the clipboard, one path a line; called by {@link copyStudyFiles}.
   * @param studyId - The study the pane shows the list of.
   * @param profile - Non-browser profile when copying listed paths for a non-browser replay.
   * @param targetKind - Explicit entry family when sent by the pane.
   */
  private async writeStudyFilesToClipboard(
    studyId: StudyId,
    profile?: NodeHistoryProfile,
    targetKind?: RemovedStudyKind,
  ): Promise<StudyFilesCopied> {
    const files = this.host.removalFilesOf(studyId, profile, targetKind)
    const identity = { studyId, ...(profile ? { profile } : {}) }
    if (!files?.length)
      return { type: 'study-files-copied', ...identity, status: 'failed' }
    try {
      await vscode.env.clipboard.writeText(files.join('\n'))
    } catch {
      // The pane names the failure and what the learner does instead; the cause is the editor's and adds nothing the learner can act on.
      return { type: 'study-files-copied', ...identity, status: 'failed' }
    }
    return {
      type: 'study-files-copied',
      ...identity,
      status: 'copied',
      count: files.length,
    }
  }

  /**
   * Gives the files the reader listed for the removal by hand of one study; read by {@link writeStudyFilesToClipboard} before it writes the clipboard.
   * @param studyId - The study the pane shows the list of.
   * @param profile - Optional non-browser profile; when omitted without `targetKind: 'browser'`, matches browser files first or a unique profile-scoped list.
   * @param targetKind - Explicit entry family when sent by the pane.
   */
  removalFilesOf(
    studyId: StudyId,
    profile?: NodeHistoryProfile,
    targetKind?: RemovedStudyKind,
  ): StudyRemovalView['files'] {
    if (targetKind === 'browser')
      return profile ? undefined : this.host.listedStudyFiles.get(studyId)
    if (profile)
      return this.host.listedStudyFiles.get(
        this.studyFilesKey(studyId, profile),
      )
    if (targetKind !== 'node') {
      const direct = this.host.listedStudyFiles.get(studyId)
      if (direct) return direct
    }
    const suffix = `:${studyId}`
    const matches = [...this.host.listedStudyFiles.entries()].filter(([key]) =>
      key.endsWith(suffix),
    )
    return matches.length === 1 ? matches[0]?.[1] : undefined
  }

  /**
   * Forgets every file list the reader kept for "Remove by hand" and the answer that carries one, because the learner may have removed some of those files since; called by {@link StudyWorkspace.forgetStudiesRemovedByHand} when Retry storage / refresh starts.
   * A Study message then names no files for any study, so a pane whose disclosure is open asks again and shows the files that are left, also for a study the library still holds.
   * @example this.forgetListedStudyFiles()
   */
  forgetListedStudyFiles(): void {
    this.host.listedStudyFiles.clear()
    // The answer to the last request for files holds its list too; a refusal without files, and a removal of a window with a Trash, stay.
    if (this.studyRemoval?.files) this.studyRemoval = undefined
  }

  /**
   * Says whether a study the reader knew has left the library, by the list that was just read; asked by {@link StudyWorkspace.forgetStudiesRemovedByHand} for every study it listed before and every study the ledger still named.
   * @param studyId - The study.
   * @returns
   * - No entry lists it: `true`
   * - Only what is left of it without its archive is listed: `true`, unless that is the study of a run of this window whose archive this window has not saved ({@link awaitsArchiveOfThisWindow})
   * - Its archive is listed: `false`
   * @example this.hasLeftLibrary(study.id) // => true once the study's files were removed by hand
   */
  hasLeftLibrary(studyId: StudyId): boolean {
    if (!this.host.catalog.some((entry) => entry.id === studyId)) return true
    return (
      this.host.isRestWithoutArchive(studyId) &&
      !this.awaitsArchiveOfThisWindow(studyId)
    )
  }

  /**
   * Says whether a study is one whose archive this window still has to write; asked by {@link hasLeftLibrary} and {@link StudyWorkspace.giveUpSelectionOfRest} for a study of which the library lists no archive.
   * The library lists the finished recording of such a study like what is left of a study whose archive was removed. The two are told apart by what this window holds: an archive that was removed had been saved (the run's receipt says `saved` and no write is waiting), while one that could not be written has a write that waits for Retry storage / refresh, or a run with a failed or pending receipt.
   * A write waits also for a study of no run of this reader: the archive a disposed reader could not save and handed over ({@link StudyWorkspace.queueHandedOverArchives}). Its run ended with the service of that reader, so only the waiting archive says that the study is awaited.
   * @param studyId - The study of which no archive is listed.
   * @returns `true` for a study whose archive waits to be written or is being written, and for a run of this window whose last archive write did not end as `saved`; `false` for a study of no run of this window without a waiting archive, and for a run whose archive this window had saved.
   * @example this.awaitsArchiveOfThisWindow(studyId) // => true after "History not saved: …" for a stopped run, and for an archive a disposed reader handed over
   */
  awaitsArchiveOfThisWindow(studyId: StudyId): boolean {
    // A waiting archive needs no run in this reader to be awaited.
    if (!this.hasNoArchiveWriteOutstanding(studyId)) return true
    const record = this.recordOfStudy(studyId)
    return record !== undefined && record.historyReceipt?.status !== 'saved'
  }

  /**
   * Runs {@link StudyWorkspace.forgetStudiesRemovedByHand} for Retry storage / refresh and shows its failure as the `archive` line; called by {@link ReaderControls.retry} before it reads the ledger.
   * @returns `true` when the ledger was cleaned; `false` when the step failed and its line is shown, which the caller then keeps although its later storage steps succeed.
   * @example
   * ```ts
   * const ledgerCleaned = await this.forgetStudiesRemovedByHandOrReport()
   * if (ledgerCleaned) {
   *   this.errors.delete('archive')
   *   // The History not saved line goes only when no study's history is unsaved.
   *   if (!this.hasUnsavedHistory()) this.errors.delete('history-not-saved')
   * }
   * ```
   */
  async forgetStudiesRemovedByHandOrReport(): Promise<boolean> {
    try {
      await this.host.forgetStudiesRemovedByHand()
      return true
    } catch (error) {
      this.host.report('archive', error)
      return false
    }
  }

  /**
   * Asks the learner in a native dialog whether the named study moves to the system Trash; while the dialog is open the removal is `confirming`.
   * Cancel, Escape and a dialog the host could not show all leave the study and the status line untouched.
   * @param studyId - The entry the dialog names.
   * @param detail - The dialog's detail: which study, and what the removal does and keeps.
   * @returns Whether the learner pressed the confirming button.
   * @example if (!(await this.askStudyRemoval(entry.id, messages.confirmDetail(identityLine)))) return
   */
  private async askStudyRemoval(
    studyId: StudyId,
    detail: string,
    profile?: NodeHistoryProfile,
  ): Promise<boolean> {
    const messages = studyRemovalMessages()
    this.studyRemoval = this.withRemovalRequest({
      status: 'confirming',
      studyId,
      ...(profile ? { profile } : {}),
    })
    this.host.publish()
    let confirmed = false
    try {
      confirmed =
        (await vscode.window.showWarningMessage(
          messages.confirmTitle,
          { modal: true, detail },
          messages.confirmButton,
        )) === messages.confirmButton
    } finally {
      if (!confirmed) {
        this.studyRemoval = undefined
        this.host.publish()
      }
    }
    return confirmed
  }

  /**
   * Checks a delete request, confirms it with the learner and checks it again, because the dialog can stay open while Recording opens or the catalog changes; the answer counts against the state after it.
   * @returns Confirmed target identity, or `undefined` when refused, answered without Trash, or cancelled.
   */
  private async studyRemovalConfirmed(
    studyId: StudyId,
    profile?: NodeHistoryProfile,
    targetKind?: RemovedStudyKind,
  ): Promise<
    | { kind: 'browser'; studyId: StudyId }
    | { kind: 'node'; studyId: StudyId; profile: NodeHistoryProfile }
    | undefined
  > {
    if (this.refuseStudyRemoval(studyId, profile, targetKind)) return undefined
    if (await this.refuseRemovalWithoutTrash(studyId, profile, targetKind))
      return undefined
    const prompt = this.removalConfirmationPrompt(studyId, profile, targetKind)
    if (!prompt) return undefined
    if (!(await this.askStudyRemoval(studyId, prompt.detail, prompt.profile)))
      return undefined
    return this.host.recheckConfirmedRemoval(
      studyId,
      prompt.kind,
      prompt.profile,
      targetKind,
    )
  }

  /** Builds the native confirmation dialog detail and target kind/profile for a resolved entry. */
  private removalConfirmationPrompt(
    studyId: StudyId,
    profile?: NodeHistoryProfile,
    targetKind?: RemovedStudyKind,
  ):
    | { kind: RemovedStudyKind; detail: string; profile?: NodeHistoryProfile }
    | undefined {
    const before = this.host.resolveRemovalTarget(studyId, profile, targetKind)
    const messages = studyRemovalMessages()
    if (before.kind === 'node')
      return {
        kind: 'node',
        profile: before.profile,
        detail: messages.confirmNodeReplayDetail(
          before.profile,
          savedStudyIdentityLine(
            this.host.savedReplays.entryOfHistory(before.summary),
          ),
        ),
      }
    if (before.kind === 'browser')
      return {
        kind: 'browser',
        detail: messages.confirmDetail(
          savedStudyIdentityLine(this.host.savedReplays.labelled(before.entry)),
        ),
      }
    return undefined
  }

  /** Re-validates a confirmed removal target against the current state after the modal dialog closes. */
  recheckConfirmedRemoval(
    studyId: StudyId,
    expectedKind: RemovedStudyKind,
    profile?: NodeHistoryProfile,
    targetKind?: RemovedStudyKind,
  ):
    | { kind: 'browser'; studyId: StudyId }
    | { kind: 'node'; studyId: StudyId; profile: NodeHistoryProfile }
    | undefined {
    if (this.refuseStudyRemoval(studyId, profile, targetKind)) return undefined
    const after = this.host.resolveRemovalTarget(studyId, profile, targetKind)
    if (after.kind !== expectedKind) {
      const sentences =
        this.host.studyRemovalAvailability() === 'no-trash'
          ? STUDY_REMOVAL_REFUSALS_WITHOUT_TRASH
          : STUDY_REMOVAL_REFUSALS
      this.settleStudyRemoval({
        status: 'refused',
        studyId,
        ...(profile ? { profile } : {}),
        text: sentences.unavailable,
      })
      return undefined
    }
    return after.kind === 'node'
      ? { kind: 'node', studyId, profile: after.profile }
      : { kind: 'browser', studyId }
  }

  /**
   * Says whether a request for a study's files must wait: the window has no Trash and another request is being checked. Asked by {@link removeSavedStudy} until it is the request's turn.
   * @example while (this.isFilesRequestInFront()) await this.studyRemovalCheck
   */
  private isFilesRequestInFront(): boolean {
    return (
      this.studyRemovalCheck !== undefined &&
      this.host.studyRemovalAvailability() === 'no-trash'
    )
  }

  /**
   * Handles the pane's `delete-study` message; called by {@link PaneMessages.removeStudy} and {@link SavedReplays.remove}. With a Trash it starts the removal ({@link takeStudyRemoval}), which takes one request at a time and leaves a second one without effect.
   * @param studyId - The entry the learner chose.
   * @param removalRequest - The number the asking pane gave this request; the answer echoes it.
   * @param profile - Exact non-browser profile when known from the pane.
   */
  async removeSavedStudy(
    studyId: StudyId,
    removalRequest?: number,
    profile?: NodeHistoryProfile,
    targetKind?: RemovedStudyKind,
  ): Promise<void> {
    // No await while nothing is in front: two requests of one moment must not both pass this line before the first is taken. A waiting request that another one overtook waits for that one.
    while (this.isFilesRequestInFront()) await this.studyRemovalCheck
    await this.takeStudyRemoval(studyId, removalRequest, profile, targetKind)
  }

  /**
   * Removes one saved study or non-browser replay on the learner's request from the Saved studies section.
   * @param studyId - The entry the learner chose.
   * @param removalRequest - The number the asking pane gave this request; every state of this removal echoes it.
   * @param profile - Exact non-browser profile when known from the pane.
   * @param targetKind - Explicit entry family when sent by the pane.
   */
  private async takeStudyRemoval(
    studyId: StudyId,
    removalRequest?: number,
    profile?: NodeHistoryProfile,
    targetKind?: RemovedStudyKind,
  ): Promise<void> {
    // One removal at a time: a second request while this one is checked, while the dialog is open or while files are moving opens no second dialog.
    if (this.studyRemovalTakenOrInProgress()) return
    // Taken before the first await: the checks below yield before the dialog marks the removal `confirming`.
    this.studyRemovalTaken = true
    this.studyRemovalRequest = removalRequest
    const check = this.studyRemovalConfirmed(studyId, profile, targetKind)
    // What a files request of another pane waits for; a check that throws ends the wait as well.
    this.studyRemovalCheck = check.then(
      () => undefined,
      () => undefined,
    )
    let confirmed:
      | { kind: 'browser'; studyId: StudyId }
      | { kind: 'node'; studyId: StudyId; profile: NodeHistoryProfile }
      | undefined
    try {
      confirmed = await check
    } finally {
      // A confirmed removal is `confirming` now and stays in progress through its move; any other exit clears a leftover `confirming` state so future removals never deadlock.
      this.studyRemovalTaken = false
      this.studyRemovalCheck = undefined
      if (!confirmed && this.studyRemoval?.status === 'confirming') {
        this.studyRemoval = undefined
        this.host.publish()
      }
    }
    if (!confirmed) return
    // A checkpoint of this study waits until its files are settled instead of skipping the study.
    let release!: () => void
    const filesSettled = new Promise<void>((resolve) => {
      release = resolve
    })
    this.studyMove = filesSettled
    this.releaseStudyMove = release
    try {
      await this.holdStudyAsMoving(confirmed)
    } finally {
      release()
      // A later removal may have started while this one showed the study that follows; its marks are its own.
      if (this.studyMove === filesSettled) {
        this.studyMove = undefined
        this.releaseStudyMove = undefined
      }
      if (confirmed.kind === 'browser') this.resumeHeldBackWrite(studyId)
    }
  }

  /**
   * Keeps a confirmed study or non-browser replay in the `moving` state while its move runs; called by {@link takeStudyRemoval}.
   * @param target - Confirmed browser study or profile-bound non-browser replay.
   */
  private async holdStudyAsMoving(
    target:
      | { kind: 'browser'; studyId: StudyId }
      | { kind: 'node'; studyId: StudyId; profile: NodeHistoryProfile },
  ): Promise<void> {
    const targetProfile = target.kind === 'node' ? target.profile : undefined
    this.studyRemoval = this.withRemovalRequest({
      status: 'moving',
      studyId: target.studyId,
      ...(targetProfile ? { profile: targetProfile } : {}),
      text: studyRemovalMessages().moving,
    })
    this.host.publish()
    try {
      if (target.kind === 'node')
        await this.moveNonBrowserReplay(target.studyId, target.profile)
      else await this.moveSavedStudy(target.studyId)
    } finally {
      if (
        this.studyRemoval?.status === 'moving' &&
        this.studyRemoval.studyId === target.studyId &&
        this.studyRemoval.profile === targetProfile
      ) {
        this.studyRemoval = undefined
        this.host.publish()
      }
    }
  }

  /**
   * Writes the checkpoint a removal held back, once that removal ended without moving anything; called by {@link removeSavedStudy} when the move has settled.
   * {@link StudyWorkspace.forgetRemovedStudy} drops the entry as soon as something moved, so an entry that is still pending belongs to a study that is whole. Without this the entry would wait for a material change, Retry storage or retirement.
   * @param studyId - The study whose removal just ended.
   * @example this.resumeHeldBackWrite(studyId)
   */
  private resumeHeldBackWrite(studyId: StudyId): void {
    if (!this.host.pendingArchives.has(studyId)) return
    // The writer reports its own failure; a caller of the removal has nothing to add to it.
    void this.host.persistArchive(studyId).catch(() => undefined)
  }

  /**
   * Moves a confirmed study to the system Trash and settles the removal's outcome; called by {@link holdStudyAsMoving} while the removal state is `moving`.
   * Waits for this window's accepted writes of the study first, forgets the study only when something moved, and shows a neighbour when the shown study left. Once every file moved, the outcome line is settled whatever happens to the step that shows what follows.
   * @param studyId - The confirmed entry.
   * @example await this.moveSavedStudy(studyId)
   */
  private async moveSavedStudy(studyId: StudyId): Promise<void> {
    const messages = studyRemovalMessages()
    // A saved study or Node test history chosen from here on owns the reader; the neighbour gives way to it. Other actions that take a history request number (an item, a return, repository evidence) choose no entry.
    const choiceGeneration = this.host.studyChoices
    await this.settleStudyWrites(studyId)
    const neighbours = this.removalNeighbours(studyId)
    const evidence = await this.studyEvidenceToMove(studyId)
    const removal = await this.moveStudyFilesWithLearnersChoice(
      studyId,
      evidence.directory,
    )
    // The learner kept a study whose recording Codebook cannot confirm, or the removal was refused after that dialog: nothing changed, and the refusal names itself.
    if (!removal) return
    if (removal.outcome === 'nothing-moved') {
      // No file of the study moved, so the run stays a checkpoint candidate and its pending entry is kept. The list may have changed meanwhile, and a failed write-back leaves the ledger without its two references to the study, so both are read again.
      await this.host.rereadLibraryAfterUnmovedRemoval()
      this.settleStudyRemoval({
        status: 'failed',
        studyId,
        text: messages.nothingMoved(removal.cause),
      })
      return
    }
    await this.host.forgetRemovedStudy(studyId, 'removed-by-learner')
    if (removal.outcome !== 'moved') {
      // Partly moved, or not known to have moved: the study is still listed and stays chosen, so deleting it again finishes the removal.
      this.settleStudyRemoval({
        status: 'failed',
        studyId,
        text: removal.moveUnknown
          ? messages.moveUnknown(removal.cause)
          : messages.partlyMoved(removal.cause),
      })
      return
    }
    this.reportUnreleasedLock(removal.unreleasedLock)
    // The outcome is settled before the neighbour is read: the delete button and forced checkpoints do not wait for neighbours that cannot be read.
    await this.settleMovedStudy(
      studyId,
      evidence.isLeftInPlace,
      removal.unreleasedLock !== undefined,
    )
    this.removalFollowersShowing++
    try {
      await this.showAfterCompletedRemoval(
        studyId,
        neighbours,
        choiceGeneration,
      )
    } finally {
      this.removalFollowersShowing--
    }
  }

  /**
   * Invalidates status-bar Save/Open-replay receipts and service history for a non-browser replay that has left disk.
   * Called immediately after the atomic rename in {@link moveNonBrowserReplay} (even if Trash later refuses the staged folder), when the run may only say that the replay left Saved studies.
   * @param profile - Exact non-browser profile.
   * @param studyId - Removed replay study id.
   */
  invalidateNonBrowserSave(
    profile: NodeHistoryProfile,
    studyId: StudyId,
  ): void {
    this.excludeRemovedReplay(profile, studyId, 'left-saved-studies')
    this.host.profileSaves.get(profile)?.owner.invalidate(studyId)
    this.host.publishLearningSave()
  }

  /**
   * Tells the retained run of a deleted non-browser replay how far its removal got, so an agent that reads the run hears of the Trash only once the Trash took the folder; called at the staging rename and again when the Trash accepted the folder.
   * @param profile - Exact non-browser profile; a run of another profile that shares the id keeps its history.
   * @param studyId - Removed replay study id.
   * @param exclusion - `left-saved-studies` at the rename, `removed-by-learner` once the Trash accepted the folder.
   * @example this.excludeRemovedReplay('node-server', studyId, 'removed-by-learner')
   */
  excludeRemovedReplay(
    profile: NodeHistoryProfile,
    studyId: StudyId,
    exclusion: 'left-saved-studies' | 'removed-by-learner',
  ): void {
    const record = this.recordOfStudy(studyId)
    if (record?.profile === profile)
      this.host.service?.excludeHistory(record, exclusion)
  }

  /**
   * Collects the `profile:studyId` key of every durable history currently listed across all six non-browser history catalogs, so zero-entry runs removed at seal are never misclassified as hand-removed.
   * Durable is a history that no window records any more and whose files verify: a listing that falls into the seal's removal of a zero-entry history can find its header without its journal, which reads as unavailable and proves no saved replay.
   */
  listedNodeHistoryKeys(): Set<string> {
    const keys = new Set<string>()
    for (const profile of NODE_HISTORY_PROFILES) {
      for (const summary of this.nodeHistoryCatalogFor(profile)) {
        if (
          summary.status !== 'recording' &&
          summary.verification === 'verified'
        )
          keys.add(this.studyFilesKey(summary.studyId, profile))
      }
    }
    return keys
  }

  /**
   * Invalidates Save/Open-replay status receipts for stopped non-browser runs of this window whose previously saved history folder was removed by hand before Retry storage / refresh.
   * Consults {@link StudyWorkspace.seenNodeHistoryKeys} (recorded on every catalog listing, so 250 ms polling refreshes cannot erase knowledge of a hand-removed replay) and active `Open replay` receipts so runs that never wrote a history (failed start, preparation refusal, or zero-entry seal) keep their own status.
   * @param repository - Workspace history repository.
   */
  invalidateHandRemovedNodeSaves(repository: NodeHistoryRepository): void {
    if (!this.host.service) return
    for (const record of this.host.service.records.values())
      this.host.invalidateHandRemovedNodeRecord(
        this.host.service,
        repository,
        record,
      )
  }

  /** Reports whether no close, lifetime change, learner selection, or recording has superseded an in-flight hand-removal retirement. */
  private isHandRemovalRetirementCurrent(
    lifetime: number,
    choiceGeneration: number,
    historyRequest: number,
  ): boolean {
    return (
      !this.host.closing &&
      !this.host.disposed &&
      this.host.lifetime === lifetime &&
      this.host.studyChoices === choiceGeneration &&
      this.host.historyRequest === historyRequest &&
      !this.host.selectedNodeHistory &&
      !this.host.recordingActive
    )
  }

  /** Retires the currently open non-browser replay (and its historical debugger) when Retry storage / refresh finds its folder was removed on disk by hand (for example in WSL), preserving any newer replay opened while awaiting cleanup. */
  async retireHandRemovedOpenNodeHistory(
    repository: NodeHistoryRepository,
  ): Promise<void> {
    const selected = this.host.selectedNodeHistory
    const profile = this.host.selectedNodeHistoryProfile()
    if (!selected || !profile) return
    if (
      !repository
        .storeFor(profile)
        .store.isHistoryFolderGone(selected.header.studyId)
    )
      return
    const { lifetime, studyChoices, historyRequest } = this.host
    const activeDebugger = this.host.replayDebuggers.current
    await this.host.retireNodeHistorySelection()
    if (
      !this.isHandRemovalRetirementCurrent(
        lifetime,
        studyChoices,
        historyRequest,
      )
    )
      return
    if (activeDebugger && this.host.replayDebuggers.current === activeDebugger)
      await this.host.replayDebuggers.retire(activeDebugger)
    if (
      !this.isHandRemovalRetirementCurrent(
        lifetime,
        studyChoices,
        historyRequest,
      )
    )
      return
    if (this.host.opened) await this.host.leaveEmptySummaryComposition()
    this.host.publish()
  }

  /**
   * Removes a confirmed non-browser replay across any of the six profiles: retires it cleanly if currently open, drains queued position writes, renames its folder out of listing under the storage lock ({@link NodeHistoryStore.removeHistory}), invalidates Save/Open-replay receipts, moves the staged folder to Trash, reports combined library room, and transitions cleanly to the nearest readable neighbour or empty state.
   * @param studyId - Confirmed non-browser replay id.
   * @param profile - Exact non-browser profile.
   */
  private async moveNonBrowserReplay(
    studyId: StudyId,
    profile: NodeHistoryProfile,
  ): Promise<void> {
    const repository = this.host.nodeHistoryRepository
    if (!repository) {
      this.settleStudyRemoval({
        status: 'refused',
        studyId,
        profile,
        text: nodeReplayRemovalRefusal(profile, 'unknown'),
      })
      return
    }
    await this.releaseOverRunOf(studyId, profile)
    const store = repository.storeFor(profile).store
    const guard: NonBrowserRemovalTransitionGuard = {
      lifetime: this.host.lifetime,
      choiceGeneration: this.host.studyChoices,
      historyRequest: this.host.historyRequest,
      retiredDebugger: this.host.replayDebuggers.current,
    }
    const { retiredOpenReplay, neighbours } =
      await this.host.retireOpenNonBrowserReplay(studyId, profile, store, guard)
    await this.drainNodeHistoryPositionWriteFor(studyId, profile, store)
    let removal: Awaited<ReturnType<typeof store.removeHistory>>
    try {
      removal = await store.removeHistory(
        studyId,
        // Race guard: refuse if this replay re-opened or another non-browser open started while awaiting the storage lock.
        () =>
          this.isSelectedNodeHistory(profile, studyId) ||
          this.host.pendingNodeHistory !== undefined,
      )
    } catch (error) {
      await this.handleFailedNonBrowserRemoval(
        studyId,
        profile,
        error,
        retiredOpenReplay,
        guard,
      )
      return
    }
    if (removal.outcome === 'refused') {
      await this.handleRefusedNonBrowserRemoval(
        repository,
        studyId,
        profile,
        removal.reason,
        retiredOpenReplay,
        guard,
      )
      return
    }
    await this.host.finishCompletedNonBrowserRemoval(
      repository,
      studyId,
      profile,
      removal.stagedDirectory,
      retiredOpenReplay,
      neighbours,
      guard,
    )
  }

  /** Awaits any queued or in-flight reader-position writes for a replay about to be removed without dropping the learner's latest position so a refused deletion still preserves saved playhead state. */
  private async drainNodeHistoryPositionWriteFor(
    studyId: StudyId,
    profile: NodeHistoryProfile,
    store: ReturnType<NodeHistoryRepository['storeFor']>['store'],
  ): Promise<void> {
    const writer = this.host.nodeHistoryPositionWrites.get(
      this.studyFilesKey(studyId, profile),
    )
    if (writer) {
      while (writer.running) await writer.running.catch(() => undefined)
    }
    await store.settleReaderPositionWrites()
  }

  /** Pauses playback, drains position writes, and retires the open non-browser replay only if it is still selected on the same workspace lifecycle and choice generation after settling; keeps Learning summary's live webview document intact when open so neighbour transitions preserve aria-live status and focus return. */
  async retireOpenNonBrowserReplay(
    studyId: StudyId,
    profile: NodeHistoryProfile,
    store: ReturnType<NodeHistoryRepository['storeFor']>['store'],
    guard: NonBrowserRemovalTransitionGuard,
  ): Promise<{
    retiredOpenReplay: boolean
    neighbours: ReturnType<SavedStudyRemoval['nonBrowserRemovalNeighbours']>
  }> {
    if (!this.isSelectedNodeHistory(profile, studyId))
      return { retiredOpenReplay: false, neighbours: [] }
    const wasOpened = this.host.opened && !this.host.closing
    const neighbours = wasOpened
      ? this.nonBrowserRemovalNeighbours(studyId, profile)
      : []
    this.host.nodeHistoryPlaybackController?.pause()
    await this.drainNodeHistoryPositionWriteFor(studyId, profile, store)
    // Re-check lifecycle, choice generation, and selection after awaiting position writes so closing/reopening or choosing another replay meanwhile is never torn down.
    if (
      !this.isNonBrowserRemovalGuardCurrent(guard, wasOpened) ||
      !this.isSelectedNodeHistory(profile, studyId)
    )
      return { retiredOpenReplay: false, neighbours }
    await this.host.retireNodeHistorySelection(false, wasOpened)
    return { retiredOpenReplay: wasOpened, neighbours }
  }

  /** Checks whether the workspace lifetime, choice generation, and history request still match `guard` for open-replay retirement. */
  private isNonBrowserRemovalGuardCurrent(
    guard: NonBrowserRemovalTransitionGuard,
    wasOpened: boolean,
  ): boolean {
    if (wasOpened) return this.canContinueNonBrowserRemovalTransition(guard)
    return (
      !this.host.disposed &&
      this.host.lifetime === guard.lifetime &&
      this.host.studyChoices === guard.choiceGeneration &&
      this.host.historyRequest === guard.historyRequest
    )
  }

  /** Reports whether post-deletion neighbour transitions and cleanup may still proceed (workspace remains open on the same lifetime, choice, and history request without an active browser Recording or Return to Live). */
  canContinueNonBrowserRemovalTransition(
    guard: NonBrowserRemovalTransitionGuard,
  ): boolean {
    return (
      !this.host.closing &&
      !this.host.disposed &&
      this.host.opened &&
      this.host.lifetime === guard.lifetime &&
      this.host.studyChoices === guard.choiceGeneration &&
      this.host.historyRequest === guard.historyRequest &&
      !this.host.browserReplayShown()
    )
  }

  /** Settles a store-refused non-browser removal and cleans up any retired open replay without overwriting the refusal status line. */
  private async handleRefusedNonBrowserRemoval(
    repository: NodeHistoryRepository,
    studyId: StudyId,
    profile: NodeHistoryProfile,
    reason: Parameters<typeof nodeReplayRemovalRefusal>[1],
    retiredOpenReplay: boolean,
    guard: NonBrowserRemovalTransitionGuard,
  ): Promise<void> {
    if (reason === 'unknown') await this.host.listNodeHistoryCatalog(repository)
    this.settleStudyRemoval({
      status: 'refused',
      studyId,
      profile,
      text: nodeReplayRemovalRefusal(profile, reason),
    })
    await this.finalizeRetiredOpenNonBrowserRemoval(
      retiredOpenReplay,
      guard,
      () => this.leaveSummaryAfterUnmovedNodeRemoval(guard),
    )
  }

  /** Settles an unexpected storage failure (such as a held writer.lock) from `store.removeHistory` into `studyRemoval` and cleanly retires any open replay's summary composition and historical debugger. */
  private async handleFailedNonBrowserRemoval(
    studyId: StudyId,
    profile: NodeHistoryProfile,
    error: unknown,
    retiredOpenReplay: boolean,
    guard: NonBrowserRemovalTransitionGuard,
  ): Promise<void> {
    const cause = sanitizeCause(error, this.host.privateRoots())
    this.settleStudyRemoval({
      status: 'failed',
      studyId,
      profile,
      text: `${nodeReplayRemovalRefusal(profile, 'renameFailed')} ${cause}`,
    })
    await this.finalizeRetiredOpenNonBrowserRemoval(
      retiredOpenReplay,
      guard,
      () => this.leaveSummaryAfterUnmovedNodeRemoval(guard),
    )
  }

  /** Completes post-removal UI cleanup for a retired open replay: runs neighbour/empty transition when the guard still holds, or closes an orphaned empty Learning summary if a newer learner choice failed to open anything. */
  async finalizeRetiredOpenNonBrowserRemoval(
    retiredOpenReplay: boolean,
    guard: NonBrowserRemovalTransitionGuard,
    onContinue: () => Promise<void>,
  ): Promise<void> {
    if (!retiredOpenReplay) return
    if (this.canContinueNonBrowserRemovalTransition(guard)) {
      await onContinue()
      return
    }
    if (!this.hasOrphanedSummaryAfterRemoval(guard)) return
    await this.retireGuardDebugger(guard)
    if (!this.hasOrphanedSummaryAfterRemoval(guard)) return
    await this.host.leaveEmptySummaryComposition()
    if (this.hasOrphanedSummaryAfterRemoval(guard)) {
      this.host.clearLearningSummary()
      this.host.presentApplication(this.host.message())
    }
    this.host.publish()
  }

  /** Reports whether an orphaned empty Learning summary remains open on the same workspace lifetime after a newer selection during deletion failed to open any replay or browser study. */
  private hasOrphanedSummaryAfterRemoval(
    guard: NonBrowserRemovalTransitionGuard,
  ): boolean {
    return (
      !this.host.closing &&
      !this.host.disposed &&
      this.host.opened &&
      this.host.lifetime === guard.lifetime &&
      this.host.summaryComposition &&
      !this.host.selectedNodeHistory &&
      !this.host.pendingNodeHistory &&
      !this.host.browserReplayShown()
    )
  }

  /** Moves a staged history folder into the system Trash and records whether the Trash accepted the move. */
  async trashStagedHistory(stagedDirectory: string): Promise<boolean> {
    try {
      await vscode.workspace.fs.delete(vscode.Uri.file(stagedDirectory), {
        recursive: true,
        useTrash: true,
      })
      this.host.service?.recordStudyRemoval(true)
      return true
    } catch {
      this.host.service?.recordStudyRemoval(false)
      return false
    }
  }

  /** Leaves an empty summary composition and retires the historical debugger after an open non-browser replay was retired and then refused or failed by the store, keeping the status line visible. */
  private async leaveSummaryAfterUnmovedNodeRemoval(
    guard: NonBrowserRemovalTransitionGuard,
  ): Promise<void> {
    this.removalFollowersShowing++
    try {
      await this.host.leaveRemovedNonBrowserReplay(guard)
    } finally {
      this.removalFollowersShowing--
    }
  }

  /**
   * Lists readable neighbours across the combined Saved studies order (older first, then nearest newer) for an open non-browser replay about to be removed.
   * @param studyId - Replay being removed.
   * @param profile - Profile of the replay being removed.
   * @returns Ordered neighbour candidates.
   */
  private nonBrowserRemovalNeighbours(
    studyId: StudyId,
    profile: NodeHistoryProfile,
  ): Array<
    | { kind: 'browser'; studyId: StudyId; savedAt: string }
    | {
        kind: 'node'
        profile: NodeHistoryProfile
        studyId: StudyId
        savedAt: string
      }
  > {
    const combined: Array<
      | {
          kind: 'browser'
          studyId: StudyId
          savedAt: string
          readable: boolean
        }
      | {
          kind: 'node'
          profile: NodeHistoryProfile
          studyId: StudyId
          savedAt: string
          readable: boolean
        }
    > = [
      ...this.host.catalog.map((entry) => ({
        kind: 'browser' as const,
        studyId: entry.id,
        savedAt: entry.savedAt,
        readable: entry.metadata === 'validated',
      })),
      ...NODE_HISTORY_PROFILES.flatMap((candidateProfile) =>
        this.nodeHistoryCatalogFor(candidateProfile).map((summary) => ({
          kind: 'node' as const,
          profile: candidateProfile,
          studyId: summary.studyId,
          savedAt: summary.createdAt,
          readable:
            summary.verification === 'verified' &&
            summary.status !== 'recording',
        })),
      ),
    ].sort((left, right) => right.savedAt.localeCompare(left.savedAt))
    const position = combined.findIndex(
      (item) =>
        item.kind === 'node' &&
        item.profile === profile &&
        item.studyId === studyId,
    )
    if (position < 0) return []
    return [
      ...combined.slice(position + 1),
      ...combined.slice(0, position).toReversed(),
    ].filter((item) => item.readable)
  }

  /**
   * Transitions cleanly to the nearest readable neighbour or clean empty state after deleting an open non-browser replay, keeping the removal status line visible.
   * @param repository - Workspace history repository.
   * @param neighbours - Ordered neighbour candidates captured before removal.
   * @param guard - Workspace lifecycle and debugger guard captured before removal.
   */
  async showAfterCompletedNonBrowserRemoval(
    repository: NodeHistoryRepository,
    neighbours: ReturnType<SavedStudyRemoval['nonBrowserRemovalNeighbours']>,
    guard: NonBrowserRemovalTransitionGuard,
  ): Promise<void> {
    this.removalFollowersShowing++
    try {
      await this.showNonBrowserRemovalNeighbour(repository, neighbours, guard)
    } catch (error) {
      if (!this.canContinueNonBrowserRemovalTransition(guard)) return
      this.host.report('reading', error)
      await this.host.leaveRemovedNonBrowserReplay(guard)
    } finally {
      this.removalFollowersShowing--
    }
  }

  /** Opens the first readable neighbour after deleting an open non-browser replay, or leaves the summary composition cleanly when none exists (single-replay libraries). */
  private async showNonBrowserRemovalNeighbour(
    repository: NodeHistoryRepository,
    neighbours: ReturnType<SavedStudyRemoval['nonBrowserRemovalNeighbours']>,
    guard: NonBrowserRemovalTransitionGuard,
  ): Promise<void> {
    for (const neighbour of neighbours) {
      if (!this.canContinueNonBrowserRemovalTransition(guard)) return
      if (
        await this.tryOpenNonBrowserRemovalNeighbour(
          repository,
          neighbour,
          guard,
        )
      )
        return
    }
    if (!this.canContinueNonBrowserRemovalTransition(guard)) return
    await this.host.leaveRemovedNonBrowserReplay(guard)
  }

  /** Tries opening one readable neighbour after deleting an open non-browser replay; returns `true` once opened or superseded by a newer learner choice. */
  private async tryOpenNonBrowserRemovalNeighbour(
    repository: NodeHistoryRepository,
    neighbour: ReturnType<
      SavedStudyRemoval['nonBrowserRemovalNeighbours']
    >[number],
    guard: NonBrowserRemovalTransitionGuard,
  ): Promise<boolean> {
    if (neighbour.kind === 'node')
      return this.host.tryOpenNodeRemovalNeighbour(
        repository,
        neighbour.profile,
        neighbour.studyId,
        guard,
      )
    return this.tryOpenBrowserRemovalNeighbour(neighbour.studyId, guard)
  }

  /** Opens one readable browser-study neighbour after deleting an open non-browser replay, retiring only the removed replay's historical debugger first. */
  private async tryOpenBrowserRemovalNeighbour(
    studyId: StudyId,
    guard: NonBrowserRemovalTransitionGuard,
  ): Promise<boolean> {
    const archive = await this.host
      .readSavedArchive(studyId)
      .catch(() => undefined)
    if (!archive) return false
    if (!this.canContinueNonBrowserRemovalTransition(guard)) return true
    if (
      guard.retiredDebugger &&
      this.host.replayDebuggers.current === guard.retiredDebugger
    )
      await this.host.replayDebuggers.retire(guard.retiredDebugger)
    if (!this.canContinueNonBrowserRemovalTransition(guard)) return true
    await this.host.showSavedStudy(archive, () => this.renderShownSelection())
    if (!this.host.opened && !this.host.closing) this.host.publish()
    return true
  }

  /** Retires only the historical debugger captured by `guard` when it is still the active debugger. */
  async retireGuardDebugger(
    guard: NonBrowserRemovalTransitionGuard,
  ): Promise<void> {
    if (
      guard.retiredDebugger &&
      this.host.replayDebuggers.current === guard.retiredDebugger
    )
      await this.host.replayDebuggers.retire(guard.retiredDebugger)
  }

  /** Reports whether the current browser study selection still matches a validated entry in the browser catalog. */
  hasReadableSelectedBrowserStudy(): boolean {
    return (
      this.host.selection.studyId !== undefined &&
      this.host.catalog.some(
        (entry) =>
          entry.id === this.host.selection.studyId &&
          entry.metadata === 'validated',
      )
    )
  }

  /** Tells the learner in the reader's storage line that a completed removal could not release the storage lock; the next successful checkpoint write or Retry storage retires the line, and a write the lock still blocks reports it again. @example this.reportUnreleasedLock(removal.unreleasedLock) */
  private reportUnreleasedLock(cause: string | undefined): void {
    if (cause === undefined) return
    this.host.report(
      'archive',
      new Error(studyRemovalMessages().lockNotReleased(cause)),
    )
  }

  /**
   * Shows what follows a study that has left the library, without letting a failure of that step take the removal's outcome with it; called by {@link moveSavedStudy} after every file moved.
   * A study that cannot be arranged (a presentation change or a reader close is pending) is reported in the reader's own line, and the reader shows no study.
   * @param studyId - The study that was moved.
   * @param neighbours - The candidates from {@link removalNeighbours}, nearest first.
   * @param choiceGeneration - The count of chosen entries from before the removal's first step.
   * @example await this.showAfterCompletedRemoval(studyId, neighbours, choiceGeneration)
   */
  private async showAfterCompletedRemoval(
    studyId: StudyId,
    neighbours: string[],
    choiceGeneration: number,
  ): Promise<void> {
    try {
      await this.host.showAfterRemoval(studyId, neighbours, choiceGeneration)
    } catch (error) {
      // An entry the learner chose meanwhile owns the reader: its selection stays, and the failure of a study that was not asked for is not shown.
      if (this.host.studyChoices !== choiceGeneration) return
      this.host.report('reading', error)
      await this.host.showNoStudyAfterRemoval()
    }
  }

  /**
   * Decides whether the raw evidence of a study's run goes to the Trash with the study; called by {@link moveSavedStudy} before the first move.
   * The evidence of a run of this window always goes (the run has stopped). The evidence of another instance stays while that instance's connection descriptor exists, because its window may still be running or serving the run.
   * @param studyId - The confirmed entry.
   * @returns The directory to move, or `isLeftInPlace` when existing evidence stays for another window.
   * @example await this.studyEvidenceToMove(studyId) // => { directory: '/…/agent/<instance>/<run>', isLeftInPlace: false }
   */
  private async studyEvidenceToMove(
    studyId: StudyId,
  ): Promise<{ directory?: string; isLeftInPlace: boolean }> {
    const directory = studyEvidenceDirectory(
      join(this.host.context.globalStorageUri.fsPath, AGENT_STORAGE_DIRECTORY),
      studyId,
    )
    const isLeftInPlace =
      directory !== undefined &&
      (await evidenceInUseElsewhere(directory, this.host.service?.instanceId))
    return isLeftInPlace ? { isLeftInPlace } : { directory, isLeftInPlace }
  }

  /**
   * Moves a confirmed study's files ({@link moveStudyFiles}), and when the removal was refused only because recordings of the study have writers this computer cannot confirm (on another computer, a process of this computer it cannot confirm as the writer, or a recording whose files it could not read now), asks the learner whether to move it anyway, naming every one of them ({@link askRemovalOfUnconfirmedWriters}); called by {@link moveSavedStudy}.
   * The choice is the learner's alone: this dialog is the one way to move such a recording ({@link UnconfirmedWriterRule}), and no agent or tool path reaches it. A writer of this machine that may still run keeps the plain refusal, without the dialog.
   * While that dialog is open, the removal is `confirming` and the study stays whole. After "Move to Trash Anyway", {@link refuseStudyRemoval} checks the current state again. If allowed, the removal publishes `moving`, waits for accepted writes ({@link settleStudyWrites}), then moves the files. Cancel ends the removal without a notice.
   * @param studyId - The confirmed entry.
   * @param evidenceDirectory - The run's raw evidence when it moves with the study.
   * @returns What the removal changed on disk; `undefined` when the learner chose Cancel, or the removal was refused after the second dialog (its line says why), and nothing changed.
   * @example await this.moveStudyFilesWithLearnersChoice(studyId, evidenceDirectory) // => { outcome: 'moved' } after "Move to Trash Anyway"
   */
  private async moveStudyFilesWithLearnersChoice(
    studyId: StudyId,
    evidenceDirectory?: string,
  ): Promise<StudyRemoval | undefined> {
    const removal = await this.moveStudyFiles(studyId, evidenceDirectory)
    if (removal.outcome !== 'nothing-moved' || !removal.unconfirmedWriter)
      return removal
    // Nothing moves while the learner reads the dialog: the removal waits for their confirmation again, as during the first dialog.
    this.studyRemoval = this.withRemovalRequest({
      status: 'confirming',
      studyId,
    })
    this.host.publish()
    const agreed = [
      removal.unconfirmedWriter,
      ...(removal.otherUnconfirmedWriters ?? []),
    ] as const
    let isMoveChosen = false
    try {
      // Every recording whose writer this computer cannot confirm is named, so the learner agrees to each one that moves.
      isMoveChosen = await this.askRemovalOfUnconfirmedWriters(agreed)
    } finally {
      // Cancel, Escape and a dialog the host could not show end the removal with the study as it was, as the first dialog's Cancel does.
      if (!isMoveChosen) {
        this.studyRemoval = undefined
        this.host.publish()
      }
    }
    if (!isMoveChosen) return undefined
    // As after the first dialog, the answer counts against the state after it: a Recording opened or loading meanwhile, a run started, or a study gone refuses the removal.
    if (this.refuseStudyRemoval(studyId, undefined, 'browser')) return undefined
    this.studyRemoval = this.withRemovalRequest({
      status: 'moving',
      studyId,
      text: studyRemovalMessages().moving,
    })
    this.host.publish()
    // A write this window accepted while the dialog was open settles before the first move.
    await this.settleStudyWrites(studyId)
    // Only the writers the dialog named are moved: a recording that appeared or changed since keeps the study.
    return this.moveStudyFiles(studyId, evidenceDirectory, { move: agreed })
  }

  /**
   * Asks the learner, in a modal dialog, whether to move a study whose recordings have writers this computer cannot confirm (on another computer, in an editor window of this computer it cannot tell from another process, or a recording whose files it could not read now): the dialog names the host each recording gives and the time it started, or says that Codebook could not read its files, and offers "Move to Trash Anyway"; called by {@link moveStudyFilesWithLearnersChoice}.
   * @param writers - The hosts the recordings name, their starts (ISO times) and the places of their writers, which the title names; an `unreadable` recording with its place alone.
   * @returns `true` for "Move to Trash Anyway"; `false` for Cancel or a dismissed dialog.
   * @example await this.askRemovalOfUnconfirmedWriters([{ host: 'laptop.home-network', startedAt: '2026-10-05T09:00:00.000Z', place: 'another-computer' }]) // => true after "Move to Trash Anyway"
   */
  private async askRemovalOfUnconfirmedWriters(
    writers: NamedUnconfirmedWriters,
  ): Promise<boolean> {
    const messages = studyRemovalMessages()
    const answer = await vscode.window.showWarningMessage(
      messages.unconfirmedWriterTitle(writers),
      {
        modal: true,
        detail: messages.unconfirmedWriterDetail(
          unconfirmedWritersInLocalTime(writers),
        ),
      },
      messages.unconfirmedWriterButton,
    )
    return answer === messages.unconfirmedWriterButton
  }

  /**
   * Hands a confirmed study to {@link LearningLibrary.removeStudy} with the editor's Trash as the mover, and tells the service when the study left the library or the Trash itself refused a move (`trashRefused`), which decides whether a full library offers deletion in this window; called by {@link moveStudyFilesWithLearnersChoice}.
   * For a run of this window the removal runs inside {@link StudyService.withEvidenceHeld}, so no explanation is written into the evidence directory while it moves.
   * @param studyId - The confirmed entry.
   * @param evidenceDirectory - The run's raw evidence when it moves with the study.
   * @param unconfirmedWriterRule - `{ move }` only after the learner chose "Move to Trash Anyway" ({@link askRemovalOfUnconfirmedWriters}), with the writers that dialog named.
   * @returns What the removal changed on disk.
   * @example await this.moveStudyFiles(studyId, evidenceDirectory) // => { outcome: 'moved' }
   */
  private async moveStudyFiles(
    studyId: StudyId,
    evidenceDirectory?: string,
    unconfirmedWriterRule: UnconfirmedWriterRule = 'refuse',
  ): Promise<StudyRemoval> {
    const remove = (): Promise<StudyRemoval> =>
      this.host.library!.removeStudy(
        studyId,
        (path) =>
          Promise.resolve(
            vscode.workspace.fs.delete(vscode.Uri.file(path), {
              recursive: true,
              useTrash: true,
            }),
          ),
        evidenceDirectory,
        unconfirmedWriterRule,
      )
    const service = this.host.service,
      record = this.recordOfStudy(studyId)
    const removal = await (service && record
      ? service.withEvidenceHeld(record, remove)
      : remove())
    // Only the Trash's own refusal of a move makes this window unable to remove; a refusal before any move (another window's recording, a study of which nothing is left, a held lock, the learner's choice still to come) leaves what the window knew. A path the Trash rejected after it was already gone still left the library.
    if (removal.outcome === 'moved') service?.recordStudyRemoval(true)
    else if (removal.trashRefused) service?.recordStudyRemoval(false)
    return removal
  }

  /** Waits for this window's writes of a study that were accepted before its removal was confirmed, so they settle before the first move: a checkpoint write, a Save learning replay and a playback position save. @example await this.settleStudyWrites(studyId) */
  private async settleStudyWrites(studyId: StudyId): Promise<void> {
    await this.host.archiveWrites.get(studyId)?.catch(() => undefined)
    if (this.host.learningSave?.studyId === studyId)
      await this.host.learningSaveOperation?.catch(() => undefined)
    await this.host.playback?.saved()
  }

  /** Finds the run of this window's service that a saved study belongs to; a study of an earlier session or another window has no run here. @example this.recordOfStudy(studyId)?.stopped */
  recordOfStudy(studyId: StudyId): StudyRecord | undefined {
    const service = this.host.service
    return (
      service &&
      [...service.records.values()].find(
        (candidate) => `${service.instanceId}_${candidate.id}` === studyId,
      )
    )
  }

  /** Says whether this window moved a study to the Trash and no later catalog read lists it again; a study the learner restored from the Trash is saved again without a reload. @example this.isRemovedStudy(studyId) // => false once Retry storage lists the restored study */
  isRemovedStudy(studyId: StudyId): boolean {
    return (
      this.host.removedStudyIds.has(studyId) &&
      !this.host.catalog.some((entry) => entry.id === studyId)
    )
  }

  /**
   * Excludes this window's run of a removed study from history, so the service stops reporting saved material for it and stops serving its evidence; called by {@link StudyWorkspace.forgetRemovedStudy}.
   * @param studyId - The removed study.
   * @param exclusion - How it was removed, which decides the sentence an agent reads for the run.
   * @example this.excludeRemovedRun(studyId, 'removed-by-learner')
   */
  excludeRemovedRun(studyId: StudyId, exclusion: StudyRemovalExclusion): void {
    const record = this.recordOfStudy(studyId)
    if (record && !isNodeHistoryProfile(record.profile))
      this.host.service?.excludeHistory(record, exclusion)
  }

  /** Counts every currently listed saved study and non-browser history as a fallback when disk usage cannot be read. */
  private listedStudyCount(): number {
    return (
      this.host.catalog.length +
      NODE_HISTORY_PROFILES.reduce(
        (sum, profile) => sum + this.nodeHistoryCatalogFor(profile).length,
        0,
      )
    )
  }

  /**
   * Reads the combined saved-study usage (browser archives plus all six non-browser history stores) against the configured limit.
   * Shared by Retry storage, Saved Study Limit changes, browser removal, and non-browser removal.
   */
  async combinedLibraryUsage(): Promise<{
    count: number
    limit?: number
  }> {
    if (!this.host.library)
      return { count: this.listedStudyCount(), limit: undefined }
    return this.host.library.usage().catch(() => ({
      count: this.listedStudyCount(),
      limit: undefined,
    }))
  }

  /** Names the current run when capacity or an invalid limit prevented it from starting and no change has made room for it yet; ignores unrelated admission refusals such as `PRESENTATION_UNAVAILABLE` and cancelled runs without an error. */
  private refusedRunAwaitingRoom(): StudyRecord | undefined {
    const current = this.host.currentRecord()
    return current?.refusedForCapacity &&
      current.error &&
      current.id !== this.answeredRunRefusalId
      ? current
      : undefined
  }

  /** Evaluates node-test admission for a capacity-refused run so recording-only slots stay aligned with the reported library count. */
  private async evaluateNodeTestRefusedRunRoom(
    refused: { id: string },
    usage: { count: number; limit?: number },
    store: NodeTestHistoryStore,
  ): Promise<{
    answeredRun?: { id: string }
    reportedUsage: { count: number; limit?: number }
  }> {
    const admission = await store.admission().catch(() => undefined)
    if (admission?.admits) {
      this.answeredRunRefusalId = refused.id
      return { answeredRun: refused, reportedUsage: usage }
    }
    const reportedUsage =
      admission && !admission.admits && 'taken' in admission
        ? {
            count: Math.max(usage.count, admission.taken),
            limit: admission.limit,
          }
        : usage
    return { reportedUsage }
  }

  /**
   * Evaluates whether a capacity-refused run now has room and returns both any answered run and the usage count to display in the moved status line (aligning `node-test` admission counts when recording-only folders still hold slots).
   * @param usage - Combined saved-study count and limit.
   */
  async evaluateRefusedRunRoom(usage: {
    count: number
    limit?: number
  }): Promise<{
    answeredRun?: { id: string }
    reportedUsage: { count: number; limit?: number }
  }> {
    const refused = this.refusedRunAwaitingRoom()
    if (!refused) return { reportedUsage: usage }
    if (refused.profile === NODE_TEST_PROFILE && this.host.nodeHistoryStore)
      return this.evaluateNodeTestRefusedRunRoom(
        refused,
        usage,
        this.host.nodeHistoryStore,
      )
    if (!libraryHasRoom(usage)) return { reportedUsage: usage }
    this.answeredRunRefusalId = refused.id
    return { answeredRun: refused, reportedUsage: usage }
  }

  /**
   * Retires the "did not start" line of a capacity-refused run when the shared limit now admits it; called after browser removal, non-browser removal, Retry storage, and Saved Study Limit changes.
   * @param usage - Combined saved-study count and limit.
   * @returns The refused run that was answered, or `undefined` when none waits or storage still cannot admit it.
   */
  async answerRefusedRunIfRoom(usage: {
    count: number
    limit?: number
  }): Promise<{ id: string } | undefined> {
    return (await this.evaluateRefusedRunRoom(usage)).answeredRun
  }

  /**
   * Follows a change of the Saved Study Limit setting: when the new limit leaves room, a capacity-refused run is answered and its line goes; called by the configuration listener {@link StudyWorkspace.initialize} installs.
   * A limit that leaves the library full, an invalid limit and a library that cannot be read keep the line.
   * @example void this.answerRefusedRunAfterLimitChange()
   */
  async answerRefusedRunAfterLimitChange(): Promise<void> {
    const library = this.libraryOfRefusedRun()
    if (!library) return
    const usage = await library.usage().catch(() => undefined)
    if (usage && (await this.answerRefusedRunIfRoom(usage))) this.host.publish()
  }

  /**
   * Gives the library whose room decides about the run it refused; read by {@link answerRefusedRunAfterLimitChange} before it asks for the library's usage.
   * @returns The library while a capacity-refused run waits for room; `undefined` when no library is open or none waits.
   * @example const library = this.libraryOfRefusedRun()
   */
  private libraryOfRefusedRun(): LearningLibrary | undefined {
    return this.host.library && this.refusedRunAwaitingRoom()
      ? this.host.library
      : undefined
  }

  /**
   * Reports a completed browser removal with combined library room; when that room answers a capacity-refused run, its "did not start" line is retired and the learner is told to ask for the run again.
   * @param studyId - The study that was moved.
   * @param isEvidenceLeftInPlace - Whether the run's raw evidence stayed because another Codebook window may still use it.
   * @param isLockLeft - Whether the storage lock could not be released.
   */
  private async settleMovedStudy(
    studyId: StudyId,
    isEvidenceLeftInPlace: boolean,
    isLockLeft: boolean,
  ): Promise<void> {
    const rawUsage = await this.combinedLibraryUsage()
    const { answeredRun, reportedUsage } = isLockLeft
      ? { answeredRun: undefined, reportedUsage: rawUsage }
      : await this.evaluateRefusedRunRoom(rawUsage)
    this.settleStudyRemoval({
      status: 'moved',
      studyId,
      text: studyRemovalMessages().moved(
        reportedUsage,
        Boolean(answeredRun),
        isEvidenceLeftInPlace,
      ),
    })
  }

  /**
   * Lists the saved studies the reader may show after a removal, nearest first: the entries that followed the removed one in the list (older ones), then those before it (newer ones), without entries that cannot be opened.
   * Read before the removal, while the removed entry still has its place in the catalog.
   * @param studyId - The study about to be removed.
   * @returns Ids to try in order; empty when no other study can be opened.
   * @example this.removalNeighbours(second.id) // => [third.id, first.id] for a list of first, second, third
   */
  private removalNeighbours(studyId: StudyId): string[] {
    const position = this.host.catalog.findIndex(
      (entry) => entry.id === studyId,
    )
    if (position < 0) return []
    return [
      ...this.host.catalog.slice(position + 1),
      ...this.host.catalog.slice(0, position).toReversed(),
    ]
      .filter((entry) => entry.metadata === 'validated')
      .map((entry) => entry.id)
  }

  /** Reads the first of the given saved studies that can still be opened; an entry whose archive cannot be read is skipped like one the list marks as unavailable. @example await this.firstReadableStudy([olderStudyId, newerStudyId]) */
  async firstReadableStudy(
    studyIds: string[],
  ): Promise<RetainedStudy | undefined> {
    for (const studyId of studyIds) {
      try {
        return await this.host.readSavedArchive(studyId)
      } catch {
        continue
      }
    }
    return undefined
  }

  /** Renders the reader's current selection after a removal or a discarded request changed what is shown; a closed reader renders nothing, and a rendering failure is reported like any other. @example await this.renderShownSelection() */
  async renderShownSelection(): Promise<void> {
    if (!this.host.opened || this.host.closing) return
    await this.host
      .renderSelection(true, true)
      .catch((error: unknown) => this.host.report('reading', error))
  }

  /**
   * Says whether the learner or an agent acted on the reader while the neighbour of a removed study was read, so that the neighbour is not shown; asked by {@link StudyWorkspace.showRemovalNeighbour} in the turn that read has settled.
   * @param studyId - The study that was moved.
   * @param request - The history request number the neighbour's read took.
   * @param choiceGeneration - The count of study choices before the read.
   * @returns `true` when a study was chosen meanwhile, or a later request moved the reader off the removed study or back to the current run; `false` when the neighbour is still due.
   * @example if (this.hasReaderMovedOnFrom(removedStudyId, request, choiceGeneration)) return
   */
  hasReaderMovedOnFrom(
    studyId: StudyId,
    request: number,
    choiceGeneration: number,
  ): boolean {
    // An item chosen on the removed study takes a number too and leaves the reader on that study; the neighbour is then still due.
    const hasReaderMovedOn =
      request !== this.host.historyRequest &&
      (this.host.selection.studyId !== studyId || this.host.selection.follow)
    return this.host.studyChoices !== choiceGeneration || hasReaderMovedOn
  }
}
