import type { StudyWorkspace } from '../studyWorkspace'

import type { PauseKeyboard } from './pauseKeyboard'

/**
 * What {@link SourceRender} reads, writes and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live {@link StudyWorkspace} member at call time, so a test that replaces a workspace member is seen by the part. Built by {@link createSourceRenderHost}.
 */
export interface SourceRenderHost {
  readonly assertLifetime: StudyWorkspace['assertLifetime']
  readonly lifetime: StudyWorkspace['lifetime']
  pendingSourceDisplay: StudyWorkspace['pendingSourceDisplay']
  readonly isRenderSuperseded: StudyWorkspace['isRenderSuperseded']
  readonly closing: StudyWorkspace['closing']
  readonly message: StudyWorkspace['message']
  readonly selectedStudy: StudyWorkspace['selectedStudy']
  readonly library: StudyWorkspace['library']
  readonly documents: StudyWorkspace['documents']
  readonly recordingActive: StudyWorkspace['recordingActive']
  readonly liveComposition: StudyWorkspace['liveComposition']
  readonly sourceView: StudyWorkspace['sourceView']
  readonly historicalInputGuard: StudyWorkspace['historicalInputGuard']
  readonly sourceViewUri: StudyWorkspace['sourceViewUri']
  readonly assertRecordedSourceInput: StudyWorkspace['assertRecordedSourceInput']
  readonly admitsRecordedSourceReturn: StudyWorkspace['admitsRecordedSourceReturn']
  readonly isPinnedSourceView: StudyWorkspace['isPinnedSourceView']
  readonly withLayout: StudyWorkspace['withLayout']
  readonly readMainEditorGrid: StudyWorkspace['readMainEditorGrid']
  layoutReceipt: StudyWorkspace['layoutReceipt']
  readonly sameEditorGroups: StudyWorkspace['sameEditorGroups']
  readonly sameStudyPanePositions: StudyWorkspace['sameStudyPanePositions']
  sourceUri: StudyWorkspace['sourceUri']
  readonly editorGroupIdentities: StudyWorkspace['editorGroupIdentities']
  sourceGroup: StudyWorkspace['sourceGroup']
  readonly presentationMode: StudyWorkspace['presentationMode']
  readonly studyLayoutBeforeReveal: StudyWorkspace['studyLayoutBeforeReveal']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly revision: StudyWorkspace['revision']
  readonly replacesEditorFocusedByPause: PauseKeyboard['replacesEditorFocusedByPause']
  readonly identifiedEditorGroups: StudyWorkspace['identifiedEditorGroups']
  readonly showTextDocumentNoted: StudyWorkspace['showTextDocumentNoted']
  readonly noteGroupCreatedForSource: StudyWorkspace['noteGroupCreatedForSource']
  readonly hasLiveRun: PauseKeyboard['hasLiveRun']
  readonly frameCameWithStop: StudyWorkspace['frameCameWithStop']
  readonly learnerWorksInActiveEditor: PauseKeyboard['learnerWorksInActiveEditor']
  readonly isLearnersFileInFrontAt: PauseKeyboard['isLearnersFileInFrontAt']
  readonly updateSourceViewBytes: StudyWorkspace['updateSourceViewBytes']
  readonly sourceIdentity: StudyWorkspace['sourceIdentity']
  readonly sourceIdentityDecoration: StudyWorkspace['sourceIdentityDecoration']
  readonly settleKeyboardAtPause: StudyWorkspace['settleKeyboardAtPause']
  readonly giveLayoutOfBeforeRevealBack: StudyWorkspace['giveLayoutOfBeforeRevealBack']
  readonly adoptSourceView: StudyWorkspace['adoptSourceView']
  readonly retireMovedSourceCopies: StudyWorkspace['retireMovedSourceCopies']
  readonly highlight: StudyWorkspace['highlight']
  readonly ownsCapturedSourceTab: StudyWorkspace['ownsCapturedSourceTab']
  readonly shownTextTabAddresses: StudyWorkspace['shownTextTabAddresses']
  readonly presentApplication: StudyWorkspace['presentApplication']
  sourceRevision: StudyWorkspace['sourceRevision']
  loading: StudyWorkspace['loading']
  failedSelectionKey: StudyWorkspace['failedSelectionKey']
  readonly errors: StudyWorkspace['errors']
  readonly publish: StudyWorkspace['publish']
}

/**
 * Gives {@link SourceRender} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read, write and call the workspace's members by name.
 * @example
 * private readonly sourceRenderHost = createSourceRenderHost(this)
 */
