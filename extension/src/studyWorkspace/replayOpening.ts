import * as vscode from 'vscode'

import type { BashScriptHistoryTypes } from '../bashScriptHistoryTypes'
import type { ExtensionHistoryTypes } from '../chromeExtensionHistoryTypes'
import {
  CHROME_EXTENSION_PROFILE,
  NODE_SCRIPT_PROFILE,
  NODE_SERVER_PROFILE,
  NODE_TEST_PROFILE,
  RUST_BIN_PROFILE,
  RUST_TEST_PROFILE,
  SWIFT_TEST_PROFILE,
  BASH_SCRIPT_PROFILE,
  PHP_TEST_PROFILE,
  MILLISECONDS_PER_SECOND,
  OPEN_REPLAY_RESULT_WAIT_MS,
  RECORDED_APPLICATION_PANE_TITLE,
  RECORDING_WINDOW_FOCUS_WAIT_MS,
  REPLAY_VALUES_HELD_LABEL,
  REPLAY_VIEWPORT_RECEIPT_LIMIT,
  REPLAY_YIELDED_TO_LIVE_RUN_MESSAGE,
  REPOSITORY_BROWSER_PROFILE,
  FOREIGN_PREVIEW_ACTION,
} from '../constants'
import type { StudyId } from '../domainTypes'
import { StudyError, UnreportedEditorFocusError } from '../errors'
import { ExtensionReplayFrameCache } from '../extensionReplayFrameCache'
import type { HistoryIndexOf, HistoryTypes } from '../historyStorageDescriptor'
import {
  isNodeHistoryProfile,
  NODE_HISTORY_PROFILES,
  type NodeHistoryProfile,
  type ResolvedNodeHistory,
  type SavedStudyProfile,
} from '../nodeHistoryRepository'
import type { NodeScriptHistoryTypes } from '../nodeScriptHistoryTypes'
import type { NodeServerHistoryTypes } from '../nodeServerHistoryTypes'
import {
  type NodeTestHistoryIndex,
  type NodeTestHistoryLearningDecision,
} from '../nodeTestHistorySchemas'
import type { NodeHistoryStore } from '../nodeTestHistoryStore'
import type { PhpTestHistoryTypes } from '../phpTestHistoryTypes'
import {
  type PlaybackAdmission,
  type PlaybackBundle,
  type PlaybackData,
} from '../playbackController'
import { type ReplayDebugger, type ReplayInspection } from '../replayDebugger'
import {
  asksForGuess,
  isPlaceOfLearner,
  momentBeforeBets,
} from '../replayFigures/heldExplanation'
import type { SavedFigure } from '../replayFigures/resolveExplainer'
import { retainedStudySelectionSchema } from '../retainedStudySchemas'
import { BrowserViewport } from '../runtimeSupport/browserViewport'
import {
  CAPTURE_TIMEOUT_MS,
  VIEWPORT_ACK_TIMEOUT_REASON,
} from '../runtimeSupport/constants'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { ViewportAckTimeoutError } from '../runtimeSupport/utils/viewportAckTimeoutError'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustBinHistoryTypes } from '../rustBinHistoryTypes'
import type { RustTestHistoryTypes } from '../rustTestHistoryTypes'
import { studyIdSchema } from '../studyModel'
import type { SwiftTestHistoryTypes } from '../swiftTestHistoryTypes'
import {
  adaptExtensionReplay,
  type ExtensionReplayPresentation,
} from '../utils/adaptExtensionReplay'
import type { ServerReplayPresentation } from '../utils/adaptServerReplay'
import {
  openingExtensionEvent,
  restoreExtensionPlayhead,
} from '../utils/buildExtensionReplayModel'
import {
  openingServerEvent,
  restoreServerPlayhead,
} from '../utils/buildServerReplayModel'
import { declaredStopOfSnapshot } from '../utils/declaredStopOfSnapshot'
import {
  describeBashScriptSummaryFailure,
  BASH_SCRIPT_REPLAY_TEXT,
} from '../utils/describeBashScriptReplay'
import { NODE_EXTENSION_REPLAY_TEXT } from '../utils/describeExtensionReplay'
import {
  describeNodeLearningSave,
  NODE_LEARNING_SAVE_ACTION,
} from '../utils/describeNodeLearningSave'
import {
  describeScriptSummaryFailure,
  NODE_SCRIPT_REPLAY_TEXT,
} from '../utils/describeNodeScriptReplay'
import {
  describeServerSummaryFailure,
  NODE_SERVER_REPLAY_TEXT,
} from '../utils/describeNodeServerReplay'
import {
  describePhpTestSummaryFailure,
  PHP_TEST_REPLAY_TEXT,
} from '../utils/describePhpTestReplay'
import {
  describeRustBinSummaryFailure,
  RUST_BIN_REPLAY_TEXT,
} from '../utils/describeRustBinReplay'
import {
  describeRustTestSummaryFailure,
  RUST_TEST_REPLAY_TEXT,
} from '../utils/describeRustTestReplay'
import {
  describeSwiftTestSummaryFailure,
  SWIFT_TEST_REPLAY_TEXT,
} from '../utils/describeSwiftTestReplay'
import {
  describeViewportDelivery,
  type ViewportDeliveryLog,
} from '../utils/describeViewportDelivery'
import { firstVerifiedStopSequence } from '../utils/firstVerifiedStopSequence'
import { focusEditorGroupCommand } from '../utils/focusEditorGroupCommand'
import { parseForeignPreviewObstacle } from '../utils/foreignPreviewObstacle'
import { NodeHistoryPlaybackController } from '../utils/nodeHistoryPlaybackController'
import { openingOfRecording } from '../utils/openingPlaybackPosition'
import {
  presentRustBinHistory,
  presentSwiftTestHistory,
  presentBashScriptHistory,
  presentPhpTestHistory,
  presentRustTestHistory,
  presentScriptHistory,
  presentServerHistory,
} from '../utils/presentServerHistory'
import { type NodeLearningMaterialOfHistory } from '../utils/projectNodeLearningSummary'
import { recordedInspectionsOfObservation } from '../utils/recordedInspectionsOfObservation'
import { sanitizeCause } from '../utils/sanitizeCause'
import { sanitizedStack } from '../utils/sanitizedStack'
import { selectStudy } from '../utils/selectStudy'
import { showPlainNotice } from '../utils/showPlainNotice'
import { testReplayHistoryOf } from '../utils/testReplayHistoryOf'
import { untilAborted } from '../utils/untilAborted'
import { withoutErrorName } from '../utils/withoutErrorName'

import {
  isInChatsOpen,
  isKeyboardWithheld,
  tryWithoutKeyboard,
  type ChatOpen,
} from './chatOpenKeyboard'
import { askToPlaceReplay, letLearnerPlaceReplay } from './chatOpenPlace'
import type { PresentationStepTiming } from './formatPresentationTiming'
import { PresentationStopwatch } from './presentationStopwatch'
import type { ReaderEntryRequest, StudyEntryOrigin } from './readerEntry'
import type { ReplayOpeningHost } from './replayOpeningHost'
import type { ReplayOpenIntents } from './replayOpenIntents'
import {
  type NodeHistoryOpening,
  type RecordedSourceReturn,
  recordedFrameLabel,
} from './support'

/** Extracts declared stop inspections for the active replay observation so Format 28 `inspection:<index>` keys preserve their display mode. */
function stopInspectionsOfReplay(
  bundle: Pick<PlaybackBundle, 'context' | 'projection'>,
) {
  const study = bundle.context?.study
  const observation = bundle.projection.observation
  return study && observation
    ? declaredStopOfSnapshot(
        study.configuration,
        study.observations,
        observation.id,
      )?.stop.inspections
    : undefined
}

/**
 * Labels the recorded stop {@link ReplayOpening.presentPlayback} presents in Run and Debug.
 * @param projection - The recorded moment.
 * @returns The pause's time, or that the moment has no debugger history.
 * @example recordedStopLabel(bundle.projection) // => 'Recorded pause · 1.50 s'
 */
function recordedStopLabel(projection: PlaybackBundle['projection']): string {
  if (!projection.debugger) return 'Not recorded at this moment'
  const elapsedMs = projection.observation?.elapsedMs ?? projection.positionMs
  return `Recorded pause · ${(elapsedMs / MILLISECONDS_PER_SECOND).toFixed(2)} s`
}

/**
 * The replays an Output › Codebook entry of a failed open names by their own surface, in the order {@link ReplayOpening.replayOpenDiagnosticIdentity} tries them: each with the host catalog that lists its saved replays and the profile of a run this window may have just saved.
 * A replay none of them claims is logged as a test replay.
 */
const REPLAY_OPEN_IDENTITIES = [
  {
    surface: 'open:server-replay',
    profile: NODE_SERVER_PROFILE,
  },
  {
    surface: 'open:script-replay',
    profile: NODE_SCRIPT_PROFILE,
  },
  {
    surface: 'open:rust-test-replay',
    profile: RUST_TEST_PROFILE,
  },
  {
    surface: 'open:rust-bin-replay',
    profile: RUST_BIN_PROFILE,
  },
  {
    surface: 'open:swift-test-replay',
    profile: SWIFT_TEST_PROFILE,
  },
  {
    surface: 'open:bash-script-replay',
    profile: BASH_SCRIPT_PROFILE,
  },
  {
    surface: 'open:php-test-replay',
    profile: PHP_TEST_PROFILE,
  },
  {
    surface: 'open:extension-replay',
    profile: CHROME_EXTENSION_PROFILE,
  },
] as const satisfies readonly {
  surface: string
  profile: string
}[]

/** The same for a test replay, and for a replay nothing here knows. */
const TEST_REPLAY_OPEN_IDENTITY = {
  surface: 'open:test-replay',
  profile: NODE_TEST_PROFILE,
} as const

/** The histories of the runs that share one server-shaped replay, by profile. */
type RunHistoryTypes = {
  'node-server': NodeServerHistoryTypes
  'node-script': NodeScriptHistoryTypes
  'rust-test': RustTestHistoryTypes
  'rust-bin': RustBinHistoryTypes
  'swift-test': SwiftTestHistoryTypes
  'bash-script': BashScriptHistoryTypes
  'php-test': PhpTestHistoryTypes
}

/** What differs when such a history is opened: two sentences, and how its journal is dressed for the replay. */
type RunReplayFlavor<Types extends RunHistoryTypes[keyof RunHistoryTypes]> = {
  /** Why it does not open while another window records it. */
  stillRecording: string
  /** Words a summary that could not be read. */
  summaryFailure: (cause: string) => string
  present: (
    journal: HistoryIndexOf<Types>,
    summary: Types['Summary'] | undefined,
  ) => ServerReplayPresentation
}

/** The flavor of each profile; read by {@link ReplayOpening.readRunHistoryOpening}. */
const RUN_REPLAY_FLAVORS: {
  [Profile in keyof RunHistoryTypes]: RunReplayFlavor<RunHistoryTypes[Profile]>
} = {
  'node-server': {
    stillRecording: NODE_SERVER_REPLAY_TEXT.stillRecording,
    summaryFailure: describeServerSummaryFailure,
    present: presentServerHistory,
  },
  'node-script': {
    stillRecording: NODE_SCRIPT_REPLAY_TEXT.stillRecording,
    summaryFailure: describeScriptSummaryFailure,
    present: presentScriptHistory,
  },
  'rust-test': {
    stillRecording: RUST_TEST_REPLAY_TEXT.stillRecording,
    summaryFailure: describeRustTestSummaryFailure,
    present: presentRustTestHistory,
  },
  'rust-bin': {
    stillRecording: RUST_BIN_REPLAY_TEXT.stillRecording,
    summaryFailure: describeRustBinSummaryFailure,
    present: presentRustBinHistory,
  },
  'swift-test': {
    stillRecording: SWIFT_TEST_REPLAY_TEXT.stillRecording,
    summaryFailure: describeSwiftTestSummaryFailure,
    present: presentSwiftTestHistory,
  },
  'bash-script': {
    stillRecording: BASH_SCRIPT_REPLAY_TEXT.stillRecording,
    summaryFailure: describeBashScriptSummaryFailure,
    present: presentBashScriptHistory,
  },
  'php-test': {
    stillRecording: PHP_TEST_REPLAY_TEXT.stillRecording,
    summaryFailure: describePhpTestSummaryFailure,
    present: presentPhpTestHistory,
  },
}

/**
 * The surface and profile of the Output › Codebook entry a failed replay open writes.
 * Given by {@link ReplayOpening.replayOpenDiagnosticIdentity}.
 * @example const identity: ReplayOpenDiagnosticIdentity = { surface: 'open:rust-test-replay', profile: 'rust-test' }
 */
export type ReplayOpenDiagnosticIdentity =
  | Pick<(typeof REPLAY_OPEN_IDENTITIES)[number], 'surface' | 'profile'>
  | typeof TEST_REPLAY_OPEN_IDENTITY

/** Who asked for the open that a recording load serves, by its study: the Wiki's evidence open (`repository`), an agent's open (`forAgent`) or the learner's own (`study`, not for an agent); {@link ReplayOpening.loadPlayback} keeps it for the loads that restart that open. */
interface LoadOrigin extends ChatOpen {
  studyId: StudyId
  origin: 'study' | 'repository'
  forAgent: boolean
  /** The recording of a chat's open that was read while another replay still stood ({@link ReplayOpening.admission}); the load takes it. */
  readAhead?: PlaybackData['index']
}

/**
 * Opens recordings, learning replays and node histories and loads and presents their playback, so the replay opening path is read apart from the rest of {@link StudyWorkspace}.
 *
 * The workspace builds one in a field initialiser with a host from {@link createReplayOpeningHost}; every member other code calls stays on the workspace as a one-line delegate with the same name and signature.
 *
 * @example
 * private readonly replayOpening = new ReplayOpening(createReplayOpeningHost(this))
 */
export class ReplayOpening {
  constructor(private readonly host: ReplayOpeningHost) {}

  private replayDelivery: ViewportDeliveryLog = { receipts: [], omitted: 0 }

  /** The explanations saved while their replay was opening ({@link noteSavedExplanation}): the open can have read the explanation before them, and no replay was selected yet to show them in. */
  private savedWhileOpening: Parameters<
    ReplayOpeningHost['takeSavedExplanation']
  >[] = []

  /** The steps of the latest presentation that ran to its end ({@link presentPlayback}), for the playback timing journal (Cycle 0137, C1-E); cleared when the next presentation starts and when {@link takePresentationTiming} hands it out, so a commit without a presentation never reads an older one. */
  private lastPresentationTiming?: {
    bundle: PlaybackBundle
    timing: PresentationStepTiming
  }

  /** How many test replay entries ({@link openNodeHistoryFromHost}) are under way, the waiting ones included; the last superseded entry to end leaves the empty summary composition an earlier one built only when none is under way to fill it (Cycle 0052 task 12). */
  private nodeHistoryEntriesUnderWay = 0

  /** Settles when the test replay entry in front has entered its composition: entries take turns there, so two entries never run {@link open} at once (one would be refused as busy and leave no replay shown). */
  private nodeHistoryEntryTurn: Promise<void> = Promise.resolve()

  /** How many of the learner's browser replay entries ({@link openLearningReplay}) have not ended yet; {@link isEntryUnderWay} reads it. */
  private browserEntriesInProgress = 0
  /** How many test replay entries ({@link openNodeHistoryFromHost}) have not ended yet, from the turn they wait for to their open's end; the held-back replay is released when the last one ends. */
  private nodeHistoryEntriesInProgress = 0

  /** The recording open an agent asked for through codebook_playback ({@link markAgentRecordingOpen}), by its study and the playback revision its load runs at; {@link loadPlayback} takes it for that load only (row 613). Once the open was admitted, `load` holds what {@link admission} found out for it. */
  private agentRecordingOpen?: {
    studyId: StudyId
    revision: number
    load?: LoadOrigin
  }

  /** The playback presentation revision of the request that a learner's own reader open queued ({@link sendForLearner}); {@link presentPlayback} takes it for that presentation only, so only that open places the recorded source again (Cycle 0161 D2). */
  private learnerPresentationRevision?: number

  /** Whether the learner's request that {@link learnerPresentationRevision} names found the recorded source gone when it was sent: only then does its presentation place the source again, so a tab the learner closes after the request stays closed (Cycle 0161 review, a Learning Outline click). */
  private learnerFoundSourceHidden = false

  /** Whether the recording load that runs, or ran last, was asked for by an agent or by the Wiki ({@link loadPlayback}); {@link loadKeepsClosedSourceClosed} tells it to the source render, which keeps refusing to place a source the learner closed during such a load. */
  private backgroundLoad = false
  /** The cancellation of the latest load a chat's open started; {@link withLearnersPress} knows the load's first presentation by it. */
  private chatLoadSignal?: AbortSignal

  /** Who asked for the open that started the latest recording load: a load that a hidden Application pane cancelled and the next reveal restarts ({@link loadPlayback}'s `restartsHiddenLoad`) keeps it, because the agent's or the Wiki's mark was taken by the first load; an explicit new open replaces it. */
  private originatingLoad?: LoadOrigin

  /** The refusal that the summary reveal of a standing replay ended with ({@link revealSummaryOfStandingReplay}), so that {@link openLearningReplay} tells it as a failed open's and lets every other failure of {@link openRecording} through. */
  private standingSummaryRefusal?: StudyError

  /** A learner's Open replay that found a background move still loading, and the control revision it found: if that move fails, {@link retryLearnerOpenAfterFailure} presents the committed moment again for the learner (Cycle 0161 review, an Open replay behind an agent's seek). */
  private learnerRetryAfterPending?: { studyId: StudyId; revision: number }

  /**
   * Loads the shown browser replay's recording again (a same-study Reload): the Summary keeps its document, so a failed read can publish its recovery there, and the Reload's mark keeps the replay shown until the recording is active again ({@link loadPlayback}) or a departure supersedes it; a failed load keeps it. Called by the Reload action and by Retry while a Reload's recording has not loaded (Cycle 0052 tasks 18 and 31).
   * @returns Once the recording's open is accepted; the load itself continues in the playback controller.
   * @throws When no browser replay is shown, or it names no study; {@link openRecording}'s refusals of a pending presentation change and of a study on its way to the Trash, before anything changes.
   * @example await this.reloadShownRecording()
   */
  async reloadShownRecording(): Promise<void> {
    // A Reload whose recording has not loaded (still loading, or failed) retries the recording the replay last asked for.
    const studyId = this.host.recordingActive
      ? this.host.selection.studyId
      : (this.host.playback?.state().studyId ?? this.host.selection.studyId)
    if (!this.host.browserReplayShown() || !studyId)
      throw new Error('Select a recording first.')
    // The same replay read again is no open: an open that failed before this Reload or Retry brings nothing forward any more.
    this.host.openIntents.end()
    // What openRecording would refuse is refused before the replay is left, so a refused Reload changes nothing: a presentation change that began while Retry read the storage keeps the replay and its failure as they were (Cycle 0052 task 39). After these checks openRecording only awaits the reader's finished initialization.
    this.host.assertPresentationIdle()
    this.host.assertStudyNotMoving(studyId)
    // The controller keeps a pending load of the same study and would start none: a Reload whose recording has not loaded cancels that load first, so the recording loads again (Cycle 0052 task 35).
    if (!this.host.recordingActive) this.host.playback?.leave()
    this.host.leavePlayback(true)
    this.host.recordingReloadStudyId = studyId
    await this.host.openRecording(studyId)
  }

