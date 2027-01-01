import {
  AWAITED_REPLAY_SENTENCES,
  REPOSITORY_BROWSER_PROFILE,
  UNRETRYABLE_READER_ERROR_KINDS,
} from '../constants'
import { isNodeHistoryProfile } from '../nodeHistoryRepository'
import type {
  NodeTestHistoryEntry,
  NodeTestHistoryIndex,
} from '../nodeTestHistorySchemas'
import type { PlaybackBundle } from '../playbackController'
import { projectBrowserReplayFigures } from '../replayFigures/projectBrowserReplayFigures'
import type { StudyRecord } from '../service'
import { type LiveStudy, projectStudy } from '../studyModel'
import type { StudyWorkspace } from '../studyWorkspace'
import type { StudyViewMessage } from '../ui/studyHtml'
import { configuredStops } from '../utils/configuredStops'
import { describeStudy } from '../utils/describeStudy'
import { describeStudyLibraryLine } from '../utils/describeStudyLibraryLine'
import { isDeclaredResultNotSeen } from '../utils/isDeclaredResultNotSeen'
import { momentNotesOf } from '../utils/momentNotesOf'
import { nodeStopSourceMatches } from '../utils/nodeStopSourceMatches'
import { pagePlaceOf } from '../utils/pagePlaceOf'
import { pagesWhereChanged } from '../utils/pagesWhereChanged'
import { plannedStopLine } from '../utils/plannedStopLine'
import { projectLearningSummary } from '../utils/projectLearningSummary'
import {
  apiRequestSentenceOf,
  projectPauseNames,
} from '../utils/projectPauseNames'
import { projectPlaybackStudy } from '../utils/projectPlaybackStudy'
import { stripTerminalControls } from '../utils/stripTerminalControls'
import { unmetNoteOfRun } from '../utils/unmetNoteOf'
import { waitOfRun } from '../utils/waitOfRun'
import { withoutErrorName } from '../utils/withoutErrorName'

import { replayMomentField, shownStepField } from './shownReplayMoment'
import type { StudyMessagesHost } from './studyMessagesHost'
import { NODE_HISTORY_READER_PAGE_SIZE } from './support'

type StudyField = NonNullable<StudyViewMessage['study']>
type SelectedStudy = ReturnType<StudyWorkspace['selectedStudy']>

/** The current run as the panes see it. */
interface ShownRun {
  readonly record: ReturnType<StudyWorkspace['currentRecord']>
  readonly live: LiveStudy | undefined
  /** The run's browser Study; a test, server, script, Rust test or extension run has none. */
  readonly descriptor: ReturnType<typeof describeStudy> | undefined
  readonly nextAction: StudyViewMessage['nextAction']
}

/** The browser replay the reader shows, also one whose same-study Reload is loading or failed: the views read its playback state, loading, failure and recovery (Cycle 0052 task 36). */
interface ShownRecording {
  readonly isShown: boolean
  readonly playbackState:
    ReturnType<NonNullable<StudyWorkspace['playback']>['state']> | undefined
  readonly bundle: PlaybackBundle | undefined
  /** Computed once: the recording's own field and the per-step checks both read it. */
  readonly learningSummary: ReturnType<typeof projectLearningSummary>
}

/** What tells whether the selected study's displayed bytes are the ones that were saved. */
interface StudySave {
  /** The state of the run the study was captured from, while this window still has it. */
  readonly state: LiveStudy | undefined
  /** Whether that run has material the displayed study lacks. */
  readonly isStale: boolean
  readonly historyOutcome: StudyField['historyOutcome']
  readonly studyOutcome: StudyField['studyOutcome']
}

/** The selected moment of a test replay, and the one its selection is leaving for. */
interface ShownNodeMoment {
  readonly history?: NodeTestHistoryIndex
  readonly position?: number
  readonly event?: NodeTestHistoryEntry
  readonly pendingPosition?: number
  readonly pendingEvent?: NodeTestHistoryEntry
  /** The stop whose inspection state the moment has; an Extension replay's frame inside a stop interval presents that stop's. */
  readonly stop?: ReturnType<StudyWorkspace['extensionStopEntryAt']>
}

