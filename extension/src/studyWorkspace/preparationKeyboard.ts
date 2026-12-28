import * as vscode from 'vscode'

import {
  AGENT_SELECTION_FAILED_PANE_KEYBOARD_MESSAGES,
  AGENT_SELECTION_TOOK_KEYBOARD_MESSAGE,
  LEARNER_SELECTION_KINDS,
  PRESENTATION_READY_TIMEOUT_MS,
} from '../constants'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyWorkspace } from '../studyWorkspace'
import { editorSelectionState } from '../utils/editorSelectionState'
import { editorShowsDocument } from '../utils/editorShowsDocument'
import { isChatEditorTabInput } from '../utils/isChatEditorTabInput'
import { isCodebookPaneViewType } from '../utils/isCodebookPaneViewType'

import type { PreparedApplicationLayout } from './applicationEditorGroup'
import type { PreparationKeyboardHost } from './preparationKeyboardHost'
import type { ForeignTabFocusReturn } from './presentationGuards'
import { type ChatKeyboardReturnCause, tellKeyboardNoticeOnce } from './support'

/**
 * Gives the keyboard back to whoever had it before an Application preparation, once the pane is placed.
 * Made by {@link PreparationKeyboard.captureApplicationPreparationReturn} before the preparation's first editor command.
 * @example await returnFocus(signal, stillCurrent, assertPlaced, { onlyEditorPart: true, forAgentRun: false, tookKeyboard: true, ownedByReturn: false })
 */
export type ApplicationPreparationReturn = ReturnType<
  PreparationKeyboard['captureApplicationPreparationReturn']
>

/** What an Application preparation knows when it gives the keyboard back ({@link PreparationKeyboard.returnPreparationFocus}). */
export interface PreparedApplicationFocus {
  /** `true` when the measured main grid accounts for every editor group: no other editor part exists, so a chat can only be a view. */
  onlyEditorPart: boolean
  /** `true` for a live run's viewport, which an agent starts while the learner may be typing in a chat. */
  forAgentRun: boolean
  /** `true` when the preparation focused an editor group itself: the first group, or a leftover's for its proof, whose removal left the keyboard in the main editor. */
  tookKeyboard: boolean
  /** `true` when a Live Return prepares the group ({@link StudyWorkspace.returnCurrentSelection}): that Return gives a chat of another editor part its keyboard back itself, after its last effect ({@link StudyWorkspace.finishCurrentReturn}). */
  ownedByReturn: boolean
}

/**
 * Keeps the learner's keyboard through the preparation of the Application's group: it notes who has it before the first editor command, borrows the first group's editor where the editor must prove its focus, and gives the keyboard back or tells the learner where it is.
 *
 * {@link ApplicationEditorGroup} uses it around each preparation, and {@link StudyWorkspace} after an agent's Study selection and a refused presentation change.
 *
 * @example
 * private readonly preparationKeyboard = new PreparationKeyboard(createPreparationKeyboardHost(this))
 */
export class PreparationKeyboard {
  constructor(private readonly host: PreparationKeyboardHost) {}

  /** Set while an Application preparation gives the keyboard back after its placement ({@link returnPreparationFocusAsCodebook}): Codebook's own focus change, which {@link PresentationGuards.endSourceKeyboardPlacementAtLearnersMove} takes for no move of the learner's (Cycle 0046 row 692). */
  returningPreparationFocus = false

  /**
   * Builds the focus return a preparation runs after it left the native queue, shared by a fresh allocation ({@link ApplicationEditorGroup.reserveApplicationGroup}) and a run that reuses the kept Application ({@link RunStopFiles.prepareRetainedStopFileDestination}); the guard it makes refuses when the window lost focus or the learner moved the selection since the preparation.
   * @param input - The preparation's cancellation and guards, the focus return captured before its effects ({@link captureApplicationPreparationReturn}), whether the main editor is the only editor part, and whether one of its own commands took the keyboard.
   * @returns The deferred return, which {@link ApplicationEditorGroup.prepareApplicationGroup} calls once the queue is released.
   * @example const restore = this.createPreparationFocusRestore({ signal, assertCurrent, assertPlaced, returnFocus, onlyEditorPart: false, tookKeyboard: true })
   */
  createPreparationFocusRestore(input: {
    signal: AbortSignal | undefined
    assertCurrent: () => void
    assertPlaced: () => void
    returnFocus: ApplicationPreparationReturn
    onlyEditorPart: boolean
    tookKeyboard: boolean
  }): NonNullable<PreparedApplicationLayout['restoreFocus']> {
    const { signal, assertCurrent, assertPlaced, returnFocus, onlyEditorPart } =
      input
    const selections = JSON.stringify(
        vscode.window.activeTextEditor?.selections,
      ),
      ownedByReturn = this.host.returningCurrent !== undefined
    const stillCurrent = (): boolean => {
      try {
        assertCurrent()
        assertPlaced()
        return (
          vscode.window.state.focused &&
          JSON.stringify(vscode.window.activeTextEditor?.selections) ===
            selections
        )
      } catch {
        return false
      }
    }
    return async ({ proofKeptKeyboard, forAgentRun }): Promise<void> => {
      if (!stillCurrent()) return
      await this.returnPreparationFocusAsCodebook(() =>
        returnFocus(signal, stillCurrent, assertPlaced, {
          onlyEditorPart,
          forAgentRun,
          tookKeyboard: input.tookKeyboard || proofKeptKeyboard,
          ownedByReturn,
        }),
      )
      assertCurrent()
    }
  }

  /**
   * Captures the original focus-return targets for {@link ApplicationEditorGroup.reserveApplicationGroup} before any preparation effect, and the order in which a later return tries them.
   * @param existingPanel - App captured at transaction entry, when one already exists.
   * @param cancelEntryFocusReturn - A caller-owned final return suppresses a second fallback target.
   * @returns The focus return ({@link returnPreparationFocus}): it gives focus back to a foreign tab when one held it, otherwise to a focused Codebook panel, otherwise to the captured native focus, except beside a chat view (row 612). The caller still validates current input after placement.
   * @example
   * const returnFocus = this.captureApplicationPreparationReturn(existingPanel, cancelEntryFocusReturn)
   * await returnFocus(signal, stillCurrent, assertPlaced, { onlyEditorPart: true, forAgentRun: true, tookKeyboard: false, ownedByReturn: false }) // after the guarded placement in VS Code beside the chat view: nothing is focused, and the learner is told once that the new group may have the keyboard
   */
  captureApplicationPreparationReturn(
    existingPanel: vscode.WebviewPanel | undefined,
    cancelEntryFocusReturn?: () => void,
    chatReturn?: ForeignTabFocusReturn,
  ): (
    signal: AbortSignal | undefined,
    stillCurrent: () => boolean,
    assertPlaced: () => void,
    preparation: PreparedApplicationFocus,
  ) => Promise<void> {
    const focusedPanel = [existingPanel, this.host.contextPanel].find(
      (panel) => panel?.active,
    )
    // A return a leftover proof owes tells the learner that cause (row 648).
    const toldCause: ChatKeyboardReturnCause | undefined = chatReturn
      ? 'leftoverProof'
      : undefined
    const captured = {
      focusedPanel,
      // The tab a leftover proof took the keyboard from is the place to return to; the group the proof left with the keyboard is none (row 646).
      giveBack: chatReturn ?? this.host.retainForeignTabFocus(undefined),
      toldCause,
      restoreFocus:
        focusedPanel || cancelEntryFocusReturn || chatReturn
          ? undefined
          : this.host.capturePresentationFocus(undefined),
      knowsLearnersPlace: this.host.knowsLearnersPlace(focusedPanel),
      // Cursor 3.27.22 names a group of the main editor while its Agent chat input has the keyboard (N62 probe), so no foreign tab is remembered for that chat.
      chatPartHadKeyboard:
        !focusedPanel && !chatReturn && this.chatPartHasKeyboard(),
      // VS Code's chat opened as an editor tab is a chat, whose group's focus gives its input the keyboard (row 625).
      toChatEditorTab: isChatEditorTabInput(
        vscode.window.tabGroups.activeTabGroup.activeTab?.input,
        Reflect.get(vscode, 'TabInputChat'),
      ),
    }
    return async (
      signal,
      stillCurrent,
      assertPlaced,
      preparation,
    ): Promise<void> =>
      this.returnPreparationFocus(captured, {
        signal,
        stillCurrent,
        assertPlaced,
        preparation,
      })
  }

