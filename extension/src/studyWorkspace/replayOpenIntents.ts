import * as vscode from 'vscode'

import {
  OPENED_REPLAY_VALUES_WAIT_MS,
  OPENED_REPLAY_VIEW_BOUND_MS,
  SHOW_NATIVE_VARIABLES_COMMANDS,
  SHOW_NATIVE_VARIABLES_SCOPES_TIMEOUT_MS,
} from '../constants'
import type { StudyId } from '../domainTypes'
import type { SavedStudyProfile } from '../nodeHistoryRepository'
import { sanitizeCause } from '../utils/sanitizeCause'
import { settledWithin } from '../utils/settledWithin'

import type { ReplayOpenIntentsHost } from './replayOpenIntentsHost'

/** That the learner opened a saved replay: the right to bring its recorded values to the front once. A chat's open, a seek, a step, Play, a figure, Retry, Reload, a window reload and the Wiki's evidence open have none. */
interface ReplayOpenIntent {
  readonly studyId: StudyId
  /** Another kind of replay can share the study id. `undefined` for an id nothing here knows, whose open fails. */
  readonly profile: SavedStudyProfile | undefined
}

/**
 * Brings Run and Debug forward once for each replay the learner opens, with the recorded values of the moment it opens at, and never again by itself: the learner's own choice of a view counts from then on (Issue 512).
 *
 * Why a chat's open brings nothing forward: the editor takes the view it replaces out of the primary side bar with the keyboard inside, also when the focus is kept, and no API tells which view stands there. A learner who writes a commit message in Source Control while the chat works would lose their next letters. The values wait in Run and Debug, which stands in front already after a live run that paused; else **Show Variables** brings it.
 *
 * Why an intent and not the replay's id: the same presentation runs for an open and for every later seek, and a replay that stands already can be opened again. Each genuine entry of {@link ReplayOpening} makes an intent ({@link begin}); the first presentation of that replay spends it ({@link spend}), and {@link StudyWorkspace.supersedeReplayEntries} ends one that waits when a newer open, a Return, a Close or a run takes over.
 *
 * @example
 * openIntents.begin({ studyId, profile: 'node-test' })
 */
export class ReplayOpenIntents {
  /** The open whose first moment has not reached the debugger yet. */
  private waiting?: ReplayOpenIntent
  /** The open that was spent last, while its effect may still be under way. */
  private spent?: ReplayOpenIntent

  constructor(private readonly host: ReplayOpenIntentsHost) {}

  /**
   * Notes the learner's own open, which replaces an earlier one; called where they open a replay, never where one is only shown again.
   * @param intent - The replay they opened.
   * @returns The intent, with which its entry drops it once the open has ended ({@link drop}).
   * @example const intent = openIntents.begin({ studyId, profile: 'browser' })
   */
  begin(intent: ReplayOpenIntent): ReplayOpenIntent {
    this.end()
    this.waiting = intent
    return intent
  }

  /** Takes the opens so far their effect, also one that is under way: something newer has the window. @example openIntents.end() // a run starts */
  end(): void {
    this.waiting = undefined
    this.spent = undefined
  }

  /**
   * Drops an open whose entry ended without a moment, as a failed one, so that a later seek brings nothing forward in its place; an effect that is under way goes on.
   * @param intent - What {@link begin} gave the entry.
   * @example openIntents.drop(intent)
   */
  drop(intent: ReplayOpenIntent): void {
    if (this.waiting === intent) this.waiting = undefined
  }

  /**
   * Spends the open that waits on the moment the debugger is about to select; {@link ReplayDebugger.present} asks it before each selection.
   * @param isCurrent - Whether that selection is still the latest one ({@link ReplayDebugger.selectionCheck}).
   * @returns Once Run and Debug stands in front, or at once: without an open of the shown replay, when the editor's setting `debug.openDebug` is `neverOpen`, and while Run and Debug would show another session's values.
   * @example await openIntents.spend(isCurrent)
   */
  async spend(isCurrent: () => boolean): Promise<void> {
    const intent = this.waiting
    // A selection that was overtaken leaves the open to the one that follows.
    if (!intent || !isCurrent() || !this.isShown(intent)) return
    this.waiting = undefined
    if (!this.mayComeForward()) return
    this.spent = intent
    const isWanted = (): boolean => this.spent === intent && isCurrent()
    const isInFront = await this.bringRunAndDebugForward(isWanted)
    if (!isInFront) return
    void this.openFirstScope(isWanted).catch((error: unknown) =>
      this.logRefusal(error),
    )
  }

