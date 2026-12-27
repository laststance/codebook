import * as vscode from 'vscode'

import {
  EDITOR_FOCUS_PASS_DELAY_MS,
  LEARNER_SIGN_FRESH_MS,
  PANE_TOOK_CHOSEN_EDITOR_FOCUS_MESSAGE,
  SOURCE_TOOK_PAUSED_FOCUS_MESSAGE,
  STOP_OWN_FOCUS_BOUND_MS,
  STUDY_SOURCE_SCHEME,
} from '../constants'
import type { DebugSessionId } from '../domainTypes'
import { codebookStopLedger } from '../runtimeSupport/codebookStopLedger'
import { isStackFrameItem } from '../runtimeSupport/utils/isStackFrameItem'
import { isStopKeyboardHandOverDue } from '../runtimeSupport/utils/isStopKeyboardHandOverDue'
import { readsExplicitFocusEditorOnBreak } from '../runtimeSupport/utils/readsExplicitFocusEditorOnBreak'
import type { StudyWorkspace } from '../studyWorkspace'

import type { PauseKeyboardHost } from './pauseKeyboardHost'
import { type KeyboardPauseOfRecord, tellKeyboardNoticeOnce } from './support'

/**
 * What {@link StudyWorkspace} notes of a stop a debug adapter reported, until the editor reports a stack frame of that session ({@link PresentationGuards.cameWithStop}).
 * `readAtMs` is the moment the adapter's `stopped` event was read. `isDoubtful` says that the editor's own handling of that stop may not bring it to the front: the adapter asked to keep the focus where it is, or the session went on before a frame of it was reported. Such a stop counts only for a frame that arrives within {@link STOP_OWN_FOCUS_BOUND_MS}. `behindSessionId` names the other debug session whose frame had the focus when the stop was read, if any: the editor's handling skips a stop while such a frame is focused, and the stop counts only for a frame that arrives before the editor can pass the focus to it ({@link PauseKeyboard.cameBeforeFocusPass}).
 */
export interface StopNote {
  readAtMs: number
  isDoubtful: boolean
  behindSessionId?: string
}

/**
 * Decides who has the keyboard when a run pauses: the paused file the editor opened, the chat the learner typed in, or the file the learner works in; and gives it back once for each pause.
 *
 * {@link PresentationGuards} notes the pauses and the learner's signs; {@link StudyWorkspace} asks here after it showed a pause and before a pane comes to the front. It has no field of its own: it marks the pause or the stop it is handed as settled.
 *
 * @example
 * private readonly pauseKeyboard = new PauseKeyboard(createPauseKeyboardHost(this))
 */
export class PauseKeyboard {
  constructor(private readonly host: PauseKeyboardHost) {}

  /**
   * Says whether the frame that arrives now was brought to the front by the editor's own handling of the stop a note stands for, which opens the paused file with the keyboard; asked by {@link PresentationGuards.cameWithStop}.
   * A stop the editor's handling may leave in the background ({@link StopNote}) reaches the front in two other ways, both without the keyboard: the editor passes the focus to a session that is still stopped (`passFocusScheduler` of both editors, which focuses the frame preserving the focus), and the learner selects its frame in the Call Stack view.
   * - A stop read behind another session's frame is judged by the editor's own rule ({@link cameBeforeFocusPass}), not by a time since the stop: its handling tries twice, right after the top frame is loaded and again once the rest of the stack is, at least 420 ms later, and takes the keyboard when by then no frame is focused.
   * - A stop whose adapter asked to keep the focus, or whose session went on before a frame of it was reported, counts for a frame within {@link STOP_OWN_FOCUS_BOUND_MS} of the stop: there only the first try can bring it, right after the adapter's answers.
   * - A stop nothing put in doubt has no bound: an adapter that is slow to answer delays the frame, and the keyboard is in the paused file all the same.
   * @param note - What {@link PresentationGuards.noteStopOf} noted of the stop.
   * @returns `true` for a stop nothing put in doubt, for a doubtful one whose frame arrives within the bound, and for one read behind another session's frame whose frame arrives before the editor can pass the focus; `false` otherwise.
   * @example return note !== undefined && this.wasShownByItsStop(note)
   */
  wasShownByItsStop(note: StopNote): boolean {
    if (
      note.behindSessionId !== undefined &&
      !this.cameBeforeFocusPass(note.behindSessionId)
    )
      return false
    return (
      !note.isDoubtful ||
      performance.now() - note.readAtMs <= STOP_OWN_FOCUS_BOUND_MS
    )
  }

  /**
   * Says whether a frame that arrives now comes before the editor can pass the focus on from the session whose frame hid the stop; asked by {@link wasShownByItsStop} for a stop read behind another session's frame.
   * The editor passes the focus {@link EDITOR_FOCUS_PASS_DELAY_MS} after that session went on, from a timer it starts anew with each such message, and without the keyboard. Before that, only the stop's own handling brings its frame, with the keyboard; if that handling has not come by then, the pass comes first in the editor too, and the handling then leaves the focused frame alone. So the same clock decides in the editor and here, and a slow or busy machine moves both together. While the other session is still paused, its frame keeps the focus and the stop's handling brings nothing: a frame that arrives then is one the learner selected.
   * What stays unknown: a frame whose event reaches the extension host a few milliseconds after the bound although the editor focused it just before, which is then taken for a pass (the pane comes without the keyboard); and a frame the learner selects in the Call Stack view within the bound, which is taken for a stop (the pane takes the keyboard and says so). For a session this reader does not follow (it started before the reader, or it has ended) nothing is known, and the stop counts: a pane that takes the keyboard and tells the learner is the safer error, because the other one leaves the keyboard on no element without a word.
   * @param otherSessionId - The session whose frame had the focus when the stop was read.
   * @returns `true` less than {@link EDITOR_FOCUS_PASS_DELAY_MS} after that session was last seen to go on, and for a session this reader does not follow; `false` from that delay on, and while that session has not gone on since its own stop.
   * @example this.cameBeforeFocusPass('live-next-server') // => true 467 ms after the server session went on, false 800 ms after it
   */
  private cameBeforeFocusPass(otherSessionId: DebugSessionId): boolean {
    if (!this.host.followedSessions.has(otherSessionId)) return true
    const wentOnAtMs = this.host.sessionsWentOnAtMs.get(otherSessionId)
    return (
      wentOnAtMs !== undefined &&
      performance.now() - wentOnAtMs < EDITOR_FOCUS_PASS_DELAY_MS
    )
  }