/**
 * Names the state of the current run for the panes, whose controls follow it; asked by {@link StudyMessages.message}.
 * @param record - The current run, if any.
 * @param live - What the service says of it.
 * @returns The run's state; `'stopped'` for a run that was released, whatever its last state was, because no control of it acts any more.
 * @example shownLiveState({ stopped: true }, { state: 'ended' }) // => 'stopped': "Runtime — ended" had offered its buttons on
 */
function shownLiveState(
  record: Pick<StudyRecord, 'stopped'> | undefined,
  live: Pick<LiveStudy, 'state'> | undefined,
): StudyViewMessage['liveState'] {
  return record?.stopped ? 'stopped' : live?.state
}

/**
 * Marks a current run that has no page: a test, a script, a server, a program or an extension; read by {@link StudyMessages.message}, whose panes offer no pause of it.
 * @param record - The current run, if any.
 * @returns The mark until the run is released, else no field.
 * @example runWithoutPageField({ stopped: false, profile: 'bash-script' }) // => { liveRunHasNoPage: true }
 */
function runWithoutPageField(
  record: Pick<StudyRecord, 'stopped' | 'profile'> | undefined,
): Pick<StudyViewMessage, 'liveRunHasNoPage'> {
  return !record?.stopped && isNodeHistoryProfile(record?.profile)
    ? { liveRunHasNoPage: true }
    : {}
}

/**
 * Gives the message field of a saved Vite library run's replay line.
 * Called by {@link StudyMessages.message} for the selected study.
 * @param study - The selected study.
 * @returns `{ libraryLine }` for a format 16 or 17 study that built its library; an empty object otherwise.
 * @example libraryLineFieldOf(formatSixteenStudy) // => { libraryLine: 'Ran on the checked-out @acme/widgets 1.2.0 built from 5c0e1f9 (packed by pnpm)' }
 */
function libraryLineFieldOf(study: {
  library?: Parameters<typeof describeStudyLibraryLine>[0]
}): { libraryLine?: string } {
  const libraryLine = describeStudyLibraryLine(study.library)
  return libraryLine === undefined ? {} : { libraryLine }
}

/**
 * Gives the message fields of what a pause says beside its title; part of {@link StudyMessages.pauseMoments}.
 * @param observation - The pause.
 * @param study - Its study, if any.
 * @returns The notes the run saved with it; no field for a pause without one.
 * @example pauseNotesOf(observation, study)
 */
function pauseNotesOf(
  observation: NonNullable<SelectedStudy>['observations'][number],
  study: SelectedStudy,
) {
  return {
    // A format 19 API server stop says which page request it was tied to, in the sentence the run saved.
    ...apiRequestSentenceOf(observation),
    ...(study && momentNotesOf(observation, study)),
  }
}

/** Names the outcome of a save that covers other bytes than the displayed ones: a newer failure stays explicit, and stale displayed bytes never inherit a newer successful receipt. @example outcomeOfOtherBytes('saved') // => 'pending' */
function outcomeOfOtherBytes(status: string | undefined): 'failed' | 'pending' {
  return status === 'failed' ? 'failed' : 'pending'
}

/**
 * Joins compact live state with the selected archive into the message the reader's panes draw, so what a pane is told is read apart from the reader that keeps the state. Event logs never enter webview messages.
 *
 * The workspace builds one in a field initialiser with a host from {@link createStudyMessagesHost}; `message` stays on the workspace as a one-line delegate.
 *
 * @example
 * private readonly studyMessages = new StudyMessages(createStudyMessagesHost(this))
 */
export class StudyMessages {
  constructor(private readonly host: StudyMessagesHost) {}

