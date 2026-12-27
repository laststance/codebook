import type { OneBasedLine } from '../domainTypes'

import { lineOfToken, type SourceFunction } from './functionBodiesOf'
import {
  blocksSentence,
  insideSentence,
  leavesSentence,
  throughSentence,
  usesSentence,
  type LineOrder,
  type LineOrders,
  type PieceLines,
} from './lineOrder'
import type { SourceFlow } from './sourceFlowOf'
import { tokenFrom } from './sourcePlaces'
import { tokenTextOf } from './sourceTokens'
import { textNamesIn, type TextNames } from './textNamesIn'
import { tokenizedSourceOf } from './tokenizedSourceOf'

/** Languages whose blocks stand in no braces, so that only the indentation shows them: Python, Ruby and shell code. */
const INDENTED_PATH = /(?:\.(?:py|rb|(?:ba|z|k)?sh)|(?:^|\/)[^./]+)$/i

/** How much of the end of a line names all of the line to {@link SourceFlow.exitIn}, which looks for it as an author's piece: a whole line can be too long to be looked for. */
const LINE_END_CHARS = 80

/** The number of characters before the first word of a line. Called by {@link blockEndOf}. @example indentOf('  a') // => 2 */
const indentOf = (line: string): number => line.length - line.trimStart().length
/** The last line of what stands further to the right below a line: its block, or the rest of a statement over several lines. Called by {@link textLineOrder}. @example blockEndOf(['if a:', '  b()', 'c()'], 1) // => 2 */
function blockEndOf(lines: readonly string[], line: OneBasedLine): number {
  const indent = indentOf(lines[line - 1] ?? '')
  const next = lines.findIndex(
    (text, at) => at >= line && text.trim() !== '' && indentOf(text) <= indent,
  )
  return next === -1 ? lines.length : next
}
/** Finds a name that one piece sets and the other one uses, or sets as well; one property of a thing meets the whole of it and itself. Called by {@link textLineOrder}. @example metName(['house.isArmed'], ['house']) // => 'house' */
function metName(
  set: readonly string[],
  touched: readonly string[],
): string | undefined {
  for (const name of set) {
    const [root = name] = name.split('.')
    if (touched.includes(name)) return name
    const isMet = touched.some((other) =>
      name === root ? other.startsWith(`${root}.`) : other === root,
    )
    if (isMet) return root
  }
  return undefined
}

/** Says why the names of two pieces give them one order. Called by {@link textLineOrder}. @returns The sentence, or `undefined` when they share no name that one of them sets. @example sharedName(first, second) // => 'line 3 uses “rows”, which line 2 sets' */
function sharedName(
  [earlier, first]: readonly [PieceLines, TextNames],
  [later, second]: readonly [PieceLines, TextNames],
): string | undefined {
  const used = metName(first.set, [...second.used, ...second.set])
  if (used !== undefined) return usesSentence(later.line, used, earlier.line)
  const given = metName(second.set, first.used)
  return given === undefined
    ? undefined
    : usesSentence(earlier.line, given, later.line)
}

/**
 * Tells what the words of a source in any language but JavaScript prove about the order of its lines.
 *
 * It proves that two pieces have one order, also through the lines between them; that they may change places it never proves, because no parser stands behind it.
 * Called by {@link lineOrderOf}.
 *
 * @param lines - The source's lines.
 * @param path - Its path, whose extension names the language.
 * @param flow - How its lines run ({@link sourceFlowOf}).
 * @returns The answer for two pieces: `bound` or `open`.
 * @example
 * const { between } = textLineOrder(['rows=$(load)', 'echo "$rows"'], 'a.sh', flow)
 * between({ line: 1 }, { line: 2 }) // => { kind: 'bound', because: 'line 2 uses “rows”, which line 1 sets' }
 */