  /**
   * Says whether the active editor has the keyboard because of the pause the chat's record notes, and not by the learner's choice; asked by {@link PresentationGuards.markKeyboardLeftForEditors}.
   * @param pause - The pause the record notes, if any.
   * @returns `true` while the return is pending and the debugger's file is still active, or while the running return shows the captured source; `false` for another file, without a pause, and once the return is done.
   * @example if (!remembered || this.holdsKeyboardByPause(remembered.pause)) return
   */
  holdsKeyboardByPause(pause: KeyboardPauseOfRecord | undefined): boolean {
    if (!pause || pause.state === 'settled') return false
    return (
      this.holdsDebuggersFileOfPause(pause.openedByDebugger) ||
      this.showsSourceDuringPauseReturn(pause)
    )
  }

  /**
   * Recognizes the captured source opened by an ongoing return for {@link holdsKeyboardByPause}.
   * @param pause - The pause whose return may currently be rendering its source.
   * @returns Whether the active document is that captured source while the return is settling.
   * @example const renderingSource = this.showsSourceDuringPauseReturn(pause)
   */
  private showsSourceDuringPauseReturn(pause: KeyboardPauseOfRecord): boolean {
    return (
      pause.state === 'settling' &&
      (this.holdsDebuggersFileOfPause(this.host.sourceUri?.toString()) ||
        this.isPendingSourceDisplayActive())
    )
  }

  /**
   * Recognizes the current in-flight source display for {@link showsSourceDuringPauseReturn}.
   * @returns Whether the active document belongs to the current, non-superseded rendering.
   * @example const pendingSource = this.isPendingSourceDisplayActive()
   */
  private isPendingSourceDisplayActive(): boolean {
    const display = this.host.pendingSourceDisplay
    return (
      display !== undefined &&
      display.lifetime === this.host.lifetime &&
      !this.host.isRenderSuperseded(display.revision) &&
      this.activeTextDocumentUri() === display.uri.toString()
    )
  }

  /**
   * Says whether the file the editor's debugger opened at a pause is the active text editor still; asked by {@link holdsKeyboardByPause} and {@link PresentationGuards.holdsKeyboardSinceBreak}.
   * @param openedByDebugger - The document that was the active text editor when the pause's frame was reported, `undefined` when no text editor was active then.
   * @returns `true` when that document is the active text editor now; `false` for another document and for none.
   * @example this.holdsDebuggersFileOfPause(pause.openedByDebugger)
   */
  holdsDebuggersFileOfPause(openedByDebugger: string | undefined): boolean {
    return (
      openedByDebugger !== undefined &&
      openedByDebugger === this.activeTextDocumentUri()
    )
  }

  /**
   * Says whether the editor names a text editor or a Study pane as the active one; asked by {@link StudyWorkspace.sampleKeyboardOutsideEditors}, {@link PresentationGuards.leavesRecordAfterPause} and {@link StudyWorkspace.close}.
   * In Cursor's tab layout of the Agent chat that means the keyboard is there and not in the chat. In VS Code, and in Cursor while the chat is a pane of the secondary side bar, it is also what the editor reads while the chat, the terminal or a view has the keyboard.
   * @returns `true` when a text editor or one of the reader's two panes is active.
   * @example this.hasKeyboardInEditors() // => false while Cursor's chat tab has the keyboard
   */
  hasKeyboardInEditors(): boolean {
    return (
      Boolean(vscode.window.activeTextEditor) || this.host.hasActiveStudyPane()
    )
  }

  /**
   * Says whether the editor's debugger gave the file of the frame it shows the keyboard; asked by {@link PresentationGuards.showsFrameOpenedWithoutKeyboard}, {@link keepsKeyboardFromPane}, {@link holdsKeyboardInActiveEditor} and {@link tellPaneTookKeyboard}.
   * @returns `true` while a frame of a stop whose keyboard Codebook handed to the paused file is shown ({@link stopIsHandedOver}), and while the frame of a stop is shown ({@link StudyWorkspace.frameCameWithStop}) with `debug.focusEditorOnBreak` not turned off; `false` for a frame without a stop, with that setting off and no hand-over, for a thread and without an item.
   * @example this.debuggerGaveEditorKeyboard() // => false at a stop of a learner who turned "debug.focusEditorOnBreak" off
   */
  debuggerGaveEditorKeyboard(): boolean {
    // A stop whose keyboard Codebook handed to the paused file keeps it there, whatever the setting says.
    if (this.stopIsHandedOver()) return true
    return (
      this.host.frameCameWithStop &&
      vscode.workspace
        .getConfiguration('debug')
        .get<boolean>('focusEditorOnBreak') !== false
    )
  }