  /**
   * Projects what the reader shows now; every publish and every check of the shown study asks for it.
   * @param forSource - `true` for the source render, which reads the moment being presented before the panes do.
   * @returns The panes' message.
   * @throws Before the reader was initialized.
   * @example this.message().model
   */
  message(forSource = false): StudyViewMessage {
    if (!this.host.baselines)
      throw new Error('Study reader is not initialized.')
    const run = this.shownRun(),
      recording = this.shownRecording(forSource),
      study = this.host.selectedStudy(forSource)
    const descriptor = describeStudy(study ?? this.host.selection)
    const { bundle, isShown: browserReplay, playbackState } = recording
    const moment = this.shownNodeMoment()
    // Built once so the Node replay's step checks count the same positions its summary shows.
    const nodeViews = this.host.nodeHistoryViews(moment.history, moment.event),
      model = this.modelOf(run, recording, study, this.host.baselines)
    // What the panes name the shown moment by.
    const momentFields = {
      recording: this.recordingField(recording, model),
      ...this.nodeHistoryFields(moment.history),
      nodeHistoryPosition: this.nodePositionField(moment),
      ...nodeViews,
      ...this.host.heldExplanation.fieldFor(
        this.host.shownReplayFigures(bundle),
      ),
    }
    return {
      type: 'study',
      revision: this.host.revision,
      model,
      presentation: this.host.presentationForLearner(),
      contentTab: browserReplay ? 'recording' : this.host.selection.tab,
      repositoryReturnAvailable: Boolean(
        this.host.controls.returnToRepository &&
        this.host.repositoryOrigin?.studyId === this.host.selection.studyId &&
        this.host.repositoryOrigin,
      ),
      repositoryArticleAvailable: Boolean(
        study !== undefined && this.host.controls.openArticle,
      ),
      // The recorded test names come without terminal and bidirectional controls, stripped when the catalog was listed (F131, F326).
      nodeHistoryCatalog: this.host.nodeHistoryCatalog,
      nodeServerHistoryCatalog: this.host.nodeServerHistoryCatalog,
      nodeScriptHistoryCatalog: this.host.nodeScriptHistoryCatalog,
      nodeRustTestHistoryCatalog: this.host.nodeRustTestHistoryCatalog,
      nodeRustBinHistoryCatalog: this.host.nodeRustBinHistoryCatalog,
      nodeSwiftTestHistoryCatalog: this.host.nodeSwiftTestHistoryCatalog,
      nodeBashScriptHistoryCatalog: this.host.nodeBashScriptHistoryCatalog,
      nodePhpTestHistoryCatalog: this.host.nodePhpTestHistoryCatalog,
      nodeExtensionHistoryCatalog: this.host.nodeExtensionHistoryCatalog,
      ...this.host.serverReplayMessage(),
      ...this.host.extensionReplayMessage(),
      nodeHistoryLearningDecision:
        this.host.selectedNodeHistoryLearningDecision,
      stepUnderstanding: this.host.stepUnderstanding.view(
        this.host.shownReplaySteps(
          browserReplay,
          bundle?.studyId,
          recording.learningSummary,
          nodeViews.nodeHistoryLearningSummary,
        ),
      ),
      nodeHistoryPlayback: this.nodePlaybackField(moment),
      ...momentFields,
      ...replayMomentField(momentFields),
      ...projectBrowserReplayFigures(browserReplay, bundle, playbackState),
      ...(moment.history && this.host.nodeHistoryOpenToken !== undefined
        ? { nodeHistoryScrollToken: this.host.nodeHistoryOpenToken }
        : {}),
      study: study && this.studyField(study, recording, moment.history),
      ...this.runFields(run, browserReplay),
      ...this.readerFields(playbackState),
      profiles: [
        {
          id: descriptor.id,
          title: descriptor.title,
          description: descriptor.description,
        },
      ],
      moments: this.pauseMoments(study, descriptor.items),
      ...this.removalFields(),
    }
  }

  /** Reads the current run with the browser Study it has to show and its next control; the first part of {@link message}. @example this.shownRun().nextAction?.id // => 'submit' */
  private shownRun(): ShownRun {
    const record = this.host.currentRecord(),
      live = record && this.host.service?.state(record)
    // Only a repository-browser run has a browser Study to show; a test, server, script, Rust test or extension run has none.
    const descriptor =
      record?.profile === REPOSITORY_BROWSER_PROFILE
        ? describeStudy({
            ...record,
            descriptor: record.definition?.descriptor,
          })
        : undefined
    const nextAction = descriptor?.actions.find((action) =>
      live?.nextActions.includes(action.id),
    )
    return { record, live, descriptor, nextAction }
  }

