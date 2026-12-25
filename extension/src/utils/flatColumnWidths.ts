import { HORIZONTAL_EDITOR_ORIENTATION } from '../constants'

import { editorLayoutSchema } from './isProportionalEditorLayout'

/**
 * Reads the widths of a layout whose groups stand side by side with nothing nested, the only shape {@link columnsAfterChange} and {@link columnsWithoutFirst} size.
 * @param layout - What `vscode.getEditorLayout` answered.
 * @returns The widths from left to right; `undefined` for rows, a nested split and any other value.
 * @example
 * flatColumnWidths({ orientation: 0, groups: [{ size: 455 }, { size: 845 }] }) // => [455, 845]
 * flatColumnWidths({ orientation: 1, groups: [{ size: 300 }, { size: 500 }] }) // => undefined
 */
export function flatColumnWidths(layout: unknown): number[] | undefined {
  const parsed = editorLayoutSchema.safeParse(layout)
  if (
    !parsed.success ||
    parsed.data.orientation !== HORIZONTAL_EDITOR_ORIENTATION ||
    parsed.data.groups.some((group) => group.groups)
  )
    return undefined
  return parsed.data.groups.map((group) => group.size)
}
