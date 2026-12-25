import { flatColumnWidths } from './flatColumnWidths'
import { isProportionalEditorLayout } from './isProportionalEditorLayout'

/**
 * Says whether the columns of an arranged Study got other widths between two answers of the editor; asked by {@link StudyWorkspace} after it showed a source.
 * Why the confirmed layout counts too: the editor answers for the part that has the focus, so an answer with another number of columns is a chat's or a floating window's.
 * @param before - What `vscode.getEditorLayout` answered before the source was shown.
 * @param after - What it answered afterwards.
 * @param confirmed - The confirmed Study layout as JSON (`layoutReceipt.signature`).
 * @returns `true` only when both answers show the confirmed number of columns side by side, two or more, and their shares differ.
 * @example
 * hasChangedColumnWidths(columnsOf(385, 385, 330), columnsOf(220, 660, 220), confirmed) // => true
 * hasChangedColumnWidths(columnsOf(385, 385, 330), columnsOf(1100), confirmed) // => false: a floating window answered
 */
export function hasChangedColumnWidths(
  before: unknown,
  after: unknown,
  confirmed: string,
): boolean {
  const columns = flatColumnWidths(JSON.parse(confirmed))?.length ?? 0
  return (
    columns > 1 &&
    [before, after].every(
      (layout) => flatColumnWidths(layout)?.length === columns,
    ) &&
    !isProportionalEditorLayout(before, after)
  )
}
