import {
  EDITOR_EVEN_COLUMNS_TOLERANCE_PX,
  EDITOR_GROUP_MINIMUM_WIDTH_PX,
} from '../constants'

import { flatColumnWidths } from './flatColumnWidths'

/**
 * Says whether the editor itself expanded the column a source was shown in; asked by {@link StudyWorkspace} right after it showed one.
 * Why: the editor expands a group at its minimum height when it shows a file there, and in the hidden editor area above a maximized bottom panel every group has that height. The expansion leaves every other column at its minimum width, which a sash the learner drags does not, so their own widths are never taken back.
 * @param change - `before` and `after`: what `vscode.getEditorLayout` answered around the show, in pixels; `confirmed`: the confirmed Study layout as JSON (`layoutReceipt.signature`), whose number of columns tells the Study's answer from a chat's part or a floating window; `column`: the view column of the shown source.
 * @returns `true` when the column got wider and every other one stands at its minimum now and did not before.
 * @example
 * isColumnExpandedByEditor({ before: columnsOf(385, 385, 330), after: columnsOf(220, 660, 220), confirmed, column: 2 }) // => true
 * isColumnExpandedByEditor({ before: columnsOf(385, 385, 330), after: columnsOf(300, 470, 330), confirmed, column: 2 }) // => false: the learner dragged a sash
 */
export function isColumnExpandedByEditor(change: {
  readonly before: unknown
  readonly after: unknown
  readonly confirmed: string
  readonly column: number
}): boolean {
  const [columns, before, after] = [
    JSON.parse(change.confirmed),
    change.before,
    change.after,
  ].map((layout) => flatColumnWidths(layout))
  if (
    !columns ||
    columns.length < 2 ||
    before?.length !== columns.length ||
    after?.length !== columns.length
  )
    return false
  const shown = change.column - 1
  const areOthersAtMinimum = (widths: readonly number[]): boolean =>
    widths.every(
      (width, index) =>
        index === shown ||
        Math.abs(width - EDITOR_GROUP_MINIMUM_WIDTH_PX) <=
          EDITOR_EVEN_COLUMNS_TOLERANCE_PX,
    )
  return (
    after[shown]! > before[shown]! &&
    areOthersAtMinimum(after) &&
    !areOthersAtMinimum(before)
  )
}
