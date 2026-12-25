import type { z } from 'zod'

import {
  EDITOR_GROUP_MINIMUM_WIDTH_PX,
  EDITOR_LAYOUT_ROUNDING_FRACTION,
  HORIZONTAL_EDITOR_ORIENTATION,
} from '../constants'

import { flatColumnWidths } from './flatColumnWidths'
import {
  isProportionalEditorLayout,
  type editorLayoutSchema,
} from './isProportionalEditorLayout'
import { toPixelEditorLayout } from './toPixelEditorLayout'

type EditorLayout = z.infer<typeof editorLayoutSchema>

/** Gives one column's part of the whole width. @example shareOfColumn([455, 845], 0) // => 0.35 */
function shareOfColumn(widths: readonly number[], index: number): number {
  return widths[index]! / widths.reduce((sum, width) => sum + width, 0)
}

/** Says whether columns have one width, but for the editor's rounding. @example areEvenColumns([433, 433, 434]) // => true */
function areEvenColumns(widths: readonly number[]): boolean {
  return widths.every(
    (_width, index) =>
      Math.abs(shareOfColumn(widths, index) - 1 / widths.length) <=
      EDITOR_LAYOUT_ROUNDING_FRACTION,
  )
}

/**
 * Says whether the learner chose the widths a column change starts from; the first question of {@link columnsAfterChange}.
 * A Study pane that closed before the grid was measured gave its width to its neighbour, so the first column alone tells then: the editor leaves its share as it was, or evens columns that were even.
 * @param confirmed - The layout Codebook confirmed last; `undefined` when it confirmed none in this window.
 * @param before - The grid measured right before the change.
 * @returns `true` when the grid is no longer what Codebook left; `false` without a confirmed layout and for one column.
 * @example
 * didLearnerSizeColumns(columnsOf(455, 455, 390), columnsOf(455, 845)) // => false: the Study pane closed
 * didLearnerSizeColumns(columnsOf(455, 455, 390), columnsOf(600, 700)) // => true: the learner widened the Application
 */
function didLearnerSizeColumns(confirmed: unknown, before: unknown): boolean {
  const widths = flatColumnWidths(before)
  // One column has no width to choose, and without a layout of Codebook's nothing says who chose.
  if (!confirmed || widths?.length === 1) return false
  const left = flatColumnWidths(confirmed)
  // Rows or a nested split on either side: only the same grid is Codebook's.
  if (!widths || !left || widths.length >= left.length)
    return !isProportionalEditorLayout(confirmed, before)
  if (areEvenColumns(left) && areEvenColumns(widths)) return false
  return (
    Math.abs(shareOfColumn(left, 0) - shareOfColumn(widths, 0)) >
    EDITOR_LAYOUT_ROUNDING_FRACTION
  )
}

/**
 * Chooses the shares the columns get; the second question of {@link columnsAfterChange}.
 * @param change - What {@link columnsAfterChange} was asked.
 * @param columns - How many columns stand after the change.
 * @returns A layout whose proportions are wanted; `undefined` when the editor's own widths stay.
 * @example wantedColumns({ confirmed: undefined, before, after }, 2) // => { orientation: 0, groups: [{ size: 1 }, { size: 1 }] }
 */
function wantedColumns(
  change: Parameters<typeof columnsAfterChange>[0],
  columns: number,
): unknown {
  const { confirmed, before } = change
  const keepsCount = flatColumnWidths(before)?.length === columns
  // The learner's widths stay with the panes where the same columns stand again; another number of columns has no place for them.
  if (didLearnerSizeColumns(confirmed, before))
    return keepsCount ? before : undefined
  // Only the panes changed their places in the grid Codebook left: it keeps its shares.
  if (keepsCount && isProportionalEditorLayout(confirmed, before)) return before
  // The learner's own columns beside the new one keep what the editor gave them.
  if (!confirmed && columns > 2) return undefined
  return {
    orientation: HORIZONTAL_EDITOR_ORIENTATION,
    groups: Array.from({ length: columns }, () => ({ size: 1 })),
  }
}

/**
 * Sizes the main editor's columns after Codebook added or closed one; called by {@link StudyWorkspace} once the change is done.
 * Why: the editor gives a new column half of its neighbour and a closed column's width to one neighbour, so a replay opened from the Study left the Application at 18 % (Cycle 0190's stills).
 * @param change - `confirmed`: the layout Codebook confirmed last before the change; `before`: the grid measured right before it; `after`: the grid the editor made of it, in pixels.
 * @returns
 * - Columns of one width, when the learner did not size them since Codebook's last layout
 * - The shares of `before`, when the learner sized them, or when nothing but the panes' places changed
 * - `undefined` when nothing is to be set: the grid has these widths already, stands in rows or a nested split, measures no pixels, or holds the learner's own columns beside the new one
 * @example
 * columnsAfterChange({ confirmed: { orientation: 0, groups: [{ size: 455 }, { size: 455 }, { size: 390 }] }, before: { orientation: 0, groups: [{ size: 455 }, { size: 845 }] }, after: { orientation: 0, groups: [{ size: 227 }, { size: 1073 }] } })
 * // => { orientation: 0, groups: [{ size: 650 }, { size: 650 }] }
 */
export function columnsAfterChange(change: {
  readonly confirmed: unknown
  readonly before: unknown
  readonly after: unknown
}): EditorLayout | undefined {
  const widths = flatColumnWidths(change.after)
  if (!widths || widths.length < 2) return undefined
  const total = widths.reduce((sum, width) => sum + width, 0)
  // An editor area narrower than its groups' minimum is a hidden one, or a layout in proportions: neither gives widths to share.
  if (total < widths.length * EDITOR_GROUP_MINIMUM_WIDTH_PX) return undefined
  const wanted = wantedColumns(change, widths.length)
  if (!wanted || isProportionalEditorLayout(wanted, change.after))
    return undefined
  return toPixelEditorLayout(wanted, change.after)
}