  /**
   * Opens the recording the learner chose in the Study pane, with its Recording tab or, during a browser replay, a row of Saved studies: a genuine open, whose values come forward once ({@link ReplayOpenIntents}).
   * @param studyId - The saved study whose recording opens.
   * @throws What {@link openRecording} throws; the refused open then brings nothing forward.
   * @example await this.openChosenRecording(studyId)
   */
  async openChosenRecording(studyId: StudyId): Promise<void> {
    const intent = this.host.openIntents.begin({
      studyId,
      profile: 'browser',
    })
    try {
      await this.host.openRecording(studyId)
      this.dropIntentAfterLoad(intent)
    } catch (error) {
      this.host.openIntents.drop(intent)
      throw error
    }
  }

  /**
   * Drops an open once its load has ended, so that a load that fails leaves nothing for a later seek; the first moment of one that succeeds has spent the open by then ({@link ReplayOpenIntents.spend}).
   * Called for each open whose caller does not wait for the load itself, which can take minutes: a chat's load waits for the learner.
   * @param intent - What {@link ReplayOpenIntents.begin} gave.
   * @example this.dropIntentAfterLoad(this.host.openIntents.begin({ studyId, profile: 'browser' }))
   */
  private dropIntentAfterLoad(
    intent: ReturnType<ReplayOpenIntents['begin']>,
  ): void {
    const drop = (): void => this.host.openIntents.drop(intent)
    void this.host.playback?.settle().then(drop, drop)
  }

  /**
   * Opens a validated local recording through the same revisioned controller used by MCP; no application operation is dispatched.
   * Called by the learning library's Open replay ({@link openLearningReplay}), the Study pane's Recording tab and saved-study choice ({@link openChosenRecording}), and a Reload; an agent's open reaches the controller through the service and never comes here.
   * @param studyId - The saved study whose recording opens.
   * @param signal - Cancels an obsolete entry before the controller is asked.
   * @param origin - `study` for the learner's own open, which places the recorded source again when its tab is gone ({@link sendForLearner}); `repository` for the Wiki's evidence open, which keeps the background rules.
   * @param resultWaitEndsAtMs - The `performance.now()` reading at which a caller that waits for the load's result ({@link openLearningReplay}) stops waiting, so the wait for a standing load ({@link revealSummaryOfStandingReplay}) and that caller's result check share one deadline; without it the wait for a standing load starts at its own start.
   * @returns Once the controller accepted the open; the load itself continues in the playback controller.
   * @throws The signal's reason, a refusal of a pending presentation change or of a study on its way to the Trash, and the controller's refusal of the command.
   * @example await workspace.openRecording(studyId)
   */
  async openRecording(
    studyId: StudyId,
    signal?: AbortSignal,
    origin: 'study' | 'repository' = 'study',
    resultWaitEndsAtMs?: number,
  ): Promise<void> {
    this.host.assertPresentationIdle()
    signal?.throwIfAborted()
    const lifetime = this.host.lifetime
    await this.host.initialize()
    this.host.assertLifetime(lifetime)
    signal?.throwIfAborted()
    const id = studyIdSchema.parse(studyId)
    // The recording of a study on its way to the Trash moves first; it cannot be opened any more.
    this.host.assertStudyNotMoving(id)
    // Once admitted, browser replay takes over the shared historical debugger; a Node stop still loading its values no longer owns it.
    this.host.selectedNodeHistoryRequest++
    // The cut-off selection no longer clears its requested moment (its token is gone), so the bump gives it back.
    this.host.requestedNodeHistorySequence = undefined
    this.host.nodeHistoryLeftFor = undefined
    this.host.nodeHistoryPlaybackController?.abandon()
    // The Node stop no longer owns Run and Debug: its hint goes, and Inspect restarts the debugger for it.
    this.host.selectedNodeHistoryValuesUninspected = false
    this.host.selectedNodeHistoryDebugAvailable = false
    // A closed reader has no native panes; reload its saved position instead of accepting a loaded-controller no-op.
    if (!this.host.opened) this.host.playback!.leave()
    const revision = this.host.playback!.state().revision
    // Bind chrome preservation to this exact open, including a load queued behind cancelled playback work.
    this.host.repositoryRecordingOpen =
      origin === 'repository'
        ? { studyId: id, revision: revision + 1 }
        : undefined
    const openCommand = (): void => {
      this.host.playback!.command({
        studyId: id,
        action: 'open',
        expectedRevision: revision,
      })
    }
    // The learner's own open places the recorded source again when its tab is gone; the Wiki's evidence open keeps the background rules.
    if (origin === 'study')
      this.sendForLearner(() => {
        openCommand()
        // A recording that is ready already takes no reload from the command, so with its source not shown the open presents the moment again; a reload that the command started, or a load still running, ignores this.
        if (this.sourceReturnOfEntry('study', false) !== undefined)
          this.host.playback!.reveal(true)
      })
    else openCommand()
    // The open was accepted, so an earlier refused replay control no longer describes the replay.
    if (this.host.errors.delete('replay-control')) this.host.publish()
    if (origin !== 'study') {
      // The Wiki shows the moment an article cites, with its values: an open that still waits for its first moment is not carried there.
      this.host.openIntents.end()
      this.host.heldExplanation.endHold()
      return
    }
    this.retryLearnerOpenIfPendingMoveFails(id, revision)
    // A command that started no reload leaves the replay as it was: its source and summary are placed here, since no load's entry does it.
    if (this.host.playback!.state().revision === revision)
      await this.revealSummaryOfStandingReplay(
        id,
        revision,
        signal,
        resultWaitEndsAtMs,
      )
  }

  /**
   * Registers a learner's Open replay that found a move (an agent's seek, a Play tick, or the learner's own Learning Outline click that was sent with the source shown) or the first load of the same study still loading, so that the committed moment is presented again for the learner, or the recording loaded again when there is none, if that request fails.
   * Called by {@link openRecording}. The controller answers an open while a request is loading with nothing queued, so the learner's open would otherwise end with the failure of a move that the closed source refuses (Cycle 0161 review, P2). A request that the learner sent with the source gone carries its own placement and needs no registration; one sent with the source shown does not, and the learner who closed the tab meanwhile and asked again would never see it placed (Cycle 0161 pass 3).
   * @param studyId - The study the learner opened.
   * @param revision - The control revision the open was sent at; the retry holds only while it is the controller's revision, so a later seek, play, pause or open of anyone is not overridden.
   * @example this.retryLearnerOpenIfPendingMoveFails(id, revision) // the agent's first load of the study is still starting: the learner's open loads the recording again if that load fails
   */
  private retryLearnerOpenIfPendingMoveFails(
    studyId: StudyId,
    revision: number,
  ): void {
    const state = this.host.playback!.state()
    // A request the learner queued carries its own placement only when it found the source gone: one sent with the source shown cannot place it again, so its refusal after the learner closed the tab needs this retry (Cycle 0161 pass 3, a Learning Outline click).
    const carriesLearnersPlacement =
      this.learnerPresentationRevision === state.presentationRevision &&
      this.learnerFoundSourceHidden
    // The first load of this study is no active recording yet, so {@link sourceReturnOfEntry} finds no source to place and no moment to present again; the learner's open still waits behind that load and loads the recording again if it fails.
    const isFirstLoadOfStudy =
      !this.host.recordingActive && state.studyId === studyId
    if (
      state.revision !== revision ||
      state.readiness !== 'loading' ||
      carriesLearnersPlacement ||
      (!isFirstLoadOfStudy &&
        this.sourceReturnOfEntry('study', false) === undefined)
    )
      return
    this.learnerRetryAfterPending = { studyId, revision }
  }

  /**
   * Presents the committed moment again for the learner when the move that a learner's Open replay waited behind failed ({@link retryLearnerOpenIfPendingMoveFails}); the playback controller's change callback calls it for every change.
   * It runs inside the controller's own notification of the failure, so the retry is queued while the controller still serves requests, and a caller that awaits the controller's settle sees the retry's result, not the failure. A registration that the study or the control revision no longer matches, or whose request did not fail, ends without a retry; every ended request consumes it.
   * A failure that holds a committed moment presents that moment again; a failure with none (an agent's open cleared the moment and its reload failed) loads the recording again as the learner's own open, so the learner's Open replay is never left with a failed replay that shows nothing (Cycle 0161 pass 2).
   * @example this.retryLearnerOpenAfterFailure() // the agent's seek failed; the learner's Open replay now presents the committed moment with its source
   * @example this.retryLearnerOpenAfterFailure() // the agent's reload failed with no moment; the learner's Open replay now loads the recording again
   */
  retryLearnerOpenAfterFailure(): void {
    const pending = this.learnerRetryAfterPending
    const playback = this.host.playback
    if (!pending || !playback) return
    const state = playback.state()
    // The request is still under way: the registration waits for its outcome.
    if (state.readiness === 'loading') return
    this.learnerRetryAfterPending = undefined
    if (
      state.readiness !== 'failed' ||
      state.studyId !== pending.studyId ||
      state.revision !== pending.revision
    )
      return
    // A committed moment is presented again; with none there is nothing to reveal, so the recording loads again.
    if (state.presentedMs !== undefined) {
      this.sendForLearner(() => playback.reveal(true))
      return
    }
    this.sendForLearner(() => {
      // The learner's own open carries no Wiki intent, as openRecording's does.
      this.host.repositoryRecordingOpen = undefined
      playback.command({
        studyId: pending.studyId,
        action: 'open',
        expectedRevision: state.revision,
      })
    })
  }

  /**
   * Reveals the Learning summary for a learner's Open replay that left the replay as it was (the recording is shown already, or an agent's load of it is still running, so no load's entry reveals it for the learner): the summary comes to the front and, once per profile, gets its own side bar tab, as the learner's first open of a replay does ({@link StudyWorkspace.showLearningSummary}).
   * Called by {@link openRecording}. Only the learner's summary path runs; an agent's open never comes here, and the move of the summary and its profile keys stay with {@link StudyWorkspace.showLearningSummary}.
   * A load whose recording has not arrived yet (an agent's open that the learner's open found running, which the controller answers with nothing queued; a summary composition that a test replay, another recording or a Reload left standing does not end the wait) is waited for, bounded by {@link OPEN_REPLAY_RESULT_WAIT_MS} counted from the caller's deadline ({@link resultWaitLeftMs}), so the command that asked ({@link openLearningReplay}) does not start the same wait again for its own result check; the summary is revealed once that same replay is ready, so the learner's open is kept across the load and its success path (Cycle 0161 pass 3). A load that fails or outlasts the bound reveals nothing: {@link openLearningReplay} tells a failure.
   * A window that does not have the focus is waited for as a recording's own open waits ({@link StudyWorkspace.waitForRecordingWindow}): the reveal needs the focus, and an Open replay clicked as the focus returns still brings the summary forward.
   * The request is the replay it found: its study and control revision are read before any wait, and a reveal whose study or revision changed meanwhile (an agent opened another study, or sought, played, paused or opened) ends without revealing, so one study's request never brings another study's summary forward.
   * @param studyId - The study the learner's open named, which the controller shows.
   * @param revision - The control revision the open found; a later control of anyone ends the request.
   * @param signal - Cancels an obsolete entry.
   * @param resultWaitEndsAtMs - The `performance.now()` reading at which the caller stops waiting for the load's result; the wait for a standing load gets what is left of it. Without it the wait starts at its own start.
   * @throws The work-window refusal when the focus does not come within the bound; it is kept in {@link standingSummaryRefusal}, which {@link openLearningReplay} tells as a failed open's. The signal's reason and a closed workspace's error when the entry is overtaken.
   * @example await this.revealSummaryOfStandingReplay(id, revision, signal)
   * @example await this.revealSummaryOfStandingReplay(id, revision, signal, performance.now() + OPEN_REPLAY_RESULT_WAIT_MS)
   */
  private async revealSummaryOfStandingReplay(
    studyId: StudyId,
    revision: number,
    signal?: AbortSignal,
    resultWaitEndsAtMs?: number,
  ): Promise<void> {
    const lifetime = this.host.lifetime
    const playback = this.host.playback!
    // The replay that the learner's open found: a newer control or another study changes what the summary would show.
    const isAskedReplayShown = (): boolean => {
      const state = playback.state()
      return state.studyId === studyId && state.revision === revision
    }
    const isSummaryOpen = (): boolean =>
      this.host.recordingActive &&
      this.host.summaryComposition &&
      !this.host.closing &&
      isAskedReplayShown()
    // The controller keeps a recording's data through a seek or a Play tick, so only a load, which clears it, has none: the recording's own load state decides, never a summary composition that stands already (a test replay's, another recording's or a Reload's).
    const { readiness, range } = playback.state()
    // A load whose recording has not arrived yet is another's (an agent's or the Wiki's): the controller took the learner's open as a duplicate, so the learner's reveal waits for the load and follows its success.
    if (
      isAskedReplayShown() &&
      readiness === 'loading' &&
      range === undefined
    ) {
      await playback
        .settle(signal, this.resultWaitLeftMs(resultWaitEndsAtMs))
        .catch((error: unknown) => {
          // A load still running at the bound has nothing to reveal yet; every other end (a cancelled entry) leaves as it always did.
          if (!(error instanceof WaitTimeoutError)) throw error
        })
      this.host.assertLifetime(lifetime)
      // Only the replay that was asked for, loaded, has a summary to bring forward; a failure is told by the open's own result.
      if (playback.state().readiness !== 'ready') return
    }
    if (!isSummaryOpen()) return
    try {
      await this.host.waitForRecordingWindow(signal, lifetime)
    } catch (error) {
      // Only the bounded wait's own refusal is a StudyError; an aborted entry and a closed workspace end the entry as they always did.
      if (error instanceof StudyError) this.standingSummaryRefusal = error
      throw error
    }
    // The replay may have been left, closed or replaced (another study, another control) while the window had no focus.
    if (!isSummaryOpen()) return
    // An explicit open reveals the bottom controls as well; the keyboard stays where the learner holds it in them, as a load's entry keeps it. It is the learner's own replay entry, so it may give the summary its own tab.
    await this.host.showLearningSummary(
      signal,
      true,
      this.bottomPaneHoldsKeyboard(),
      false,
      true,
    )
    // No presentation spends the open of a replay that stands already.
    await this.host.openIntents.spendOnShownMoment()
  }

  /**
   * Tells how much of the wait for a load's result is left, so that the waits of one Open replay (the wait for a standing load in {@link revealSummaryOfStandingReplay}, then the result check of {@link openLearningReplay}) share one deadline instead of each starting {@link OPEN_REPLAY_RESULT_WAIT_MS} again.
   * @param resultWaitEndsAtMs - The `performance.now()` reading at which the caller stops waiting; `undefined` for a caller that decided no deadline.
   * @returns
   * - {@link OPEN_REPLAY_RESULT_WAIT_MS} when the caller decided no deadline
   * - the milliseconds until the deadline, never below `0`
   * @example this.resultWaitLeftMs(performance.now() + 5_000) // => 5_000 (or a little less)
   * @example this.resultWaitLeftMs(undefined) // => 33_000
   */
  private resultWaitLeftMs(resultWaitEndsAtMs: number | undefined): number {
    if (resultWaitEndsAtMs === undefined) return OPEN_REPLAY_RESULT_WAIT_MS
    return Math.max(0, resultWaitEndsAtMs - performance.now())
  }

  /**
   * Tells whether the learner's keyboard is in the bottom pane's Observed moments, so that a reveal of the replay's views leaves it there; read by {@link loadPlayback} before its I/O and by {@link revealSummaryOfStandingReplay}.
   * @returns `true` when the window has the focus, Observed moments is visible and reports the keyboard.
   * @example const preserveKeyboard = this.bottomPaneHoldsKeyboard()
   */
  private bottomPaneHoldsKeyboard(): boolean {
    return Boolean(
      vscode.window.state.focused &&
      this.host.moments?.visible &&
      this.host.momentsReportsKeyboard,
    )
  }

  /**
   * Sends the playback command of a learner's own reader open and marks the presentation it queues as the learner's, so {@link presentPlayback} places the recorded source again even when the learner closed its tab.
   * Called by {@link openRecording} for the learner's recording opens (the learning library, the Study pane, Retry's Reload), by {@link StudyWorkspace.select} for a click in the Learning Outline or the Study pane's item list, and by {@link revealPlaybackForEntry} for Open Study Workspace. An agent's moves never come through here: they reach the controller through the service, so a seek with no learner open is still refused when the learner hid the source.
   * The mark names the request's presentation revision, so a later request of anyone, or an earlier one that the command superseded, is no learner's open.
   * A command that queued nothing (a second learner open while the first one's presentation still runs) leaves the mark as it is: it is set only when the revision advanced and never cleared up front, because a mark of an older revision cannot match a later request (Cycle 0161 R12).
   * The mark also keeps whether the recorded source was gone when the request was sent: a request that found it shown places nothing, so a tab the learner closes while the request's source I/O is under way stays closed. Only the editor tells it ({@link StudyWorkspace.recordedSourceInputHidden}): a failed moment, which {@link sourceReturnOfEntry} presents again, says nothing about the tab, so a request that finds the tab shown after a failure never places it again.
   * @param send - The command to the playback controller (a seek, an open or a reveal).
   * @throws What `send` throws; the mark stays as it was then.
   * @example this.sendForLearner(() => this.host.playback!.command({ studyId, action: 'seek', expectedRevision: revision, positionMs: 100 }))
   */
  sendForLearner(send: () => unknown): void {
    const playback = this.host.playback!
    const revisionBefore = playback.state().presentationRevision
    // Read before the command: its own work (a reload) changes what the source looks like.
    const foundSourceHidden = this.host.recordedSourceInputHidden()
    send()
    const revisionAfter = playback.state().presentationRevision
    // A command that the controller answered without a request (the recording is shown already, or its presentation still runs) leaves the mark of the request that runs.
    if (revisionAfter !== revisionBefore) {
      this.learnerPresentationRevision = revisionAfter
      this.learnerFoundSourceHidden = foundSourceHidden
    }
  }

