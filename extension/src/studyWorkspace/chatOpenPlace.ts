import * as vscode from 'vscode'

import {
  CHAT_OPEN_DECLINED_REASON,
  CHAT_OPEN_WAITS_MESSAGE,
  OPEN_REPLAY_ACTION,
} from '../constants'
import type { StudyId } from '../domainTypes'
import { StudyError } from '../errors'
import { editorLayoutGroupCount } from '../utils/editorLayoutGroupCount'
import { showPlainNotice } from '../utils/showPlainNotice'
import { untilWindowFocus } from '../utils/untilWindowFocus'

import type { AwaitedReplay } from './awaitedReplay'
import { tryWithoutKeyboard, type ChatOpen } from './chatOpenKeyboard'
import type { ReplayOpeningHost } from './replayOpeningHost'

/** What a chat's open asks of the workspace before it places its replay. */
type ChatOpenPlaceHost = Pick<
  ReplayOpeningHost,
  | 'app'
  | 'applicationGroup'
  | 'awaitedReplay'
  | 'executeEditorCommand'
  | 'isOnlyEditorPart'
  | 'prepareDestinationBesideRetainedApplication'
  | 'sourceView'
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
 * Says whether a new place for the replay would take the learner's keyboard: a window without an Application group gets a new editor group at the left, and the editor adds one only beside its active group, which only a focus command can change ({@link StudyWorkspace.focusApplicationSourceGroup}).
 * No API tells where the keyboard is, so it can be in a commit message in Source Control, and the next letters would be lost.
 * @returns `false` where the first group is the active one of the only editor part.
 */
async function newPlaceTakesKeyboard(
  host: ChatOpenPlaceHost,
): Promise<boolean> {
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

/** Says whether an editor shows the recorded source of a study, which then needs no group made ready for it. @example isSourceShown(host, studyId) // => false while another replay stands */
function isSourceShown(
  { sourceView }: Pick<ChatOpenPlaceHost, 'sourceView'>,
  studyId: StudyId,
): boolean {
  return (
    sourceView?.studyId === studyId &&
    vscode.window.visibleTextEditors.some(
      ({ document }) => document.uri.toString() === sourceView.uri.toString(),
    )
  )
}

/**
 * Says whether a replay that takes over a standing Application pane would take the learner's keyboard, by doing the one step of its entry that may: in Cursor the group beside the pane is made ready for the source, with a focus command, when the pane's own group was the active one last. {@link tryWithoutKeyboard} ends the step right before that command, so nothing in the window changes.
 * @param host - The workspace.
 * @param open - The chat's open.
 * @param studyId - The study whose replay it opens.
 * @param signal - The open's cancellation.
 * @returns `false` when the step needs no keyboard; also when it fails for another reason, which the entry itself then tells.
 * @throws The cancellation's reason.
 * @example await standingPlaceTakesKeyboard(host, open, studyId, signal) // => true in Cursor after the learner clicked the recorded application last
 */
async function standingPlaceTakesKeyboard(
  host: ChatOpenPlaceHost,
  open: ChatOpen,
  studyId: StudyId,
  signal: AbortSignal,
): Promise<boolean> {
  if (isSourceShown(host, studyId)) return false
  try {
    const tried = await tryWithoutKeyboard(open, signal, (trial) =>
      host.prepareDestinationBesideRetainedApplication(trial),
    )
    return tried === 'needs-press'
  } catch {
    signal.throwIfAborted()
    return false
  }
}

/**
 * Lets the learner decide when a replay that their chat opens would take the keyboard: it waits, without a limit, until they press **Open Replay** ({@link askToPlaceReplay}). Asked by {@link ReplayOpening.admission} before anything of the window, or of the replay that stands, changes.
 * It sees the window as it is now. The learner can go to another editor group afterwards, so {@link refusalOfKeyboardMove} looks again right before the keyboard is taken.
 * A learner in another window or program is asked once they are back: the replay would be placed then, under their first letters.
 * @param host - The workspace.
 * @param open - The chat's open; once it got the press nobody is asked again.
 * @param studyId - The study whose replay it opens.
 * @param signal - The open's cancellation: a newer open, a run or a Close ends the wait.
 * @returns `true` once the learner pressed; `false` when no key can be lost, and nobody was asked.
 * @throws What {@link askToPlaceReplay} throws.
 * @example await letLearnerPlaceReplay(this.host, open, studyId, signal) // => false beside the Application pane of the run the chat has just explained
 */
export async function letLearnerPlaceReplay(
  host: ChatOpenPlaceHost,
  open: ChatOpen,
  studyId: StudyId,
  signal: AbortSignal,
): Promise<boolean> {
  if (open.isKeyboardAllowed) return false
  await untilWindowFocus(vscode.window, signal)
  signal.throwIfAborted()
  const takesKeyboard = hasReplayPlace(host)
    ? await standingPlaceTakesKeyboard(host, open, studyId, signal)
    : await newPlaceTakesKeyboard(host)
  if (!takesKeyboard) return false
  await askToPlaceReplay(host.awaitedReplay, studyId, signal)
  return true
}

/**
 * Asks the learner for the press that lets their chat's replay take the keyboard, and waits for it without a limit; called by {@link letLearnerPlaceReplay} before the load, and by {@link ReplayOpening.withLearnersPress} for a load that met the need only on its way.
 * A notice asks, and the panes and the status bar do too for as long as the wait lasts ({@link AwaitedReplay}): the editor hides the notice after some seconds. The editor lets no extension take a notice away, so after a press elsewhere it stays behind the bell until it is closed, and its button does nothing then.
 * @param awaitedReplay - Shows the wait in the panes, and takes the press from them.
 * @param studyId - The study whose replay waits.
 * @param signal - The load's cancellation: a newer open, a run or a Close ends the wait.
 * @returns Once the learner pressed **Open Replay**, in the notice or on another surface.
 * @throws {@link CHAT_OPEN_DECLINED_REASON} when they closed the notice, and the cancellation's reason.
 * @example await askToPlaceReplay(host.awaitedReplay, studyId, signal)
 */
export async function askToPlaceReplay(
  awaitedReplay: AwaitedReplay,
  studyId: StudyId,
  signal: AbortSignal,
): Promise<void> {
  await untilWindowFocus(vscode.window, signal)
  signal.throwIfAborted()
  const notice = Promise.resolve(
    showPlainNotice(
      vscode.window,
      'information',
      CHAT_OPEN_WAITS_MESSAGE,
      OPEN_REPLAY_ACTION,
    ),
  ).then((choice) => choice === OPEN_REPLAY_ACTION)
  if (!(await awaitedReplay.isPressed(studyId, notice, signal)))
    throw new StudyError('PRESENTATION_UNAVAILABLE', CHAT_OPEN_DECLINED_REASON)
}
