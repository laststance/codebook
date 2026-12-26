import type { StudyWorkspace } from '../studyWorkspace'

/**
 * What {@link PauseKeyboard} reads and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. It has no setter: the part writes only the fields it owns. Built by {@link createPauseKeyboardHost}.
 */
export interface PauseKeyboardHost {
  readonly followedSessions: StudyWorkspace['followedSessions']
  readonly sessionsWentOnAtMs: StudyWorkspace['sessionsWentOnAtMs']
  readonly sourceUri: StudyWorkspace['sourceUri']
  readonly pendingSourceDisplay: StudyWorkspace['pendingSourceDisplay']
  readonly lifetime: StudyWorkspace['lifetime']
  readonly isRenderSuperseded: StudyWorkspace['isRenderSuperseded']
  readonly hasActiveStudyPane: StudyWorkspace['hasActiveStudyPane']
  readonly frameCameWithStop: StudyWorkspace['frameCameWithStop']
  readonly learnerChoseEditorAtFrame: StudyWorkspace['learnerChoseEditorAtFrame']
  readonly learnerWorkedInEditorAtMs: StudyWorkspace['learnerWorkedInEditorAtMs']
  readonly keyboardOutsideEditors: StudyWorkspace['keyboardOutsideEditors']
  readonly viewport: StudyWorkspace['viewport']
  readonly recordingActive: StudyWorkspace['recordingActive']
  readonly returnsKeyboardToChatAtPause: StudyWorkspace['returnsKeyboardToChatAtPause']
  readonly stopHandOver: StudyWorkspace['stopHandOver']
  readonly announcedStops: StudyWorkspace['announcedStops']
  readonly showTextDocumentNoted: StudyWorkspace['showTextDocumentNoted']
}

/**
 * Gives {@link PauseKeyboard} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly pauseKeyboard = new PauseKeyboard(createPauseKeyboardHost(this))
 */
export function createPauseKeyboardHost(
  workspace: StudyWorkspace,
): PauseKeyboardHost {
  return {
    get followedSessions() {
      return workspace['followedSessions']
    },
    get sessionsWentOnAtMs() {
      return workspace['sessionsWentOnAtMs']
    },
    get sourceUri() {
      return workspace['sourceUri']
    },
    get pendingSourceDisplay() {
      return workspace['pendingSourceDisplay']
    },
    get lifetime() {
      return workspace['lifetime']
    },
    isRenderSuperseded: (...args) => workspace['isRenderSuperseded'](...args),
    hasActiveStudyPane: (...args) => workspace['hasActiveStudyPane'](...args),
    get frameCameWithStop() {
      return workspace['frameCameWithStop']
    },
    get learnerChoseEditorAtFrame() {
      return workspace['learnerChoseEditorAtFrame']
    },
    get learnerWorkedInEditorAtMs() {
      return workspace['learnerWorkedInEditorAtMs']
    },
    get keyboardOutsideEditors() {
      return workspace['keyboardOutsideEditors']
    },
    get viewport() {
      return workspace['viewport']
    },
    get recordingActive() {
      return workspace['recordingActive']
    },
    returnsKeyboardToChatAtPause: (...args) =>
      workspace['returnsKeyboardToChatAtPause'](...args),
    get stopHandOver() {
      return workspace['stopHandOver']
    },
    get announcedStops() {
      return workspace['announcedStops']
    },
    showTextDocumentNoted: (...args) =>
      workspace['showTextDocumentNoted'](...args),
  }
}
