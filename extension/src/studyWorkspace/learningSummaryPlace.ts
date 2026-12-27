import * as vscode from 'vscode'

import {
  LEARNING_SUMMARY_KEPT_BEHIND_AGENT_PANEL_MESSAGE,
  LEARNING_SUMMARY_KEPT_BEHIND_CHAT_MESSAGE,
  LEARNING_SUMMARY_KEPT_BEHIND_DEVIN_LOCAL_MESSAGE,
  MOVE_VIEWS_COMMAND,
  NATIVE_RUN_AND_DEBUG_VIEW_COMMAND,
  SHOW_LEARNING_SUMMARY_ACTION,
  SHOW_NATIVE_VARIABLES_COMMANDS,
  SHOW_NATIVE_VARIABLES_EXPAND_ATTEMPTS,
  SHOW_NATIVE_VARIABLES_MANUAL_STEP,
  SHOW_NATIVE_VARIABLES_SCOPES_TIMEOUT_MS,
  SHOW_NATIVE_VARIABLES_VALUES_WAIT_MS,
  SUMMARY_BESIDE_CHAT_MOVED_KEY,
  SUMMARY_DISPLACED_OFFER,
  SUMMARY_IN_CHAT_OFFER,
  SUMMARY_KEEP_PLACE_ACTION,
  SUMMARY_MOVE_REFUSED_NOTICE,
  SUMMARY_MOVE_UNCONFIRMED_NOTICE,
  SUMMARY_MOVE_VIEWS_TIMEOUT_MS,
  SUMMARY_OWN_SIDE_BAR_ENTRY_KEY,
  SUMMARY_OWN_SIDE_BAR_ENTRY_MOVE_ARGUMENT,
  SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS,
  SUMMARY_OWN_TAB_ACTION,
  SUMMARY_PLACEMENT_ACTION,
  SUMMARY_PLACEMENT_ANSWERED_KEY,
  SUMMARY_PLACEMENT_OFFER,
  type SummaryOwnSideBarEntryStatus,
} from '../constants'
import type { StudyWorkspace } from '../studyWorkspace'
import { type EditorHost, editorHost } from '../utils/editorHost'
import { sanitizeCause } from '../utils/sanitizeCause'
import { settledWithin } from '../utils/settledWithin'
import { showPlainNotice } from '../utils/showPlainNotice'

import type { LearningSummaryPlaceHost } from './learningSummaryPlaceHost'
import {
  type WorkspaceContext,
  showLearningSummaryFromNotice,
  tellKeyboardNoticeOnce,
} from './support'

/** When {@link StudyWorkspace} offers Cursor's learner the Move View step for the Learning summary: after the summary was shown, or after Show Variables put Run and Debug in its place. */
type SummaryPlacementOccasion = 'summary-shown' | 'summary-displaced'

/** What the Move View offer says on each occasion. */
const SUMMARY_PLACEMENT_OFFER_TEXTS: Record<SummaryPlacementOccasion, string> =
  {
    'summary-shown': SUMMARY_PLACEMENT_OFFER,
    'summary-displaced': SUMMARY_DISPLACED_OFFER,
  }

/** When {@link StudyWorkspace} tells VS Code's learner about the Learning summary's own secondary side bar tab: a profile the older release moved into the Chat container, or whose summary was shown before the learner's first replay open, is asked, and a profile whose move the editor refused, or whose move gave no answer, is told, in every editor session until it answers, how to place the summary by hand (Cycle 0161, Issue 405, D1). */
type SummaryOwnTabOccasion =
  | 'in-chat-container'
  | 'shown-before-first-open'
  | 'move-refused'
  | 'move-unconfirmed'

/** What each {@link SummaryOwnTabOccasion}'s notification says and the buttons it offers, in the order shown. */
const SUMMARY_OWN_TAB_NOTICES: Record<
  SummaryOwnTabOccasion,
  { text: string; actions: string[] }
> = {
  'in-chat-container': {
    text: SUMMARY_IN_CHAT_OFFER,
    actions: [SUMMARY_OWN_TAB_ACTION, SUMMARY_KEEP_PLACE_ACTION],
  },
  // The same question for a view Codebook saw shown before the learner's first open: it may sit where the learner put it.
  'shown-before-first-open': {
    text: SUMMARY_IN_CHAT_OFFER,
    actions: [SUMMARY_OWN_TAB_ACTION, SUMMARY_KEEP_PLACE_ACTION],
  },
  'move-refused': {
    text: SUMMARY_MOVE_REFUSED_NOTICE,
    actions: [SUMMARY_PLACEMENT_ACTION],
  },
  'move-unconfirmed': {
    text: SUMMARY_MOVE_UNCONFIRMED_NOTICE,
    actions: [SUMMARY_PLACEMENT_ACTION],
  },
}

/**
 * What {@link LearningSummaryPlace.tellSummaryKeptBehindChat} tells in the editors whose agent stands in the side bar's head and has a control of its own for the way back; an editor without an entry is told {@link LEARNING_SUMMARY_KEPT_BEHIND_CHAT_MESSAGE}.
 * @example SUMMARY_KEPT_BEHIND_AGENT_MESSAGES.vscode // => undefined
 */
