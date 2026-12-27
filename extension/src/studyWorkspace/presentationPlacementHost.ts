import type { StudyWorkspace } from '../studyWorkspace'

/**
 * What {@link PresentationPlacement} reads, writes and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live {@link StudyWorkspace} member at call time, so a test that replaces a workspace member is seen by the part. Built by {@link createPresentationPlacementHost}.
 */
export interface PresentationPlacementHost {
  readonly isCodebookPaneInput: StudyWorkspace['isCodebookPaneInput']
  readonly isOwnPaneOrSourceTab: StudyWorkspace['isOwnPaneOrSourceTab']
  readonly showWithinPlacement: StudyWorkspace['showWithinPlacement']
  readonly yieldFocusToLearner: StudyWorkspace['yieldFocusToLearner']
  armedSourceShowEcho: StudyWorkspace['armedSourceShowEcho']
  readonly showTextDocumentNoted: StudyWorkspace['showTextDocumentNoted']
  sourceGroup: StudyWorkspace['sourceGroup']
  readonly editorGroupIdentities: StudyWorkspace['editorGroupIdentities']
  readonly sameEditorGroups: StudyWorkspace['sameEditorGroups']
  readonly panesStandAt: StudyWorkspace['panesStandAt']
  readonly revision: StudyWorkspace['revision']
  readonly sourceUri: StudyWorkspace['sourceUri']
  readonly retainPresentationPlacement: StudyWorkspace['retainPresentationPlacement']
  readonly withLayout: StudyWorkspace['withLayout']
  readonly contextPanel: StudyWorkspace['contextPanel']
  readonly app: StudyWorkspace['app']
  readonly studyPanePositions: StudyWorkspace['studyPanePositions']
  readonly assertPreviewsKept: StudyWorkspace['assertPreviewsKept']
  readonly readMainEditorGrid: StudyWorkspace['readMainEditorGrid']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  presentationEditorScope: StudyWorkspace['presentationEditorScope']
  readonly lifetime: StudyWorkspace['lifetime']
  layoutReceipt: StudyWorkspace['layoutReceipt']
  presentationMovedFocus: StudyWorkspace['presentationMovedFocus']
  readonly replacePresentationPanels: StudyWorkspace['replacePresentationPanels']
  readonly message: StudyWorkspace['message']
  readonly editorTabName: StudyWorkspace['editorTabName']
  readonly revealPane: StudyWorkspace['revealPane']
  readonly highlight: StudyWorkspace['highlight']
  repositoryLayoutRestored: StudyWorkspace['repositoryLayoutRestored']
  readonly errors: StudyWorkspace['errors']
}

/**
 * Gives {@link PresentationPlacement} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read, write and call the workspace's members by name.
 * @example
 * private readonly presentationPlacementHost = createPresentationPlacementHost(this)
 */
export function createPresentationPlacementHost(
  workspace: StudyWorkspace,
): PresentationPlacementHost {
  return {
    isCodebookPaneInput: (...args) => workspace['isCodebookPaneInput'](...args),
    isOwnPaneOrSourceTab: (...args) =>
      workspace['isOwnPaneOrSourceTab'](...args),
    showWithinPlacement: (...args): Promise<void> =>
      workspace['showWithinPlacement'](...args),
    yieldFocusToLearner: (...args): void =>
      workspace['yieldFocusToLearner'](...args),
    get armedSourceShowEcho() {
      return workspace['armedSourceShowEcho']
    },
    set armedSourceShowEcho(value) {
      workspace['armedSourceShowEcho'] = value
    },
    showTextDocumentNoted: (...args) =>
      workspace['showTextDocumentNoted'](...args),
    get sourceGroup() {
      return workspace['sourceGroup']
    },
    set sourceGroup(value) {
      workspace['sourceGroup'] = value
    },
    get editorGroupIdentities() {
      return workspace['editorGroupIdentities']
    },
    sameEditorGroups: (...args) => workspace['sameEditorGroups'](...args),
    panesStandAt: (...args) => workspace['panesStandAt'](...args),
    get revision() {
      return workspace['revision']
    },
    get sourceUri() {
      return workspace['sourceUri']
    },
    retainPresentationPlacement: (...args) =>
      workspace['retainPresentationPlacement'](...args),
    withLayout: (...args) => workspace['withLayout'](...args),
    get contextPanel() {
      return workspace['contextPanel']
    },
    get app() {
      return workspace['app']
    },
    studyPanePositions: (...args) => workspace['studyPanePositions'](...args),
    assertPreviewsKept: (...args): Promise<void> =>
      workspace['assertPreviewsKept'](...args),
    readMainEditorGrid: (...args) => workspace['readMainEditorGrid'](...args),
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    get presentationEditorScope() {
      return workspace['presentationEditorScope']
    },
    set presentationEditorScope(value) {
      workspace['presentationEditorScope'] = value
    },
    get lifetime() {
      return workspace['lifetime']
    },
    get layoutReceipt() {
      return workspace['layoutReceipt']
    },
    set layoutReceipt(value) {
      workspace['layoutReceipt'] = value
    },
    get presentationMovedFocus() {
      return workspace['presentationMovedFocus']
    },
    set presentationMovedFocus(value) {
      workspace['presentationMovedFocus'] = value
    },
    replacePresentationPanels: (...args): Promise<void> =>
      workspace['replacePresentationPanels'](...args),
    message: (...args) => workspace['message'](...args),
    editorTabName: (...args) => workspace['editorTabName'](...args),
    revealPane: (...args): void => workspace['revealPane'](...args),
    get highlight() {
      return workspace['highlight']
    },
    get repositoryLayoutRestored() {
      return workspace['repositoryLayoutRestored']
    },
    set repositoryLayoutRestored(value) {
      workspace['repositoryLayoutRestored'] = value
    },
    get errors() {
      return workspace['errors']
    },
  }
}
