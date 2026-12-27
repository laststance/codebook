import type { StudyWorkspace } from '../studyWorkspace'

import type { ApplicationEditorGroup } from './applicationEditorGroup'
import type { KeptRunOutputs } from './keptRunOutputs'
import type { LeftoverGroups } from './leftoverGroups'
import type { ManualApplicationLayout } from './manualApplicationLayout'
import type { MeasurementBorrow } from './measurementBorrow'
import type { PreparationKeyboard } from './preparationKeyboard'
import type { ReplayOpening } from './replayOpening'
import type { RunStopFiles } from './runStopFiles'

/**
 * What {@link OutputTerminalColumn} reads, writes and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It writes `loneLeftover`, which other code of the workspace writes too. Built by {@link createOutputTerminalColumnHost}.
 */
export interface OutputTerminalColumnHost {
  readonly presentationMode: StudyWorkspace['presentationMode']
  readonly app: StudyWorkspace['app']
  readonly isPanelInOwnedGroup: ApplicationEditorGroup['isPanelInOwnedGroup']
  readonly readMainEditorGrid: StudyWorkspace['readMainEditorGrid']
  readonly isOwnPaneOrSourceTab: StudyWorkspace['isOwnPaneOrSourceTab']
  readonly claimAdoptedTerminalApplication: StudyWorkspace['claimAdoptedTerminalApplication']
  readonly settleInitialApp: StudyWorkspace['settleInitialApp']
  readonly stopFileDestinationApplies: RunStopFiles['stopFileDestinationApplies']
  readonly prepareStopFileDestination: RunStopFiles['prepareStopFileDestination']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly assertKeyboardMayMove: ReplayOpening['assertKeyboardMayMove']
  readonly mainEditorFocusBorrows: StudyWorkspace['mainEditorFocusBorrows']
  readonly mainEditorFocusReturns: StudyWorkspace['mainEditorFocusReturns']
  readonly noteLayoutBeforeOpen: StudyWorkspace['noteLayoutBeforeOpen']
  readonly captureApplicationPreparationReturn: PreparationKeyboard['captureApplicationPreparationReturn']
  readonly editorGroupIdentities: StudyWorkspace['editorGroupIdentities']
  readonly reserveApplicationGroup: ApplicationEditorGroup['reserveApplicationGroup']
  readonly applicationGroup: StudyWorkspace['applicationGroup']
  readonly beginPlacing: StudyWorkspace['beginPlacing']
  readonly rememberPreparedApplication: StudyWorkspace['rememberPreparedApplication']
  readonly shareColumnsAfterChange: ApplicationEditorGroup['shareColumnsAfterChange']
  readonly rememberApplicationGroupMarker: LeftoverGroups['rememberApplicationGroupMarker']
  readonly createPreparationFocusRestore: PreparationKeyboard['createPreparationFocusRestore']
  readonly retainPresentationPlacement: StudyWorkspace['retainPresentationPlacement']
  readonly rollbackFailedTerminalAdoption: StudyWorkspace['rollbackFailedTerminalAdoption']
  readonly ensureAppInQueue: StudyWorkspace['ensureAppInQueue']
  readonly keptOutputs: KeptRunOutputs
  readonly withLayout: StudyWorkspace['withLayout']
  readonly retireLeftoversBeforePreparation: ApplicationEditorGroup['retireLeftoversBeforePreparation']
  readonly report: StudyWorkspace['report']
  readonly isCursorHost: StudyWorkspace['isCursorHost']
  readonly opened: StudyWorkspace['opened']
  readonly leftoversOfEarlierWindow: LeftoverGroups['leftoversOfEarlierWindow']
  readonly readEditorLayout: StudyWorkspace['readEditorLayout']
  readonly knowsLearnersPlace: StudyWorkspace['knowsLearnersPlace']
  readonly isOtherExtensionsPage: StudyWorkspace['isOtherExtensionsPage']
  readonly keepPreviewsForPanes: StudyWorkspace['keepPreviewsForPanes']
  readonly knownMainEditorGroupIdentities: StudyWorkspace['knownMainEditorGroupIdentities']
  loneLeftover: StudyWorkspace['loneLeftover']
  readonly whilePlacing: StudyWorkspace['whilePlacing']
  readonly confirmedColumns: StudyWorkspace['confirmedColumns']
  readonly liveOwnedApplicationGroup: ApplicationEditorGroup['liveOwnedApplicationGroup']
  readonly retirableSource: StudyWorkspace['retirableSource']
  readonly prepareApplicationLayout: ApplicationEditorGroup['prepareApplicationLayout']
  readonly outputTerminalStopDestinationIdentities: StudyWorkspace['outputTerminalStopDestinationIdentities']
  readonly namesAnotherEditorPartsTab: StudyWorkspace['namesAnotherEditorPartsTab']
  readonly textEditorColumnOf: MeasurementBorrow['textEditorColumnOf']
  readonly chatPartHasKeyboard: PreparationKeyboard['chatPartHasKeyboard']
  readonly waitForLateGroupActivation: StudyWorkspace['waitForLateGroupActivation']
  readonly unlockLearnerGroupTheLockChanged: ApplicationEditorGroup['unlockLearnerGroupTheLockChanged']
  readonly changeActiveEditorGroupLock: ApplicationEditorGroup['changeActiveEditorGroupLock']
  readonly withRetirementQueue: StudyWorkspace['withRetirementQueue']
  readonly unlockedReusedApplicationGroups: StudyWorkspace['unlockedReusedApplicationGroups']
  readonly insertUnlockedLeftGroup: StudyWorkspace['insertUnlockedLeftGroup']
  readonly insertLeftGroupWithoutFocus: StudyWorkspace['insertLeftGroupWithoutFocus']
  readonly assertOriginalGroupsSurvived: ApplicationEditorGroup['assertOriginalGroupsSurvived']
  readonly retireEmptyOwnedGroup: StudyWorkspace['retireEmptyOwnedGroup']
  readonly studyPanePositions: StudyWorkspace['studyPanePositions']
  readonly createOutputTerminalStopDestination: StudyWorkspace['createOutputTerminalStopDestination']
  readonly recordGroupsAt: LeftoverGroups['recordGroupsAt']
  readonly recordedStudyGroups: LeftoverGroups['recordedStudyGroups']
  readonly clearApplicationGroupMarker: LeftoverGroups['clearApplicationGroupMarker']
  readonly sameEditorGroups: StudyWorkspace['sameEditorGroups']
  readonly disposed: StudyWorkspace['disposed']
  readonly closing: StudyWorkspace['closing']
  readonly isArrangingPresentation: StudyWorkspace['isArrangingPresentation']
  readonly hasActiveEnlargeOrRead: ManualApplicationLayout['hasActiveEnlargeOrRead']
  readonly holdsOnlyChatsBeyond: MeasurementBorrow['holdsOnlyChatsBeyond']
  readonly forgetRecordedGroup: LeftoverGroups['forgetRecordedGroup']
  readonly layoutReceipt: StudyWorkspace['layoutReceipt']
  readonly recordStudyGroups: LeftoverGroups['recordStudyGroups']
  readonly disposables: StudyWorkspace['disposables']
  readonly lifetime: StudyWorkspace['lifetime']
  readonly retireOnlyMainGroupInPlace: StudyWorkspace['retireOnlyMainGroupInPlace']
  readonly closeGroupAsIssuedRemoval: StudyWorkspace['closeGroupAsIssuedRemoval']
  readonly isOnlyMainEditorGroup: StudyWorkspace['isOnlyMainEditorGroup']
  readonly isCodebookOwnedGroupTab: MeasurementBorrow['isCodebookOwnedGroupTab']
}