const SUMMARY_KEPT_BEHIND_AGENT_MESSAGES: Partial<Record<EditorHost, string>> =
  {
    antigravity: LEARNING_SUMMARY_KEPT_BEHIND_AGENT_PANEL_MESSAGE,
    devin: LEARNING_SUMMARY_KEPT_BEHIND_DEVIN_LOCAL_MESSAGE,
  }

/**
 * Finds the Learning summary its place beside the chat: it moves the view to an entry of its own once, offers the learner the step where the editor needs the learner's hand, and says so when the chat stands in front.
 *
 * {@link StudyWorkspace.showLearningSummary} and the commands Show Variables and Move Learning summary call it. It alone knows what it offered and began in this editor session.
 *
 * @example
 * private readonly learningSummaryPlace = new LearningSummaryPlace(createLearningSummaryPlaceHost(this))
 */
export class LearningSummaryPlace {
  constructor(private readonly host: LearningSummaryPlaceHost) {}

  /** The Move View offers {@link offerSummaryPlacement} and the own tab notices {@link tellSummaryOwnTab} made in this editor session; each occasion is made at most once per session. */
  private readonly summaryPlacementOffersMade = new Set<
    SummaryPlacementOccasion | SummaryOwnTabOccasion
  >()
  /** Whether this editor session began the Learning summary's move into its own tab ({@link moveSummaryToOwnSideBarEntry}): the `pending` status it wrote is then its own move still running, not an earlier session's move that never answered. It is false again once that move is taken back ({@link takeBackPendingSummaryMove}) or gave no answer in time ({@link tellSummaryMoveUnconfirmed}), so a `pending` status found then is the unanswered kind. */
  private hasStartedSummaryMove = false
  /** Whether the editor showed the Learning summary view in the window of this session's move that opens when it begins to store `pending` and closes when it issues the move command ({@link moveSummaryToOwnSideBarEntry}); `undefined` outside that window. {@link noteSummaryShown} sets it, and {@link takeBackPendingSummaryMove} keeps such a show as `shown` instead of forgetting it, so the learner's next first open asks instead of moving (Issue 405, O9). A show after the command was issued is never kept here: that move is past its take-back. */
  private summaryShownBeforeMoveCommand: boolean | undefined

  /**
   * Decides whether {@link StudyWorkspace.showLearningSummary} leaves the Learning summary behind the view in front of the secondary side bar: VS Code's view focus command opens the summary's container there even with `preserveFocus` (1.140.0 `workbench.desktop.main.js` 1639:157175), which hides the container in front and removes its element (1106:186495, 1106:190002). That is VS Code's chat by default (3507:75273), so an agent's entry would hide the agent's answer and drop the learner's keyboard.
   * @param keepsSideBarFront - Whether the entry is an agent's ({@link StudyWorkspace.open} with `forAgent`).
   * @returns
   * - `true` for an agent's entry in VS Code while the summary is not shown: nothing is brought to the front.
   * - `false` for the learner's entry, in Cursor (which puts the summary in the primary side bar), and for a summary already shown, whose focus command changes no container.
   * @example this.keepsSummaryBehindSideBarFront(true) // => true in VS Code while the chat is in front of the secondary side bar
   */
  keepsSummaryBehindSideBarFront(keepsSideBarFront: boolean): boolean {
    return (
      keepsSideBarFront &&
      !this.host.isCursorHost() &&
      !this.host.summaryView?.visible
    )
  }

  /**
   * Decides whether an entry of {@link StudyWorkspace.open} is the learner's own replay entry, the only one that gives the Learning summary a tab of its own in the secondary side bar once per profile ({@link moveSummaryToOwnSideBarEntryOnce}); {@link StudyWorkspace.open} asks it for every load and passes the answer to {@link StudyWorkspace.showLearningSummary}.
   *
   * The Wiki's evidence open keeps the agent flag off, because it asks for no agent's placement rules, but it is no learner's choice of where the summary goes either; a move for it would spend the profile's first move, and the status that follows, on a visit the learner made to read the Wiki. Its reveal still shows the summary, and the summary view's own visibility event then records `shown` ({@link noteSummaryShown}), so the learner's own first open asks instead of moving, as after an agent's open the learner followed.
   * @param origin - The entry's origin ({@link StudyWorkspace.open}): `study` for the learner's own opens, `presentation` for a selection or a Return, `repository` for the Wiki's evidence.
   * @param forAgent - Whether an agent asked for the entry ({@link StudyWorkspace.open} with `forAgent`).
   * @returns `true` for the learner's own entry, `false` for an agent's and for the Wiki's.
   * @example this.isLearnersOwnReplayEntry('repository', false) // => false: the Wiki's evidence open moves no view
   * @example this.isLearnersOwnReplayEntry('study', false) // => true: the learner's Open replay may give the summary its own tab
   */
  isLearnersOwnReplayEntry(
    origin: NonNullable<Parameters<StudyWorkspace['open']>[1]>,
    forAgent: boolean,
  ): boolean {
    return !forAgent && origin !== 'repository'
  }