  /**
   * Tells how a reader entry returns the recorded source to view: as a learner's own placement when its tab is not shown or the replay's committed moment failed, else not at all.
   * Called by {@link StudyWorkspace.open} before the entry's render and again before its reveal, by {@link openRecording} for a learner's open of a recording that is ready already (decision O4: closing only the source tab is covered, not only Close All Editor Groups), and by {@link sendForLearner} for every learner request.
   * @param origin - The entry's origin; only `study` is a learner's own open.
   * @param forAgent - `true` for an entry an agent asked for, which never places a source the learner closed.
   * @returns
   * - `learner` when a learner's own entry finds a shown recording whose recorded source is not shown ({@link StudyWorkspace.sourceReady} is `false`), or whose committed moment failed, which the entry presents again
   * - `undefined` for every other entry, and when the source is shown and the moment did not fail, so nothing runs again
   * @example this.sourceReturnOfEntry('study', false) // => 'learner' after the learner closed only the source tab
   * @example this.sourceReturnOfEntry('study', true) // => undefined: an agent's entry never places a closed source
   */
  sourceReturnOfEntry(
    origin: StudyEntryOrigin,
    forAgent: boolean,
  ): RecordedSourceReturn | undefined {
    // The Wiki's evidence open, a layout change and an agent's entry keep the background rules.
    if (origin !== 'study' || forAgent || !this.host.recordingActive)
      return undefined
    return !this.host.sourceReady() || this.committedMomentFailed()
      ? 'learner'
      : undefined
  }

  /**
   * Tells whether the replay's last move failed while a committed moment is still held, which a learner's entry presents again ({@link PlaybackController.reveal} with `retriesFailure`).
   * Read by {@link sourceReturnOfEntry}.
   * @returns `true` for a failed recording with a committed moment; `false` for a failed first load, which has none, and for every other state.
   * @example this.committedMomentFailed() // => true after a seek that the closed source refused
   */
  private committedMomentFailed(): boolean {
    const state = this.host.playback?.state()
    return state?.readiness === 'failed' && state.presentedMs !== undefined
  }

  /**
   * Shows the committed moment again as part of a reader entry ({@link StudyWorkspace.open}), marking the presentation as a learner's open unless an agent or a presentation change asked for the entry.
   * A learner's entry also presents a failed recording's committed moment again, so the replay is ready for the next Play; an agent's or a presentation change's reveal never retries a failure.
   * @param origin - The entry's origin: `study` is the learner's own Open Study Workspace, Recording or selection entry; `repository` (the Wiki) and `presentation` (a layout change) keep the background rules.
   * @param forAgent - `true` for an entry an agent asked for ({@link StudyWorkspace.open}); its reveal never places a source the learner closed.
   * @param opensReader - Whether the reader was closed: the learner's click in the Learning Outline or Open Study Workspace then opens the replay the reader kept, and its values come forward once ({@link ReplayOpenIntents}).
   * @example this.revealPlaybackForEntry('study', false, false) // the learner's Open Study Workspace after Close All Editor Groups, after closing only the source tab, or after a move that the closed source refused
   */
  revealPlaybackForEntry(
    origin: StudyEntryOrigin,
    forAgent: boolean,
    opensReader: boolean,
  ): void {
    const isLearnersEntry = origin === 'study' && !forAgent
    const reveal = (): void => this.host.playback?.reveal(isLearnersEntry)
    if (!isLearnersEntry) return reveal()
    const shownBefore = this.host.playback?.state().presentationRevision
    this.sendForLearner(reveal)
    const { studyId } = this.host.selection
    // A load arranges the reader through this path as well, and the entry that asked for it made its own intent: the reveal then queues nothing.
    if (
      opensReader &&
      studyId &&
      this.host.playback?.state().presentationRevision !== shownBefore
    )
      this.dropIntentAfterLoad(
        this.host.openIntents.begin({
          studyId,
          profile: 'browser',
        }),
      )
  }

  /**
   * Tells which return of the recorded source the presentation of this bundle asks for; asked once by {@link presentPlayback} before it renders the moment.
   * @param bundle - The bundle being presented.
   * @returns `learner` when a learner's own reader open queued this very request ({@link sendForLearner}) and found the recorded source gone; `committed` when the controller re-presents the bundle it already committed; `undefined` for a background move, and for a learner's request that found the source shown, whose tab a later close of the learner keeps closed.
   * @example this.recordedSourceReturnOf(bundle) // => 'learner' right after a click in the Learning Outline that found the source tab closed
   */
  private recordedSourceReturnOf(
    bundle: PlaybackBundle,
  ): RecordedSourceReturn | undefined {
    const learnerRevision = this.learnerPresentationRevision
    // The mark serves one presentation: a request that a later control superseded finds another revision here.
    if (
      learnerRevision !== undefined &&
      learnerRevision === this.host.playback?.state().presentationRevision
    ) {
      this.learnerPresentationRevision = undefined
      // A request that found the source shown places nothing: the tab that is gone now was closed after the request, by the learner.
      if (this.learnerFoundSourceHidden) return 'learner'
    }
    return bundle === this.host.playback?.bundle() ? 'committed' : undefined
  }

  /**
   * Opens a saved recording for the status bar's Open replay entry and tells the learner when its load failed; the command `codebook.openLearningReplay` calls it.
   *
   * {@link openRecording} returns once the load is admitted, and a load that fails later leaves its reason only in the playback state,
   * which no pane shows while the reader could not open (another window keeps the desktop focus). So this waits, bounded by
   * {@link OPEN_REPLAY_RESULT_WAIT_MS}, for the load to end and shows a failed load's reason as an editor notification, which the
   * editor keeps on screen until its window has the focus again.
   *
   * A study id that names a test replay (a sealed test history, or a test run of this window) takes the other branch: the Study pane opens when it is closed and {@link openNodeHistoryFromHost} opens the replay, with its own refusal during a browser replay and its own failure notification; the bounded wait above belongs to the browser path only.
   *
   * A replay that is shown already, or that an agent's load is still reading, takes no load: its Learning summary is revealed once the replay is ready and the work window has the focus ({@link revealSummaryOfStandingReplay}), and the refusal of that wait is told as a failed load's is. The deadline of {@link OPEN_REPLAY_RESULT_WAIT_MS} is decided once, when the command starts, and the wait for the standing load and the check of its result share it, so an agent's load that never ends is waited for once, not twice.
   *
   * A run's Application lease that took the pane while the load still ran in the closed Study cancels the load: the live run wins the one pane ({@link REPLAY_YIELDED_TO_LIVE_RUN_MESSAGE}, Cycle 0162 ship review pass 3, decision D5), and that is told as a refused open is.
   *
   * The entry takes its number before its first wait ({@link StudyWorkspace.supersedeReplayEntries}): a newer entry, a Return, a Close or a run that starts ends it quietly, and a load that shows nothing yet is cancelled with it.
   *
   * @param studyId - The saved study whose recording the entry names, or a test replay's study id.
   * @param profile - Which of the saved studies that share the id is meant; {@link profileOfStudy} finds it for the entries that name only a run of this window.
   * @returns
   * - `'yielded-to-live-run'` once a run's Application lease cancelled the load and the notification was shown
   * - `undefined` once the recording is presented and its study's selection written to the ledger, its load failed and the notification was shown, another recording took its place, or the bound passed (a ledger write still pending then goes on in the background); for a test replay, once it is shown, the learner declined to close a browser replay, or its failure was told
   * @throws Whatever {@link openRecording} throws before the load is admitted.
   * @example await workspace.openLearningReplay(studyId) // => 'yielded-to-live-run' when an agent's run took the Application pane while the replay loaded
   */
  async openLearningReplay(
    studyId: StudyId,
    profile: SavedStudyProfile | undefined = this.profileOfStudy(studyId),
  ): Promise<'yielded-to-live-run' | undefined> {
    // A test replay opens in its summary composition through its own entry, not through the browser replay's controller (Cycle 0051, DS-A).
    if (profile && profile !== 'browser') {
      await this.host.openNodeHistoryFromHost(studyId, undefined, profile)
      return undefined
    }
    const entry = this.host.supersedeReplayEntries(),
      overtaken = this.host.replayEntryCancellation.signal
    const cancelLoad = (): void => this.leaveUnshownLoad(studyId)
    overtaken.addEventListener('abort', cancelLoad, { once: true })
    this.browserEntriesInProgress++
    const intent = this.host.openIntents.begin({
      studyId,
      profile: 'browser',
    })
    try {
      return await this.openBrowserReplay(studyId, entry, overtaken)
    } finally {
      this.browserEntriesInProgress--
      overtaken.removeEventListener('abort', cancelLoad)
      // A load that outlasts the command still brings the values it was opened for; an open that failed leaves nothing for a later seek.
      if (this.host.playback?.state().readiness === 'loading')
        this.dropIntentAfterLoad(intent)
      else this.host.openIntents.drop(intent)
    }
  }

  /** Ends a load that shows nothing yet, because something newer took over; a recording that is shown already is left as a newer entry finds it. @example this.leaveUnshownLoad(studyId) */
  private leaveUnshownLoad(studyId: StudyId): void {
    const playback = this.host.playback
    if (
      !this.host.recordingActive &&
      playback?.state().studyId === studyId &&
      playback.state().readiness === 'loading'
    )
      playback.leave()
  }

  /**
   * Opens a browser replay for one entry and tells its failure; the rest of {@link openLearningReplay}.
   * @param studyId - The saved study.
   * @param entry - The entry's number ({@link StudyWorkspace.replayEntryRequest}).
   * @param overtaken - Aborts once the entry is overtaken.
   * @returns What {@link openLearningReplay} answers.
   * @throws Whatever {@link openRecording} throws before the load is admitted.
   * @example return await this.openBrowserReplay(studyId, entry, overtaken)
   */
  private async openBrowserReplay(
    studyId: StudyId,
    entry: number,
    overtaken: AbortSignal,
  ): Promise<'yielded-to-live-run' | undefined> {
    this.standingSummaryRefusal = undefined
    // One deadline for the whole command, decided here: the wait for a standing load inside the open and the check of its result below both get what is left of it, so a load that outlasts the first wait is not waited for again.
    const resultWaitEndsAtMs = performance.now() + OPEN_REPLAY_RESULT_WAIT_MS
    try {
      await this.host.openRecording(
        studyId,
        overtaken,
        'study',
        resultWaitEndsAtMs,
      )
    } catch (error) {
      if (entry !== this.host.replayEntryRequest) return undefined
      // The replay is shown already; only its summary waited in vain for the work window, which the learner is told as a refused load is (the README's Open replay promise). Every other refusal reaches the command as before.
      if (error !== this.standingSummaryRefusal) throw error
      this.standingSummaryRefusal = undefined
      this.tellRefusedOpen(studyId, String(error), false)
      return undefined
    }
    const playback = this.host.playback!
    // A load that outlasts the bound is still running and has nothing to report yet.
    await playback
      .settle(undefined, this.resultWaitLeftMs(resultWaitEndsAtMs))
      .catch(() => undefined)
    // A bounded settle leaves the saves out; the selection write that the shown recording started is awaited here, so the command ends with the ledger naming it. It can wait behind this window's queued library writes and another window's storage lock, so it gets only what is left of the same bound, and a failed load's notice never waits longer.
    await awaitResponse(
      this.host.shownRecordingSelectionSaved,
      'the ledger write of the shown recording',
      undefined,
      this.resultWaitLeftMs(resultWaitEndsAtMs),
    ).catch(() => undefined)
    const state = playback.state()
    // The accepted open retired every earlier line of this kind, so this one is the lease's that cancelled the load during this command.
    if (
      state.studyId !== studyId &&
      this.host.errors.get('replay-control') ===
        REPLAY_YIELDED_TO_LIVE_RUN_MESSAGE
    ) {
      this.tellRefusedOpen(studyId, REPLAY_YIELDED_TO_LIVE_RUN_MESSAGE, false)
      return 'yielded-to-live-run'
    }
    if (
      state.studyId !== studyId ||
      state.readiness !== 'failed' ||
      !state.reason
    )
      return undefined
    // A learner's preview tab that blocks the open is answered with a choice and a retry, not a toast (F158).
    const answer = await this.resolveForeignPreviewRefusal(state.reason)
    if (answer === 'retry')
      return this.host.openLearningReplay(studyId, 'browser')
    this.tellRefusedOpen(studyId, state.reason, answer === 'told')
    return undefined
  }

  /**
   * Tells the learner why Open replay could not open a recording: one entry in Output › Codebook and, unless a notice has told it already, an editor notification; called by {@link openLearningReplay} for a failed load and for a refused summary reveal.
   * @param studyId - The study whose recording was to open.
   * @param reason - The failure's string form, which starts with the error's name (the controller keeps a failure so).
   * @param isAlreadyTold - `true` when the keep-open refusal has told the learner already, so a second notice would repeat it.
   * @example this.tellRefusedOpen(studyId, 'Error: Recorded source has not reached the matching native reader.', false)
   */
  private tellRefusedOpen(
    studyId: StudyId,
    reason: string,
    isAlreadyTold: boolean,
  ): void {
    // The failure also goes to Output › Codebook, as a test replay's failed open does, so the learner can copy it into a report (Cycle 0052 task 59), also after the keep-open refusal told it (task 81).
    this.host.diagnostics?.log({
      surface: 'open:recording',
      studyId,
      profile: REPOSITORY_BROWSER_PROFILE,
      cause: sanitizeCause(reason, this.host.privateRoots()),
    })
    if (isAlreadyTold) return
    void showPlainNotice(
      vscode.window,
      'error',
      `Codebook could not open the learning replay: ${withoutErrorName(reason)}`,
    )
  }

  /**
   * Answers an Open replay that a learner's preview tab refused with a modal warning that names the file, in both hosts (a toast is cut to one line in Cursor), and carries out the learner's choice; called by {@link openLearningReplay} and {@link openNodeHistoryFromHost} before they tell a failure (F158, D33).
   * Keep Tab Open pins the tab (it stops being a preview) and Close Tab closes it; each is followed by a retry of the open.
   * @param cause - The failure's words; only a {@link foreignPreviewObstacle} sentence in it is answered here.
   * @returns `retry` when the learner chose a way out and the open is to be retried; `told` when Keep Tab Open could not keep a non-text tab and has shown its own notice, so the caller adds none (F394); `unhandled` when the cause is another failure or the dialog was dismissed.
   * @example if ((await this.resolveForeignPreviewRefusal(cause)) === 'retry') return this.openLearningReplay(studyId)
   */
  private async resolveForeignPreviewRefusal(
    cause: string,
  ): Promise<'retry' | 'told' | 'unhandled'> {
    const obstacle = parseForeignPreviewObstacle(cause)
    if (!obstacle) return 'unhandled'
    const choice = await vscode.window.showWarningMessage(
      `Codebook cannot open the replay: "${obstacle.tabName}" is open as a preview tab in editor group ${obstacle.viewColumn}.`,
      {
        modal: true,
        detail: `The replay needs that group, and a preview tab would be replaced. Keep Tab Open keeps "${obstacle.tabName}" as a normal tab; Close Tab closes it. The replay opens again after either.`,
      },
      FOREIGN_PREVIEW_ACTION.keepOpen,
      FOREIGN_PREVIEW_ACTION.close,
    )
    if (!choice) return 'unhandled'
    const group = vscode.window.tabGroups.all.find(
      (candidate) =>
        candidate.viewColumn === obstacle.viewColumn &&
        candidate.tabs.some((tab) =>
          this.isNamedPreview(tab, obstacle.tabName),
        ),
    )
    const tab = group?.tabs.find((candidate) =>
      this.isNamedPreview(candidate, obstacle.tabName),
    )
    // The tab may be gone by now; the retry then decides.
    if (!group || !tab) return 'retry'
    // Only Close Tab closes the learner's tab; Keep Tab Open never does (F363).
    if (choice === FOREIGN_PREVIEW_ACTION.close) {
      await vscode.window.tabGroups.close([tab])
      return 'retry'
    }
    if (tab.input instanceof vscode.TabInputText) {
      await this.host.showTextDocumentNoted(tab.input.uri, {
        viewColumn: obstacle.viewColumn,
        preview: false,
        preserveFocus: true,
      })
      return 'retry'
    }
    return this.keepNonTextPreview(group, tab, obstacle.tabName)
  }

  /**
   * Tells whether a tab is the preview tab that a foreign-preview refusal names; used by {@link resolveForeignPreviewRefusal} to find the tab again after the dialog.
   * @param tab - A tab of the refused group.
   * @param tabName - The name the refusal gave ({@link editorTabName}).
   * @returns `true` for a preview tab of that name.
   * @example this.isNamedPreview(tab, 'sign-in-form.tsx') // => true
   */
  private isNamedPreview(tab: vscode.Tab, tabName: string): boolean {
    return tab.isPreview && this.host.editorTabName(tab) === tabName
  }

  /**
   * Keeps a learner's non-text preview tab (an image, a custom editor) open with the editor's own Keep Open command, which acts on the active tab of the focused group; called by {@link resolveForeignPreviewRefusal} for Keep Tab Open.
   * The extension API cannot pin such a tab, so its group takes the focus and the command runs only when the tab is that group's front tab. Otherwise the tab stays a preview, the open is not retried and the learner is told how to keep it.
   * @param group - The tab's group.
   * @param tab - The preview tab.
   * @param tabName - The tab's name, for the notice.
   * @returns `retry` when the tab is no longer a preview and the open is to be retried; `told` when it is still one and the learner has been told how to keep it.
   * @example if ((await this.keepNonTextPreview(group, tab, 'diagram.png')) === 'retry') retry()
   */
  private async keepNonTextPreview(
    group: vscode.TabGroup,
    tab: vscode.Tab,
    tabName: string,
  ): Promise<'retry' | 'told'> {
    const focusCommand = focusEditorGroupCommand(group.viewColumn)
    if (focusCommand && group.activeTab === tab) {
      await this.host.executeEditorCommand(focusCommand)
      // The command keeps the tab that is in front of the group the focus moved to; the tab is re-read after it.
      const focused = vscode.window.tabGroups.activeTabGroup
      if (focused.viewColumn === group.viewColumn && focused.activeTab === tab)
        await this.host.executeEditorCommand('workbench.action.keepEditor')
    }
    const stillPreview = vscode.window.tabGroups.all
      .filter((candidate) => candidate.viewColumn === group.viewColumn)
      .flatMap((candidate) => candidate.tabs)
      .some((candidate) => this.isNamedPreview(candidate, tabName))
    if (!stillPreview) return 'retry'
    void showPlainNotice(
      vscode.window,
      'warning',
      `Codebook could not keep "${tabName}" open. Double-click its tab to keep it, then choose Open replay again.`,
    )
    return 'told'
  }

