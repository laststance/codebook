import { SOURCE_SHOW_ECHO_WINDOW_MS } from '../constants'

/** What {@link SourceShowEcho} reads from the window and asks of the placement that owns it. */
export interface SourceShowEchoHost {
  /** The view column the placement shows its source in. */
  readonly sourceColumn: number
  /** The view column of the group the editor names active now. */
  activeColumn(): number | undefined
  /** Whether the active group shows one of this Study's own panes in front. */
  isOwnPaneInFront(): boolean
  /** Whether the placement's source holds the keyboard in its group. */
  isSourceFocused(): boolean
  /** Shows the source again with the keyboard, as the placement did. */
  showSource(): Promise<void>
  /** Throws the placement's refusal unless the source holds the keyboard with the selection the placement gave it. */
  assertSourceFocus(): void
  /** Gives up the placement for the learner's focus change, with the placement's own refusal; never returns. */
  refuse(): never
}

/**
 * Tells the editor's echo of a placement's source show from the learner's focus change as each group or tab change arrives, and gives the source its keyboard back after the echo; made by {@link StudyWorkspace}'s `placePresentation` before its source show and kept by `performPresentation` until the presentation hands the keyboard elsewhere.
 * VS Code 1.145.2 named the Study pane's group active again 8 ms after a placement's source took the keyboard, with no input of the learner, and a chat's first presentation refused so (Cycle 0158 Task 26). The echo is the first activation of another group that arrives within {@link SOURCE_SHOW_ECHO_WINDOW_MS} after the source took the keyboard (its group's activation, or the show's answer when no change reported it), with one of the Study's own panes in front. Every other activation after that moment is the learner's and spoils the echo: one later than the window, one of a group with another tab in front, a second activation, and another tab brought in front of the echo's group. A report that names the same group active again changes nothing.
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
  /** Set once an activation after the source took the keyboard was the learner's: no echo is accepted any more. */
  private spoiled = false
  /** While the show is pending and no change reported the source's activation: the first activation of another group with an own pane in front, the echo if the show's answer comes before any such report. */
  private echoBeforeAnswer: number | undefined
  /** Set when a second activation, or one without an own pane in front, came while the show was pending. */
  private learnerChangeBeforeAnswer = false
  /** Set when a guard took the echo and the keyboard has not been given back since. */
  private takenEcho = false
  /** Set once the keyboard went back, or the presentation handed it elsewhere: the echo is over. */
  private ended = false

  constructor(private readonly host: SourceShowEchoHost) {
    this.lastActiveColumn = host.activeColumn()
  }

  /**
   * Notes the editor's answer to the source show; called by the placement right after the show: when no change reported the source's activation before, the window runs from here.
   * @param atMs - When the show answered, from `performance.now()`.
   * @example echo.answered(performance.now())
   */
  answered(atMs: number): void {
    if (this.sourceFocusedAtMs !== undefined) return
    this.sourceFocusedAtMs = atMs
    // No change reported the source's activation: an activation that came while the show was pending followed it, and a later one is measured against the group active now.
    this.echoColumn = this.echoBeforeAnswer
    this.spoiled = this.learnerChangeBeforeAnswer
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
    this.observeAfterSourceFocus(
      atMs,
      this.sourceFocusedAtMs,
      column,
      activatedAnotherGroup,
    )
  }

  /**
   * Reads a change that arrives after the source took the keyboard; called by {@link observe}.
   * @param atMs - When the change arrived.
   * @param sourceFocusedAtMs - When the source took the keyboard.
   * @param column - The column the change names active.
   * @param activatedAnotherGroup - Whether it names another group active than the last change did.
   * @example this.observeAfterSourceFocus(1_008, 1_000, 3, true) // the Study pane's group 8 ms after the source took the keyboard: the echo
   */
  private observeAfterSourceFocus(
    atMs: number,
    sourceFocusedAtMs: number,
    column: number | undefined,
    activatedAnotherGroup: boolean,
  ): void {
    if (!activatedAnotherGroup) {
      // Another tab than one of the Study's own panes in front of the echo's group is the learner's.
      if (column === this.echoColumn && !this.host.isOwnPaneInFront())
        this.spoiled = true
      return
    }
    // The source has the keyboard again.
    if (column === this.host.sourceColumn) return
    const isEcho =
      this.echoColumn === undefined &&
      atMs - sourceFocusedAtMs <= SOURCE_SHOW_ECHO_WINDOW_MS &&
      this.host.isOwnPaneInFront()
    // The first activation soon after the show, with an own pane in front, is the editor's; any other is the learner's.
    if (isEcho) this.echoColumn = column
    else this.spoiled = true
  }

  /**
   * Reads a change that arrives while the source show is pending; called by {@link observe}.
   * @param atMs - When the change arrived.
   * @param column - The column the change names active.
   * @param activatedAnotherGroup - Whether it names another group active than the last change did.
   * @example this.observeWhileShowPending(atMs, 2, true) // the source's activation: the window runs from here
   */
  private observeWhileShowPending(
    atMs: number,
    column: number | undefined,
    activatedAnotherGroup: boolean,
  ): void {
    if (!activatedAnotherGroup) return
    // The source's activation: what came before it was no echo of it.
    if (column === this.host.sourceColumn) {
      this.sourceFocusedAtMs = atMs
      this.echoBeforeAnswer = undefined
      this.learnerChangeBeforeAnswer = false
      return
    }
    // The first activation with an own pane in front may be the echo, if the source's activation is never reported; any other is the learner's.
    if (this.echoBeforeAnswer === undefined && this.host.isOwnPaneInFront())
      this.echoBeforeAnswer = column
    else this.learnerChangeBeforeAnswer = true
  }

  /**
   * Says whether the active group now is the editor's echo of the source show; asked by the placement's focus guards before they refuse.
   * @returns `true` while the group the echo activated is the active one with an own pane in front and no activation of the learner's came after it; `false` otherwise.
   * @example echo.accepts() // => true when VS Code named the Study pane's group active 8 ms after the show
   */
  accepts(): boolean {
    const echoes =
      !this.spoiled &&
      !this.ended &&
      this.echoColumn !== undefined &&
      this.host.activeColumn() === this.echoColumn &&
      this.host.isOwnPaneInFront()
    // Noted, so the placement gives the source its keyboard back at its next step.
    if (echoes) this.takenEcho = true
    return echoes
  }

  /**
   * Gives the source back the keyboard the echo took; called by the placement before each pane it creates, while a created pane waits to register, after each await that follows, and by the presentation right after the placement, once the renderer acknowledged and before it hands the keyboard on.
   * @throws The placement's refusal when an activation of the learner's came after the source took the keyboard, or when the source lacks the keyboard or the placement's selection after it was shown again.
   * @example await echo.giveKeyboardBack() // shows the source again after the echo; does nothing otherwise
   */
  async giveKeyboardBack(): Promise<void> {
    if (this.ended) return
    if (this.spoiled) this.host.refuse()
    // An echo no guard asked about yet is taken here.
    if (!this.takenEcho && !this.host.isSourceFocused()) this.accepts()
    if (!this.takenEcho) return
    this.takenEcho = false
    this.ended = true
    // The source has the keyboard again of its own accord.
    if (this.host.isSourceFocused()) return
    await this.host.showSource()
    // A caret moved or another group activated during the show is the learner's.
    this.host.assertSourceFocus()
  }

  /**
   * Ends the echo once the presentation hands the keyboard elsewhere (back to the chat or the learner's tab); called by `performPresentation` right before it does: a later activation is then never the editor's echo, and the source never takes the keyboard back.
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
  giveKeyboardBack: async () => undefined,
  retire: () => undefined,
}