  /**
   * Decides whether {@link StudyWorkspace.showLearningSummary} brings Observed moments to the front of the bottom panel: its focus command opens the view's container there even with `preserveFocus` (VS Code 1.140.0 `workbench.desktop.main.js` 1639:157156 -> 1639:152215; Cursor 3.23.12 18332:33062), which hides the container in front, the learner's terminal or a chat moved into the panel, and removes its element with the keyboard inside (1106:186495, 1106:190002; Cursor 17501:98812). No API tells what the panel shows, and the replay's transport is also in the Learning summary.
   * @param revealPlayback - Whether the entry reveals the bottom controls at all (an explicit replay entry).
   * @param forAgent - Whether the entry is an agent's ({@link StudyWorkspace.open} with `forAgent`).
   * @returns
   * - `true` for the learner's replay entry, and for an agent's while Observed moments is shown already, whose focus command changes no container.
   * - `false` without a replay entry, and for an agent's entry while the panel shows something else or nothing (row 621).
   * @example this.revealsObservedMoments(true, true) // => false while the terminal stands in front of the bottom panel
   */
  revealsObservedMoments(revealPlayback: boolean, forAgent: boolean): boolean {
    return revealPlayback && (!forAgent || Boolean(this.host.moments?.visible))
  }

  /**
   * Tells the learner, once in an editor session, that the Learning summary of the replay an agent asked for waits behind the view in front of the secondary side bar, and its controls in the bottom panel's codebook tab ({@link LEARNING_SUMMARY_KEPT_BEHIND_CHAT_MESSAGE}); called by {@link StudyWorkspace.showLearningSummary} in place of bringing it to the front.
   *
   * Every sentence comes with one button, {@link SHOW_LEARNING_SUMMARY_ACTION}, the one route that exists everywhere: the head of Antigravity's and Devin Desktop's side bar shows only the agent's conversations and controls, and in a fresh VS Code profile, whose learner never opened a replay themselves, the summary still stands behind its own Activity Bar icon and not in the secondary side bar ({@link moveSummaryToOwnSideBarEntryOnce}). Its step ({@link showLearningSummaryFromNotice}) runs the learner's own Show Learning Summary command, not a method of this reader: the mark of this notice outlives the reader (the extension replaces it when the workspace's folders change), so a press must reach the reader the extension holds when it is pressed, which shows the summary where it stands ({@link StudyWorkspace.showLearningSummary} with no entry flags: nothing moves).
   * @example this.tellSummaryKeptBehindChat() // after an agent's codebook_playback open in VS Code
   */
  tellSummaryKeptBehindChat(): void {
    tellKeyboardNoticeOnce(
      'summaryBehindChat',
      SUMMARY_KEPT_BEHIND_AGENT_MESSAGES[editorHost(vscode.env)] ??
        LEARNING_SUMMARY_KEPT_BEHIND_CHAT_MESSAGE,
      {
        label: SHOW_LEARNING_SUMMARY_ACTION,
        run: showLearningSummaryFromNotice,
      },
    )
  }

  /**
   * Gives the Learning summary a tab of its own in the secondary side bar, once per profile, at the learner's own first replay open; {@link StudyWorkspace.showLearningSummary} (the learner's own entry, not an agent's or the Wiki's: {@link isLearnersOwnReplayEntry}) and the replay opening (through `ReplayOpeningHost.moveSummaryToOwnSideBarEntryOnce`) call it.
   *
   * The manifest declares the summary view in an Activity Bar container, because Cursor puts a view of a secondary side bar container into its primary side bar, and an empty container `codebookLearningSide` in the secondary side bar; VS Code's internal `vscode.moveViews` moves the view into that container ({@link moveSummaryToOwnSideBarEntry}). The move used to go to VS Code's Chat container, where the summary showed 120-140 px under the Chat view and hid its controls (Issue 405, D1).
   *
   * Five profiles differ. A profile that holds a placement status ({@link SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS} under {@link SUMMARY_OWN_SIDE_BAR_ENTRY_KEY}) is never moved again. Its `refused` status, and its `pending` status (the move gave no answer, because the editor ended during it), tell the learner how to place the summary by hand ({@link tellSummaryOwnTab}) in each editor session until that notice's button answers; `moved` and `answered` tell nothing. Its `shown` status ({@link noteSummaryShown}: the view was shown before this first open, so it may sit where the learner put it with the editor's own Move View command, and no API reports where a view stands) asks the learner ({@link tellSummaryOwnTab}) and never moves by itself. A profile that holds only {@link SUMMARY_BESIDE_CHAT_MOVED_KEY} was moved by the older release, and Codebook cannot tell that placement from one the learner chose afterwards, so it is asked ({@link tellSummaryOwnTab}) and never moved by itself. A fresh profile whose summary was never shown is moved now. Nothing happens in Cursor.
   *
   * @param assertCurrent - Throws when the entry that asks is no longer the current one ({@link StudyWorkspace.showLearningSummary}'s own check); it is called right before the move command is issued ({@link moveSummaryToOwnSideBarEntry}), so a superseded entry moves nothing. A caller that has no entry to check names none.
   * @throws What `assertCurrent` throws when the entry was superseded while the placement status was being stored; the move is then not issued and the status that entry wrote is taken back.
   * @example await this.moveSummaryToOwnSideBarEntryOnce()
   */
  async moveSummaryToOwnSideBarEntryOnce(
    assertCurrent?: () => void,
  ): Promise<void> {
    const state = this.host.context.globalState
    if (!state || this.host.isCursorHost()) return
    const status = state.get<unknown>(SUMMARY_OWN_SIDE_BAR_ENTRY_KEY)
    if (status !== undefined) {
      // A refused move stays owed to the learner as a notice, never as another automatic move.
      if (status === SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.refused)
        this.tellSummaryOwnTab('move-refused')
      // A pending status written by this session is its own move still running; one from an earlier session never got its answer, so the learner chooses the place.
      else if (
        status === SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.pending &&
        !this.hasStartedSummaryMove
      )
        this.tellSummaryOwnTab('move-unconfirmed')
      // A view shown before this open may sit where the learner put it: ask, never move by itself.
      else if (status === SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.shown)
        this.tellSummaryOwnTab('shown-before-first-open')
      return
    }
    // A place the older release chose may be one the learner kept: ask, never move by itself.
    if (state.get<boolean>(SUMMARY_BESIDE_CHAT_MOVED_KEY)) {
      this.tellSummaryOwnTab('in-chat-container')
      return
    }
    await this.moveSummaryToOwnSideBarEntry(state, assertCurrent, true)
  }