  /**
   * Finds which saved study an id names for an entry that carries no profile: the status item and a Save's notice name a run of this window, whose profile tells it, also before the catalog lists the run.
   * @param studyId - The study id.
   * @returns The run's profile, else the one whose catalog lists the id; `undefined` for an id nothing here knows, which opens as a browser replay.
   * @example this.profileOfStudy(studyId) // => 'rust-test'
   */
  private profileOfStudy(studyId: StudyId): SavedStudyProfile | undefined {
    const profile = this.host.recordOfStudy(studyId)?.profile
    if (profile !== undefined)
      return isNodeHistoryProfile(profile) ? profile : 'browser'
    return NODE_HISTORY_PROFILES.find((candidate) =>
      this.host
        .nodeHistoryCatalogFor(candidate)
        .some((history) => history.studyId === studyId),
    )
  }

  /**
   * Says whether a replay is still opening for the learner's click or an agent's request; asked when a run starts, which ends it ({@link StudyWorkspace.makeWayForRun}).
   * @example this.isEntryUnderWay() // => true while the reader of a replay still arranges its panes
   */
  isEntryUnderWay(): boolean {
    return (
      this.nodeHistoryEntriesInProgress > 0 ||
      this.browserEntriesInProgress > 0 ||
      this.host.playback?.state().readiness === 'loading'
    )
  }

  /**
   * Opens a test replay for the learner's two entries, the status item's Open replay (and Open retained history) and a Saved studies choice: the summary composition is entered first (Cycle 0051, DS-A), then the shared open runs ({@link openNodeHistory}); called by {@link openLearningReplay} and by the reader's `node-history` message.
   * During a browser replay the learner is told that one replay shows at a time and may close it first (DS10). A failed open raises the load-failure notification with Show details and writes one Output › Codebook entry; a reader the open left in the summary composition with no replay shown goes back to the Study composition, so the Study pane stands open on Saved studies (X4, DS-G).
   * @param studyId - The test replay's study id.
   * @param revision - The reader revision a Saved studies choice belongs to, which a newer revision supersedes; omitted for the status item, whose open takes the revision current after the summary composition was entered (and a browser replay closed).
   * @param profile - The profile of the replay, which every step and the failure's words keep: another replay may share the id. Omitted, {@link profileOfStudy} finds it.
   * @returns Once the replay is shown, the learner declined to close a browser replay, or the failure was told.
   * @example await workspace.openNodeHistoryFromHost(studyId, undefined, 'rust-test')
   */
  async openNodeHistoryFromHost(
    studyId: StudyId,
    revision?: number,
    profile = this.profileOfHistory(studyId),
  ): Promise<void> {
    const entry = this.host.supersedeReplayEntries(),
      overtaken = this.host.replayEntryCancellation.signal
    this.nodeHistoryEntriesInProgress++
    const intent = this.host.openIntents.begin({
      studyId,
      profile,
    })
    // A control refused while this open is under way is newer than the open and keeps its line.
    const refusalsBefore = this.host.controlRefusals
    try {
      // Entries take turns entering the composition; a newer entry made meanwhile is the learner's latest choice (EN19).
      const previousTurn = this.nodeHistoryEntryTurn
      let releaseTurn!: () => void
      this.nodeHistoryEntryTurn = new Promise<void>((resolve) => {
        releaseTurn = resolve
      })
      this.nodeHistoryEntriesUnderWay++
      let entered = false
      try {
        await previousTurn
        entered = await this.enterCompositionForEntry(
          studyId,
          profile,
          entry,
          overtaken,
        )
      } finally {
        this.nodeHistoryEntriesUnderWay--
        releaseTurn()
      }
      if (!entered) {
        // The last superseded entry to end leaves the summary composition an earlier one built, when no entry is under way to fill it: a Return or a Close superseded them all (Cycle 0052 task 12).
        if (
          entry !== this.host.replayEntryRequest &&
          this.nodeHistoryEntriesUnderWay === 0
        )
          await this.host.leaveEmptySummaryComposition()
        return
      }
      if (entry !== this.host.replayEntryRequest) return
      const outcome = await this.host.openNodeHistory(
        studyId,
        revision ?? this.host.revision,
        profile ? { profile } : undefined,
      )
      if (outcome.status === 'superseded') {
        // A superseded open leaves the summary composition it entered when no newer replay stands in it, as a failed open does (Cycle 0052 task 13); an entry still under way fills or leaves that composition itself (task 35).
        if (this.nodeHistoryEntriesUnderWay === 0)
          await this.host.leaveEmptySummaryComposition()
        return
      }
      if (outcome.status !== 'failed') {
        // A replay that opened is a handled choice: the refusal an earlier open of a test or server replay left as a control line (the retry inside the failed entry is refused too) is stale beside it.
        if (
          this.host.controlRefusals === refusalsBefore &&
          this.host.dropChoiceRetiredErrors()
        )
          this.host.publish()
        // The learner's own replay open, after the replay is shown: the summary gets a tab of its own in the secondary side bar once per profile (F209, Issue 405 D1).
        await this.host.moveSummaryToOwnSideBarEntryOnce()
        return
      }
      if (
        (await this.answerFailedTestReplayOpen(
          studyId,
          profile,
          outcome.error,
        )) === 'retry'
      )
        return this.host.openNodeHistoryFromHost(studyId, undefined, profile)
    } finally {
      this.host.openIntents.drop(intent)
      this.nodeHistoryEntriesInProgress--
      this.releaseHeldBackReplay()
    }
  }

  /**
   * Lets the closed reader's replay that was held back for the entries be drawn again, by the next Open Study Workspace if no entry replaced it; a newer entry still in progress keeps the hold, so the views never draw the retained replay while it loads (Cycle 0056 task 32). Called by {@link openNodeHistoryFromHost} as each entry ends.
   * @example this.releaseHeldBackReplay()
   */
  private releaseHeldBackReplay(): void {
    if (this.nodeHistoryEntriesInProgress > 0 || !this.host.heldBackReplay)
      return
    // Republish only when the held selection is still the selected replay; an entry that adopted a history posted it already.
    const isStillHeld = this.host.isHeldBackSelection()
    this.host.heldBackReplay = undefined
    if (
      !isStillHeld ||
      !this.host.opened ||
      this.host.closing ||
      this.host.disposed
    )
      return
    this.host.lastPublished = undefined
    // A failing publish is reported and never replaces the entry's own result.
    try {
      this.host.publish()
    } catch (error) {
      this.host.report('control', error)
    }
  }

  /**
   * Brings a test replay entry into the summary composition in its turn: a browser replay is closed first when the learner agrees, and a refused entry is told like a failed open (F382, F384); called by {@link openNodeHistoryFromHost} while the entry holds its turn.
   * @param studyId - The test replay's study id.
   * @param profile - Its profile.
   * @param entry - The entry's ticket ({@link replayEntryRequest}).
   * @param overtaken - Aborts when a newer entry, a Return or a Close supersedes the ticket ({@link replayEntryCancellation}).
   * @returns `true` when the entry stands in the composition and is still the latest; `false` when a newer entry took over, the browser replay stays open, or the failure was told.
   * @example if (!(await this.enterCompositionForEntry(studyId, profile, entry, overtaken))) return
   */
  private async enterCompositionForEntry(
    studyId: StudyId,
    profile: NodeHistoryProfile | undefined,
    entry: number,
    overtaken: AbortSignal,
  ): Promise<boolean> {
    if (entry !== this.host.replayEntryRequest) return false
    // The learner's test replay supersedes a saved study that waits for the hidden editor area: the slot tabs that waited with it close now, before its own slot shows, so its tab is never closed as an earlier one's and a failed open leaves none behind (Cycle 0052 task 15).
    this.host.studyAwaitingEditorArea = undefined
    await this.host.closeSlotTabsAwaitingArea()
    // A Close, a Return or a newer entry during the slot close owns the reader now: this entry asks nothing more (Cycle 0052 task 35).
    if (entry !== this.host.replayEntryRequest) return false
    if (
      !(await this.closeBrowserReplayForTestReplay(profile, entry, overtaken))
    )
      return false
    if (entry !== this.host.replayEntryRequest) return false
    try {
      await this.host.enterSummaryCompositionForReplay(
        studyId,
        entry,
        overtaken,
      )
    } catch (error) {
      // A newer entry answers for the learner now; an entry whose focus wait its supersession aborted ends here quietly too.
      if (entry !== this.host.replayEntryRequest) return false
      // A refused entry is told like a failed replay open: one Output › Codebook entry and the notification, never a bare command failure (F382, F384).
      // A refusal for a main editor that reported no keyboard focus is not followed by a reopen: the reopen would meet the same guard, wait five seconds again and log the same entry a second time (Cycle 0060, N60). The composition is dropped without a measurement instead.
      if (error instanceof UnreportedEditorFocusError)
        this.dropEmptySummaryCompositionUnmeasured(error)
      else await this.host.leaveEmptySummaryComposition()
      this.tellTestReplayOpenFailure(
        studyId,
        profile,
        error,
        sanitizeCause(error, this.host.privateRoots()),
      )
      return false
    }
    return entry === this.host.replayEntryRequest
  }

  /**
   * Answers a test replay entry made during a browser replay: one replay shows at a time, so the learner is told so and may close the browser replay first (DS10); called by {@link enterCompositionForEntry}.
   * The notice is not modal: the browser replay it names is closed only while it is still the one shown and the entry is still the latest, so an answer never closes a replay opened after the notice.
   * The entry stops waiting for the answer once a newer entry, a Return or a Close overtakes it, so an unanswered notice never holds the next entry's turn; the notice stays on screen, and its later answer closes nothing (Cycle 0052 task 11).
   * @param profile - The replay's profile, which gives the notice its word.
   * @param entry - The entry's ticket ({@link replayEntryRequest}).
   * @param overtaken - Aborts when the ticket is superseded ({@link replayEntryCancellation}).
   * @returns `true` when no browser replay is open, or the learner closed the one named; `false` when it stays open or another replay or entry took over.
   * @example if (!(await this.closeBrowserReplayForTestReplay(profile, entry, overtaken))) return false
   */
  private async closeBrowserReplayForTestReplay(
    profile: NodeHistoryProfile | undefined,
    entry: number,
    overtaken: AbortSignal,
  ): Promise<boolean> {
    if (!this.host.browserReplayShown()) return true
    const studyId = this.host.selection.studyId,
      revision = this.host.playback?.state().revision
    const refusal = describeNodeLearningSave({ kind: 'open-refused', profile })
    const action = await untilAborted(
      Promise.resolve(
        showPlainNotice(
          vscode.window,
          'warning',
          refusal.text,
          ...(refusal.actions ?? []),
        ),
      ),
      overtaken,
    ).catch((error: unknown) => {
      // An overtaken entry stops waiting for its answer; the notice's own failure still reaches the caller.
      if (overtaken.aborted) return undefined
      throw error
    })
    if (
      action !== NODE_LEARNING_SAVE_ACTION.closeBrowserReplay ||
      entry !== this.host.replayEntryRequest ||
      !this.host.browserReplayShown() ||
      this.host.selection.studyId !== studyId ||
      this.host.playback?.state().revision !== revision
    )
      return false
    await this.host.returnCurrentSelection('learner')
    return !this.host.browserReplayShown()
  }

  /**
   * Answers a test replay open that failed: a learner's preview tab that blocked it gets its choice and a retry (F158), in the composition the open met it in; otherwise the empty summary composition is left and the failure is told once (DS-G), or only recorded when Keep Tab Open has told it already (F407). Called by {@link openNodeHistoryFromHost}.
   * @param studyId - The test replay's study id.
   * @param profile - Its profile.
   * @param error - What the open threw.
   * @returns `retry` when the learner chose a way out of a blocking preview; `told` once the failure is answered.
   * @example if ((await this.answerFailedTestReplayOpen(studyId, profile, outcome.error)) === 'retry') return this.openNodeHistoryFromHost(studyId, undefined, profile)
   */
  private async answerFailedTestReplayOpen(
    studyId: StudyId,
    profile: NodeHistoryProfile | undefined,
    error: unknown,
  ): Promise<'retry' | 'told'> {
    const cause = sanitizeCause(error, this.host.privateRoots())
    const answer = await this.resolveForeignPreviewRefusal(cause)
    if (answer === 'retry') return 'retry'
    // A failed open shows no replay in the summary composition: the Study composition comes back, with the failure on its line (DS-G). A newer entry still under way keeps that composition for its own replay (Cycle 0052 task 35).
    if (this.nodeHistoryEntriesUnderWay === 0)
      await this.host.leaveEmptySummaryComposition()
    // The keep-open refusal has told the learner already, so no second notification follows; the refusal is still recorded once in Output › Codebook, where other open refusals are, so a later take can tell why the replay did not open (F407).
    if (answer === 'told')
      this.host.diagnostics?.log({
        ...this.host.replayOpenDiagnosticIdentity(studyId, profile),
        studyId,
        cause,
      })
    else this.tellTestReplayOpenFailure(studyId, profile, error, cause)
    return 'told'
  }

  /**
   * Opens the summary composition for a test replay that is about to open (Cycle 0051, DS-A): a closed reader opens, and the Live composition and the Study composition give way to it, so the Study pane closes and the Learning summary takes the chat's place; called by {@link openNodeHistoryFromHost}.
   * Only a reader that already stands in the summary composition for a test replay (another test replay was shown) is left as it is; an earlier entry that failed after it left the Live composition is opened again, so the Application, the slot and the debugger never show without a transport (F384).
   * A closed reader keeps the replay it showed for the next Open Study Workspace ({@link close}); an entry for another replay holds that selection back ({@link heldBackReplay}) before {@link open} publishes, so the Learning summary never draws the closed reader's replay (its title, result and stop) while the chosen one opens, and a refused entry leaves it selected for the next Open Study Workspace (Cycle 0056 task 32). An entry for the same replay keeps it and shows it at once.
   * @throws What {@link open} throws; the caller tells it.
   * @param studyId - The test replay's study id.
   * @param entry - The entry's ticket ({@link replayEntryRequest}); an entry a newer one or a Return overtook while it waited for the work window reveals nothing.
   * @param overtaken - Aborts the waits for the work window and for the Learning summary view, in a standing composition and in {@link open}, when a newer entry, a Return or a Close supersedes the ticket, so the next entry's turn is not held for their bounds (Cycle 0052 tasks 40, 44 and 45).
   * @throws The abort's reason when the wait is overtaken; the caller ends quietly for a superseded ticket.
   * @example await this.enterSummaryCompositionForReplay(studyId, entry, overtaken)
   */
  async enterSummaryCompositionForReplay(
    studyId: StudyId,
    entry: number,
    overtaken: AbortSignal,
  ): Promise<void> {
    if (
      this.host.opened &&
      this.host.summaryComposition &&
      !this.host.liveComposition &&
      !this.host.recordingActive
    ) {
      // The composition stands already, but the learner may have hidden the summary and the bottom panel: the entry shows them again, so Open replay never ends with no visible replay (Cycle 0052 task 14). The reveal waits for the work window as open()'s does, and an entry overtaken meanwhile reveals nothing.
      await this.host.waitForRecordingWindow(overtaken, this.host.lifetime)
      if (entry !== this.host.replayEntryRequest) return
      // The reveal's wait for the summary view ends too when the entry is overtaken (Cycle 0052 task 45). It is the learner's own replay entry, so it may give the summary its own tab.
      await this.host.showLearningSummary(overtaken, true, false, false, true)
      return
    }
    this.host.hostOpeningTestReplay = true
    try {
      // A closed reader still holds the replay it showed for the next Open Study Workspace: while another replay's entry opens, no view draws it, and a refused entry leaves it selected (Cycle 0056 task 32).
      if (
        !this.host.opened &&
        this.host.selectedNodeHistory &&
        this.host.selectedNodeHistory.header.studyId !== studyId
      )
        this.host.heldBackReplay = { openToken: this.host.nodeHistoryOpenToken }
      // The open's waits for the work window end too when a newer entry, a Return or a Close supersedes this one (Cycle 0052 task 44).
      await this.host.open(overtaken)
    } finally {
      this.host.hostOpeningTestReplay = false
    }
  }

  /**
   * Returns the reader to the composition its selection asks for after a refused entry, without measuring the main editor: the summary composition and the Learning summary's replay document are withdrawn and the Study pane is created again at its destination, so the refusal shows there and the next selection or Open arranges the panes; called by {@link enterCompositionForEntry} for a refusal whose cause (a main editor that reported no keyboard focus) a second measurement would meet again after another wait.
   * @param refusal - The refusal the entry ended with; its sentence stands on the returned Study pane's control line until the next handled choice.
   * @returns Nothing; a reader that stands in no empty summary composition is left as it is.
   * @example this.dropEmptySummaryCompositionUnmeasured(error)
   */
  private dropEmptySummaryCompositionUnmeasured(
    refusal: UnreportedEditorFocusError,
  ): void {
    if (!this.host.standsInEmptySummaryComposition()) return
    this.host.forgetUnopenedComposition()
    // open() disposed the Study pane before its measurement failed: the pane is created again at its destination without a measurement, so the refusal is told there and the reader never stands with no pane (Cycle 0060 final range, CR2-1).
    this.host.presentationMode = 'study-workspace'
    try {
      this.host.ensureContext()
      // The report publishes the pane with the refusal's line.
      this.host.report('node-history-control', refusal.message)
    } catch (error) {
      this.host.report('control', error)
    }
  }

  /**
   * Names the Output › Codebook entry's surface and profile for a replay that did not open; called by {@link tellTestReplayOpenFailure} and {@link answerFailedTestReplayOpen}.
   * @param studyId - The replay's study id.
   * @param profile - Its profile; omitted, {@link profileOfStudy} finds it.
   * @returns The one of {@link REPLAY_OPEN_IDENTITIES} with that profile (`open:server-replay` with `node-server`); `open:test-replay` with `node-test` for a test replay and for a replay nothing here knows.
   * @example this.replayOpenDiagnosticIdentity(studyId, 'node-server') // => { surface: 'open:server-replay', profile: 'node-server' }
   */
  replayOpenDiagnosticIdentity(
    studyId: StudyId,
    profile: NodeHistoryProfile | undefined = this.profileOfHistory(studyId),
  ): ReplayOpenDiagnosticIdentity {
    return (
      REPLAY_OPEN_IDENTITIES.find((identity) => identity.profile === profile) ??
      TEST_REPLAY_OPEN_IDENTITY
    )
  }

  /** Gives the history profile {@link profileOfStudy} finds for an id; `undefined` for a browser study and an id nothing here knows. @example this.profileOfHistory(studyId) // => 'bash-script' */
  private profileOfHistory(studyId: StudyId): NodeHistoryProfile | undefined {
    const profile = this.profileOfStudy(studyId)
    return profile === 'browser' ? undefined : profile
  }

