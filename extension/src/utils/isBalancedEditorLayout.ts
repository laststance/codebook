import { z } from 'zod'

import {
  EDITOR_LAYOUT_ROUNDING_FRACTION,
  HORIZONTAL_EDITOR_ORIENTATION,
  REPOSITORY_MIN_EDITOR_GROUP_COUNT,
} from '../constants'

const leaf = z.strictObject({ size: z.number().finite().positive() })
const study = z.strictObject({
  orientation: z.literal(HORIZONTAL_EDITOR_ORIENTATION),
  groups: z.tuple([leaf, leaf, leaf]),
})
// The Wiki takes the columns that stand: two beside a replay or a live run, three beside the Study pane.
const repository = z.strictObject({
  orientation: z.literal(HORIZONTAL_EDITOR_ORIENTATION),
  groups: z.array(leaf).min(REPOSITORY_MIN_EDITOR_GROUP_COUNT),
})

/**
 * What an arrangement of the editor's groups is for: `study` for the Application, the source and the Study pane, `repository` for the Wiki's columns.
 * Written at each call that arranges the groups; what an entry serves is its {@link StudyEntryOrigin}, and an entry from the Wiki also arranges a `study`.
 * @example 'repository' // the Wiki takes the columns that stand
 */
export type StudyLayoutMode = 'repository' | 'study'

/** Verifies requested equal splits before {@link StudyWorkspace} adopts a host receipt, excluding manual sizes and other topologies. @example isBalancedEditorLayout({ orientation: 0, groups: [{ size: 220 }, { size: 220 }, { size: 220 }] }, 'repository') // true */
export function isBalancedEditorLayout(
  layout: unknown,
  mode: StudyLayoutMode,
): boolean {
  const parsed =
    mode === 'study' ? study.safeParse(layout) : repository.safeParse(layout)
  if (!parsed.success) return false
  const total = parsed.data.groups.reduce((sum, group) => sum + group.size, 0),
    expected = 1 / parsed.data.groups.length
  return parsed.data.groups.every(
    (group) =>
      Math.abs(group.size / total - expected) <=
      EDITOR_LAYOUT_ROUNDING_FRACTION,
  )
}
