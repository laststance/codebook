import { SOURCE_SHOW_ECHO_WINDOW_MS } from '../constants'

/** What {@link SourceShowEcho} reads from the window and asks of the placement that owns it. */
export interface SourceShowEchoHost {
  /** The view column the placement shows its source in. */
  readonly sourceColumn: number
  /** The view column of the group the editor names active now. */
  activeColumn(): number | undefined
  /** Whether the active group shows one of this Study's own panes in front. */
  isOwnPaneInFront(): boolean
  /** Whether the active group shows the placement's source in front. */
  isSourceInFront(): boolean
  /** Whether the placement's source holds the keyboard in its group. */
  isSourceFocused(): boolean
  /** Shows the source again with the keyboard, as the placement did, within the placement's bound. */
  showSource(): Promise<void>
  /** Throws the placement's refusal unless the source holds the keyboard with the selection the placement gave it. */
  assertSourceFocus(): void
  /** Gives up the placement for the learner's focus change, with the placement's own refusal; never returns. */
  refuse(): never
}

/**
 * Tells the editor's echo of a placement's source show from the learner's focus change as each group or tab change arrives, and gives the source its keyboard back after the echo; made by {@link StudyWorkspace}'s `placePresentation` before its source show and kept by `performPresentation` until the presentation hands the keyboard elsewhere or ends.
 * VS Code 1.145.2 named the Study pane's group active again 8 ms after a placement's source took the keyboard, with no input of the learner, and a chat's first presentation refused so (Cycle 0158 Task 26). The echo is the first activation of another group that arrives within {@link SOURCE_SHOW_ECHO_WINDOW_MS} after the source took the keyboard (its group's activation, or the show's answer when no change reported it), with one of the Study's own panes in front. Every other change after that moment is the learner's and spoils the echo: an activation later than the window, of a group with another tab in front, or a second one (also while the keyboard goes back), another tab brought in front of the echo's group, and another tab than the source in front of the source's group. An activation while the show is pending, before any change reported the source's activation, is the learner's too: its time cannot tell it from a click. A report that names the same group active again changes nothing.
 * @example
 * const echo = new SourceShowEcho(host) // before the show
 * echo.observe(performance.now()) // from the group and tab listeners
 * echo.answered(performance.now()) // after the show
 * if (!sourceFocused && echo.accepts()) return // the editor's echo, no change of the learner's
 * await echo.giveKeyboardBack() // the source has the keyboard again, or the placement refuses
 */
export class SourceShowEcho {
  /** When the source took the keyboard: its group's activation, or the show's answer when no change reported one first. */
  private sourceFocusedAtMs: number | undefined
  /** The column the last observed change named active. */
  private lastActiveColumn: number | undefined
  /** The column of the group the editor's echo activated. */
  private echoColumn: number | undefined
  /** Set once a change after the source took the keyboard was the learner's: no echo is accepted any more, and the keyboard's return refuses. */
  private spoiled = false
  /** Set when another group was activated while the show was pending and no change had reported the source's activation. */
  private learnerChangeBeforeAnswer = false
  /** Set when a guard took the echo and the keyboard has not been given back since. */
  private takenEcho = false
  /** Set once the keyboard's return took the echo: no activation is accepted any more, while changes are still observed until the return ends. */
  private consumed = false
  /** Set once the keyboard went back, or the presentation handed it elsewhere: the echo is over. */
  private ended = false

  constructor(private readonly host: SourceShowEchoHost) {
    this.lastActiveColumn = host.activeColumn()
  }

  /**
   * Notes the editor's answer to the source show; called by the placement right after the show: when no change reported the source's activation before, the window runs from here, and an activation that came while the show was pending is the learner's.
   * @param atMs - When the show answered, from `performance.now()`.
   * @example echo.answered(performance.now())
   */
  answered(atMs: number): void {
    if (this.sourceFocusedAtMs !== undefined) return
    this.sourceFocusedAtMs = atMs
    this.spoiled = this.learnerChangeBeforeAnswer
    // The show gave the source its group without a change reporting it: a later activation is measured against that group.
    this.lastActiveColumn = this.host.activeColumn()
  }

  /**
   * Reads one group or tab change as it arrives; called by the workspace's group and tab listeners while the echo is armed.
   * @param atMs - When the change arrived, from `performance.now()`.
   * @example echo.observe(performance.now()) // after VS Code named the Study pane's group active 8 ms after the show: the echo
   */
  observe(atMs: number): void {
    if (this.spoiled || this.ended) return
    const column = this.host.activeColumn()
    const activatedAnotherGroup = column !== this.lastActiveColumn
    this.lastActiveColumn = column
    if (this.sourceFocusedAtMs === undefined) {
      this.observeWhileShowPending(atMs, column, activatedAnotherGroup)
      return
    }
    if (activatedAnotherGroup)
      this.observeActivation(atMs, this.sourceFocusedAtMs, column)
    else this.observeFrontTab(column)
  }

  /**
   * Reads a change that arrives while the source show is pending; called by {@link observe}.
   * @param atMs - When the change arrived.
   * @param column - The column the change names active.
   * @param activatedAnotherGroup - Whether it names another group active than the last change did.
   * @example this.observeWhileShowPending(1_000, 2, true) // the source's activation: the window runs from here
   */
  private observeWhileShowPending(
    atMs: number,
    column: number | undefined,
    activatedAnotherGroup: boolean,
  ): void {
    if (!activatedAnotherGroup) return
    // The source's activation: what came before it was the show's to override, no echo of it.
    if (column === this.host.sourceColumn) {
      this.sourceFocusedAtMs = atMs
      this.learnerChangeBeforeAnswer = false
    } else this.learnerChangeBeforeAnswer = true
  }

