import { z } from 'zod'

import {
  LOWER_BOTTOM_PANEL_COMMAND,
  PANEL_HEIGHT_STEP_PX,
  PANEL_HEIGHT_STEP_TIMEOUT_MS,
  PANE_HEIGHT_RETRY_DELAY_MS,
  RAISE_BOTTOM_PANEL_COMMAND,
  UNPLACED_IFRAME_HEIGHT_PX,
  UNPLACED_IFRAME_WIDTH_PX,
} from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { PaneSize } from '../utils/readWebviewFocus'

import {
  isSameHeight,
  stepsBack,
  type EditorCommand,
  type PanelHeightRecord,
} from './panelHeightRecord'
import {
  UnseenPanelHeight,
  type UnseenPanelHeightHost,
} from './unseenPanelHeight'
import { ownerOfHeight } from './whosePanelHeight'

/** What the page of the replay's controls tells of itself ({@link installStripReport}), in CSS pixels. */
export const stripSizeSchema = z.strictObject({
  /** How high the page is drawn: the bottom panel without the editor's own title row. */
  heightPx: z.number().finite().nonnegative(),
  /** How wide it is drawn, which tells a page nobody laid out yet from a low one. */
  widthPx: z.number().finite().nonnegative(),
  /** What the controls of the shown replay need; absent while none is shown or one still loads. */
  replay: z
    .strictObject({
      /** Names the open of the replay: a study's id, or the number of the open. */
      open: z.string().min(1).max(200),
      /** The least height at which every control is seen without scrolling. */
      neededPx: z.number().finite().positive(),
      /** The height that leaves a line for a sentence under the controls as well. */
      roomyPx: z.number().finite().positive(),
      /** The height the page should not be above, if its controls allow. */
      limitPx: z.number().finite().positive(),
    })
    .optional(),
})
export type StripSize = z.infer<typeof stripSizeSchema>

/** What {@link ReplayPanelHeight} reads and asks of the window. */
export interface ReplayPanelHeightHost extends UnseenPanelHeightHost {
  /** Whether a replay opened the bottom panel ({@link ReplayBottomPanel.isClaimed}). */
  isReplaysPanel(): boolean
  /** Whether nobody changed the panel's height since; a panel the learner resized is theirs from then on ({@link ReplayBottomPanel.isUntouched}). */
  isUntouched(): Promise<boolean>
  /** Whether a replay is shown, and none is being left. */
  isReplayShown(): boolean
  /** Whether no replay is shown, and none is being left or opened. */
  isReplayOver(): boolean
  /** Leaves the panel to the learner, who made it higher or lower ({@link ReplayBottomPanel.forget}). */
  yieldPanel(): void
  /** Tells the panel's claim that Codebook changed the height itself ({@link ReplayBottomPanel.noteOwnResize}). */
  noteOwnResize(): Promise<void>
}

/** The way of one step: `lower` gives room to the panes above, `raise` gives it back to the panel. */
type StepDirection = 'lower' | 'raise'
const STEP_COMMANDS = {
  lower: LOWER_BOTTOM_PANEL_COMMAND,
  raise: RAISE_BOTTOM_PANEL_COMMAND,
} as const
const OPPOSITE = { lower: 'raise', raise: 'lower' } as const

/** Says whether a page runs that the editor has not laid out yet, which tells no height of the panel. @example isUnplaced({ heightPx: 150, widthPx: 1300 }) // => false */
const isUnplaced = ({ heightPx, widthPx }: StripSize): boolean =>
  heightPx === 0 ||
  (heightPx === UNPLACED_IFRAME_HEIGHT_PX &&
    widthPx === UNPLACED_IFRAME_WIDTH_PX)