  /**
   * Runs an Application preparation's focus return as Codebook's own focus change, so the active text editor the editor reports meanwhile is no move of the learner's ({@link returningPreparationFocus}, read by {@link PresentationGuards.endSourceKeyboardPlacementAtLearnersMove}); called by the focus return {@link ApplicationEditorGroup.reserveApplicationGroup} answers, once the preparation is placed.
   * That return gives the keyboard back where it was before the preparation took it, with `showTextDocument` and `preserveFocus` false for a text editor ({@link StudyWorkspace.capturePresentationFocus}): the captured source a Study selection of Codebook's left the keyboard on stays Codebook's placement (row 642), and the learner's place stays as unknown as it was (rows 613 and 654). Taken for the learner's move, it made a Live entry's reentry keep that copy of the captured source beside the one it shows below the Application, and an agent's next request read the copy as the learner's known place (Cycle 0046 row 692).
   * @param focusReturn - The preparation's focus return.
   * @returns Once the focus return settled; the flag is cleared whether it resolved or threw.
   * @example await this.returnPreparationFocusAsCodebook(() => returnFocus(signal, stillCurrent, assertPlaced, preparation))
   */
  private async returnPreparationFocusAsCodebook(
    focusReturn: () => Promise<void>,
  ): Promise<void> {
    this.returningPreparationFocus = true
    try {
      await focusReturn()
    } finally {
      this.returningPreparationFocus = false
    }
  }

  /**
   * Gives the keyboard back once an Application preparation is placed, from what {@link captureApplicationPreparationReturn} captured before any of its effects; the focus return that method answers calls it, after {@link ApplicationEditorGroup.reserveApplicationGroup}'s guard.
   * A chat of another editor part that had the keyboard gets it back first. Otherwise the focus goes to the Codebook pane or the native place that had it, unless {@link settleKeyboardBesideChatView} settles it for an agent's run beside a chat view.
   * A Live Return ({@link StudyWorkspace.returnCurrentSelection}) gives a chat of another editor part its keyboard back itself at its end: a learner's Return adds nothing here, an agent's (codebook_return_current) only the rest of this return, and where a remembered tab waits for the Return's end, only the sentence that end tells if the tab gets nothing ({@link StudyWorkspace.owePreparationNotice}, row 625).
   * @param captured - The foreign tab's give-back ({@link StudyWorkspace.retainForeignTabFocus}), the Codebook panel that was active, the captured native focus ({@link StudyWorkspace.capturePresentationFocus}), whether the learner is known to work there, whether the foreign tab is VS Code's chat editor tab ({@link isChatEditorTabInput}), which gets its keyboard back like a chat of another editor part (row 625), and the cause a chat's return is told with: a leftover proof's, when the give-back is the one that proof owes (row 648).
   * @param placed - The preparation's cancellation, its guards for the current input and the placement, and what it knows of the editor parts and of its own focus.
   * @example
   * await this.returnPreparationFocus(captured, { signal, stillCurrent, assertPlaced, preparation: { onlyEditorPart: false, forAgentRun: true, tookKeyboard: true, ownedByReturn: false } }) // Cursor's chat tab gets the keyboard back
   */
  private async returnPreparationFocus(
    captured: {
      focusedPanel: vscode.WebviewPanel | undefined
      giveBack: ForeignTabFocusReturn
      restoreFocus:
        ReturnType<StudyWorkspace['capturePresentationFocus']> | undefined
      knowsLearnersPlace: boolean
      chatPartHadKeyboard: boolean
      toChatEditorTab: boolean
      toldCause: ChatKeyboardReturnCause | undefined
    },
    placed: {
      signal: AbortSignal | undefined
      stillCurrent: () => boolean
      assertPlaced: () => void
      preparation: PreparedApplicationFocus
    },
  ): Promise<void> {
    const { focusedPanel, giveBack, restoreFocus } = captured,
      { ownedByReturn, forAgentRun } = placed.preparation
    // A learner's Live Return adds no return before its own final handoff; an agent's still settles the keyboard beside a chat view (codebook_return_current).
    if (ownedByReturn && !forAgentRun) return
    // A chat that held the keyboard beside the main editor, or VS Code's chat editor tab of a main group (row 625), gets it back, from a Live Return only at its end; nothing else is focused after that return.
    // A give-back the editor refuses (its layout read or the chat's focus command rejects) is no return, and never a refusal of the placed preparation (OCR1-9).
    if (
      giveBack &&
      !ownedByReturn &&
      (await giveBack(
        !captured.toChatEditorTab,
        placed.stillCurrent,
        captured.toldCause,
      ).catch(() => false))
    )
      return
    // The Return's end tells the sentence only when the remembered tab gets nothing back (row 625).
    if (giveBack && ownedByReturn) {
      this.host.owePreparationNotice(
        placed.preparation,
        captured.knowsLearnersPlace,
      )
      return
    }
    // An agent's run started from Cursor's Agent chat, which Cursor 3.27.22 does not name as the active group, gives that chat its keyboard back through the chat's own command (N62).
    if (
      !giveBack &&
      forAgentRun &&
      captured.chatPartHadKeyboard &&
      !captured.knowsLearnersPlace &&
      (await this.returnKeyboardToChatPart(placed.stillCurrent))
    )
      return
    if (
      this.settleKeyboardBesideChatView(
        placed.preparation,
        captured.knowsLearnersPlace,
        placed.stillCurrent,
        // The captured source Codebook's own selection gave the keyboard is a known place (row 642).
        giveBack === undefined && !this.host.isCodebooksSourceKeyboard(),
      ) ||
      giveBack
    )
      return
    if (focusedPanel)
      await this.host.focusPresentationPanel(focusedPanel, placed.signal)
    else await restoreFocus?.(placed.signal, placed.assertPlaced)
  }

  /**
   * Says whether another editor part's chat input has the keyboard while the editor names a group of the main editor: the window is focused, no text editor and no Study pane is active, the named group shows no tab without an editor's input, and another group does, Cursor's Agent chat tab ({@link StudyWorkspace.namesAnotherEditorPartsTab}). Cursor 3.27.22 reports so with its Agent chat input focused beside an empty group or a preview file (N62 probe, 2026-10-30), where Cursor 3.23.12 named the chat's group; read by {@link captureApplicationPreparationReturn} before any effect.
   * A text editor the learner works in stays the active one while a view or the terminal has the keyboard, so this never reads a learner's file as the chat's place; a host input-less editor the learner focused (VS Code's Settings) is the named group's front tab and reads `false`.
   * @returns `true` in that state; `false` otherwise.
   * @example this.chatPartHasKeyboard() // => true while Cursor 3.27.22's Agent chat input has the keyboard beside an empty main group
   */
  chatPartHasKeyboard(): boolean {
    const active = vscode.window.tabGroups.activeTabGroup
    return (
      vscode.window.state.focused &&
      vscode.window.activeTextEditor === undefined &&
      !this.host.hasActiveStudyPane() &&
      !this.host.namesAnotherEditorPartsTab(active) &&
      vscode.window.tabGroups.all.some(
        (group) =>
          group !== active && this.host.namesAnotherEditorPartsTab(group),
      )
    )
  }