  /**
   * Says whether the learner gave a sign of working in the active text editor that still holds; asked by {@link keepsKeyboardFromPane} and {@link holdsKeyboardInActiveEditor}.
   * @returns At a frame, what {@link PresentationGuards.noteLearnersSignAtFrame} noted since that frame; while no frame is shown, whether the learner clicked or pressed a key in the active text editor a moment ago ({@link workedInEditorJustNow}).
   * @example if (this.learnerWorksInActiveEditor()) return false
   */
  learnerWorksInActiveEditor(): boolean {
    return isStackFrameItem(vscode.debug.activeStackItem)
      ? this.host.learnerChoseEditorAtFrame
      : this.workedInEditorJustNow()
  }

  /**
   * Says whether the learner clicked or pressed a key in the active text editor within {@link LEARNER_SIGN_FRESH_MS}; the half of {@link learnerWorksInActiveEditor} for the time without a frame.
   * While a session runs nothing the editor reports ends a sign: a learner who goes from the file to a side-view chat, the terminal or a view is not reported. So only a fresh sign counts there, and a text editor that merely becomes active counts for nothing, since the Explorer, Quick Open and an agent that opens the files it edits make one active all through a run without giving it the keyboard.
   * @returns `true` within that time after the last such selection; `false` later and without one.
   * @example this.workedInEditorJustNow() // => false five seconds after the learner's last key press in the file
   */
  workedInEditorJustNow(): boolean {
    return (
      this.host.learnerWorkedInEditorAtMs !== undefined &&
      performance.now() - this.host.learnerWorkedInEditorAtMs <=
        LEARNER_SIGN_FRESH_MS
    )
  }

  /**
   * Says whether a text editor that became the active one is a file of the learner's choice: the second sign of {@link PresentationGuards.noteLearnersSignAtFrame}, and what tells {@link LeftoverGroups.movedKeyboardSinceLeftoverProof} a captured source from the learner's files (Cycle 0047 rows 44 and 99).
   * The editor opens a frame's file before it reports the frame, so a text editor that becomes active after the frame was opened by something else: the learner's click on a tab or into another group, or a file the learner opened. The reader's own captured source is none of that: the reader shows it at every render, with or without the keyboard. The price: a file the learner opens from the Explorer with one click becomes active without the keyboard and counts too.
   * @param editor - The text editor the editor reports as the active one now, if any.
   * @returns `true` for a text editor that shows no captured source; `false` for the captured source and for none.
   * @example this.isLearnersEditor(vscode.window.activeTextEditor)
   */
  isLearnersEditor(editor: vscode.TextEditor | undefined): boolean {
    return (
      editor !== undefined && editor.document.uri.scheme !== STUDY_SOURCE_SCHEME
    )
  }

  /**
   * Marks the pause the chat's record notes as settled without a return, when the learner selects another frame of it in the Call Stack view; the step of {@link PresentationGuards.judgeKeyboardAtStackItemChange} for a frame without a stop.
   * The learner works in the editor's own views then: a return to the chat, at the reader's next reveal or when the pause ends, would take the keyboard from there.
   * @example this.leavePauseToLearner()
   */
  leavePauseToLearner(): void {
    const pause = this.host.keyboardOutsideEditors?.pause
    // A selected frame also cancels a return still waiting for native command discovery.
    if (pause) pause.state = 'settled'
  }

  /**
   * Gives the chat of the record its keyboard back at a pause, and tells the learner once where it went ({@link CHAT_EDITOR_TAB_KEYBOARD_RETURNED_MESSAGE}); the return of {@link returnKeyboardOfPause} and {@link PresentationGuards.endsPauseOfRecord}.
   * Neither editor tells an extension whether its chat input or a view (the terminal, the Call Stack) had the keyboard while the chat is the active editor: Cursor names the chat's group as the active one until another editor part takes the focus, and no text editor is active in either case (Cursor 3.23.12 `workbench.desktop.main.js` 17269:31242, 17501:84373, 17264:2840, 17264:3411; VS Code 1.140.0 705:2504). So a return to Cursor's chat with Focus Agent is told once, as the return to VS Code's chat editor tab is (rows 632 and 635), by {@link StudyWorkspace.runFocusReturnCommand} with the pause's cause.
   * @param remembered - The chat's record.
   * @param stillCurrent - Revokes the return while native command discovery waits: {@link keepsPauseReturnCurrent} for the return of a reveal, {@link PresentationGuards.keepsPauseEndReturnCurrent} for the return a pause's end owes.
   * @returns `true` when the chat's focus command ran.
   * @throws What the editor's layout read, its command list or the chat's focus command rejected with.
   * @example await this.giveKeyboardBackAtPause(remembered, stillCurrent) // => true in Cursor, and the sentence is told once
   */
  async giveKeyboardBackAtPause(
    remembered: NonNullable<StudyWorkspace['keyboardOutsideEditors']>,
    stillCurrent: () => boolean,
  ): Promise<boolean> {
    return remembered.giveBack(true, stillCurrent, 'pause')
  }

  /**
   * Says whether a live run of Codebook exists, which is the only time the reader gives the keyboard back to a chat; asked by {@link PresentationGuards.holdsKeyboardSinceBreak} for the return at a pause's end and by {@link isStoppedBesideLiveRun} for the return at a reveal.
   * A live run holds the lease of its Application pane from its start to its end, also while the Study workspace is closed. Without one, a paused debug session is the learner's own, or the reader shows a saved study: the reader moves no keyboard then.
   * @returns `true` while a run's viewport exists.
   * @example this.hasLiveRun() // => false while the Study workspace shows a saved study and no run was started
   */
  hasLiveRun(): boolean {
    return this.host.viewport !== undefined
  }

