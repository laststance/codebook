import { setTimeout as delay } from 'node:timers/promises'

import {
  BOTTOM_PANEL_MIN_HEIGHT_CHANGE_PX,
  BOTTOM_PANEL_PROOF_ATTEMPTS,
  BOTTOM_PANEL_PROOF_INTERVAL_MS,
  PANE_HEIGHT_FIRST_ANSWER_TIMEOUT_MS,
} from '../constants'

/** What {@link ReplayBottomPanel} reads of the window. */
interface ReplayBottomPanelHost {
  /** Whether Observed moments, the replay's view in the bottom panel, is shown now. */
  isShown(): boolean
  /** Whether a pane stands above the bottom panel that could tell its height. */
  hasPane(): boolean
  /** Asks that pane once for its height; `undefined` when it does not answer soon. */
  readPaneHeight(): Promise<number | undefined>
  /** Whether the replay's claim was kept last, also by the window before a reload. */
  hasKeptClaim(): boolean
  /** Keeps for the window after a reload whether the panel is the replay's. */
  keepClaim(isReplays: boolean): void
}

/**
 * Knows whether a replay of Codebook opened the bottom panel, also before a window reload that brought the panel back, so that the next run closes that panel and no other.
 *
 * Why: a replay shows its controls in the bottom panel, and the panel then took a third of the window from the next live run (goal version 16). No API tells whether the panel was open before: a terminal may have stood there, which belongs to the learner. So the pane above the panel tells it, which gets lower when the panel opens and keeps its height when only the view in front of an open panel changes.
 * {@link StudyWorkspace} reveals the replay's controls through {@link reveal}, tells {@link noteFirstShown} when the editor first shows their view and {@link forget} when it is hidden, and asks {@link isStillReplays} when a run starts. Without proof the panel is the learner's.
 *
 * @example
 * const panel = new ReplayBottomPanel(host)
 * await panel.reveal(() => vscode.commands.executeCommand('codebook.observedMoments.focus'))
 * await panel.isStillReplays() // => true when the pane above got lower, and nobody moved the panel since
 */
export class ReplayBottomPanel {
  /** The height of the pane above once the panel stood below it; `undefined` while the panel is not known as the replay's. */
  private openedHeightPx?: number
  /** Counts the reveals and the losses, so a proof that comes late says nothing about a newer state. */
  private generation = 0

  /** Whether the editor brought the replay's panel back after a reload, and nobody left its view since. */
  private isRestored = false
  /** Whether {@link reveal} is showing the view now, so its first appearance is this window's replay's. */
  private isRevealing = false

  /** The height before the reveal, asked for as soon as the pane stands ({@link prepare}). */
  private heightBefore?: Promise<number | undefined>

  constructor(private readonly host: ReplayBottomPanelHost) {}

  /** Asks the pane for its height ahead of {@link reveal}, while the rest of the replay is arranged: a new pane's document needs a moment before it answers. */
  prepare(): void {
    if (!this.host.isShown()) this.heightBefore ??= this.readFirstHeight()
  }

  /**
   * Shows the replay's controls and notes whether that opened the panel; the proof is read afterwards and holds up nothing.
   * @param show - Reveals the view.
   * @throws What `show` throws.
   */
  async reveal(show: () => PromiseLike<unknown>): Promise<void> {
    // The view is in front already: whoever opened the panel, this reveal does not.
    if (this.host.isShown()) {
      await show()
      return
    }
    this.forget()
    this.prepare()
    const { generation } = this,
      heightBefore = await this.heightBefore
    this.heightBefore = undefined
    this.isRevealing = true
    try {
      await show()
    } finally {
      this.isRevealing = false
    }
    if (heightBefore !== undefined) void this.prove(generation, heightBefore)
  }

  /**
   * Decides whose the panel is as the editor first shows its view in this window: the replay's only when a replay had opened it before the reload, so a learner who had it open themselves keeps it.
   * Why no clock tells a reload's panel from a later click of the learner: a busy machine asks for the view many seconds after the reload. The kept claim ends instead with the first run or replay that finds the view hidden ({@link isStillReplays}, {@link reveal}).
   */
  noteFirstShown(): void {
    if (this.isRevealing) return
    this.isRestored = this.host.hasKeptClaim()
    if (!this.isRestored) this.forget()
  }

  /** Leaves a panel that a reload brought back to the learner, who works in it now; a panel this window's replay opened stays the replay's. */
  yieldRestored(): void {
    if (this.isRestored) this.forget()
  }

  /** Drops the claim: the learner hid the panel, or put another view in front of it. */
  forget(): void {
    this.generation++
    this.openedHeightPx = undefined
    this.isRestored = false
    this.host.keepClaim(false)
  }

  /**
   * Says whether the panel is still the replay's; asked at the start of a run and when a replay is left.
   * @returns `true` for a replay's panel that still shows its view, also after a reload; `false` without proof, once the view was hidden, and after a change of the height, as when the learner dragged the panel's border.
   */
  async isStillReplays(): Promise<boolean> {
    if (this.isRestored) return this.host.isShown()
    const opened = this.openedHeightPx
    if (!this.host.isShown()) {
      // The reload did not bring the panel back: one the learner opens later is theirs.
      this.host.keepClaim(false)
      return false
    }
    if (opened === undefined) return false
    const now = await this.host.readPaneHeight()
    if (this.openedHeightPx !== opened) return false
    if (
      now === undefined ||
      Math.abs(now - opened) < BOTTOM_PANEL_MIN_HEIGHT_CHANGE_PX
    )
      return true
    // A panel the learner resized is theirs from now on, also after a reload.
    this.forget()
    return false
  }

  /** Asks a pane until its document answers; ends at once without a pane, and after {@link PANE_HEIGHT_FIRST_ANSWER_TIMEOUT_MS}. */
  private async readFirstHeight(): Promise<number | undefined> {
    const giveUpAtMs = performance.now() + PANE_HEIGHT_FIRST_ANSWER_TIMEOUT_MS
    while (this.host.hasPane() && performance.now() < giveUpAtMs) {
      const height = await this.host.readPaneHeight()
      if (height !== undefined) return height
    }
    return undefined
  }

  /** Waits, for a moment, until the pane above got lower; the panel is the replay's from then on. */
  private async prove(generation: number, heightBefore: number): Promise<void> {
    for (let attempt = 0; attempt < BOTTOM_PANEL_PROOF_ATTEMPTS; attempt++) {
      const height = await this.host.readPaneHeight()
      if (generation !== this.generation) return
      // The editor may report the view as shown a moment after its command answered.
      if (
        height !== undefined &&
        this.host.isShown() &&
        heightBefore - height >= BOTTOM_PANEL_MIN_HEIGHT_CHANGE_PX
      ) {
        this.openedHeightPx = height
        this.host.keepClaim(true)
        return
      }
      await delay(BOTTOM_PANEL_PROOF_INTERVAL_MS, undefined, { ref: false })
    }
  }
}
