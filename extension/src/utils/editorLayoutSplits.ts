import type { z } from 'zod'

import { VERTICAL_EDITOR_ORIENTATION } from '../constants'

import type { editorLayoutSchema } from './isProportionalEditorLayout'

type EditorLayout = z.infer<typeof editorLayoutSchema>
type EditorLayoutGroup = EditorLayout['groups'][number]

/** One split of an editor layout, with its child groups and whether those children stand in vertical rows (`true`) or horizontal columns (`false`). */
export interface EditorLayoutSplit {
  readonly groups: EditorLayoutGroup[]
  readonly standInRows: boolean
}

/**
 * Lists every split of an editor layout from root down with its axis, alternating rows and columns at each nesting depth; called by {@link hasGroupAtMinimumSize} and {@link spaceGroupsAtOneSize}.
 * @param layout - A parsed editor layout from `vscode.getEditorLayout`.
 * @returns Every split in breadth-first order, holding references to the layout's group arrays.
 * @example
 * editorLayoutSplits({ orientation: 0, groups: [{ size: 550 }, { size: 550 }] })
 * // => [{ groups: [{ size: 550 }, { size: 550 }], standInRows: false }]
 */
export function editorLayoutSplits(layout: EditorLayout): EditorLayoutSplit[] {
  const splits: EditorLayoutSplit[] = []
  const pending: EditorLayoutSplit[] = [
    {
      groups: layout.groups,
      standInRows: layout.orientation === VERTICAL_EDITOR_ORIENTATION,
    },
  ]
  // Visit each split once; nested splits lie across their parent split's axis.
  while (pending.length > 0) {
    const split = pending.shift()!
    splits.push(split)
    for (const group of split.groups)
      if (group.groups)
        pending.push({
          groups: group.groups,
          standInRows: !split.standInRows,
        })
  }
  return splits
}
