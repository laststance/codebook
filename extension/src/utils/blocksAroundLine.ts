import type { ZeroBasedLine } from '../domainTypes'

import { textRegionsOf } from './textRegionsOf'

/** The first and the last line of a part of a source, both included. */
type LineRange = { first: ZeroBasedLine; last: ZeroBasedLine }

/** A source as its blocks are read from it. */
export type BlockSource = {
  lines: readonly string[]
  /** How far each line is indented; `Infinity` for one that begins inside a text of several lines, which belongs to the line above whatever stands there; `undefined` for a blank line, a comment and a line of the preprocessor, which open and close nothing. */
  depths: readonly (number | undefined)[]
  /** The lines that hold nothing but a comment. */
  commentLines: ReadonlySet<ZeroBasedLine>
  /** What was found so far: the statement a line stands for, and the first line of the comment and the attributes above a statement. A file may hold thousands of lines in a row that look like attributes, such as one list on each line; they are walked once, not once for each of them. */
  known: {
    statements: Map<ZeroBasedLine, ZeroBasedLine>
    starts: Map<ZeroBasedLine, ZeroBasedLine>
  }
}

/** A line that goes on with the statement above it at the same indentation: it closes what that one opened (`}`, `)`, `</div>`, `end`, `fi`), or is another part of it (`else`, `except`, `where`). */
const GOES_ON =
  /^(?:[)\]}>]|<\/|(?:else|elif|elsif|elseif|except|rescue|catch)\b|(?:ensure|finally|end|done|fi|esac|where)\b(?!\s*[=(.])|(?:do|then)$)/
