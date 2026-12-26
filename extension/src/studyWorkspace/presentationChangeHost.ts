import type { StudyWorkspace } from '../studyWorkspace'

import type { MaximizedRead } from './maximizedRead'
import type { PreparationKeyboard } from './preparationKeyboard'

/**
 * What {@link PresentationChange} reads, writes and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live {@link StudyWorkspace} member at call time, so a test that replaces a workspace member is seen by the part. Built by {@link createPresentationChangeHost}.
 */
export interface PresentationChangeHost {
  readonly lifetime: StudyWorkspace['lifetime']
  readonly knowsKeyboardPlaceAtAdmission: MaximizedRead['knowsKeyboardPlaceAtAdmission']
  readonly focusBorrowCount: PreparationKeyboard['focusBorrowCount']
  readonly learnerWorkedInEditorAtMs: StudyWorkspace['learnerWorkedInEditorAtMs']
  readonly keyboardHolderAtChange: PreparationKeyboard['keyboardHolderAtChange']
  presentationMode: StudyWorkspace['presentationMode']
  readonly opened: StudyWorkspace['opened']
  presentationMovedFocus: StudyWorkspace['presentationMovedFocus']
  presentationYieldedToLearner: StudyWorkspace['presentationYieldedToLearner']
  readonly savePresentationPreference: StudyWorkspace['savePresentationPreference']
  readonly presentationId: StudyWorkspace['presentationId']
  presentationConfirmed: StudyWorkspace['presentationConfirmed']
  presentationReason: StudyWorkspace['presentationReason']
  readonly publish: StudyWorkspace['publish']
  armedSourceShowEcho: StudyWorkspace['armedSourceShowEcho']
  presentationEditorScope: StudyWorkspace['presentationEditorScope']
  presentationPoseRequest: StudyWorkspace['presentationPoseRequest']
  presentationPose: StudyWorkspace['presentationPose']
  presentationPoseRestored: StudyWorkspace['presentationPoseRestored']
  readonly presentationTransition: StudyWorkspace['presentationTransition']
  readonly assertLifetime: StudyWorkspace['assertLifetime']
  readonly assertPresentationAdmission: StudyWorkspace['assertPresentationAdmission']
  readonly retainPresentationPlacement: StudyWorkspace['retainPresentationPlacement']
  readonly initialize: StudyWorkspace['initialize']
  untoldPreparationKeyboard: StudyWorkspace['untoldPreparationKeyboard']
  readonly assertPreviewsKept: StudyWorkspace['assertPreviewsKept']
  readonly open: StudyWorkspace['open']
  readonly liveComposition: StudyWorkspace['liveComposition']
  readonly summaryComposition: StudyWorkspace['summaryComposition']
  readonly usesPreparedApplicationLayout: StudyWorkspace['usesPreparedApplicationLayout']
  readonly recordingActive: StudyWorkspace['recordingActive']
  readonly settleOwnedPlayback: StudyWorkspace['settleOwnedPlayback']
  readonly confirmEnteredComposition: StudyWorkspace['confirmEnteredComposition']
  readonly tellUntoldSelectionKeyboard: StudyWorkspace['tellUntoldSelectionKeyboard']
  readonly presentationState: StudyWorkspace['presentationState']
  lastRendered: StudyWorkspace['lastRendered']
  lastPublished: StudyWorkspace['lastPublished']
  readonly revision: StudyWorkspace['revision']
  readonly presentationControlRevision: StudyWorkspace['presentationControlRevision']
  readonly sourceReady: StudyWorkspace['sourceReady']
  readonly message: StudyWorkspace['message']
  readonly refreshing: StudyWorkspace['refreshing']
  readonly rendering: StudyWorkspace['rendering']
  readonly captureReadingPose: StudyWorkspace['captureReadingPose']
  readonly sourceUri: StudyWorkspace['sourceUri']
  readonly studyPanePositions: StudyWorkspace['studyPanePositions']
  readonly playback: StudyWorkspace['playback']
  readonly openArrangedPresentation: StudyWorkspace['openArrangedPresentation']
  readonly app: StudyWorkspace['app']
  readonly contextPanel: StudyWorkspace['contextPanel']
  readonly beginPlacing: StudyWorkspace['beginPlacing']
  readonly placePresentation: StudyWorkspace['placePresentation']
  readonly leaseId: StudyWorkspace['leaseId']
  readonly replayViewport: StudyWorkspace['replayViewport']
  readonly viewport: StudyWorkspace['viewport']
  readonly selection: StudyWorkspace['selection']
  replayNeedsReveal: StudyWorkspace['replayNeedsReveal']
  readonly presentApplication: StudyWorkspace['presentApplication']
  readonly keepsKeyboardAfterAgentSelection: PreparationKeyboard['keepsKeyboardAfterAgentSelection']
  readonly layoutReceipt: StudyWorkspace['layoutReceipt']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly restoreReadingPose: StudyWorkspace['restoreReadingPose']
  requestedPresentation: StudyWorkspace['requestedPresentation']
  readonly sameEditorGroups: StudyWorkspace['sameEditorGroups']
  readonly sameStudyPanePositions: StudyWorkspace['sameStudyPanePositions']
  readonly errors: StudyWorkspace['errors']
  readonly tellKeyboardLeftOnSource: PreparationKeyboard['tellKeyboardLeftOnSource']
  readonly noteSourceKeyboardPlacement: StudyWorkspace['noteSourceKeyboardPlacement']
  readonly closing: StudyWorkspace['closing']
  readonly tellKeyboardPlaceAfterFailedSelection: PreparationKeyboard['tellKeyboardPlaceAfterFailedSelection']
  readonly returnBorrowedKeyboardAfterRefusal: PreparationKeyboard['returnBorrowedKeyboardAfterRefusal']
}

