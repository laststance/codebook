import * as vscode from 'vscode'
import { z } from 'zod'

import type {
  AGENT_SELECTION_FAILED_PANE_KEYBOARD_MESSAGES,
  CHAT_KEYBOARD_RETURNED_MESSAGES,
} from '../constants'
import {
  MILLISECONDS_PER_SECOND,
  SHOW_LEARNING_SUMMARY_COMMAND,
} from '../constants'
import {
  type NodeTestHistoryIndex,
  type NodeTestHistoryLearningDecision,
} from '../nodeTestHistorySchemas'
import type { SavedFigure } from '../replayFigures/resolveExplainer'
import { type ExtensionReplayPresentation } from '../utils/adaptExtensionReplay'
import type { ServerReplayPresentation } from '../utils/adaptServerReplay'
import { isNoReplayShownRefusal } from '../utils/isNoReplayShownRefusal'
import { type NodeLearningMaterialOfHistory } from '../utils/projectNodeLearningSummary'
import { showPlainNotice } from '../utils/showPlainNotice'
import { thrownMessage } from '../utils/thrownMessage'

import { asLearnersOwn } from './chatOpenKeyboard'

/** What opening a replay reads: its history (a server replay's in its test-shaped view), the sidecars and the server presentation when it is one; see `StudyWorkspace.readNodeHistoryOpening`. */
export type NodeHistoryOpening = {
  history: NodeTestHistoryIndex
  learningDecision?: NodeTestHistoryLearningDecision
  learningMaterial?: NodeLearningMaterialOfHistory
  /** The figures saved with the learning material, with their recorded values. */
  figures?: readonly SavedFigure[]
  savedSequence?: number
  /** Whether the explanation asks for a guess and was there already when that place was saved. */
  isPlaceUnderQuestion?: boolean
  positionError?: unknown
  serverReplay?: ServerReplayPresentation
  extensionReplay?: ExtensionReplayPresentation
}

/**
 * Words the phase line of a recorded frame in the Application pane; called by the playback's frame preview and by `StudyWorkspace`'s presentation of a moment, so both name the same time.
 * @param positionMs - The recorded moment in milliseconds.
 * @returns The phase text, for example `Recorded · 1.50 s`.
 * @example recordedFrameLabel(1500) // => 'Recorded · 1.50 s'
 */
export function recordedFrameLabel(positionMs: number): string {
  return `Recorded · ${(positionMs / MILLISECONDS_PER_SECOND).toFixed(2)} s`
}

/**
 * How a presentation of a recorded moment may bring back the native source input that the learner closed or hid; read by `StudyWorkspace.renderSelection`. No value is a background move (a seek, a Play tick), which refuses to recreate a source the learner hid.
 * `committed`: the controller re-presents its committed moment after a recorded-surface return; it restores the source only while its tab survives beneath the owned Wiki or no active tab.
 * `learner`: a learner's own reader open (Learning Outline, learning library, Open Study Workspace); it places the source again also when only its tab or every tab is gone, as the open's own placement.
 */
export type RecordedSourceReturn = 'committed' | 'learner'

/** What one close of the tabs an earlier host session left behind did, read from the editor's tab model after the editor answered. */
export interface LeftoverTabClose {
  /** `true` when at least one of the requested tabs is gone. */
  closedAny: boolean
  /** Set when the tab that had focus was closed: the tab the editor activated in its place, `undefined` when its group is empty. */
  closedFocus?: { activatedTab: vscode.Tab | undefined }
  /** Documents of the captured-source tabs that closed; the active text editor may report one of them for a moment longer. */
  closedSourceUris: string[]
  /** `true` when a leftover captured-source tab is still in the window. */
  capturedSourceKept: boolean
  /** `true` when a dead Codebook pane is still in the window. */
  deadPaneKept: boolean
  /** Set when the proof of the groups an earlier window recorded focused one of them before the close and so took the keyboard: the cause its give-back tells, which says whether a group was closed (`LeftoverGroups.retireLeftoverApplicationGroup`); `undefined` when no proof ran, and when it needed no focus. */
  proofTookKeyboard: LeftoverProofKeyboard | undefined
}