  /**
   * Names a replay that did not open for the failure notification, as Saved studies names it: a test by its file and titles, any other replay by its saved title or question; the study id when no catalog lists it.
   * @param studyId - The replay's study id.
   * @param profile - Its profile.
   * @returns The name the notification quotes.
   * @example this.replayOpenFailureTitle(studyId, 'node-server') // => 'Creating an item'
   */
  private replayOpenFailureTitle(
    studyId: StudyId,
    profile: NodeHistoryProfile,
  ): string {
    const history = this.host
      .nodeHistoryCatalogFor(profile)
      .find((candidate) => candidate.studyId === studyId)
    if (!history) return studyId
    return history.profile === 'node-test'
      ? [history.testFile, ...(history.testTitles ?? [])].join(' › ')
      : (history.title ?? history.question)
  }

  /**
   * Tells the learner that a test replay did not open: one Output › Codebook entry, written before this returns, and the load-failure notification, whose Show details button opens the channel; called by {@link openNodeHistoryFromHost} and {@link enterCompositionForEntry}.
   * The notification's answer is never awaited: an error notification stays on screen until the learner answers it, and the entry that raised it holds the next entry's turn, so waiting would leave every later choice with no notice and no Output entry (N55-F4, Cycle 0056 task 17). The answer opens the channel whenever it comes.
   * @param studyId - The test replay's study id.
   * @param profile - Its profile.
   * @param error - What the open threw.
   * @param cause - The sanitized cause of that error.
   * @example this.tellTestReplayOpenFailure(studyId, profile, outcome.error, cause)
   */
  private tellTestReplayOpenFailure(
    studyId: StudyId,
    profile: NodeHistoryProfile | undefined,
    error: unknown,
    cause: string,
  ): void {
    const stack = sanitizedStack(error, this.host.privateRoots())
    const identity = this.host.replayOpenDiagnosticIdentity(studyId, profile)
    this.host.diagnostics?.log({
      ...identity,
      studyId,
      cause,
      ...(stack ? { stack } : {}),
    })
    const failure = describeNodeLearningSave({
      kind: 'open-failed',
      // A server, script, Rust test or Extension replay that cannot open is worded as one, never as a test replay, also before Saved studies lists it.
      ...(identity.profile === NODE_TEST_PROFILE
        ? {}
        : { profile: identity.profile }),
      title: this.replayOpenFailureTitle(studyId, identity.profile),
      cause,
    })
    // The answer is handled whenever it arrives, outside every entry's turn.
    void Promise.resolve(
      showPlainNotice(
        vscode.window,
        'error',
        failure.text,
        ...(failure.actions ?? []),
      ),
    ).then(
      (action) => {
        if (action === NODE_LEARNING_SAVE_ACTION.showDetails)
          this.host.diagnostics?.show()
      },
      (error: unknown) => this.host.report('control', error),
    )
  }

  /**
   * Opens the replay of a run without a page again that a closed reader kept; {@link StudyWorkspace.open} calls it after each entry, and only the learner's own into a closed reader has such a replay to open. A page's replay comes back through {@link revealPlaybackForEntry}.
   * Why it is read again: a Close ends its debugger and its transport, so what the reader kept could be read, but neither played nor inspected. It returns to the place the learner left, as from the Learning Library, and its values come forward once.
   * @param entry - The entry that has just run to its end.
   * @returns Once the replay stands again, or its failure is told in the reader; at once for every other entry, and when the reader kept no such replay.
   * @example await this.reopenKeptHistory(request) // Codebook: Open Study Workspace after a Close during a script's replay
   */
  async reopenKeptHistory(entry: ReaderEntryRequest): Promise<void> {
    const { firstOpen, origin, forAgent } = entry
    const isLearnersOpen = firstOpen && origin === 'study' && !forAgent
    const kept = isLearnersOpen ? this.keptHistory(entry) : undefined
    if (!kept) return
    const { studyId } = kept.header
    const profile = this.host.selectedNodeHistoryProfile()
    const intent = this.host.openIntents.begin({
      studyId,
      profile,
    })
    await this.host.openNodeHistory(studyId, this.host.revision, {
      profile,
      countChoice: false,
    })
    this.host.openIntents.drop(intent)
  }

  /** Finds the history a reader that was closed still shows; none while it opens for another entry's replay, for a page's, or once the learner chose another study during the entry. @example this.keptHistory(entry)?.header.studyId */
  private keptHistory({
    historyRequest,
  }: ReaderEntryRequest): NodeTestHistoryIndex | undefined {
    return this.host.hostOpeningTestReplay ||
      this.host.recordingActive ||
      this.host.historyRequest !== historyRequest
      ? undefined
      : this.host.selectedNodeHistory
  }

  /**
   * Opens a saved test history in the Study pane, the Application pane and the replay debugger at its saved reader position, or without one on its first stop whose source verifies, or on its first event when none does (DS1); the open the Study pane's `node-history` message and {@link openNodeHistoryFromHost} share.
   * Each open takes a request token from the same counter as the pane's history requests (EN19), so a host open and a pane open never interleave their writes: a later request supersedes this one.
   * @param studyId - The test history's study id.
   * @param revision - The reader revision the open belongs to; a newer revision supersedes it.
   * @returns `opened`, `superseded` by a newer request, revision or close, or `failed` with the error, which the reader also shows.
   * @example await this.openNodeHistory(studyId, this.revision) // => { status: 'opened' }
   */
  async openNodeHistory(
    studyId: StudyId,
    revision: number,
    options?: { profile?: NodeHistoryProfile; countChoice?: boolean },
  ): Promise<
    { status: 'opened' | 'superseded' } | { status: 'failed'; error: unknown }
  > {
    const request = ++this.host.historyRequest
    if (options?.countChoice !== false) this.host.studyChoices++
    // A test replay that plays stops before another one opens: a failed open leaves it on its last committed moment with no timer running, and a shown replay never moves behind the opening (DS-A, DS-G).
    this.host.nodeHistoryPlaybackController?.pause()
    try {
      // The opening marker is set inside the try, so its finally ends it even when the first publish throws.
      this.host.pendingNodeHistory = request
      this.host.pendingNodeHistoryStudyId = studyId
      this.savedWhileOpening = []
      this.host.loading = true
      this.host.publish()
      await this.host.replayDebuggers.replaceUnavailable()
      const opening = await this.host.readNodeHistoryOpening(
        studyId,
        request,
        revision,
        options?.profile,
      )
      if (!opening) return { status: 'superseded' }
      const {
        history,
        learningDecision,
        learningMaterial,
        figures,
        positionError,
        serverReplay,
        extensionReplay,
      } = opening
      this.host.nodeHistoryPlaybackController?.dispose()
      this.host.replayDebuggers.current?.invalidate()
      this.host.selectedNodeHistoryRequest++
      this.forgetOtherOutputReadings(history.header.studyId)
      this.host.selectedNodeHistory = history
      this.host.selectedServerReplay = serverReplay
      this.host.selectedExtensionReplay = extensionReplay
      this.host.extensionShownFrame = undefined
      this.host.extensionNativeShown = undefined
      // The frames of the replay shown before are not kept; the new replay reads its own from its folder, by hash.
      this.host.extensionFrames = extensionReplay
        ? new ExtensionReplayFrameCache(
            this.host.nodeHistoryRepository!.extensionHistories.historyDirectory(
              history.header.studyId,
            ),
          )
        : undefined
      this.host.nodeHistoryOpenToken = request
      // The pending close failure of another replay's withdrawn selection is not this replay's (F365).
      this.host.nodeSourceSlotCloseFailure = undefined
      // Admitting another history permanently retires the prior exact Wiki visit; refused reads leave it intact.
      this.host.repositoryObservation = undefined
      this.host.selectedNodeHistoryLearningDecision = learningDecision
      this.host.selectedNodeHistoryLearningMaterial = learningMaterial
      this.host.selectedNodeHistoryFigures = figures
      this.host.heldExplanation.reset(studyId)
      for (const saved of this.savedWhileOpening)
        this.host.takeSavedExplanation(...saved)
      this.host.selectedNodeHistoryPage = 0
      this.host.selectedNodeHistorySequence = undefined
      this.host.nodeSurfacesSequence = undefined
      this.host.requestedNodeHistorySequence = undefined
      this.host.nodeHistoryLeftFor = undefined
      this.host.selectedNodeHistoryStepId = undefined
      this.host.selectedNodeHistoryDebugAvailable = false
      this.host.selectedNodeHistoryValuesUninspected = false
      // A test or server history has no application frames, and an Extension replay's frames load with its first moment: either way the pixels of the prior browser study go at once.
      this.host.presentApplication(this.host.message())
      // Each opened history gets its own controller; the present callback is bound to this study.
      this.host.nodeHistoryPlaybackController =
        new NodeHistoryPlaybackController({
          present: async (sequence, isCurrent) => {
            const selectedHistory = this.host.selectedNodeHistory
            if (!selectedHistory || selectedHistory.header.studyId !== studyId)
              throw new Error(this.host.replayRefusal('changedDuringPlayback'))
            await this.host.requestNodeHistoryEvent(selectedHistory, sequence, {
              publish: false,
              alignPlayback: false,
              isCurrent,
            })
          },
          changed: () => this.host.publish(),
          failed: (error) => this.host.report('control', error),
          replayKind: () => this.host.replayKind(),
        })
      const initialSequence = this.openingSequence(opening)
      this.host.nodeHistoryPlaybackController.open(
        history.entries.map((entry) => ({
          sequence: entry.sequence,
          elapsedMs: entry.elapsedMs,
        })),
        initialSequence,
        // A server recording's timeline ends at its `end` entry, which may come after the last event.
        serverReplay?.model.endedAtMs,
      )
      if (positionError)
        this.host.reportTestReplayFailure('history-position', positionError)
      await this.presentOpeningMoment(history, initialSequence)
      if (this.historyOpenSuperseded(request, revision))
        return { status: 'superseded' }
      this.endNodeHistoryOpening(request)
      this.host.loading = false
      this.host.publish()
      return { status: 'opened' }
    } catch (error) {
      if (this.historyOpenSuperseded(request, revision))
        return { status: 'superseded' }
      this.endNodeHistoryOpening(request)
      this.host.loading = false
      this.host.reportTestReplayFailure('archive', error)
      this.host.publish()
      return { status: 'failed', error }
    } finally {
      const endedHere = this.endNodeHistoryOpening(request)
      // A request discarded only because the reader's revision changed is still the latest; nothing else ends the loading state it set.
      if (this.host.loading && this.host.isLatestHistoryRequest(request)) {
        this.host.loading = false
        this.host.publish()
      } else if (endedHere && !this.host.closing) {
        // A render that ended the loading state meanwhile leaves the panes on this open's loading line until they are published again.
        this.host.publish()
      }
    }
  }

  /**
   * Shows the moment a history replay opens at on every surface; called by {@link openNodeHistory}.
   * @param history - The history that opens.
   * @param sequence - The event to stand at; without one the replay stands in front of its first event.
   * @example await this.presentOpeningMoment(history, 2)
   */
  private async presentOpeningMoment(
    history: NodeTestHistoryIndex,
    sequence: number | undefined,
  ): Promise<void> {
    if (sequence !== undefined)
      await this.host.requestNodeHistoryEvent(history, sequence, {
        publish: false,
        alignPlayback: false,
        keepOpenWithoutDebugger: true,
        keepSavedPlace: true,
      })
    else {
      // In front of its first event the replay shows nothing that has to wait; whoever goes on from here wants to see the answer.
      this.host.heldExplanation.endHold()
      if (history.entries.length > 0)
        await this.host.showNodeHistoryStart(history)
    }
    // A moment without a stop selects nothing in a debugger that runs already, which reads "Not recorded at this moment" since the replay before it was left.
    await this.host.openIntents.spendOnShownMoment()
  }

  /**
   * Remembers an explanation that was saved while its replay is opening, so that the replay does not keep the older one it read; called by {@link StudyWorkspace.nodeHistoryLearningMaterialSaved} for every save of this window.
   * @param saved - The study id, the saved revision, its profile and its figures.
   * @example this.replayOpening.noteSavedExplanation(studyId, material, 'node-test', figures)
   */
  noteSavedExplanation(
    ...saved: Parameters<ReplayOpeningHost['takeSavedExplanation']>
  ): void {
    if (this.host.pendingNodeHistoryStudyId === saved[0])
      this.savedWhileOpening.push(saved)
  }

  /** Forgets where the learner read another replay's output: only the shown replay's reading is kept. Called by {@link openNodeHistory} before it selects the opened history. @example this.forgetOtherOutputReadings(history.header.studyId) */
  private forgetOtherOutputReadings(studyId: StudyId): void {
    if (this.host.selectedNodeHistory?.header.studyId !== studyId)
      this.host.nodeOutputReadings.clear()
  }

  /**
   * Ends a test replay open's own marker, which alone says that a test replay is opening ({@link nodeHistoryViews}): a render that ends the shared loading state meanwhile never ends it; called by {@link openNodeHistory} before its last publish and in its `finally`.
   * @param request - The open's request token.
   * @returns `true` when this call ended the open's marker; `false` when a newer open owns it or it was already ended.
   * @example this.endNodeHistoryOpening(request) // => true
   */
  private endNodeHistoryOpening(request: number): boolean {
    // A newer Node history request owns the marker by then.
    if (this.host.pendingNodeHistory !== request) return false
    this.host.pendingNodeHistory = undefined
    this.host.pendingNodeHistoryStudyId = undefined
    return true
  }

  /**
   * Reads what opening a test history shows besides its journal (the learner's decision, the learning material and the saved reader position), stopping as soon as a newer request, a newer reader revision or the reader's close supersedes the open; called by {@link openNodeHistory}.
   * A decision or material that cannot be read is reported and left out, and a position that cannot be read is returned as its error, which the open reports once the replay is selected.
   * @param studyId - The test history's study id.
   * @param request - The open's request token.
   * @param revision - The reader revision the open belongs to.
   * @returns The history with what was read, or `undefined` once the open is superseded.
   * @throws When the journal itself cannot be read or verified.
   * @example await this.readNodeHistoryOpening(studyId, request, this.revision) // => { history, learningDecision, learningMaterial, savedSequence, positionError }
   */
  async readNodeHistoryOpening(
    studyId: StudyId,
    request: number,
    revision: number,
    profile?: NodeHistoryProfile,
  ): Promise<NodeHistoryOpening | undefined> {
    const resolved = profile
      ? this.host.nodeHistoryRepository?.storeFor(profile)
      : this.host.nodeHistoryRepository?.resolve(studyId)
    // A server, script, extension or Rust test replay opens through its own profile's path.
    const ownOpening =
      resolved === undefined
        ? undefined
        : this.readOwnProfileOpening(resolved, studyId, request, revision)
    if (ownOpening !== undefined) return ownOpening
    const store = this.host.nodeHistoryStore!
    // The replay shows the run's moments only, never a storage-only entry of its journal.
    const history = testReplayHistoryOf(await store.read(studyId))
    if (this.historyOpenSuperseded(request, revision)) return undefined
    const sidecars = await this.readOpeningSidecars(
      store,
      studyId,
      request,
      revision,
    )
    return sidecars && { history, ...sidecars }
  }

  /**
   * Starts the opening of a resolved history whose profile has an opening path of its own (server, script, Rust test, Chrome extension); called by {@link readNodeHistoryOpening}, which reads a test history itself.
   * A script replay and a Rust test replay open through the server's path, each dressed with its own words.
   * @param resolved - The store that holds the study, with its profile.
   * @param studyId - The history's study id.
   * @param request - The open's request token.
   * @param revision - The reader revision the open belongs to.
   * @returns The opening under way, or `undefined` for a test history.
   * @example this.readOwnProfileOpening({ profile: 'rust-test', store }, studyId, request, this.revision) // => a promise of { history, serverReplay, savedSequence }
   */
  private readOwnProfileOpening(
    resolved: ResolvedNodeHistory,
    studyId: StudyId,
    request: number,
    revision: number,
  ): Promise<NodeHistoryOpening | undefined> | undefined {
    if (resolved.profile === 'node-test') return undefined
    return resolved.profile === 'chrome-extension'
      ? this.readExtensionHistoryOpening(
          resolved.store,
          studyId,
          request,
          revision,
        )
      : this.readRunHistoryOpening(resolved, studyId, request, revision)
  }

  /** Opens the history of a run with a server-shaped replay through the one path they share, in the words of its profile ({@link RUN_REPLAY_FLAVORS}). Called by {@link readOwnProfileOpening}. */
  private readRunHistoryOpening<Profile extends keyof RunHistoryTypes>(
    resolved: {
      [Own in Profile]: {
        profile: Own
        store: NodeHistoryStore<RunHistoryTypes[Own]>
      }
    }[Profile],
    studyId: StudyId,
    request: number,
    revision: number,
  ): Promise<NodeHistoryOpening | undefined> {
    return this.readServerHistoryOpening<RunHistoryTypes[Profile]>(
      resolved.store,
      studyId,
      request,
      revision,
      RUN_REPLAY_FLAVORS[resolved.profile],
    )
  }

  /**
   * Reads a server, script, Rust test or Rust binary history for its replay: the journal, the same sidecars a test replay reads, its summary's learning verdict, then the presentation that dresses it in the shared replay path; a history another window is still recording is refused, as it opens only once sealed or interrupted. Called by {@link readNodeHistoryOpening} for a study id the repository resolves to the server, script, Rust test or Rust binary store.
   * A saved reader position on a storage-only entry (a source entry or a send mark) restores the nearest earlier learner event.
   * @param store - The server store the repository resolved.
   * @param studyId - The server history's study id.
   * @param request - The open's request token.
   * @param revision - The reader revision the open belongs to.
   * @returns The test-shaped history with the presentation and what was read, or `undefined` once the open is superseded.
   * @throws When the journal cannot be read or verified, or the history is still being recorded.
   * @example await this.readServerHistoryOpening(store, studyId, request, this.revision) // => { history, serverReplay, savedSequence }
   */
  private async readServerHistoryOpening<
    Types extends RunHistoryTypes[keyof RunHistoryTypes],
  >(
    store: NodeHistoryStore<Types>,
    studyId: StudyId,
    request: number,
    revision: number,
    flavor: RunReplayFlavor<Types>,
  ): Promise<NodeHistoryOpening | undefined> {
    const journal = await this.readOpenableJournal(
      store,
      studyId,
      request,
      revision,
      flavor.stillRecording,
    )
    if (!journal) return undefined
    const sidecars = await this.readOpeningSidecars(
      store,
      studyId,
      request,
      revision,
    )
    if (!sidecars) return undefined
    // A summary that cannot be read leaves the learning verdict unknown: the open says so on the learning line instead of reading as "explanation not saved".
    const summary = await store.summarize(studyId).catch((error: unknown) => {
      // A read that another open superseded meanwhile has no replay left to say it about.
      if (this.historyOpenSuperseded(request, revision)) return undefined
      this.host.reportTestReplayFailure(
        'history-learning',
        error,
        flavor.summaryFailure,
      )
      return undefined
    })
    if (this.historyOpenSuperseded(request, revision)) return undefined
    const serverReplay = flavor.present(journal, summary)
    const restored =
      sidecars.savedSequence === undefined
        ? undefined
        : restoreServerPlayhead(serverReplay.model, sidecars.savedSequence)
    return {
      history: serverReplay.history,
      serverReplay,
      ...sidecars,
      savedSequence: restored?.sequence,
    }
  }

