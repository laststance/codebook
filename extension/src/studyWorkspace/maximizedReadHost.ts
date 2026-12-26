import type { StudyWorkspace } from '../studyWorkspace'

/**
 * What {@link MaximizedRead} reads and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has no setter: the part writes only the fields it owns. Built by {@link createMaximizedReadHost}.
 */
export interface MaximizedReadHost {
  readonly readEditorLayout: StudyWorkspace['readEditorLayout']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly hasMainEditorFocus: StudyWorkspace['hasMainEditorFocus']
  readonly maximizedByRead: StudyWorkspace['maximizedByRead']
  readonly beginReadingMaximized: StudyWorkspace['beginReadingMaximized']
  readonly expandKeepingGroupSizes: StudyWorkspace['expandKeepingGroupSizes']
  readonly layoutBeforeReading: StudyWorkspace['layoutBeforeReading']
  readonly giveGroupSizesBackAfterExpand: StudyWorkspace['giveGroupSizesBackAfterExpand']
  readonly groupSizesBeforeExpand: StudyWorkspace['groupSizesBeforeExpand']
  readonly knowsLearnersPlace: StudyWorkspace['knowsLearnersPlace']
  readonly app: StudyWorkspace['app']
  readonly contextPanel: StudyWorkspace['contextPanel']
  readonly studyPanePositions: StudyWorkspace['studyPanePositions']
  readonly sourceReady: StudyWorkspace['sourceReady']
  readonly sourceUri: StudyWorkspace['sourceUri']
  readonly trackFocusedStudyPane: StudyWorkspace['trackFocusedStudyPane']
  readonly showTextDocumentNoted: StudyWorkspace['showTextDocumentNoted']
  readonly renderSelection: StudyWorkspace['renderSelection']
  readonly revealPane: StudyWorkspace['revealPane']
  readonly isCodebookPaneInput: StudyWorkspace['isCodebookPaneInput']
  readonly editorGroupIdentities: StudyWorkspace['editorGroupIdentities']
}

/**
 * Gives {@link MaximizedRead} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly maximizedRead = new MaximizedRead(createMaximizedReadHost(this))
 */
export function createMaximizedReadHost(
  workspace: StudyWorkspace,
): MaximizedReadHost {
  return {
    readEditorLayout: (...args) => workspace['readEditorLayout'](...args),
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    hasMainEditorFocus: (...args) => workspace['hasMainEditorFocus'](...args),
    get maximizedByRead() {
      return workspace['maximizedByRead']
    },
    beginReadingMaximized: (...args): Promise<void> =>
      workspace['beginReadingMaximized'](...args),
    expandKeepingGroupSizes: (...args): Promise<void> =>
      workspace['expandKeepingGroupSizes'](...args),
    get layoutBeforeReading() {
      return workspace['layoutBeforeReading']
    },
    giveGroupSizesBackAfterExpand: (...args): Promise<void> =>
      workspace['giveGroupSizesBackAfterExpand'](...args),
    get groupSizesBeforeExpand() {
      return workspace['groupSizesBeforeExpand']
    },
    knowsLearnersPlace: (...args) => workspace['knowsLearnersPlace'](...args),
    get app() {
      return workspace['app']
    },
    get contextPanel() {
      return workspace['contextPanel']
    },
    studyPanePositions: (...args) => workspace['studyPanePositions'](...args),
    sourceReady: (...args) => workspace['sourceReady'](...args),
    get sourceUri() {
      return workspace['sourceUri']
    },
    trackFocusedStudyPane: (...args) =>
      workspace['trackFocusedStudyPane'](...args),
    showTextDocumentNoted: (...args) =>
      workspace['showTextDocumentNoted'](...args),
    renderSelection: (...args): Promise<void> =>
      workspace['renderSelection'](...args),
    revealPane: (...args): void => workspace['revealPane'](...args),
    isCodebookPaneInput: (...args) => workspace['isCodebookPaneInput'](...args),
    get editorGroupIdentities() {
      return workspace['editorGroupIdentities']
    },
  }
}