  /**
   * Reads the shown browser replay with the recorded moment its views draw; part of {@link message}.
   * @param forSource - `true` for the source render, which reads the moment being presented before the panes do.
   * @returns The playback state and the moment; neither while no browser replay is shown.
   * @example this.shownRecording(false).bundle?.projection.positionMs
   */
  private shownRecording(forSource: boolean): ShownRecording {
    const isShown = this.host.browserReplayShown()
    const playbackState = isShown ? this.host.playback?.state() : undefined
    const presentsPending =
      isShown &&
      (forSource || this.host.playbackPresentingReady || playbackState?.cleared)
    const bundle =
      (presentsPending ? this.host.playbackPending : undefined) ??
      (isShown ? this.host.playback?.bundle() : undefined)
    return {
      isShown,
      playbackState,
      bundle,
      learningSummary: projectLearningSummary(
        bundle?.context?.study,
        bundle?.context?.phases,
      ),
    }
  }

  /** Reads the selected moment of a test replay and the one its selection is leaving for; part of {@link message}. @example this.shownNodeMoment().event?.type // => 'stop' */
  private shownNodeMoment(): ShownNodeMoment {
    const history = this.host.selectedNodeHistory
    if (!history) return {}
    const sequence = this.host.selectedNodeHistorySequence
    const position =
      sequence === undefined
        ? undefined
        : this.host.nodeHistoryEventPosition(history, sequence)
    const event = position === undefined ? undefined : history.entries[position]
    const pendingPosition = this.host.leavingNodeHistoryPosition(history)
    return {
      history,
      position,
      event,
      pendingPosition,
      pendingEvent:
        pendingPosition === undefined
          ? undefined
          : history.entries[pendingPosition],
      stop:
        event?.type === 'stop'
          ? event
          : event && this.host.extensionStopEntryAt(history, event.sequence),
    }
  }

  /** Projects the study the panes explain: a recorded moment of the browser replay, else the selected study beside the run. @example this.modelOf(run, recording, study, baselines).selectedItem */
  private modelOf(
    { descriptor, live, record }: ShownRun,
    { bundle, isShown }: ShownRecording,
    study: SelectedStudy,
    baselines: NonNullable<StudyWorkspace['baselines']>,
  ): StudyViewMessage['model'] {
    const projectionInput = {
      selection: this.host.selection,
      observationId: this.host.selectedRepositoryObservationId(),
      study,
      live,
      liveDescriptor: descriptor,
      plannedStopLine:
        record?.runtime && plannedStopLine(record.runtime.view().events),
      progress: this.host.progress,
      baselines,
      currentSourceAvailable: this.host.currentSourceAvailable,
      citationSources: this.host.citationSources,
    }
    return isShown
      ? projectPlaybackStudy(projectionInput, bundle)
      : projectStudy(projectionInput)
  }

  /** Projects the browser replay's transport beside the moment `model` shows; `undefined` while none is shown. @example this.recordingField(recording, model)?.pauseConfirmed */
  private recordingField(
    { bundle, learningSummary, playbackState }: ShownRecording,
    model: StudyViewMessage['model'],
  ): StudyViewMessage['recording'] {
    if (!playbackState) return undefined
    const projection = bundle?.projection
    return {
      ...playbackState,
      pauseConfirmed: projection?.pauseConfirmed ?? false,
      rendererConfirmed: projection?.rendererConfirmed ?? false,
      laterInterpretations: projection?.laterInterpretations ?? [],
      learningSummary,
      ...shownStepField(
        { ...playbackState, learningSummary },
        model.observation?.snapshotUri,
        this.host.chosenReplayStep,
      ),
      nativeValuesUninspected:
        projection?.debugger !== undefined &&
        projection.debugger === this.host.replayUninspectedSnapshot,
      applicationCovered: this.host.replayApplicationCovered,
    }
  }

  /** Gives the entries of the page of events the Study pane lists. @example this.pageOf(history.entries).length // => 20 */
  private pageOf(
    entries: readonly NodeTestHistoryEntry[],
  ): NodeTestHistoryEntry[] {
    const page = this.host.selectedNodeHistoryPage
    return entries.slice(
      page * NODE_HISTORY_READER_PAGE_SIZE,
      (page + 1) * NODE_HISTORY_READER_PAGE_SIZE,
    )
  }

