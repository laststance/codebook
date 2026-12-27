import type { StudyWorkspace } from '../studyWorkspace'

import type { SavedReplays } from './savedReplays'

/**
 * What {@link SavedStudyRemoval} reads and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has no setter: the part writes only the fields it owns. Built by {@link createSavedStudyRemovalHost}.
 */
export interface SavedStudyRemovalHost {
  readonly movingStudyId: StudyWorkspace['movingStudyId']
  readonly archiveSignatures: StudyWorkspace['archiveSignatures']
  readonly historyReceipts: StudyWorkspace['historyReceipts']
  readonly pendingArchives: StudyWorkspace['pendingArchives']
  readonly archiveWrites: StudyWorkspace['archiveWrites']
  readonly discardsCapture: StudyWorkspace['discardsCapture']
  readonly service: StudyWorkspace['service']
  readonly report: StudyWorkspace['report']
  readonly publish: StudyWorkspace['publish']
  readonly nodeHistoryCatalog: StudyWorkspace['nodeHistoryCatalog']
  readonly nodeServerHistoryCatalog: StudyWorkspace['nodeServerHistoryCatalog']
  readonly nodeExtensionHistoryCatalog: StudyWorkspace['nodeExtensionHistoryCatalog']
  readonly nodeScriptHistoryCatalog: StudyWorkspace['nodeScriptHistoryCatalog']
  readonly nodeRustTestHistoryCatalog: StudyWorkspace['nodeRustTestHistoryCatalog']
  readonly nodeRustBinHistoryCatalog: StudyWorkspace['nodeRustBinHistoryCatalog']
  readonly nodeSwiftTestHistoryCatalog: StudyWorkspace['nodeSwiftTestHistoryCatalog']
  readonly nodeBashScriptHistoryCatalog: StudyWorkspace['nodeBashScriptHistoryCatalog']
  readonly nodePhpTestHistoryCatalog: StudyWorkspace['nodePhpTestHistoryCatalog']
  readonly selectedNodeHistory: StudyWorkspace['selectedNodeHistory']
  readonly selectedNodeHistoryProfile: StudyWorkspace['selectedNodeHistoryProfile']
  readonly catalog: StudyWorkspace['catalog']
  readonly nodeHistoryRepository: StudyWorkspace['nodeHistoryRepository']
  readonly studyRemovalAvailability: StudyWorkspace['studyRemovalAvailability']
  readonly resolveRemovalTarget: StudyWorkspace['resolveRemovalTarget']
  readonly pendingHistory: StudyWorkspace['pendingHistory']
  readonly pendingNodeHistory: StudyWorkspace['pendingNodeHistory']
  readonly browserReplayShown: StudyWorkspace['browserReplayShown']
  readonly playback: StudyWorkspace['playback']
  readonly currentRecord: StudyWorkspace['currentRecord']
  readonly listedStudyFiles: StudyWorkspace['listedStudyFiles']
  readonly library: StudyWorkspace['library']
  readonly removalFilesOf: StudyWorkspace['removalFilesOf']
  readonly isRestWithoutArchive: StudyWorkspace['isRestWithoutArchive']
  readonly forgetStudiesRemovedByHand: StudyWorkspace['forgetStudiesRemovedByHand']
  readonly recheckConfirmedRemoval: StudyWorkspace['recheckConfirmedRemoval']
  readonly savedReplays: SavedReplays
  readonly persistArchive: StudyWorkspace['persistArchive']
  readonly studyChoices: StudyWorkspace['studyChoices']
  readonly rereadLibraryAfterUnmovedRemoval: StudyWorkspace['rereadLibraryAfterUnmovedRemoval']
  readonly forgetRemovedStudy: StudyWorkspace['forgetRemovedStudy']
  readonly profileSaves: StudyWorkspace['profileSaves']
  readonly publishLearningSave: StudyWorkspace['publishLearningSave']
  readonly invalidateHandRemovedNodeRecord: StudyWorkspace['invalidateHandRemovedNodeRecord']
  readonly closing: StudyWorkspace['closing']
  readonly disposed: StudyWorkspace['disposed']
  readonly lifetime: StudyWorkspace['lifetime']
  readonly historyRequest: StudyWorkspace['historyRequest']
  readonly recordingActive: StudyWorkspace['recordingActive']
  readonly replayDebuggers: StudyWorkspace['replayDebuggers']
  readonly retireNodeHistorySelection: StudyWorkspace['retireNodeHistorySelection']
  readonly opened: StudyWorkspace['opened']
  readonly leaveEmptySummaryComposition: StudyWorkspace['leaveEmptySummaryComposition']
  readonly retireOpenNonBrowserReplay: StudyWorkspace['retireOpenNonBrowserReplay']
  readonly finishCompletedNonBrowserRemoval: StudyWorkspace['finishCompletedNonBrowserRemoval']
  readonly nodeHistoryPositionWrites: StudyWorkspace['nodeHistoryPositionWrites']
  readonly nodeHistoryPlaybackController: StudyWorkspace['nodeHistoryPlaybackController']
  readonly listNodeHistoryCatalog: StudyWorkspace['listNodeHistoryCatalog']
  readonly privateRoots: StudyWorkspace['privateRoots']
  readonly clearLearningSummary: StudyWorkspace['clearLearningSummary']
  readonly presentApplication: StudyWorkspace['presentApplication']
  readonly message: StudyWorkspace['message']
  readonly summaryComposition: StudyWorkspace['summaryComposition']
  readonly leaveRemovedNonBrowserReplay: StudyWorkspace['leaveRemovedNonBrowserReplay']
  readonly tryOpenNodeRemovalNeighbour: StudyWorkspace['tryOpenNodeRemovalNeighbour']
  readonly readSavedArchive: StudyWorkspace['readSavedArchive']
  readonly showSavedStudy: StudyWorkspace['showSavedStudy']
  readonly selection: StudyWorkspace['selection']
  readonly showAfterRemoval: StudyWorkspace['showAfterRemoval']
  readonly showNoStudyAfterRemoval: StudyWorkspace['showNoStudyAfterRemoval']
  readonly context: StudyWorkspace['context']
  readonly learningSave: StudyWorkspace['learningSave']
  readonly learningSaveOperation: StudyWorkspace['learningSaveOperation']
  readonly removedStudyIds: StudyWorkspace['removedStudyIds']
  readonly nodeHistoryStore: StudyWorkspace['nodeHistoryStore']
  readonly renderSelection: StudyWorkspace['renderSelection']
}