/** The end of a line behind which a `{` begins a thing of its own, as in a list of objects. */
const ENDS_A_THING = /[,;{}[(]$/
/** A line of the preprocessor, a label and `public:`, which languages like C write at any indentation. */
const NO_PLACE_IN_C = /^(?:#|[A-Za-z_]\w*\s*:$)/
const C_FILE = /\.(?:c|cc|cpp|h|hpp|cs)$/i
/** An annotation or an attribute alone on its line, which belongs to what stands below it: `@Override`, `#[test]`, `[HttpGet]`, `@Component({`. */
const ATTRIBUTE = /^(?:@[\w.]+(?:\([^)]*\)?)?|#\[.*|\[.*\])$/

/** Finds the lines of a source that hold nothing but a comment, and those that begin inside a text of several lines. Called by {@link blockSourceOf}. @example regionLinesOf(['// a', 'b()'], 'a.ts').commentLines // => Set { 0 } */
function regionLinesOf(
  lines: readonly string[],
  path: string,
): { inText: Set<ZeroBasedLine>; commentLines: Set<ZeroBasedLine> } {
  const startOfLine: number[] = []
  let length = 0
  for (const line of lines) {
    startOfLine.push(length)
    length += line.length + 1
  }
  const inText = new Set<ZeroBasedLine>()
  const commentLines = new Set<ZeroBasedLine>()
  /** Notes one line that a comment or a text covers from one place in it to another. */
  const note = (
    at: ZeroBasedLine,
    [from, to]: [from: number, to: number],
    isComment: boolean,
  ): void => {
    const text = lines[at]!
    const around = text.slice(0, Math.max(0, from)) + text.slice(to)
    if (isComment && !around.trim()) commentLines.add(at)
    if (!isComment && from < 0) inText.add(at)
  }
  let first = 0
  for (const { start, end, kind } of textRegionsOf(lines.join('\n'), path)) {
    while (first + 1 < lines.length && startOfLine[first + 1]! <= start)
      first += 1
    for (let at = first; at < lines.length && startOfLine[at]! < end; at++)
      note(
        at,
        [start - startOfLine[at]!, end - startOfLine[at]!],
        kind === 'comment',
      )
  }
  return { inText, commentLines }
}

/**
 * Reads the indentation of a source's lines, the comments and the texts of several lines among them.
 * Called once per source by {@link linesWithinRoom} and {@link declarationSourceOf}, before {@link blocksAroundLine} looks for blocks.
 * @param lines - The source's lines.
 * @param path - Its path, which names the language of comments and texts.
 * @returns The source for {@link blocksAroundLine}.
 * @example blockSourceOf(['def a():', '  # b', '  c()'], 'a.py').depths // => [0, undefined, 2]
 */
export function blockSourceOf(
  lines: readonly string[],
  path: string,
): BlockSource {
  const { inText, commentLines } = regionLinesOf(lines, path)
  const isC = C_FILE.test(path)
  const depthOf = (text: string, index: ZeroBasedLine): number | undefined => {
    if (inText.has(index)) return Infinity
    const code = text.trim()
    const saysNothing =
      !code || commentLines.has(index) || (isC && NO_PLACE_IN_C.test(code))
    return saysNothing ? undefined : text.length - text.trimStart().length
  }
  return {
    lines,
    commentLines,
    depths: lines.map(depthOf),
    known: { statements: new Map(), starts: new Map() },
  }
}

/** Finds the nearest line above that is indented at most so far. Called by {@link startOfStatement} and {@link enclosingStart}. @returns `undefined` at the top of the file. */
function lineAbove(
  { depths }: BlockSource,
  line: ZeroBasedLine,
  mostDepth: number,
): ZeroBasedLine | undefined {
  for (let above = line - 1; above >= 0; above--) {
    const depth = depths[above]
    if (depth !== undefined && depth <= mostDepth) return above
  }
  return undefined
}

/** Tells whether a line goes on with the statement above it. A `{` alone on its line opens the body of what stands above, unless that is the end of another thing. Called by {@link startOfStatement} and {@link endOfBlock}. */
function goesOn(source: BlockSource, line: ZeroBasedLine): boolean {
  const code = source.lines[line]!.trim()
  if (GOES_ON.test(code)) return true
  if (!code.startsWith('{')) return false
  const above = lineAbove(source, line, Infinity)
  return above !== undefined && !ENDS_A_THING.test(source.lines[above]!.trim())
}

/** Finds the first line of the statement a line belongs to: up from a closing line, a `) {` or an `else` to the line that began it. Called by {@link blocksAroundLine}. @example startOfStatement(source, 2) // => 0 for `function save(`, `  item,`, `) {` */
function startOfStatement(
  source: BlockSource,
  line: ZeroBasedLine,
): ZeroBasedLine {
  let start = line
  while (goesOn(source, start)) {
    const depth = source.depths[start]!
    const above = lineAbove(source, start, depth)
    // A line above that is indented less opened the block around, not this statement.
    if (above === undefined || source.depths[above] !== depth) return start
    start = above
  }
  return start
}

/** Finds the last line of the block a statement opens: every deeper line below it, and the lines that go on with it. Called by {@link blocksAroundLine}. @example endOfBlock(source, 0) // => 2 for `if (a) {`, `  b()`, `}` */
function endOfBlock(source: BlockSource, start: ZeroBasedLine): ZeroBasedLine {
  const own = source.depths[start]!
  let last = start
  for (let line = start + 1; line < source.lines.length; line++) {
    const depth = source.depths[line]
    if (depth === undefined) continue
    if (depth < own || (depth === own && !goesOn(source, line))) break
    last = line
  }
  return last
}

/** Finds the first line of the comment and the attributes that stand directly above a statement. Called by {@link blocksAroundLine}. @example startWithComment(source, 2) // => 0 for a comment, `@cached` and `def rows():` */
function startWithComment(
  source: BlockSource,
  start: ZeroBasedLine,
): ZeroBasedLine {
  const { starts } = source.known
  let first = starts.get(start) ?? start
  while (first > 0) {
    const above = first - 1
    if (source.commentLines.has(above)) {
      first = above
      continue
    }
    if (source.depths[above] !== source.depths[start]) break
    // An attribute may close on another line than it opens.
    const opened = startOfStatement(source, above)
    if (!ATTRIBUTE.test(source.lines[opened]!.trim())) break
    first = opened
  }
  starts.set(start, first)
  return first
}

/** Finds the line of code a line belongs to: itself, the one below a comment, or the one a text of several lines began on. Called by {@link statementOf}. @returns `undefined` for a blank line and for a comment that nothing follows directly. @example codeLineOf(source, 0) // => 1 for a comment above `run()` */
function codeLineOf(
  { depths, commentLines }: BlockSource,
  line: ZeroBasedLine,
): ZeroBasedLine | undefined {
  let at = line
  while (commentLines.has(at)) at += 1
  while (depths[at] === Infinity) at -= 1
  return depths[at] === undefined ? undefined : at
}

/** Finds the statement that a line, or the line of code below its comment, is part of, and, when that is an attribute, the line below it. Called by {@link statementOf}. @returns `undefined` for a blank line and for a comment that nothing follows directly. @example statementAt(source, 0) // => { statement: 0, below: 1 } for `@cached` above `def rows():` */
function statementAt(
  source: BlockSource,
  line: ZeroBasedLine,
): { statement: ZeroBasedLine; below?: ZeroBasedLine | undefined } | undefined {
  const at = codeLineOf(source, line)
  if (at === undefined) return undefined
  const statement = startOfStatement(source, at)
  const below = endOfBlock(source, statement) + 1
  const isAbove =
    ATTRIBUTE.test(source.lines[statement]!.trim()) &&
    below < source.lines.length &&
    below > line
  return { statement, below: isAbove ? below : undefined }
}

/** Finds the statement a line stands for: the one it is part of, the one a text of several lines began in, or, for a comment or an attribute, the one it is written above. Called by {@link blocksAroundLine}. @returns Its first line; `undefined` for a blank line and for a comment that nothing follows directly. */
function statementOf(
  source: BlockSource,
  line: ZeroBasedLine,
): ZeroBasedLine | undefined {
  const { statements } = source.known
  const passed: ZeroBasedLine[] = []
  let statement: ZeroBasedLine | undefined
  let from: ZeroBasedLine | undefined = line
  // Each attribute leads to the line below it, until one is none.
  while (from !== undefined) {
    const known = statements.get(from)
    const found: ReturnType<typeof statementAt> =
      known === undefined ? statementAt(source, from) : { statement: known }
    if (!found) break
    passed.push(from)
    statement = found.statement
    from = found.below
  }
  if (statement !== undefined)
    for (const at of passed) statements.set(at, statement)
  return statement
}

/**
 * Lists the blocks of code around a line, from the inside out: the statement it stands in or is written above, with its body, its comment and its attributes; then the block around that one, up to the outermost.
 *
 * Why by indentation and closing brackets: that is how every language shows its blocks, so no list of words says what a function is, and an unknown language works too. The source is taken to be formatted.
 * Called by {@link linesWithinRoom} for each line that matches a question, and by {@link definitionLinesOf} for the first of them, the body of a declaration.
 *
 * @param source - The source as {@link blockSourceOf} read it.
 * @param line - The zero-based line.
 * @returns The blocks, each holding the one before; none for a blank line.
 * @example
 * blocksAroundLine(blockSourceOf(['class A:', '  def b(self):', '    c()', '    d()'], 'a.py'), 2)
 * // => [{ first: 2, last: 2 }, { first: 1, last: 3 }, { first: 0, last: 3 }]
 */
export function blocksAroundLine(
  source: BlockSource,
  line: ZeroBasedLine,
): LineRange[] {
  const blocks: LineRange[] = []
  for (let start = statementOf(source, line); start !== undefined;) {
    const inner = blocks.at(-1)
    blocks.push({
      first: startWithComment(source, start),
      last: Math.max(endOfBlock(source, start), inner?.last ?? line),
    })
    const around: number | undefined = lineAbove(
      source,
      start,
      source.depths[start]! - 1,
    )
    start = around === undefined ? undefined : startOfStatement(source, around)
  }
  return blocks
}