  /**
   * Spends the open that waits on the moment the debugger shows already: the opened replay stood there, or its opening moment has no stop and the session was emptied before.
   * @example await openIntents.spendOnShownMoment() // the learner opened the replay on screen again from the Learning Library
   */
  async spendOnShownMoment(): Promise<void> {
    const debuggerView = this.host.replayDebuggers.current
    if (debuggerView) await this.spend(debuggerView.selectionCheck())
  }

  /** Says whether the reader shows the replay that was opened. @example this.isShown(intent) // => false while an older replay still stands */
  private isShown({ studyId, profile }: ReplayOpenIntent): boolean {
    if (profile === 'browser')
      return (
        this.host.recordingActive && this.host.selection.studyId === studyId
      )
    return (
      profile !== undefined && this.host.isSelectedNodeHistory(profile, studyId)
    )
  }

  /** Says whether Run and Debug would show the recorded values, and may: the editor's own setting for its debug view, which `neverOpen` keeps closed at a live stop, counts for an open as well. @example this.mayComeForward() // => true in an untouched profile */
  private mayComeForward(): boolean {
    return (
      this.host.replayDebuggers.current?.canShowItsMoment === true &&
      vscode.workspace.getConfiguration('debug').get<string>('openDebug') !==
        'neverOpen'
    )
  }

  /**
   * Shows Run and Debug with Variables in the side bar and leaves the keyboard where it is; the view it covers there is the learner's own to bring back.
   * @param isWanted - Whether the open and its moment are still the latest ones.
   * @returns `false` when the editor refused; Show Variables stays the way then.
   * @example if (!(await this.bringRunAndDebugForward(isWanted))) return
   */
  private async bringRunAndDebugForward(
    isWanted: () => boolean,
  ): Promise<boolean> {
    const { summaryView, summaryHeldFocus } = this.host
    const wasSummaryVisible = Boolean(summaryView?.visible)
    // A summary that shares the side bar goes away on purpose here, as at Show Variables: its keyboard is not for the editor area.
    this.host.isShowingNativeVariables = true
    try {
      await settledWithin(
        this.host.executeEditorCommand(SHOW_NATIVE_VARIABLES_COMMANDS[0], {
          preserveFocus: true,
        }),
        OPENED_REPLAY_VIEW_BOUND_MS,
      )
      const isSummaryCovered =
        wasSummaryVisible && !this.host.summaryView?.visible
      if (isSummaryCovered && isWanted())
        await this.settleCoveredSummary(summaryHeldFocus)
    } catch (error) {
      this.logRefusal(error)
      return false
    } finally {
      this.host.isShowingNativeVariables = false
    }
    // Run and Debug can have opened a side bar that was closed.
    this.host.renewWidthBesideSummary()
    return true
  }

  /**
   * Answers for a Learning summary whose place in the side bar Run and Debug has taken: the learner is told how to keep both in view, and a keyboard that stood in the summary goes to the view that stands there now, not to nowhere.
   * @param hadKeyboard - Whether the summary reported the keyboard before it was covered.
   * @example await this.settleCoveredSummary(true)
   */
  private async settleCoveredSummary(hadKeyboard: boolean): Promise<void> {
    this.host.tellSummaryCovered()
    if (hadKeyboard)
      await settledWithin(
        this.host.executeEditorCommand(SHOW_NATIVE_VARIABLES_COMMANDS[0]),
        OPENED_REPLAY_VIEW_BOUND_MS,
      )
  }

