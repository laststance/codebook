import { PANEL_TITLE_ROW_MAX_PX } from '../constants'
import type { PaneSize } from '../utils/readWebviewFocus'

import {
  isHigher,
  isSameHeight,
  type PanelHeightRecord,
} from './panelHeightRecord'

/**
 * Whose height the bottom panel of a replay has: the one rule {@link ReplayPanelHeight} and {@link UnseenPanelHeight} act by.
 *
 * Codebook knows the height it saw right before each step of its own, and the one it saw after it. A panel that stands at the height seen last is as Codebook left it, and only such a panel may be moved. At any other height somebody moved it who was not Codebook: the learner, whose height stays. It makes no difference when they did: before the first step, between two or after the last.
 * With the replay's controls in front, their page measures the panel itself ({@link ownerOfHeight}). Behind another view, and for a hidden panel, only the pane above it can tell ({@link placeBelowPane}). What two causes explain alike is told by nobody, and the panel is left alone.
 */

/** Who moved the panel last, as the controls in front of it show: `codebook` for the height it saw last; `returned` for the one from before its first step, and for wherever its own steps back led; `learner` for every other. */
type HeightOwner = 'codebook' | 'returned' | 'learner'

/**
 * Decides the rule for a panel with the controls in front.
 * @param nowPx - How high the controls' page is drawn now.
 * @param seenPx - How high it was when Codebook saw it last; `undefined` before it looked, when nobody can have changed it since.
 * @param record - The way back of Codebook's steps, if it took any.
 * @returns Whose height it is.
 * @example ownerOfHeight(320, 258, undefined) // => 'learner', also while the first step is still being prepared
 */
export function ownerOfHeight(
  nowPx: number,
  seenPx: number | undefined,
  record: PanelHeightRecord | undefined,
): HeightOwner {
  if (seenPx === undefined || isSameHeight(nowPx, seenPx)) return 'codebook'
  const isReturned =
    record !== undefined &&
    (record.isSentBack || isSameHeight(nowPx, record.beforePx))
  return isReturned ? 'returned' : 'learner'
}

/** What the pane above the panel showed as the controls stood at the height Codebook set. */
export interface SeenPane extends PaneSize {
  /** How high it is drawn over the hidden panel, once it was seen so. */
  hiddenPx?: number
  /** Whether every look since found the panel as the controls left it, or hidden. */
  isWatched: boolean
}

/** What the pane above says of the panel below it: open as low as Codebook made it, hidden since, or moved by the learner. */
export type PanelPlace = 'low' | 'hidden' | 'moved'

/**
 * Decides the rule for a panel whose controls are not in front, by the pane above it.
 * Why the window's own height counts: a window that got higher makes the pane as high as a hidden panel does, and a terminal the learner had just opened over the controls was taken for a hidden panel and closed. In a window of another height, what was seen before says nothing any more.
 * @param now - The pane now.
 * @param seen - The pane beside the panel at the height Codebook set.
 * @param setPx - That height.
 * @returns
 * - The panel's place
 * - `'unknown'` when the window has another height, or the pane stands higher than a hidden panel explains: what was seen is of no use any more
 * - `undefined` when it looks hidden, but nobody watched the pane all the time
 * @example placeBelowPane({ heightPx: 801, windowPx: 1_080 }, { heightPx: 630, windowPx: 1_080, isWatched: true }, 138) // => 'hidden'
 * @example placeBelowPane({ heightPx: 801, windowPx: 1_251 }, { heightPx: 630, windowPx: 1_080, isWatched: true }, 138) // => 'unknown'
 */
export function placeBelowPane(
  now: PaneSize,
  { heightPx: lowPx, windowPx, hiddenPx, isWatched }: SeenPane,
  setPx: number,
): PanelPlace | 'unknown' | undefined {
  if (!isSameHeight(now.windowPx, windowPx)) return 'unknown'
  if (isSameHeight(now.heightPx, lowPx)) return 'low'
  // Seen hidden once, the pane has one height over the hidden panel; before, the panel's title row is not known to the pixel.
  const [leastPx, mostPx] =
    hiddenPx === undefined
      ? [lowPx + setPx, lowPx + setPx + PANEL_TITLE_ROW_MAX_PX]
      : [hiddenPx, hiddenPx]
  if (isHigher(now.heightPx, mostPx)) return 'unknown'
  if (isHigher(leastPx, now.heightPx)) return 'moved'
  return isWatched ? 'hidden' : undefined
}