  /**
   * Reads a history's verified journal for its replay and refuses one another window is still recording, which opens once sealed or interrupted; called by {@link readServerHistoryOpening} and {@link readExtensionHistoryOpening}.
   * @param store - The store the repository resolved.
   * @param studyId - The history's study id.
   * @param request - The open's request token.
   * @param revision - The reader revision the open belongs to.
   * @param stillRecording - The profile's sentence for a history still being recorded.
   * @returns The journal, or `undefined` once the open is superseded.
   * @throws When the journal cannot be read or verified, or the history is still being recorded.
   * @example const journal = await this.readOpenableJournal(store, studyId, request, this.revision, NODE_SERVER_REPLAY_TEXT.stillRecording)
   */
  private async readOpenableJournal<Types extends HistoryTypes>(
    store: NodeHistoryStore<Types>,
    studyId: StudyId,
    request: number,
    revision: number,
    stillRecording: string,
  ): Promise<HistoryIndexOf<Types> | undefined> {
    const journal = await store.read(studyId)
    if (this.historyOpenSuperseded(request, revision)) return undefined
    if (journal.status === 'recording') throw new Error(stillRecording)
    return journal
  }

  /**
   * Reads a chrome-extension history for its replay: the journal dressed in the shared replay path, the learner's decision and the saved reader position restored to the nearest event at or before it; a history another window is still recording is refused, as it opens once sealed or interrupted. Called by {@link readNodeHistoryOpening} for a study id the repository resolves to the extension store.
   * The history's saved learning material is read as a server replay's is; a history without material shows its recording alone.
   * @param store - The extension store the repository resolved.
   * @param studyId - The history's study id.
   * @param request - The open's request token.
   * @param revision - The reader revision the open belongs to.
   * @returns The test-shaped history with the presentation and what was read, or `undefined` once the open is superseded.
   * @throws When the journal cannot be read or verified, or the history is still being recorded.
   * @example await this.readExtensionHistoryOpening(store, studyId, request, this.revision) // => { history, extensionReplay, savedSequence }
   */
  private async readExtensionHistoryOpening(
    store: NodeHistoryStore<ExtensionHistoryTypes>,
    studyId: StudyId,
    request: number,
    revision: number,
  ): Promise<NodeHistoryOpening | undefined> {
    const journal = await this.readOpenableJournal(
      store,
      studyId,
      request,
      revision,
      NODE_EXTENSION_REPLAY_TEXT.stillRecording,
    )
    if (!journal) return undefined
    // The same sidecars a test or server replay reads: the decision, the saved position and the learning material (a material that cannot be read is reported and left out).
    const sidecars = await this.readOpeningSidecars(
      store,
      studyId,
      request,
      revision,
    )
    if (!sidecars) return undefined
    const extensionReplay = adaptExtensionReplay(journal)
    // A saved sequence that names no timeline event (a capture or a pin) restores the nearest earlier event.
    const restored =
      sidecars.savedSequence === undefined
        ? undefined
        : restoreExtensionPlayhead(
            extensionReplay.model,
            sidecars.savedSequence,
          )
    return {
      history: extensionReplay.history,
      extensionReplay,
      ...sidecars,
      savedSequence: restored?.sequence,
    }
  }

  /**
   * Reads what opening a history shows besides its journal (the learner's decision, the learning material with its figures and the saved reader position) from either profile's store, stopping as soon as a newer request, a newer reader revision or the reader's close supersedes the open; called by {@link readNodeHistoryOpening}, {@link readServerHistoryOpening} and {@link readExtensionHistoryOpening}.
   * A decision, a material or figures that cannot be read are reported and left out, and a position that cannot be read is returned as its error, which the open reports once the replay is selected.
   * @param store - The store that holds the history.
   * @param studyId - The history's study id.
   * @param request - The open's request token.
   * @param revision - The reader revision the open belongs to.
   * @returns What was read, or `undefined` once the open is superseded.
   * @example await this.readOpeningSidecars(store, studyId, request, this.revision) // => { learningDecision, learningMaterial, savedSequence, positionError }
   */
  private async readOpeningSidecars<
    Types extends HistoryTypes & { Material: NodeLearningMaterialOfHistory },
  >(
    store: NodeHistoryStore<Types>,
    studyId: StudyId,
    request: number,
    revision: number,
  ): Promise<
    | {
        learningDecision?: NodeTestHistoryLearningDecision
        learningMaterial?: NodeLearningMaterialOfHistory
        figures?: readonly SavedFigure[]
        savedSequence?: number
        isPlaceUnderQuestion?: boolean
        positionError?: unknown
      }
    | undefined
  > {
    const progress = await this.readOpeningProgress(
      store,
      studyId,
      request,
      revision,
    )
    if (!progress) return undefined
    const reported = (error: unknown): undefined => {
      this.host.reportTestReplayFailure('history-learning', error)
    }
    for (;;) {
      const learningMaterial = await store
        .readLearningMaterial(studyId)
        .catch(reported)
      if (this.historyOpenSuperseded(request, revision)) return undefined
      // Figures belong to an explanation; one that could not be read shows none.
      if (!learningMaterial) return progress
      const figures = await store
        .readFigures(studyId, learningMaterial.revision)
        .catch((error: unknown) => {
          reported(error)
          return []
        })
      const isPlaceUnderQuestion =
        asksForGuess(figures) &&
        (await store.isReaderPositionUnder(studyId, learningMaterial))
      if (this.historyOpenSuperseded(request, revision)) return undefined
      // A save that landed between the two reads replaced both, so both are read again.
      if (figures)
        return {
          ...progress,
          learningMaterial,
          figures,
          isPlaceUnderQuestion,
        }
    }
  }

  /**
   * Reads the part of an open that every profile shares: the learner's decision and the saved reader position, stopping as soon as a newer request, a newer reader revision or the reader's close supersedes the open; called by {@link readOpeningSidecars} and {@link readExtensionHistoryOpening}.
   * A decision that cannot be read is reported and left out, and a position that cannot be read is returned as its error, which the open reports once the replay is selected.
   * @param store - The store that holds the history.
   * @param studyId - The history's study id.
   * @param request - The open's request token.
   * @param revision - The reader revision the open belongs to.
   * @returns The decision and the position, or `undefined` once the open is superseded.
   * @example await this.readOpeningProgress(store, studyId, request, this.revision) // => { learningDecision, savedSequence, positionError }
   */
  private async readOpeningProgress<Types extends HistoryTypes>(
    store: NodeHistoryStore<Types>,
    studyId: StudyId,
    request: number,
    revision: number,
  ): Promise<
    | {
        learningDecision?: NodeTestHistoryLearningDecision
        savedSequence?: number
        positionError?: unknown
      }
    | undefined
  > {
    const learningDecision = await store
      .readLearningDecision(studyId)
      .catch((error: unknown) => {
        this.host.reportTestReplayFailure('progress', error)
        return undefined
      })
    if (this.historyOpenSuperseded(request, revision)) return undefined
    const position = await store.readReaderPosition(studyId).then(
      (savedSequence) => ({ savedSequence, positionError: undefined }),
      (positionError: unknown) => ({ savedSequence: undefined, positionError }),
    )
    if (this.historyOpenSuperseded(request, revision)) return undefined
    return { learningDecision, ...position }
  }

  /**
   * Chooses the moment a history replay opens at (DS1); called by {@link openNodeHistory} once its explanation is in place.
   * @param opening - What the open read.
   * @returns
   * - The place the learner left ({@link isPlaceOfLearner}), also behind an answer
   * - Else {@link landingSequence}'s moment, or the last one before the first answer when the explanation asks for a guess ({@link momentBeforeBets})
   * - `undefined` when nothing stands before that answer, and for a history with no event
   * @example this.openingSequence(opening) // => 1 when stop 2 holds the answer and nobody went there yet
   */
  private openingSequence({
    history,
    savedSequence,
    isPlaceUnderQuestion = false,
    serverReplay,
    extensionReplay,
  }: NodeHistoryOpening): number | undefined {
    const usual = this.landingSequence(history, serverReplay, extensionReplay)
    if (
      savedSequence !== undefined &&
      isPlaceOfLearner(savedSequence, usual, isPlaceUnderQuestion)
    )
      return savedSequence
    return momentBeforeBets(
      this.host.selectedNodeHistoryFigures,
      history.entries.map(({ sequence }) => sequence),
      usual,
    )
  }

  /**
   * Chooses the moment a replay opens at that the learner never moved: the first stop whose source verifies (a server replay: its first recorded stop, else its request), else its first event (DS1); called by {@link openingSequence}.
   * @param history - The history the replay moves over.
   * @param serverReplay - The server presentation, when the replay is one.
   * @returns The journal sequence to select; `undefined` for a history with no event.
   * @example this.landingSequence(history, undefined) // => 2 for an output, then a verified stop
   */
  private landingSequence(
    history: NodeTestHistoryIndex,
    serverReplay: ServerReplayPresentation | undefined,
    extensionReplay?: ExtensionReplayPresentation,
  ): number | undefined {
    if (serverReplay) return openingServerEvent(serverReplay.model)?.sequence
    // An Extension replay without a saved position opens on its first recorded stop, else its first event.
    if (extensionReplay)
      return openingExtensionEvent(extensionReplay.model)?.sequence
    return firstVerifiedStopSequence(history) ?? history.entries[0]?.sequence
  }

  /**
   * Says whether a test history's open lost its place: a newer history request took the reader, the reader's revision changed, or the reader is closing; read by {@link openNodeHistory} and {@link readNodeHistoryOpening} after each await.
   * @param request - The open's request token.
   * @param revision - The reader revision the open belongs to.
   * @returns `true` when the open must leave the reader as it is.
   * @example if (this.historyOpenSuperseded(request, revision)) return { status: 'superseded' }
   */
  private historyOpenSuperseded(request: number, revision: number): boolean {
    return (
      !this.host.isLatestHistoryRequest(request) ||
      revision !== this.host.revision
    )
  }

  /**
   * Marks the recording open an agent is about to ask the playback controller for, so the load it starts enters the reader as the agent's ({@link open} with `forAgent`, row 613); called by {@link StudyService.playback} for codebook_playback's `open`, right before its command.
   * The mark names the study and the revision the controller gives an accepted open; {@link loadPlayback} takes it for that load only.
   * @param studyId - The study the agent opens.
   * @returns The function that forgets the mark again, for an open the controller refused or answered without a load.
   * @example const forget = workspace.markAgentRecordingOpen(input.studyId)
   */
  markAgentRecordingOpen(studyId: StudyId): () => void {
    const mark = {
      studyId,
      revision: (this.host.playback?.state().revision ?? 0) + 1,
    }
    this.agentRecordingOpen = mark
    return (): void => {
      if (this.agentRecordingOpen === mark) this.agentRecordingOpen = undefined
    }
  }

  /**
   * Takes the agent's mark of the recording open that started this load, if any; asked once by {@link loadPlayback} before it arranges the reader. A chat's open makes no open of {@link ReplayOpenIntents}: it changes no side bar.
   * @param studyId - The study whose recording loads.
   * @returns The open an agent asked for ({@link markAgentRecordingOpen}), with what its {@link admission} found out; `undefined` for the learner's own open.
   * @example const forAgent = this.takeAgentRecordingOpen(studyId) !== undefined
   */
  private takeAgentRecordingOpen(studyId: StudyId): LoadOrigin | undefined {
    const mark = this.agentRecordingOpen
    // A mark for another study or another open belongs to no load of this one.
    if (
      mark?.studyId !== studyId ||
      mark.revision !== this.host.playback?.state().revision
    )
      return undefined
    this.agentRecordingOpen = undefined
    return mark.load ?? { studyId, origin: 'study', forAgent: true }
  }

  /**
   * What the open of a chat waits for in the player, before it takes the place of the replay that stands; the workspace gives it to the {@link PlaybackController}.
   * Why before the open and not in its load: the player lets go of what stands as an open begins, and the debugger of a test's replay is the same as a recording's. A learner who closes the notice then found their replay without its values.
   * With another replay that stands the recording is read here too, because that takes the longest, and the window is looked at once more after it: the learner can have gone to another editor group meanwhile. Whatever they choose while it waits is newer and ends it ({@link StudyWorkspace.supersedeReplayEntries}).
   */
  readonly admission: PlaybackAdmission = {
    // The mark names the revision the player goes to with this open.
    isNeeded: (studyId) =>
      this.agentRecordingOpen?.studyId === studyId &&
      this.agentRecordingOpen.revision ===
        (this.host.playback?.state().revision ?? 0) + 1,
    wait: async (studyId, signal) => {
      const load = this.takeAgentRecordingOpen(studyId)
      if (!load) return
      this.host.assertStudyNotMoving(studyId)
      await this.untilOvertaken(
        () => this.host.playback?.withdrawOpen(),
        async () => {
          await this.awaitPlaceForChatsReplay(load, signal)
          if (!this.isOtherReplayStanding(studyId)) return
          load.readAhead = await this.host.recordings!.read(studyId)
          signal.throwIfAborted()
          await this.awaitPlaceForChatsReplay(load, signal)
        },
      )
      signal.throwIfAborted()
      // The learner can have moved the replay that stood, so the load begins at the revision of now.
      this.agentRecordingOpen = {
        studyId,
        revision: this.host.playback?.state().revision ?? 0,
        load,
      }
    },
  }

  /** Whether the reader holds a replay of any kind, other than this recording's own; also a closed reader does that would bring it back. @example this.isOtherReplayStanding(studyId) // => false beside a live run, and for the recording on screen that is read again */
  private isOtherReplayStanding(studyId: StudyId): boolean {
    return this.host.recordingActive
      ? this.host.selection.studyId !== studyId
      : this.host.selectedNodeHistory !== undefined
  }

  /**
   * Tells whether the recording load that runs, or ran last, was asked for by an agent or by the Wiki, so that {@link StudyWorkspace.renderSelection} keeps refusing to place a recorded source the learner closed while that load runs.
   * The learner's own load places it again ({@link sendForLearner}); until the load's first ready moment the source render otherwise lets every load show its source (`replayLoadAwaitingReady`), which let an agent's `open` after a refused seek recreate the tab the learner closed.
   * @returns `true` while the latest load is an agent's or the Wiki's.
   * @example if (this.replayOpening.loadKeepsClosedSourceClosed()) refuseToPlaceTheClosedSource()
   */
  loadKeepsClosedSourceClosed(): boolean {
    return this.backgroundLoad
  }

  /**
   * Tells how long an entry waits for the learner to come to its window; asked by {@link StudyWorkspace.waitForRecordingWindow}.
   * A chat that works for minutes opens its replay while the learner reads elsewhere. Its load failed after the ten seconds of the learner's own open and did not come when they returned; now it stays a load that waits, as one whose pane is covered does, until they are back or something newer cancels it.
   * @returns No limit for the load of a chat's open; {@link RECORDING_WINDOW_FOCUS_WAIT_MS} for every other entry, whose learner is told to click in the window.
   * @example this.replayOpening.windowWaitMs() // => Infinity in the entry of a chat's open
   */
  windowWaitMs(): number {
    return isInChatsOpen() ? Infinity : RECORDING_WINDOW_FOCUS_WAIT_MS
  }

  /**
   * Tells who asked for the open that this load serves, and keeps the answer for the loads that restart it; asked once by {@link loadPlayback} before it arranges the reader.
   * A new open leaves its mark (the Wiki's intent, an agent's mark); the first load takes it. A restart after a visibility change finds no mark, so it takes the origin of the load it restarts instead of falling back to the learner's own.
   * @param studyId - The study whose recording loads.
   * @param restartsHiddenLoad - `true` for the read that the playback controller queued again for a hidden first load.
   * @returns `origin` `repository` for the Wiki's evidence open and `study` for every other; `forAgent` `true` for an agent's open.
   * @example const { origin, forAgent } = this.originOfLoad(studyId, false)
   */
  private originOfLoad(
    studyId: StudyId,
    restartsHiddenLoad: boolean,
  ): LoadOrigin {
    const restarted = this.originatingLoad
    // Only a restart of the same study's load inherits; every explicit open (any study) reads its own marks.
    if (restartsHiddenLoad && restarted?.studyId === studyId) return restarted
    const intent = this.host.repositoryRecordingOpen
    const chatsOpen = this.takeAgentRecordingOpen(studyId)
    const origin =
      intent?.studyId === studyId &&
      intent.revision === this.host.playback!.state().revision
        ? 'repository'
        : 'study'
    if (origin === 'repository') this.host.repositoryRecordingOpen = undefined
    const opened = chatsOpen ?? { studyId, origin, forAgent: false }
    this.originatingLoad = opened
    return opened
  }

  /**
   * Waits for the learner's press where a chat's open would take the keyboard ({@link letLearnerPlaceReplay}); asked by {@link admission}, before anything of the window or of the reader changes.
   * @param load - The chat's open, with the press it got already.
   * @param signal - The open's cancellation.
   * @throws When the learner closed the notice, and the cancellation's reason.
   * @example await this.awaitPlaceForChatsReplay(load, signal)
   */
  private async awaitPlaceForChatsReplay(
    load: LoadOrigin,
    signal: AbortSignal,
  ): Promise<void> {
    if (await letLearnerPlaceReplay(this.host, load, load.studyId, signal))
      this.notePress(load)
  }

  /**
   * Does the load of a chat's open, or the presentation of its first moment, without the learner's keyboard ({@link tryWithoutKeyboard}): when a step would take it, the learner is asked, and the work is done again once they pressed. Used by {@link loadPlayback} and {@link presentPlayback}; the work of every other open is done as it is.
   * Why the work is not held where it stopped: it stands in the queue of the window's layout, which every other arrangement waits for, and the groups it had measured can be others by the time of the press. A refused entry leaves the window as it was and is made to be retried.
   * The reader shows this recording as loading by then, so whatever the learner chooses meanwhile leaves it, as it leaves any replay.
   * @param signal - The load's cancellation.
   * @param work - The work, with the cancellation it has to keep; it runs a second time at most, because the press holds for the whole open.
   * @returns What `work` returns.
   * @throws What `work` throws; when the learner closed the notice, and the cancellation's reason.
   * @example await this.withLearnersPress(signal, (tried) => this.present(bundle, tried))
   */
  private async withLearnersPress<Result>(
    signal: AbortSignal,
    work: (signal: AbortSignal) => Promise<Result>,
  ): Promise<Result> {
    const load = this.originatingLoad
    if (!load?.forAgent || signal !== this.chatLoadSignal) return work(signal)
    const tried = await tryWithoutKeyboard(load, signal, work)
    if (tried !== 'needs-press') return tried.result
    await this.untilOvertaken(
      () => this.host.leavePlayback(),
      () => askToPlaceReplay(this.host.awaitedReplay, load.studyId, signal),
    )
    signal.throwIfAborted()
    this.notePress(load)
    return this.withLearnersPress(signal, work)
  }