/**
 * Gives {@link SavedStudyRemoval} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly savedStudyRemoval = new SavedStudyRemoval(createSavedStudyRemovalHost(this))
 */
export function createSavedStudyRemovalHost(
  workspace: StudyWorkspace,
): SavedStudyRemovalHost {
  return {
    movingStudyId: (...args) => workspace['movingStudyId'](...args),
    get archiveSignatures() {
      return workspace['archiveSignatures']
    },
    get historyReceipts() {
      return workspace['historyReceipts']
    },
    get pendingArchives() {
      return workspace['pendingArchives']
    },
    get archiveWrites() {
      return workspace['archiveWrites']
    },
    discardsCapture: (...args) => workspace['discardsCapture'](...args),
    get service() {
      return workspace['service']
    },
    report: (...args): void => workspace['report'](...args),
    publish: (...args): void => workspace['publish'](...args),
    get nodeHistoryCatalog() {
      return workspace['nodeHistoryCatalog']
    },
    get nodeServerHistoryCatalog() {
      return workspace['nodeServerHistoryCatalog']
    },
    get nodeExtensionHistoryCatalog() {
      return workspace['nodeExtensionHistoryCatalog']
    },
    get nodeScriptHistoryCatalog() {
      return workspace['nodeScriptHistoryCatalog']
    },
    get nodeRustTestHistoryCatalog() {
      return workspace['nodeRustTestHistoryCatalog']
    },
    get nodeRustBinHistoryCatalog() {
      return workspace['nodeRustBinHistoryCatalog']
    },
    get nodeSwiftTestHistoryCatalog() {
      return workspace['nodeSwiftTestHistoryCatalog']
    },
    get nodeBashScriptHistoryCatalog() {
      return workspace['nodeBashScriptHistoryCatalog']
    },
    get nodePhpTestHistoryCatalog() {
      return workspace['nodePhpTestHistoryCatalog']
    },
    get selectedNodeHistory() {
      return workspace['selectedNodeHistory']
    },
    selectedNodeHistoryProfile: (...args) =>
      workspace['selectedNodeHistoryProfile'](...args),
    get catalog() {
      return workspace['catalog']
    },
    get nodeHistoryRepository() {
      return workspace['nodeHistoryRepository']
    },
    studyRemovalAvailability: (...args) =>
      workspace['studyRemovalAvailability'](...args),
    resolveRemovalTarget: (...args) =>
      workspace['resolveRemovalTarget'](...args),
    get pendingHistory() {
      return workspace['pendingHistory']
    },
    get pendingNodeHistory() {
      return workspace['pendingNodeHistory']
    },
    browserReplayShown: (...args) => workspace['browserReplayShown'](...args),
    get playback() {
      return workspace['playback']
    },
    currentRecord: (...args) => workspace['currentRecord'](...args),
    get listedStudyFiles() {
      return workspace['listedStudyFiles']
    },
    get library() {
      return workspace['library']
    },
    removalFilesOf: (...args) => workspace['removalFilesOf'](...args),
    isRestWithoutArchive: (...args) =>
      workspace['isRestWithoutArchive'](...args),
    forgetStudiesRemovedByHand: (...args): Promise<void> =>
      workspace['forgetStudiesRemovedByHand'](...args),
    recheckConfirmedRemoval: (...args) =>
      workspace['recheckConfirmedRemoval'](...args),
    get savedReplays() {
      return workspace['savedReplays']
    },
    persistArchive: (...args): Promise<void> =>
      workspace['persistArchive'](...args),
    get studyChoices() {
      return workspace['studyChoices']
    },
    rereadLibraryAfterUnmovedRemoval: (...args): Promise<void> =>
      workspace['rereadLibraryAfterUnmovedRemoval'](...args),
    forgetRemovedStudy: (...args): Promise<void> =>
      workspace['forgetRemovedStudy'](...args),
    get profileSaves() {
      return workspace['profileSaves']
    },
    publishLearningSave: (...args): void =>
      workspace['publishLearningSave'](...args),
    invalidateHandRemovedNodeRecord: (...args): void =>
      workspace['invalidateHandRemovedNodeRecord'](...args),
    get closing() {
      return workspace['closing']
    },
    get disposed() {
      return workspace['disposed']
    },
    get lifetime() {
      return workspace['lifetime']
    },
    get historyRequest() {
      return workspace['historyRequest']
    },
    get recordingActive() {
      return workspace['recordingActive']
    },
    get replayDebuggers() {
      return workspace['replayDebuggers']
    },
    retireNodeHistorySelection: (...args): Promise<void> =>
      workspace['retireNodeHistorySelection'](...args),
    get opened() {
      return workspace['opened']
    },
    leaveEmptySummaryComposition: (...args): Promise<void> =>
      workspace['leaveEmptySummaryComposition'](...args),
    retireOpenNonBrowserReplay: (...args) =>
      workspace['retireOpenNonBrowserReplay'](...args),
    finishCompletedNonBrowserRemoval: (...args): Promise<void> =>
      workspace['finishCompletedNonBrowserRemoval'](...args),
    get nodeHistoryPositionWrites() {
      return workspace['nodeHistoryPositionWrites']
    },
    get nodeHistoryPlaybackController() {
      return workspace['nodeHistoryPlaybackController']
    },
    listNodeHistoryCatalog: (...args) =>
      workspace['listNodeHistoryCatalog'](...args),
    privateRoots: (...args) => workspace['privateRoots'](...args),
    clearLearningSummary: (...args): void =>
      workspace['clearLearningSummary'](...args),
    presentApplication: (...args): void =>
      workspace['presentApplication'](...args),
    message: (...args) => workspace['message'](...args),
    get summaryComposition() {
      return workspace['summaryComposition']
    },
    leaveRemovedNonBrowserReplay: (...args): Promise<void> =>
      workspace['leaveRemovedNonBrowserReplay'](...args),
    tryOpenNodeRemovalNeighbour: (...args) =>
      workspace['tryOpenNodeRemovalNeighbour'](...args),
    readSavedArchive: (...args) => workspace['readSavedArchive'](...args),
    showSavedStudy: (...args): Promise<void> =>
      workspace['showSavedStudy'](...args),
    get selection() {
      return workspace['selection']
    },
    showAfterRemoval: (...args): Promise<void> =>
      workspace['showAfterRemoval'](...args),
    showNoStudyAfterRemoval: (...args): Promise<void> =>
      workspace['showNoStudyAfterRemoval'](...args),
    get context() {
      return workspace['context']
    },
    get learningSave() {
      return workspace['learningSave']
    },
    get learningSaveOperation() {
      return workspace['learningSaveOperation']
    },
    get removedStudyIds() {
      return workspace['removedStudyIds']
    },
    get nodeHistoryStore() {
      return workspace['nodeHistoryStore']
    },
    renderSelection: (...args): Promise<void> =>
      workspace['renderSelection'](...args),
  }
}
