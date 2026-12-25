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
}

/**
 * Knows whether a replay of Codebook opened the bottom panel, so that the next run closes that panel and no other.
 *
 * Why: a replay shows its controls in the bottom panel, and the panel then took a third of the window from the next live run (goal version 16). No API tells whether the panel was open before: a terminal may have stood there, which belongs to the learner. So the pane above the panel tells it, which gets lower when the panel opens and keeps its height when only the view in front of an open panel changes.
 * {@link StudyWorkspace} reveals the replay's controls through {@link reveal}, tells {@link forget} when their view is hidden, and asks {@link isStillReplays} when a run starts. Without proof the panel is the learner's.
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
    await show()
    if (heightBefore !== undefined) void this.prove(generation, heightBefore)
  }

  /** Drops the claim: the learner hid the panel, or put another view in front of it. */
  forget(): void {
    this.generation++
    this.openedHeightPx = undefined
  }

  /**
   * Says whether the panel is still as the replay opened it; asked at the start of a run.
   * @returns `false` without proof, once the view was hidden, and after a change of the height, as when the learner dragged the panel's border.
   */
  async isStillReplays(): Promise<boolean> {
    const opened = this.openedHeightPx
    if (opened === undefined || !this.host.isShown()) return false
    const now = await this.host.readPaneHeight()
    return (
      this.openedHeightPx === opened &&
      (now === undefined ||
        Math.abs(now - opened) < BOTTOM_PANEL_MIN_HEIGHT_CHANGE_PX)
    )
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
        return
      }
      await delay(BOTTOM_PANEL_PROOF_INTERVAL_MS, undefined, { ref: false })
    }
  }
}