  /**
   * Keeps in the profile that the Learning summary view was shown before the learner's own first replay open, so that open asks instead of moving; the summary view's resolve and visibility listeners ({@link StudyWorkspace.installReaders}) call it with the view's visibility.
   *
   * No API tells where a view stands, and the editor's own Move View command opens the view where it lands, so a view that became visible while the profile holds no placement status may sit where the learner put it (the learner's click on the view's Activity Bar icon, that command, or an editor window that restored the view open). An agent's open in VS Code leaves a view that is not shown behind the chat ({@link keepsSummaryBehindSideBarFront}), so it shows nothing itself; when the view is shown already, it was recorded when it first showed. The Wiki's evidence open and the learner's actions that only show the view (Show Learning Summary, Focus Explanation, Read Explanation) show the view without moving it ({@link isLearnersOwnReplayEntry}, {@link StudyWorkspace.showLearningSummary}), so the event of that reveal records it, and the learner's first own open then asks instead of moving. The learner's own first open does not reach this: {@link moveSummaryToOwnSideBarEntryOnce} runs before {@link StudyWorkspace.showLearningSummary} reveals the view and writes `pending` first, so the events of that reveal find a status. Nothing is written in Cursor, which never moves, for a profile that holds any status, or for a profile of the older release, which is asked by its own flag. A write that fails is one more Output › Codebook line; the profile then holds no status, as if the view had not been shown. A show while this session's own move stores its `pending` status, before the move command is issued, is kept in {@link summaryShownBeforeMoveCommand} instead: the status is not this method's to write then, and {@link takeBackPendingSummaryMove} records it as `shown` if that move is taken back.
   *
   * @param isVisible - Whether the summary view is visible now.
   * @example this.noteSummaryShown(view.visible)
   */
  noteSummaryShown(isVisible: boolean): void {
    const state = this.host.context.globalState
    if (!isVisible || !state || this.host.isCursorHost()) return
    // A show while this session's move waits to issue its command is kept for the take-back of that move, which must not forget it.
    if (this.summaryShownBeforeMoveCommand !== undefined) {
      this.summaryShownBeforeMoveCommand = true
      return
    }
    // A stored status or the older release's flag already decides the learner's first open.
    if (
      state.get<unknown>(SUMMARY_OWN_SIDE_BAR_ENTRY_KEY) !== undefined ||
      state.get<boolean>(SUMMARY_BESIDE_CHAT_MOVED_KEY)
    )
      return
    void Promise.resolve(
      state.update(
        SUMMARY_OWN_SIDE_BAR_ENTRY_KEY,
        SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.shown,
      ),
    ).catch((writeError: unknown) =>
      this.logSummaryOwnSideBarEntryFailure(writeError),
    )
  }