  /** Notes the learner's press for a chat's open. They look at the replay then, so its values come forward too, as after their own open; for the rest the open stays the chat's. @example this.notePress(load) */
  private notePress(load: LoadOrigin): void {
    load.isKeyboardAllowed = true
    this.dropIntentAfterLoad(
      this.host.openIntents.begin({
        studyId: load.studyId,
        profile: 'browser',
      }),
    )
  }

  /**
   * Waits for the learner's press, unless something newer takes over: another replay, a Return, a Close or a run. A late press of the old notice then opens nothing, and the chat hears that its open was replaced.
   * @param withdraw - Leaves the load, which ends the wait through the load's own cancellation.
   * @param wait - The wait.
   * @returns What `wait` returns.
   * @throws What `wait` throws.
   * @example await this.untilOvertaken(() => this.host.leavePlayback(), () => askToPlaceReplay(this.host.awaitedReplay, studyId, signal))
   */
  private async untilOvertaken<Result>(
    withdraw: () => void,
    wait: () => Promise<Result>,
  ): Promise<Result> {
    const overtaken = this.host.replayEntryCancellation.signal
    overtaken.addEventListener('abort', withdraw, { once: true })
    try {
      return await wait()
    } finally {
      overtaken.removeEventListener('abort', withdraw)
    }
  }

  /** Notes for the load that begins what its origin decides: an agent's or the Wiki's load of a recording whose source the learner closed may not place that source again ({@link loadKeepsClosedSourceClosed}), the learner's own may; and a chat's takes no keyboard without a press ({@link withLearnersPress}). Called by {@link loadPlayback}. @example this.noteLoad('study', true, signal) */
  private noteLoad(
    origin: LoadOrigin['origin'],
    forAgent: boolean,
    signal: AbortSignal,
  ): void {
    this.backgroundLoad = forAgent || origin === 'repository'
    if (forAgent) this.chatLoadSignal = signal
  }

  /**
   * Loads immutable film/context before arranging its reader, restoring only the separately saved paused position.
   * The open that asked for the load (the learner's, the Wiki's or an agent's) is known from the marks it left; the first load takes them, so a load that a hidden Application pane cancelled before any moment committed and the next reveal restarts keeps that origin ({@link originatingLoad}) until an explicit new open replaces it.
   * @param studyId - The study whose recording loads.
   * @param signal - Cancels the load when a newer control supersedes it.
   * @param restartsHiddenLoad - `true` for the read that the playback controller queues again after a visibility change; it is no new open and takes no mark.
   * @example await this.loadPlayback(id, signal)
   */
  async loadPlayback(
    studyId: StudyId,
    signal: AbortSignal,
    restartsHiddenLoad = false,
  ): Promise<PlaybackData> {
    // Capture the actual existing holder before I/O or composition changes; later learner choices are preserved by native reveal options too.
    const preserveRecordingKeyboard = this.bottomPaneHoldsKeyboard()
    const load = this.originOfLoad(studyId, restartsHiddenLoad)
    this.noteLoad(load.origin, load.forAgent, signal)
    // An agent's open reaches this loader without openRecording; the same study on its way to the Trash is refused here too.
    this.host.assertStudyNotMoving(studyId)
    // A load that is done again after the learner's press keeps the recording it has read.
    let reading = load.readAhead && Promise.resolve(load.readAhead)
    load.readAhead = undefined
    const readIndex = (): Promise<PlaybackData['index']> =>
      (reading ??= this.host.recordings!.read(studyId))
    return this.withLearnersPress(signal, (tried) =>
      this.enterRecording(load, tried, {
        readIndex,
        restartsHiddenLoad,
        preserveRecordingKeyboard,
      }),
    )
  }

  /**
   * Makes a recording the reader's replay: the replay that stood leaves, the recording's saved parts are read, and the reader is arranged for it; the work of {@link loadPlayback}.
   * @param load - Who asked for the load.
   * @param signal - Cancels it, also right before a chat's open would take the keyboard.
   * @param options - How to get the recording, whether the load restarts one that a hidden pane ended, and whether the replay's controls had the keyboard as it began.
   * @returns What the player keeps of the recording.
   * @throws What a read or the reader's entry throws, and the cancellation's reason.
   * @example return this.enterRecording(load, signal, { readIndex, restartsHiddenLoad: false, preserveRecordingKeyboard: false })
   */
  private async enterRecording(
    { studyId, origin, forAgent }: LoadOrigin,
    signal: AbortSignal,
    {
      readIndex,
      restartsHiddenLoad,
      preserveRecordingKeyboard,
    }: {
      readIndex(): Promise<PlaybackData['index']>
      restartsHiddenLoad: boolean
      preserveRecordingKeyboard: boolean
    },
  ): Promise<PlaybackData> {
    await this.leaveForRecording(studyId, restartsHiddenLoad, signal)
    const index = await readIndex()
    signal.throwIfAborted()
    const { context, contextHash, contextReason } =
      await this.readContextOf(studyId)
    signal.throwIfAborted()
    await this.adoptArchiveOf(studyId, context, signal)
    signal.throwIfAborted()
    const figures = await this.readRecordingFigures(context)
    signal.throwIfAborted()
    this.selectLoadedStudy(studyId, context)
    if (!restartsHiddenLoad) this.holdExplanationOfOpen(studyId, origin)
    const opening = await this.openingOfLoad(origin, {
      index,
      context,
      figures,
    })
    signal.throwIfAborted()
    // A read that an entry's own reveal restarted (the reader was closed before the recording was read to its end) belongs to that entry, which arranges the recording's panes: opening the reader again from here would be refused by the presentation change that made the entry.
    if (
      this.host.recordingRevealedByEntry !==
      this.host.playback!.state().presentationRevision
    ) {
      // A run admitted during the reads above is older than this open: noted again, so the closed reader's open keeps the recording asked for now (Cycle 0162 review round).
      this.host.markRecordingActive()
      await this.host.open(signal, origin, preserveRecordingKeyboard, forAgent)
    }
    signal.throwIfAborted()
    await this.host.ensureReplayViewport(signal)
    signal.throwIfAborted()
    return {
      ...{ index, context, contextHash, contextReason, figures },
      preferredPositionMs: opening.positionMs,
      isOwnOpening: opening.isOwnOpening,
    }
  }

  /**
   * Leaves the replay that stands, and makes the loading recording the reader's; the first step of {@link enterRecording}, from which the earlier replay is gone.
   * @param studyId - The study whose recording loads.
   * @param restartsHiddenLoad - Whether a hidden pane restarts the load, which is no new open.
   * @param signal - The load's cancellation.
   * @throws The cancellation's reason, and what the start of a new recorded debugger throws.
   * @example await this.leaveForRecording(studyId, false, signal)
   */
  private async leaveForRecording(
    studyId: StudyId,
    restartsHiddenLoad: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    this.host.replayLoadAwaitingReady = true
    await this.host.replayDebuggers.replaceUnavailable(signal)
    signal.throwIfAborted()
    // A recording that loads retires a selected test replay, as choosing a browser study does: the pane then shows the recording's own pages (D20).
    // Only a selected replay is retired, so a load with none selected adds no wait before the recording becomes active.
    if (this.host.selectedNodeHistory) {
      await this.host.retireNodeHistorySelection()
      signal.throwIfAborted()
    }
    this.host.markRecordingActive()
    // A test replay retired for this recording left the summary its placeholder: the recording's loading, failure and retry need the reader's document there (Cycle 0052 task 35).
    if (this.host.summaryComposition) {
      this.host.giveSummaryItsDocument()
      this.host.lastPublished = undefined
    }
    this.forgetStepOfEarlierOpen(studyId, restartsHiddenLoad)
    // The reloaded recording is active again: a same-study Reload's mark has served its turn.
    this.host.recordingReloadStudyId = undefined
    // A browser replay starting ends any earlier record of tabs to close (F474).
    this.host.retiredBrowserReplayTabs = undefined
    this.host.pendingHistory = undefined
    // A study this window still holds (a run of this session) is selected with its own item: paired with the item shown before, every reader update until the recording is read failed with "Selected item belongs to another configured article.", and that line stayed.
    const heldStudy =
      studyId === this.host.activeArchive?.id
        ? this.host.activeArchive
        : this.host.selectedArchive?.id === studyId
          ? this.host.selectedArchive
          : undefined
    this.host.selection = heldStudy
      ? selectStudy(heldStudy, this.host.selection)
      : { ...this.host.selection, studyId, follow: false }
    this.showRecordingLoadingOnLiveViewport()
  }

  /** Reads the source and the values a recording was saved with; asked by {@link enterRecording}. @returns The context, or why it cannot be read: the replay opens without it then. @example await this.readContextOf(studyId) // => { context, contextHash } */
  private async readContextOf(
    studyId: StudyId,
  ): Promise<Pick<PlaybackData, 'context' | 'contextHash' | 'contextReason'>> {
    try {
      const { context, hash } = await this.host.recordings!.readContext(studyId)
      return { context, contextHash: hash }
    } catch (error) {
      return {
        contextReason: `Recorded source/value context unavailable: ${String(error)}`,
      }
    }
  }