  /**
   * Gives Cursor's Agent chat its keyboard back after an agent's run's Application preparation took it, when {@link chatPartHasKeyboard} read the chat's place before the preparation and no foreign tab was remembered; called by {@link returnPreparationFocus}. The learner is told once, with the arrangement's sentence ({@link CHAT_KEYBOARD_RETURNED_MESSAGES}).
   * @param stillCurrent - The preparation's guard for the current input; a newer learner choice gets nothing.
   * @returns `true` once the chat's command ran; `false` where the host registers no chat command, the guard revoked the return, or the command was refused.
   * @example await this.returnKeyboardToChatPart(stillCurrent) // => true after composer.focusComposer in Cursor
   */
  async returnKeyboardToChatPart(
    stillCurrent: () => boolean,
  ): Promise<boolean> {
    const command = await this.host.chatFocusCommand()
    // A newer pause, replay or learner choice can revoke the return while native command discovery waits.
    if (!command || !stillCurrent()) return false
    return this.host
      .runFocusReturnCommand(command, 'arrangement', false)
      .catch(() => false)
  }

  /**
   * Settles the keyboard after an agent's run's Application preparation in the only editor part (VS Code, and Cursor with its chat in the side bar), where the active text editor and a pane's `active` flag read the same while a chat view has the keyboard (row 612): no file or pane is given the keyboard unless the learner is known to work there, and the learner is told once where it is or may be ({@link StudyWorkspace.tellPreparedApplicationKeyboard}); asked by {@link returnPreparationFocus} before it focuses anything.
   * @param preparation - Whether the main editor is the only editor part, whether the preparation is a live run's, and whether it focused an editor group.
   * @param knowsLearnersPlace - Whether a fresh sign of the learner's own hand in the active text editor ({@link PauseKeyboard.learnerWorksInActiveEditor}) or the Study pane's report ({@link StudyWorkspace.reportsKeyboard}) said where the keyboard was.
   * @param stillCurrent - The preparation's guard for the current input; a newer learner choice is told nothing.
   * @param noChatToReturnTo - Whether the preparation remembered no chat to give the keyboard back to. Beside another editor part (Cursor's chat part) the main editor was then the active part, and its file reads the same while the terminal or a view has the keyboard, since Cursor keeps the part that took the focus last as the active one after a click into them (Cursor 3.23.12 `workbench.desktop.main.js` 17501:84373, 17501:88693): the rule of the only editor part holds there too, so no file the learner is not known to work in gets the keyboard back for the replay's captured source to cover it (row 656).
   * @returns
   * - `true` when the keyboard stays where the preparation left it, and the learner was told once.
   * - `false` beside another editor part with a chat to give the keyboard back to, for a preparation that is not an agent's run, and for a place the learner is known to work in: the ordinary return goes on.
   * @example this.settleKeyboardBesideChatView({ onlyEditorPart: true, forAgentRun: true, tookKeyboard: true, ownedByReturn: false }, false, stillCurrent, true) // => true, after the notice
   */
  private settleKeyboardBesideChatView(
    preparation: PreparedApplicationFocus,
    knowsLearnersPlace: boolean,
    stillCurrent: () => boolean,
    noChatToReturnTo: boolean,
  ): boolean {
    // Only an agent's run whose main editor held the keyboard can find the learner typing in a view, and a known place still gets its keyboard back.
    if (
      !(preparation.onlyEditorPart || noChatToReturnTo) ||
      !preparation.forAgentRun ||
      knowsLearnersPlace
    )
      return false
    // A newer choice of the learner is told nothing; otherwise no path leaves the keyboard in the Application's group without a word (row 614).
    if (stillCurrent())
      this.host.tellPreparedApplicationKeyboard(preparation.tookKeyboard)
    return true
  }

  /**
   * Says whether the learner is known to type in the active text editor now, by a click or a key press there a moment ago ({@link PauseKeyboard.workedInEditorJustNow}), also at a stack frame; asked through the Repository Wiki reader's `knowsLearnerTypesInActiveEditor` control when an agent's cold Wiki entry begins ({@link RepositoryReader.open}, codebook_open_book, Cycle 0046 row 694), so that a Wiki created in front of that file gives the keyboard only to a learner known to have typed there.
   * The other signs {@link knowsLearnersPlace} reads for an agent's selection hold without a time bound: the learner's own move onto the captured source (row 654) and a sign given at a frame ({@link PresentationGuards.noteLearnersSignAtFrame}) say where the learner was then, while VS Code goes on reporting that editor as the active one after the learner went to its chat view. Taken here, they gave the Wiki the chat view's keyboard and told the learner that it opened in front of the file they were typing in (row 715).
   * @returns `true` within {@link LEARNER_SIGN_FRESH_MS} of such a click or key press while a text editor is active; `false` otherwise and without an active text editor.
   * @example workspace.knowsLearnerTypesInActiveEditor() // => true one second after the learner typed in auth.ts; false a minute after the learner moved onto the captured source without typing
   */
  knowsLearnerTypesInActiveEditor(): boolean {
    return (
      vscode.window.activeTextEditor !== undefined &&
      this.host.workedInEditorJustNow()
    )
  }

  /**
   * Names the column of the Study pane while it is the editor's active pane and its document reports that it has the keyboard ({@link StudyWorkspace.reportsKeyboard}); asked through the Repository Wiki reader's `studyPaneKeyboardColumn` control first whenever an agent's cold Wiki entry begins, before the active text editor, which the editor goes on reporting while the learner works in the pane ({@link RepositoryReader.open}, codebook_open_book, Cycle 0046 rows 705 and 729), so that a Wiki created in front of that pane gives the keyboard back to the learner who worked there.
   * @returns The pane's view column then; `undefined` without the Study pane, while another editor is the active one, and while its document reports no keyboard.
   * @example workspace.studyPaneKeyboardColumn() // => 2 after the learner moved the Study pane into the second group and clicked into it
   */
  studyPaneKeyboardColumn(): vscode.ViewColumn | undefined {
    const panel = this.host.contextPanel
    return panel &&
      this.host.reportsKeyboard(panel) &&
      this.host.isEditorsActivePane(panel)
      ? panel.viewColumn
      : undefined
  }

  /**
   * Says whether the learner is known to work where the keyboard is; asked by {@link captureApplicationPreparationReturn} and {@link StudyWorkspace.performPresentation} before any native effect of an agent's request.
   * Beside a chat view the active text editor stays the active one and a pane stays `active`, so only the learner's own sign tells: a click or a key press in the active text editor a moment ago ({@link PauseKeyboard.learnerWorksInActiveEditor}), the learner's own reported move onto the captured source that is still the active text editor ({@link PresentationGuards.endSourceKeyboardPlacementAtLearnersMove}, row 654), or the Study pane's own report that it has the keyboard ({@link StudyWorkspace.reportsKeyboard}).
   * @param focusedPanel - The Codebook pane that is the active editor, if any.
   * @returns `true` for such a sign, move or report; `false` otherwise, also for the Application pane, whose page sends no report.
   * @example this.knowsLearnersPlace(undefined) // => true one second after the learner's last key press in the active file
   */
  knowsLearnersPlace(focusedPanel: vscode.WebviewPanel | undefined): boolean {
    if (focusedPanel) return this.host.reportsKeyboard(focusedPanel)
    // The captured source the learner's own reported move reached is a known place too (row 654).
    return (
      vscode.window.activeTextEditor !== undefined &&
      (this.host.learnerWorksInActiveEditor() ||
        (this.host.learnerMovedToSource && this.isCapturedSourceActiveEditor()))
    )
  }

