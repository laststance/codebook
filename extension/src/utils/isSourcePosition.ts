import type { ZeroBasedColumn, ZeroBasedLine } from '../domainTypes'

import { SOURCE_LINE_END } from './placedText'

/** Bounds zero-based UTF-16 coordinates for exact bundle verification without allocating all source lines; a script that ran is asked with `SCRIPT_LINE_END`. @example isSourcePosition('a\r\nb', 1, 1) // true */
export function isSourcePosition(
  source: string,
  line: ZeroBasedLine,
  column: ZeroBasedColumn,
  lineEnd = SOURCE_LINE_END,
): boolean {
  if (
    !Number.isSafeInteger(line) ||
    !Number.isSafeInteger(column) ||
    line < 0 ||
    column < 0
  )
    return false
  const separators = new RegExp(lineEnd)
  let start = 0
  for (let currentLine = 0; currentLine < line; currentLine++) {
    const newline = separators.exec(source)
    if (!newline) return false
    start = newline.index + newline[0].length
  }
  return column <= (separators.exec(source)?.index ?? source.length) - start
}
