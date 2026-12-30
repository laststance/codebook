import type { OneBasedColumn, OneBasedLine } from '../domainTypes'

import { isNode, parsedScriptOf, type SyntaxNode } from './parsedScriptOf'

/** A place in a source: its line, and its column when one is known, both counted from 1. */
type Place = { line: OneBasedLine; column?: OneBasedColumn | undefined }

/** What a place stands in: the innermost function, and the innermost statement. */
type Surroundings = {
  within: SyntaxNode | undefined
  statement: SyntaxNode | undefined
}

/** Where the debugger put a stop, seen from the statement it was declared in. */
type StopMove = 'same-statement' | 'elsewhere' | 'unreadable'

/** The rule of a server, a script, a test or an extension run for the line the debugger may bind a declared stop on: {@link createBindingLineRule} is that of a page's run. */
export type StatementLineRule = {
  /** Tells whether a later place the debugger chose is still this stop. */
  accepts(line: OneBasedLine, column?: OneBasedColumn): boolean
  /** Names what a place is to the stop. */
  moveTo(place: Place): StopMove
}

/** Nodes whose parts run on their own, not where they stand: functions, and what a class gives each object. */
const FUNCTIONS: ReadonlySet<string> = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ObjectMethod',
  'ClassMethod',
  'ClassPrivateMethod',
  'ClassProperty',
  'ClassPrivateProperty',
  'ClassAccessorProperty',
  'StaticBlock',
])
/** The parts of a loop's head that are written like a statement and belong to the loop. */
const LOOP_HEAD: ReadonlySet<string> = new Set(['init', 'left'])

/** Whether a part of a node is a statement of its own; a block is only the list of those in it. Called by {@link surroundingsOf}. @example isStatement('init', declaration) // => false: `let i = 0` of a loop's head */
const isStatement = (part: string, { type }: SyntaxNode): boolean =>
  /(?:Statement|Declaration)$/.test(type) &&
  type !== 'BlockStatement' &&
  !LOOP_HEAD.has(part)

/** The part of a node a place lies in, with the name of that part. Called by {@link surroundingsOf}. */
function partAt(
  node: SyntaxNode,
  offset: number,
): [string, SyntaxNode] | undefined {
  for (const [part, value] of Object.entries(node))
    for (const inner of [value].flat())
      if (
        isNode(inner) &&
        Number(inner['start']) <= offset &&
        offset < Number(inner['end'])
      )
        return [part, inner]
  return undefined
}

/** What an `export` exports, where that is a declaration: the word before it makes no statement of its own. Called by {@link surroundingsOf}. @example declarationOf(node).type // => 'VariableDeclaration' of `export const a = 1` */
function declarationOf(statement: SyntaxNode): SyntaxNode {
  const { declaration } = statement
  return isNode(declaration) && isStatement('declaration', declaration)
    ? declaration
    : statement
}

/** Finds the innermost function and statement around a place. Called by {@link createStatementLineRule}. @example surroundingsOf(program, 4).statement?.type // => 'ReturnStatement' */
function surroundingsOf(program: SyntaxNode, offset: number): Surroundings {
  const found: Surroundings = { within: undefined, statement: undefined }
  for (
    let held = partAt(program, offset);
    held;
    held = partAt(held[1], offset)
  ) {
    const [part, node] = held
    if (FUNCTIONS.has(node.type)) found.within = node
    if (isStatement(part, node)) found.statement = declarationOf(node)
  }
  return found
}

/** The offset of the first code at or behind a place on its line, as a debugger looks for one. Called by {@link createStatementLineRule}. @example offsetOf('a\n  b', { line: 2 }) // => 4 */
function offsetOf(text: string, { line, column = 1 }: Place): number {
  const lines = text.split('\n')
  const before = lines.slice(0, line - 1).join('\n').length
  const lineText = lines[line - 1] ?? ''
  const from = Math.min(column - 1, lineText.length)
  const blanks = lineText.slice(from).search(/\S/)
  return before + (line > 1 ? 1 : 0) + from + Math.max(0, blanks)
}

/**
 * Decides on which later lines the debugger may bind a declared stop of a server, a script, a test or an extension, by the syntax of the stop's source.
 *
 * Why it exists: a debugger that cannot stop at a place takes the next one that can. In a chain of calls behind `await`, or behind `return (`, that is a later line of the same statement, and the hit there is the stop the chat declared; in another statement or another function it is something else. The lines alone cannot tell the two apart.
 * Called through {@link citedStatementLineRule} for each stop of a server, a script or a test, by {@link ExtensionStopRegistry} for those of an extension, and by {@link isLineOfStop}; the source is parsed at the first place that is another line.
 *
 * @param source - The source of the stop's file, whose hash the run checked; `undefined` when the run has none.
 * @param declared - Where the stop was declared.
 * @returns The rule. A source the parser cannot read without a guess accepts no other line.
 * @example
 * const rule = createStatementLineRule({ path: 'src/a.ts', text: 'await tx\n  .update(rows)\nsay()' }, { line: 1, column: 1 })
 * rule.accepts(2, 4)          // => true
 * rule.moveTo({ line: 3 })    // => 'elsewhere'
 */
export function createStatementLineRule(
  source: { path: string; text: string } | undefined,
  declared: { line: OneBasedLine; column: OneBasedColumn },
): StatementLineRule {
  let program: SyntaxNode | undefined
  let isRead = false
  const programOnce = (): SyntaxNode | undefined => {
    if (!isRead && source) program = parsedScriptOf(source.text, source.path, 0)
    isRead = true
    return program
  }
  const moveTo = (place: Place): StopMove => {
    const parsed = programOnce()
    if (!source || !parsed) return 'unreadable'
    if (place.line < declared.line) return 'elsewhere'
    const from = surroundingsOf(parsed, offsetOf(source.text, declared))
    const to = surroundingsOf(parsed, offsetOf(source.text, place))
    return from.within === to.within &&
      from.statement !== undefined &&
      from.statement === to.statement
      ? 'same-statement'
      : 'elsewhere'
  }
  return {
    accepts: (line, column) => moveTo({ line, column }) === 'same-statement',
    moveTo,
  }
}