  /**
   * Names the document of the active text editor; read by {@link PresentationGuards.judgeKeyboardAtPauseBegin} and {@link holdsDebuggersFileOfPause}, which compare it across a pause.
   * @returns The document's URI as a string, `undefined` while no text editor is active.
   * @example this.activeTextDocumentUri() // => 'file:///work/app/lib/actions.ts'
   */
  activeTextDocumentUri(): string | undefined {
    return vscode.window.activeTextEditor?.document.uri.toString()
  }

  /**
   * Says whether the debugger stopped and the frame of that stop is still the one the editor reports, while no recording is open; asked by {@link isStoppedBesideLiveRun}, which also asks for a live run ({@link hasLiveRun}).
   * A pause is told by a stack frame ({@link isStackFrameItem}): once the session runs again the editor reports its thread, which is no pause. The frame must have come with a stop ({@link PresentationGuards.cameWithStop}): for a frame the learner selected in the Call Stack view the editor opened the file without the keyboard. While a recording is open the frame is the historical debugger's, which opens no file with the keyboard for a new pause.
   * @returns `true` while Run and Debug's active stack item is a frame that came with a stop and no recording is open.
   * @example this.isStoppedOutsideRecording() // => false while the debugged program runs, after the learner selected another frame, and while a recording is replayed
   */
  private isStoppedOutsideRecording(): boolean {
    return (
      !this.host.recordingActive &&
      this.host.frameCameWithStop &&
      isStackFrameItem(vscode.debug.activeStackItem)
    )
  }

  /**
   * Settles the keyboard at a pause of a live run, right after the reader showed the captured source there without being asked for the keyboard; called by {@link SourceRender.accept}.
   * At a pause with native source focus enabled the editor's debugger opens the paused file with the keyboard, and the captured source that takes that file's place takes the keyboard with it. Where the chat had the keyboard just before the pause (Cursor's Agent chat as a tab of another editor part), it gets the keyboard back and the learner is told once where it went, since the editor reads the same while the terminal or a view has it ({@link returnsKeyboardToChatAtPause}, {@link giveKeyboardBackAtPause}, row 635). Where the reader knows of no such chat (a learner in a file or on another tab of the main editor, and every side-view chat: VS Code's, and Cursor's Agent pane in the secondary side bar), the keyboard stays and the learner is told once ({@link tellPaneTookPausedFocus}) when the source took it. The Application pane settles the same question through its viewport's lease, before its reveal ({@link StudyWorkspace.presentation}).
   * A return the editor refuses (its layout read, its command list or the chat's focus command rejects) leaves the keyboard where it is and is treated as no return: a keyboard courtesy never fails the render that called it.
   * @param tookKeyboard - Whether the captured source took the keyboard from the paused file.
   * @returns Once the keyboard is given back, found where it was, or left with the sentence told.
   * @example await this.settleKeyboardAtPause(takesPausedFocus)
   */
  async settleKeyboardAtPause(tookKeyboard: boolean): Promise<void> {
    const gaveBack = await this.host
      .returnsKeyboardToChatAtPause()
      .catch(() => false)
    if (tookKeyboard && !gaveBack) this.tellPaneTookKeyboard()
  }

  /**
   * Gives the keyboard back to the chat that had it just before a pause, once for each pause; the first step of {@link settleKeyboardAtPause}, and the second half of {@link keepsKeyboardFromPane}, which answers the Application pane's viewport before it reveals the pane over the paused file.
   * A pause is settled when its known debugger-owned frame arrives ({@link PresentationGuards.judgeKeyboardAtPauseBegin}), or at the reader's first reveal if that frame could not settle it ({@link owedPauseOf}). A later render of the same pause runs nothing, so a file, the captured source or a pane the learner chose meanwhile keeps the keyboard, and such a choice ends the record when the pause ends ({@link PresentationGuards.endsPauseOfRecord}) or, for a stop that follows without an end, by the time it was made ({@link PresentationGuards.judgeKeyboardAtPauseBegin}). The keyboard is taken from a text editor only: the paused file the editor's debugger opened, or the captured source shown in its place. While no text editor is active it is not known to have left the chat, and nothing is run.
   * @returns
   * - `true` when the function {@link StudyWorkspace.retainForeignTabFocus} answered ran the chat's focus command, now or for an earlier asker of the same pause ({@link returnMadeAtPause}).
   * - `false` without a record that notes an unsettled pause beside a live run, while no text editor is active, and when that function gave nothing back (the remembered tab is one of the main editor's or not known to be the chat's, its group is gone or a Study pane's, the window lost the focus, or the host has no command for its chat).
   * @throws What the editor's layout read, its command list or the chat's focus command rejected with.
   * @example const gaveBack = await this.returnsKeyboardToChatAtPause()
   */
  async returnsKeyboardToChatAtPause(): Promise<boolean> {
    const remembered = this.host.keyboardOutsideEditors
    if (!remembered) return false
    const pause = this.owedPauseOf(remembered)
    if (!pause) return this.returnMadeAtPause(remembered)
    pause.state = 'settling'
    pause.returned = this.returnKeyboardOfPause(remembered, pause)
    return pause.returned
  }

