import type * as vscode from 'vscode'

import type { StudyWorkspace } from '../studyWorkspace'

import type { MeasurementBorrow } from './measurementBorrow'
import type { OutputTerminalColumn } from './outputTerminalColumn'
import type { PlacementReport } from './placementReport'
import type { PreparationKeyboard } from './preparationKeyboard'
import type { ReplayOpening } from './replayOpening'
import type { RunStopFiles } from './runStopFiles'

/**
 * What {@link MainEditorMeasurement} reads, writes and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live {@link StudyWorkspace} member at call time, so a test that replaces a workspace member is seen by the part. Built by {@link createMainEditorMeasurementHost}.
 */
export interface MainEditorMeasurementHost {
  readonly app: StudyWorkspace['app']
  readonly contextPanel: StudyWorkspace['contextPanel']
  readonly retainPresentationPlacement: StudyWorkspace['retainPresentationPlacement']
  readonly findGridMeasurementSourceBorrow: MeasurementBorrow['findGridMeasurementSourceBorrow']
  readonly refusalGroupViews: PlacementReport['refusalGroupViews']
  readonly isSoleMainGroupBesideOtherPart: MeasurementBorrow['isSoleMainGroupBesideOtherPart']
  readonly hasMainEditorFocus: StudyWorkspace['hasMainEditorFocus']
  readonly isFirstGroupEditorOf: PreparationKeyboard['isFirstGroupEditorOf']
  readonly viewColumnOf: RunStopFiles['viewColumnOf']
  readonly holdsOnlyChatsBeyond: MeasurementBorrow['holdsOnlyChatsBeyond']
  mainEditorFocusBorrows: StudyWorkspace['mainEditorFocusBorrows']
  firstGroupFrontAtBorrow: StudyWorkspace['firstGroupFrontAtBorrow']
  borrowedSourceAtMeasurement: StudyWorkspace['borrowedSourceAtMeasurement']
  readonly noteBorrowedMeasurementSource: StudyWorkspace['noteBorrowedMeasurementSource']
  readonly showTextDocumentNoted: StudyWorkspace['showTextDocumentNoted']
  readonly isSourceBorrowPreviewTab: MeasurementBorrow['isSourceBorrowPreviewTab']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly assertKeyboardMayMove: ReplayOpening['assertKeyboardMayMove']
  readonly frontTabOfFirstGroup: PreparationKeyboard['frontTabOfFirstGroup']
  readonly yieldFocusToLearner: StudyWorkspace['yieldFocusToLearner']
  readonly isCodebookPaneInput: StudyWorkspace['isCodebookPaneInput']
  readonly isCapturedSourceInput: StudyWorkspace['isCapturedSourceInput']
  readonly editorTabName: StudyWorkspace['editorTabName']
  readonly tellUnreportedEditorFocus: MeasurementBorrow['tellUnreportedEditorFocus']
  readonly revealPane: StudyWorkspace['revealPane']
  readonly assertBorrowedSourceInMeasuredGrid: MeasurementBorrow['assertBorrowedSourceInMeasuredGrid']
  readonly textEditorColumnOf: MeasurementBorrow['textEditorColumnOf']
  readonly giveKeyboardBackBeyondMainEditor: StudyWorkspace['giveKeyboardBackBeyondMainEditor']
  mainEditorFocusReturns: StudyWorkspace['mainEditorFocusReturns']
  readonly showBorrowedTextEditorAgain: MeasurementBorrow['showBorrowedTextEditorAgain']
  readonly keepPreviewTabs: StudyWorkspace['keepPreviewTabs']
  readonly keepPreviewsForPanes: StudyWorkspace['keepPreviewsForPanes']
  readonly layoutReceipt: StudyWorkspace['layoutReceipt']
  readonly sameEditorGroups: StudyWorkspace['sameEditorGroups']
  readonly isActiveTextEditorInFrontOfGroup: MeasurementBorrow['isActiveTextEditorInFrontOfGroup']
  readonly rememberKnownMainEditorGroups: OutputTerminalColumn['rememberKnownMainEditorGroups']
}

/**
 * Gives {@link MainEditorMeasurement} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read, write and call the workspace's members by name.
 * @example
 * private readonly mainEditorMeasurementHost = createMainEditorMeasurementHost(this)
 */