/**
 * Makes the bottom panel a replay opened as low as the replay's controls allow, and gives it its earlier height back once the replay is over.
 *
 * Why: the editor opens the panel at the height it had last, a third of the window, and the controls need less than half of it; the recorded application and its source get the rest. But the editor has one height for the whole panel, so without the way back the learner's terminal would be lower after a replay than before.
 * {@link StudyWorkspace} passes on what the strip's page reports ({@link noteStrip}) and the pane above ({@link notePaneHeight}), tells when the panel is known as the replay's ({@link noteClaimed}), when another view came in front of it ({@link noteHidden}) and when the replay ends ({@link giveBack}, {@link giveBackAtEnd}). A run that starts and a second open wait for steps under way ({@link settled}).
 * A step is taken, forth or back, only from the height Codebook saw last: whose any other height is, says {@link ownerOfHeight}. In front, the strip measures the panel; behind another view and for a hidden panel the pane above tells ({@link UnseenPanelHeight}).
 *
 * @example
 * const height = new ReplayPanelHeight(host)
 * height.noteStrip({ heightPx: 258, widthPx: 1300, replay: { open: '3', neededPx: 76, roomyPx: 98, limitPx: 145 } }) // two steps: the strip is 138 px high
 * await height.giveBack() // 258 px again
 */
export class ReplayPanelHeight {
  /** The strip's last report; absent while its page is hidden or gone, whose size nobody knows. */
  private strip?: StripSize
  /** The open of a replay the panel was fitted to, with what its controls needed then, so that a later moment, a figure or the learner's own change of the height never brings a second fit. */
  private fitted?: { open: string; neededPx: number }
  /** How high the strip stood when Codebook looked at it last without a way back to keep that height ({@link look}): right before the first step of a fit, and while no replay is shown. */
  private seenPx?: number
  /** Whether a replay just opened the panel and nobody looked at it since: it has the height it was closed at then, whatever the learner did to it since an earlier replay. */
  private isJustClaimed = false
  /** Whether a way back in front of the strip already waits its turn. */
  private isReturnDue = false
  /** Whether a look at the pane above already waits its turn, so that a border that is dragged asks once. */
  private isPaneLookDue = false
  /** Whether Codebook's own steps move the strip right now, whose heights on the way are nobody's choice. */
  private isStepping = false
  /** The work under way and everything that waits behind it. */
  private turn: Promise<void> = Promise.resolve()
  private readonly unseen: UnseenPanelHeight

  constructor(private readonly host: ReplayPanelHeightHost) {
    this.unseen = new UnseenPanelHeight(host)
  }

  /** Takes a report of the strip's page: after each message it drew, and when its size or its content's changed. The page of a hidden strip keeps its old size and answers messages all the same: that says nothing of the panel. @example height.noteStrip({ heightPx: 258, widthPx: 1300 }) */
  noteStrip(strip: StripSize): void {
    if (!this.host.isStripShown() || isUnplaced(strip)) return
    this.strip = strip
    this.followStrip()
  }

  /** Notes that a replay opened the panel, and fits it if the page reported its controls already. @example height.noteClaimed() */
  noteClaimed(): void {
    this.isJustClaimed = true
    this.followStrip()
  }

  /** Forgets the size of a page that is hidden or gone: the panel can get another height behind another view. @example height.forgetStrip() */
  forgetStrip(): void {
    this.strip = undefined
    this.seenPx = undefined
  }

  /** Forgets the pane above, because another one stands there now. @example height.forgetPane() */
  forgetPane(): void {
    this.unseen.forgetPane()
  }

  /** Looks at the pane above once more, whose page told of a new height: beside the strip its height is noted, and without the strip it tells whether the panel was hidden, opened again or moved. @example height.notePaneHeight() */
  notePaneHeight(): void {
    if (this.isPaneLookDue || !this.host.readRecord()) return
    this.isPaneLookDue = true
    this.inBackground(async () => {
      this.isPaneLookDue = false
      if (this.host.isStripShown()) await this.notePaneBesideStrip()
      else await this.unseen.follow()
    })
  }

  /** Fits the panel to a replay that just finished loading or whose controls need more room now, or gives a height back that waited for the strip; called for each report and once the panel is known as the replay's. */
  private followStrip(): void {
    if (this.isFitDue()) this.fitInBackground()
    else if (this.host.isReplayOver()) this.followIdleStrip()
    if (this.standsAtSetHeight() && !this.unseen.watchesPane())
      this.notePaneHeight()
  }