  /**
   * Moves the Learning summary into its own secondary side bar container and keeps the placement status of {@link SUMMARY_OWN_SIDE_BAR_ENTRY_KEY} true to what happened; {@link moveSummaryToOwnSideBarEntryOnce} calls it for a fresh profile, and {@link answerSummaryOwnTab} calls it when the learner presses {@link SUMMARY_OWN_TAB_ACTION}.
   *
   * The `pending` status is written before the move and read back, so the move happens once and a place the learner chose afterwards is never overridden; a status that did not persist means no move. `moved` follows the command's return. A refused or missing command leaves the view in the Activity Bar, writes `refused` (no open retries the move), reports to Output › Codebook, and tells the learner in this session ({@link tellSummaryOwnTab}); later editor sessions tell the learner too. If the editor ends between the first write and the last, the profile still holds `pending`, which a later open answers with a notice ({@link moveSummaryToOwnSideBarEntryOnce}). One key holds all of it, so a failed write can never leave a second value that disagrees.
   *
   * The entry that asks owns the move: `assertCurrent` is called after `pending` is stored and right before the command is issued, so an entry superseded while the status was being stored issues nothing and takes back only the `pending` it wrote, which leaves the next entry the move (or, when the editor showed the summary while the status was being stored, the question: {@link takeBackPendingSummaryMove}). An automatic move whose entry stays current is held to the same question: the editor's showing of the view while the status was stored may be the learner's own placement, so no command is issued, `shown` is stored and the learner is asked as for a summary shown before the first open (Issue 405, O9); the learner's own answer to that question moves whatever the editor showed meanwhile. The command is bounded by {@link SUMMARY_MOVE_VIEWS_TIMEOUT_MS}: an editor that gives no answer in time leaves `pending` standing, tells the learner the move is unconfirmed ({@link SUMMARY_MOVE_UNCONFIRMED_NOTICE}, not a refusal) and lets the entry go on; an answer that comes later changes nothing.
   *
   * @param state - The profile-wide state of the extension context.
   * @param assertCurrent - Throws when the entry that asks is no longer the current one; a caller without an entry (the learner's button) names none.
   * @param isAutomatic - `true` for the move {@link moveSummaryToOwnSideBarEntryOnce} makes by itself at the learner's first replay open, which asks instead when the editor showed the summary while its status was stored; `false` (the default) for the learner's own answer ({@link answerSummaryOwnTab}), which always moves.
   * @throws What `assertCurrent` throws; every failure of the move itself is reported and told, never thrown.
   * @example await this.moveSummaryToOwnSideBarEntry(this.host.context.globalState)
   */
  private async moveSummaryToOwnSideBarEntry(
    state: NonNullable<WorkspaceContext['globalState']>,
    assertCurrent: () => void = (): void => {},
    isAutomatic = false,
  ): Promise<void> {
    this.hasStartedSummaryMove = true
    this.summaryShownBeforeMoveCommand = false
    try {
      await state.update(
        SUMMARY_OWN_SIDE_BAR_ENTRY_KEY,
        SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.pending,
      )
      // A status that did not persist would repeat the move at every open: no move without it.
      if (
        state.get<unknown>(SUMMARY_OWN_SIDE_BAR_ENTRY_KEY) !==
        SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.pending
      )
        throw new Error('The profile status of the summary move was not saved.')
    } catch (error) {
      this.summaryShownBeforeMoveCommand = undefined
      await this.refuseSummaryMove(state, error)
      return
    }
    // An entry superseded while the status was stored issues no move: the next entry moves, so only the status this one wrote is taken back (and a show of the summary during the write is kept as `shown`).
    try {
      assertCurrent()
    } catch (superseded) {
      await this.takeBackPendingSummaryMove(state)
      throw superseded
    }
    // An automatic move over a summary the editor showed while its status was stored asks instead; nothing is awaited between this check and the command below.
    if (isAutomatic && this.wasSummaryShownWhileMoveStatusStored()) {
      await this.takeBackPendingSummaryMove(state)
      this.tellSummaryOwnTab('shown-before-first-open')
      return
    }
    // The command is issued from here: a later show belongs to the move's own reveal, never to the window that a take-back reads.
    this.summaryShownBeforeMoveCommand = undefined
    try {
      const didAnswerInTime = await settledWithin(
        this.host.executeEditorCommand(
          MOVE_VIEWS_COMMAND,
          SUMMARY_OWN_SIDE_BAR_ENTRY_MOVE_ARGUMENT,
        ),
        SUMMARY_MOVE_VIEWS_TIMEOUT_MS,
      )
      // No answer is not a refusal: nobody knows where the summary sits, so `pending` stays and the learner is told so.
      if (!didAnswerInTime) {
        this.tellSummaryMoveUnconfirmed()
        return
      }
    } catch (error) {
      await this.refuseSummaryMove(state, error)
      return
    }
    await this.storeSummaryOwnSideBarEntryStatus(
      state,
      SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.moved,
    )
  }

  /**
   * Ends a move the editor or the profile refused: reports it, tells the learner in this session and writes `refused`; {@link moveSummaryToOwnSideBarEntry} calls it for a missing or rejecting command and for a status that did not persist.
   * @param state - The profile-wide state of the extension context.
   * @param error - What refused; the private roots are taken out of its text.
   * @example await this.refuseSummaryMove(state, new Error("command 'vscode.moveViews' not found"))
   */
  private async refuseSummaryMove(
    state: NonNullable<WorkspaceContext['globalState']>,
    error: unknown,
  ): Promise<void> {
    this.logSummaryOwnSideBarEntryFailure(error)
    this.tellSummaryOwnTab('move-refused')
    await this.storeSummaryOwnSideBarEntryStatus(
      state,
      SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.refused,
    )
  }

  /**
   * Tells whether the editor showed the Learning summary while the `pending` status of this session's own move was being stored, the show {@link noteSummaryShown} kept in {@link summaryShownBeforeMoveCommand} instead of writing it; {@link moveSummaryToOwnSideBarEntry} asks it right before it would issue an automatic move, and {@link takeBackPendingSummaryMove} asks it for a move that was taken back.
   *
   * It is a method of its own, because the move's own assignments narrow the field's type inside {@link moveSummaryToOwnSideBarEntry}, while the editor's events change it during the awaited write.
   *
   * @returns `true` when a show was recorded since the move's status write began and the command was not issued yet, `false` otherwise.
   * @example if (this.wasSummaryShownWhileMoveStatusStored()) return // the learner is asked instead of the summary being moved
   */
  private wasSummaryShownWhileMoveStatusStored(): boolean {
    return this.summaryShownBeforeMoveCommand === true
  }

