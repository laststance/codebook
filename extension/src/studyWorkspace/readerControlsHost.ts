import type { StudyWorkspace } from '../studyWorkspace'

import type { LearningSummaryPlace } from './learningSummaryPlace'
import type { ManualApplicationLayout } from './manualApplicationLayout'
import type { NodeReplayMoments } from './nodeReplayMoments'
import type { ReplayOpening } from './replayOpening'
import type { SavedStudyRemoval } from './savedStudyRemoval'

/**
 * What {@link ReaderControls} reads, writes and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live {@link StudyWorkspace} member at call time, so a test that replaces a workspace member is seen by the part. Built by {@link createReaderControlsHost}.
 */
export interface ReaderControlsHost {
  readonly clickNextAction: StudyWorkspace['clickNextAction']
  readonly controls: StudyWorkspace['controls']
  readonly supersedeReplayEntries: StudyWorkspace['supersedeReplayEntries']
  readonly returnCurrentSelection: StudyWorkspace['returnCurrentSelection']
  readonly testReplayHoldsComposition: StudyWorkspace['testReplayHoldsComposition']
  readonly focusNodeSourceSlot: NodeReplayMoments['focusNodeSourceSlot']
  readonly renderSelection: StudyWorkspace['renderSelection']
  readonly shownReplayFigures: StudyWorkspace['shownReplayFigures']
  readonly heldExplanation: StudyWorkspace['heldExplanation']
  readonly showHeldValues: ReplayOpening['showHeldValues']
  readonly renewReceiptOfReturnedSource: ManualApplicationLayout['renewReceiptOfReturnedSource']
  readonly focusApplication: StudyWorkspace['focusApplication']
  readonly readStudyPane: StudyWorkspace['readStudyPane']
  readonly app: StudyWorkspace['app']
  readonly enlargePresentationPanel: StudyWorkspace['enlargePresentationPanel']
  readonly contextPanel: StudyWorkspace['contextPanel']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly restoreLayoutOfControl: StudyWorkspace['restoreLayoutOfControl']
  readonly assertPresentationIdle: StudyWorkspace['assertPresentationIdle']
  readonly lifetime: StudyWorkspace['lifetime']
  readonly assertLifetime: StudyWorkspace['assertLifetime']
  readonly initialize: StudyWorkspace['initialize']
  busy: StudyWorkspace['busy']
  readonly message: StudyWorkspace['message']
  readonly publish: StudyWorkspace['publish']
  readonly errors: StudyWorkspace['errors']
  readonly report: StudyWorkspace['report']
  readonly refresh: StudyWorkspace['refresh']
  readonly service: StudyWorkspace['service']
  readonly currentRecord: StudyWorkspace['currentRecord']
  readonly lastRendered: StudyWorkspace['lastRendered']
  readonly liveComposition: StudyWorkspace['liveComposition']
  readonly revision: StudyWorkspace['revision']
  readonly sourceReady: StudyWorkspace['sourceReady']
  readonly checkpointStoppedRun: StudyWorkspace['checkpointStoppedRun']
  readonly repositoryOrigin: StudyWorkspace['repositoryOrigin']
  readonly selection: StudyWorkspace['selection']
  readonly readerSelectionRevision: StudyWorkspace['readerSelectionRevision']
  readonly controlRefusals: StudyWorkspace['controlRefusals']
  readonly opened: StudyWorkspace['opened']
  readonly selectedStudy: StudyWorkspace['selectedStudy']
  readonly restoreLayoutOfCoveredApplication: StudyWorkspace['restoreLayoutOfCoveredApplication']
  readonly reloadShownRecording: StudyWorkspace['reloadShownRecording']
  readonly summaryComposition: StudyWorkspace['summaryComposition']
  readonly showLearningSummary: StudyWorkspace['showLearningSummary']
  readonly open: StudyWorkspace['open']
  readonly revealPane: StudyWorkspace['revealPane']
  isShowingNativeVariables: StudyWorkspace['isShowingNativeVariables']
  readonly showNativeVariables: LearningSummaryPlace['showNativeVariables']
  readonly repositorySources: StudyWorkspace['repositorySources']
  readonly baselines: StudyWorkspace['baselines']
  readonly showTextDocumentNoted: StudyWorkspace['showTextDocumentNoted']
  saving: StudyWorkspace['saving']
  readonly recordingActive: StudyWorkspace['recordingActive']
  readonly playback: StudyWorkspace['playback']
  readonly readBaselines: StudyWorkspace['readBaselines']
  readonly refreshCitations: StudyWorkspace['refreshCitations']
  readonly forgetStudiesRemovedByHandOrReport: SavedStudyRemoval['forgetStudiesRemovedByHandOrReport']
  lastApplicationKey: StudyWorkspace['lastApplicationKey']
  lastOutlineSelection: StudyWorkspace['lastOutlineSelection']
  lastReportedArchiveWriteFailure: StudyWorkspace['lastReportedArchiveWriteFailure']
  readonly pendingArchives: StudyWorkspace['pendingArchives']
  readonly persistArchive: StudyWorkspace['persistArchive']
  readonly checkpoint: StudyWorkspace['checkpoint']
  readonly library: StudyWorkspace['library']
  catalog: StudyWorkspace['catalog']
  readonly nodeHistoryRepository: StudyWorkspace['nodeHistoryRepository']
  readonly listNodeHistoryCatalog: StudyWorkspace['listNodeHistoryCatalog']
  readonly invalidateHandRemovedNodeSaves: SavedStudyRemoval['invalidateHandRemovedNodeSaves']
  readonly retireHandRemovedOpenNodeHistory: SavedStudyRemoval['retireHandRemovedOpenNodeHistory']
  readonly answerRefusedRunIfRoom: SavedStudyRemoval['answerRefusedRunIfRoom']
  readonly combinedLibraryUsage: SavedStudyRemoval['combinedLibraryUsage']
  readonly hasUnsavedHistory: StudyWorkspace['hasUnsavedHistory']
  readonly reportUnsavedHistory: StudyWorkspace['reportUnsavedHistory']
  readonly isReportedArchiveWriteFailure: StudyWorkspace['isReportedArchiveWriteFailure']
  readonly readSavedArchive: StudyWorkspace['readSavedArchive']
  readonly activeArchive: StudyWorkspace['activeArchive']
  selectedArchive: StudyWorkspace['selectedArchive']
  progress: StudyWorkspace['progress']
  pendingDecision: StudyWorkspace['pendingDecision']
  readonly reportRefusedSelectionOnce: StudyWorkspace['reportRefusedSelectionOnce']
  readonly selectedNodeHistory: StudyWorkspace['selectedNodeHistory']
  readonly selectedNodeHistorySequence: StudyWorkspace['selectedNodeHistorySequence']
  readonly requestNodeHistoryEvent: StudyWorkspace['requestNodeHistoryEvent']
  readonly browserReplayShown: StudyWorkspace['browserReplayShown']
}