  /**
   * Opens the first scope for the learner when Variables did not by itself, as a view the editor first draws while a stop stands already does. Only its list commands can, and they need the keyboard: it is borrowed from Codebook's own views alone, which take it back.
   * A learner who clicks into a file or another pane during the borrow has the keyboard there: no list command moves in the list they went to, and nothing takes it back ({@link watchLearnersMove}).
   * @param isWanted - Whether the open and its moment are still the latest ones; asked before every command, because a run, a newer open or a step that came meanwhile has the window and its keyboard.
   * @example void this.openFirstScope(isWanted)
   */
  private async openFirstScope(isWanted: () => boolean): Promise<void> {
    if (!(await this.isFirstScopeClosed())) return
    const keyboardReturn = this.keyboardReturn()
    if (!keyboardReturn) return
    const move = this.watchLearnersMove()
    const isStillBorrowed = (): boolean => isWanted() && !move.hasMoved()
    try {
      for (const command of SHOW_NATIVE_VARIABLES_COMMANDS) {
        if (!isStillBorrowed()) return
        await this.host.executeEditorCommand(command)
      }
    } finally {
      move.dispose()
      if (isStillBorrowed()) await keyboardReturn()
    }
  }

  /**
   * Watches for a learner who goes on elsewhere while {@link openFirstScope} has the keyboard: they click or type in a file, bring another editor tab or group to the front, click into the Codebook view that did not have the keyboard, or leave the window.
   * A click into a terminal or into another view of the editor is told by no API.
   * @returns `hasMoved`, and `dispose`, which ends the watch.
   * @example const move = this.watchLearnersMove()
   */
  private watchLearnersMove(): { hasMoved(): boolean; dispose(): void } {
    const { host } = this,
      tabs = host.watchFrontTabSwitchOfActiveGroup(),
      { learnerWorkedInEditorAtMs, summaryHeldFocus, momentsReportsKeyboard } =
        host
    const isInOtherView = (): boolean =>
      (host.summaryHeldFocus && !summaryHeldFocus) ||
      (host.momentsReportsKeyboard && !momentsReportsKeyboard)
    return {
      hasMoved: () =>
        !vscode.window.state.focused ||
        tabs.didSwitch() ||
        host.learnerWorkedInEditorAtMs !== learnerWorkedInEditorAtMs ||
        isInOtherView(),
      dispose: (): void => tabs.dispose(),
    }
  }

  /** Waits until Variables lists the scopes of the shown moment, and then for their values. @returns `true` when the values did not come; `false` as well for a moment without values, which has no scope to ask for. @example if (!(await this.isFirstScopeClosed())) return */
  private async isFirstScopeClosed(): Promise<boolean> {
    const debuggerView = this.host.replayDebuggers.current
    const areScopesListed = await debuggerView?.awaitRetrieval(
      'scopes',
      SHOW_NATIVE_VARIABLES_SCOPES_TIMEOUT_MS,
    )
    return (
      areScopesListed === true &&
      !(await debuggerView?.awaitRetrieval(
        'values',
        OPENED_REPLAY_VALUES_WAIT_MS,
      ))
    )
  }

  /**
   * Finds the way that gives the keyboard back to the part of Codebook that has it.
   * @returns `undefined` when no such view reports it: it is in the chat, an editor or a terminal, and stays there.
   * @example await this.keyboardReturn()?.() // the Learning summary has it again, right after the learner's own open
   */
  private keyboardReturn(): (() => PromiseLike<unknown>) | undefined {
    if (!vscode.window.state.focused) return undefined
    if (this.host.summaryView?.visible && this.host.summaryHeldFocus)
      return (): Promise<void> => this.host.returnKeyboardToSummary()
    return this.host.moments?.visible && this.host.momentsReportsKeyboard
      ? () => this.host.executeEditorCommand('codebook.observedMoments.focus')
      : undefined
  }

  /** Writes a refusal of the editor to Output › Codebook; the replay is shown all the same. @example this.logRefusal(error) */
  private logRefusal(error: unknown): void {
    this.host.diagnostics?.log({
      surface: 'open:recorded-values',
      cause: sanitizeCause(error, this.host.privateRoots()),
    })
  }
}