  /**
   * Projects the event list of the selected test replay, one page at a time; part of {@link message}.
   * @param history - The selected replay's history, if any.
   * @returns The page with its events, its stops without matching source, and the refusal of the replay's last control.
   * @example this.nodeHistoryFields(history).nodeHistoryPageCount // => 3
   */
  private nodeHistoryFields(
    history: NodeTestHistoryIndex | undefined,
  ): Pick<
    StudyViewMessage,
    | 'nodeHistory'
    | 'nodeHistoryUnverifiedStops'
    | 'nodeHistoryRefusal'
    | 'nodeHistoryPage'
    | 'nodeHistoryPageCount'
    | 'nodeHistoryEventCount'
  > {
    const shown = history && this.host.shownNodeHistory(history),
      eventCount = history?.entries.length ?? 0
    // A refused test replay control's stored line has lost the private roots already ({@link StudyWorkspace.report}, Cycle 0052 tasks 21 and 48).
    const refusal = this.host.errors.get('node-history-control')
    return {
      nodeHistory: shown && { ...shown, entries: this.pageOf(shown.entries) },
      // The reader cannot hash captured text, so every shown stop whose source fails verification is named here and gets no Inspect.
      nodeHistoryUnverifiedStops:
        history &&
        this.pageOf(history.entries)
          .filter(
            (entry) => entry.type === 'stop' && !nodeStopSourceMatches(entry),
          )
          .map((entry) => entry.sequence),
      // The host's sentence for a refused or failed test replay move, read in the shared transport's status line with the summary hidden too (DS-G).
      nodeHistoryRefusal: refusal && withoutErrorName(refusal),
      nodeHistoryPage: this.host.selectedNodeHistoryPage,
      nodeHistoryPageCount: history
        ? Math.max(1, Math.ceil(eventCount / NODE_HISTORY_READER_PAGE_SIZE))
        : 0,
      nodeHistoryEventCount: eventCount,
    }
  }

  /** Projects the test replay's transport: the time readout and the slider follow the moment being selected, as the Study position does, until the commit (F386). @example this.nodePlaybackField(moment)?.positionMs */
  private nodePlaybackField({
    history,
    pendingEvent,
  }: ShownNodeMoment): StudyViewMessage['nodeHistoryPlayback'] {
    const controller = this.host.nodeHistoryPlaybackController
    if (!controller) return undefined
    const entries = history && this.host.shownNodeHistory(history).entries
    return {
      ...controller.state(),
      // The history's first and last events, from all its entries: the event list reaches the page one page at a time, and a seek to a time would land on the last of several events at that time (DS-C).
      ...(entries && {
        firstSequence: entries[0]?.sequence,
        lastSequence: entries.at(-1)?.sequence,
      }),
      ...(pendingEvent && {
        sequence: pendingEvent.sequence,
        positionMs: pendingEvent.elapsedMs,
        // The readout says it is going there, not that it is there (F388).
        pending: true,
      }),
    }
  }

  /** Projects the selected row of the event list with what can be done at its stop. @example this.nodePositionField(moment)?.debuggerAvailable */
  private nodePositionField({
    event,
    pendingEvent,
    pendingPosition,
    position,
    stop,
  }: ShownNodeMoment): StudyViewMessage['nodeHistoryPosition'] {
    // The row of the moment being selected is the selected one, loading, with no control that acts on the stop being left (D29, F203).
    if (pendingEvent)
      return {
        sequence: pendingEvent.sequence,
        eventIndex: pendingPosition ?? -1,
        pending: true,
      }
    return (
      event && {
        sequence: event.sequence,
        eventIndex: position ?? -1,
        ...(stop
          ? {
              // A verified source match stays true after the session ends; only debuggerAvailable tracks the native session.
              sourceAvailable: nodeStopSourceMatches(stop),
              // Verified on the stop as it was recorded, and shown as the event list shows it: a control in a file's name would reorder the words of the link.
              ...(nodeStopSourceMatches(stop) && {
                sourcePath: stripTerminalControls(stop.source.path),
              }),
              debuggerAvailable: this.host.selectedNodeHistoryDebugAvailable,
              nativeValuesUninspected:
                this.host.selectedNodeHistoryValuesUninspected,
            }
          : {}),
      }
    )
  }