  /**
   * Decides, after an agent's Study selection placed its panes, whether the keyboard stays on the captured source the placement focused: in the only editor part (VS Code, and Cursor with its chat in the side bar) the place the selection captured reads the same while a chat view has the keyboard, so only a place the learner is known to work in gets it back, and the learner is told once where it is ({@link AGENT_SELECTION_TOOK_KEYBOARD_MESSAGE}, row 613). Asked by {@link PresentationChange.restoreReading} and {@link PresentationChange.giveFocusBackAfterFailure} in place of its ordinary return, also after a failed placement, where the sentence names the place the keyboard has then ({@link tellKeyboardPlaceAfterFailedSelection}, row 634).
   * The same holds beside another editor part (Cursor's Agent chat part) when the selection remembered no chat to give the keyboard back to: the main editor was then the active part, and Cursor reads its file the same while the terminal or a view has the keyboard (Cursor 3.23.12 `workbench.desktop.main.js` 17501:84373, 17501:88693), so the ordinary return gave an unproven file the keyboard, which the captured source then covered without a word when the two shared a group (row 656).
   * @param selection - What the agent's selection knew before any native effect; `undefined` for the learner's own selection, which keeps the ordinary return.
   * @param tellKeyboardPlace - Tells the learner where the keyboard stays; left out, the captured source's sentence of a placement that holds.
   * @returns
   * - `true` when the keyboard stays where the placement left it (the learner was told once).
   * - `false` for the learner's own selection, a place the learner is known to work in, and a chat that gets the keyboard back: the ordinary return goes on.
   * @example this.keepsKeyboardAfterAgentSelection({ knowsLearnersPlace: false, returnsToForeignTab: false }) // => true in VS Code, and in Cursor beside its chat part when no chat was remembered
   */
  keepsKeyboardAfterAgentSelection(
    selection:
      { knowsLearnersPlace: boolean; returnsToForeignTab: boolean } | undefined,
    tellKeyboardPlace: () => void = () => this.tellAgentSelectionKeyboard(),
  ): boolean {
    // The learner's own selection, a known place and a chat tab of another editor part keep the ordinary return.
    if (
      !selection ||
      selection.knowsLearnersPlace ||
      selection.returnsToForeignTab
    )
      return false
    tellKeyboardPlace()
    return true
  }

  /**
   * Tells the learner, once in an editor session for each place, where the keyboard is after an agent's Study selection failed once its placement had focused the captured source; passed by the failure path of {@link StudyWorkspace.performPresentation} to {@link keepsKeyboardAfterAgentSelection} (row 634).
   * The placement's guarantee that the captured source holds the keyboard ends with the failure: the editor may have given the Application pane or the Study pane the keyboard meanwhile, so the active one is read now.
   * - The Application pane or the Study pane that is active: its own sentence ({@link AGENT_SELECTION_FAILED_PANE_KEYBOARD_MESSAGES}).
   * - The captured source that is the active text editor: the failure's sentence for the source, which says that the arrangement could not be finished; never the sentence of a placement that holds ({@link AGENT_SELECTION_TOOK_KEYBOARD_MESSAGE}), which says that it was arranged (row 637).
   * - Any other place, which the learner chose or the editor does not tell: nothing.
   * @example this.tellKeyboardPlaceAfterFailedSelection() // the Application pane's sentence while that pane is active
   */
  tellKeyboardPlaceAfterFailedSelection(): void {
    if (this.host.app?.active)
      return this.tellFailedSelectionPaneKeyboard('application')
    if (this.host.contextPanel?.active)
      return this.tellFailedSelectionPaneKeyboard('study')
    if (this.isCapturedSourceActiveEditor())
      this.tellFailedSelectionPaneKeyboard('source')
  }

  /**
   * Counts the focus commands Codebook ran on the main editor's first group to measure the grid ({@link StudyWorkspace.mainEditorFocusBorrows}) or to prepare the Application's group ({@link StudyWorkspace.applicationFocusBorrows}); {@link StudyWorkspace.performPresentation} compares the count before and after a refused change (Cycle 0046 row 718).
   * @returns The sum of both counters.
   * @example this.focusBorrowCount() // => 2 after one measurement's borrow and one preparation's focus of the first group
   */
  focusBorrowCount(): number {
    return this.host.mainEditorFocusBorrows + this.host.applicationFocusBorrows
  }

  /**
   * Names the place that has the keyboard when a presentation change begins, for the give-back of {@link returnBorrowedKeyboardAfterRefusal}: the Application or Study pane by its own `active` flag, which {@link StudyWorkspace.capturePresentationFocus} asks first too, else a text editor that has the keyboard ({@link StudyWorkspace.activeTextEditorWithKeyboard}). VS Code goes on reporting the last text editor while a pane has the keyboard, and {@link StudyWorkspace.activeTextEditorWithKeyboard} reads past the panes' tabs for callers that ask the panes first, so a pane is asked before it (Cycle 0046 row 726).
   * @returns
   * - `'application'` or `'study'` while that pane is active.
   * - `'file'` while no pane is active and a text editor has the keyboard.
   * - `undefined` otherwise (a chat, a view or another tab has it).
   * @example this.keyboardHolderAtChange() // => 'study' after a click on the Study pane's tab while VS Code still reports notes.ts as the active text editor
   */
  keyboardHolderAtChange():
    | Exclude<
        keyof typeof AGENT_SELECTION_FAILED_PANE_KEYBOARD_MESSAGES,
        'source'
      >
    | undefined {
    if (this.host.app?.active) return 'application'
    if (this.host.contextPanel?.active) return 'study'
    return this.host.activeTextEditorWithKeyboard() !== undefined
      ? 'file'
      : undefined
  }

