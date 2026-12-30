import type { StudyWorkspace } from '../studyWorkspace'

import type { PresentationReceipts } from './presentationState'
import type { SavedStudyRemoval } from './savedStudyRemoval'

/**
 * What {@link StudyMessages} reads, writes and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live {@link StudyWorkspace} member at call time, so a test that replaces a workspace member is seen by the part. Built by {@link createStudyMessagesHost}.
 */
export interface StudyMessagesHost {
  readonly answeredRunRefusalId: SavedStudyRemoval['answeredRunRefusalId']
  readonly awaitedReplay: StudyWorkspace['awaitedReplay']
  readonly baselines: StudyWorkspace['baselines']
  readonly browserReplayShown: StudyWorkspace['browserReplayShown']
  readonly busy: StudyWorkspace['busy']
  readonly catalog: StudyWorkspace['catalog']
  readonly citationSources: StudyWorkspace['citationSources']
  readonly clickAwaitsLearner: StudyWorkspace['clickAwaitsLearner']
  readonly controls: StudyWorkspace['controls']
  readonly currentRecord: StudyWorkspace['currentRecord']
  readonly currentSourceAvailable: StudyWorkspace['currentSourceAvailable']
  readonly errors: StudyWorkspace['errors']
  readonly extensionReplayMessage: StudyWorkspace['extensionReplayMessage']
  readonly extensionStopEntryAt: StudyWorkspace['extensionStopEntryAt']
  readonly historyReceipts: StudyWorkspace['historyReceipts']
  readonly leavingNodeHistoryPosition: StudyWorkspace['leavingNodeHistoryPosition']
  readonly listedStudyFiles: StudyWorkspace['listedStudyFiles']
  readonly loadedHistory: StudyWorkspace['loadedHistory']
  readonly loading: StudyWorkspace['loading']
  readonly nodeBashScriptHistoryCatalog: StudyWorkspace['nodeBashScriptHistoryCatalog']
  readonly nodePhpTestHistoryCatalog: StudyWorkspace['nodePhpTestHistoryCatalog']
  readonly nodeExtensionHistoryCatalog: StudyWorkspace['nodeExtensionHistoryCatalog']
  readonly nodeHistoryCatalog: StudyWorkspace['nodeHistoryCatalog']
  readonly nodeHistoryEventPosition: StudyWorkspace['nodeHistoryEventPosition']
  readonly nodeHistoryOpenToken: StudyWorkspace['nodeHistoryOpenToken']
  readonly nodeHistoryPlaybackController: StudyWorkspace['nodeHistoryPlaybackController']
  readonly nodeHistoryViews: StudyWorkspace['nodeHistoryViews']
  readonly nodeRustBinHistoryCatalog: StudyWorkspace['nodeRustBinHistoryCatalog']
  readonly nodeRustTestHistoryCatalog: StudyWorkspace['nodeRustTestHistoryCatalog']
  readonly nodeScriptHistoryCatalog: StudyWorkspace['nodeScriptHistoryCatalog']
  readonly nodeServerHistoryCatalog: StudyWorkspace['nodeServerHistoryCatalog']
  readonly nodeSwiftTestHistoryCatalog: StudyWorkspace['nodeSwiftTestHistoryCatalog']
  readonly opened: StudyWorkspace['opened']
  readonly playback: StudyWorkspace['playback']
  readonly playbackPending: StudyWorkspace['playbackPending']
  readonly playbackPresentingReady: StudyWorkspace['playbackPresentingReady']
  readonly shownReplayFigures: StudyWorkspace['shownReplayFigures']
  readonly heldExplanation: StudyWorkspace['heldExplanation']
  readonly chosenReplayStep: StudyWorkspace['chosenReplayStep']
  readonly presentationForLearner: StudyWorkspace['presentationReceipts']['presentationForLearner']
  readonly progress: StudyWorkspace['progress']
  readonly removedReplayFoldersField: StudyWorkspace['removedReplayFoldersField']
  readonly replayApplicationCovered: StudyWorkspace['replayApplicationCovered']
  readonly replayUninspectedSnapshot: StudyWorkspace['replayUninspectedSnapshot']
  readonly repositoryOrigin: StudyWorkspace['repositoryOrigin']
  readonly revision: StudyWorkspace['revision']
  readonly savedStudyEntries: StudyWorkspace['savedStudyEntries']
  readonly saving: StudyWorkspace['saving']
  readonly selectedNodeHistory: StudyWorkspace['selectedNodeHistory']
  readonly selectedNodeHistoryDebugAvailable: StudyWorkspace['selectedNodeHistoryDebugAvailable']
  readonly selectedNodeHistoryLearningDecision: StudyWorkspace['selectedNodeHistoryLearningDecision']
  readonly selectedNodeHistoryPage: StudyWorkspace['selectedNodeHistoryPage']
  readonly selectedNodeHistorySequence: StudyWorkspace['selectedNodeHistorySequence']
  readonly selectedNodeHistoryValuesUninspected: StudyWorkspace['selectedNodeHistoryValuesUninspected']
  readonly selectedRepositoryObservationId: StudyWorkspace['selectedRepositoryObservationId']
  readonly selectedStudy: StudyWorkspace['selectedStudy']
  readonly selection: StudyWorkspace['selection']
  readonly serverReplayMessage: StudyWorkspace['serverReplayMessage']
  readonly service: StudyWorkspace['service']
  readonly shownNodeHistory: StudyWorkspace['shownNodeHistory']
  readonly shownReplaySteps: StudyWorkspace['shownReplaySteps']
  readonly stepUnderstanding: StudyWorkspace['stepUnderstanding']
  readonly studyRemoval: SavedStudyRemoval['studyRemoval']
  readonly studyRemovalAvailability: StudyWorkspace['studyRemovalAvailability']
  readonly testReplayHoldsComposition: StudyWorkspace['testReplayHoldsComposition']
  readonly unstoppedRun: SavedStudyRemoval['unstoppedRun']
  readonly unstoppedStudyId: SavedStudyRemoval['unstoppedStudyId']
}