  /**
   * Reads an activation of another group after the source took the keyboard; called by {@link observe}.
   * @param atMs - When the activation arrived.
   * @param sourceFocusedAtMs - When the source took the keyboard.
   * @param column - The column of the activated group.
   * @example this.observeActivation(1_008, 1_000, 3) // the Study pane's group 8 ms after the source took the keyboard: the echo
   */
  private observeActivation(
    atMs: number,
    sourceFocusedAtMs: number,
    column: number | undefined,
  ): void {
    // The source's group again: the source's return, unless another tab is in front there.
    if (column === this.host.sourceColumn) {
      if (!this.host.isSourceInFront()) this.spoiled = true
      return
    }
    const isEcho =
      this.echoColumn === undefined &&
      atMs - sourceFocusedAtMs <= SOURCE_SHOW_ECHO_WINDOW_MS &&
      this.host.isOwnPaneInFront()
    // The first activation soon after the show, with an own pane in front, is the editor's; any other is the learner's.
    if (isEcho) this.echoColumn = column
    else this.spoiled = true
  }

  /**
   * Reads a change that names the same group active, after the source took the keyboard; called by {@link observe}: another tab than an own pane in front of the echo's group, or than the source in front of the source's group, is the learner's.
   * @param column - The column of the active group.
   * @example this.observeFrontTab(2) // the learner's file brought in front of the source's group: spoiled
   */
  private observeFrontTab(column: number | undefined): void {
    const learnersTab =
      (column === this.echoColumn && !this.host.isOwnPaneInFront()) ||
      (column === this.host.sourceColumn && !this.host.isSourceInFront())
    if (learnersTab) this.spoiled = true
  }

  /**
   * Says whether the active group now is the editor's echo of the source show; asked by the placement's focus guards before they refuse.
   * @returns `true` while the group the echo activated is the active one with an own pane in front, the keyboard's return has not taken it and no change of the learner's came after it; `false` otherwise.
   * @example echo.accepts() // => true when VS Code named the Study pane's group active 8 ms after the show
   */
  accepts(): boolean {
    const echoes = !this.consumed && !this.ended && this.echoHolds()
    // Noted, so the placement gives the source its keyboard back at its next step.
    if (echoes) this.takenEcho = true
    return echoes
  }

  /**
   * Says whether the echo's group is still the active one with an own pane in front and no change of the learner's came; read by {@link accepts} and by {@link giveKeyboardBack} right before it shows the source.
   * @returns `true` while the echo holds.
   * @example this.echoHolds() // => false once the learner brought a file in front of the echo's group
   */
  private echoHolds(): boolean {
    return (
      !this.spoiled &&
      this.echoColumn !== undefined &&
      this.host.activeColumn() === this.echoColumn &&
      this.host.isOwnPaneInFront()
    )
  }

  /**
   * Gives the source back the keyboard the echo took; called by the placement before each pane it creates, while a created pane waits to register, after each await that follows, and by the presentation right after the placement, once the renderer acknowledged and before it confirms or hands the keyboard on.
   * @returns `true` when it showed the source again (the caller then checks that the panes still stand), `false` when there was nothing to give back.
   * @throws The placement's refusal when a change of the learner's came after the source took the keyboard (also during the return), or when the source lacks the keyboard or the placement's selection after it was shown again.
   * @example await echo.giveKeyboardBack() // shows the source again after the echo; does nothing otherwise
   */
  async giveKeyboardBack(): Promise<boolean> {
    if (this.ended || this.consumed) return false
    if (this.spoiled) this.host.refuse()
    // An echo no guard asked about yet is taken here.
    if (!this.takenEcho && !this.host.isSourceFocused()) this.accepts()
    if (!this.takenEcho) return false
    this.takenEcho = false
    this.consumed = true
    return this.showSourceForTheEcho()
  }

  /**
   * Shows the source again for the echo a guard took, unless the source got the keyboard back by itself; called by {@link giveKeyboardBack}, which already took the echo.
   * @returns `true` when it showed the source, `false` when the source had the keyboard again.
   * @throws The placement's refusal when a change of the learner's came since a guard took the echo or during the show, or when the source lacks the keyboard or the placement's selection after it.
   * @example await this.showSourceForTheEcho() // => true after the editor's echo took the keyboard
   */
  private async showSourceForTheEcho(): Promise<boolean> {
    // The source has the keyboard again of its own accord.
    if (this.host.isSourceFocused()) {
      this.ended = true
      return false
    }
    // A tab of the learner's came in front since a guard took the echo.
    if (!this.echoHolds()) this.host.refuse()
    await this.host.showSource()
    this.ended = true
    // An activation of the learner's during the show, or a caret moved, refuses.
    if (this.spoiled) this.host.refuse()
    this.host.assertSourceFocus()
    return true
  }

  /**
   * Ends the echo once the presentation hands the keyboard elsewhere (back to the chat or the learner's tab), or when it ends; called by `performPresentation`: a later activation is then never the editor's echo, and the source never takes the keyboard back.
   * @example echo.retire() // accepts() is false from now on
   */
  retire(): void {
    this.takenEcho = false
    this.ended = true
  }
}

/** The part of {@link SourceShowEcho} the presentation keeps after its placement. */
export type SourceShowEchoGuard = Pick<
  SourceShowEcho,
  'accepts' | 'giveKeyboardBack' | 'retire'
>

/** The guard of a presentation whose placement showed no source yet: it accepts no activation and gives nothing back. */
export const NO_SOURCE_SHOW_ECHO: SourceShowEchoGuard = {
  accepts: () => false,
  giveKeyboardBack: async () => false,
  retire: () => undefined,
}