  /**
   * Runs the one return of a pause and marks the pause as settled when it is over; the step of {@link returnsKeyboardToChatAtPause} for a pause whose return was still owed.
   * @param remembered - The chat's record.
   * @param pause - Its pause, already marked as settling.
   * @returns `true` when the chat's focus command ran; `false` while no text editor is active and when nothing could be given back.
   * @throws What the editor's layout read, its command list or the chat's focus command rejected with.
   * @example pause.returned = this.returnKeyboardOfPause(remembered, pause)
   */
  private async returnKeyboardOfPause(
    remembered: NonNullable<StudyWorkspace['keyboardOutsideEditors']>,
    pause: KeyboardPauseOfRecord,
  ): Promise<boolean> {
    let returned = false
    const learnerSelection = this.host.learnerWorkedInEditorAtMs
    const stillCurrent = (): boolean =>
      this.keepsPauseReturnCurrent(remembered, pause, learnerSelection)
    try {
      returned =
        vscode.window.activeTextEditor !== undefined &&
        (await this.giveKeyboardBackAtPause(remembered, stillCurrent))
      return returned
    } finally {
      // From here an editor that becomes active is the learner's choice or the next stop's paused file; one that became active while the return ran was the captured source.
      pause.state = 'settled'
      // A cancelled return must retain a newer learner departure, including a replacement pause.
      if (returned && remembered.pause === pause)
        remembered.leftAtMs = undefined
    }
  }

  /**
   * Rechecks ownership after native command discovery for {@link returnKeyboardOfPause}.
   * @param remembered - The chat record that began this return.
   * @param pause - The specific pause whose keyboard is being returned.
   * @param learnerSelection - The last explicit source selection when the return began.
   * @returns Whether the same chat, pause and source intent still authorize the return.
   * @example const current = this.keepsPauseReturnCurrent(remembered, pause, selection)
   */
  private keepsPauseReturnCurrent(
    remembered: NonNullable<StudyWorkspace['keyboardOutsideEditors']>,
    pause: KeyboardPauseOfRecord,
    learnerSelection: number | undefined,
  ): boolean {
    return (
      this.retainsPauseReturnOwner(remembered, pause, learnerSelection) &&
      this.isSameOrResumedPause(remembered, pause) &&
      this.holdsKeyboardByPause(pause)
    )
  }

  /**
   * Checks the original return owner and learner intent for {@link keepsPauseReturnCurrent}.
   * @param remembered - The chat record that started the pending return.
   * @param pause - The pause whose return has not yet settled.
   * @param learnerSelection - The explicit selection marker captured before native discovery.
   * @returns Whether no replacement owner or explicit selection has superseded this return.
   * @example const owned = this.retainsPauseReturnOwner(remembered, pause, selection)
   */
  private retainsPauseReturnOwner(
    remembered: NonNullable<StudyWorkspace['keyboardOutsideEditors']>,
    pause: KeyboardPauseOfRecord,
    learnerSelection: number | undefined,
  ): boolean {
    return (
      vscode.window.state.focused &&
      this.host.keyboardOutsideEditors === remembered &&
      pause.state === 'settling' &&
      this.host.learnerWorkedInEditorAtMs === learnerSelection
    )
  }

  /**
   * Keeps an already resumed pause eligible until its pending return finishes; used by {@link keepsPauseReturnCurrent}.
   * @param remembered - The current chat record, which may now have another pause.
   * @param pause - The pause that originally owed this return.
   * @returns False for a replacement frame, replay or ended live run.
   * @example const samePause = this.isSameOrResumedPause(remembered, pause)
   */
  private isSameOrResumedPause(
    remembered: NonNullable<StudyWorkspace['keyboardOutsideEditors']>,
    pause: KeyboardPauseOfRecord,
  ): boolean {
    if (remembered.pause === pause) return this.isStoppedBesideLiveRun()
    // A resume can finish before command discovery; a newer frame still cancels it.
    return remembered.pause === undefined && this.isLiveRunWithoutFrame()
  }

  /**
   * Distinguishes a resumed live run from a newer frame or replay for {@link isSameOrResumedPause}.
   * @returns Whether the live viewport remains and no current frame or replay supersedes its return.
   * @example const resumed = this.isLiveRunWithoutFrame()
   */
  private isLiveRunWithoutFrame(): boolean {
    return (
      !isStackFrameItem(vscode.debug.activeStackItem) &&
      this.hasLiveRun() &&
      !this.host.recordingActive
    )
  }

  /**
   * Answers a second asker of a pause with the return the first one began; the step of {@link returnsKeyboardToChatAtPause} for a pause that is not owed a return any more.
   * While that return runs, and after it for as long as no editor became active (the editor may not have reported the chat's focus yet), the answer is the return's own: a pane that comes to the front for the same stop must not take the keyboard the chat is getting or has got. Once an editor became active after the return, the learner chose it, and the old answer no longer holds.
   * @param remembered - The chat's record.
   * @returns The return of the record's pause, or `false` without a pause, for a pause that never began a return (the learner selected a frame first), and after the learner chose an editor.
   * @example if (!pause) return this.returnMadeAtPause(remembered)
   */
  private returnMadeAtPause(
    remembered: NonNullable<StudyWorkspace['keyboardOutsideEditors']>,
  ): Promise<boolean> | false {
    const returned = remembered.pause?.returned
    return returned !== undefined && this.holdsAnswerOfReturn(remembered)
      ? returned
      : false
  }

  /**
   * Says whether the answer of a pause's return still holds for another asker; the second half of {@link returnMadeAtPause}.
   * @param remembered - The chat's record, whose pause began a return.
   * @returns `true` while that return runs, and after it for as long as no editor became active; `false` once one did.
   * @example returned !== undefined && this.holdsAnswerOfReturn(remembered)
   */
  private holdsAnswerOfReturn(
    remembered: NonNullable<StudyWorkspace['keyboardOutsideEditors']>,
  ): boolean {
    return (
      remembered.pause?.state === 'settling' ||
      remembered.leftAtMs === undefined
    )
  }