export function createSourceRenderHost(
  workspace: StudyWorkspace,
): SourceRenderHost {
  return {
    assertLifetime: (...args): void => workspace['assertLifetime'](...args),
    get lifetime() {
      return workspace['lifetime']
    },
    get pendingSourceDisplay() {
      return workspace['pendingSourceDisplay']
    },
    set pendingSourceDisplay(value) {
      workspace['pendingSourceDisplay'] = value
    },
    isRenderSuperseded: (...args) => workspace['isRenderSuperseded'](...args),
    get closing() {
      return workspace['closing']
    },
    message: (...args) => workspace['message'](...args),
    selectedStudy: (...args) => workspace['selectedStudy'](...args),
    get library() {
      return workspace['library']
    },
    get documents() {
      return workspace['documents']
    },
    get recordingActive() {
      return workspace['recordingActive']
    },
    get liveComposition() {
      return workspace['liveComposition']
    },
    get sourceView() {
      return workspace['sourceView']
    },
    historicalInputGuard: (...args) =>
      workspace['historicalInputGuard'](...args),
    sourceViewUri: (...args) => workspace['sourceViewUri'](...args),
    assertRecordedSourceInput: (...args): void =>
      workspace['assertRecordedSourceInput'](...args),
    admitsRecordedSourceReturn: (...args) =>
      workspace['admitsRecordedSourceReturn'](...args),
    isPinnedSourceView: (...args) => workspace['isPinnedSourceView'](...args),
    withLayout: (...args) => workspace['withLayout'](...args),
    readMainEditorGrid: (...args) => workspace['readMainEditorGrid'](...args),
    get layoutReceipt() {
      return workspace['layoutReceipt']
    },
    set layoutReceipt(value) {
      workspace['layoutReceipt'] = value
    },
    sameEditorGroups: (...args) => workspace['sameEditorGroups'](...args),
    sameStudyPanePositions: (...args) =>
      workspace['sameStudyPanePositions'](...args),
    get sourceUri() {
      return workspace['sourceUri']
    },
    set sourceUri(value) {
      workspace['sourceUri'] = value
    },
    get editorGroupIdentities() {
      return workspace['editorGroupIdentities']
    },
    get sourceGroup() {
      return workspace['sourceGroup']
    },
    set sourceGroup(value) {
      workspace['sourceGroup'] = value
    },
    get presentationMode() {
      return workspace['presentationMode']
    },
    studyLayoutBeforeReveal: (...args) =>
      workspace['studyLayoutBeforeReveal'](...args),
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    get revision() {
      return workspace['revision']
    },
    replacesEditorFocusedByPause: (...args) =>
      workspace['pauseKeyboard'].replacesEditorFocusedByPause(...args),
    identifiedEditorGroups: (...args) =>
      workspace['identifiedEditorGroups'](...args),
    showTextDocumentNoted: (...args) =>
      workspace['showTextDocumentNoted'](...args),
    noteGroupCreatedForSource: (...args): void =>
      workspace['noteGroupCreatedForSource'](...args),
    hasLiveRun: (...args) => workspace['pauseKeyboard'].hasLiveRun(...args),
    get frameCameWithStop() {
      return workspace['frameCameWithStop']
    },
    learnerWorksInActiveEditor: (...args) =>
      workspace['pauseKeyboard'].learnerWorksInActiveEditor(...args),
    isLearnersFileInFrontAt: (...args) =>
      workspace['pauseKeyboard'].isLearnersFileInFrontAt(...args),
    updateSourceViewBytes: (...args): Promise<void> =>
      workspace['updateSourceViewBytes'](...args),
    get sourceIdentity() {
      return workspace['sourceIdentity']
    },
    sourceIdentityDecoration: (...args) =>
      workspace['sourceIdentityDecoration'](...args),
    settleKeyboardAtPause: (...args): Promise<void> =>
      workspace['settleKeyboardAtPause'](...args),
    giveLayoutOfBeforeRevealBack: (...args): Promise<void> =>
      workspace['giveLayoutOfBeforeRevealBack'](...args),
    adoptSourceView: (...args): void => workspace['adoptSourceView'](...args),
    retireMovedSourceCopies: (...args): Promise<void> =>
      workspace['retireMovedSourceCopies'](...args),
    get highlight() {
      return workspace['highlight']
    },
    ownsCapturedSourceTab: (...args) =>
      workspace['ownsCapturedSourceTab'](...args),
    shownTextTabAddresses: (...args) =>
      workspace['shownTextTabAddresses'](...args),
    presentApplication: (...args): void =>
      workspace['presentApplication'](...args),
    get sourceRevision() {
      return workspace['sourceRevision']
    },
    set sourceRevision(value) {
      workspace['sourceRevision'] = value
    },
    get loading() {
      return workspace['loading']
    },
    set loading(value) {
      workspace['loading'] = value
    },
    get failedSelectionKey() {
      return workspace['failedSelectionKey']
    },
    set failedSelectionKey(value) {
      workspace['failedSelectionKey'] = value
    },
    get errors() {
      return workspace['errors']
    },
    publish: (...args): void => workspace['publish'](...args),
  }
}