  /**
   * Selects the saved study of a recording and tells the reader when it cannot be read, or changed since the recording's context was saved; asked by {@link enterRecording}.
   * @param studyId - The study whose recording loads.
   * @param context - The recording's saved context.
   * @param signal - The load's cancellation, after which nothing is selected.
   * @example await this.adoptArchiveOf(studyId, context, signal)
   */
  private async adoptArchiveOf(
    studyId: StudyId,
    context: PlaybackData['context'],
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const saved = await this.host.readSavedArchive(studyId)
      signal.throwIfAborted()
      this.host.selectedArchive = saved
      if (context && sha256(JSON.stringify(saved)) !== context.studyHash)
        this.host.report(
          'playback-context',
          new Error(
            'Saved study changed after this recording context. Reload after its matching context is saved.',
          ),
        )
      else this.host.errors.delete('playback-context')
    } catch (error) {
      this.host.report('playback-context', error)
    }
  }

  /**
   * Selects the study a loaded recording shows, from its context or else from the saved study; asked by {@link enterRecording}.
   * @param studyId - The study whose recording loads.
   * @param context - The recording's saved context.
   * @throws When neither can be read.
   * @example this.selectLoadedStudy(studyId, context)
   */
  private selectLoadedStudy(
    studyId: StudyId,
    context: PlaybackData['context'],
  ): void {
    const definition = context
      ? { ...context.study, captures: [] }
      : this.host.selectedArchive?.id === studyId
        ? this.host.selectedArchive
        : undefined
    if (definition)
      this.host.selection = selectStudy(definition, this.host.selection)
    else
      throw new Error(
        'Configured recording article context is unavailable. Reload its saved context.',
      )
  }

  /**
   * Reads the figures of a recording's learning summary; asked by {@link loadPlayback}. Figures that cannot be read are told in the reader, and the replay opens without them.
   * @param context - The recording's saved context.
   * @returns The figures with their recorded values; none without a context.
   * @example await this.readRecordingFigures(context) // => [{ kind: 'trace-table', … }]
   */
  private async readRecordingFigures(
    context: PlaybackData['context'],
  ): Promise<PlaybackData['figures']> {
    if (!context || !this.host.library) return undefined
    try {
      return await this.host.library.readFigures(context.study)
    } catch (error) {
      // What is wrong with the recording itself stays on screen.
      if (!this.host.errors.has('playback-context'))
        this.host.report(
          'playback-context',
          new Error(
            `The figures of this replay cannot be read: ${String(error)}`,
          ),
        )
      return undefined
    }
  }

  /**
   * Lets an opened recording start with the first step of its moment, also when the learner pressed another one there before they looked at another replay; called by {@link loadPlayback}.
   * @param studyId - The study whose recording loads.
   * @param restartsHiddenLoad - Whether a hidden pane restarts the load, which is no new open; neither is a Reload.
   * @example this.forgetStepOfEarlierOpen(studyId, false)
   */
  private forgetStepOfEarlierOpen(
    studyId: StudyId,
    restartsHiddenLoad: boolean,
  ): void {
    if (restartsHiddenLoad || this.host.recordingReloadStudyId === studyId)
      return
    this.host.chosenReplayStep.forget()
  }

  /**
   * Holds the explanation of a recording back again when a new open loads it; asked by {@link loadPlayback}, but for a load that a hidden pane restarts: that is no new open, so an explanation the learner opened stays open.
   * @param studyId - The study whose recording loads.
   * @param origin - Who asked for the load: the moment a Wiki article cites shows its values whatever the replay asks.
   * @example this.holdExplanationOfOpen(studyId, 'study')
   */
  private holdExplanationOfOpen(
    studyId: StudyId,
    origin: LoadOrigin['origin'],
  ): void {
    this.host.heldExplanation.reset(origin === 'study' ? studyId : undefined)
  }

  /**
   * Presents the shown moment again, now with its values in the debugger: the learner has guessed, or asked for the explanation. Called by {@link ReaderControls} when {@link HeldExplanation.show} says that they were held back.
   * @throws The presentation's failure, which the pane that asked tells.
   * @example await this.showHeldValues()
   */
  async showHeldValues(): Promise<void> {
    const { selectedNodeHistory: history, selectedNodeHistorySequence } =
      this.host
    if (this.host.recordingActive) {
      // The learner asks for the values: a recorded session they stopped starts again for them, as in every other kind of replay.
      await this.host.replayDebuggers.replaceUnavailable()
      // The controller presents nothing again while the moment is still on its way to the screen.
      await this.host.playback
        ?.settle(undefined, OPEN_REPLAY_RESULT_WAIT_MS)
        .catch(() => undefined)
      this.host.playback?.reveal()
    } else if (history && selectedNodeHistorySequence !== undefined) {
      await this.host.requestNodeHistoryEvent(
        history,
        selectedNodeHistorySequence,
        { keepSavedPlace: true },
      )
    }
  }

  /**
   * Shows the values that waited for a guess when the chat has saved the explanation again without its question; {@link StudyWorkspace.nodeHistoryLearningMaterialSaved} calls it once the new explanation stands.
   * @example this.showValuesNobodyAsksFor()
   */
  showValuesNobodyAsksFor(): void {
    const { heldExplanation, selectedNodeHistoryFigures } = this.host
    if (
      heldExplanation.fieldFor(selectedNodeHistoryFigures).explanationHeld ||
      !heldExplanation.endHold()
    )
      return
    void this.showHeldValues().catch((error: unknown) =>
      this.host.report('node-history-control', error),
    )
  }

  /**
   * Chooses where a loading recording opens, from the learner's saved place and what was recorded; asked by {@link loadPlayback}. A saved place that cannot be read is told in the reader and counts as none.
   * @param origin - Who asked for the load.
   * @param data - The recording as it was read.
   * @returns
   * - {@link openingOfRecording}'s moment
   * - For a Wiki visit the saved place alone: the visit goes on to the moment it cites at once, so no other stop is shown in between
   * @example await this.openingOfLoad('reader', { index, context, figures }) // => { positionMs: 2_400, isOwnOpening: true }, the first stop of a replay opened for the first time
   */
  private async openingOfLoad(
    origin: LoadOrigin['origin'],
    {
      index,
      context,
      figures,
    }: Pick<PlaybackData, 'index' | 'context' | 'figures'>,
  ): Promise<ReturnType<typeof openingOfRecording>> {
    const saved = await this.savedPlaceOf(
      index.header.studyId,
      context !== undefined,
    )
    return origin === 'repository'
      ? { positionMs: saved?.positionMs, isOwnOpening: !saved?.isOfLearner }
      : openingOfRecording({
          index,
          stops: context?.study.observations,
          saved,
          figures,
        })
  }

  /**
   * Reads where a recording stood last; called by {@link openingOfLoad}.
   * @param studyId - The recording's study.
   * @param hasContext - Whether its saved context could be read: without one no place has the hash that tells the learner's from Codebook's own opening ({@link StudyWorkspace.savePlaybackPlace}), and none of the two hides an answer.
   * @returns
   * - The place the learner left: that of the recording watched last, which an earlier Codebook writes too, else the one kept beside the study
   * - Else where Codebook opened it itself; `undefined` when another recording was watched last
   * @example await this.savedPlaceOf(studyId, true) // => { positionMs: 5_000, isOfLearner: true }
   */
  private async savedPlaceOf(
    studyId: StudyId,
    hasContext: boolean,
  ): Promise<Parameters<typeof openingOfRecording>[0]['saved']> {
    try {
      const recordings = this.host.recordings!
      const last = await recordings.readPreference()
      const watchedLast = last?.studyId === studyId ? last : undefined
      const left = watchedLast?.contextHash
        ? watchedLast
        : await recordings.readPlaceOfLearner(studyId)
      this.host.errors.delete('playback-preference')
      const place = left ?? watchedLast
      return (
        place && {
          positionMs: place.positionMs,
          isOfLearner: left !== undefined || !hasContext,
        }
      )
    } catch (error) {
      this.host.report('playback-preference', error)
      return undefined
    }
  }

  /**
   * Shows the loading page on a live run's viewport while a recording loads, releasing the recording renderer that page replaces.
   *
   * {@link loadPlayback} calls it before it reads the recording. Without a live viewport nothing is written and the renderer stays;
   * a renderer that still holds the panel is kept, so a reload needs no new renderer handshake.
   *
   * @example this.showRecordingLoadingOnLiveViewport()
   */
  private showRecordingLoadingOnLiveViewport(): void {
    if (!this.host.viewport) return
    // A recording renderer still holding the shared panel is kept: a new renderer's handshake would sit on the 2.0 s recovery path. The playback controller clears its frame, except for a reload of the recording on screen.
    if (this.isRecordingRendererHoldingPanel()) return
    // The live lease's loading page replaces the shared panel's document, so a recording renderer reused across this reload could never acknowledge a frame.
    this.host.dropReplayViewport()
    try {
      this.host.viewport.showHistory(
        this.host.applicationHtml({ ...this.host.message(), loading: true }),
      )
    } catch {
      // A lease whose panel the editor already closed has no document to write; the recording loads into a new panel.
    }
  }

  /**
   * Says whether a recording renderer still holds the shared Application panel; asked by {@link showRecordingLoadingOnLiveViewport} before it would release that renderer for the loading page.
   * @returns `true` when a recording renderer exists and needs no new reveal; `false` when there is none, or when the one there has to reveal the panel again.
   * @example this.isRecordingRendererHoldingPanel() // => true at a reload of the recording on screen
   */
  private isRecordingRendererHoldingPanel(): boolean {
    return Boolean(this.host.replayViewport) && !this.host.replayNeedsReveal
  }

  /**
   * Releases the recording renderer whenever another writer takes over the shared Application panel's document or the recording is left.
   *
   * {@link loadPlayback}, {@link presentation}'s new live lease, a failed load, {@link leavePlayback}, {@link close}, the Application panel's
   * dispose handler and a renderer that never became ready in {@link ensureReplayViewport} call it;
   * {@link ensureReplayViewport} then constructs a new renderer for the next presentation, which performs its own first reveal.
   *
   * @example this.dropReplayViewport()
   */
  dropReplayViewport(): void {
    this.host.replayViewport?.close()
    this.host.replayViewport = undefined
    this.host.replayNeedsReveal = false
  }

  /** Reuses the bounded PNG renderer without CDP, acquiring a fresh lease after replay-panel recreation. @example await this.ensureReplayViewport(signal) */
  async ensureReplayViewport(signal: AbortSignal): Promise<BrowserViewport> {
    if (this.host.replayViewport) {
      if (this.host.replayNeedsReveal) {
        const reused = this.host.replayViewport
        await reused.reveal(signal)
        signal.throwIfAborted()
        // Only a completed handshake retires the owed reveal; an abandoned one leaves it to the next request.
        if (this.host.replayViewport === reused)
          this.host.replayNeedsReveal = false
      }
      return this.host.replayViewport
    }
    // A new Application group (none stands, as after View: Close All Editor Groups) can be the main editor's last active group; beside Cursor's Agent part the recorded source's show then lands in front of the Application, so the group for the source is made the last active one first (Cycle 0161).
    const panel = await this.host.prepareApplicationGroup(
      signal,
      undefined,
      false,
      undefined,
      false,
      this.host.app === undefined,
    )
    panel.title = RECORDED_APPLICATION_PANE_TITLE
    const viewport = new BrowserViewport(
      this.host.selection.studyId!,
      (type, detail) => this.recordReplayDelivery(type, detail),
      () => this.host.playback?.hide(),
      'normal',
      {
        panel,
        released() {},
        assertCanReveal: (current) =>
          this.host.assertApplicationReveal(current),
        // The pane of a chat's replay comes without the keyboard until the learner allowed it.
        comesWithoutKeyboard: () =>
          isKeyboardWithheld() ? Promise.resolve(true) : undefined,
        completePage: (page) => this.host.summarySurfaces.completePage(page),
      },
      undefined,
      'recording',
    )
    this.host.replayViewport = viewport
    try {
      await viewport.reveal(signal)
      signal.throwIfAborted()
      return viewport
    } catch (error) {
      if (this.host.replayViewport === viewport) {
        // An abandoned request leaves the viewport to the newer one that may already be painting through it; the next presentation finishes its handshake.
        if (signal.aborted) this.host.replayNeedsReveal = true
        else this.host.dropReplayViewport()
      }
      throw error
    }
  }

  /**
   * Confirms the recorded PNG, captured native source and matching context together before the controller commits a playhead.
   * The playback controller calls it for every moment it commits (a seek, an open, a Play tick, a re-presentation). Its source render places the recorded source again for a learner's own reader open ({@link recordedSourceReturnOf}); a background move refuses to recreate a source the learner hid.
   * @param bundle - The recorded moment to present.
   * @param signal - The controller's cancellation for a superseded request.
   * @returns Once the moment is confirmed in the Application pane, the native source and the historical debugger.
   * @throws The signal's reason when the request was superseded, and the refusal or failure that kept the moment from showing (for example `Recorded source has not reached the matching native reader.`).
   * @example await this.presentPlayback(bundle, signal)
   */
  presentPlayback(bundle: PlaybackBundle, signal: AbortSignal): Promise<void> {
    return this.withLearnersPress(signal, (tried) =>
      this.presentMoment(bundle, tried),
    )
  }

  /** Does what {@link presentPlayback} says, with the cancellation that also ends it before a chat's open would take the keyboard. @example await this.presentMoment(bundle, signal) */
  private async presentMoment(
    bundle: PlaybackBundle,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted()
    // Each step's duration feeds the playback timing journal; an earlier presentation's record never stands for this one.
    this.lastPresentationTiming = undefined
    const watch = new PresentationStopwatch(),
      snapshot = this.snapshotToShow(bundle)
    // Reading a replay keeps an attached live run's held pause, which would otherwise expire while the learner studies.
    for (const record of this.host.service?.records.values() ?? [])
      record.runtime?.renewPauseHold?.()
    // Retire the previous native Variables tree before publishing another recorded source or frame.
    await this.host.replayDebuggers.current?.retire(snapshot, signal)
    signal.throwIfAborted()
    watch.lap('retire')
    this.host.playbackPending = bundle
    this.host.playbackPresentingReady = false
    this.host.selection = retainedStudySelectionSchema.parse({
      ...this.host.selection,
      studyId: bundle.studyId,
      itemId:
        bundle.projection.observation?.itemId ?? this.host.selection.itemId,
      follow: false,
    })
    const viewport = await this.host.ensureReplayViewport(signal)
    signal.throwIfAborted()
    watch.lap('viewport')
    const sourceReturn = this.recordedSourceReturnOf(bundle)
    // A source that is shown again (its tab was closed, or a kept Application stands without it) would land in the Application's group beside Cursor's Agent part when that is the main editor's last active group, so the group for the source is made the last active one first (Cycle 0161).
    await this.host.prepareRecordedSourceDestination(signal, sourceReturn)
    signal.throwIfAborted()
    // Opening the workspace may focus context over a manually moved source group; restore only when its native tab is inactive. A learner's own open places the source again even when its tab is gone.
    await this.host.renderSelection(
      true,
      !this.host.sourceReady(),
      signal,
      undefined,
      sourceReturn,
    )
    signal.throwIfAborted()
    if (!this.host.sourceReady())
      throw new Error(
        'Recorded source has not reached the matching native reader.',
      )
    // The source may stand in a column made for it, which no arrangement measured.
    await this.host.renewReceiptOfReturnedSource(sourceReturn, signal)
    watch.lap('source')
    // Keep Application loading until native Run and Debug loads the historical values or its short grace elapses.
    let inspection: ReplayInspection | undefined
    if (
      bundle.context?.study.observations.some(
        (observation) => observation.debugger,
      ) ||
      this.host.replayDebuggers.current
    ) {
      // An owner replaced by an earlier request may still be stopping; this presentation creates the next one only while it is current.
      await this.host.replayDebuggers.retired(signal)
      signal.throwIfAborted()
      watch.lap('debuggerOwner')
      inspection = await this.presentStop(
        this.host.replayDebuggers.ensure(),
        bundle,
        snapshot,
        signal,
      )
      watch.lap('debugger')
    }
    // Committing without native values stays truthful only with a visible way to load them in Run and Debug; later ticks of this stop keep it.
    this.host.replayUninspectedSnapshot =
      inspection === 'uninspected' ? bundle.projection.debugger : undefined
    // From here the moment is painting; settleOwnedPlayback bounds only this phase by PRESENTATION_READY_TIMEOUT_MS.
    const paint = this.beginReplayPaint()
    // A superseded frame may still wait behind a native placement hold that ignores cancellation; its paint phase must not count against the newer frame's settle.
    const endSupersededPaint = (): void => this.endReplayPaint(paint)
    signal.addEventListener('abort', endSupersededPaint, { once: true })
    try {
      if (bundle.image) {
        const image = bundle.image.toString('base64'),
          label = recordedFrameLabel(bundle.projection.positionMs)
        // Earlier reveal/seek receipts must not be attributed to this frame's first attempt.
        this.replayDelivery = { receipts: [], omitted: 0 }
        try {
          await viewport.present(image, label)
        } catch (error) {
          if (!(error instanceof ViewportAckTimeoutError)) throw error
          await this.presentFrameAgain(viewport, image, label, signal)
        }
      } else
        await viewport.presentMissing(
          bundle.projection.missing ?? 'No recorded application image.',
          signal,
        )
      signal.throwIfAborted()
      watch.lap('paint')
      this.host.playbackPresentingReady = true
      this.host.replayApplicationCovered = false
      this.host.lastRendered = undefined
      this.host.lastPublished = undefined
      this.host.publish()
      const revision = this.host.revision,
        presentationRevision = this.host.playback!.state().presentationRevision
      await waitUntil(
        () =>
          (this.host.summaryComposition && !this.host.summaryView?.visible) ||
          (this.host.lastRendered?.revision === revision &&
            this.host.lastRendered.presentationRevision ===
              presentationRevision &&
            this.host.lastRendered.snapshotUri ===
              bundle.projection.observation?.snapshotUri),
        'matching recorded context presentation',
        CAPTURE_TIMEOUT_MS,
        signal,
      )
      signal.throwIfAborted()
      watch.lap('studyRender')
      this.recordPresentationTiming(bundle, watch, inspection)
    } finally {
      signal.removeEventListener('abort', endSupersededPaint)
      this.endReplayPaint(paint)
    }
  }

  /**
   * Gives what the debugger may show of a moment; asked once for each presentation by {@link presentPlayback}.
   * @param bundle - The recorded moment.
   * @returns The recorded stop; `undefined` for a moment without one, and while the replay asks for a guess that its values answer ({@link HeldExplanation.holdsValuesAt}).
   * @example this.snapshotToShow(bundle) // => undefined at a place the learner left behind the answer, until they guessed
   */
  private snapshotToShow({
    studyId,
    figures,
    projection,
  }: PlaybackBundle): PlaybackBundle['projection']['debugger'] {
    return this.host.heldExplanation.holdsValuesAt(
      studyId,
      projection.positionMs,
      figures,
    )
      ? undefined
      : projection.debugger
  }

  /**
   * Presents the recorded stop of a moment in the native debugger; the debugger step of {@link presentPlayback}.
   * @param debuggerView - The replay's debugger.
   * @param bundle - The recorded moment.
   * @param snapshot - What the debugger may show of it ({@link snapshotToShow}); a stop that is left out waits for the learner's guess, and the debugger says so.
   * @param signal - The controller's cancellation for a superseded request.
   * @returns Whether the editor loaded the values.
   * @throws What {@link ReplayDebugger.present} throws.
   * @example inspection = await this.presentStop(this.host.replayDebuggers.ensure(), bundle, snapshot, signal)
   */
  private presentStop(
    debuggerView: ReplayDebugger,
    bundle: PlaybackBundle,
    snapshot: PlaybackBundle['projection']['debugger'],
    signal: AbortSignal,
  ): Promise<ReplayInspection> {
    if (snapshot !== bundle.projection.debugger)
      return debuggerView.present(undefined, REPLAY_VALUES_HELD_LABEL, signal)
    return debuggerView.present(
      snapshot,
      recordedStopLabel(bundle.projection),
      signal,
      this.shownSourceIdentity(bundle),
      // The stop's recorded inspections, so a declared value outside the captured scopes stays inspectable; one array per stop, so presenting it again is no new selection.
      recordedInspectionsOfObservation(
        bundle.projection.observation,
        stopInspectionsOfReplay(bundle),
      ),
    )
  }

  /**
   * Names the shown source for the native debugger, whose recorded stop opens at it; asked by {@link presentPlayback}.
   * @param bundle - The recorded moment.
   * @returns The source's address and hash, or `undefined` for a moment without an observation.
   * @example this.shownSourceIdentity(bundle)?.uri // => 'codebook-study:/…/auth.ts'
   */
  private shownSourceIdentity(
    bundle: PlaybackBundle,
  ): { uri: string; hash: string } | undefined {
    return this.host.sourceUri && bundle.projection.observation
      ? {
          uri: this.host.sourceUri.toString(),
          hash: this.host.message().model.source.hash,
        }
      : undefined
  }

  /**
   * Presents a recorded frame once more after its paint receipt was lost: a native pane handoff can lose one, so the read-only renderer shakes hands again before the same frame is retried; called by {@link presentPlayback}.
   * @param viewport - The replay's viewport.
   * @param image - The frame, base64.
   * @param label - The frame's label.
   * @param signal - The controller's cancellation for a superseded request.
   * @throws The abort's reason, or an error that names both attempts, so Recording error details separate a second lost receipt from another retry failure.
   * @example await this.presentFrameAgain(viewport, image, label, signal)
   */
  private async presentFrameAgain(
    viewport: BrowserViewport,
    image: string,
    label: string,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted()
    const firstAttempt = this.drainReplayDelivery()
    // A native pane handoff can lose one paint receipt; re-handshake this read-only renderer before retrying the same frame.
    try {
      await viewport.reveal(signal)
    } catch (revealError) {
      if (signal.aborted) throw revealError
      throw new Error(
        `${VIEWPORT_ACK_TIMEOUT_REASON}; the same-frame retry could not re-handshake the renderer: ${String(revealError)}. First attempt: ${firstAttempt}. Re-handshake: ${this.drainReplayDelivery()}.`,
      )
    }
    signal.throwIfAborted()
    try {
      await viewport.present(image, label)
    } catch (retryError) {
      if (signal.aborted) throw retryError
      const retry = this.drainReplayDelivery()
      // Name both attempts so Recording error details separate a second lost receipt from another retry failure.
      throw new Error(
        retryError instanceof ViewportAckTimeoutError
          ? `${VIEWPORT_ACK_TIMEOUT_REASON} again after one same-frame retry. First attempt: ${firstAttempt}. Retry: ${retry}.`
          : `${VIEWPORT_ACK_TIMEOUT_REASON}; the same-frame retry then failed: ${String(retryError)}. First attempt: ${firstAttempt}. Retry: ${retry}.`,
      )
    }
  }

  /**
   * Keeps the steps of a presentation that ran to its end in {@link lastPresentationTiming}, with the native debugger's own times for the stop, for the playback timing journal (Cycle 0137, C1-E).
   * Called by {@link presentPlayback} once the Study pane rendered the moment, never for a superseded or failed presentation.
   * @param bundle - The moment the presentation presented; the journal uses the steps only for a commit of this same bundle.
   * @param watch - The presentation's stopwatch, its last step lapped.
   * @param inspection - How the native debugger step ended; `undefined` when the moment had no debugger history to present.
   * @example this.recordPresentationTiming(bundle, watch, 'inspected') // lastPresentationTiming.timing.steps.debugger is that step's whole milliseconds
   */
  private recordPresentationTiming(
    bundle: PlaybackBundle,
    watch: PresentationStopwatch,
    inspection: ReplayInspection | undefined,
  ): void {
    let selection: PresentationStepTiming['debugger']
    try {
      selection = this.host.replayDebuggers.current?.selectionTimes()
    } catch {
      // The journal is best-effort: a debugger that cannot report its times costs the split, never a painted presentation.
      selection = undefined
    }
    this.lastPresentationTiming = {
      bundle,
      timing: {
        steps: watch.laps,
        totalMs: watch.totalMs(),
        inspection,
        debugger: selection,
      },
    }
  }

  /**
   * Hands the latest finished presentation's steps to the playback timing journal and forgets them, so each record serves only the commit that follows it (Cycle 0137, C1-E).
   * Called by {@link StudyWorkspace} for every committed presentation, journaled or not.
   * @param committed - The bundle the controller committed; steps recorded for any other bundle (a presentation superseded before its commit) are dropped.
   * @returns The steps of the latest presentation that ran to its end for `committed` since the previous call; `undefined` when none did.
   * @example replayOpening.takePresentationTiming(controller.bundle()) // => { steps: { retire: 3, viewport: 0, source: 58, debugger: 301, paint: 41, studyRender: 96 }, totalMs: 499, inspection: 'inspected', debugger: { … } }
   */
  takePresentationTiming(
    committed: PlaybackBundle | undefined,
  ): PresentationStepTiming | undefined {
    const last = this.lastPresentationTiming
    this.lastPresentationTiming = undefined
    return last && last.bundle === committed ? last.timing : undefined
  }

  /**
   * Marks the start of a replay frame's paint phase for {@link settleOwnedPlayback}'s paint bound.
   *
   * {@link presentPlayback} calls it after native debugger presentation resolved, just before the viewport delivery.
   *
   * @returns This phase's token; only {@link endReplayPaint} with the same token ends it, so a superseded presentation that finishes late cannot end a newer phase.
   * @example const paint = this.beginReplayPaint()
   */
  private beginReplayPaint(): object {
    const paint = {}
    this.host.replayPaint = { token: paint, startedAt: performance.now() }
    for (const watch of [...this.host.replayPaintWatchers]) watch()
    return paint
  }

  /**
   * Ends the paint phase that {@link beginReplayPaint} started, on every exit of {@link presentPlayback}.
   * @param paint - Token returned when this phase began.
   * @example this.endReplayPaint(paint)
   */
  private endReplayPaint(paint: object): void {
    if (this.host.replayPaint?.token !== paint) return
    this.host.replayPaint = undefined
    for (const watch of [...this.host.replayPaintWatchers]) watch()
  }

  /**
   * Retains the newest replay viewport delivery receipts for {@link presentPlayback}'s failure details.
   *
   * Passed as the recording {@link BrowserViewport}'s record callback; it never affects delivery or paint.
   *
   * @param type - Receipt name emitted by {@link BrowserViewport} or {@link FrameDelivery}.
   * @param detail - Receipt detail; only non-image fields are later summarized.
   *
   * @example
   * ```ts
   * this.recordReplayDelivery('viewport.sent', { id: 3 }) // replayDelivery.receipts ends with that receipt
   * ```
   */
  private recordReplayDelivery(type: string, detail?: unknown): void {
    this.replayDelivery.receipts.push({ type, detail })
    // Keep memory bounded; dropped receipts are counted so the summary never implies completeness.
    if (this.replayDelivery.receipts.length > REPLAY_VIEWPORT_RECEIPT_LIMIT) {
      this.replayDelivery.receipts.shift()
      this.replayDelivery.omitted++
    }
  }

  /**
   * Describes the current replay attempt's receipts plus native panel visibility, then starts a fresh attempt log.
   *
   * Called by {@link presentFrameAgain} after a recorded frame's paint receipt, re-handshake or retry fails.
   *
   * @returns Summary such as `sent #1; received (hidden, no area); rejected #1: …; panel visible`.
   *
   * @example
   * ```ts
   * const firstAttempt = this.drainReplayDelivery() // => 'no renderer receipts; panel hidden'
   * ```
   */
  private drainReplayDelivery(): string {
    const summary = `${describeViewportDelivery(this.replayDelivery)}; panel ${this.host.app?.visible ? 'visible' : 'hidden'}`
    this.replayDelivery = { receipts: [], omitted: 0 }
    return summary
  }
}