  /**
   * Projects the selected study's own facts and how safely it is stored; part of {@link message}.
   * @param study - The selected study.
   * @param recording - The shown browser replay.
   * @param nodeHistory - The selected test replay, whose own library line is shown elsewhere.
   * @returns The study's field.
   * @example this.studyField(study, recording, undefined).historyOutcome // => 'saved'
   */
  private studyField(
    study: NonNullable<SelectedStudy>,
    recording: ShownRecording,
    nodeHistory: NodeTestHistoryIndex | undefined,
  ): StudyField {
    const save = this.saveOf(study)
    return {
      id: study.id,
      state: study.state,
      terminal: study.terminal,
      profile: study.profile,
      createdAt: study.createdAt,
      reason: study.reason,
      finalOutcome: study.finalOutcome,
      links: recording.isShown ? [] : study.links,
      historyOutcome: save.historyOutcome,
      studyOutcome: save.studyOutcome,
      isResultNotSeen: 'operations' in study && isDeclaredResultNotSeen(study),
      ...('configuration' in study && unmetNoteOfRun(study)),
      // A Node (Script) or test replay shows its own library line elsewhere; the previously selected Vite study's line must not stay under its title.
      ...(nodeHistory ? {} : libraryLineFieldOf(study)),
      recordingSave: save.state
        ? {
            status: save.state.recording.status,
            contextStatus: save.isStale
              ? 'pending'
              : save.state.recording.contextStatus,
            reason: save.state.recording.reason,
            contextReason: save.state.recording.contextReason,
          }
        : this.savedRecordingOf(recording),
    }
  }

  /** Says how a replayed recording was saved, for a study whose run this window no longer has. @example this.savedRecordingOf(recording)?.status // => 'finalized' */
  private savedRecordingOf({
    bundle,
    playbackState,
  }: ShownRecording): StudyField['recordingSave'] {
    if (!bundle || !playbackState?.recordingStatus) return undefined
    const { recordingStatus } = playbackState
    return {
      status:
        recordingStatus === 'interrupted' || recordingStatus === 'unfinalized'
          ? 'partial'
          : recordingStatus,
      contextStatus: bundle.context ? 'saved' : 'unavailable',
      reason: playbackState.recordingReason,
      contextReason: playbackState.contextReason,
    }
  }

  /** Reads how safely the selected study's displayed bytes are stored; part of {@link studyField}. @example this.saveOf(study).studyOutcome // => 'demonstrated' */
  private saveOf(study: NonNullable<SelectedStudy>): StudySave {
    const { service } = this.host
    const record =
      study.instanceId === service?.instanceId
        ? service?.records.get(study.runId)
        : undefined
    const state = record && service?.state(record)
    const isStale = Boolean(
      state && state.materialSignature !== study.materialSignature,
    )
    const loaded = this.host.loadedHistory.get(study.id)
    // A newly failed disk verification outranks a formerly successful in-memory receipt for those bytes.
    const isDiskRejected =
      loaded?.signature === study.materialSignature &&
      loaded.status === 'failed'
    const historyOutcome = isDiskRejected
      ? 'failed'
      : this.historyOutcomeOf(study, state, isStale)
    return {
      state,
      isStale,
      historyOutcome,
      studyOutcome: this.studyOutcomeOf(
        study,
        isDiskRejected,
        isStale ? undefined : state?.studyOutcome,
        historyOutcome,
      ),
    }
  }

  /**
   * Says whether the displayed bytes of a study are in the library: by its run while this window has it, else by this window's receipt, else by the archive that was read; asked by {@link saveOf}.
   * @param study - The selected study.
   * @param state - The state of its run, if this window still has it.
   * @param isStale - Whether the run has newer material than the displayed study.
   * @returns The outcome of saving these bytes.
   * @example this.historyOutcomeOf(study, undefined, false) // => 'unavailable' for a study nothing was saved of
   */
  private historyOutcomeOf(
    study: NonNullable<SelectedStudy>,
    state: LiveStudy | undefined,
    isStale: boolean,
  ): StudyField['historyOutcome'] {
    if (state)
      return isStale
        ? outcomeOfOtherBytes(state.historyOutcome.status)
        : state.historyOutcome.status
    const receipt = this.host.historyReceipts.get(study.id)
    if (receipt)
      return receipt.signature === study.materialSignature
        ? receipt.status
        : outcomeOfOtherBytes(receipt.status)
    const loaded = this.host.loadedHistory.get(study.id)
    return loaded?.signature === study.materialSignature
      ? loaded.status
      : 'unavailable'
  }