export function textLineOrder(
  lines: readonly string[],
  path: string,
  flow: SourceFlow,
): Pick<LineOrders, 'between' | 'functionsApart'> {
  const source = tokenizedSourceOf(lines, path)
  const { tokens, lineStarts, text } = source
  /** The tokens of a range of lines, without comments. */
  const tokensOn = (line: OneBasedLine, endLine: OneBasedLine): number[] => {
    const from = tokenFrom(tokens.starts, lineStarts[line - 1] ?? 0)
    const to = tokenFrom(tokens.starts, lineStarts[endLine] ?? text.length + 1)
    return Array.from({ length: to - from }, (_unused, by) => from + by).filter(
      (index) => tokens.kinds[index] !== 'comment',
    )
  }
  /** The last line of what a piece begins: its own, or that of the blocks it opens. */
  const endOf = ({ line, endLine = line }: PieceLines): number =>
    Math.max(
      endLine,
      blockEndOf(lines, line),
      ...tokensOn(line, endLine)
        .filter((index) => tokens.pairs[index]! > index)
        .map((index) => lineOfToken(source, tokens.pairs[index]!)),
    )
  /** The brace the first word of a piece stands in; `undefined` for a round or a square bracket. */
  const braceAround = ({
    line,
    endLine = line,
  }: PieceLines): number | undefined => {
    const parent = tokens.parents[tokensOn(line, endLine)[0] ?? -1] ?? -1
    return parent === -1 || tokenTextOf(text, tokens, parent) === '{'
      ? parent
      : undefined
  }
  const isInTwoBlocks = (one: PieceLines, other: PieceLines): boolean => {
    const [indent, otherIndent] = [one, other].map(({ line }) =>
      indentOf(lines[line - 1] ?? ''),
    )
    if (INDENTED_PATH.test(path) && indent !== otherIndent) return true
    const braces = [braceAround(one), braceAround(other)]
    return !braces.includes(undefined) && braces[0] !== braces[1]
  }
  const canLeave = (piece: PieceLines): boolean =>
    flow.exitIn({
      line: piece.line,
      endLine: endOf(piece),
      has: (lines[piece.line - 1] ?? '').trim().slice(-LINE_END_CHARS),
    }) !== undefined
  const withNames = (piece: PieceLines): readonly [PieceLines, TextNames] => [
    piece,
    textNamesIn(source, path, tokensOn(piece.line, endOf(piece))),
  ]
  /** The statements that stand between two pieces, each with the lines below it that belong to it. */
  const statementsBetween = (
    earlier: PieceLines,
    later: PieceLines,
  ): PieceLines[] => {
    const statements: PieceLines[] = []
    let line = endOf(earlier) + 1
    while (line < later.line) {
      const endLine = Math.min(endOf({ line }), later.line - 1)
      statements.push({ line, endLine })
      line = endLine + 1
    }
    return statements
  }
  const between = (earlier: PieceLines, later: PieceLines): LineOrder => {
    const bound = (because: string): LineOrder => ({ kind: 'bound', because })
    if (later.line <= endOf(earlier))
      return bound(insideSentence(later.line, earlier.line))
    if (isInTwoBlocks(earlier, later))
      return bound(blocksSentence(earlier.line, later.line))
    const leaving = [earlier, later].find(canLeave)
    if (leaving) return bound(leavesSentence(leaving.line))
    // What hangs on the earlier piece, step by step through the statements between.
    const reached = [withNames(earlier)]
    for (const step of [...statementsBetween(earlier, later), later]) {
      const named = withNames(step)
      const by = reached.find((before) => sharedName(before, named))
      if (!by) continue
      if (step !== later) reached.push(named)
      else
        return bound(
          by === reached[0]
            ? sharedName(by, named)!
            : throughSentence(later.line, by[0].line, earlier.line),
        )
    }
    return { kind: 'open' }
  }
  /** The first line of the outermost function around a line; `undefined` for one without a name, because two of those can follow each other in one chain of calls. */
  const outerFunctionAt = (line: OneBasedLine): number | undefined => {
    let outer: SourceFunction | undefined
    let around = flow.functionAt(line)
    while (around && around.firstLine !== outer?.firstLine) {
      outer = around
      around = flow.functionAt(outer.firstLine)
    }
    return outer?.name === undefined ? undefined : outer.firstLine
  }
  return {
    between,
    functionsApart: (one, other) => {
      const [first, second] = [one, other].map(({ line }) =>
        outerFunctionAt(line),
      )
      return first !== undefined && second !== undefined && first !== second
        ? { one: first, other: second }
        : undefined
    },
  }
}