  /**
   * Answers the Application pane's viewport, right before it reveals the pane over the active text editor, whether the pane is to come to the front without the keyboard ({@link StudyWorkspace.presentation}).
   * @returns
   * - `false` once the learner gave a sign of working in that editor that still holds ({@link learnerWorksInActiveEditor}): the pane takes the keyboard, since a hidden editor cannot keep it.
   * - `true` without such a sign whenever the debugger did not give that editor the keyboard ({@link debuggerGaveEditorKeyboard}): at a frame without a stop, at a stop with `debug.focusEditorOnBreak` off, and while no frame is shown. The keyboard stays where the learner has it.
   * - `true` when the chat that had the keyboard before the stop got it back now ({@link returnsKeyboardToChatAtPause}).
   * - `false` when the debugger gave the covered file the keyboard and the reader knows of nobody to give it back to: the pane takes it.
   * @example comesWithoutKeyboard: () => this.keepsKeyboardFromPane()
   */
  async keepsKeyboardFromPane(): Promise<boolean> {
    if (this.learnerWorksInActiveEditor()) return false
    if (!this.debuggerGaveEditorKeyboard()) return true
    return this.host.returnsKeyboardToChatAtPause()
  }

  /**
   * Says whether the active text editor has the keyboard as far as the reader can know, outside a recording: by the debugger's stop, or by the learner's own sign; asked by {@link replacesEditorFocusedByPause}.
   * @returns `true` when the debugger gave the frame's file the keyboard ({@link debuggerGaveEditorKeyboard}) or the learner gave a sign that still holds ({@link learnerWorksInActiveEditor}), while no recording is open.
   * @example this.holdsKeyboardInActiveEditor() // => true after the learner clicked into the file of a frame selected in the Call Stack view
   */
  private holdsKeyboardInActiveEditor(): boolean {
    return (
      !this.host.recordingActive &&
      (this.debuggerGaveEditorKeyboard() || this.learnerWorksInActiveEditor())
    )
  }

  /**
   * Finds the pause of the chat's record whose one return is still owed; asked by {@link returnsKeyboardToChatAtPause}, which marks that return as running and then as done.
   * @param remembered - The record.
   * @returns The pause, when the record notes one beside a live run that no reveal of the reader settled yet; `undefined` without a live run (a debug session of the learner's own, a saved study), between pauses, while a recording is open, and for a pause whose return runs or is done.
   * @example const pause = this.owedPauseOf(remembered)
   */
  private owedPauseOf(
    remembered: NonNullable<StudyWorkspace['keyboardOutsideEditors']>,
  ): KeyboardPauseOfRecord | undefined {
    const pause = remembered.pause
    if (pause?.state !== 'unsettled') return undefined
    return this.isStoppedBesideLiveRun() ? pause : undefined
  }

  /**
   * Says whether the frame of a stop is shown beside a live run of Codebook, outside a recording; the second half of {@link owedPauseOf}.
   * @returns `true` when {@link hasLiveRun} and {@link isStoppedOutsideRecording} both hold.
   * @example return this.isStoppedBesideLiveRun() ? pause : undefined
   */
  private isStoppedBesideLiveRun(): boolean {
    return this.hasLiveRun() && this.isStoppedOutsideRecording()
  }

  /**
   * Says whether showing the captured source in a group would hide a text editor that has the keyboard, as far as the reader can know: the one the editor's debugger focused at a pause, or one the learner gave a sign of working in ({@link holdsKeyboardInActiveEditor}); called by {@link SourceRender.show} before it shows the source.
   *
   * At a breakpoint the editor opens the paused file in the active group and gives it the keyboard focus (`debug.focusEditorOnBreak`,
   * when enabled). Codebook contributes a preserving default; explicit preferences still win. When that group is the source group, the captured source takes that file's place, and showing it while preserving
   * the focus hides the focused editor without focusing anything: the keyboard focus falls to the document body. The Application
   * pane's reveal follows the same rule for its own group ({@link BrowserViewport}).
   *
   * Where the learner went back to Cursor's chat after the pause and that chat is a tab of another editor part, the focus is not
   * taken: the editor then reports no active text editor, although it names the chat's group as the active group. Where the chat is
   * a side view (VS Code, and Cursor while its Agent chat is a pane of the secondary side bar), the editor keeps reporting the paused
   * file as the active text editor, and the source takes the focus; {@link settleKeyboardAtPause} then says so once. Neither the
   * active group's name nor the window's focus decides this, since the editor reported both unreliably (Cycle 0046 findings 586 and
   * 588): the active text editor is judged against the tab in front of the group.
   *
   * @param column - The group the captured source is shown in.
   * @param source - The captured source; a group that shows it already loses no editor.
   * @returns `true` only while {@link holdsKeyboardInActiveEditor} holds (the frame of a stop is shown with `debug.focusEditorOnBreak` not turned off, or the learner gave a sign) and {@link isActiveEditorInFrontAt} holds for the group at `column`.
   * @example
   * ```ts
   * preserveFocus: preserveFocus && !this.replacesEditorFocusedByPause(targetColumn, document.uri)
   * ```
   */
  replacesEditorFocusedByPause(
    column: vscode.ViewColumn,
    source: vscode.Uri,
  ): boolean {
    return (
      this.holdsKeyboardInActiveEditor() &&
      this.isActiveEditorInFrontAt(column, source)
    )
  }