/**
 * A pause of the editor's debugger as the chat's record of `StudyWorkspace` notes it, from the stack frame that reported it until the next frame or the pause's end.
 * `openedByDebugger`: the document the debugger had opened with the keyboard when the frame was reported, `undefined` when no text editor was active then.
 * `state`: `'unsettled'` until the reader's first reveal at that pause, `'settling'` while its one return of the keyboard to the chat runs, `'settled'` after it: from then an editor that becomes active is the learner's choice or the next stop's paused file.
 * `returned`: that one return, from the moment it began: it resolves to whether the chat got the keyboard. Kept with the pause, because a second reveal of the same stop (the Application pane's, while the captured source's return runs) asks the same question and must get the same answer.
 */
export interface KeyboardPauseOfRecord {
  openedByDebugger: string | undefined
  state: 'unsettled' | 'settling' | 'settled'
  returned?: Promise<boolean>
}

/** Why the reader gave a chat its keyboard back, which names the sentence the learner is told once ({@link CHAT_KEYBOARD_RETURNED_MESSAGES}, row 648). */
export type ChatKeyboardReturnCause =
  keyof typeof CHAT_KEYBOARD_RETURNED_MESSAGES

/** What a proof of the groups an earlier window recorded owes the tab it took the keyboard from, as the cause of its give-back: `leftoverProof` once it retired a group, `unprovenLeftoverProof` when it focused a group and closed none (`LeftoverGroups.retireLeftoverApplicationGroup`, Cycle 0046 FX-D1-1). */
export type LeftoverProofKeyboard = Extract<
  ChatKeyboardReturnCause,
  'leftoverProof' | 'unprovenLeftoverProof'
>

/** The key of one keyboard notice in {@link keyboardNoticesTold}. */
type KeyboardNotice =
  | 'close'
  | 'pause'
  | 'chosen'
  | 'runEnd'
  | 'preparation'
  | 'agentSelection'
  | 'summaryBehindChat'
  | 'learnerReturn'
  | 'readEnded'
  | `chatReturned:${ChatKeyboardReturnCause}`
  | 'agentSelectionApplication'
  | `agentSelectionFailed:${keyof typeof AGENT_SELECTION_FAILED_PANE_KEYBOARD_MESSAGES}`

/**
 * The keyboard notices the reader told in this editor session, each of them told once: `'close'` is {@link STUDY_CLOSE_KEYBOARD_MESSAGE}, `'pause'` is {@link SOURCE_TOOK_PAUSED_FOCUS_MESSAGE}, `'chosen'` is {@link PANE_TOOK_CHOSEN_EDITOR_FOCUS_MESSAGE}, `'runEnd'` is {@link RUN_CLOSED_PANE_KEYBOARD_MESSAGE}, `'preparation'` is {@link APPLICATION_GROUP_TOOK_KEYBOARD_MESSAGE} or {@link APPLICATION_GROUP_MAY_HAVE_KEYBOARD_MESSAGE}, whichever came first, `'agentSelection'` is {@link AGENT_SELECTION_TOOK_KEYBOARD_MESSAGE}, `'summaryBehindChat'` is {@link LEARNING_SUMMARY_KEPT_BEHIND_CHAT_MESSAGE}, or {@link LEARNING_SUMMARY_KEPT_BEHIND_AGENT_PANEL_MESSAGE} in Antigravity and {@link LEARNING_SUMMARY_KEPT_BEHIND_DEVIN_LOCAL_MESSAGE} in Devin Desktop, `'learnerReturn'` is {@link LEARNER_RETURN_CLOSED_STUDY_PANE_MESSAGE}, `'readEnded'` is {@link READ_ENDED_FOR_AGENT_KEYBOARD_MESSAGE}, the `chatReturned:` keys are one key per entry of {@link CHAT_KEYBOARD_RETURNED_MESSAGES}, named by its cause (its `pause` entry is {@link CHAT_EDITOR_TAB_KEYBOARD_RETURNED_MESSAGE}), the `agentSelectionFailed:` keys are one key per entry of {@link AGENT_SELECTION_FAILED_PANE_KEYBOARD_MESSAGES}, named by its place, `'agentSelectionApplication'` is either sentence of {@link AGENT_SELECTION_APPLICATION_KEYBOARD_MESSAGES}, whichever came first.
 * Kept with the module and not with a `StudyWorkspace`: the extension disposes its reader and makes a new one when the workspace folders change, and the extension host loads this module once, so the marks live as long as the host does.
 * @example
 * tellKeyboardNoticeOnce('close', STUDY_CLOSE_KEYBOARD_MESSAGE) // told now; a second call tells nothing
 */