  /** Starts to fit the panel to the replay that is shown: to either side for a new open, only up for one the panel was fitted to before. */
  private fitInBackground(): void {
    const replay = this.strip?.replay
    if (!replay) return
    const isRefit = replay.open === this.fitted?.open
    this.fitted = { open: replay.open, neededPx: replay.neededPx }
    this.inBackground(() => this.fit(replay.open, isRefit))
  }

  /** Gives a height back once no replay is shown any more, as after a reload, and otherwise watches for the learner's own change of it. */
  private followIdleStrip(): void {
    // The same replay is fitted again when it is opened again.
    this.fitted = undefined
    this.judgeHeight()
    if (!this.standsAtSetHeight()) {
      if (!this.host.readRecord()) this.look()
      return
    }
    if (this.isReturnDue) return
    this.isReturnDue = true
    this.inBackground(async () => {
      this.isReturnDue = false
      await this.giveBackShown([])
    })
  }

  /** Keeps the strip's height of now as the one Codebook saw last, from which any other is somebody's choice; one on the way of a step is no height to keep. */
  private look(): void {
    if (this.isStepping) return
    this.seenPx = this.strip?.heightPx
    this.isJustClaimed = false
  }

  /**
   * Finds out whose the strip's height is ({@link ownerOfHeight}), and settles what follows: at the height seen last a way back stays, and steps that were sent back moved nothing; at any other the way back ends, and a height that is the learner's makes a replay's panel theirs from then on: the next replay neither fits nor closes it.
   * Asked before something follows from the height, not at each report: a learner who maximizes the panel and brings it back changed nothing. Codebook's own steps pass other heights.
   */
  private judgeHeight(): void {
    const { strip } = this,
      record = this.host.readRecord()
    if (this.isStepping || !strip) return
    const owner = ownerOfHeight(
      strip.heightPx,
      record?.setPx ?? this.seenPx,
      record,
    )
    if (owner === 'codebook') {
      if (record?.isSentBack)
        this.host.keepRecord({ ...record, isSentBack: false })
      return
    }
    if (record) this.host.keepRecord(undefined)
    const isLearners =
      owner === 'learner' && !this.isJustClaimed && this.host.isReplaysPanel()
    this.look()
    if (isLearners) this.host.yieldPanel()
  }

  /**
   * Waits for an answer of the window, and judges the height once more: a learner who dragged the panel's border meanwhile chose the height themselves. Whatever moves the panel after a wait waits here, and reads the record and the strip only then.
   * @param answer - What the window was asked.
   * @returns The answer.
   * @throws What the window's refusal throws.
   * @example await this.judgedAfter(this.host.hasOneRow()) // => true, and no record any more for a panel that was dragged
   */
  private async judgedAfter<Answer>(answer: Promise<Answer>): Promise<Answer> {
    const given = await answer
    this.judgeHeight()
    return given
  }

  /** Whether a height still waits to be given back. @example height.isOwed() // => false for a panel nobody changed, and once the way back was sent */
  isOwed(): boolean {
    const record = this.host.readRecord()
    return record !== undefined && !record.isSentBack
  }

  /** Waits for the steps under way, and leaves a panel to the learner that stands at a height of theirs. @example await height.settled() */
  async settled(): Promise<void> {
    await this.turn
    this.judgeHeight()
  }

  /**
   * Gives the panel its earlier height back while the strip is in front of it.
   * @param closing - What closes the panel in the same batch of commands, so that it does not grow before the learner's eyes first; none for a panel that stays open.
   * @returns Once the editor answered; `closing` is carried out also when no height is given back, but not in a panel that is the learner's by then.
   * @throws What the editor's refusal throws.
   * @example await height.giveBack(['workbench.action.closePanel'])
   */
  giveBack(closing: readonly EditorCommand[] = []): Promise<void> {
    return this.inTurn(() => this.giveBackShown(closing))
  }