  /**
   * Gives the keyboard at once to the paused file the editor opened for a stop its own handling brings, without waiting for the stop's frame; called by the active-editor listener of {@link StudyWorkspace.installReaders}.
   * The R7 bound counts from the paused file's activation (40 ms in Cursor, 300 ms in VS Code), and the stop's frame comes 4 to 105 ms after it (Cycle 0046, C50 to C55). The opening is recognized only by proof: the text editor shows the source of the frame the editor focuses for an armed stop ({@link StopKeyboardHandOver.armedStopOpenedIn}), the stop's note says its own handling brings it now ({@link stopShownNow}), and its hand-over is due ({@link isStopHandOverDue}). Any other text editor that becomes active (a file the learner opens from the Explorer while the adapter is slow to answer, the paused file of a stop the editor keeps in the background) waits for the frame, which decides ({@link PresentationGuards.handOverStopKeyboard}).
   * @param editor - The text editor that became active, if any.
   * @example this.handOverAtPausedFileOpening(editor)
   */
  handOverAtPausedFileOpening(editor: vscode.TextEditor | undefined): void {
    const opened = this.host.stopHandOver.armedStopOpenedIn(editor)
    if (
      !opened ||
      !this.stopShownNow(opened.sessionId) ||
      !this.isStopHandOverDue(opened.sessionId)
    )
      return
    this.leavePauseToLearner()
    this.giveStopKeyboard(opened)
  }

  /**
   * Says whether the editor's own handling of a session's stop, whose frame it has not reported yet, brings that stop to the front now ({@link wasShownByItsStop}); asked by {@link handOverAtPausedFileOpening}.
   * @param sessionId - The debug session of the stop.
   * @returns `true` while the stop's note waits for its frame and says its own handling brings it; `false` for a stop read behind another session's focused frame that is still paused or past the editor's pass of the focus, and once the frame was reported.
   * @example this.stopShownNow('learner-node') // => false for a stop read behind a paused Codebook run's frame
   */
  private stopShownNow(sessionId: DebugSessionId): boolean {
    const note = this.host.announcedStops.get(sessionId)
    return note !== undefined && this.wasShownByItsStop(note)
  }

  /**
   * Gives a stop's paused file the keyboard and marks the stop done; the step of {@link PresentationGuards.handOverStopKeyboard} and {@link handOverAtPausedFileOpening}.
   * The file is shown without a selection: the editor stands at the stopped line already, but reports that selection to extensions only later (until then a new editor reads line 1), and both editors select and centre whatever range a show names, so a selection handed back would move the file away from the stop. Without one they move nothing.
   * @param paused - The stop's session and the text editor that shows its paused file.
   * @example this.giveStopKeyboard({ sessionId: 'learner-node', editor })
   */
  giveStopKeyboard(paused: {
    sessionId: DebugSessionId
    editor: vscode.TextEditor
  }): void {
    this.host.stopHandOver.markDone(paused.sessionId)
    // A keyboard courtesy: an editor that refuses the show leaves the focus where it was.
    void this.host
      .showTextDocumentNoted(paused.editor.document, {
        viewColumn: paused.editor.viewColumn,
        preserveFocus: false,
      })
      .then(undefined, () => undefined)
  }

  /**
   * Says whether the keyboard of a session's stop goes to the paused file ({@link isStopKeyboardHandOverDue}), from the recording state, the learner's `debug.focusEditorOnBreak` and the run's verdict in {@link CodebookStopLedger}; asked by {@link PresentationGuards.holdsStopKeyboard}.
   * @param sessionId - The debug session of the stop.
   * @returns `true` when Codebook hands that stop's keyboard to the paused file; `false` at a stop Codebook caused, while a recording is open, and when the editor or the learner's own setting decides the focus.
   * @example this.isStopHandOverDue('live-next-browser') // => false at a stop the run's continue caused
   */
  isStopHandOverDue(sessionId: DebugSessionId): boolean {
    const debugSettings = vscode.workspace.getConfiguration('debug')
    return isStopKeyboardHandOverDue({
      recordingActive: this.host.recordingActive,
      focusEditorOnBreak: debugSettings.get<boolean>('focusEditorOnBreak'),
      hasExplicitFocusEditorOnBreak: readsExplicitFocusEditorOnBreak(
        debugSettings.inspect<boolean>('focusEditorOnBreak'),
      ),
      isCodebookCausedStop: codebookStopLedger.isCodebookCausedStop(sessionId),
    })
  }

  /**
   * Says whether the frame the editor shows belongs to a stop whose keyboard Codebook handed to the paused file; asked by {@link debuggerGaveEditorKeyboard}, so the reader's keyboard model treats that file as holding the keyboard for the stop.
   * @returns `true` when Run and Debug shows a frame of the session whose stop is handed over; `false` otherwise.
   * @example this.stopIsHandedOver() // => true after the learner's Step Into gave the stepped-into file the keyboard
   */
  private stopIsHandedOver(): boolean {
    const item = vscode.debug.activeStackItem
    return (
      isStackFrameItem(item) &&
      this.host.stopHandOver.isDoneFor(item.session.id)
    )
  }

  /**
   * Tells the learner that one of the reader's panes took the keyboard from a text editor, with the sentence that fits why that editor had it; called by {@link settleKeyboardAtPause} when the captured source took it, and through the viewport's lease ({@link StudyWorkspace.presentation}) when the Application pane did.
   * @example tookKeyboardFromEditor: () => this.tellPaneTookKeyboard()
   */
  tellPaneTookKeyboard(): void {
    // The debugger gave the paused file the keyboard: the learner may have been typing somewhere else. Otherwise the learner worked in that file.
    if (this.debuggerGaveEditorKeyboard()) this.tellPaneTookPausedFocus()
    else this.tellPaneTookChosenEditor()
  }

