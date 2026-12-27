import type { StudyWorkspace } from '../studyWorkspace'

import type { ApplicationEditorGroup } from './applicationEditorGroup'
import type { OutputTerminalColumn } from './outputTerminalColumn'
import type { PauseKeyboard } from './pauseKeyboard'
import type { PreparationKeyboard } from './preparationKeyboard'
import type { RunStopPreviews } from './runStopPreviews'

/**
 * What {@link RunStopFiles} reads and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has no setter: the part writes only the fields it owns. Built by {@link createRunStopFilesHost}.
 */
export interface RunStopFilesHost {
  readonly leftoverStopTabUris: StudyWorkspace['leftoverStopTabUris']
  readonly app: StudyWorkspace['app']
  readonly applicationFrontsItsGroup: StudyWorkspace['applicationFrontsItsGroup']
  readonly sessionsStoppedBehindApplication: StudyWorkspace['sessionsStoppedBehindApplication']
  readonly leaseId: StudyWorkspace['leaseId']
  readonly stopHandOver: StudyWorkspace['stopHandOver']
  readonly declaredRunStopFiles: StudyWorkspace['declaredRunStopFiles']
  readonly runStopPreviews: RunStopPreviews
  readonly uniqueApplicationTab: ApplicationEditorGroup['uniqueApplicationTab']
  readonly keepsKeyboardFromPane: StudyWorkspace['keepsKeyboardFromPane']
  readonly revealPane: StudyWorkspace['revealPane']
  readonly tellPaneTookKeyboard: PauseKeyboard['tellPaneTookKeyboard']
  readonly report: StudyWorkspace['report']
  readonly applicationGroup: StudyWorkspace['applicationGroup']
  readonly isCodebookPaneInput: StudyWorkspace['isCodebookPaneInput']
  readonly showTextDocumentNoted: StudyWorkspace['showTextDocumentNoted']
  readonly isCursorHost: StudyWorkspace['isCursorHost']
  readonly editorGroupIdentities: StudyWorkspace['editorGroupIdentities']
  readonly captureApplicationPreparationReturn: PreparationKeyboard['captureApplicationPreparationReturn']
  readonly readMainEditorGrid: StudyWorkspace['readMainEditorGrid']
  readonly isOnlyEditorPart: OutputTerminalColumn['isOnlyEditorPart']
  readonly retainPresentationPlacement: StudyWorkspace['retainPresentationPlacement']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly rememberApplicationGroup: StudyWorkspace['rememberApplicationGroup']
  readonly createPreparationFocusRestore: PreparationKeyboard['createPreparationFocusRestore']
  readonly keepMovedApplicationTab: StudyWorkspace['keepMovedApplicationTab']
  readonly focusOrCreateStopFileDestination: StudyWorkspace['focusOrCreateStopFileDestination']
  readonly waitForLateGroupActivation: StudyWorkspace['waitForLateGroupActivation']
  readonly chatPartHasKeyboard: PreparationKeyboard['chatPartHasKeyboard']
  readonly mainSourceGroupRightOf: OutputTerminalColumn['mainSourceGroupRightOf']
  readonly rememberOutputTerminalStopDestination: OutputTerminalColumn['rememberOutputTerminalStopDestination']
}

/**
 * Gives {@link RunStopFiles} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly runStopFiles = new RunStopFiles(createRunStopFilesHost(this))
 */
export function createRunStopFilesHost(
  workspace: StudyWorkspace,
): RunStopFilesHost {
  return {
    get leftoverStopTabUris() {
      return workspace['leftoverStopTabUris']
    },
    get app() {
      return workspace['app']
    },
    applicationFrontsItsGroup: (...args) =>
      workspace['applicationFrontsItsGroup'](...args),
    get sessionsStoppedBehindApplication() {
      return workspace['sessionsStoppedBehindApplication']
    },
    get leaseId() {
      return workspace['leaseId']
    },
    get stopHandOver() {
      return workspace['stopHandOver']
    },
    declaredRunStopFiles: (...args) =>
      workspace['declaredRunStopFiles'](...args),
    get runStopPreviews() {
      return workspace['runStopPreviews']
    },
    uniqueApplicationTab: (...args) =>
      workspace['applicationEditorGroup'].uniqueApplicationTab(...args),
    keepsKeyboardFromPane: (...args) =>
      workspace['keepsKeyboardFromPane'](...args),
    revealPane: (...args): void => workspace['revealPane'](...args),
    tellPaneTookKeyboard: (...args): void =>
      workspace['pauseKeyboard'].tellPaneTookKeyboard(...args),
    report: (...args): void => workspace['report'](...args),
    get applicationGroup() {
      return workspace['applicationGroup']
    },
    isCodebookPaneInput: (...args) => workspace['isCodebookPaneInput'](...args),
    showTextDocumentNoted: (...args) =>
      workspace['showTextDocumentNoted'](...args),
    isCursorHost: (...args) => workspace['isCursorHost'](...args),
    get editorGroupIdentities() {
      return workspace['editorGroupIdentities']
    },
    captureApplicationPreparationReturn: (...args) =>
      workspace['preparationKeyboard'].captureApplicationPreparationReturn(
        ...args,
      ),
    readMainEditorGrid: (...args) => workspace['readMainEditorGrid'](...args),
    isOnlyEditorPart: (...args) =>
      workspace['outputTerminalColumn'].isOnlyEditorPart(...args),
    retainPresentationPlacement: (...args) =>
      workspace['retainPresentationPlacement'](...args),
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    rememberApplicationGroup: (...args): void =>
      workspace['rememberApplicationGroup'](...args),
    createPreparationFocusRestore: (...args) =>
      workspace['preparationKeyboard'].createPreparationFocusRestore(...args),
    keepMovedApplicationTab: (...args): Promise<void> =>
      workspace['keepMovedApplicationTab'](...args),
    focusOrCreateStopFileDestination: (...args): Promise<void> =>
      workspace['focusOrCreateStopFileDestination'](...args),
    waitForLateGroupActivation: (...args): Promise<void> =>
      workspace['waitForLateGroupActivation'](...args),
    chatPartHasKeyboard: (...args) =>
      workspace['preparationKeyboard'].chatPartHasKeyboard(...args),
    mainSourceGroupRightOf: (...args) =>
      workspace['outputTerminalColumn'].mainSourceGroupRightOf(...args),
    rememberOutputTerminalStopDestination: (...args): void =>
      workspace['outputTerminalColumn'].rememberOutputTerminalStopDestination(
        ...args,
      ),
  }
}