const keyboardNoticesTold = new Set<KeyboardNotice>()

/** The one button of a keyboard notice and what pressing it runs; carried by {@link tellKeyboardNoticeOnce}. */
interface KeyboardNoticeAction {
  /** The button's label, shown as written. */
  label: string
  /** Runs only when the learner presses the button, never for a dismissed notice. A rejection is told as an error notice by {@link tellKeyboardNoticeOnce}; a step that ends a press quietly (nothing to show) resolves instead. */
  run: () => Promise<void>
}

/**
 * Tells the learner one keyboard notice at most once in the editor session ({@link keyboardNoticesTold}); the one body of every tell-once keyboard notice of `StudyWorkspace`, called by its `tell…` methods and by `StudyWorkspace.endReadForAdmission` (Cycle 0046 S1).
 * @param notice - The notice's key.
 * @param sentence - The sentence shown when the notice was not told yet in this session.
 * @param action - The notice's one button, for a notice that offers a step ({@link KeyboardNoticeAction}); without it the notice has no button.
 * @returns
 * - `true` when the notice was told now.
 * - `false` when it was told earlier in the session; nothing is shown then.
 * @example
 * tellKeyboardNoticeOnce('close', STUDY_CLOSE_KEYBOARD_MESSAGE) // => true, and the sentence is shown
 * tellKeyboardNoticeOnce('close', STUDY_CLOSE_KEYBOARD_MESSAGE) // => false, and nothing is shown
 * tellKeyboardNoticeOnce('summaryBehindChat', sentence, { label: 'Show Learning Summary', run }) // => true; run() when the button is pressed
 */
export function tellKeyboardNoticeOnce(
  notice: KeyboardNotice,
  sentence: string,
  action?: KeyboardNoticeAction,
): boolean {
  if (keyboardNoticesTold.has(notice)) return false
  keyboardNoticesTold.add(notice)
  if (!action) {
    void showPlainNotice(vscode.window, 'information', sentence)
    return true
  }
  // A pressed button runs the notice's step; a dismissed or timed-out notice runs nothing. A step that rejects is told as an error notice, as the editor tells a command that failed, so no step leaves an unhandled rejection.
  void (async (): Promise<void> => {
    const choice = await showPlainNotice(
      vscode.window,
      'information',
      sentence,
      action.label,
    )
    if (choice === action.label) await asLearnersOwn(action.run)
  })()
    .catch(async (error: unknown) => {
      await showPlainNotice(vscode.window, 'error', thrownMessage(error))
    })
    // The editor refused the error notice too: this module reaches no other channel to tell the learner (the reader's Output diagnostics belong to a reader the extension may have replaced since), so the press ends without a word rather than as an unhandled rejection.
    .catch(() => undefined)
  return true
}

/**
 * The rejection of Show Learning Summary in a window that shows no replay, as {@link showLearningSummaryFromNotice} recognizes it: its `cause` carries the code `EVIDENCE_UNAVAILABLE` and the sentence {@link LEARNING_SUMMARY_WITHOUT_REPLAY_MESSAGE} together, because an {@link EvidenceIntegrityError} carries the same code with another sentence. Read by shape, not with `instanceof`, because an error of another realm is no `Error` of this one.
 * @example noReplayShownRefusalSchema.safeParse(new Error('…', { cause: new StudyError('EVIDENCE_UNAVAILABLE', LEARNING_SUMMARY_WITHOUT_REPLAY_MESSAGE) })).success // => true
 */
const noReplayShownRefusalSchema = z.object({
  cause: z.custom(isNoReplayShownRefusal),
})