/**
 * Gives {@link ReaderControls} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read, write and call the workspace's members by name.
 * @example
 * private readonly readerControls = new ReaderControls(createReaderControlsHost(this))
 */
export function createReaderControlsHost(
  workspace: StudyWorkspace,
): ReaderControlsHost {
  return {
    clickNextAction: (...args): Promise<void> =>
      workspace['clickNextAction'](...args),
    renewReceiptOfReturnedSource: (...args): Promise<void> =>
      workspace['manualApplicationLayout'].renewReceiptOfReturnedSource(
        ...args,
      ),
    shownReplayFigures: (...args) => workspace['shownReplayFigures'](...args),
    get heldExplanation() {
      return workspace['heldExplanation']
    },
    showHeldValues: (): Promise<void> =>
      workspace['replayOpening'].showHeldValues(),
    get controls() {
      return workspace['controls']
    },
    supersedeReplayEntries: (...args) =>
      workspace['supersedeReplayEntries'](...args),
    returnCurrentSelection: (...args): Promise<void> =>
      workspace['returnCurrentSelection'](...args),
    testReplayHoldsComposition: (...args) =>
      workspace['testReplayHoldsComposition'](...args),
    focusNodeSourceSlot: (...args): Promise<void> =>
      workspace['nodeReplayMoments'].focusNodeSourceSlot(...args),
    renderSelection: (...args): Promise<void> =>
      workspace['renderSelection'](...args),
    focusApplication: (...args): Promise<void> =>
      workspace['focusApplication'](...args),
    readStudyPane: (...args): Promise<void> =>
      workspace['readStudyPane'](...args),
    get app() {
      return workspace['app']
    },
    enlargePresentationPanel: (...args): Promise<void> =>
      workspace['enlargePresentationPanel'](...args),
    get contextPanel() {
      return workspace['contextPanel']
    },
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    restoreLayoutOfControl: (...args): Promise<void> =>
      workspace['restoreLayoutOfControl'](...args),
    assertPresentationIdle: (...args): void =>
      workspace['assertPresentationIdle'](...args),
    get lifetime() {
      return workspace['lifetime']
    },
    assertLifetime: (...args): void => workspace['assertLifetime'](...args),
    initialize: (...args): Promise<void> => workspace['initialize'](...args),
    get busy() {
      return workspace['busy']
    },
    set busy(value) {
      workspace['busy'] = value
    },
    message: (...args) => workspace['message'](...args),
    publish: (...args): void => workspace['publish'](...args),
    get errors() {
      return workspace['errors']
    },
    report: (...args): void => workspace['report'](...args),
    refresh: (...args): Promise<void> => workspace['refresh'](...args),
    get service() {
      return workspace['service']
    },
    currentRecord: (...args) => workspace['currentRecord'](...args),
    get lastRendered() {
      return workspace['lastRendered']
    },
    get liveComposition() {
      return workspace['liveComposition']
    },
    get revision() {
      return workspace['revision']
    },
    sourceReady: (...args) => workspace['sourceReady'](...args),
    checkpointStoppedRun: (...args): Promise<void> =>
      workspace['checkpointStoppedRun'](...args),
    get repositoryOrigin() {
      return workspace['repositoryOrigin']
    },
    get selection() {
      return workspace['selection']
    },
    get readerSelectionRevision() {
      return workspace['readerSelectionRevision']
    },
    get controlRefusals() {
      return workspace['controlRefusals']
    },
    get opened() {
      return workspace['opened']
    },
    selectedStudy: (...args) => workspace['selectedStudy'](...args),
    restoreLayoutOfCoveredApplication: (...args) =>
      workspace['restoreLayoutOfCoveredApplication'](...args),
    reloadShownRecording: (...args): Promise<void> =>
      workspace['reloadShownRecording'](...args),
    get summaryComposition() {
      return workspace['summaryComposition']
    },
    showLearningSummary: (...args): Promise<void> =>
      workspace['showLearningSummary'](...args),
    open: (...args): Promise<void> => workspace['open'](...args),
    revealPane: (...args): void => workspace['revealPane'](...args),
    get isShowingNativeVariables() {
      return workspace['isShowingNativeVariables']
    },
    set isShowingNativeVariables(value) {
      workspace['isShowingNativeVariables'] = value
    },
    showNativeVariables: (...args): Promise<void> =>
      workspace['learningSummaryPlace'].showNativeVariables(...args),
    get repositorySources() {
      return workspace['repositorySources']
    },
    get baselines() {
      return workspace['baselines']
    },
    showTextDocumentNoted: (...args) =>
      workspace['showTextDocumentNoted'](...args),
    get saving() {
      return workspace['saving']
    },
    set saving(value) {
      workspace['saving'] = value
    },
    get recordingActive() {
      return workspace['recordingActive']
    },
    get playback() {
      return workspace['playback']
    },
    readBaselines: (...args): Promise<void> =>
      workspace['readBaselines'](...args),
    refreshCitations: (...args): Promise<void> =>
      workspace['refreshCitations'](...args),
    forgetStudiesRemovedByHandOrReport: (...args) =>
      workspace['savedStudyRemoval'].forgetStudiesRemovedByHandOrReport(
        ...args,
      ),
    get lastApplicationKey() {
      return workspace['lastApplicationKey']
    },
    set lastApplicationKey(value) {
      workspace['lastApplicationKey'] = value
    },
    get lastOutlineSelection() {
      return workspace['lastOutlineSelection']
    },
    set lastOutlineSelection(value) {
      workspace['lastOutlineSelection'] = value
    },
    get lastReportedArchiveWriteFailure() {
      return workspace['lastReportedArchiveWriteFailure']
    },
    set lastReportedArchiveWriteFailure(value) {
      workspace['lastReportedArchiveWriteFailure'] = value
    },
    get pendingArchives() {
      return workspace['pendingArchives']
    },
    persistArchive: (...args): Promise<void> =>
      workspace['persistArchive'](...args),
    checkpoint: (...args): Promise<void> => workspace['checkpoint'](...args),
    get library() {
      return workspace['library']
    },
    get catalog() {
      return workspace['catalog']
    },
    set catalog(value) {
      workspace['catalog'] = value
    },
    get nodeHistoryRepository() {
      return workspace['nodeHistoryRepository']
    },
    listNodeHistoryCatalog: (...args) =>
      workspace['listNodeHistoryCatalog'](...args),
    invalidateHandRemovedNodeSaves: (...args): void =>
      workspace['savedStudyRemoval'].invalidateHandRemovedNodeSaves(...args),
    retireHandRemovedOpenNodeHistory: (...args): Promise<void> =>
      workspace['savedStudyRemoval'].retireHandRemovedOpenNodeHistory(...args),
    answerRefusedRunIfRoom: (...args) =>
      workspace['savedStudyRemoval'].answerRefusedRunIfRoom(...args),
    combinedLibraryUsage: (...args) =>
      workspace['savedStudyRemoval'].combinedLibraryUsage(...args),
    hasUnsavedHistory: (...args) => workspace['hasUnsavedHistory'](...args),
    reportUnsavedHistory: (...args): void =>
      workspace['reportUnsavedHistory'](...args),
    isReportedArchiveWriteFailure: (...args) =>
      workspace['isReportedArchiveWriteFailure'](...args),
    readSavedArchive: (...args) => workspace['readSavedArchive'](...args),
    get activeArchive() {
      return workspace['activeArchive']
    },
    get selectedArchive() {
      return workspace['selectedArchive']
    },
    set selectedArchive(value) {
      workspace['selectedArchive'] = value
    },
    get progress() {
      return workspace['progress']
    },
    set progress(value) {
      workspace['progress'] = value
    },
    get pendingDecision() {
      return workspace['pendingDecision']
    },
    set pendingDecision(value) {
      workspace['pendingDecision'] = value
    },
    reportRefusedSelectionOnce: (...args): void =>
      workspace['reportRefusedSelectionOnce'](...args),
    get selectedNodeHistory() {
      return workspace['selectedNodeHistory']
    },
    get selectedNodeHistorySequence() {
      return workspace['selectedNodeHistorySequence']
    },
    requestNodeHistoryEvent: (...args): Promise<void> =>
      workspace['requestNodeHistoryEvent'](...args),
    browserReplayShown: (...args) => workspace['browserReplayShown'](...args),
  }
}
