import type { StudyWorkspace } from '../studyWorkspace'

import type { OutputTerminalColumn } from './outputTerminalColumn'
import type { PlacementReport } from './placementReport'

/**
 * What {@link MeasurementBorrow} reads and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has no setter: the part writes only the fields it owns. Built by {@link createMeasurementBorrowHost}.
 */
export interface MeasurementBorrowHost {
  readonly app: StudyWorkspace['app']
  readonly contextPanel: StudyWorkspace['contextPanel']
  readonly retainPresentationPlacement: StudyWorkspace['retainPresentationPlacement']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly hasMainEditorFocus: StudyWorkspace['hasMainEditorFocus']
  readonly showTextDocumentNoted: StudyWorkspace['showTextDocumentNoted']
  readonly findTabGroupByIdentity: OutputTerminalColumn['findTabGroupByIdentity']
  readonly namesAnotherEditorPartsTab: StudyWorkspace['namesAnotherEditorPartsTab']
  readonly borrowedSourceAtMeasurement: StudyWorkspace['borrowedSourceAtMeasurement']
  readonly isCodebookPaneInput: StudyWorkspace['isCodebookPaneInput']
  readonly isOwnedOutputTerminalTab: OutputTerminalColumn['isOwnedOutputTerminalTab']
  readonly isCursorHost: StudyWorkspace['isCursorHost']
  readonly applicationGroup: StudyWorkspace['applicationGroup']
  readonly sourceUri: StudyWorkspace['sourceUri']
  readonly studyPanePositions: StudyWorkspace['studyPanePositions']
  readonly hasOwnedOutputTerminalInFirstGroup: OutputTerminalColumn['hasOwnedOutputTerminalInFirstGroup']
  readonly isKnownMainEditorGroup: OutputTerminalColumn['isKnownMainEditorGroup']
  readonly diagnostics: StudyWorkspace['diagnostics']
  readonly sanitizeRefusalGroups: PlacementReport['sanitizeRefusalGroups']
  readonly refusalGroupViews: PlacementReport['refusalGroupViews']
  readonly sanitizeRefusalNotes: PlacementReport['sanitizeRefusalNotes']
  readonly placementEvents: StudyWorkspace['placementEvents']
}

/**
 * Gives {@link MeasurementBorrow} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly measurementBorrow = new MeasurementBorrow(createMeasurementBorrowHost(this))
 */
export function createMeasurementBorrowHost(
  workspace: StudyWorkspace,
): MeasurementBorrowHost {
  return {
    get app() {
      return workspace['app']
    },
    get contextPanel() {
      return workspace['contextPanel']
    },
    retainPresentationPlacement: (...args) =>
      workspace['retainPresentationPlacement'](...args),
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    hasMainEditorFocus: (...args) => workspace['hasMainEditorFocus'](...args),
    showTextDocumentNoted: (...args) =>
      workspace['showTextDocumentNoted'](...args),
    findTabGroupByIdentity: (...args) =>
      workspace['outputTerminalColumn'].findTabGroupByIdentity(...args),
    namesAnotherEditorPartsTab: (...args) =>
      workspace['namesAnotherEditorPartsTab'](...args),
    get borrowedSourceAtMeasurement() {
      return workspace['borrowedSourceAtMeasurement']
    },
    isCodebookPaneInput: (...args) => workspace['isCodebookPaneInput'](...args),
    isOwnedOutputTerminalTab: (...args) =>
      workspace['outputTerminalColumn'].isOwnedOutputTerminalTab(...args),
    isCursorHost: (...args) => workspace['isCursorHost'](...args),
    get applicationGroup() {
      return workspace['applicationGroup']
    },
    get sourceUri() {
      return workspace['sourceUri']
    },
    studyPanePositions: (...args) => workspace['studyPanePositions'](...args),
    hasOwnedOutputTerminalInFirstGroup: (...args) =>
      workspace['outputTerminalColumn'].hasOwnedOutputTerminalInFirstGroup(
        ...args,
      ),
    isKnownMainEditorGroup: (...args) =>
      workspace['outputTerminalColumn'].isKnownMainEditorGroup(...args),
    get diagnostics() {
      return workspace['diagnostics']
    },
    sanitizeRefusalGroups: (...args) =>
      workspace['placementReport'].sanitizeRefusalGroups(...args),
    refusalGroupViews: (...args) =>
      workspace['placementReport'].refusalGroupViews(...args),
    sanitizeRefusalNotes: (...args) =>
      workspace['placementReport'].sanitizeRefusalNotes(...args),
    get placementEvents() {
      return workspace['placementEvents']
    },
  }
}