/**
 * Gives {@link OutputTerminalColumn} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read, write and call the workspace's members by name.
 * @example
 * private readonly outputTerminalColumn = new OutputTerminalColumn(createOutputTerminalColumnHost(this))
 */
export function createOutputTerminalColumnHost(
  workspace: StudyWorkspace,
): OutputTerminalColumnHost {
  return {
    get presentationMode() {
      return workspace['presentationMode']
    },
    get app() {
      return workspace['app']
    },
    isPanelInOwnedGroup: (...args) =>
      workspace['applicationEditorGroup'].isPanelInOwnedGroup(...args),
    readMainEditorGrid: (...args) => workspace['readMainEditorGrid'](...args),
    isOwnPaneOrSourceTab: (...args) =>
      workspace['isOwnPaneOrSourceTab'](...args),
    claimAdoptedTerminalApplication: (...args): void =>
      workspace['claimAdoptedTerminalApplication'](...args),
    settleInitialApp: (...args): Promise<void> =>
      workspace['settleInitialApp'](...args),
    stopFileDestinationApplies: (...args) =>
      workspace['runStopFiles'].stopFileDestinationApplies(...args),
    prepareStopFileDestination: (...args) =>
      workspace['runStopFiles'].prepareStopFileDestination(...args),
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    assertKeyboardMayMove: (...args): void =>
      workspace['replayOpening'].assertKeyboardMayMove(...args),
    get mainEditorFocusBorrows() {
      return workspace['mainEditorFocusBorrows']
    },
    get mainEditorFocusReturns() {
      return workspace['mainEditorFocusReturns']
    },
    noteLayoutBeforeOpen: (...args): void =>
      workspace['noteLayoutBeforeOpen'](...args),
    captureApplicationPreparationReturn: (...args) =>
      workspace['preparationKeyboard'].captureApplicationPreparationReturn(
        ...args,
      ),
    get editorGroupIdentities() {
      return workspace['editorGroupIdentities']
    },
    reserveApplicationGroup: (...args) =>
      workspace['applicationEditorGroup'].reserveApplicationGroup(...args),
    get applicationGroup() {
      return workspace['applicationGroup']
    },
    beginPlacing: (...args) => workspace['beginPlacing'](...args),
    rememberPreparedApplication: (...args): void =>
      workspace['rememberPreparedApplication'](...args),
    shareColumnsAfterChange: (...args) =>
      workspace['applicationEditorGroup'].shareColumnsAfterChange(...args),
    rememberApplicationGroupMarker: (...args): void =>
      workspace['leftoverGroups'].rememberApplicationGroupMarker(...args),
    createPreparationFocusRestore: (...args) =>
      workspace['preparationKeyboard'].createPreparationFocusRestore(...args),
    retainPresentationPlacement: (...args) =>
      workspace['retainPresentationPlacement'](...args),
    rollbackFailedTerminalAdoption: (...args): Promise<void> =>
      workspace['rollbackFailedTerminalAdoption'](...args),
    ensureAppInQueue: (...args) => workspace['ensureAppInQueue'](...args),
    get keptOutputs() {
      return workspace['keptOutputs']
    },
    withLayout: (...args) => workspace['withLayout'](...args),
    retireLeftoversBeforePreparation: (...args) =>
      workspace['applicationEditorGroup'].retireLeftoversBeforePreparation(
        ...args,
      ),
    report: (...args): void => workspace['report'](...args),
    isCursorHost: (...args) => workspace['isCursorHost'](...args),
    get opened() {
      return workspace['opened']
    },
    leftoversOfEarlierWindow: (...args) =>
      workspace['leftoverGroups'].leftoversOfEarlierWindow(...args),
    readEditorLayout: (...args) => workspace['readEditorLayout'](...args),
    knowsLearnersPlace: (...args) => workspace['knowsLearnersPlace'](...args),
    isOtherExtensionsPage: (...args) =>
      workspace['isOtherExtensionsPage'](...args),
    keepPreviewsForPanes: (...args): Promise<void> =>
      workspace['keepPreviewsForPanes'](...args),
    get knownMainEditorGroupIdentities() {
      return workspace['knownMainEditorGroupIdentities']
    },
    get loneLeftover() {
      return workspace['loneLeftover']
    },
    set loneLeftover(value) {
      workspace['loneLeftover'] = value
    },
    whilePlacing: (...args) => workspace['whilePlacing'](...args),
    get confirmedColumns() {
      return workspace['confirmedColumns']
    },
    liveOwnedApplicationGroup: (...args) =>
      workspace['applicationEditorGroup'].liveOwnedApplicationGroup(...args),
    retirableSource: (...args) => workspace['retirableSource'](...args),
    prepareApplicationLayout: (...args) =>
      workspace['applicationEditorGroup'].prepareApplicationLayout(...args),
    get outputTerminalStopDestinationIdentities() {
      return workspace['outputTerminalStopDestinationIdentities']
    },
    namesAnotherEditorPartsTab: (...args) =>
      workspace['namesAnotherEditorPartsTab'](...args),
    textEditorColumnOf: (...args) =>
      workspace['measurementBorrow'].textEditorColumnOf(...args),
    chatPartHasKeyboard: (...args) =>
      workspace['preparationKeyboard'].chatPartHasKeyboard(...args),
    waitForLateGroupActivation: (...args): Promise<void> =>
      workspace['waitForLateGroupActivation'](...args),
    unlockLearnerGroupTheLockChanged: (...args): Promise<void> =>
      workspace['applicationEditorGroup'].unlockLearnerGroupTheLockChanged(
        ...args,
      ),
    changeActiveEditorGroupLock: (...args) =>
      workspace['applicationEditorGroup'].changeActiveEditorGroupLock(...args),
    withRetirementQueue: (...args) => workspace['withRetirementQueue'](...args),
    get unlockedReusedApplicationGroups() {
      return workspace['unlockedReusedApplicationGroups']
    },
    insertUnlockedLeftGroup: (...args) =>
      workspace['insertUnlockedLeftGroup'](...args),
    insertLeftGroupWithoutFocus: (...args) =>
      workspace['insertLeftGroupWithoutFocus'](...args),
    assertOriginalGroupsSurvived: (...args): void =>
      workspace['applicationEditorGroup'].assertOriginalGroupsSurvived(...args),
    retireEmptyOwnedGroup: (...args) =>
      workspace['retireEmptyOwnedGroup'](...args),
    studyPanePositions: (...args) => workspace['studyPanePositions'](...args),
    createOutputTerminalStopDestination: (...args) =>
      workspace['createOutputTerminalStopDestination'](...args),
    recordGroupsAt: (...args): void =>
      workspace['leftoverGroups'].recordGroupsAt(...args),
    get recordedStudyGroups() {
      return workspace['leftoverGroups'].recordedStudyGroups
    },
    clearApplicationGroupMarker: (...args): Promise<void> =>
      workspace['leftoverGroups'].clearApplicationGroupMarker(...args),
    sameEditorGroups: (...args) => workspace['sameEditorGroups'](...args),
    get disposed() {
      return workspace['disposed']
    },
    get closing() {
      return workspace['closing']
    },
    isArrangingPresentation: (...args) =>
      workspace['isArrangingPresentation'](...args),
    hasActiveEnlargeOrRead: (...args) =>
      workspace['manualApplicationLayout'].hasActiveEnlargeOrRead(...args),
    holdsOnlyChatsBeyond: (...args) =>
      workspace['measurementBorrow'].holdsOnlyChatsBeyond(...args),
    forgetRecordedGroup: (...args): Promise<void> =>
      workspace['leftoverGroups'].forgetRecordedGroup(...args),
    get layoutReceipt() {
      return workspace['layoutReceipt']
    },
    recordStudyGroups: (...args): void =>
      workspace['leftoverGroups'].recordStudyGroups(...args),
    get disposables() {
      return workspace['disposables']
    },
    get lifetime() {
      return workspace['lifetime']
    },
    retireOnlyMainGroupInPlace: (...args): void =>
      workspace['retireOnlyMainGroupInPlace'](...args),
    closeGroupAsIssuedRemoval: (...args): Promise<void> =>
      workspace['closeGroupAsIssuedRemoval'](...args),
    isOnlyMainEditorGroup: (...args) =>
      workspace['isOnlyMainEditorGroup'](...args),
    isCodebookOwnedGroupTab: (...args) =>
      workspace['measurementBorrow'].isCodebookOwnedGroupTab(...args),
  }
}
