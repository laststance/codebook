import { parseToml } from './parseToml'

/** The pieces of a TOML text that a search for comments has to tell apart: the four kinds of strings, in which a `#` is text, a comment, a bracket, the two separators, and everything between them. */
const TOML_PIECES =
  /"""(?:\\[\s\S]|[^\\])*?"{3,5}|'''[\s\S]*?'{3,5}|"(?:\\.|[^"\\\n])*"|'[^'\n]*'|#[^\n]*|[[\]{},\n]|[^"'#[\]{},\n]+/g

/** What a bracket does to the depth of what follows it. */
const DEPTH_CHANGES: Record<string, number> = {
  '[': 1,
  '{': 1,
  ']': -1,
  '}': -1,
}

/** One header, one key with its value, or one member of an inline table. */
interface TomlPart {
  /** The part without its comments. */
  text: string
  /** The part with them, and the line where that begins. */
  source: string
  line: number
  /** The lines of the comments above the part and on its lines. */
  commentLines: number[]
}

/** A part that begins in a line. @example emptyPart(3) // => { text: '', source: '', line: 3, commentLines: [] } */
const emptyPart = (line: number): TomlPart => ({
  text: '',
  source: '',
  line,
  commentLines: [],
})

/**
 * Splits a TOML text into the statements of a document, or a statement into the members of its inline table; called by {@link commentLinesOfTable}.
 * @param toml - The text of a valid document, or the source of one statement.
 * @param level - How many brackets the parts stand in: 0 for statements, which end with their line, 1 for members, which end with a comma.
 * @param firstLine - The line where `toml` begins.
 * @returns The parts in their order. What stands outside the level, and the comments after the last part, belong to none and are left out.
 * @example [...partsOf('# a\n[t] # b\n# c\n', 0, 1)].map(({ commentLines }) => commentLines) // => [[1, 2]]
 */
function* partsOf(
  toml: string,
  level: 0 | 1,
  firstLine: number,
): Generator<TomlPart> {
  const separator = level === 0 ? '\n' : ','
  let part = emptyPart(firstLine)
  let line = firstLine
  let depth = 0
  // The last statement of a file may have no line end.
  for (const [piece] of `${toml}\n`.matchAll(TOML_PIECES)) {
    const depthChange = DEPTH_CHANGES[piece] ?? 0
    // Both brackets stand outside what they enclose.
    depth += Math.min(depthChange, 0)
    const isBetween = depth < level || (depth === level && piece === separator)
    if (isBetween && part.text.trim() !== '') {
      yield part
      part = emptyPart(line)
    }
    // A blank line ends nothing: the comments above it still belong to what follows.
    if (isBetween) part.text = ''
    part.source += piece
    if (!isBetween && piece.startsWith('#')) part.commentLines.push(line)
    else if (!isBetween) part.text += piece
    depth += Math.max(depthChange, 0)
    line += piece.split('\n').length - 1
  }
}

/**
 * Finds the comments that go with one table when Codex's program deletes or replaces it: those directly above one of its headers or keys, blank lines between or not, and those on its lines. A comment after the table's last value belongs to what follows, or to the end of the file, and is none of them.
 * Why it exists: the program deletes them without a word (seen with 0.180.0-alpha.5.1), and no TOML parser tells where a comment stands. Called before every command that changes Codebook's entry in Codex's `config.toml`. Each statement is parsed alone, below its header, so every way to write the table is found: with a header, with dotted keys, and as a member of its parent's inline table, where the other members keep their comments.
 * @param toml - The text of a valid document.
 * @param parent - The top table that holds the table.
 * @param name - The table's name in it.
 * @returns The numbers of the comments' lines, counted from 1, in their order; none when the table has no comment or does not exist.
 * @example commentLinesOfTable('# mine\n[servers.a]\nrun = "x#y" # why\n', 'servers', 'a') // => [1, 3]
 * @example commentLinesOfTable('[servers.a]\nrun = "x"\n# at the end\n', 'servers', 'a')  // => []
 */
export function commentLinesOfTable(
  toml: string,
  parent: string,
  name: string,
): number[] {
  const holdsTable = (document: string): boolean => {
    try {
      return Object.hasOwn(Object(parseToml(`${document}\n`)[parent]), name)
    } catch {
      // In doubt the comment counts, and the parser's text, which quotes the file, goes nowhere.
      return true
    }
  }
  const isParentAlone = new RegExp(`^\\s*(["']?)${parent}\\1\\s*=`)
  const found: number[] = []
  let header = ''
  for (const part of partsOf(toml, 0, 1)) {
    const { text, commentLines, source, line } = part
    const isHeader = text.trimStart().startsWith('[')
    if (isHeader) header = `${text}\n`
    if (commentLines.length === 0) continue
    if (!holdsTable(isHeader ? text : header + text)) continue
    // The parent written as one inline table: only one member of it is the table.
    const owner = isParentAlone.test(text)
      ? [...partsOf(source, 1, line)].find((member) =>
          holdsTable(`[${parent}]\n${member.text}`),
        )
      : part
    found.push(...(owner?.commentLines ?? []))
  }
  return found
}