export function createMainEditorMeasurementHost(
  workspace: StudyWorkspace,
): MainEditorMeasurementHost {
  return {
    get app() {
      return workspace['app']
    },
    get contextPanel() {
      return workspace['contextPanel']
    },
    retainPresentationPlacement: (...args) =>
      workspace['retainPresentationPlacement'](...args),
    findGridMeasurementSourceBorrow: (...args) =>
      workspace['measurementBorrow'].findGridMeasurementSourceBorrow(...args),
    refusalGroupViews: (...args) =>
      workspace['placementReport'].refusalGroupViews(...args),
    isSoleMainGroupBesideOtherPart: (...args) =>
      workspace['measurementBorrow'].isSoleMainGroupBesideOtherPart(...args),
    hasMainEditorFocus: (...args) => workspace['hasMainEditorFocus'](...args),
    isFirstGroupEditorOf: (...args) =>
      workspace['preparationKeyboard'].isFirstGroupEditorOf(...args),
    viewColumnOf: (...args) => workspace['runStopFiles'].viewColumnOf(...args),
    holdsOnlyChatsBeyond: (...args) =>
      workspace['measurementBorrow'].holdsOnlyChatsBeyond(...args),
    get mainEditorFocusBorrows() {
      return workspace['mainEditorFocusBorrows']
    },
    set mainEditorFocusBorrows(value) {
      workspace['mainEditorFocusBorrows'] = value
    },
    get firstGroupFrontAtBorrow() {
      return workspace['firstGroupFrontAtBorrow']
    },
    set firstGroupFrontAtBorrow(value) {
      workspace['firstGroupFrontAtBorrow'] = value
    },
    get borrowedSourceAtMeasurement() {
      return workspace['borrowedSourceAtMeasurement']
    },
    set borrowedSourceAtMeasurement(value) {
      workspace['borrowedSourceAtMeasurement'] = value
    },
    noteBorrowedMeasurementSource: (...args): void =>
      workspace['noteBorrowedMeasurementSource'](...args),
    showTextDocumentNoted: (...args) =>
      workspace['showTextDocumentNoted'](...args),
    isSourceBorrowPreviewTab: (...args) =>
      workspace['measurementBorrow'].isSourceBorrowPreviewTab(...args),
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    assertKeyboardMayMove: (...args): void =>
      workspace['replayOpening'].assertKeyboardMayMove(...args),
    frontTabOfFirstGroup: (...args) =>
      workspace['preparationKeyboard'].frontTabOfFirstGroup(...args),
    yieldFocusToLearner: (...args): void =>
      workspace['yieldFocusToLearner'](...args),
    isCodebookPaneInput: (...args) => workspace['isCodebookPaneInput'](...args),
    isCapturedSourceInput: (input): input is vscode.TabInputText =>
      workspace['isCapturedSourceInput'](input),
    editorTabName: (...args) => workspace['editorTabName'](...args),
    tellUnreportedEditorFocus: (...args) =>
      workspace['measurementBorrow'].tellUnreportedEditorFocus(...args),
    revealPane: (...args): void => workspace['revealPane'](...args),
    assertBorrowedSourceInMeasuredGrid: (...args): void =>
      workspace['measurementBorrow'].assertBorrowedSourceInMeasuredGrid(
        ...args,
      ),
    textEditorColumnOf: (...args) =>
      workspace['measurementBorrow'].textEditorColumnOf(...args),
    giveKeyboardBackBeyondMainEditor: (...args): Promise<void> =>
      workspace['giveKeyboardBackBeyondMainEditor'](...args),
    get mainEditorFocusReturns() {
      return workspace['mainEditorFocusReturns']
    },
    set mainEditorFocusReturns(value) {
      workspace['mainEditorFocusReturns'] = value
    },
    showBorrowedTextEditorAgain: (...args) =>
      workspace['measurementBorrow'].showBorrowedTextEditorAgain(...args),
    keepPreviewTabs: (...args): Promise<void> =>
      workspace['keepPreviewTabs'](...args),
    keepPreviewsForPanes: (...args): Promise<void> =>
      workspace['keepPreviewsForPanes'](...args),
    get layoutReceipt() {
      return workspace['layoutReceipt']
    },
    sameEditorGroups: (...args) => workspace['sameEditorGroups'](...args),
    isActiveTextEditorInFrontOfGroup: (...args) =>
      workspace['measurementBorrow'].isActiveTextEditorInFrontOfGroup(...args),
    rememberKnownMainEditorGroups: (...args): void =>
      workspace['outputTerminalColumn'].rememberKnownMainEditorGroups(...args),
  }
}
