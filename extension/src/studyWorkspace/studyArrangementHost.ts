import type { StudyWorkspace } from '../studyWorkspace'

import type { ManualApplicationLayout } from './manualApplicationLayout'

/**
 * What {@link StudyArrangement} reads, writes and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live {@link StudyWorkspace} member at call time, so a test that replaces a workspace member is seen by the part. Built by {@link createStudyArrangementHost}.
 */
export interface StudyArrangementHost {
  readonly editorGroupIdentities: StudyWorkspace['editorGroupIdentities']
  readonly errors: StudyWorkspace['errors']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  groupSizesBeforeExpand: StudyWorkspace['groupSizesBeforeExpand']
  readonly hasRetiredStudyPaneTab: StudyWorkspace['hasRetiredStudyPaneTab']
  layoutReceipt: StudyWorkspace['layoutReceipt']
  readonly layoutReceiptFailure: StudyWorkspace['layoutReceiptFailure']
  readonly liveComposition: StudyWorkspace['liveComposition']
  readonly maybePreserveManualStudyLayout: ManualApplicationLayout['maybePreserveManualStudyLayout']
  readonly maybeReconcileRetainedStudyEntry: ManualApplicationLayout['maybeReconcileRetainedStudyEntry']
  readonly noteCreatedSourceGroup: StudyWorkspace['noteCreatedSourceGroup']
  pendingCreatedContextColumn: StudyWorkspace['pendingCreatedContextColumn']
  pendingCreatedContextGroup: StudyWorkspace['pendingCreatedContextGroup']
  readonly presentationMode: StudyWorkspace['presentationMode']
  readonly publish: StudyWorkspace['publish']
  readonly readMainEditorGrid: StudyWorkspace['readMainEditorGrid']
  readonly rememberLayout: StudyWorkspace['rememberLayout']
  readonly renewReceiptOfStandingPanes: ManualApplicationLayout['renewReceiptOfStandingPanes']
  readonly report: StudyWorkspace['report']
  readonly retiredStudyPaneClosed: StudyWorkspace['retiredStudyPaneClosed']
  readonly sameEditorGroups: StudyWorkspace['sameEditorGroups']
  readonly sameStudyPanePositions: StudyWorkspace['sameStudyPanePositions']
  readonly studyGroupCount: StudyWorkspace['studyGroupCount']
  readonly studyLayout: StudyWorkspace['studyLayout']
  readonly studyPanePositions: StudyWorkspace['studyPanePositions']
  readonly summaryComposition: StudyWorkspace['summaryComposition']
}

/**
 * Gives {@link StudyArrangement} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read, write and call the workspace's members by name.
 * @example
 * private readonly studyArrangementHost = createStudyArrangementHost(this)
 */
export function createStudyArrangementHost(
  workspace: StudyWorkspace,
): StudyArrangementHost {
  return {
    renewReceiptOfStandingPanes: (...args): Promise<void> =>
      workspace['manualApplicationLayout'].renewReceiptOfStandingPanes(...args),
    get editorGroupIdentities() {
      return workspace['editorGroupIdentities']
    },
    get errors() {
      return workspace['errors']
    },
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    get groupSizesBeforeExpand() {
      return workspace['groupSizesBeforeExpand']
    },
    set groupSizesBeforeExpand(value) {
      workspace['groupSizesBeforeExpand'] = value
    },
    hasRetiredStudyPaneTab: (...args) =>
      workspace['hasRetiredStudyPaneTab'](...args),
    get layoutReceipt() {
      return workspace['layoutReceipt']
    },
    set layoutReceipt(value) {
      workspace['layoutReceipt'] = value
    },
    get layoutReceiptFailure() {
      return workspace['layoutReceiptFailure']
    },
    get liveComposition() {
      return workspace['liveComposition']
    },
    maybePreserveManualStudyLayout: (...args) =>
      workspace['manualApplicationLayout'].maybePreserveManualStudyLayout(
        ...args,
      ),
    maybeReconcileRetainedStudyEntry: (...args): Promise<void> =>
      workspace['manualApplicationLayout'].maybeReconcileRetainedStudyEntry(
        ...args,
      ),
    noteCreatedSourceGroup: (...args): void =>
      workspace['noteCreatedSourceGroup'](...args),
    get pendingCreatedContextColumn() {
      return workspace['pendingCreatedContextColumn']
    },
    set pendingCreatedContextColumn(value) {
      workspace['pendingCreatedContextColumn'] = value
    },
    get pendingCreatedContextGroup() {
      return workspace['pendingCreatedContextGroup']
    },
    set pendingCreatedContextGroup(value) {
      workspace['pendingCreatedContextGroup'] = value
    },
    get presentationMode() {
      return workspace['presentationMode']
    },
    publish: (...args): void => workspace['publish'](...args),
    readMainEditorGrid: (...args) => workspace['readMainEditorGrid'](...args),
    rememberLayout: (...args) => workspace['rememberLayout'](...args),
    report: (...args): void => workspace['report'](...args),
    retiredStudyPaneClosed: (...args): Promise<void> =>
      workspace['retiredStudyPaneClosed'](...args),
    sameEditorGroups: (...args) => workspace['sameEditorGroups'](...args),
    sameStudyPanePositions: (...args) =>
      workspace['sameStudyPanePositions'](...args),
    studyGroupCount: (...args) => workspace['studyGroupCount'](...args),
    studyLayout: (...args) => workspace['studyLayout'](...args),
    studyPanePositions: (...args) => workspace['studyPanePositions'](...args),
    get summaryComposition() {
      return workspace['summaryComposition']
    },
  }
}
