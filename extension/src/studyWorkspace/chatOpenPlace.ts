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
  'app' | 'applicationGroup' | 'executeEditorCommand' | 'isOnlyEditorPart'
>

/**
 * Says whether a replay has its place already: an Application pane that stands in its editor group. The group of a pane the learner closed is no place: a new one is made.
 * @param host - The workspace.
 * @example hasReplayPlace(host) // => true beside the Application pane of the run the chat has just explained
 */
const hasReplayPlace = ({
  app,
  applicationGroup,
}: Pick<ChatOpenPlaceHost, 'app' | 'applicationGroup'>): boolean =>
  app !== undefined && applicationGroup?.layout !== undefined

/**
 * Says whether placing the replay would take the learner's keyboard: a window without an Application group gets a new editor group at the left, and the editor adds one only beside its active group, which only a focus command can change ({@link StudyWorkspace.focusApplicationSourceGroup}).
 * No API tells where the keyboard is, so it can be in a commit message in Source Control, and the next letters would be lost.
 * @returns `false` with that group, and where the first group is the active one of the only editor part.
 */
async function takesKeyboard(host: ChatOpenPlaceHost): Promise<boolean> {
  if (hasReplayPlace(host)) return false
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
 * Lets the learner decide when a replay that their chat opens would take the keyboard: it waits, without a limit, until they press **Open Replay** in a notice ({@link askToPlaceReplay}). Called by {@link ReplayOpening.loadPlayback} for a chat's open, before anything of the window changes.
 * It sees the window as it is now. The learner can go to another editor group while the recording loads, so {@link ReplayOpening.assertKeyboardMayMove} looks again right before the keyboard is taken.
 * A learner in another window or program is asked once they are back: the replay would be placed then, under their first letters.
 * @param host - The workspace.
 * @param signal - The load's cancellation: a newer open, a run or a Close ends the wait.
 * @returns `true` once the learner pressed; `false` when no key can be lost, and nobody was asked.
 * @throws What {@link askToPlaceReplay} throws.
 * @example await letLearnerPlaceReplay(this.host, signal) // => false beside the Application pane of the run the chat has just explained
 */
export async function letLearnerPlaceReplay(
  host: ChatOpenPlaceHost,
  signal: AbortSignal,
): Promise<boolean> {
  if (hasReplayPlace(host)) return false
  await untilWindowFocus(vscode.window, signal)
  signal.throwIfAborted()
  if (!(await takesKeyboard(host))) return false
  await askToPlaceReplay(signal)
  return true
}

/**
 * Asks the learner for the press that lets their chat's replay take the keyboard, and waits for it without a limit; called by {@link letLearnerPlaceReplay} before the load, and by {@link ReplayOpening.withLearnersPress} for a load that met the need only on its way.
 * @param signal - The load's cancellation: a newer open, a run or a Close ends the wait.
 * @returns Once the learner pressed **Open Replay**.
 * @throws {@link CHAT_OPEN_DECLINED_REASON} when they closed the notice, and the cancellation's reason.
 * @example await askToPlaceReplay(signal)
 */
export async function askToPlaceReplay(signal: AbortSignal): Promise<void> {
  await untilWindowFocus(vscode.window, signal)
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
}