/**
 * Gives {@link StudyMessages} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read, write and call the workspace's members by name.
 * @example
 * private readonly studyMessages = new StudyMessages(createStudyMessagesHost(this))
 */
export function createStudyMessagesHost(
  workspace: StudyWorkspace,
): StudyMessagesHost {
  return {
    shownReplayFigures: (...args) => workspace['shownReplayFigures'](...args),
    get heldExplanation() {
      return workspace['heldExplanation']
    },
    get chosenReplayStep() {
      return workspace['chosenReplayStep']
    },
    presentationForLearner: () => {
      // Typed by its class, so that the dead-code check sees the use.
      const receipts: PresentationReceipts = workspace['presentationReceipts']
      return receipts.presentationForLearner()
    },
    get answeredRunRefusalId() {
      return workspace['savedStudyRemoval'].answeredRunRefusalId
    },
    get baselines() {
      return workspace['baselines']
    },
    browserReplayShown: (...args) => workspace['browserReplayShown'](...args),
    get busy() {
      return workspace['busy']
    },
    get catalog() {
      return workspace['catalog']
    },
    get citationSources() {
      return workspace['citationSources']
    },
    get clickAwaitsLearner() {
      return workspace['clickAwaitsLearner']
    },
    get controls() {
      return workspace['controls']
    },
    currentRecord: (...args) => workspace['currentRecord'](...args),
    get currentSourceAvailable() {
      return workspace['currentSourceAvailable']
    },
    get errors() {
      return workspace['errors']
    },
    extensionReplayMessage: (...args) =>
      workspace['extensionReplayMessage'](...args),
    extensionStopEntryAt: (...args) =>
      workspace['extensionStopEntryAt'](...args),
    get historyReceipts() {
      return workspace['historyReceipts']
    },
    leavingNodeHistoryPosition: (...args) =>
      workspace['leavingNodeHistoryPosition'](...args),
    get listedStudyFiles() {
      return workspace['listedStudyFiles']
    },
    get loadedHistory() {
      return workspace['loadedHistory']
    },
    get loading() {
      return workspace['loading']
    },
    get nodeBashScriptHistoryCatalog() {
      return workspace['nodeBashScriptHistoryCatalog']
    },
    get nodePhpTestHistoryCatalog() {
      return workspace['nodePhpTestHistoryCatalog']
    },
    get nodeExtensionHistoryCatalog() {
      return workspace['nodeExtensionHistoryCatalog']
    },
    get nodeHistoryCatalog() {
      return workspace['nodeHistoryCatalog']
    },
    nodeHistoryEventPosition: (...args) =>
      workspace['nodeHistoryEventPosition'](...args),
    get nodeHistoryOpenToken() {
      return workspace['nodeHistoryOpenToken']
    },
    get nodeHistoryPlaybackController() {
      return workspace['nodeHistoryPlaybackController']
    },
    nodeHistoryViews: (...args) => workspace['nodeHistoryViews'](...args),
    get nodeRustBinHistoryCatalog() {
      return workspace['nodeRustBinHistoryCatalog']
    },
    get nodeRustTestHistoryCatalog() {
      return workspace['nodeRustTestHistoryCatalog']
    },
    get nodeScriptHistoryCatalog() {
      return workspace['nodeScriptHistoryCatalog']
    },
    get nodeServerHistoryCatalog() {
      return workspace['nodeServerHistoryCatalog']
    },
    get nodeSwiftTestHistoryCatalog() {
      return workspace['nodeSwiftTestHistoryCatalog']
    },
    get opened() {
      return workspace['opened']
    },
    get playback() {
      return workspace['playback']
    },
    get awaitedReplay() {
      return workspace['awaitedReplay']
    },
    get playbackPending() {
      return workspace['playbackPending']
    },
    get playbackPresentingReady() {
      return workspace['playbackPresentingReady']
    },
    get progress() {
      return workspace['progress']
    },
    removedReplayFoldersField: (...args) =>
      workspace['removedReplayFoldersField'](...args),
    get replayApplicationCovered() {
      return workspace['replayApplicationCovered']
    },
    get replayUninspectedSnapshot() {
      return workspace['replayUninspectedSnapshot']
    },
    get repositoryOrigin() {
      return workspace['repositoryOrigin']
    },
    get revision() {
      return workspace['revision']
    },
    savedStudyEntries: (...args) => workspace['savedStudyEntries'](...args),
    get saving() {
      return workspace['saving']
    },
    get selectedNodeHistory() {
      return workspace['selectedNodeHistory']
    },
    get selectedNodeHistoryDebugAvailable() {
      return workspace['selectedNodeHistoryDebugAvailable']
    },
    get selectedNodeHistoryLearningDecision() {
      return workspace['selectedNodeHistoryLearningDecision']
    },
    get selectedNodeHistoryPage() {
      return workspace['selectedNodeHistoryPage']
    },
    get selectedNodeHistorySequence() {
      return workspace['selectedNodeHistorySequence']
    },
    get selectedNodeHistoryValuesUninspected() {
      return workspace['selectedNodeHistoryValuesUninspected']
    },
    selectedRepositoryObservationId: (...args) =>
      workspace['selectedRepositoryObservationId'](...args),
    selectedStudy: (...args) => workspace['selectedStudy'](...args),
    get selection() {
      return workspace['selection']
    },
    serverReplayMessage: (...args) => workspace['serverReplayMessage'](...args),
    get service() {
      return workspace['service']
    },
    shownNodeHistory: (...args) => workspace['shownNodeHistory'](...args),
    shownReplaySteps: (...args) => workspace['shownReplaySteps'](...args),
    get stepUnderstanding() {
      return workspace['stepUnderstanding']
    },
    get studyRemoval() {
      return workspace['savedStudyRemoval'].studyRemoval
    },
    studyRemovalAvailability: (...args) =>
      workspace['studyRemovalAvailability'](...args),
    testReplayHoldsComposition: (...args) =>
      workspace['testReplayHoldsComposition'](...args),
    unstoppedRun: (...args) =>
      workspace['savedStudyRemoval'].unstoppedRun(...args),
    unstoppedStudyId: (...args) =>
      workspace['savedStudyRemoval'].unstoppedStudyId(...args),
  }
}
