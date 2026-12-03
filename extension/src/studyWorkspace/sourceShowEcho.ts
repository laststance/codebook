import { SOURCE_SHOW_ECHO_WINDOW_MS } from '../constants'

/** What {@link SourceShowEcho} reads from the window and asks of the placement that owns it. */
export interface SourceShowEchoHost {
  /** When the placement issued its source show, from `performance.now()`. */
  readonly issuedAtMs: number
  /** When a group change last reported the active group, from `performance.now()`; `undefined` while none has reported the group that is active now. */
  activeGroupChangedAtMs(): number | undefined
  /** Whether the active group shows one of this Study's own panes in front. */
  isOwnPaneInFront(): boolean
  /** Whether the placement's source holds the keyboard in its group. */
  isSourceFocused(): boolean
  /** Shows the source again with the keyboard, as the placement did. */
  showSource(): Promise<void>
  /** Gives up the placement for the learner's focus change, with the placement's own refusal; never returns. */
  refuse(): never
}

/**
 * Tells the editor's echo of a placement's source show from the learner's focus change, and gives the source its keyboard back after one; made by {@link StudyWorkspace}'s `placePresentation` right after its source show and kept by `performPresentation` until the presentation hands the keyboard elsewhere.
 * VS Code 1.145.2 named the Study pane's group active again 8 ms after a placement's source took the keyboard, with no input of the learner, and a chat's first presentation refused so (Cycle 0158 Task 26). An activation counts as the editor's only when it arrived within {@link SOURCE_SHOW_ECHO_WINDOW_MS} after the show was issued and shows one of the Study's own panes in front, and only once: after the keyboard went back to the source, a later activation is the learner's again.
 * @example
 * const echo = new SourceShowEcho(host)
 * if (!sourceFocused && echo.accepts()) return // the editor's echo, no change of the learner's
 * await echo.giveKeyboardBack() // the source has the keyboard again, or the placement refuses
 */
export class SourceShowEcho {
  /** Set when an activation was taken for the echo and the keyboard has not been given back since. */
  private takenEcho = false
  /** Set once the keyboard went back after an echo: no later activation is the editor's. */
  private consumed = false

  constructor(private readonly host: SourceShowEchoHost) {}

  /**
   * Says whether the active group now is the editor's echo of the source show; asked by the placement's focus guards before they refuse.
   * @returns `true` for an own pane's group the editor named active within {@link SOURCE_SHOW_ECHO_WINDOW_MS} after the show, before any echo was given back; `false` otherwise.
   * @example echo.accepts() // => true when VS Code named the Study pane's group active 8 ms after the show
   */
  accepts(): boolean {
    const changedAtMs = this.host.activeGroupChangedAtMs()
    const sinceShowMs =
      changedAtMs === undefined
        ? Number.NaN
        : changedAtMs - this.host.issuedAtMs
    const echoes =
      !this.consumed &&
      sinceShowMs >= 0 &&
      sinceShowMs <= SOURCE_SHOW_ECHO_WINDOW_MS &&
      this.host.isOwnPaneInFront()
    // Noted, so the placement gives the source its keyboard back at its next step.
    if (echoes) this.takenEcho = true
    return echoes
  }

  /**
   * Gives the source back the keyboard an echo took; called by the placement before each pane it creates, while a created pane waits to register, after each await that follows, and by the presentation once the renderer acknowledged, where an echo may have arrived with no guard asking yet.
   * @throws The placement's refusal ({@link SourceShowEchoHost.refuse}) when the source does not hold the keyboard after it was shown again.
   * @example await echo.giveKeyboardBack() // shows the source again after an echo; does nothing otherwise
   */
  async giveKeyboardBack(): Promise<void> {
    // An echo that arrived after the last guard asked is taken here.
    if (!this.takenEcho && !this.host.isSourceFocused()) this.accepts()
    if (!this.takenEcho) return
    this.takenEcho = false
    this.consumed = true
    // The source has the keyboard again of its own accord.
    if (this.host.isSourceFocused()) return
    await this.host.showSource()
    // Another activation during the show is the learner's, or an echo the placement cannot tell from one.
    if (!this.host.isSourceFocused()) this.host.refuse()
  }

  /**
   * Ends the echo's allowance once the presentation hands the keyboard elsewhere (back to the chat or the learner's tab); called by `performPresentation` before it returns the keyboard: a later activation is then never the editor's echo of the show, and the source never takes the keyboard back.
   * @example echo.retire() // accepts() is false from now on
   */
  retire(): void {
    this.takenEcho = false
    this.consumed = true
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
