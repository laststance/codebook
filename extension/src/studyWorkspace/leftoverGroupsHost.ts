import type { StudyWorkspace } from '../studyWorkspace'

import type { OutputTerminalColumn } from './outputTerminalColumn'
import type { PauseKeyboard } from './pauseKeyboard'
import type { PreparationKeyboard } from './preparationKeyboard'
import type { ReplayOpening } from './replayOpening'

/**
 * What {@link LeftoverGroups} reads and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has no setter: the part writes only the fields it owns. Built by {@link createLeftoverGroupsHost}.
 */
export interface LeftoverGroupsHost {
  readonly findTabGroupByIdentity: OutputTerminalColumn['findTabGroupByIdentity']
  readonly layoutReceipt: StudyWorkspace['layoutReceipt']
  readonly editorGroupIdentities: StudyWorkspace['editorGroupIdentities']
  readonly sourceDerivedGroup: StudyWorkspace['sourceDerivedGroup']
  readonly isCreatedContextGroup: StudyWorkspace['isCreatedContextGroup']
  readonly context: StudyWorkspace['context']
  readonly controls: StudyWorkspace['controls']
  readonly withLayout: StudyWorkspace['withLayout']
  readonly whilePlacing: StudyWorkspace['whilePlacing']
  readonly opened: StudyWorkspace['opened']
  readonly applicationGroup: StudyWorkspace['applicationGroup']
  readonly diagnostics: StudyWorkspace['diagnostics']
  readonly privateRoots: StudyWorkspace['privateRoots']
  readonly leftoverTabs: StudyWorkspace['leftoverTabs']
  readonly executeEditorCommand: StudyWorkspace['executeEditorCommand']
  readonly assertKeyboardMayMove: ReplayOpening['assertKeyboardMayMove']
  readonly isOnlyEditorPart: OutputTerminalColumn['isOnlyEditorPart']
  readonly readEditorLayout: StudyWorkspace['readEditorLayout']
  readonly listsOnlyMainGroups: OutputTerminalColumn['listsOnlyMainGroups']
  readonly closeLeftoverAsIssuedRemoval: StudyWorkspace['closeLeftoverAsIssuedRemoval']
  readonly noteLoneColumnOfRecord: StudyWorkspace['noteLoneColumnOfRecord']
  readonly retainForeignTabFocus: StudyWorkspace['retainForeignTabFocus']
  readonly isLayoutEntryCurrent: StudyWorkspace['isLayoutEntryCurrent']
  readonly retireProvenLeftoverGroup: StudyWorkspace['retireProvenLeftoverGroup']
  readonly activeTextEditorWithKeyboard: StudyWorkspace['activeTextEditorWithKeyboard']
  readonly tabIdentity: PreparationKeyboard['tabIdentity']
  readonly groupOfKeyboardEditor: StudyWorkspace['groupOfKeyboardEditor']
  readonly textTabUri: StudyWorkspace['textTabUri']
  readonly isLearnersEditor: PauseKeyboard['isLearnersEditor']
  readonly textTabIdentity: PreparationKeyboard['textTabIdentity']
}

/**
 * Gives {@link LeftoverGroups} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly leftoverGroups = new LeftoverGroups(createLeftoverGroupsHost(this))
 */
export function createLeftoverGroupsHost(
  workspace: StudyWorkspace,
): LeftoverGroupsHost {
  return {
    findTabGroupByIdentity: (...args) =>
      workspace['outputTerminalColumn'].findTabGroupByIdentity(...args),
    get layoutReceipt() {
      return workspace['layoutReceipt']
    },
    get editorGroupIdentities() {
      return workspace['editorGroupIdentities']
    },
    get sourceDerivedGroup() {
      return workspace['sourceDerivedGroup']
    },
    isCreatedContextGroup: (...args) =>
      workspace['isCreatedContextGroup'](...args),
    get context() {
      return workspace['context']
    },
    get controls() {
      return workspace['controls']
    },
    withLayout: (...args) => workspace['withLayout'](...args),
    whilePlacing: (...args) => workspace['whilePlacing'](...args),
    get opened() {
      return workspace['opened']
    },
    get applicationGroup() {
      return workspace['applicationGroup']
    },
    get diagnostics() {
      return workspace['diagnostics']
    },
    privateRoots: (...args) => workspace['privateRoots'](...args),
    leftoverTabs: (...args) => workspace['leftoverTabs'](...args),
    executeEditorCommand: (...args) =>
      workspace['executeEditorCommand'](...args),
    assertKeyboardMayMove: (...args): void =>
      workspace['replayOpening'].assertKeyboardMayMove(...args),
    isOnlyEditorPart: (...args) =>
      workspace['outputTerminalColumn'].isOnlyEditorPart(...args),
    readEditorLayout: (...args) => workspace['readEditorLayout'](...args),
    listsOnlyMainGroups: (...args) =>
      workspace['outputTerminalColumn'].listsOnlyMainGroups(...args),
    closeLeftoverAsIssuedRemoval: (...args): Promise<void> =>
      workspace['closeLeftoverAsIssuedRemoval'](...args),
    noteLoneColumnOfRecord: (...args): void =>
      workspace['noteLoneColumnOfRecord'](...args),
    retainForeignTabFocus: (...args) =>
      workspace['retainForeignTabFocus'](...args),
    isLayoutEntryCurrent: (...args) =>
      workspace['isLayoutEntryCurrent'](...args),
    retireProvenLeftoverGroup: (...args) =>
      workspace['retireProvenLeftoverGroup'](...args),
    activeTextEditorWithKeyboard: (...args) =>
      workspace['activeTextEditorWithKeyboard'](...args),
    tabIdentity: (...args) =>
      workspace['preparationKeyboard'].tabIdentity(...args),
    groupOfKeyboardEditor: (...args) =>
      workspace['groupOfKeyboardEditor'](...args),
    textTabUri: (...args) => workspace['textTabUri'](...args),
    isLearnersEditor: (...args) =>
      workspace['pauseKeyboard'].isLearnersEditor(...args),
    textTabIdentity: (...args) =>
      workspace['preparationKeyboard'].textTabIdentity(...args),
  }
}
