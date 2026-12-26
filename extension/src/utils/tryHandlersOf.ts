import { headOf, lineOfToken, type TokenizedSource } from './functionBodiesOf'
import { tokenTextOf } from './sourceTokens'

/** Lines a path can reach after a statement that ends its function, counted from 1: a `catch` or `finally` of a `try` around it, or what follows one that catches. */
export type SourceHandler = {
  firstLine: number
  lastLine: number
  /** Whether the function goes on from there; behind a `finally` the statement ends it all the same. */
  goesOn: boolean
}
/** A clause behind a `try`, with the lines it covers. */
type Clause = { catches: boolean; firstLine: number; lastLine: number }

/** The clause a line of Python or Ruby begins. */
const CLAUSE_LINE = /^(except|rescue|finally|ensure|else)\b/

/** Turns the clauses behind a `try` into what a statement in it can reach. Called by {@link handlersInBraces} and {@link handlersByIndentation}. @param isInCatch - Whether the statement stands in one of the clauses that catch, whose errors only a `finally` sees. @example reachedOf([{ catches: true, firstLine: 4, lastLine: 5 }], false, true) // => [{ firstLine: 4, lastLine: 5, goesOn: true }, { firstLine: 6, lastLine: Infinity, goesOn: true }] */
function reachedOf(
  clauses: readonly Clause[],
  isInCatch: boolean,
  isThrow: boolean,
): SourceHandler[] {
  const reached = clauses.filter(({ catches }) => !catches || !isInCatch)
  const handlers = reached.map(({ catches, firstLine, lastLine }) => ({
    firstLine,
    lastLine,
    goesOn: catches,
  }))
  const last = clauses.at(-1)
  // An error that is caught lets the function go on behind the whole statement.
  if (last && isThrow && reached.some(({ catches }) => catches))
    handlers.push({
      firstLine: last.lastLine + 1,
      lastLine: Infinity,
      goesOn: true,
    })
  return handlers
}

/** Lists the clauses that follow a closing brace (`} catch (error) { … } finally { … }`). Called by {@link handlersInBraces}. */
function clausesBehind(source: TokenizedSource, close: number): Clause[] {
  const { text, tokens } = source
  const { kinds, pairs } = tokens
  const clauses: Clause[] = []
  let at = close + 1
  for (;;) {
    while (kinds[at] === 'comment') at++
    const word = tokenTextOf(text, tokens, at)
    if (word !== 'catch' && word !== 'finally') return clauses
    let brace = at + 1
    // What is caught stands before the block: `(error)`, or in Swift a pattern.
    while (
      kinds[brace] !== undefined &&
      kinds[brace] !== 'semicolon' &&
      tokenTextOf(text, tokens, brace) !== '{'
    )
      brace = Math.max(brace, pairs[brace]!) + 1
    const end = pairs[brace] ?? -1
    if (end === -1) return clauses
    clauses.push({
      catches: word === 'catch',
      firstLine: lineOfToken(source, at),
      lastLine: lineOfToken(source, end),
    })
    at = end + 1
  }
}

/**
 * Lists the lines that can run after a statement that ends its function, because a `try` stands around it, in a language with braces.
 * Called by the reader of a source's flow ({@link sourceFlowOf}) for a cited `return` or `throw`.
 * @param source - The source with its tokens.
 * @param exit - The statement's token.
 * @param options.path - The source's path.
 * @param options.isThrow - Whether it throws; a `return` in a `try` can still run a `catch`, when what it returns fails.
 * @param options.body - The brace of the function it ends, or `-1`: a `try` around that function is none of its own.
 * @returns The lines, those of the innermost `try` first.
 * @example handlersInBraces(sourceOf('try {\n  throw stop\n} catch {\n}'), 2, { path: 'src/a.ts', isThrow: true, body: -1 }) // => [{ firstLine: 3, lastLine: 4, goesOn: true }, { firstLine: 5, lastLine: Infinity, goesOn: true }]
 */
export function handlersInBraces(
  source: TokenizedSource,
  exit: number,
  { path, isThrow, body }: { path: string; isThrow: boolean; body: number },
): SourceHandler[] {
  const { text, tokens } = source
  const handlers: SourceHandler[] = []
  for (
    let holder = tokens.parents[exit]!;
    holder !== -1 && holder !== body;
    holder = tokens.parents[holder]!
  ) {
    if (tokenTextOf(text, tokens, holder) !== '{') continue
    const clauses = clausesBehind(source, tokens.pairs[holder]!)
    if (!clauses.length) continue
    const [first] = headOf(source, holder, path)
    const isInCatch =
      first !== undefined && tokenTextOf(text, tokens, first) === 'catch'
    handlers.push(...reachedOf(clauses, isInCatch, isThrow))
  }
  return handlers
}

/** The number of blanks a line begins with. Called by {@link handlersByIndentation} and {@link clausesAt}. @example indentOf('  a') // => 2 */
const indentOf = (line: string): number => line.length - line.trimStart().length

/** Lists the clauses that follow a line of Python or Ruby with its own indentation, up to the next statement there. Called by {@link handlersByIndentation}. @param from - The line the search begins behind. */
function clausesAt(
  lines: readonly string[],
  from: number,
  indent: number,
): Clause[] {
  const clauses: (Clause & { isElse: boolean })[] = []
  for (let line = from + 1; line <= lines.length; line++) {
    const text = lines[line - 1]!
    const isInside = indentOf(text) > indent
    // An empty line and a comment end nothing.
    if (/^\s*(?:#|$)/.test(text) || (isInside && !clauses.length)) continue
    const word = CLAUSE_LINE.exec(text.slice(indent))?.[1]
    if (isInside) clauses.at(-1)!.lastLine = line
    else if (word === undefined) break
    else
      clauses.push({
        catches: word === 'except' || word === 'rescue',
        isElse: word === 'else',
        firstLine: line,
        lastLine: line,
      })
  }
  return clauses.filter(({ isElse }) => !isElse)
}

/**
 * Lists the same lines as {@link handlersInBraces} for Python and Ruby, whose blocks are told by indentation.
 * Called by the reader of a source's flow ({@link sourceFlowOf}) for a cited `return` or `raise`.
 * @param lines - The source's lines.
 * @param exitLine - The statement's line, counted from 1.
 * @param isThrow - Whether it raises an error.
 * @returns The lines, those of the innermost `try` first.
 * @example handlersByIndentation(['try:', '    raise stop', 'except Stop:', '    pass'], 2, true) // => [{ firstLine: 3, lastLine: 4, goesOn: true }, { firstLine: 5, lastLine: Infinity, goesOn: true }]
 */
export function handlersByIndentation(
  lines: readonly string[],
  exitLine: number,
  isThrow: boolean,
): SourceHandler[] {
  const handlers: SourceHandler[] = []
  // The statement can stand on the line of its `try:`.
  let indent = indentOf(lines[exitLine - 1]!) + 1
  for (let line = exitLine; line >= 1 && indent > 0; line--) {
    const text = lines[line - 1]!
    // Only a line further left can hold the statement.
    if (!text.trim() || indentOf(text) >= indent) continue
    indent = indentOf(text)
    const isInCatch = /^(?:except|rescue|else)\b/.test(text.trimStart())
    handlers.push(
      ...reachedOf(clausesAt(lines, exitLine, indent), isInCatch, isThrow),
    )
    if (/^(?:async\s+)?def\b/.test(text.trimStart())) break
  }
  return handlers
}