  /**
   * Gives the place that had the keyboard back what the measurement's borrow took, when a presentation change was refused after that borrow and before its placement moved the keyboard; called by {@link PresentationChange.giveFocusBackAfterFailure}'s refusal path (Cycle 0046 row 718).
   * Beside another editor part (Cursor's chat part) the measurement focuses the main editor's first group, and an Application preparation then inserts its group above it, whose own element takes the keyboard; a refusal afterwards closes that group, and the keyboard stays on the page body (C61 c61-cu-692: BODY from the insertion to the end, no focus command and no `showTextDocument` after the cleanup). The focus return the change captured shows the file again with the keyboard in its group, or focuses the pane that had it ({@link StudyWorkspace.capturePresentationFocus}), only while the keyboard is still where Codebook's effects left it ({@link assertKeyboardWhereBorrowLeftIt}). An agent's selection whose learner was not known to work there says which place has the keyboard again ({@link AGENT_SELECTION_FAILED_PANE_KEYBOARD_MESSAGES}: the `file`'s sentence, rows 613 and 656, or the pane's own, row 726); a chat that had the keyboard gets it back through the change's foreign-tab return instead.
   * @param restoreFocus - The focus return the change captured at its admission.
   * @param signal - The change's cancellation.
   * @param holder - The place that had the keyboard when the change began ({@link keyboardHolderAtChange}), which the sentence names.
   * @param knowsLearnersPlace - Whether the learner was known to work there: an agent's selection's sign or the Study pane's own report, `true` for the learner's own change.
   * @param learnerSignBefore - The moment of the learner's last click or key in a text editor when the change began.
   * @example await this.returnBorrowedKeyboardAfterRefusal(restoreFocus, signal, 'file', true, learnerSignBefore) // auth.ts has the keyboard again in its group
   */
  async returnBorrowedKeyboardAfterRefusal(
    restoreFocus:
      ReturnType<StudyWorkspace['capturePresentationFocus']> | undefined,
    signal: AbortSignal,
    holder: NonNullable<
      ReturnType<PreparationKeyboard['keyboardHolderAtChange']>
    >,
    knowsLearnersPlace: boolean,
    learnerSignBefore: number | undefined,
  ): Promise<void> {
    const returned = await restoreFocus?.(signal, () =>
      this.assertKeyboardWhereBorrowLeftIt(learnerSignBefore),
    ).then(
      () => true,
      () => false,
    )
    // Only a place the learner was not known to work in is told about, by its own sentence (rows 613, 656 and 726).
    if (returned && !knowsLearnersPlace)
      this.tellFailedSelectionPaneKeyboard(holder)
  }

  /**
   * Refuses the give-back of {@link returnBorrowedKeyboardAfterRefusal} once the keyboard is no longer where the refused change's own effects left it: the window lost the focus, the learner clicked or typed in a text editor since the change began, the first group shows another tab in front than the one the borrow left there ({@link StudyWorkspace.firstGroupFrontAtBorrow}), or the editor reports a text editor other than that tab's, in the first group, which the borrow focused. A learner's tab click or an Explorer preview gives no sign of the learner's hand, so the first group's front tab and the active text editor tell that choice (Cycle 0046 row 728).
   * @param learnerSignBefore - The moment of the learner's last click or key in a text editor when the change began.
   * @throws An `Error` in any of those cases, and when no borrow noted its front tab; the learner's newer place keeps the keyboard.
   * @example this.assertKeyboardWhereBorrowLeftIt(learnerSignBefore) // passes while sign-in-form.tsx, the first group's file the borrow focused, is that group's front tab and the active text editor
   */
  private assertKeyboardWhereBorrowLeftIt(
    learnerSignBefore: number | undefined,
  ): void {
    const editor = vscode.window.activeTextEditor
    if (
      !vscode.window.state.focused ||
      this.host.learnerWorkedInEditorAtMs !== learnerSignBefore ||
      !this.isFirstGroupFrontAsBorrowLeftIt() ||
      (editor !== undefined &&
        (editor.viewColumn !== vscode.ViewColumn.One ||
          this.frontTabOfFirstGroup() !==
            this.textTabIdentity(editor.document.uri)))
    )
      throw new Error(
        'The keyboard moved after the refused arrangement; it stays where it is.',
      )
  }

  /**
   * Says whether the main editor's first group still shows in front the tab the last borrow of that group left there ({@link StudyWorkspace.firstGroupFrontAtBorrow}); asked by {@link assertKeyboardWhereBorrowLeftIt} before a refused change gives the keyboard back (row 728). A learner's click on another tab of that group gives no sign of the learner's hand, so the tab tells that choice.
   * @returns `true` while a borrow noted its front tab and the first group shows that tab in front; `false` otherwise.
   * @example this.isFirstGroupFrontAsBorrowLeftIt() // => false once the learner clicked README.md behind sign-in-form.tsx, the file the borrow focused
   */
  private isFirstGroupFrontAsBorrowLeftIt(): boolean {
    return (
      this.host.firstGroupFrontAtBorrow !== undefined &&
      this.frontTabOfFirstGroup() === this.host.firstGroupFrontAtBorrow
    )
  }

  /**
   * Names the tab in front of the main editor's first group by its input, for the borrow's note ({@link StudyWorkspace.firstGroupFrontAtBorrow}) and {@link assertKeyboardWhereBorrowLeftIt}: Cursor gives every tab and group a new object when a group closes, so the tab is known by what it shows.
   * @returns `text:` with a text tab's resource ({@link textTabIdentity}), `webview:` with a webview's view type, `tab:` with the label of any other tab, and `none` for a first group without a tab or no first group.
   * @example this.frontTabOfFirstGroup() // => 'text:file:///workspace/sign-in-form.tsx' while sign-in-form.tsx is in front of the first group
   */
  frontTabOfFirstGroup(): string {
    const tab = vscode.window.tabGroups.all.find(
      (group) => group.viewColumn === vscode.ViewColumn.One,
    )?.activeTab
    return tab ? this.tabIdentity(tab) : 'none'
  }

  /**
   * Latches whether the tab in front of the active group ({@link frontTabOfActiveGroup}) differs from the one at arming at any editor report since, so a learner who selects another tab and goes back to the first one is seen although two reads of the front tab are equal; asked by {@link StudyWorkspace.presentCommittedMomentKeepingLearnersKeyboard} around the wait of {@link StudyWorkspace.focusApplication}'s recovery.
   * Each report of the tabs, the groups or the active text editor reads the front tab at once, and `didSwitch` reads it once more for a switch the editor reported with no event. Codebook's own reveals of the recovery keep the keyboard (`preserveFocus`), so none of their reports shows another front tab.
   * @returns `didSwitch`, which says whether the front tab of the active group differed at any read since arming, and `dispose`, which ends the watch.
   * @example const tabWatch = this.watchFrontTabSwitchOfActiveGroup() // tabWatch.didSwitch() is true after the learner selected notes.ts and came back, tabWatch.dispose() ends it
   */
  watchFrontTabSwitchOfActiveGroup(): {
    didSwitch(): boolean
    dispose(): void
  } {
    const tabAtArming = this.frontTabOfActiveGroup()
    let hasSwitched = false
    const observe = (): void => {
      // Latched at the report: a later return to the first tab does not clear it.
      if (this.frontTabOfActiveGroup() !== tabAtArming) hasSwitched = true
    }
    const subscriptions = [
      vscode.window.tabGroups.onDidChangeTabs(observe),
      vscode.window.tabGroups.onDidChangeTabGroups(observe),
      vscode.window.onDidChangeActiveTextEditor(observe),
    ]
    return {
      didSwitch: (): boolean => {
        observe()
        return hasSwitched
      },
      dispose: (): void => {
        for (const subscription of subscriptions) subscription.dispose()
      },
    }
  }

  /**
   * Names the tab in front of the group the editor names as active, with that group's column, so two reads tell whether the learner selected another tab between them; asked by {@link watchFrontTabSwitchOfActiveGroup} for the wait of {@link StudyWorkspace.focusApplication}'s recovery.
   * The tab is named by what it shows ({@link tabIdentity}), so Cursor's new tab objects do not read as a move. Codebook's own reveals of the recovery keep the keyboard (`preserveFocus`), so they change neither the group nor its front tab.
   * @returns The active group's column and its front tab's identity, or `none` for a group without a tab.
   * @example this.frontTabOfActiveGroup() // => '3:text:file:///workspace/notes.ts' after the learner's click into notes.ts in the third group
   */
  private frontTabOfActiveGroup(): string {
    const group = vscode.window.tabGroups.activeTabGroup
    return `${group.viewColumn}:${group.activeTab ? this.tabIdentity(group.activeTab) : 'none'}`
  }

