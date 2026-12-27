import { setTimeout as delay } from 'node:timers/promises'

import {
  BOTTOM_PANEL_MIN_HEIGHT_CHANGE_PX,
  BOTTOM_PANEL_PROOF_ATTEMPTS,
  BOTTOM_PANEL_PROOF_INTERVAL_MS,
  PANE_HEIGHT_FIRST_ANSWER_TIMEOUT_MS,
  PANE_HEIGHT_RETRY_DELAY_MS,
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
  /** Waits until Codebook's own change of the panel's height ended ({@link ReplayPanelHeight.settled}). */
  heightSettled(): Promise<void>
  /** Told once the panel is known as the replay's, whose height Codebook may then fit to the controls. */
  claimed(): void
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
  /**
   * The {@link generation} the last {@link reveal} began: while it is the present one, the view's first appearance in this window is that replay's.
   * No end is noted when the command that shows the view answers: the editor reports a view it never showed before about 20 ms later (measured in VS Code 1.151.1).
   */
  private revealedGeneration?: number

  constructor(private readonly host: ReplayBottomPanelHost) {}

  /**
   * Shows the replay's controls and notes whether that opened the panel; the proof is read afterwards and holds up nothing.
   * The height is read right before: one read earlier, as a replay an agent opened was arranged, was compared with a pane the learner had made lower meanwhile with a terminal of their own.
   * @param show - Reveals the view.
   * @throws What `show` throws.
   */
  async reveal(show: () => PromiseLike<unknown>): Promise<void> {
    // A height read between two steps of an earlier replay would prove nothing.
    await this.host.heightSettled()
    // The view is in front already: whoever opened the panel, this reveal does not.
    if (this.host.isShown()) {
      await show()
      return
    }
    this.forget()
    const { generation } = this,
      heightBefore = await this.readFirstHeight()
    this.revealedGeneration = generation
    await show()
    if (heightBefore !== undefined) void this.prove(generation, heightBefore)
  }

  /**
   * Decides whose the panel is as the editor first shows its view in this window: the replay's only when a replay had opened it before the reload, so a learner who had it open themselves keeps it.
   * Why no clock tells a reload's panel from a later click of the learner: a busy machine asks for the view many seconds after the reload. The kept claim ends instead with the first run or replay that finds the view hidden ({@link isStillReplays}, {@link reveal}).
   */
  noteFirstShown(): void {
    if (this.revealedGeneration === this.generation) return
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
    await this.host.heightSettled()
    if (this.host.isShown()) return this.isUntouched()
    // The reload did not bring the panel back: one the learner opens later is theirs.
    if (!this.isRestored) this.host.keepClaim(false)
    return false
  }

  /** Whether the panel in front is the replay's at the height a replay left it at; the part of {@link isStillReplays} that {@link ReplayPanelHeight} asks between its own steps. @example await panel.isUntouched() // => false once the learner dragged its border */
  async isUntouched(): Promise<boolean> {
    // No height of the window before a reload is known.
    if (this.isRestored) return true
    const opened = this.openedHeightPx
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

  /** Whether the panel is known as the replay's, read without asking the pane; a change of the height shows only in {@link isStillReplays}. @example panel.isClaimed() // => true once the pane above got lower */
  isClaimed(): boolean {
    return this.isRestored || this.openedHeightPx !== undefined
  }

  /** Takes the pane's present height as the replay's after Codebook changed the panel's height itself, so {@link isStillReplays} does not read that as the learner's. Called by {@link ReplayPanelHeight}. @example await panel.noteOwnResize() */
  async noteOwnResize(): Promise<void> {
    if (this.openedHeightPx === undefined) return
    const { generation } = this,
      height = await this.readFirstHeight()
    if (height !== undefined && generation === this.generation)
      this.openedHeightPx = height
  }

  /** Asks a pane until its document answers, as a new one needs a moment; ends at once without a pane, and after {@link PANE_HEIGHT_FIRST_ANSWER_TIMEOUT_MS}. */
  private async readFirstHeight(): Promise<number | undefined> {
    const giveUpAtMs = performance.now() + PANE_HEIGHT_FIRST_ANSWER_TIMEOUT_MS
    while (this.host.hasPane() && performance.now() < giveUpAtMs) {
      const height = await this.host.readPaneHeight()
      if (height !== undefined) return height
      // A pane whose document runs before the editor laid it out answers at once, but with no height.
      await delay(PANE_HEIGHT_RETRY_DELAY_MS, undefined, { ref: false })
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
        this.host.claimed()
        return
      }
      await delay(BOTTOM_PANEL_PROOF_INTERVAL_MS, undefined, { ref: false })
    }
  }
}