  /** Gives the height back behind a view that came in front of the strip, as the learner's terminal does; for a panel that was hidden it waits. Called when the strip was hidden. @example height.noteHidden() */
  noteHidden(): void {
    this.judgeHeight()
    this.forgetStrip()
    this.fitted = undefined
    this.inBackground(async () => {
      await this.unseen.follow()
    })
  }

  /**
   * Gives the height back at the end of a replay whose panel Codebook does not close: the strip or another view stands in it, or the learner hid it.
   * @param keyboard - What gives the keyboard back once a hidden panel was shown and hidden again for it; `'unknown'` leaves a hidden panel as it is.
   * @throws What the editor's refusal throws.
   * @example await height.giveBackAtEnd([])
   */
  giveBackAtEnd(keyboard: readonly EditorCommand[] | 'unknown'): Promise<void> {
    return this.inTurn(() =>
      this.host.isStripShown()
        ? this.giveBackShown([])
        : this.whileStepping(() => this.unseen.giveBackHidden(keyboard)),
    )
  }

  /** Puts a piece of work behind the one under way. @throws What the work throws; the work behind it goes on. */
  private inTurn(work: () => Promise<void>): Promise<void> {
    const done = this.turn.then(work)
    this.turn = done.catch(() => undefined)
    return done
  }

  /** Does a piece of work nobody waits for. An editor that refuses a command ends it: a height is no reason to tell the learner of a failure. */
  private inBackground(work: () => Promise<void>): void {
    this.inTurn(work).catch(() => undefined)
  }

  /** Whether the strip shows a replay that finished loading, in the replay's own panel, for the first time in this open, or with controls that no longer have the room they got. */
  private isFitDue(): boolean {
    const replay = this.strip?.replay
    if (!replay || !this.mayChangeFor(replay.open)) return false
    return replay.open !== this.fitted?.open || this.isRoomShort()
  }

  /** Whether the controls of a replay the panel was fitted to need more than they did, and more than the low panel has, as in a panel that got narrower. */
  private isRoomShort(): boolean {
    const replay = this.strip?.replay
    if (!this.strip || !replay || !this.fitted) return false
    return (
      replay.neededPx > this.fitted.neededPx &&
      replay.neededPx > this.strip.heightPx &&
      this.standsAtSetHeight()
    )
  }

  /** Whether the panel may still be changed for an open; asked again after every wait. */
  private mayChangeFor(open: string): boolean {
    return (
      this.strip?.replay?.open === open &&
      this.host.isStripShown() &&
      this.host.isReplaysPanel() &&
      this.host.isReplayShown()
    )
  }

  /** Moves the panel step by step to the lowest height that suits the controls, and notes how high the pane above stands over it. */
  private async fit(open: string, isRefit: boolean): Promise<void> {
    let steps = 0
    try {
      if (!(await this.mayFit(open))) return
      while (await this.stepFor(open, isRefit)) steps++
    } finally {
      // From here the way back keeps the height; a fit that took no step has none to answer for.
      this.seenPx = undefined
    }
    if (steps) await this.host.noteOwnResize()
    await this.notePaneBesideStrip()
  }

  /** Takes the next step for the replay that is shown, if it needs one. @returns Whether the panel followed, and another one may be due. */
  private async stepFor(open: string, isRefit: boolean): Promise<boolean> {
    if (!this.dueStep(open, isRefit)) return false
    const paneFrom = await this.judgedAfter(this.host.readPane())
    // Asked again: the answer took a moment.
    const direction = this.dueStep(open, isRefit)
    return direction !== undefined && this.stepOnce(direction, paneFrom)
  }

  /** Names the step that the replay needs now; a panel that was fitted to it before only gets higher. */
  private dueStep(open: string, isRefit: boolean): StepDirection | undefined {
    const direction = this.mayChangeFor(open) ? this.nextStep() : undefined
    return isRefit && direction === 'lower' ? undefined : direction
  }

