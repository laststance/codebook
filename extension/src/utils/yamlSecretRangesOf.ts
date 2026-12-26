import type { TextRange } from './maskedSource'
import { lineAt } from './sourcePlaces'

/** A line of YAML: its indentation with the dashes of a list, its key and what stands behind the colon. */
const KEY_LINE = /^(\s*(?:-\s+)*)([^\s#][^:#]*?)\s*:(?=\s|$)/
/** The key beside a name that holds the value: `- name: DB_PASSWORD` and below it `value: …`. */
const VALUE_KEY = /^\s*(?:-\s+)*(?:value|default|content|data)\s*:/i
/** How many lines above and below a name its value is looked for; a file of a megabyte can hold a name on every line. */
const BESIDE_LINE_LIMIT = 20
/** The first line of an item of a list. */
const ITEM_START = /^\s*-(?:\s|$)/

/** Gives the column a line's text begins at; a blank line belongs to what stands above it. Called by {@link yamlSecretRangesOf}. @example columnOf('  a: 1') // => 2 */
function columnOf(line: string): number {
  return line.trim() === '' ? Infinity : line.length - line.trimStart().length
}

/** Lists the lines below one that belong to its key: those deeper than the key, and the items of a list at its own column. Called by {@link yamlSecretRangesOf}. @example linesBelow(['a:', '  b: 1', 'c: 2'], 0, 0) // => [1] */
function linesBelow(
  lines: readonly string[],
  keyLine: number,
  keyColumn: number,
  limit = Infinity,
): number[] {
  const below: number[] = []
  for (
    let line = keyLine + 1;
    line < lines.length && below.length < limit;
    line++
  ) {
    const text = lines[line]!
    const isItem = columnOf(text) === keyColumn && ITEM_START.test(text)
    if (columnOf(text) <= keyColumn && !isItem) break
    below.push(line)
  }
  return below
}

/** Lists the nearest other lines of the list item, or of the block, that a key stands in, those above it included. Called by {@link yamlSecretRangesOf}. @example linesBeside(['- value: a', '  name: b', '- c'], 1, 2) // => [0] */
function linesBeside(
  lines: readonly string[],
  keyLine: number,
  keyColumn: number,
): number[] {
  const beside = linesBelow(lines, keyLine, keyColumn - 1, BESIDE_LINE_LIMIT)
  for (
    let line = keyLine;
    line > Math.max(0, keyLine - BESIDE_LINE_LIMIT) &&
    !ITEM_START.test(lines[line]!);
    line--
  ) {
    const above = lines[line - 1]!
    const isInItem =
      columnOf(above) >= keyColumn ||
      KEY_LINE.exec(above)?.[1]!.length === keyColumn
    if (!isInItem) break
    beside.push(line - 1)
  }
  return beside
}

/** Lists the lines that hold what one name of a secret means: those below it when it is a key, and the `value:` beside it when it is a value itself (`name: DB_PASSWORD`). Called by {@link yamlSecretRangesOf}. @example valueLinesOf(['password: |', '  hunter2'], 0, 0) // => [1] */
function valueLinesOf(
  lines: readonly string[],
  line: number,
  nameColumn: number,
): number[] {
  const key = KEY_LINE.exec(lines[line]!)
  if (!key) return []
  const keyColumn = key[1]!.length
  if (nameColumn < key[0].length) return linesBelow(lines, line, keyColumn)
  return linesBeside(lines, line, keyColumn)
    .filter(
      (beside) =>
        VALUE_KEY.test(lines[beside]!) &&
        KEY_LINE.exec(lines[beside]!)?.[1]!.length === keyColumn,
    )
    .flatMap((beside) => [beside, ...linesBelow(lines, beside, keyColumn)])
}

/**
 * Finds the values that YAML gives to the name of a secret on other lines than its own: a block or a list below its key, and the `value:` beside a `name:` that is the secret's.
 *
 * Why: a settings file writes `password: |` with the value below it, and `- name: DB_PASSWORD` with the value on the next line; the rule for one line ({@link secretLineRangesOf}) hides neither.
 * Called by {@link secretRangesOf} for a `.yml` or `.yaml` source that names a secret.
 *
 * @param lines - The source's lines.
 * @param lineStarts - Where each line begins in the text joined by line feeds.
 * @param names - The names of secrets in it, in order.
 * @returns One range for each hidden line, from its first character to its end.
 * @example yamlSecretRangesOf(['password: |', '  hunter2'], [0, 12], [{ start: 0, end: 8 }]) // => [{ start: 14, end: 21 }]
 */
export function yamlSecretRangesOf(
  lines: readonly string[],
  lineStarts: readonly number[],
  names: readonly TextRange[],
): TextRange[] {
  const hidden = new Set<number>()
  for (const { start } of names) {
    const line = lineAt(lineStarts, start)
    // What is hidden already hides what stands below it too.
    if (hidden.has(line)) continue
    for (const value of valueLinesOf(lines, line, start - lineStarts[line]!))
      hidden.add(value)
  }
  return [...hidden]
    .sort((first, second) => first - second)
    .filter((line) => lines[line]!.trim() !== '')
    .map((line) => ({
      start: lineStarts[line]! + columnOf(lines[line]!),
      end: lineStarts[line]! + lines[line]!.length,
    }))
}
