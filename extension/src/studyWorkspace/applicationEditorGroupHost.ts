import type { StudyWorkspace } from '../studyWorkspace'

import type { LeftoverGroups } from './leftoverGroups'
import type { MeasurementBorrow } from './measurementBorrow'
import type { OutputTerminalColumn } from './outputTerminalColumn'
import type { PreparationKeyboard } from './preparationKeyboard'
import type { ReplayOpening } from './replayOpening'
import type { RunStopFiles } from './runStopFiles'

/**
 * What {@link ApplicationEditorGroup} reads and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has no setter: the part writes only the fields it owns. Built by {@link createApplicationEditorGroupHost}.
 */
export interface ApplicationEditorGroupHost {
  readonly assertLifetime: StudyWorkspace['assertLifetime']
  readonly lifetime: StudyWorkspace['lifetime']
  readonly keepPreviewsForPanes: StudyWorkspace['keepPreviewsForPanes']
  readonly app: StudyWorkspace['app']
  readonly deadPaneTabs: StudyWorkspace['deadPaneTabs']
  readonly keptApplicationNeedsStopFileDestination: RunStopFiles['keptApplicationNeedsStopFileDestination']
  readonly withLayout: StudyWorkspace['withLayout']
  readonly prepareRetainedStopFileDestination: RunStopFiles['prepareRetainedStopFileDestination']
  readonly letMovedOutputGoForReplay: StudyWorkspace['letMovedOutputGoForReplay']
  readonly retireRefusedPreparationApplication: StudyWorkspace['retireRefusedPreparationApplication']
  readonly retainForeignTabFocus: StudyWorkspace['retainForeignTabFocus']
  readonly retireLeftoverApplicationGroup: LeftoverGroups['retireLeftoverApplicationGroup']
  readonly applicationGroup: StudyWorkspace['applicationGroup']
  readonly editorGroupIdentities: StudyWorkspace['editorGroupIdentities']
  readonly initialize: StudyWorkspace['initialize']
  readonly closeLeftoverTabs: StudyWorkspace['closeLeftoverTabs']
  readonly retiredStudyPaneClosed: StudyWorkspace['retiredStudyPaneClosed']
  readonly retireEmptyOwnedGroup: StudyWorkspace['retireEmptyOwnedGroup']
  readonly releaseApplicationGroup: StudyWorkspace['releaseApplicationGroup']
  readonly prepareParkedApplication: StudyWorkspace['prepareParkedApplication']
  readonly readMainEditorGrid: StudyWorkspace['readMainEditorGrid']
  readonly retireSourceDerivedGroup: StudyWorkspace['retireSourceDerivedGroup']
  readonly whilePlacing: StudyWorkspace['whilePlacing']
  readonly activeOwnedOutputTerminalGroupForStudy: OutputTerminalColumn['activeOwnedOutputTerminalGroupForStudy']
  readonly adoptOutputTerminalGroupForApplication: OutputTerminalColumn['adoptOutputTerminalGroupForApplication']
  readonly captureApplicationPreparationReturn: PreparationKeyboard['captureApplicationPreparationReturn']
  readonly settleInitialApp: StudyWorkspace['settleInitialApp']
  readonly isOnlyEditorPart: OutputTerminalColumn['isOnlyEditorPart']
  readonly noteLayoutBeforeOpen: StudyWorkspace['noteLayoutBeforeOpen']
  readonly snapshotTabGroupOrigins: OutputTerminalColumn['snapshotTabGroupOrigins']
  readonly beginPlacing: StudyWorkspace['beginPlacing']
  readonly insertUnlockedLeftGroup: StudyWorkspace['insertUnlockedLeftGroup']
  readonly waitForLateGroupActivation: StudyWorkspace['waitForLateGroupActivation']
  readonly claimApplicationAllocation: StudyWorkspace['claimApplicationAllocation']
  readonly ensureAppInQueue: StudyWorkspace['ensureAppInQueue']
  readonly watchGroupLeftByApplication: StudyWorkspace['watchGroupLeftByApplication']
  readonly moveApplicationIntoItsGroup: StudyWorkspace['moveApplicationIntoItsGroup']
  readonly stopFileDestinationApplies: RunStopFiles['stopFileDestinationApplies']
  readonly prepareStopFileDestination: RunStopFiles['prepareStopFileDestination']
  readonly retainPresentationPlacement: StudyWorkspace['retainPresentationPlacement']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly assertKeyboardMayMove: ReplayOpening['assertKeyboardMayMove']
  readonly rememberPreparedApplication: StudyWorkspace['rememberPreparedApplication']
  readonly rememberApplicationGroupMarker: LeftoverGroups['rememberApplicationGroupMarker']
  readonly createPreparationFocusRestore: PreparationKeyboard['createPreparationFocusRestore']
  readonly retireFailedApplicationPreparation: StudyWorkspace['retireFailedApplicationPreparation']
  readonly contextPanel: StudyWorkspace['contextPanel']
  readonly isCreatedContextGroup: StudyWorkspace['isCreatedContextGroup']
  readonly rememberApplicationGroup: StudyWorkspace['rememberApplicationGroup']
  readonly viewColumnOf: RunStopFiles['viewColumnOf']
  readonly isCodebookPaneInput: StudyWorkspace['isCodebookPaneInput']
  readonly report: StudyWorkspace['report']
  readonly isCursorHost: StudyWorkspace['isCursorHost']
  readonly learnersTabKeysOf: StudyWorkspace['learnersTabKeysOf']
  readonly confirmedColumns: StudyWorkspace['confirmedColumns']
  readonly namesMainEditorBesideEditorParts: MeasurementBorrow['namesMainEditorBesideEditorParts']
  readonly isOnlyMainEditorGroup: StudyWorkspace['isOnlyMainEditorGroup']
  readonly isSoleMainGroupBesideOtherPart: MeasurementBorrow['isSoleMainGroupBesideOtherPart']
  readonly sameEditorGroups: StudyWorkspace['sameEditorGroups']
  readonly findTabGroupByIdentity: OutputTerminalColumn['findTabGroupByIdentity']
  readonly usesPreparedApplicationLayout: StudyWorkspace['usesPreparedApplicationLayout']
}

