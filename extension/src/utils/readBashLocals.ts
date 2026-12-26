/** The beginning of a row: `name=`, behind `declare -x` in newer versions, which also list a name that was given no value. */
const ROW_NAME = /(?:declare -\S+ )?([A-Za-z_]\w*)(=?)/y
/** A quoted part of a value; behind a backslash a character counts only in single quotes. */
const QUOTED =
  /'[^']*'|\$'(?:[^'\\]|\\[\s\S])*'|"(?:[^"\\]|\\[\s\S])*"|\\[\s\S]/y
/** The next quote, backslash or bracket of a value, or the end of its row. */
const NEXT_SIGN = /\$?'|["\\()\n]/g
/** How a bracket changes the depth. */
const BRACKETS: Readonly<Record<string, number>> = { '(': 1, ')': -1 }

/** The position behind the quoted part that begins at one; the list's end and more when it stays open. */
function behindQuoted(list: string, start: number): number {
  QUOTED.lastIndex = start
  return QUOTED.test(list) ? QUOTED.lastIndex : list.length + 1
}

/** The position behind a value and the end of its row; `undefined` when a quote or a bracket stays open. */
function endOfValue(list: string, start: number): number | undefined {
  let depth = 0
  let position = start
  for (;;) {
    NEXT_SIGN.lastIndex = position
    const found = NEXT_SIGN.exec(list)
    if (!found) return undefined
    const { 0: sign, index } = found
    if (sign === '\n' && depth === 0) return index + 1
    depth += BRACKETS[sign] ?? 0
    position = /[\n()]/.test(sign) ? index + 1 : behindQuoted(list, index)
  }
}

/** What newer versions print in a function with `local -`, which keeps the shell's options and is no variable; one that is named `local` has `declare` before it. */
const KEPT_OPTIONS_ROW = 'local -\n'

/**
 * Reads the names out of what `local` prints. The values are read over: one may hold a line that looks like a variable.
 * Called by {@link PausedBashShell.locals}.
 * @param list - The printed list.
 * @param known - The names of all variables of the shell; another name means that the list was misread.
 * @returns The names, or `undefined` when a part of the list is no row Bash prints.
 * @example readBashLocals("a=1\nb='x\ny=2'\n", new Set(['a', 'b', 'y'])) // => ['a', 'b']
 */
export function readBashLocals(
  list: string,
  known: ReadonlySet<string>,
): string[] | undefined {
  const names: string[] = []
  // Bash prints it first.
  let position = list.startsWith(KEPT_OPTIONS_ROW) ? KEPT_OPTIONS_ROW.length : 0
  while (position < list.length) {
    ROW_NAME.lastIndex = position
    const [, name = '', sign] = ROW_NAME.exec(list) ?? []
    const end = name === '' ? undefined : endOfValue(list, ROW_NAME.lastIndex)
    if (end === undefined) return undefined
    // Bash names a local without a value here only.
    if (known.has(name) || !sign) names.push(name)
    else if (!name.startsWith('__codebook_')) return undefined
    position = end
  }
  return names
}