  /**
   * Takes back the `pending` status of a move that was never issued, because its entry was superseded while the status was stored; {@link moveSummaryToOwnSideBarEntry} calls it, so the next entry of the learner finds a profile without a status and moves the summary.
   *
   * When the editor showed the summary while that status was stored ({@link summaryShownBeforeMoveCommand}), the take-back writes `shown` instead of removing the status: {@link noteSummaryShown} ignored that show, and the learner's next first open asks instead of moving a view that may sit where the learner put it (Issue 405, O9). A show after the command was issued is not part of this. {@link moveSummaryToOwnSideBarEntry} also calls it for an automatic move that stays current but met such a show, which then asks at once.
   *
   * Only a `pending` status is taken back, never another value. A write that fails is one more Output › Codebook line: the status then stays `pending`, and as this session no longer has a move under way ({@link hasStartedSummaryMove}), a later open tells the learner how to place the summary by hand.
   *
   * @param state - The profile-wide state of the extension context.
   * @example await this.takeBackPendingSummaryMove(state)
   */
  private async takeBackPendingSummaryMove(
    state: NonNullable<WorkspaceContext['globalState']>,
  ): Promise<void> {
    this.hasStartedSummaryMove = false
    const didShowWhilePending = this.wasSummaryShownWhileMoveStatusStored()
    this.summaryShownBeforeMoveCommand = undefined
    if (
      state.get<unknown>(SUMMARY_OWN_SIDE_BAR_ENTRY_KEY) !==
      SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.pending
    )
      return
    await Promise.resolve(
      state.update(
        SUMMARY_OWN_SIDE_BAR_ENTRY_KEY,
        didShowWhilePending
          ? SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.shown
          : undefined,
      ),
    ).catch((writeError: unknown) =>
      this.logSummaryOwnSideBarEntryFailure(writeError),
    )
  }

  /**
   * Tells the learner that the editor gave no answer to the summary's move within {@link SUMMARY_MOVE_VIEWS_TIMEOUT_MS}; {@link moveSummaryToOwnSideBarEntry} calls it and goes on.
   *
   * The profile keeps `pending`, the status a move that gave no answer leaves, so the move is never run again and a later session tells the same notice ({@link moveSummaryToOwnSideBarEntryOnce}). This session's move is no longer under way ({@link hasStartedSummaryMove}), so a reopen in the same reader finds the same state as the next session does.
   *
   * @example this.tellSummaryMoveUnconfirmed()
   */
  private tellSummaryMoveUnconfirmed(): void {
    this.hasStartedSummaryMove = false
    this.logSummaryOwnSideBarEntryFailure(
      new Error(
        `The editor gave no answer to ${MOVE_VIEWS_COMMAND} within ${SUMMARY_MOVE_VIEWS_TIMEOUT_MS} ms.`,
      ),
    )
    this.tellSummaryOwnTab('move-unconfirmed')
  }

  /**
   * Writes the placement status that follows a move's result; {@link moveSummaryToOwnSideBarEntry} calls it after the command returned or failed.
   *
   * A write that fails is one more Output › Codebook line and no error of the open: the status then stays at what it was (`pending`), which a later open answers with a notice, so the learner is never left without the way to place the summary.
   *
   * @param state - The profile-wide state of the extension context.
   * @param status - The status to keep.
   * @example await this.storeSummaryOwnSideBarEntryStatus(state, SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.moved)
   */
  private async storeSummaryOwnSideBarEntryStatus(
    state: NonNullable<WorkspaceContext['globalState']>,
    status: SummaryOwnSideBarEntryStatus,
  ): Promise<void> {
    await Promise.resolve(
      state.update(SUMMARY_OWN_SIDE_BAR_ENTRY_KEY, status),
    ).catch((writeError: unknown) =>
      this.logSummaryOwnSideBarEntryFailure(writeError),
    )
  }

  /**
   * Writes one line to Output › Codebook for a failure of the Learning summary's own tab; {@link refuseSummaryMove}, {@link tellSummaryMoveUnconfirmed}, {@link takeBackPendingSummaryMove} and {@link storeSummaryOwnSideBarEntryStatus} call it for the refused move, the move that gave no answer in time and a profile status they could not write.
   * @param error - The failure; the private roots are taken out of its text.
   * @example this.logSummaryOwnSideBarEntryFailure(new Error("command 'vscode.moveViews' not found"))
   */
  private logSummaryOwnSideBarEntryFailure(error: unknown): void {
    this.host.diagnostics?.log({
      surface: 'layout:summary-own-side-bar-entry',
      cause: sanitizeCause(error, this.host.privateRoots()),
    })
  }

  /**
   * Tells VS Code's learner about the Learning summary's own secondary side bar tab in a notification; {@link moveSummaryToOwnSideBarEntryOnce}, {@link refuseSummaryMove} and {@link tellSummaryMoveUnconfirmed} call it.
   *
   * `'in-chat-container'` asks a profile the older release moved into the Chat container ({@link SUMMARY_IN_CHAT_OFFER}) with two buttons, {@link SUMMARY_OWN_TAB_ACTION} and {@link SUMMARY_KEEP_PLACE_ACTION}; `'shown-before-first-open'` asks a profile whose summary was shown before the learner's first replay open ({@link noteSummaryShown}) the same, with the same text and buttons. `'move-refused'` follows a refused or missing `vscode.moveViews` ({@link SUMMARY_MOVE_REFUSED_NOTICE}), and `'move-unconfirmed'` a move that gave no answer, found as `pending` in the profile at a later open or met when the command did not answer in time ({@link SUMMARY_MOVE_UNCONFIRMED_NOTICE}); each has one button, {@link SUMMARY_PLACEMENT_ACTION}.
   *
   * Each occasion is told at most once per editor session. Only a pressed button is an answer ({@link answerSummaryOwnTab}): an unanswered or closed notification stores nothing, so it returns in the next editor session, as Cursor's offer ({@link offerSummaryPlacement}) does.
   *
   * @param occasion - Which of the notices to tell.
   * @example this.tellSummaryOwnTab('in-chat-container')
   */
  private tellSummaryOwnTab(occasion: SummaryOwnTabOccasion): void {
    if (this.summaryPlacementOffersMade.has(occasion)) return
    this.summaryPlacementOffersMade.add(occasion)
    const { text, actions } = SUMMARY_OWN_TAB_NOTICES[occasion]
    void (async (): Promise<void> => {
      const choice = await showPlainNotice(
        vscode.window,
        'information',
        text,
        ...actions,
      )
      if (choice) await this.answerSummaryOwnTab(occasion, choice)
    })().catch((error: unknown) => this.host.report('layout', error))
  }

