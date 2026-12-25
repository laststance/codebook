import type { z } from 'zod'

import {
  EDITOR_EVEN_COLUMNS_TOLERANCE_PX,
  HORIZONTAL_EDITOR_ORIENTATION,
} from '../constants'

import { flatColumnWidths } from './flatColumnWidths'
import type { editorLayoutSchema } from './isProportionalEditorLayout'

type EditorLayout = z.infer<typeof editorLayoutSchema>

/**
 * Says what the editor makes of a row of columns when its first one closes: even columns are evened again, else the next column takes the width (`removeView` with its default `workbench.editor.splitSizing`, `auto`).
 * Asked by {@link StudyWorkspace} once a run's output column is gone: a grid with other widths was changed by the learner, who then keeps it.
 * @param layout - The grid with the column, in pixels.
 * @returns The grid without it; `undefined` for rows, a nested split, fewer than two columns and any other value.
 * @example
 * columnsWithoutFirst({ orientation: 0, groups: [{ size: 450 }, { size: 630 }, { size: 220 }] }) // => { orientation: 0, groups: [{ size: 1080 }, { size: 220 }] }
 * columnsWithoutFirst({ orientation: 0, groups: [{ size: 433 }, { size: 433 }, { size: 434 }] }) // => { orientation: 0, groups: [{ size: 1 }, { size: 1 }] }
 */
export function columnsWithoutFirst(layout: unknown): EditorLayout | undefined {
  const widths = flatColumnWidths(layout)
  if (!widths) return undefined
  const [first, second, ...others] = widths
  if (first === undefined || second === undefined) return undefined
  const isEven =
    Math.max(...widths) - Math.min(...widths) <=
    EDITOR_EVEN_COLUMNS_TOLERANCE_PX
  const left = isEven
    ? [second, ...others].map(() => 1)
    : [first + second, ...others]
  return {
    orientation: HORIZONTAL_EDITOR_ORIENTATION,
    groups: left.map((size) => ({ size })),
  }
}