  /**
   * Names a tab by its input as {@link frontTabOfFirstGroup} names the first group's front tab, so tabs are compared across Cursor's new tab objects; asked by {@link frontTabOfFirstGroup} and {@link PresentationGuards.showsLearnersOtherTabInFirstGroup}, and for the first leftover proof's group by {@link LeftoverGroups.keyboardOwnerBeforeLeftoverProof} and {@link LeftoverGroups.showsAnotherLeftoverFront}.
   * @param tab - The tab.
   * @returns `text:` with a text tab's resource ({@link textTabIdentity}), `webview:` with a webview's view type, `tab:` with the label of any other tab.
   * @example this.tabIdentity(readmeTab) // => 'text:file:///workspace/README.md'
   */
  tabIdentity(tab: vscode.Tab): string {
    const input = tab.input
    if (input instanceof vscode.TabInputText)
      return this.textTabIdentity(input.uri)
    if (input instanceof vscode.TabInputWebview)
      return `webview:${input.viewType}`
    return `tab:${tab.label}`
  }

  /**
   * Names a text tab by its resource as {@link frontTabOfFirstGroup} does, so the active text editor's document can be compared with the first group's front tab, and with the front tab of the first leftover proof's group ({@link LeftoverGroups.movedKeyboardSinceLeftoverProof}).
   * @param uri - The text tab's or text editor's resource.
   * @returns `text:` followed by the resource.
   * @example this.textTabIdentity(editor.document.uri) // => 'text:file:///workspace/sign-in-form.tsx'
   */
  textTabIdentity(uri: vscode.Uri): `text:${string}` {
    return `text:${uri.toString()}`
  }

  /**
   * Tells the learner, once in an editor session for each place, that one of the reader's panes, its captured source or the learner's file has the keyboard after an agent's Study selection failed; called by {@link tellKeyboardPlaceAfterFailedSelection} and {@link returnBorrowedKeyboardAfterRefusal}.
   * @param pane - `'application'` for the Application pane, `'study'` for the Study pane, `'source'` for the captured source, `'file'` for the learner's file a refused arrangement gave the keyboard back.
   * @example this.tellFailedSelectionPaneKeyboard('source') // "Codebook could not finish the Study arrangement an agent asked for, and the captured source has the keyboard now. …"
   */
  private tellFailedSelectionPaneKeyboard(
    pane: keyof typeof AGENT_SELECTION_FAILED_PANE_KEYBOARD_MESSAGES,
  ): void {
    tellKeyboardNoticeOnce(
      `agentSelectionFailed:${pane}`,
      AGENT_SELECTION_FAILED_PANE_KEYBOARD_MESSAGES[pane],
    )
  }

  /**
   * Tells the learner once that the captured source has the keyboard, when an agent's Study selection could not give a remembered tab its keyboard back: the selection's panes stand in front of the group of VS Code's chat editor tab, which a Study selection always covers, since it takes every group of at most three (row 625). Called by {@link PresentationChange.answer}; a newer choice of the learner, anywhere but the captured source, is told nothing.
   * @example this.tellKeyboardLeftOnSource() // after codebook_presentation select covered the chat tab's group
   */
  tellKeyboardLeftOnSource(): void {
    if (this.isCapturedSourceActiveEditor()) this.tellAgentSelectionKeyboard()
  }

  /**
   * Says whether the captured source is the active text editor, which has the keyboard where no view does; asked by {@link tellKeyboardLeftOnSource} and {@link tellKeyboardPlaceAfterFailedSelection} before they tell the learner that the source has it, and by {@link StudyWorkspace.noteSourceKeyboardPlacement} before it notes Codebook's placement.
   * @returns `true` while the editor names the captured source's document as the active text editor; `false` for any other text editor, while no text editor is active, and without a captured source ({@link editorShowsDocument}, row 651).
   * @example this.isCapturedSourceActiveEditor() // => true right after a Study selection placed its panes
   */
  isCapturedSourceActiveEditor(): boolean {
    return editorShowsDocument(
      vscode.window.activeTextEditor,
      this.host.sourceUri,
    )
  }

  /**
   * Tells the learner, once in an editor session, that the captured source has the keyboard after an agent's Study selection placed the panes in the only editor part; called by {@link keepsKeyboardAfterAgentSelection}.
   * @example this.tellAgentSelectionKeyboard()
   */
  private tellAgentSelectionKeyboard(): void {
    tellKeyboardNoticeOnce(
      'agentSelection',
      AGENT_SELECTION_TOOK_KEYBOARD_MESSAGE,
    )
  }

  /**
   * Resolves the existing source/tab pair that {@link StudyWorkspace.focusApplicationSourceGroup} may borrow when the native main-part report is absent.
   * @param primary - The original first group; the retained source must still have a tab there.
   * @returns The retained source and its actual tab, or undefined without both; an active unrelated tab is never substituted.
   * @example const borrow = this.preparationSourceToBorrow(primary)
   */
  preparationSourceToBorrow(primary: vscode.TabGroup) {
    const retained = this.host.applicationPreparationSource
    if (!retained) return undefined
    const sourceTab = primary.tabs.find(
      (tab) => this.host.textTabUri(tab) === retained.document.uri.toString(),
    )
    return sourceTab ? { retained, sourceTab } : undefined
  }

  /**
   * Validates the native source borrow in {@link StudyWorkspace.focusApplicationSourceGroup} before that transaction releases its input listeners.
   * @param retained - The original source whose bytes must not change during the native call.
   * @param shown - The returned editor whose selections must match the original input.
   * @param before - Sticky departure state and source version/selections captured before borrowing focus.
   * @throws The existing preparation error if the source, selection, window or main input changed.
   * @example this.assertBorrowedPreparationSource(retained, shown, before)
   */
  assertBorrowedPreparationSource(
    retained: vscode.TextEditor,
    shown: vscode.TextEditor,
    before: { departed: boolean; version: number; selections: string },
  ): void {
    if (
      before.departed ||
      !vscode.window.state.focused ||
      retained.document.version !== before.version ||
      JSON.stringify(shown.selections) !== before.selections ||
      vscode.window.activeTextEditor?.document.uri.toString() !==
        retained.document.uri.toString() ||
      vscode.window.activeTextEditor.viewColumn !== vscode.ViewColumn.One
    )
      throw new Error(
        'Native source input changed during Application preparation; the newer choice was preserved.',
      )
  }

  /**
   * Captures primary-input authority for {@link StudyWorkspace.focusApplicationSourceGroup} before its native focus command.
   * @param primary - The measured first main group before focus is borrowed.
   * @param mainCount - Main-group count; an opaque input is admissible only when no separate editor part exists.
   * @param cancelEntryFocusReturn - Retires the caller's older focus return when the retained guard observes newer input.
   * @returns The existing sticky input receipt, or undefined when this primary cannot acknowledge focus.
   * @example const input = this.applicationPrimaryInput(primary, mainCount)
   */
  applicationPrimaryInput(
    primary: vscode.TabGroup,
    mainCount: number,
    cancelEntryFocusReturn?: () => void,
  ):
    | ReturnType<PreparationKeyboard['retainPreparationPrimaryInput']>
    | undefined {
    const input = primary.activeTab?.input,
      primarySource = this.primarySourceEditor(primary)
    // Text needs its actual editor; opaque input needs one fully measured editor part.
    return primarySource ||
      (!(input instanceof vscode.TabInputText) &&
        mainCount === vscode.window.tabGroups.all.length)
      ? this.retainPreparationPrimaryInput(
          primarySource,
          primary,
          cancelEntryFocusReturn,
        )
      : undefined
  }