  /**
   * Says whether the study shows what it set out to show and is stored; asked by {@link saveOf}.
   * @param study - The selected study.
   * @param isDiskRejected - Whether its archive on disk failed its verification.
   * @param liveOutcome - What its run says, when the displayed bytes are that run's newest.
   * @param historyOutcome - Whether its bytes are stored ({@link historyOutcomeOf}).
   * @returns `demonstrated` only for a finished study that is saved.
   * @example this.studyOutcomeOf(study, false, undefined, 'saved') // => 'demonstrated'
   */
  private studyOutcomeOf(
    study: NonNullable<SelectedStudy>,
    isDiskRejected: boolean,
    liveOutcome: StudyField['studyOutcome'] | undefined,
    historyOutcome: StudyField['historyOutcome'],
  ): StudyField['studyOutcome'] {
    if (!isDiskRejected && liveOutcome !== undefined) return liveOutcome
    if (study.finalOutcome === 'not-demonstrated') return 'not-demonstrated'
    if (isDiskRejected || study.finalOutcome === 'partial') return 'partial'
    if (!study.terminal || study.finalOutcome !== 'demonstrated')
      return 'pending'
    if (historyOutcome === 'saved') return 'demonstrated'
    return historyOutcome === 'pending' ? 'pending' : 'partial'
  }

  /** Projects the current run's state and controls; part of {@link message}. @example this.runFields(run, false).canClick */
  private runFields(
    { descriptor, live, nextAction, record }: ShownRun,
    browserReplay: boolean,
  ): Pick<
    StudyViewMessage,
    | 'liveState'
    | 'liveRunHasNoPage'
    | 'deadlineAt'
    | 'preparationWait'
    | 'nextAction'
    | 'liveProfile'
    | 'liveTitle'
    | 'canClick'
    | 'canRun'
    | 'runRefusal'
    | 'unstoppedStudyId'
    | 'unstoppedStudyProfile'
  > {
    return {
      liveState: shownLiveState(record, live),
      ...runWithoutPageField(record),
      deadlineAt: live?.deadlineAt,
      ...(record?.profile === REPOSITORY_BROWSER_PROFILE &&
        live?.state === 'preparing' && {
          preparationWait: waitOfRun(
            record.createdAt,
            !record.prepared,
            record.runtime?.view(),
          ),
        }),
      nextAction,
      // A test, server, script, Rust test or extension run has no browser Study to show.
      liveProfile:
        live?.profile === REPOSITORY_BROWSER_PROFILE ? live.profile : undefined,
      liveTitle: descriptor?.title,
      // A Click whose operation waits for the learner's answer is not offered twice.
      canClick:
        !browserReplay && Boolean(nextAction) && !this.host.clickAwaitsLearner,
      canRun:
        (!record || record.stopped) &&
        this.host.selection.profile !== REPOSITORY_BROWSER_PROFILE,
      runRefusal: browserReplay ? undefined : this.runRefusalOf(record),
      unstoppedStudyId: this.host.unstoppedStudyId(),
      unstoppedStudyProfile: this.host.unstoppedRun()?.profile,
    }
  }

  /** Words why the last run did not start, until the learner read it or opened a recording: while one is open the pane reads that recording, and the line comes back with Overview or Live. @example this.runRefusalOf(record) // => 'The last run did not start: …' */
  private runRefusalOf(record: ShownRun['record']): string | undefined {
    if (
      !record?.error ||
      !(
        record.historyExcluded === 'refused-at-admission' ||
        record.refusedForCapacity
      ) ||
      record.id === this.host.answeredRunRefusalId ||
      this.host.testReplayHoldsComposition()
    )
      return undefined
    return `The last run did not start: ${record.error.message}`
  }

