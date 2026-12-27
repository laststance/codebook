import { setTimeout as delay } from 'node:timers/promises'

import {
  CLOSE_BOTTOM_PANEL_COMMAND,
  PANEL_HEIGHT_STEP_PX,
  PANEL_HEIGHT_STEP_TIMEOUT_MS,
  PANEL_TITLE_ROW_MAX_PX,
  PANE_HEIGHT_RETRY_DELAY_MS,
  PANE_HEIGHT_SETTLE_MS,
  SHOW_OBSERVED_MOMENTS_COMMAND,
} from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  isHigher,
  isSameHeight,
  stepsBack,
  type EditorCommand,
  type PanelHeightRecord,
} from './panelHeightRecord'

/** What {@link UnseenPanelHeight} reads and asks of the window. */
export interface UnseenPanelHeightHost {
  /** Whether the replay's controls are the view in front of the open bottom panel. */
  isStripShown(): boolean
  /** Whether the editor area is one row of columns ({@link isOneRowOfColumns}). */
  hasOneRow(): Promise<boolean>
  /** Asks the pane above the panel for its height; `undefined` when none answers. */
  readPaneHeight(): Promise<number | undefined>
  /** Runs editor commands as one batch. */
  run(commands: readonly EditorCommand[]): Promise<unknown>
  readRecord(): PanelHeightRecord | undefined
  keepRecord(record: PanelHeightRecord | undefined): void
}

/** What the pane above says of the panel below it: open as low as Codebook made it, hidden since, or moved by the learner. */
type PanelPlace = 'low' | 'hidden' | 'moved'

/**
 * Gives the bottom panel its earlier height back while the strip of a replay's controls is not in front of it, with the pane above the panel as the only proof.
 *
 * Why: no API tells an extension how high the panel is, or whether it is open. The pane above does: its height beside the low panel is known, so the same height means that nobody touched the panel since, a height above it by just the low panel means that the panel is hidden, and every other height is the learner's. What the pane cannot tell is left alone, and waits for the strip ({@link ReplayPanelHeight}), which measures the panel itself.
 * A higher window makes the pane as high as a hidden panel does. So only a pane that was watched since the strip was in front proves a hidden panel; one that was covered meanwhile, or that showed another view in the open panel, does not: that view could be the learner's terminal, which giving the height back to a hidden panel would close.
 * {@link ReplayPanelHeight} makes one, tells it the pane's height beside the strip ({@link notePane}), and asks it to look when the strip was hidden, when the pane got another height ({@link follow}) and when a replay ends ({@link giveBackHidden}); it runs one call after the other.
 *
 * @example
 * const unseen = new UnseenPanelHeight(host)
 * unseen.notePane(630) // the strip stands at the height Codebook set
 * await unseen.follow() // the terminal came in front: it is as high as before the replay
 */
export class UnseenPanelHeight {
  /** How high the pane above is drawn over the low panel, and over the hidden one once it was seen so; absent while no pane could tell. `isWatched` while every look since the strip was in front found the panel as the strip left it, or hidden. */
  private pane?: { lowPx: number; hiddenPx?: number; isWatched: boolean }

  constructor(private readonly host: UnseenPanelHeightHost) {}

  /** Notes how high the pane above is drawn while the strip stands at the height Codebook set. @example unseen.notePane(630) */
  notePane(panePx: number): void {
    this.pane = { lowPx: panePx, isWatched: true }
  }

  /** Whether the pane can prove that the panel is hidden. @example unseen.watchesPane() // => false after a window reload, and once another tab covered the pane */
  watchesPane(): boolean {
    return this.pane?.isWatched ?? false
  }

  /** Notes that nobody saw the pane for a moment, in which the window can have got another height and the panel another view. @example unseen.loseSight() */
  loseSight(): void {
    if (this.pane) this.pane.isWatched = false
  }

  /** Forgets the pane's height, because another pane stands above the panel now. @example unseen.forgetPane() */
  forgetPane(): void {
    this.pane = undefined
  }

  /**
   * Gives the height back step by step while the panel is open as Codebook left it, and drops the record of a panel the learner moved.
   * @returns `true` for a panel that is proven to be hidden, at the height Codebook set.
   * @throws What the editor's refusal of a step throws.
   * @example await unseen.follow() // => false once the terminal has its height
   */
  async follow(): Promise<boolean> {
    let place = await this.readSettledPlace()
    while (place === 'low' && (await this.stepBack()))
      place = await this.readPlace()
    // The step moved nothing, or the panel was just being hidden while it was taken.
    if (place === 'low') place = await this.readSettledPlace()
    if (place === 'moved') this.host.keepRecord(undefined)
    if (place !== 'hidden') this.loseSight()
    return place === 'hidden'
  }

