import type { StudyWorkspace } from '../studyWorkspace'

import type { LeftoverGroups } from './leftoverGroups'
import type { MaximizedRead } from './maximizedRead'
import type { PauseKeyboard } from './pauseKeyboard'
import type { PlacementReport } from './placementReport'

/**
 * What {@link WorkspaceClosing} reads and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has no setter: the part writes only the fields it owns. Built by {@link createWorkspaceClosingHost}.
 */
export interface WorkspaceClosingHost {
  readonly ownsCapturedSourceTab: StudyWorkspace['ownsCapturedSourceTab']
  readonly diagnostics: StudyWorkspace['diagnostics']
  readonly privateRoots: StudyWorkspace['privateRoots']
  readonly isOwnPaneOrSourceTab: StudyWorkspace['isOwnPaneOrSourceTab']
  readonly editorGroupIdentities: StudyWorkspace['editorGroupIdentities']
  readonly library: StudyWorkspace['library']
  readonly applicationGroup: StudyWorkspace['applicationGroup']
  readonly recordedStudyGroups: LeftoverGroups['recordedStudyGroups']
  readonly readerCreatedContextGroup: StudyWorkspace['readerCreatedContextGroup']
  readonly sourceDerivedGroup: StudyWorkspace['sourceDerivedGroup']
  readonly isCodebookPaneInput: StudyWorkspace['isCodebookPaneInput']
  readonly app: StudyWorkspace['app']
  readonly contextPanel: StudyWorkspace['contextPanel']
  readonly disposed: StudyWorkspace['disposed']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly activeTextDocumentUri: PauseKeyboard['activeTextDocumentUri']
  readonly hasActiveStudyPane: StudyWorkspace['hasActiveStudyPane']
  readonly sourceUri: StudyWorkspace['sourceUri']
  readonly opened: StudyWorkspace['opened']
  readonly readerOpenNumber: StudyWorkspace['readerOpenNumber']
  readonly disposePane: PlacementReport['disposePane']
  readonly releaseApplicationGroup: StudyWorkspace['releaseApplicationGroup']
  readonly report: StudyWorkspace['report']
  readonly giveColumnsOfBeforeRunBack: StudyWorkspace['giveColumnsOfBeforeRunBack']
  readonly settleKeyboardAfterRunClosedPane: StudyWorkspace['settleKeyboardAfterRunClosedPane']
  readonly presentationTransition: StudyWorkspace['presentationTransition']
  readonly sourceEntryPending: StudyWorkspace['sourceEntryPending']
  readonly viewport: StudyWorkspace['viewport']
  readonly leaseId: StudyWorkspace['leaseId']
  readonly isEditorsActivePane: StudyWorkspace['isEditorsActivePane']
  readonly closing: StudyWorkspace['closing']
  readonly groupSizesBeforeExpand: StudyWorkspace['groupSizesBeforeExpand']
  readonly layoutReceipt: StudyWorkspace['layoutReceipt']
  readonly sameEditorGroups: StudyWorkspace['sameEditorGroups']
  readonly readEditorLayout: StudyWorkspace['readEditorLayout']
  readonly isMainEditorLayout: MaximizedRead['isMainEditorLayout']
  readonly maximizedByRead: StudyWorkspace['maximizedByRead']
  readonly sideBarsBeforeRead: MaximizedRead['sideBarsBeforeRead']
  readonly hasUnownedPaneTab: StudyWorkspace['hasUnownedPaneTab']
  readonly noteLayoutBeforeOpen: StudyWorkspace['noteLayoutBeforeOpen']
  readonly learnersTabKeysOf: StudyWorkspace['learnersTabKeysOf']
}

/**
 * Gives {@link WorkspaceClosing} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly workspaceClosing = new WorkspaceClosing(createWorkspaceClosingHost(this))
 */
export function createWorkspaceClosingHost(
  workspace: StudyWorkspace,
): WorkspaceClosingHost {
  return {
    ownsCapturedSourceTab: (...args) =>
      workspace['ownsCapturedSourceTab'](...args),
    get diagnostics() {
      return workspace['diagnostics']
    },
    privateRoots: (...args) => workspace['privateRoots'](...args),
    isOwnPaneOrSourceTab: (...args) =>
      workspace['isOwnPaneOrSourceTab'](...args),
    get editorGroupIdentities() {
      return workspace['editorGroupIdentities']
    },
    get library() {
      return workspace['library']
    },
    get applicationGroup() {
      return workspace['applicationGroup']
    },
    get recordedStudyGroups() {
      return workspace['leftoverGroups'].recordedStudyGroups
    },
    get readerCreatedContextGroup() {
      return workspace['readerCreatedContextGroup']
    },
    get sourceDerivedGroup() {
      return workspace['sourceDerivedGroup']
    },
    isCodebookPaneInput: (...args) => workspace['isCodebookPaneInput'](...args),
    get app() {
      return workspace['app']
    },
    get contextPanel() {
      return workspace['contextPanel']
    },
    get disposed() {
      return workspace['disposed']
    },
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    activeTextDocumentUri: (...args) =>
      workspace['pauseKeyboard'].activeTextDocumentUri(...args),
    hasActiveStudyPane: (...args) => workspace['hasActiveStudyPane'](...args),
    get sourceUri() {
      return workspace['sourceUri']
    },
    get opened() {
      return workspace['opened']
    },
    get readerOpenNumber() {
      return workspace['readerOpenNumber']
    },
    disposePane: (...args): void =>
      workspace['placementReport'].disposePane(...args),
    releaseApplicationGroup: (...args): Promise<void> =>
      workspace['releaseApplicationGroup'](...args),
    report: (...args): void => workspace['report'](...args),
    giveColumnsOfBeforeRunBack: (...args): Promise<void> =>
      workspace['giveColumnsOfBeforeRunBack'](...args),
    settleKeyboardAfterRunClosedPane: (...args): Promise<void> =>
      workspace['settleKeyboardAfterRunClosedPane'](...args),
    get presentationTransition() {
      return workspace['presentationTransition']
    },
    get sourceEntryPending() {
      return workspace['sourceEntryPending']
    },
    get viewport() {
      return workspace['viewport']
    },
    get leaseId() {
      return workspace['leaseId']
    },
    isEditorsActivePane: (...args) => workspace['isEditorsActivePane'](...args),
    get closing() {
      return workspace['closing']
    },
    get groupSizesBeforeExpand() {
      return workspace['groupSizesBeforeExpand']
    },
    get layoutReceipt() {
      return workspace['layoutReceipt']
    },
    sameEditorGroups: (...args) => workspace['sameEditorGroups'](...args),
    readEditorLayout: (...args) => workspace['readEditorLayout'](...args),
    isMainEditorLayout: (...args) =>
      workspace['maximizedRead'].isMainEditorLayout(...args),
    get maximizedByRead() {
      return workspace['maximizedByRead']
    },
    get sideBarsBeforeRead() {
      return workspace['maximizedRead'].sideBarsBeforeRead
    },
    hasUnownedPaneTab: (...args) => workspace['hasUnownedPaneTab'](...args),
    noteLayoutBeforeOpen: (...args): void =>
      workspace['noteLayoutBeforeOpen'](...args),
    learnersTabKeysOf: (...args) => workspace['learnersTabKeysOf'](...args),
  }
}
