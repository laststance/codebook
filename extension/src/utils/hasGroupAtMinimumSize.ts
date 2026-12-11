import {
  EDITOR_GROUP_MINIMUM_HEIGHT_PX,
  EDITOR_GROUP_MINIMUM_WIDTH_PX,
} from '../constants'

import {
  editorLayoutSplits,
  type EditorLayoutSplit,
} from './editorLayoutSplits'
import { editorLayoutSchema } from './isProportionalEditorLayout'

/**
 * Says whether a single split has a child at its axis minimum while another sibling is strictly larger; called by {@link hasGroupAtMinimumSize} and {@link spaceGroupsAtOneSize}.
 * @param split - One split of a parsed editor layout.
 * @returns `true` when at least one child equals the axis minimum (70 px for rows, 220 px for columns) and another child exceeds it.
 * @example
 * isSplitAtMinimumSize({ groups: [{ size: 220 }, { size: 600 }], standInRows: false }) // => true
 * isSplitAtMinimumSize({ groups: [{ size: 220 }, { size: 220 }], standInRows: false }) // => false
 */
export function isSplitAtMinimumSize(split: EditorLayoutSplit): boolean {
  const minimumPx = split.standInRows
    ? EDITOR_GROUP_MINIMUM_HEIGHT_PX
    : EDITOR_GROUP_MINIMUM_WIDTH_PX
  const sizes = split.groups.map((group) => group.size)
  const total = sizes.reduce((sum, size) => sum + size, 0)
  return (
    sizes.includes(minimumPx) && Math.floor(total / sizes.length) > minimumPx
  )
}

/**
 * Says whether an editor layout has any split (horizontal columns or vertical rows, root or nested) with a group at the editor's minimum dimension beside a strictly larger sibling, so {@link StudyWorkspace} can even only that split before activation expands it across its neighbours.
 * @param layout - What `vscode.getEditorLayout` returned.
 * @returns
 * - `true` when a horizontal split has a column at {@link EDITOR_GROUP_MINIMUM_WIDTH_PX} beside a wider sibling, or a vertical split has a row at {@link EDITOR_GROUP_MINIMUM_HEIGHT_PX} beside a taller sibling
 * - `false` when every split is evenly at the minimum (e.g. hidden editor area), all groups exceed the minimum, or the input is not a layout
 * @example
 * hasGroupAtMinimumSize({ orientation: 0, groups: [{ size: 220 }, { size: 600 }] }) // => true
 * hasGroupAtMinimumSize({ orientation: 0, groups: [{ size: 220 }, { size: 220 }] }) // => false
 * hasGroupAtMinimumSize({ orientation: 1, groups: [{ size: 70 }, { size: 587 }] })  // => true
 */
export function hasGroupAtMinimumSize(layout: unknown): boolean {
  const parsed = editorLayoutSchema.safeParse(layout)
  if (!parsed.success) return false
  return editorLayoutSplits(parsed.data).some(isSplitAtMinimumSize)
}