  /**
   * Carries out the learner's answer to a notice of {@link tellSummaryOwnTab} and stores it in the profile, so the notice does not come back; {@link tellSummaryOwnTab} calls it with the pressed button.
   *
   * For `'move-refused'` and `'move-unconfirmed'` the button opens the editor's own Move View list ({@link moveLearningSummary}), because a refused command cannot usefully run again, and only then writes the `answered` status: a list that did not open leaves the status as it was, so the notice returns in the next session, and {@link tellSummaryOwnTab} reports the failure as a `layout` error. For `'in-chat-container'` and `'shown-before-first-open'`, {@link SUMMARY_KEEP_PLACE_ACTION} writes the `answered` status and moves nothing, and {@link SUMMARY_OWN_TAB_ACTION} runs the move ({@link moveSummaryToOwnSideBarEntry}).
   *
   * @param occasion - The notice that was told.
   * @param choice - The label of the button the learner pressed.
   * @throws Whatever the profile state or the editor's Move View command rejects with; {@link tellSummaryOwnTab} reports it.
   * @example await this.answerSummaryOwnTab('in-chat-container', 'Keep Current Place')
   */
  private async answerSummaryOwnTab(
    occasion: SummaryOwnTabOccasion,
    choice: string,
  ): Promise<void> {
    const state = this.host.context.globalState
    if (occasion === 'move-refused' || occasion === 'move-unconfirmed') {
      await this.host.moveLearningSummary()
      // The list opened: the learner took the step, so later sessions tell nothing.
      await state?.update(
        SUMMARY_OWN_SIDE_BAR_ENTRY_KEY,
        SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.answered,
      )
      return
    }
    if (!state) return
    if (choice === SUMMARY_KEEP_PLACE_ACTION)
      await state.update(
        SUMMARY_OWN_SIDE_BAR_ENTRY_KEY,
        SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.answered,
      )
    else await this.moveSummaryToOwnSideBarEntry(state)
  }

  /**
   * Offers Cursor's learner the editor's own Move View step in a notification; {@link StudyWorkspace.showLearningSummary} and {@link showNativeVariables} call it.
   *
   * The manifest contributes the summary's container to the Activity Bar in both hosts (F209), so the summary stands in the primary side bar
   * in Cursor, whose own chat containers refuse added views: no command of this extension can place the summary on the right.
   * VS Code gives the summary a tab of its own by itself at the learner's first replay open ({@link moveSummaryToOwnSideBarEntryOnce}), so nothing is offered there.
   *
   * Each occasion is offered at most once per editor session. Only the pressed button is an answer: Cursor removes an unanswered
   * notification by itself, so nothing is stored for it and the offer returns in the next editor session.
   *
   * @param occasion - `'summary-shown'` after the summary opened, offered until the learner took the step in this workspace; `'summary-displaced'` after Show Variables put Run and Debug in the summary's place, offered also when the step was taken before, because the summary then shares the side bar again.
   * @example this.offerSummaryPlacement('summary-shown')
   */
  offerSummaryPlacement(occasion: SummaryPlacementOccasion): void {
    if (!this.isSummaryPlacementOfferDue(occasion)) return
    this.summaryPlacementOffersMade.add(occasion)
    void (async (): Promise<void> => {
      const choice = await showPlainNotice(
        vscode.window,
        'information',
        SUMMARY_PLACEMENT_OFFER_TEXTS[occasion],
        SUMMARY_PLACEMENT_ACTION,
      )
      if (choice === SUMMARY_PLACEMENT_ACTION)
        await this.host.moveLearningSummary()
    })().catch((error: unknown) => this.host.report('layout', error))
  }

  /**
   * Decides for {@link offerSummaryPlacement} whether an occasion's offer is still to be made in this editor session.
   * @param occasion - The occasion the offer would be made for.
   * @returns `false` outside Cursor, after the same occasion's offer in this session, and for a shown summary once the learner took the step in this workspace; otherwise `true`.
   * @example this.isSummaryPlacementOfferDue('summary-displaced') // => true at the first Show Variables of a Cursor session that hid the summary
   */
  private isSummaryPlacementOfferDue(
    occasion: SummaryPlacementOccasion,
  ): boolean {
    if (
      !this.host.isCursorHost() ||
      this.summaryPlacementOffersMade.has(occasion)
    )
      return false
    // A displaced summary shares the side bar again, whatever was answered before.
    return (
      occasion === 'summary-displaced' ||
      !this.host.context.workspaceState.get<boolean>(
        SUMMARY_PLACEMENT_ANSWERED_KEY,
      )
    )
  }

