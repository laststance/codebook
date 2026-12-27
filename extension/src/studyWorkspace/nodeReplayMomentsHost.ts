import type { StudyWorkspace } from '../studyWorkspace'

import type { SavedStudyRemoval } from './savedStudyRemoval'

/**
 * What {@link NodeReplayMoments} reads and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has no setter: the part writes only the fields it owns. Built by {@link createNodeReplayMomentsHost}.
 */
export interface NodeReplayMomentsHost {
  readonly nodeHistoryEventPosition: StudyWorkspace['nodeHistoryEventPosition']
  readonly replayDebuggers: StudyWorkspace['replayDebuggers']
  readonly presentNodeHistoryDebuggerOrKeepOpen: StudyWorkspace['presentNodeHistoryDebuggerOrKeepOpen']
  readonly selectedNodeHistoryRequest: StudyWorkspace['selectedNodeHistoryRequest']
  readonly returnToCommittedNodeMoment: StudyWorkspace['returnToCommittedNodeMoment']
  readonly report: StudyWorkspace['report']
  readonly extensionNativeShown: StudyWorkspace['extensionNativeShown']
  readonly nodeSurfacesSequence: StudyWorkspace['nodeSurfacesSequence']
  readonly nodeSourceSlot: StudyWorkspace['nodeSourceSlot']
  readonly extensionStopEntryAt: StudyWorkspace['extensionStopEntryAt']
  readonly selectedNodeHistorySequence: StudyWorkspace['selectedNodeHistorySequence']
  readonly selectedNodeHistoryStepId: StudyWorkspace['selectedNodeHistoryStepId']
  readonly selectedExtensionReplay: StudyWorkspace['selectedExtensionReplay']
  readonly extensionFrames: StudyWorkspace['extensionFrames']
  readonly selectedNodeHistoryProfile: StudyWorkspace['selectedNodeHistoryProfile']
  readonly studyFilesKey: SavedStudyRemoval['studyFilesKey']
  readonly isSelectedNodeHistory: SavedStudyRemoval['isSelectedNodeHistory']
  readonly selectedNodeHistory: StudyWorkspace['selectedNodeHistory']
  readonly selectedNodeHistoryFigures: StudyWorkspace['selectedNodeHistoryFigures']
  readonly heldExplanation: StudyWorkspace['heldExplanation']
  readonly closing: StudyWorkspace['closing']
  readonly nodeHistoryStore: StudyWorkspace['nodeHistoryStore']
  readonly nodeHistoryStoreOf: StudyWorkspace['nodeHistoryStoreOf']
  readonly reportNodeHistoryPositionError: StudyWorkspace['reportNodeHistoryPositionError']
  readonly flushNodeHistoryPositionWrites: StudyWorkspace['flushNodeHistoryPositionWrites']
  readonly privateRoots: StudyWorkspace['privateRoots']
  readonly slotTimers: StudyWorkspace['slotTimers']
  readonly showNodeSourceSlot: StudyWorkspace['showNodeSourceSlot']
  readonly nodeSourceSlotRetirements: StudyWorkspace['nodeSourceSlotRetirements']
  readonly nodeSourceSlotCloses: StudyWorkspace['nodeSourceSlotCloses']
  readonly recordedSourceLanguage: StudyWorkspace['recordedSourceLanguage']
  readonly showTextDocumentNoted: StudyWorkspace['showTextDocumentNoted']
  readonly sourceChanges: StudyWorkspace['sourceChanges']
  readonly nodeSourceSlotHeld: StudyWorkspace['nodeSourceSlotHeld']
  readonly closeRetiredBrowserReplaySourceTabs: StudyWorkspace['closeRetiredBrowserReplaySourceTabs']
  readonly nodeSourceSlotShownRequest: StudyWorkspace['nodeSourceSlotShownRequest']
  readonly diagnostics: StudyWorkspace['diagnostics']
  readonly replayOpenDiagnosticIdentity: StudyWorkspace['replayOpenDiagnosticIdentity']
  readonly highlight: StudyWorkspace['highlight']
  readonly sourceIdentity: StudyWorkspace['sourceIdentity']
  readonly library: StudyWorkspace['library']
  readonly sourceGroup: StudyWorkspace['sourceGroup']
  readonly presentationMode: StudyWorkspace['presentationMode']
  readonly closeCapturedSourceTabs: StudyWorkspace['closeCapturedSourceTabs']
}