  /** Decides before the first step whether the panel is the replay's, at a height the learner did not choose. The height it has now is the one the first step begins at: one the learner gives it while the window is asked is theirs. */
  private async mayFit(open: string): Promise<boolean> {
    this.judgeHeight()
    if (!this.mayChangeFor(open)) return false
    this.look()
    return (
      (await this.judgedAfter(this.host.isUntouched())) &&
      (await this.judgedAfter(this.host.hasOneRow()))
    )
  }

  /**
   * Takes a step and proves it on the strip's own height.
   * @param direction - The way of the step.
   * @param paneFrom - The pane above before it.
   * @returns `false` when the strip did not move by a step. When it stayed where it was and the pane above moved, another part of the editor was resized, and the step is taken back once.
   */
  private async stepOnce(
    direction: StepDirection,
    paneFrom: PaneSize | undefined,
  ): Promise<boolean> {
    if (!this.strip) return false
    const fromPx = this.strip.heightPx,
      before = this.standingRecord(),
      next = this.recordAfter(direction, before)
    if (next.steps) this.expect(next, paneFrom, direction)
    if (await this.moveStrip([STEP_COMMANDS[direction]], next.setPx)) {
      // The editor rounds to whole screen pixels; the last step back leaves nothing to give.
      const setPx = this.strip.heightPx
      this.host.keepRecord(next.steps ? { ...next, setPx } : undefined)
      this.look()
      return true
    }
    // The strip was hidden meanwhile: what became of the step shows on the pane above.
    if (!this.host.isStripShown()) return false
    // The panel moved, but not by the step: the learner dragged its border right after it.
    if (!this.isStripAt(fromPx)) {
      this.judgeHeight()
      return false
    }
    this.host.keepRecord(before)
    this.unseen.forgetPane()
    await this.takeBack(direction, paneFrom)
    return false
  }

  /** Keeps the way back of a step before the editor moves anything, so that a window which ends in between leaves it to the next one, and what the pane above will show after it. */
  private expect(
    next: PanelHeightRecord,
    paneFrom: PaneSize | undefined,
    direction: StepDirection,
  ): void {
    this.host.keepRecord(next)
    this.unseen.forgetPane()
    if (paneFrom)
      this.unseen.notePane({
        ...paneFrom,
        heightPx:
          paneFrom.heightPx +
          (direction === 'lower'
            ? PANEL_HEIGHT_STEP_PX
            : -PANEL_HEIGHT_STEP_PX),
      })
  }

  /** Takes a step back that moved another part of the editor instead of the panel, which the pane above shows. */
  private async takeBack(
    direction: StepDirection,
    paneFrom: PaneSize | undefined,
  ): Promise<void> {
    const pane = await this.host.readPane()
    if (paneFrom && pane && !isSameHeight(paneFrom.heightPx, pane.heightPx))
      await this.host.run([STEP_COMMANDS[OPPOSITE[direction]]])
  }

  /** Says what a step will leave to give back. @example this.recordAfter('lower', undefined) // => { beforePx: 258, setPx: 198, steps: 1 } */
  private recordAfter(
    direction: StepDirection,
    before: PanelHeightRecord | undefined,
  ): PanelHeightRecord {
    const fromPx = this.strip!.heightPx,
      { beforePx, steps } = before ?? { beforePx: fromPx, steps: 0 },
      change = direction === 'lower' ? 1 : -1
    return {
      beforePx,
      setPx: fromPx - change * PANEL_HEIGHT_STEP_PX,
      steps: steps + change,
    }
  }

  /** Says which way the next step goes: down while the controls still have their room after it, up while one is not seen and a step can be given back. Above the limit, the room for a sentence counts less than a low panel. */
  private nextStep(): StepDirection | undefined {
    if (!this.strip?.replay) return undefined
    const { heightPx, replay } = this.strip
    if (heightPx < replay.neededPx)
      return this.standsAtSetHeight() ? 'raise' : undefined
    const leastPx = heightPx > replay.limitPx ? replay.neededPx : replay.roomyPx
    return heightPx - PANEL_HEIGHT_STEP_PX >= leastPx ? 'lower' : undefined
  }

