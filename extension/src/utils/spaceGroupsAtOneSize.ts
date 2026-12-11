import type { z } from 'zod'

import { editorLayoutSplits } from './editorLayoutSplits'
import { isSplitAtMinimumSize } from './hasGroupAtMinimumSize'
import { editorLayoutSchema } from './isProportionalEditorLayout'

type EditorLayout = z.infer<typeof editorLayoutSchema>

/**
 * Returns a copy of an editor layout in which every split squeezed to its axis minimum beside a larger sibling ({@link hasGroupAtMinimumSize}) is spaced evenly along that axis, preserving every other split and nested child; called by {@link StudyWorkspace} before activation expands a minimized group over its neighbours.
 * @param layout - What `vscode.getEditorLayout` returned, in pixels.
 * @returns The spaced pixel layout, or `undefined` when the input is not a valid layout.
 * @example
 * spaceGroupsAtOneSize({ orientation: 0, groups: [{ size: 220 }, { size: 600 }] })
 * // => { orientation: 0, groups: [{ size: 410 }, { size: 410 }] }
 */
export function spaceGroupsAtOneSize(
  layout: unknown,
): EditorLayout | undefined {
  const parsed = editorLayoutSchema.safeParse(layout)
  if (!parsed.success) return undefined
  const spaced = structuredClone(parsed.data)
  for (const split of editorLayoutSplits(spaced)) {
    // Only splits with a group at the minimum beside a larger sibling are evened.
    if (!isSplitAtMinimumSize(split)) continue
    const equalSize = Math.round(
      split.groups.reduce((sum, group) => sum + group.size, 0) /
        split.groups.length,
    )
    for (const group of split.groups) group.size = equalSize
  }
  return spaced
}
