import * as vscode from 'vscode'

import {
  CHAT_OPEN_DECLINED_REASON,
  CHAT_OPEN_WAITS_MESSAGE,
  OPEN_REPLAY_ACTION,
} from '../constants'
import { StudyError } from '../errors'
import { editorLayoutGroupCount } from '../utils/editorLayoutGroupCount'
import { showPlainNotice } from '../utils/showPlainNotice'
import { untilAborted } from '../utils/untilAborted'
import { untilWindowFocus } from '../utils/untilWindowFocus'

import type { ReplayOpeningHost } from './replayOpeningHost'

/** What a chat's open asks of the workspace before it places its replay. */
type ChatOpenPlaceHost = Pick<
  ReplayOpeningHost,
  'applicationGroup' | 'executeEditorCommand' | 'isOnlyEditorPart'
>

/**
 * Says whether placing the replay would take the learner's keyboard: a window without an Application group gets a new editor group at the left, and the editor adds one only beside its active group, which only a focus command can change ({@link StudyWorkspace.focusApplicationSourceGroup}).
 * No API tells where the keyboard is, so it can be in a commit message in Source Control, and the next letters would be lost.
 * @returns `false` with that group, and where the first group is the active one of the only editor part.
 */
async function takesKeyboard(host: ChatOpenPlaceHost): Promise<boolean> {
  if (host.applicationGroup?.layout) return false
  const mainGroupCount = editorLayoutGroupCount(
    await host.executeEditorCommand<unknown>('vscode.getEditorLayout'),
  )
  const isFirstGroupActive =
    vscode.window.tabGroups.activeTabGroup.viewColumn === vscode.ViewColumn.One
  return !(
    isFirstGroupActive &&
    mainGroupCount !== undefined &&
    host.isOnlyEditorPart(mainGroupCount)
  )
}

/**
 * Lets the learner decide when a replay that their chat opens would take the keyboard: it waits, without a limit, until they press **Open Replay** in a notice. Called by {@link ReplayOpening.loadPlayback} for a chat's open, before anything of the window changes.
 * A learner in another window or program is asked once they are back: the replay would be placed then, under their first letters.
 * @param host - The workspace.
 * @param signal - The load's cancellation: a newer open, a run or a Close ends the wait.
 * @returns `true` once the learner pressed; `false` when no key can be lost, and nobody was asked.
 * @throws {@link CHAT_OPEN_DECLINED_REASON} when they closed the notice, and the cancellation's reason.
 * @example await letLearnerPlaceReplay(this.host, signal) // => false beside the Application pane of the run the chat has just explained
 */
export async function letLearnerPlaceReplay(
  host: ChatOpenPlaceHost,
  signal: AbortSignal,
): Promise<boolean> {
  if (host.applicationGroup?.layout) return false
  await untilWindowFocus(vscode.window, signal)
  signal.throwIfAborted()
  if (!(await takesKeyboard(host))) return false
  signal.throwIfAborted()
  const choice = await untilAborted(
    Promise.resolve(
      showPlainNotice(
        vscode.window,
        'information',
        CHAT_OPEN_WAITS_MESSAGE,
        OPEN_REPLAY_ACTION,
      ),
    ),
    signal,
  )
  if (choice !== OPEN_REPLAY_ACTION)
    throw new StudyError('PRESENTATION_UNAVAILABLE', CHAT_OPEN_DECLINED_REASON)
  return true
}
