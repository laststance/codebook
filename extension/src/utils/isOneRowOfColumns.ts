import type { z } from 'zod'

import { editorLayoutSchema } from './isProportionalEditorLayout'

type LayoutGroups = z.infer<typeof editorLayoutSchema>['groups']

/** Says whether any groups of a split stand one above the other; a nested split runs across the one around it. @example hasStackedGroups([{ size: 1 }, { size: 1 }], true) // => true */
const hasStackedGroups = (groups: LayoutGroups, isStacked: boolean): boolean =>
  (isStacked && groups.length > 1) ||
  groups.some(({ groups: nested }) =>
    Boolean(nested && hasStackedGroups(nested, !isStacked)),
  )

/**
 * Says whether the editor area is one row of columns. Only then do the editor's view height commands move the border of the bottom panel: with groups one above the other they resize the active group, and a learner's split would be lost.
 * Asked by {@link ReplayPanelHeight} before it changes the panel's height.
 * @param layout - What `vscode.getEditorLayout` answered.
 * @returns `true` for one group and for groups side by side; `false` for any groups one above the other and for an answer that is no layout.
 * @example
 * isOneRowOfColumns({ orientation: 0, groups: [{ size: 650 }, { size: 650 }] }) // => true
 * isOneRowOfColumns({ orientation: 1, groups: [{ size: 300 }, { size: 300 }] }) // => false
 */
export function isOneRowOfColumns(layout: unknown): boolean {
  const parsed = editorLayoutSchema.safeParse(layout)
  return (
    parsed.success &&
    !hasStackedGroups(parsed.data.groups, parsed.data.orientation === 1)
  )
}