/**
 * Brings the Learning summary of the replay shown now to the front for the button of a keyboard notice, by running the learner's own Show Learning Summary command ({@link SHOW_LEARNING_SUMMARY_COMMAND}); `LearningSummaryPlace.tellSummaryKeptBehindChat` passes it as its button's step.
 *
 * In the extension the command itself answers a window without a replay with the saved replays to choose from; the quiet end below is for a handler that lets the refusal through.
 * The command's handler looks the reader up when it runs, so a press reaches the reader the extension holds now: a notice told by a reader that the extension replaced since (a change of the workspace's folders) shows the current reader's summary, not nothing. A window with no replay shown refuses with `EVIDENCE_UNAVAILABLE` and {@link LEARNING_SUMMARY_WITHOUT_REPLAY_MESSAGE}, which the command's registration keeps as the rejection's `cause` ({@link registerPlainCommand}); a notice that outlived its replay ends the press quietly on that refusal alone ({@link noReplayShownRefusalSchema}), and every other failure rejects, an {@link EvidenceIntegrityError} with the same code included.
 * @throws What the command rejects with, except the refusal of a window with no replay shown; {@link tellKeyboardNoticeOnce} tells it as an error notice.
 * @example await showLearningSummaryFromNotice() // the learner pressed Show Learning Summary on the notice
 */
export async function showLearningSummaryFromNotice(): Promise<void> {
  try {
    await vscode.commands.executeCommand(SHOW_LEARNING_SUMMARY_COMMAND)
  } catch (error) {
    // Only the refusal of a reader with no replay shown is quiet.
    if (!noReplayShownRefusalSchema.safeParse(error).success) throw error
  }
}

/** The view types of the Application and the Study explanation: the own panes whose focus report an entry takes for no change of the learner's (the Repository Wiki is not among them). */
export const STUDY_PANE_KINDS = [
  'codebook.scopedBrowser',
  'codebook.studyContext',
] as const

/**
 * Lists every tab of the window with its group, for a search that needs both; asked for the preview that stands in a pane's way.
 * @returns One entry for each tab, group by group.
 * @example tabsWithGroups().find(({ tab }) => tab.isPreview)?.group.viewColumn // => 2
 */
export function tabsWithGroups(): {
  group: vscode.TabGroup
  tab: vscode.Tab
}[] {
  return vscode.window.tabGroups.all.flatMap((group) =>
    group.tabs.map((tab) => ({ group, tab })),
  )
}

/** How many events of a test replay the Study pane lists on one page. */
export const NODE_HISTORY_READER_PAGE_SIZE = 20

/** What a presentation change is refused with before a recording showed its first position; {@link StudyWorkspace.clearReadyReplayWarning} takes the line back once it does. */
export const FIRST_REPLAY_POSITION_WARNING =
  'Wait for the first confirmed replay position before selecting a presentation.'

/**
 * Words a hover so the editor, which renders a plain string as Markdown, shows every character of it as text: a recorded path that holds `[text](url)` draws no link (F176).
 * Called for the end-of-line labels of the recorded-source slot and of a browser replay's source, whose paths come from recordings.
 * @param text - The words.
 * @returns A Markdown string whose rendering is the words themselves.
 * @example hover: plainMarkdownText('Recorded: src/a.ts:1 · 0.20 s')
 */
export function plainMarkdownText(text: string): vscode.MarkdownString {
  return new vscode.MarkdownString().appendText(text)
}

export type WorkspaceContext = Pick<
  vscode.ExtensionContext,
  'extensionPath' | 'subscriptions'
> & {
  globalStorageUri: Pick<vscode.Uri, 'fsPath'>
  /** The storage of the opened folder; its place leads to the editor's list of the folders it opened ({@link noteOlderLibraries}). */
  storageUri?: Pick<vscode.Uri, 'fsPath'>
  workspaceState: Pick<vscode.Memento, 'get' | 'update'>
  /** The profile-wide state; absent in a host context that gives none, where nothing is moved once-per-profile. */
  globalState?: Pick<vscode.Memento, 'get' | 'update'>
}