  /**
   * Opens the editor's own Move View list for the Learning summary and remembers that the learner took the step; the command "Codebook: Move Learning Summary…" (the summary's title action in Cursor) and the button of {@link offerSummaryPlacement} call it.
   * @throws Whatever the workspace state or the editor's Move View command rejects with.
   * @example await workspace.moveLearningSummary()
   */
  async moveLearningSummary(): Promise<void> {
    await this.host.context.workspaceState.update(
      SUMMARY_PLACEMENT_ANSWERED_KEY,
      true,
    )
    // The editor's Move View list opens for the summary itself; the learner picks its destination there.
    await this.host.executeEditorCommand(
      'workbench.action.moveFocusedView',
      'codebook.learningSummary',
    )
  }

  /**
   * Shows the recorded values in the host's own Variables view; called by {@link ReaderControls.showVariables} for the reader's Show Variables control.
   *
   * A host may not register a command (neither VS Code 1.140 nor Cursor 3.23 has a `workbench.debug.variablesView.focus`), and running a missing one
   * leaves "command … not found" in the reader, so the host is asked which commands exist before any of them runs.
   *
   * The list commands act on the rows of the focused list, and Variables has none of the presented stop right after it took the focus:
   * a view that was hidden while the stop changed asks for the stop's scopes only in its deferred refresh (which then expands the first
   * scope itself), and a view opened for the first time needs a moment to fill its tree. So they run only after
   * {@link ReplayDebugger.awaitRetrieval} saw those scopes asked for and the values not arrive by themselves; every wait is bounded.
   * Each attempt focuses Variables again directly before its list commands, so a list the learner clicked during a wait is left alone.
   *
   * In Cursor, where the summary shares its side bar with Run and Debug, a press that put Run and Debug in the summary's place makes
   * the Move View offer of {@link offerSummaryPlacement}.
   *
   * @returns Resolves once Variables listed the recorded values or the list commands the host registers ran their bounded attempts, or its Run and Debug view opened, or the learner was told the manual step.
   * @throws Whatever a command the host does register throws.
   * @example await this.showNativeVariables()
   */
  async showNativeVariables(): Promise<void> {
    const hostCommands = new Set(await vscode.commands.getCommands(true))
    const [focusVariablesCommand, ...listCommands] =
      SHOW_NATIVE_VARIABLES_COMMANDS
    if (hostCommands.has(focusVariablesCommand)) {
      const wasSummaryVisible = Boolean(this.host.summaryView?.visible)
      await this.host.executeEditorCommand(focusVariablesCommand)
      // In Cursor the summary shares its side bar with Run and Debug, which the focus command just put in its place; the learner is told how to keep both.
      if (wasSummaryVisible && !this.host.summaryView?.visible)
        this.host.offerSummaryPlacement('summary-displaced')
      const debuggerView = this.host.replayDebuggers.current
      // Until Variables asked for this stop's scopes its tree holds no row of it; the bound covers a view that never asks.
      await debuggerView?.awaitRetrieval(
        'scopes',
        SHOW_NATIVE_VARIABLES_SCOPES_TIMEOUT_MS,
      )
      for (
        let attempt = 1;
        attempt <= SHOW_NATIVE_VARIABLES_EXPAND_ATTEMPTS;
        attempt++
      ) {
        // A refreshed view expands the first scope itself; the same wait lets a view that just opened fill its tree.
        const valuesListed = await debuggerView?.awaitRetrieval(
          'values',
          SHOW_NATIVE_VARIABLES_VALUES_WAIT_MS,
        )
        // A reader closed during the wait must not move the focus of whatever list the learner went on to.
        if (valuesListed || this.host.closing || this.host.disposed) return
        // The list commands act on whichever list holds the focus, and the learner may have clicked into another one during the waits: Variables gets the focus back first.
        await this.host.executeEditorCommand(focusVariablesCommand)
        for (const command of listCommands)
          if (hostCommands.has(command))
            await this.host.executeEditorCommand(command)
        // Without a historical session that can report the values, a second attempt has nothing to wait for.
        if (!debuggerView?.available) return
      }
      return
    }
    // Run and Debug is the nearest place this host can open; the reader's hint names the step that remains.
    if (hostCommands.has(NATIVE_RUN_AND_DEBUG_VIEW_COMMAND)) {
      await this.host.executeEditorCommand(NATIVE_RUN_AND_DEBUG_VIEW_COMMAND)
      return
    }
    // Nothing to run: one sentence instead of a failed command.
    void showPlainNotice(
      vscode.window,
      'information',
      SHOW_NATIVE_VARIABLES_MANUAL_STEP,
    )
  }

  /**
   * Says whether a Learning summary view is still the reader's and is shown, or hidden, as asked; the visibility listener {@link StudyWorkspace.installReaders} gives each summary view asks it twice, before and after it publishes.
   * @param view - The summary view whose visibility changed.
   * @param isVisible - The visibility to ask for.
   * @returns `true` when `view` is the reader's summary view and its visibility is `isVisible`; `false` for a replaced view.
   * @example if (this.isSummaryViewInState(view, false)) this.releaseHiddenSummaryFocus()
   */
  isSummaryViewInState(view: vscode.WebviewView, isVisible: boolean): boolean {
    return this.host.summaryView === view && Boolean(view.visible) === isVisible
  }
}