/**
 * Gives {@link PresentationChange} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read, write and call the workspace's members by name.
 * @example
 * private readonly presentationChangeHost = createPresentationChangeHost(this)
 */
export function createPresentationChangeHost(
  workspace: StudyWorkspace,
): PresentationChangeHost {
  return {
    get lifetime() {
      return workspace['lifetime']
    },
    knowsKeyboardPlaceAtAdmission: (...args) =>
      workspace['maximizedRead'].knowsKeyboardPlaceAtAdmission(...args),
    focusBorrowCount: (...args) =>
      workspace['preparationKeyboard'].focusBorrowCount(...args),
    get learnerWorkedInEditorAtMs() {
      return workspace['learnerWorkedInEditorAtMs']
    },
    keyboardHolderAtChange: (...args) =>
      workspace['preparationKeyboard'].keyboardHolderAtChange(...args),
    get presentationMode() {
      return workspace['presentationMode']
    },
    set presentationMode(value) {
      workspace['presentationMode'] = value
    },
    get opened() {
      return workspace['opened']
    },
    get presentationMovedFocus() {
      return workspace['presentationMovedFocus']
    },
    set presentationMovedFocus(value) {
      workspace['presentationMovedFocus'] = value
    },
    get presentationYieldedToLearner() {
      return workspace['presentationYieldedToLearner']
    },
    set presentationYieldedToLearner(value) {
      workspace['presentationYieldedToLearner'] = value
    },
    savePresentationPreference: (...args): Promise<void> =>
      workspace['savePresentationPreference'](...args),
    get presentationId() {
      return workspace['presentationId']
    },
    get presentationConfirmed() {
      return workspace['presentationConfirmed']
    },
    set presentationConfirmed(value) {
      workspace['presentationConfirmed'] = value
    },
    get presentationReason() {
      return workspace['presentationReason']
    },
    set presentationReason(value) {
      workspace['presentationReason'] = value
    },
    publish: (...args): void => workspace['publish'](...args),
    get armedSourceShowEcho() {
      return workspace['armedSourceShowEcho']
    },
    set armedSourceShowEcho(value) {
      workspace['armedSourceShowEcho'] = value
    },
    get presentationEditorScope() {
      return workspace['presentationEditorScope']
    },
    set presentationEditorScope(value) {
      workspace['presentationEditorScope'] = value
    },
    get presentationPoseRequest() {
      return workspace['presentationPoseRequest']
    },
    set presentationPoseRequest(value) {
      workspace['presentationPoseRequest'] = value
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
    get presentationTransition() {
      return workspace['presentationTransition']
    },
    assertLifetime: (...args): void => workspace['assertLifetime'](...args),
    assertPresentationAdmission: (...args) =>
      workspace['assertPresentationAdmission'](...args),
    retainPresentationPlacement: (...args) =>
      workspace['retainPresentationPlacement'](...args),
    initialize: (...args): Promise<void> => workspace['initialize'](...args),
    get untoldPreparationKeyboard() {
      return workspace['untoldPreparationKeyboard']
    },
    set untoldPreparationKeyboard(value) {
      workspace['untoldPreparationKeyboard'] = value
    },
    assertPreviewsKept: (...args): Promise<void> =>
      workspace['assertPreviewsKept'](...args),
    open: (...args): Promise<void> => workspace['open'](...args),
    get liveComposition() {
      return workspace['liveComposition']
    },
    get summaryComposition() {
      return workspace['summaryComposition']
    },
    usesPreparedApplicationLayout: (...args) =>
      workspace['usesPreparedApplicationLayout'](...args),
    get recordingActive() {
      return workspace['recordingActive']
    },
    settleOwnedPlayback: (...args): Promise<void> =>
      workspace['settleOwnedPlayback'](...args),
    confirmEnteredComposition: (...args) =>
      workspace['confirmEnteredComposition'](...args),
    tellUntoldSelectionKeyboard: (...args): void =>
      workspace['tellUntoldSelectionKeyboard'](...args),
    presentationState: (...args) => workspace['presentationState'](...args),
    get lastRendered() {
      return workspace['lastRendered']
    },
    set lastRendered(value) {
      workspace['lastRendered'] = value
    },
    get lastPublished() {
      return workspace['lastPublished']
    },
    set lastPublished(value) {
      workspace['lastPublished'] = value
    },
    get revision() {
      return workspace['revision']
    },
    get presentationControlRevision() {
      return workspace['presentationControlRevision']
    },
    sourceReady: (...args) => workspace['sourceReady'](...args),
    message: (...args) => workspace['message'](...args),
    get refreshing() {
      return workspace['refreshing']
    },
    get rendering() {
      return workspace['rendering']
    },
    captureReadingPose: (...args): Promise<void> =>
      workspace['captureReadingPose'](...args),
    get sourceUri() {
      return workspace['sourceUri']
    },
    studyPanePositions: (...args) => workspace['studyPanePositions'](...args),
    get playback() {
      return workspace['playback']
    },
    openArrangedPresentation: (...args) =>
      workspace['openArrangedPresentation'](...args),
    get app() {
      return workspace['app']
    },
    get contextPanel() {
      return workspace['contextPanel']
    },
    beginPlacing: (...args) => workspace['beginPlacing'](...args),
    placePresentation: (...args) => workspace['placePresentation'](...args),
    get leaseId() {
      return workspace['leaseId']
    },
    get replayViewport() {
      return workspace['replayViewport']
    },
    get viewport() {
      return workspace['viewport']
    },
    get selection() {
      return workspace['selection']
    },
    get replayNeedsReveal() {
      return workspace['replayNeedsReveal']
    },
    set replayNeedsReveal(value) {
      workspace['replayNeedsReveal'] = value
    },
    presentApplication: (...args): void =>
      workspace['presentApplication'](...args),
    keepsKeyboardAfterAgentSelection: (...args) =>
      workspace['preparationKeyboard'].keepsKeyboardAfterAgentSelection(
        ...args,
      ),
    get layoutReceipt() {
      return workspace['layoutReceipt']
    },
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    restoreReadingPose: (...args): Promise<void> =>
      workspace['restoreReadingPose'](...args),
    get requestedPresentation() {
      return workspace['requestedPresentation']
    },
    set requestedPresentation(value) {
      workspace['requestedPresentation'] = value
    },
    sameEditorGroups: (...args) => workspace['sameEditorGroups'](...args),
    sameStudyPanePositions: (...args) =>
      workspace['sameStudyPanePositions'](...args),
    get errors() {
      return workspace['errors']
    },
    tellKeyboardLeftOnSource: (...args): void =>
      workspace['preparationKeyboard'].tellKeyboardLeftOnSource(...args),
    noteSourceKeyboardPlacement: (...args): void =>
      workspace['noteSourceKeyboardPlacement'](...args),
    get closing() {
      return workspace['closing']
    },
    tellKeyboardPlaceAfterFailedSelection: (...args): void =>
      workspace['preparationKeyboard'].tellKeyboardPlaceAfterFailedSelection(
        ...args,
      ),
    returnBorrowedKeyboardAfterRefusal: (...args): Promise<void> =>
      workspace['preparationKeyboard'].returnBorrowedKeyboardAfterRefusal(
        ...args,
      ),
  }
}