  /** Runs steps and waits, for a moment, until the strip reports the height they lead to. @returns `false` when it did not. */
  private async moveStrip(
    commands: readonly EditorCommand[],
    toPx: number,
  ): Promise<boolean> {
    return this.whileStepping(async () => {
      await this.host.run(commands)
      return this.hasStripReached(toPx)
    })
  }

  /** Does a piece of work that moves the strip, or shows it for a moment: what its page tells meanwhile can be a height it had before. */
  private async whileStepping<Result>(
    work: () => Promise<Result>,
  ): Promise<Result> {
    this.isStepping = true
    try {
      return await work()
    } finally {
      this.isStepping = false
    }
  }

  /** Waits, for a moment, until the strip reports a height; not for one that was hidden meanwhile. */
  private async hasStripReached(heightPx: number): Promise<boolean> {
    await waitUntil(
      () => this.isStripAt(heightPx) || !this.host.isStripShown(),
      'the strip’s new height',
      PANEL_HEIGHT_STEP_TIMEOUT_MS,
      undefined,
      PANE_HEIGHT_RETRY_DELAY_MS,
    ).catch(() => undefined)
    return this.isStripAt(heightPx)
  }

  /** Whether the strip reported this height last. @example this.isStripAt(138) // => false once it was hidden */
  private isStripAt(heightPx: number): boolean {
    return (
      this.strip !== undefined && isSameHeight(this.strip.heightPx, heightPx)
    )
  }

  /** Gives the record while the strip stands at the height Codebook set last. */
  private standingRecord(): PanelHeightRecord | undefined {
    const record = this.host.readRecord()
    return record && this.isStripAt(record.setPx) ? record : undefined
  }

  /** Whether the strip stands at the height Codebook set last. */
  private standsAtSetHeight(): boolean {
    return this.standingRecord() !== undefined
  }

  /** Notes how high the pane above is drawn over the low panel. An answer that comes after the strip was hidden or moved says nothing of that height. */
  private async notePaneBesideStrip(): Promise<void> {
    const pane = await this.host.readPane()
    if (!pane) this.unseen.loseSight()
    else if (this.host.isStripShown() && this.standsAtSetHeight())
      this.unseen.notePane(pane)
  }

  /** Gives the record of a height that can go back now: the strip still stands at the height Codebook set once the layout is known. */
  private async recordToGiveBack(): Promise<PanelHeightRecord | undefined> {
    this.judgeHeight()
    if (!this.standsAtSetHeight()) return undefined
    const hasOneRow = await this.judgedAfter(this.host.hasOneRow())
    return hasOneRow ? this.standingRecord() : undefined
  }

  /** Whether the panel is still one a replay may close: with the strip in front, and not the learner's meanwhile. */
  private mayClose(): boolean {
    return this.host.isStripShown() && this.host.isReplaysPanel()
  }

  /**
   * Gives the height back in a panel whose view in front is the strip, and carries out what closes that panel.
   * The record goes once the strip proves the height. A panel that closes in the same batch proves none, and a command can do nothing, as while a floating window is the active one: the record then waits for the next look at the strip or at the pane above.
   * A panel that became the learner's while the layout was read, because they dragged its border or put another view in front, stays open as they made it.
   */
  private async giveBackShown(
    closing: readonly EditorCommand[],
  ): Promise<void> {
    this.fitted = undefined
    const record = await this.recordToGiveBack()
    if (!record) {
      if (closing.length && this.mayClose()) await this.host.run(closing)
      return
    }
    this.host.keepRecord({ ...record, isSentBack: true })
    this.seenPx = undefined
    // A panel that closes has no height to wait for: the wait ends with the strip.
    const hasReached = await this.moveStrip(
      [...stepsBack(record.steps), ...closing],
      record.beforePx,
    )
    if (closing.length || !hasReached) return
    this.host.keepRecord(undefined)
    await this.host.noteOwnResize()
  }
}
