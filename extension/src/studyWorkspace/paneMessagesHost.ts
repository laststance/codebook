import type { StudyWorkspace } from '../studyWorkspace'

import type { ChosenReplayStep } from './chosenReplayStep'
import type { ReplayOpening } from './replayOpening'
import type { SavedStudyRemoval } from './savedStudyRemoval'

/**
 * What {@link PaneMessages} reads, writes and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live {@link StudyWorkspace} member at call time, so a test that replaces a workspace member is seen by the part. Built by {@link createPaneMessagesHost}.
 */
export interface PaneMessagesHost {
  readonly initialize: StudyWorkspace['initialize']
  readonly openAwaitedReplay: StudyWorkspace['openAwaitedReplay']
  readonly moments: StudyWorkspace['moments']
  readonly summaryComposition: StudyWorkspace['summaryComposition']
  readonly summaryView: StudyWorkspace['summaryView']
  readonly contextPanel: StudyWorkspace['contextPanel']
  readonly opened: StudyWorkspace['opened']
  readonly closing: StudyWorkspace['closing']
  readonly diagnostics: StudyWorkspace['diagnostics']
  summaryHeldFocus: StudyWorkspace['summaryHeldFocus']
  studyPaneReportsKeyboard: StudyWorkspace['studyPaneReportsKeyboard']
  readonly noteMomentsKeyboard: StudyWorkspace['noteMomentsKeyboard']
  readonly replayPanelHeight: StudyWorkspace['replayPanelHeight']
  readonly chosenReplayStep: ChosenReplayStep
  readonly savedReplays: StudyWorkspace['savedReplays']
  lastPublished: StudyWorkspace['lastPublished']
  readonly publish: StudyWorkspace['publish']
  readonly presentationTransition: StudyWorkspace['presentationTransition']
  presentationPose: StudyWorkspace['presentationPose']
  presentationPoseRestored: StudyWorkspace['presentationPoseRestored']
  readonly presentationPoseRequest: StudyWorkspace['presentationPoseRequest']
  readonly message: StudyWorkspace['message']
  readonly revision: StudyWorkspace['revision']
  readonly yieldFocusToLearner: StudyWorkspace['yieldFocusToLearner']
  readonly recordingActive: StudyWorkspace['recordingActive']
  readonly playback: StudyWorkspace['playback']
  lastRendered: StudyWorkspace['lastRendered']
  readonly changePresentation: StudyWorkspace['changePresentation']
  readonly report: StudyWorkspace['report']
  readonly studyRemovalAvailability: StudyWorkspace['studyRemovalAvailability']
  readonly assertPresentationIdle: StudyWorkspace['assertPresentationIdle']
  readonly receiveStepUnderstanding: StudyWorkspace['receiveStepUnderstanding']
  readonly stepUnderstanding: StudyWorkspace['stepUnderstanding']
  readonly giveColumnToMovedReplay: StudyWorkspace['giveColumnToMovedReplay']
  readonly select: StudyWorkspace['select']
  readonly understand: StudyWorkspace['understand']
  readonly copyStudyFiles: SavedStudyRemoval['copyStudyFiles']
  readonly dismissStudyRemoval: SavedStudyRemoval['dismissStudyRemoval']
  readonly openChosenStudy: StudyWorkspace['openChosenStudy']
  readonly errors: StudyWorkspace['errors']
  readonly action: StudyWorkspace['action']
  readonly removeSavedStudy: SavedStudyRemoval['removeSavedStudy']
  selection: StudyWorkspace['selection']
  readonly recordings: StudyWorkspace['recordings']
  readonly openChosenRecording: ReplayOpening['openChosenRecording']
  readonly browserReplayShown: StudyWorkspace['browserReplayShown']
  readonly leavePlayback: StudyWorkspace['leavePlayback']
  readonly endReplayViews: StudyWorkspace['endReplayViews']
  readerSelectionRevision: StudyWorkspace['readerSelectionRevision']
  readonly open: StudyWorkspace['open']
  readonly renderSelection: StudyWorkspace['renderSelection']
  readonly saveSelection: StudyWorkspace['saveSelection']
  readonly replayControlAccepted: StudyWorkspace['replayControlAccepted']
  readonly openNodeHistoryFromHost: StudyWorkspace['openNodeHistoryFromHost']
  readonly requestNodeHistoryEvent: StudyWorkspace['requestNodeHistoryEvent']
  readonly replayForMove: StudyWorkspace['replayForMove']
  readonly selectedNodeHistory: StudyWorkspace['selectedNodeHistory']
  readonly replayRefusal: StudyWorkspace['replayRefusal']
  readonly selectedNodeHistoryProfile: StudyWorkspace['selectedNodeHistoryProfile']
  readonly nodeHistoryStoreOf: StudyWorkspace['nodeHistoryStoreOf']
  selectedNodeHistoryLearningDecision: StudyWorkspace['selectedNodeHistoryLearningDecision']
  readonly service: StudyWorkspace['service']
  selectedNodeHistoryPage: StudyWorkspace['selectedNodeHistoryPage']
  readonly requestedNodeHistorySequence: StudyWorkspace['requestedNodeHistorySequence']
  readonly selectedNodeHistorySequence: StudyWorkspace['selectedNodeHistorySequence']
  readonly selectedExtensionReplay: StudyWorkspace['selectedExtensionReplay']
  readonly replayKind: StudyWorkspace['replayKind']
  readonly extensionStopEntryAt: StudyWorkspace['extensionStopEntryAt']
  readonly nodeHistoryPlaybackController: StudyWorkspace['nodeHistoryPlaybackController']
  readonly republishAfterNodeHistorySeek: StudyWorkspace['republishAfterNodeHistorySeek']
}