/**
 * Gives {@link NodeReplayMoments} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly nodeReplayMoments = new NodeReplayMoments(createNodeReplayMomentsHost(this))
 */
export function createNodeReplayMomentsHost(
  workspace: StudyWorkspace,
): NodeReplayMomentsHost {
  return {
    nodeHistoryEventPosition: (...args) =>
      workspace['nodeHistoryEventPosition'](...args),
    get replayDebuggers() {
      return workspace['replayDebuggers']
    },
    presentNodeHistoryDebuggerOrKeepOpen: (...args) =>
      workspace['presentNodeHistoryDebuggerOrKeepOpen'](...args),
    get selectedNodeHistoryRequest() {
      return workspace['selectedNodeHistoryRequest']
    },
    returnToCommittedNodeMoment: (...args) =>
      workspace['returnToCommittedNodeMoment'](...args),
    report: (...args): void => workspace['report'](...args),
    get extensionNativeShown() {
      return workspace['extensionNativeShown']
    },
    get nodeSurfacesSequence() {
      return workspace['nodeSurfacesSequence']
    },
    get nodeSourceSlot() {
      return workspace['nodeSourceSlot']
    },
    extensionStopEntryAt: (...args) =>
      workspace['extensionStopEntryAt'](...args),
    get selectedNodeHistorySequence() {
      return workspace['selectedNodeHistorySequence']
    },
    get selectedNodeHistoryStepId() {
      return workspace['selectedNodeHistoryStepId']
    },
    get selectedExtensionReplay() {
      return workspace['selectedExtensionReplay']
    },
    get extensionFrames() {
      return workspace['extensionFrames']
    },
    selectedNodeHistoryProfile: (...args) =>
      workspace['selectedNodeHistoryProfile'](...args),
    studyFilesKey: (...args) =>
      workspace['savedStudyRemoval'].studyFilesKey(...args),
    isSelectedNodeHistory: (...args) =>
      workspace['savedStudyRemoval'].isSelectedNodeHistory(...args),
    get selectedNodeHistory() {
      return workspace['selectedNodeHistory']
    },
    get selectedNodeHistoryFigures() {
      return workspace['selectedNodeHistoryFigures']
    },
    get heldExplanation() {
      return workspace['heldExplanation']
    },
    get closing() {
      return workspace['closing']
    },
    get nodeHistoryStore() {
      return workspace['nodeHistoryStore']
    },
    nodeHistoryStoreOf: (...args) => workspace['nodeHistoryStoreOf'](...args),
    reportNodeHistoryPositionError: (...args): void =>
      workspace['reportNodeHistoryPositionError'](...args),
    flushNodeHistoryPositionWrites: (...args): Promise<void> =>
      workspace['flushNodeHistoryPositionWrites'](...args),
    privateRoots: (...args) => workspace['privateRoots'](...args),
    get slotTimers() {
      return workspace['slotTimers']
    },
    showNodeSourceSlot: (...args) => workspace['showNodeSourceSlot'](...args),
    get nodeSourceSlotRetirements() {
      return workspace['nodeSourceSlotRetirements']
    },
    get nodeSourceSlotCloses() {
      return workspace['nodeSourceSlotCloses']
    },
    recordedSourceLanguage: (...args) =>
      workspace['recordedSourceLanguage'](...args),
    showTextDocumentNoted: (...args) =>
      workspace['showTextDocumentNoted'](...args),
    get sourceChanges() {
      return workspace['sourceChanges']
    },
    get nodeSourceSlotHeld() {
      return workspace['nodeSourceSlotHeld']
    },
    closeRetiredBrowserReplaySourceTabs: (...args): Promise<void> =>
      workspace['closeRetiredBrowserReplaySourceTabs'](...args),
    get nodeSourceSlotShownRequest() {
      return workspace['nodeSourceSlotShownRequest']
    },
    get diagnostics() {
      return workspace['diagnostics']
    },
    replayOpenDiagnosticIdentity: (...args) =>
      workspace['replayOpenDiagnosticIdentity'](...args),
    get highlight() {
      return workspace['highlight']
    },
    get sourceIdentity() {
      return workspace['sourceIdentity']
    },
    get library() {
      return workspace['library']
    },
    get sourceGroup() {
      return workspace['sourceGroup']
    },
    get presentationMode() {
      return workspace['presentationMode']
    },
    closeCapturedSourceTabs: (...args): Promise<void> =>
      workspace['closeCapturedSourceTabs'](...args),
  }
}