  /**
   * Finds the visible source behind the first group's selected text tab for {@link StudyWorkspace.ensureApp} and {@link applicationPrimaryInput}.
   * @param primary - The already identified main first group, or undefined before one exists.
   * @returns Its matching visible editor; this lookup alone supplies no native keyboard acknowledgement.
   * @example const source = this.primarySourceEditor(primary)
   */
  primarySourceEditor(
    primary: vscode.TabGroup | undefined,
  ): vscode.TextEditor | undefined {
    const uri = this.host.textTabUri(primary?.activeTab)
    if (uri === undefined) return undefined
    return vscode.window.visibleTextEditors.find((editor) =>
      this.isFirstGroupEditorOf(editor, uri),
    )
  }

  /**
   * Tells that a text editor is the first main group's editor of a document: the source the App preparation borrows and the focus report it accepts; asked by {@link primarySourceEditor}, {@link retainPreparationPrimaryInput}, {@link StudyWorkspace.focusApplicationSourceGroup} and {@link MainEditorFocusBorrow.isPrimaryEditorReported}.
   * @param editor - A text editor, such as the active one, if the editor reports one.
   * @param uri - The document's URI as text.
   * @returns `true` when `editor` is in the first group and shows that document; `false` for another group, another document and no editor.
   * @example this.isFirstGroupEditorOf(vscode.window.activeTextEditor, primaryEditor.document.uri.toString())
   */
  isFirstGroupEditorOf(
    editor: vscode.TextEditor | undefined,
    uri: string,
  ): boolean {
    return (
      editor?.viewColumn === vscode.ViewColumn.One &&
      editor.document.uri.toString() === uri
    )
  }

  /**
   * Finds the Study's own Application pane when its tab is the one in front of the first main group, which is where a reopened Study leaves it in the learner's group; asked by {@link StudyWorkspace.focusApplicationSourceGroup} to take the first group's keyboard through that pane.
   * @returns The Application pane, or `undefined` when it is not the pane in front of column 1 (a learner file or no pane is), so the learner's source borrow stays as it is.
   * @example const pane = this.applicationPaneInFrontOfFirstGroup() // => the Application pane after Open Study Workspace put it in front of the learner's files
   */
  applicationPaneInFrontOfFirstGroup(): vscode.WebviewPanel | undefined {
    const pane = this.host.app,
      front = vscode.window.tabGroups.all.find(
        (group) => group.viewColumn === vscode.ViewColumn.One,
      )?.activeTab
    return pane?.viewColumn === vscode.ViewColumn.One &&
      front?.input instanceof vscode.TabInputWebview &&
      isCodebookPaneViewType(front.input.viewType, 'codebook.scopedBrowser')
      ? pane
      : undefined
  }

  /**
   * Tells that the Application pane in front of the first group reports itself active there; the pane's own report is the acknowledgement of {@link hasApplicationPreparationFocus} when Cursor names another group.
   * @returns `true` when the Application pane is in front of column 1 and reports itself active; `false` otherwise.
   * @example this.isApplicationPaneActiveInFirstGroup() // => true once the pane in front of the first group holds the keyboard
   */
  private isApplicationPaneActiveInFirstGroup(): boolean {
    return Boolean(this.applicationPaneInFrontOfFirstGroup()?.active)
  }

  /**
   * Takes the first group's keyboard through the Application pane in front of it, for {@link StudyWorkspace.focusApplicationSourceGroup} when `workbench.action.focusFirstEditorGroup` left that pane without a focus report.
   * The pane is revealed in place with the keyboard, so the learner's files stay behind it, and the wait for its own active report ends at {@link PRESENTATION_READY_TIMEOUT_MS}; a pane that never reports leaves {@link hasApplicationPreparationFocus} to refuse the preparation.
   * @param pane - The Application pane in front of the first group.
   * @param assertCurrent - The queue's lifetime/cancellation guard, checked on every poll of the wait and after it; a cancelled run throws its reason.
   * @throws When the learner changed a group or pane meanwhile ({@link StudyWorkspace.retainPresentationPlacement}), or the preparation was cancelled.
   * @example await this.focusFirstGroupThroughApplicationPane(pane, assertCurrent)
   */
  async focusFirstGroupThroughApplicationPane(
    pane: vscode.WebviewPanel,
    assertCurrent: () => void,
  ): Promise<void> {
    if (this.isApplicationPaneActiveInFirstGroup()) return
    const assertGroups = this.host.retainPresentationPlacement(
      'focusFirstGroupThroughApplicationPane/assertGroups',
      false,
    )
    // In place and with the keyboard: no column changes, so no learner file leaves its tab; noted as Codebook's own effect for the placement guards.
    this.host.revealPane(pane, undefined, false)
    await waitUntil(
      () => {
        // A cancelled run ends the wait with its reason instead of holding the layout queue.
        assertCurrent()
        return this.isApplicationPaneActiveInFirstGroup()
      },
      'the Application pane in the first group to report itself active',
      PRESENTATION_READY_TIMEOUT_MS,
    ).catch((error: unknown) => {
      // No report: the caller's focus check refuses with its own sentence.
      if (!(error instanceof WaitTimeoutError)) throw error
    })
    assertCurrent()
    assertGroups()
  }

  /**
   * Confirms the native focus result for {@link StudyWorkspace.focusApplicationSourceGroup} before it returns an allocation guard.
   * @param primary - The original first group, required by the empty single-part fallback.
   * @param mainCount - Main groups measured before the issued focus command.
   * @param sourceReceipt - The exact source or opaque-tab acknowledgement retained across that command.
   * @param tookPaneRoute - Whether this preparation took the first group's keyboard through the Application pane; then the pane's own active report is the only acknowledgement (the main editor's focus in the first group may be a file the learner brought in front of the pane), and without the pane route a stale report after the keyboard moved elsewhere proves nothing.
   * @returns After the pane route, whether the pane reports itself active in front of the first group; otherwise whether a current native report, retained acknowledgement, unchanged empty primary or the sole empty main group beside a chat part proves the destination.
   * @example this.hasApplicationPreparationFocus(primary, mainCount, input)
   */
  hasApplicationPreparationFocus(
    primary: vscode.TabGroup,
    mainCount: number,
    sourceReceipt:
      | ReturnType<PreparationKeyboard['retainPreparationPrimaryInput']>
      | undefined,
    tookPaneRoute: boolean,
  ): boolean {
    // After the pane route only the Application pane's own active report in front of the first group proves it, while Cursor may go on naming another group: a file the learner brought in front of that group meanwhile holds the main editor's focus there, not the pane, and the preparation is refused instead of placing beside a hidden view.
    if (tookPaneRoute) return this.isApplicationPaneActiveInFirstGroup()
    return (
      this.host.hasMainEditorFocus(vscode.ViewColumn.One) ||
      Boolean(sourceReceipt?.acknowledged()) ||
      (mainCount === vscode.window.tabGroups.all.length &&
        primary === vscode.window.tabGroups.activeTabGroup &&
        !primary.activeTab) ||
      // Beside Cursor's Agent chat the empty main group reports no focus and the chat's group stays the named one (rows 673, F389): that shape is the proof, as for the grid read.
      this.host.isSoleMainGroupBesideOtherPart(mainCount)
    )
  }

