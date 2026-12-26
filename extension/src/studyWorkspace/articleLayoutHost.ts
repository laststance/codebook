import type { StudyWorkspace } from '../studyWorkspace'

/**
 * What {@link ArticleLayout} reads and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has no setter: the part writes only the fields it owns. Built by {@link createArticleLayoutHost}.
 */
export interface ArticleLayoutHost {
  readonly mainEditorFocusBorrows: StudyWorkspace['mainEditorFocusBorrows']
  readonly mainEditorFocusReturns: StudyWorkspace['mainEditorFocusReturns']
  readonly retainForeignTabFocus: StudyWorkspace['retainForeignTabFocus']
  readonly app: StudyWorkspace['app']
  readonly contextPanel: StudyWorkspace['contextPanel']
  readonly assertPresentationIdle: StudyWorkspace['assertPresentationIdle']
  readonly repositoryLayoutOrigin: StudyWorkspace['repositoryLayoutOrigin']
  readonly restoreRepositoryLayout: StudyWorkspace['restoreRepositoryLayout']
  readonly opened: StudyWorkspace['opened']
  readonly layoutReceipt: StudyWorkspace['layoutReceipt']
  readonly initialize: StudyWorkspace['initialize']
  readonly installReaders: StudyWorkspace['installReaders']
  readonly withLayout: StudyWorkspace['withLayout']
  readonly hasLearnerChange: StudyWorkspace['hasLearnerChange']
  readonly isLayoutEntryCurrent: StudyWorkspace['isLayoutEntryCurrent']
  readonly arrange: StudyWorkspace['arrange']
  readonly readMainEditorGrid: StudyWorkspace['readMainEditorGrid']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly applicationGroup: StudyWorkspace['applicationGroup']
  readonly editorGroupIdentities: StudyWorkspace['editorGroupIdentities']
  readonly isCodebookPaneInput: StudyWorkspace['isCodebookPaneInput']
  readonly sameEditorGroups: StudyWorkspace['sameEditorGroups']
  readonly sameStudyPanePositions: StudyWorkspace['sameStudyPanePositions']
  readonly hasComposition: StudyWorkspace['hasComposition']
  readonly studyLayout: StudyWorkspace['studyLayout']
  readonly lifetime: StudyWorkspace['lifetime']
  readonly readerOpenNumber: StudyWorkspace['readerOpenNumber']
  readonly viewport: StudyWorkspace['viewport']
  readonly replayViewport: StudyWorkspace['replayViewport']
  readonly leaseId: StudyWorkspace['leaseId']
  readonly repositoryLayoutRestored: StudyWorkspace['repositoryLayoutRestored']
  readonly assertLifetime: StudyWorkspace['assertLifetime']
  readonly takeUpStudyLayout: StudyWorkspace['takeUpStudyLayout']
  readonly parkApplicationForRepository: StudyWorkspace['parkApplicationForRepository']
  readonly repositoryOrigin: StudyWorkspace['repositoryOrigin']
  readonly studyReceiptToLeave: StudyWorkspace['studyReceiptToLeave']
  readonly studyPanePositions: StudyWorkspace['studyPanePositions']
}

/**
 * Gives {@link ArticleLayout} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly articleLayout = new ArticleLayout(createArticleLayoutHost(this))
 */
export function createArticleLayoutHost(
  workspace: StudyWorkspace,
): ArticleLayoutHost {
  return {
    get mainEditorFocusBorrows() {
      return workspace['mainEditorFocusBorrows']
    },
    get mainEditorFocusReturns() {
      return workspace['mainEditorFocusReturns']
    },
    retainForeignTabFocus: (...args) =>
      workspace['retainForeignTabFocus'](...args),
    get app() {
      return workspace['app']
    },
    get contextPanel() {
      return workspace['contextPanel']
    },
    assertPresentationIdle: (...args): void =>
      workspace['assertPresentationIdle'](...args),
    get repositoryLayoutOrigin() {
      return workspace['repositoryLayoutOrigin']
    },
    restoreRepositoryLayout: (...args): Promise<void> =>
      workspace['restoreRepositoryLayout'](...args),
    get opened() {
      return workspace['opened']
    },
    get layoutReceipt() {
      return workspace['layoutReceipt']
    },
    initialize: (...args): Promise<void> => workspace['initialize'](...args),
    installReaders: (...args): void => workspace['installReaders'](...args),
    withLayout: (...args) => workspace['withLayout'](...args),
    hasLearnerChange: (...args) => workspace['hasLearnerChange'](...args),
    isLayoutEntryCurrent: (...args) =>
      workspace['isLayoutEntryCurrent'](...args),
    arrange: (...args): Promise<void> => workspace['arrange'](...args),
    readMainEditorGrid: (...args) => workspace['readMainEditorGrid'](...args),
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    get applicationGroup() {
      return workspace['applicationGroup']
    },
    get editorGroupIdentities() {
      return workspace['editorGroupIdentities']
    },
    isCodebookPaneInput: (...args) => workspace['isCodebookPaneInput'](...args),
    sameEditorGroups: (...args) => workspace['sameEditorGroups'](...args),
    sameStudyPanePositions: (...args) =>
      workspace['sameStudyPanePositions'](...args),
    hasComposition: (...args) => workspace['hasComposition'](...args),
    studyLayout: (...args) => workspace['studyLayout'](...args),
    get lifetime() {
      return workspace['lifetime']
    },
    get readerOpenNumber() {
      return workspace['readerOpenNumber']
    },
    get viewport() {
      return workspace['viewport']
    },
    get replayViewport() {
      return workspace['replayViewport']
    },
    get leaseId() {
      return workspace['leaseId']
    },
    get repositoryLayoutRestored() {
      return workspace['repositoryLayoutRestored']
    },
    assertLifetime: (...args): void => workspace['assertLifetime'](...args),
    takeUpStudyLayout: (...args) => workspace['takeUpStudyLayout'](...args),
    parkApplicationForRepository: (...args) =>
      workspace['parkApplicationForRepository'](...args),
    get repositoryOrigin() {
      return workspace['repositoryOrigin']
    },
    studyReceiptToLeave: (...args) => workspace['studyReceiptToLeave'](...args),
    studyPanePositions: (...args) => workspace['studyPanePositions'](...args),
  }
}