/**
 * Gives {@link ApplicationEditorGroup} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly applicationEditorGroup = new ApplicationEditorGroup(createApplicationEditorGroupHost(this))
 */
export function createApplicationEditorGroupHost(
  workspace: StudyWorkspace,
): ApplicationEditorGroupHost {
  return {
    assertLifetime: (...args): void => workspace['assertLifetime'](...args),
    get lifetime() {
      return workspace['lifetime']
    },
    keepPreviewsForPanes: (...args): Promise<void> =>
      workspace['keepPreviewsForPanes'](...args),
    get app() {
      return workspace['app']
    },
    deadPaneTabs: (...args) => workspace['deadPaneTabs'](...args),
    keptApplicationNeedsStopFileDestination: (...args) =>
      workspace['runStopFiles'].keptApplicationNeedsStopFileDestination(
        ...args,
      ),
    withLayout: (...args) => workspace['withLayout'](...args),
    prepareRetainedStopFileDestination: (...args) =>
      workspace['runStopFiles'].prepareRetainedStopFileDestination(...args),
    letMovedOutputGoForReplay: (...args): Promise<void> =>
      workspace['letMovedOutputGoForReplay'](...args),
    retireRefusedPreparationApplication: (...args): Promise<void> =>
      workspace['retireRefusedPreparationApplication'](...args),
    retainForeignTabFocus: (...args) =>
      workspace['retainForeignTabFocus'](...args),
    retireLeftoverApplicationGroup: (...args) =>
      workspace['leftoverGroups'].retireLeftoverApplicationGroup(...args),
    get applicationGroup() {
      return workspace['applicationGroup']
    },
    get editorGroupIdentities() {
      return workspace['editorGroupIdentities']
    },
    initialize: (...args): Promise<void> => workspace['initialize'](...args),
    closeLeftoverTabs: (...args) => workspace['closeLeftoverTabs'](...args),
    retiredStudyPaneClosed: (...args): Promise<void> =>
      workspace['retiredStudyPaneClosed'](...args),
    retireEmptyOwnedGroup: (...args) =>
      workspace['retireEmptyOwnedGroup'](...args),
    releaseApplicationGroup: (...args): Promise<void> =>
      workspace['releaseApplicationGroup'](...args),
    prepareParkedApplication: (...args) =>
      workspace['prepareParkedApplication'](...args),
    readMainEditorGrid: (...args) => workspace['readMainEditorGrid'](...args),
    retireSourceDerivedGroup: (...args) =>
      workspace['retireSourceDerivedGroup'](...args),
    whilePlacing: (...args) => workspace['whilePlacing'](...args),
    activeOwnedOutputTerminalGroupForStudy: (...args) =>
      workspace['outputTerminalColumn'].activeOwnedOutputTerminalGroupForStudy(
        ...args,
      ),
    adoptOutputTerminalGroupForApplication: (...args) =>
      workspace['outputTerminalColumn'].adoptOutputTerminalGroupForApplication(
        ...args,
      ),
    captureApplicationPreparationReturn: (...args) =>
      workspace['preparationKeyboard'].captureApplicationPreparationReturn(
        ...args,
      ),
    settleInitialApp: (...args): Promise<void> =>
      workspace['settleInitialApp'](...args),
    isOnlyEditorPart: (...args) =>
      workspace['outputTerminalColumn'].isOnlyEditorPart(...args),
    noteLayoutBeforeOpen: (...args): void =>
      workspace['noteLayoutBeforeOpen'](...args),
    snapshotTabGroupOrigins: (...args) =>
      workspace['outputTerminalColumn'].snapshotTabGroupOrigins(...args),
    beginPlacing: (...args) => workspace['beginPlacing'](...args),
    insertUnlockedLeftGroup: (...args) =>
      workspace['insertUnlockedLeftGroup'](...args),
    waitForLateGroupActivation: (...args): Promise<void> =>
      workspace['waitForLateGroupActivation'](...args),
    claimApplicationAllocation: (...args): void =>
      workspace['claimApplicationAllocation'](...args),
    ensureAppInQueue: (...args) => workspace['ensureAppInQueue'](...args),
    watchGroupLeftByApplication: (...args) =>
      workspace['watchGroupLeftByApplication'](...args),
    moveApplicationIntoItsGroup: (...args): Promise<void> =>
      workspace['moveApplicationIntoItsGroup'](...args),
    stopFileDestinationApplies: (...args) =>
      workspace['runStopFiles'].stopFileDestinationApplies(...args),
    prepareStopFileDestination: (...args) =>
      workspace['runStopFiles'].prepareStopFileDestination(...args),
    retainPresentationPlacement: (...args) =>
      workspace['retainPresentationPlacement'](...args),
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    assertKeyboardMayMove: (...args): void =>
      workspace['replayOpening'].assertKeyboardMayMove(...args),
    rememberPreparedApplication: (...args): void =>
      workspace['rememberPreparedApplication'](...args),
    rememberApplicationGroupMarker: (...args): void =>
      workspace['leftoverGroups'].rememberApplicationGroupMarker(...args),
    createPreparationFocusRestore: (...args) =>
      workspace['preparationKeyboard'].createPreparationFocusRestore(...args),
    retireFailedApplicationPreparation: (...args): Promise<void> =>
      workspace['retireFailedApplicationPreparation'](...args),
    get contextPanel() {
      return workspace['contextPanel']
    },
    isCreatedContextGroup: (...args) =>
      workspace['isCreatedContextGroup'](...args),
    rememberApplicationGroup: (...args): void =>
      workspace['rememberApplicationGroup'](...args),
    viewColumnOf: (...args) => workspace['runStopFiles'].viewColumnOf(...args),
    isCodebookPaneInput: (...args) => workspace['isCodebookPaneInput'](...args),
    report: (...args): void => workspace['report'](...args),
    isCursorHost: (...args) => workspace['isCursorHost'](...args),
    learnersTabKeysOf: (...args) => workspace['learnersTabKeysOf'](...args),
    get confirmedColumns() {
      return workspace['confirmedColumns']
    },
    namesMainEditorBesideEditorParts: (...args) =>
      workspace['measurementBorrow'].namesMainEditorBesideEditorParts(...args),
    isOnlyMainEditorGroup: (...args) =>
      workspace['isOnlyMainEditorGroup'](...args),
    isSoleMainGroupBesideOtherPart: (...args) =>
      workspace['measurementBorrow'].isSoleMainGroupBesideOtherPart(...args),
    sameEditorGroups: (...args) => workspace['sameEditorGroups'](...args),
    findTabGroupByIdentity: (...args) =>
      workspace['outputTerminalColumn'].findTabGroupByIdentity(...args),
    usesPreparedApplicationLayout: (...args) =>
      workspace['usesPreparedApplicationLayout'](...args),
  }
}
