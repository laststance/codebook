import type { StudyWorkspace } from '../studyWorkspace'

import type { MaximizedRead } from './maximizedRead'
import type { MeasurementBorrow } from './measurementBorrow'
import type { PauseKeyboard } from './pauseKeyboard'
import type { PlacementReport } from './placementReport'

/**
 * What {@link PreparationKeyboard} reads and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has no setter: the part writes only the fields it owns. Built by {@link createPreparationKeyboardHost}.
 */
export interface PreparationKeyboardHost {
  readonly returningCurrent: StudyWorkspace['returningCurrent']
  readonly contextPanel: StudyWorkspace['contextPanel']
  readonly retainForeignTabFocus: StudyWorkspace['retainForeignTabFocus']
  readonly capturePresentationFocus: StudyWorkspace['capturePresentationFocus']
  readonly knowsLearnersPlace: StudyWorkspace['knowsLearnersPlace']
  readonly owePreparationNotice: StudyWorkspace['owePreparationNotice']
  readonly isCodebooksSourceKeyboard: StudyWorkspace['isCodebooksSourceKeyboard']
  readonly focusPresentationPanel: StudyWorkspace['focusPresentationPanel']
  readonly hasActiveStudyPane: StudyWorkspace['hasActiveStudyPane']
  readonly namesAnotherEditorPartsTab: StudyWorkspace['namesAnotherEditorPartsTab']
  readonly chatFocusCommand: StudyWorkspace['chatFocusCommand']
  readonly runFocusReturnCommand: StudyWorkspace['runFocusReturnCommand']
  readonly tellPreparedApplicationKeyboard: StudyWorkspace['tellPreparedApplicationKeyboard']
  readonly workedInEditorJustNow: PauseKeyboard['workedInEditorJustNow']
  readonly reportsKeyboard: StudyWorkspace['reportsKeyboard']
  readonly isEditorsActivePane: StudyWorkspace['isEditorsActivePane']
  readonly learnerWorksInActiveEditor: PauseKeyboard['learnerWorksInActiveEditor']
  readonly learnerMovedToSource: StudyWorkspace['learnerMovedToSource']
  readonly app: StudyWorkspace['app']
  readonly mainEditorFocusBorrows: StudyWorkspace['mainEditorFocusBorrows']
  readonly applicationFocusBorrows: StudyWorkspace['applicationFocusBorrows']
  readonly activeTextEditorWithKeyboard: StudyWorkspace['activeTextEditorWithKeyboard']
  readonly learnerWorkedInEditorAtMs: StudyWorkspace['learnerWorkedInEditorAtMs']
  readonly firstGroupFrontAtBorrow: StudyWorkspace['firstGroupFrontAtBorrow']
  readonly sourceUri: StudyWorkspace['sourceUri']
  readonly applicationPreparationSource: StudyWorkspace['applicationPreparationSource']
  readonly textTabUri: StudyWorkspace['textTabUri']
  readonly retainPresentationPlacement: StudyWorkspace['retainPresentationPlacement']
  readonly revealPane: StudyWorkspace['revealPane']
  readonly hasMainEditorFocus: StudyWorkspace['hasMainEditorFocus']
  readonly isSoleMainGroupBesideOtherPart: MeasurementBorrow['isSoleMainGroupBesideOtherPart']
  readonly editorGroupIdentities: StudyWorkspace['editorGroupIdentities']
  readonly readingTabKey: MaximizedRead['readingTabKey']
  readonly webviewCloseRevisions: StudyWorkspace['webviewCloseRevisions']
  readonly hasSameNativeTab: PlacementReport['hasSameNativeTab']
}

/**
 * Gives {@link PreparationKeyboard} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly preparationKeyboard = new PreparationKeyboard(createPreparationKeyboardHost(this))
 */
export function createPreparationKeyboardHost(
  workspace: StudyWorkspace,
): PreparationKeyboardHost {
  return {
    get returningCurrent() {
      return workspace['returningCurrent']
    },
    get contextPanel() {
      return workspace['contextPanel']
    },
    retainForeignTabFocus: (...args) =>
      workspace['retainForeignTabFocus'](...args),
    capturePresentationFocus: (...args) =>
      workspace['capturePresentationFocus'](...args),
    knowsLearnersPlace: (...args) => workspace['knowsLearnersPlace'](...args),
    owePreparationNotice: (...args): void =>
      workspace['owePreparationNotice'](...args),
    isCodebooksSourceKeyboard: (...args) =>
      workspace['isCodebooksSourceKeyboard'](...args),
    focusPresentationPanel: (...args): Promise<void> =>
      workspace['focusPresentationPanel'](...args),
    hasActiveStudyPane: (...args) => workspace['hasActiveStudyPane'](...args),
    namesAnotherEditorPartsTab: (...args) =>
      workspace['namesAnotherEditorPartsTab'](...args),
    chatFocusCommand: (...args) => workspace['chatFocusCommand'](...args),
    runFocusReturnCommand: (...args) =>
      workspace['runFocusReturnCommand'](...args),
    tellPreparedApplicationKeyboard: (...args): void =>
      workspace['tellPreparedApplicationKeyboard'](...args),
    workedInEditorJustNow: (...args) =>
      workspace['pauseKeyboard'].workedInEditorJustNow(...args),
    reportsKeyboard: (...args) => workspace['reportsKeyboard'](...args),
    isEditorsActivePane: (...args) => workspace['isEditorsActivePane'](...args),
    learnerWorksInActiveEditor: (...args) =>
      workspace['pauseKeyboard'].learnerWorksInActiveEditor(...args),
    get learnerMovedToSource() {
      return workspace['learnerMovedToSource']
    },
    get app() {
      return workspace['app']
    },
    get mainEditorFocusBorrows() {
      return workspace['mainEditorFocusBorrows']
    },
    get applicationFocusBorrows() {
      return workspace['applicationFocusBorrows']
    },
    activeTextEditorWithKeyboard: (...args) =>
      workspace['activeTextEditorWithKeyboard'](...args),
    get learnerWorkedInEditorAtMs() {
      return workspace['learnerWorkedInEditorAtMs']
    },
    get firstGroupFrontAtBorrow() {
      return workspace['firstGroupFrontAtBorrow']
    },
    get sourceUri() {
      return workspace['sourceUri']
    },
    get applicationPreparationSource() {
      return workspace['applicationPreparationSource']
    },
    textTabUri: (...args) => workspace['textTabUri'](...args),
    retainPresentationPlacement: (...args) =>
      workspace['retainPresentationPlacement'](...args),
    revealPane: (...args): void => workspace['revealPane'](...args),
    hasMainEditorFocus: (...args) => workspace['hasMainEditorFocus'](...args),
    isSoleMainGroupBesideOtherPart: (...args) =>
      workspace['measurementBorrow'].isSoleMainGroupBesideOtherPart(...args),
    get editorGroupIdentities() {
      return workspace['editorGroupIdentities']
    },
    readingTabKey: (...args) =>
      workspace['maximizedRead'].readingTabKey(...args),
    get webviewCloseRevisions() {
      return workspace['webviewCloseRevisions']
    },
    hasSameNativeTab: (...args) =>
      workspace['placementReport'].hasSameNativeTab(...args),
  }
}