  /**
   * Tells the learner, once in an editor session, that one of the reader's panes came to the front over the file the learner was working in and has the keyboard now; the half of {@link tellPaneTookKeyboard} for an editor the debugger did not give the keyboard.
   * The pane took the keyboard because a hidden editor cannot keep it: it would be on no element. The learner did nothing to move it, so the sentence says where it is.
   * @returns Once the notification is shown, or at once after the first time.
   * @example this.tellPaneTookChosenEditor()
   */
  private tellPaneTookChosenEditor(): void {
    tellKeyboardNoticeOnce('chosen', PANE_TOOK_CHOSEN_EDITOR_FOCUS_MESSAGE)
  }

  /**
   * Tells the learner, once in an editor session, that one of the reader's panes took the keyboard from the file the debugger opened at a pause; the half of {@link tellPaneTookKeyboard} for a file the debugger gave the keyboard, when the reader knew of no chat to give it back to.
   * Where the chat is a side view (VS Code, and Cursor while its Agent chat is a pane of the secondary side bar) the extension API reads the same whether the keyboard was in the paused file or in the chat input, so the keyboard cannot be given back to the chat without taking it from a learner who works in a file; the sentence says where it is and what to do.
   * @returns Once the notification is shown, or at once after the first time.
   * @example if (this.debuggerGaveEditorKeyboard()) this.tellPaneTookPausedFocus()
   */
  private tellPaneTookPausedFocus(): void {
    tellKeyboardNoticeOnce('pause', SOURCE_TOOK_PAUSED_FOCUS_MESSAGE)
  }

  /**
   * Says whether a tab input is a text tab of another document than the captured source; asked by {@link isActiveEditorInFrontAt} about the tab in front of the group.
   * @param shown - The input of the group's active tab, `undefined` for an empty group.
   * @param source - The captured source.
   * @returns `true` for a text tab of another document; `false` for the source itself, another kind of tab, or no tab.
   * @example this.isTextInputOtherThan(shown, document.uri) // => false when `shown` is the captured source's own tab
   */
  private isTextInputOtherThan(shown: unknown, source: vscode.Uri): boolean {
    return (
      shown instanceof vscode.TabInputText &&
      shown.uri.toString() !== source.toString()
    )
  }

  /**
   * Says whether the active text editor is the text tab in front of the group at a column and shows another document than the captured source; the active-editor half of {@link replacesEditorFocusedByPause}.
   * The group is found by its column and its front tab decides, not the active group's name nor the window's focus: Cursor 3.23.12 names its chat part as the active group while the learner works in a file, and VS Code under WSLg reports its window unfocused while its page has the keyboard (Cycle 0046 findings 586 and 588).
   * @param column - The group the captured source is shown in.
   * @param source - The captured source.
   * @returns `true` when the active text editor is in `column` and the tab in front of that column is a text tab accepted by {@link isTextInputOtherThan} whose document is that editor's; `false` without an active text editor, in another column, or for the captured source.
   * @example this.isActiveEditorInFrontAt(targetColumn, document.uri) // => true after the learner's click into the frame's file in column 2
   */
  private isActiveEditorInFrontAt(
    column: vscode.ViewColumn,
    source: vscode.Uri,
  ): boolean {
    const editor = vscode.window.activeTextEditor,
      shown = vscode.window.tabGroups.all.find(
        (group) => group.viewColumn === column,
      )?.activeTab?.input
    if (
      editor?.viewColumn !== column ||
      !(shown instanceof vscode.TabInputText)
    )
      return false
    return (
      this.isTextInputOtherThan(shown, source) &&
      shown.uri.toString() === editor.document.uri.toString()
    )
  }

  /**
   * Says whether the tab in front of the group at a column is the learner's own text file, the file a native frame command or a Call Stack click put there; asked by {@link SourceRender.assertDebuggerEditorKept} before it would show the captured source over it.
   * The group is found by its column, and its front tab decides: after "Navigate Down Call Stack", Cursor 3.23.12 can keep naming an earlier group (the Application's), and while it names its chat part it reports no active text editor at all, even after a Call Stack click opened the frame's file. An active text editor must be that front tab. The window's focus is not asked: VS Code 1.140.0 for Linux under WSLg reported its window unfocused while its page had the keyboard.
   * @param column - The group the captured source would be shown in.
   * @param source - The captured source.
   * @returns `true` when the front tab at `column` shows a text document of the learner's other than the captured source and, if the editor reports an active text editor, it is that tab's; `false` otherwise.
   * @example this.isLearnersFileInFrontAt(targetColumn, document.uri) // => true for the frame's file in front of column 2
   */
  isLearnersFileInFrontAt(
    column: vscode.ViewColumn,
    source: vscode.Uri,
  ): boolean {
    const editor = vscode.window.activeTextEditor,
      shown = vscode.window.tabGroups.all.find(
        (group) => group.viewColumn === column,
      )?.activeTab?.input
    if (
      !(shown instanceof vscode.TabInputText) ||
      shown.uri.scheme === STUDY_SOURCE_SCHEME ||
      shown.uri.toString() === source.toString()
    )
      return false
    // No active text editor: the front tab alone names the learner's place.
    if (!editor) return true
    return (
      editor.viewColumn === column &&
      editor.document.uri.toString() === shown.uri.toString()
    )
  }
}