/**
 * Gives {@link PaneMessages} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read, write and call the workspace's members by name.
 * @example
 * private readonly paneMessages = new PaneMessages(createPaneMessagesHost(this))
 */
export function createPaneMessagesHost(
  workspace: StudyWorkspace,
): PaneMessagesHost {
  return {
    initialize: (...args): Promise<void> => workspace['initialize'](...args),
    openAwaitedReplay: (...args): boolean =>
      workspace.openAwaitedReplay(...args),
    get moments() {
      return workspace['moments']
    },
    get summaryComposition() {
      return workspace['summaryComposition']
    },
    get summaryView() {
      return workspace['summaryView']
    },
    get contextPanel() {
      return workspace['contextPanel']
    },
    get opened() {
      return workspace['opened']
    },
    get closing() {
      return workspace['closing']
    },
    get diagnostics() {
      return workspace['diagnostics']
    },
    get summaryHeldFocus() {
      return workspace['summaryHeldFocus']
    },
    set summaryHeldFocus(value) {
      workspace['summaryHeldFocus'] = value
    },
    get studyPaneReportsKeyboard() {
      return workspace['studyPaneReportsKeyboard']
    },
    set studyPaneReportsKeyboard(value) {
      workspace['studyPaneReportsKeyboard'] = value
    },
    noteMomentsKeyboard: (...args): void =>
      workspace['noteMomentsKeyboard'](...args),
    get replayPanelHeight() {
      return workspace['replayPanelHeight']
    },
    get chosenReplayStep() {
      return workspace['chosenReplayStep']
    },
    get savedReplays() {
      return workspace['savedReplays']
    },
    get lastPublished() {
      return workspace['lastPublished']
    },
    set lastPublished(value) {
      workspace['lastPublished'] = value
    },
    publish: (...args): void => workspace['publish'](...args),
    get presentationTransition() {
      return workspace['presentationTransition']
    },
    get presentationPose() {
      return workspace['presentationPose']
    },
    set presentationPose(value) {
      workspace['presentationPose'] = value
    },
    get presentationPoseRestored() {
      return workspace['presentationPoseRestored']
    },
    set presentationPoseRestored(value) {
      workspace['presentationPoseRestored'] = value
    },
    get presentationPoseRequest() {
      return workspace['presentationPoseRequest']
    },
    message: (...args) => workspace['message'](...args),
    get revision() {
      return workspace['revision']
    },
    yieldFocusToLearner: (...args): void =>
      workspace['yieldFocusToLearner'](...args),
    get recordingActive() {
      return workspace['recordingActive']
    },
    get playback() {
      return workspace['playback']
    },
    get lastRendered() {
      return workspace['lastRendered']
    },
    set lastRendered(value) {
      workspace['lastRendered'] = value
    },
    changePresentation: (...args) => workspace['changePresentation'](...args),
    report: (...args): void => workspace['report'](...args),
    studyRemovalAvailability: (...args) =>
      workspace['studyRemovalAvailability'](...args),
    assertPresentationIdle: (...args): void =>
      workspace['assertPresentationIdle'](...args),
    receiveStepUnderstanding: (...args): Promise<void> =>
      workspace['receiveStepUnderstanding'](...args),
    get stepUnderstanding() {
      return workspace['stepUnderstanding']
    },
    giveColumnToMovedReplay: (...args): Promise<void> =>
      workspace['giveColumnToMovedReplay'](...args),
    select: (...args): Promise<void> => workspace['select'](...args),
    understand: (...args): Promise<void> => workspace['understand'](...args),
    copyStudyFiles: (...args): Promise<void> =>
      workspace['savedStudyRemoval'].copyStudyFiles(...args),
    dismissStudyRemoval: (...args) =>
      workspace['savedStudyRemoval'].dismissStudyRemoval(...args),
    openChosenStudy: (...args): Promise<void> =>
      workspace['openChosenStudy'](...args),
    get errors() {
      return workspace['errors']
    },
    action: (...args): Promise<void> => workspace['action'](...args),
    removeSavedStudy: (...args): Promise<void> =>
      workspace['savedStudyRemoval'].removeSavedStudy(...args),
    get selection() {
      return workspace['selection']
    },
    set selection(value) {
      workspace['selection'] = value
    },
    get recordings() {
      return workspace['recordings']
    },
    openChosenRecording: (...args): Promise<void> =>
      workspace['replayOpening'].openChosenRecording(...args),
    browserReplayShown: (...args) => workspace['browserReplayShown'](...args),
    leavePlayback: (...args): void => workspace['leavePlayback'](...args),
    endReplayViews: (...args): Promise<void> =>
      workspace['endReplayViews'](...args),
    get readerSelectionRevision() {
      return workspace['readerSelectionRevision']
    },
    set readerSelectionRevision(value) {
      workspace['readerSelectionRevision'] = value
    },
    open: (...args): Promise<void> => workspace['open'](...args),
    renderSelection: (...args): Promise<void> =>
      workspace['renderSelection'](...args),
    saveSelection: (...args): Promise<void> =>
      workspace['saveSelection'](...args),
    replayControlAccepted: (...args): void =>
      workspace['replayControlAccepted'](...args),
    openNodeHistoryFromHost: (...args): Promise<void> =>
      workspace['openNodeHistoryFromHost'](...args),
    requestNodeHistoryEvent: (...args): Promise<void> =>
      workspace['requestNodeHistoryEvent'](...args),
    replayForMove: (...args) => workspace['replayForMove'](...args),
    get selectedNodeHistory() {
      return workspace['selectedNodeHistory']
    },
    replayRefusal: (...args) => workspace['replayRefusal'](...args),
    selectedNodeHistoryProfile: (...args) =>
      workspace['selectedNodeHistoryProfile'](...args),
    nodeHistoryStoreOf: (...args) => workspace['nodeHistoryStoreOf'](...args),
    get selectedNodeHistoryLearningDecision() {
      return workspace['selectedNodeHistoryLearningDecision']
    },
    set selectedNodeHistoryLearningDecision(value) {
      workspace['selectedNodeHistoryLearningDecision'] = value
    },
    get service() {
      return workspace['service']
    },
    get selectedNodeHistoryPage() {
      return workspace['selectedNodeHistoryPage']
    },
    set selectedNodeHistoryPage(value) {
      workspace['selectedNodeHistoryPage'] = value
    },
    get requestedNodeHistorySequence() {
      return workspace['requestedNodeHistorySequence']
    },
    get selectedNodeHistorySequence() {
      return workspace['selectedNodeHistorySequence']
    },
    get selectedExtensionReplay() {
      return workspace['selectedExtensionReplay']
    },
    replayKind: (...args) => workspace['replayKind'](...args),
    extensionStopEntryAt: (...args) =>
      workspace['extensionStopEntryAt'](...args),
    get nodeHistoryPlaybackController() {
      return workspace['nodeHistoryPlaybackController']
    },
    republishAfterNodeHistorySeek: (...args): void =>
      workspace['republishAfterNodeHistorySeek'](...args),
  }
}