  /**
   * Gives a hidden panel its height back in one batch: shown without the keyboard, raised, and hidden again. The editor changes no height it does not draw, and the learner's terminal would open lower than it was.
   * Nothing happens without the proof that the panel is hidden, and nothing is sent a second time.
   * @param keyboard - What gives the keyboard back to its place, which hiding the panel takes; `'unknown'` leaves the panel as it is.
   * @throws What the editor's refusal throws.
   * @example await unseen.giveBackHidden(['workbench.action.focusAuxiliaryBar'])
   */
  async giveBackHidden(
    keyboard: readonly EditorCommand[] | 'unknown',
  ): Promise<void> {
    const isHidden = await this.follow(),
      record = this.host.readRecord()
    if (!isHidden || !record || record.isSentBack || keyboard === 'unknown')
      return
    this.host.keepRecord({ ...record, isSentBack: true })
    await this.host.run([
      { command: SHOW_OBSERVED_MOMENTS_COMMAND, args: { preserveFocus: true } },
      ...stepsBack(record.steps),
      CLOSE_BOTTOM_PANEL_COMMAND,
      ...keyboard,
    ])
  }

  /**
   * Reads what the pane above says once the editor had the time to lay it out.
   * Why: the first answer of a pane that comes back from behind another tab can be the height it had there. Beside a terminal the learner made higher meanwhile, that would look like the low panel.
   * @returns What {@link readPlace} gives.
   */
  private async readSettledPlace(): Promise<PanelPlace | undefined> {
    if (!this.host.readRecord() || !this.pane) return undefined
    await delay(PANE_HEIGHT_SETTLE_MS)
    // A page that is busy with its new height can miss the first question; a covered one is silent at once, both times.
    return (await this.readPlace()) ?? this.readPlace()
  }

  /** Reads what the pane above says now. @returns `undefined` while it cannot tell: no record, no pane that answers, groups one above the other, or the strip in front again, which tells more. */
  private async readPlace(): Promise<PanelPlace | undefined> {
    const record = this.host.readRecord()
    if (!record || !this.pane || !(await this.host.hasOneRow()))
      return undefined
    const panePx = await this.host.readPaneHeight()
    if (panePx === undefined || this.host.isStripShown()) return undefined
    return this.placeAt(panePx, record.setPx)
  }

  /** Reads a height of the pane. One above that over a hidden panel means that the window grew: the earlier heights then say nothing any more. The height over a hidden panel says nothing in a pane that was not watched. */
  private placeAt(panePx: number, setPx: number): PanelPlace | undefined {
    if (!this.pane) return undefined
    const { lowPx, hiddenPx, isWatched } = this.pane
    if (isSameHeight(panePx, lowPx)) return 'low'
    // Seen hidden once, the pane has one height over the hidden panel; before, the panel's title row is not known to the pixel.
    const [leastPx, mostPx] =
      hiddenPx === undefined
        ? [lowPx + setPx, lowPx + setPx + PANEL_TITLE_ROW_MAX_PX]
        : [hiddenPx, hiddenPx]
    if (isHigher(panePx, mostPx)) {
      this.forgetPane()
      return undefined
    }
    if (isHigher(leastPx, panePx)) return 'moved'
    if (!isWatched) return undefined
    this.pane = { lowPx, hiddenPx: panePx, isWatched }
    return 'hidden'
  }

  /** Takes one step back and proves it on the pane, which has to get as much lower. @returns `false` when it did anything else. */
  private async stepBack(): Promise<boolean> {
    const record = this.host.readRecord()
    if (!record || !this.pane) return false
    const { lowPx } = this.pane
    await this.host.run(stepsBack(1))
    const panePx = await this.readNextPaneHeight(lowPx)
    if (
      panePx === undefined ||
      !isSameHeight(panePx, lowPx - PANEL_HEIGHT_STEP_PX)
    )
      return false
    this.notePane(panePx)
    this.host.keepRecord(
      record.steps > 1
        ? {
            beforePx: record.beforePx,
            setPx: record.setPx + PANEL_HEIGHT_STEP_PX,
            steps: record.steps - 1,
          }
        : undefined,
    )
    return true
  }

  /** Waits, for a moment, until the pane above has another height, and gives it. */
  private readNextPaneHeight(fromPx: number): Promise<number | undefined> {
    let panePx: number | undefined
    return waitUntil(
      async () => {
        panePx = await this.host.readPaneHeight()
        return panePx !== undefined && !isSameHeight(panePx, fromPx)
      },
      'another height of the pane above the panel',
      PANEL_HEIGHT_STEP_TIMEOUT_MS,
      undefined,
      PANE_HEIGHT_RETRY_DELAY_MS,
    ).then(
      () => panePx,
      () => undefined,
    )
  }
}