  /** Projects what the reader itself is doing and what failed; part of {@link message}. @example this.readerFields(undefined).errors // => [] */
  private readerFields(
    playbackState: ShownRecording['playbackState'],
  ): Pick<
    StudyViewMessage,
    | 'busy'
    | 'saving'
    | 'loading'
    | 'errors'
    | 'unretryableErrorCount'
    | 'readerClosed'
    | 'awaitedReplay'
  > {
    return {
      ...this.awaitedReplayField(),
      busy: this.host.busy !== undefined,
      saving: this.host.saving,
      // A covered recording is not loading: its moment is retired until the pane is in front again, and the pane says so.
      loading:
        this.host.loading ||
        Boolean(
          playbackState?.cleared &&
          !this.host.playbackPresentingReady &&
          !this.host.replayApplicationCovered,
        ),
      errors: [
        // A refused test replay control's line was stored without the private roots ({@link StudyWorkspace.report}, Cycle 0052 task 48).
        ...this.host.errors.values(),
        // The note of a study a newer Codebook saved is no failure Retry storage can answer; the entry itself carries it.
        ...this.host.catalog.flatMap((entry) =>
          entry.reason && entry.format !== 'newer' ? [entry.reason] : [],
        ),
      ],
      unretryableErrorCount: [...this.host.errors.keys()].filter((kind) =>
        UNRETRYABLE_READER_ERROR_KINDS.has(kind),
      ).length,
      // A closed reader keeps its selection for the next Open Study Workspace, but Saved studies must not name it (task 31).
      ...(this.host.opened ? {} : { readerClosed: true as const }),
    }
  }

  /** Asks for the learner's press on Open Replay in the panes while a chat's replay waits for it; part of {@link readerFields}. @example this.awaitedReplayField() // => {} while none waits */
  private awaitedReplayField(): Pick<StudyViewMessage, 'awaitedReplay'> {
    const { awaitedReplay } = this.host,
      studyId = awaitedReplay.studyId()
    if (studyId === undefined) return {}
    const isLoading = awaitedReplay.isLoading()
    return {
      awaitedReplay: {
        studyId,
        isLoading,
        sentence: AWAITED_REPLAY_SENTENCES[isLoading ? 'loading' : 'ahead'],
      },
    }
  }

  /**
   * Lists the selected study's pauses with the names and notes the panes draw; part of {@link message}.
   * A server pause is named by what it paused (task 3a) and listed in the order the run paused it; a browser pause keeps its item title.
   * @param study - The selected study, if any.
   * @param items - The items its descriptor names.
   * @returns One moment for each pause.
   * @example this.pauseMoments(study, items)[0]?.title // => 'Submit the form'
   */
  private pauseMoments(
    study: SelectedStudy,
    items: ReturnType<typeof describeStudy>['items'],
  ): StudyViewMessage['moments'] {
    const pauses = projectPauseNames(
      study?.observations ?? [],
      study && 'configuration' in study
        ? configuredStops(study.configuration)
        : [],
    )
    const newPages = pagesWhereChanged(
      pauses.map(({ observation }) => pagePlaceOf(observation)),
    )
    return pauses.map(({ observation, name, sourcePath }, index) => ({
      id: observation.id,
      itemId: observation.itemId,
      title:
        name?.text ??
        items.find((item) => item.id === observation.itemId)?.title ??
        'Captured observation',
      ...(name && { pauseName: name }),
      ...(sourcePath && { sourcePath: stripTerminalControls(sourcePath) }),
      ...pauseNotesOf(observation, study),
      ...(newPages[index] !== undefined && { newPage: newPages[index] }),
      at: observation.capturedAt,
      elapsedMs: observation.elapsedMs,
    }))
  }

  /** Projects the Saved studies list and the state of a removal; part of {@link message}. @example this.removalFields().studies.length */
  private removalFields(): Pick<
    StudyViewMessage,
    | 'studies'
    | 'studyRemoval'
    | 'removedReplayFolders'
    | 'removalWithoutTrash'
    | 'studyFiles'
  > {
    return {
      studies: this.host.savedStudyEntries(),
      studyRemoval: this.host.studyRemoval,
      ...this.host.removedReplayFoldersField(),
      ...(this.host.studyRemovalAvailability() === 'no-trash'
        ? {
            removalWithoutTrash: true as const,
            studyFiles: Object.fromEntries(this.host.listedStudyFiles),
          }
        : {}),
    }
  }
}