  /**
   * Retains primary native input across {@link StudyWorkspace.focusApplicationSourceGroup}'s command and its caller's allocation admission.
   * @param editor - The visible primary source, or undefined only for an opaque primary of a proved single editor part.
   * @param primary - Its original native group, including Cursor wrapper continuity.
   * @param cancelEntryFocusReturn - Revokes the entry's older return on a changed source/window/group.
   * @returns A source acknowledgement and sticky later-input guard, retained until the caller checks allocation admission and its native command settles.
   * @throws From the guard when source bytes, selections, native tab/group, window or later learner input change.
   * @example const receipt = this.retainPreparationPrimaryInput(editor, primary); receipt.assertRetained(); receipt.dispose()
   */
  private retainPreparationPrimaryInput(
    editor: vscode.TextEditor | undefined,
    primary: vscode.TabGroup,
    cancelEntryFocusReturn?: () => void,
  ) {
    const uri = editor?.document.uri.toString(),
      selectionState = editorSelectionState(editor),
      identity = this.host.editorGroupIdentities.get(primary),
      namedGroup = vscode.window.tabGroups.activeTabGroup,
      namedIdentity = this.host.editorGroupIdentities.get(namedGroup),
      namedTab = namedGroup.activeTab,
      initialEditor = vscode.window.activeTextEditor,
      assertGroups = this.host.retainPresentationPlacement(
        'retainPreparationPrimaryInput/assertGroups',
        false,
      ),
      primaryTabKey = this.host.readingTabKey(primary, primary.activeTab),
      primaryInput = JSON.stringify(primary.activeTab?.input),
      namedTabKey = this.host.readingTabKey(namedGroup, namedTab),
      primaryWebview =
        primary.activeTab?.input instanceof vscode.TabInputWebview
          ? primary.activeTab.input.viewType
          : undefined,
      primaryCloseRevision =
        primaryWebview && this.host.webviewCloseRevisions.get(primaryWebview)
    const matches = (current: vscode.TextEditor | undefined): boolean =>
      uri !== undefined
        ? this.isFirstGroupEditorOf(current, uri)
        : current === initialEditor
    if (identity === undefined)
      throw new Error(
        'The original primary source group cannot be identified safely.',
      )
    let acquired = editor ? matches(initialEditor) : namedIdentity === identity,
      departed = false
    // The opaque destination requires both its original input and its unchanged webview lifetime.
    const matchesPrimaryInput = (
      current: vscode.TabGroup,
      currentIdentity: symbol | undefined,
      currentKey: string | undefined,
    ): boolean =>
      currentIdentity === identity &&
      currentKey === primaryTabKey &&
      JSON.stringify(current.activeTab?.input) === primaryInput &&
      (!primaryWebview ||
        this.host.webviewCloseRevisions.get(primaryWebview) ===
          primaryCloseRevision)
    // A proved single-part opaque tab has no text-focus echo; its exact existing tab remains the allocation authority, including away-and-back changes.
    const observeOpaqueFocus = (): void => {
      if (editor) return
      const current = vscode.window.tabGroups.activeTabGroup,
        currentIdentity = this.host.editorGroupIdentities.get(current),
        currentKey = this.host.readingTabKey(current, current.activeTab),
        atPrimary = matchesPrimaryInput(current, currentIdentity, currentKey),
        atOrigin =
          currentIdentity === namedIdentity &&
          currentKey === namedTabKey &&
          current.activeTab === namedTab
      // Only the issued origin-to-primary handoff is allowed; an intermediate tab or a later departure stays revoked.
      if (!atPrimary && (acquired || !atOrigin)) departed = true
      acquired ||= atPrimary
    }
    /** Says whether the host reports another source than the one it named before the command: a learner choice. @example focusesAnotherSource(undefined) // => false */
    const focusesAnotherSource = (
      current: vscode.TextEditor | undefined,
    ): boolean => Boolean(current && current !== initialEditor)
    /** Observes the active editor on the text path: the issued focus may enter its original source; another source or a later departure never renews that permission. @example observeSourceFocus(vscode.window.activeTextEditor) */
    const observeSourceFocus = (
      current: vscode.TextEditor | undefined,
    ): void => {
      if (matches(current)) acquired = true
      else if (acquired || focusesAnotherSource(current)) departed = true
    }
    /** Observes the active editor on the opaque path: focusing an opaque tab may clear the host's last text-editor receipt, but another newly focused source is a learner choice. @example observeOpaqueEditor(undefined) */
    const observeOpaqueEditor = (
      current: vscode.TextEditor | undefined,
    ): void => {
      if (focusesAnotherSource(current)) departed = true
      observeOpaqueFocus()
    }
    const subscriptions = [
      vscode.window.tabGroups.onDidChangeTabs(observeOpaqueFocus),
      vscode.window.tabGroups.onDidChangeTabGroups(observeOpaqueFocus),
      // The receipt's path is fixed when it is taken: a visible source, or an opaque tab without a text editor.
      vscode.window.onDidChangeActiveTextEditor(
        editor ? observeSourceFocus : observeOpaqueEditor,
      ),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        if (event.kind !== undefined && LEARNER_SELECTION_KINDS.has(event.kind))
          departed = true
      }),
      vscode.window.onDidChangeWindowState((state) => {
        if (!state.focused) departed = true
      }),
    ]
    return {
      assertRetained: (): void => {
        try {
          assertGroups()
          observeOpaqueFocus()
          const current = vscode.window.tabGroups.all.find(
            (group) => this.host.editorGroupIdentities.get(group) === identity,
          )
          if (
            departed ||
            !vscode.window.state.focused ||
            !this.retainsPreparationSource(current, editor, uri, selectionState)
          )
            throw new Error(
              'The primary source changed during Application preparation; the newer learner input was preserved.',
            )
        } catch (error) {
          cancelEntryFocusReturn?.()
          throw error
        }
      },
      acknowledged: (): boolean => {
        // No other editor part exists on the opaque path; the unchanged primary tab supplies its native destination without a guessed text editor.
        if (!editor)
          return (
            this.host.editorGroupIdentities.get(
              vscode.window.tabGroups.activeTabGroup,
            ) === identity
          )
        const focused = vscode.window.activeTextEditor
        if (
          !matches(focused) ||
          editorSelectionState(focused) !== selectionState
        )
          return false
        const current = vscode.window.tabGroups.activeTabGroup,
          currentIdentity = this.host.editorGroupIdentities.get(current)
        // Cursor can keep naming the same chat tab after reporting the explicitly focused primary source.
        return (
          currentIdentity === identity ||
          Boolean(
            namedIdentity !== undefined &&
            currentIdentity === namedIdentity &&
            this.host.hasSameNativeTab(namedTab, current.activeTab),
          )
        )
      },
      dispose: (): void => {
        for (const subscription of subscriptions) subscription.dispose()
      },
    }
  }

  /**
   * Checks the captured source/selection facts for {@link retainPreparationPrimaryInput}'s final guard; sticky opaque-tab departure remains with its observer.
   * @param current - The group resolved from the original primary identity.
   * @param editor - The captured text editor, or undefined for the separately guarded opaque path.
   * @param uri - The original source URI, when the capture has a text editor.
   * @param selectionState - Immutable original document version and selections.
   * @returns Whether the same primary column still carries those original source/input facts.
   * @example this.retainsPreparationSource(current, editor, uri, selectionState)
   */
  private retainsPreparationSource(
    current: vscode.TabGroup | undefined,
    editor: vscode.TextEditor | undefined,
    uri: string | undefined,
    selectionState: string,
  ): boolean {
    return (
      editorSelectionState(editor) === selectionState &&
      current?.viewColumn === vscode.ViewColumn.One &&
      (!editor || this.host.textTabUri(current?.activeTab) === uri)
    )
  }
}
