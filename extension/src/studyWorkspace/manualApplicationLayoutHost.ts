import type { StudyWorkspace } from '../studyWorkspace'

import type { ApplicationEditorGroup } from './applicationEditorGroup'
import type { PresentationReceipts } from './presentationState'

/**
 * What {@link ManualApplicationLayout} reads and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has no setter: the part writes only the fields it owns. Built by {@link createManualApplicationLayoutHost}.
 */
export interface ManualApplicationLayoutHost {
  readonly enlargedLayoutReceipt: StudyWorkspace['enlargedLayoutReceipt']
  readonly maximizedByRead: StudyWorkspace['maximizedByRead']
  readonly groupSizesBeforeExpand: StudyWorkspace['groupSizesBeforeExpand']
  readonly applicationGroup: StudyWorkspace['applicationGroup']
  readonly layoutReceipt: StudyWorkspace['layoutReceipt']
  readonly presentationReceipts: PresentationReceipts
  readonly reusableOwnedApplicationGroup: ApplicationEditorGroup['reusableOwnedApplicationGroup']
  readonly writeMeasuredReceipt: StudyWorkspace['writeMeasuredReceipt']
  readonly studyPanePositions: StudyWorkspace['studyPanePositions']
  readonly withLayout: StudyWorkspace['withLayout']
  readonly readPassivePresentationLayout: StudyWorkspace['readPassivePresentationLayout']
  readonly sameEditorGroups: StudyWorkspace['sameEditorGroups']
  readonly sameStudyPanePositions: StudyWorkspace['sameStudyPanePositions']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly adoptManualApplicationLayout: StudyWorkspace['adoptManualApplicationLayout']
  readonly defaultApplicationLayout: StudyWorkspace['defaultApplicationLayout']
}

/**
 * Gives {@link ManualApplicationLayout} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly manualApplicationLayout = new ManualApplicationLayout(createManualApplicationLayoutHost(this))
 */
export function createManualApplicationLayoutHost(
  workspace: StudyWorkspace,
): ManualApplicationLayoutHost {
  return {
    get enlargedLayoutReceipt() {
      return workspace['enlargedLayoutReceipt']
    },
    get maximizedByRead() {
      return workspace['maximizedByRead']
    },
    get groupSizesBeforeExpand() {
      return workspace['groupSizesBeforeExpand']
    },
    get applicationGroup() {
      return workspace['applicationGroup']
    },
    get layoutReceipt() {
      return workspace['layoutReceipt']
    },
    get presentationReceipts() {
      return workspace['presentationReceipts']
    },
    reusableOwnedApplicationGroup: (...args) =>
      workspace['applicationEditorGroup'].reusableOwnedApplicationGroup(
        ...args,
      ),
    writeMeasuredReceipt: (...args): void =>
      workspace['writeMeasuredReceipt'](...args),
    studyPanePositions: (...args) => workspace['studyPanePositions'](...args),
    withLayout: (...args) => workspace['withLayout'](...args),
    readPassivePresentationLayout: (...args) =>
      workspace['readPassivePresentationLayout'](...args),
    sameEditorGroups: (...args) => workspace['sameEditorGroups'](...args),
    sameStudyPanePositions: (...args) =>
      workspace['sameStudyPanePositions'](...args),
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    adoptManualApplicationLayout: (...args): void =>
      workspace['adoptManualApplicationLayout'](...args),
    defaultApplicationLayout: (...args) =>
      workspace['defaultApplicationLayout'](...args),
  }
}
