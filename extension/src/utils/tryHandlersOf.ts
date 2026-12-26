import { headOf, lineOfToken, type TokenizedSource } from './functionBodiesOf'
import { tokenTextOf } from './sourceTokens'

/** Lines a path can reach after a statement that ends its function, counted from 1: a `catch` or `finally` of a `try` around it, or what follows one that catches. */
export type SourceHandler = {
  firstLine: number
  lastLine: number
  /** Where the function goes on once these lines ran, never in the `try` that was left; empty behind a `finally`, where the statement ends it all the same. */
  goesOn: readonly SourceHandler[]
  /** Whether the `try` can begin again, in a loop, so that every line can follow. */
  repeats: boolean
}
/** A clause behind a `try`, with the lines it covers and whether it starts the `try` again. */
type Clause = {
  kind: 'catch' | 'finally' | 'else'
  firstLine: number
  lastLine: number
  repeats: boolean
}
/** One block around a statement, from the inside out: the clauses behind it, and whether it is one of them or a loop itself. */
type BlockAround = {
  clauses: readonly Clause[]
  isCatch: boolean
  isLoop: boolean
}

/** The clause a line of Python or Ruby begins. */
const CLAUSE_LINE = /^(except|rescue|finally|ensure|else)\b/
const CLAUSE_KINDS: Readonly<Record<string, Clause['kind']>> = {
  catch: 'catch',
  except: 'catch',
  rescue: 'catch',
  finally: 'finally',
  ensure: 'finally',
  else: 'else',
}
/** The words of a loop's head. */
const LOOP_WORD = /^(?:for|foreach|while|until|loop|repeat|do)$/
/** A line of Python or Ruby that begins a loop, or in Ruby a block that a method may run many times. */
const LOOP_LINE =
  /^(?:async\s+)?(?:for|while|until|loop)\b|\bdo(?:\s*\|[^|]*\|)?\s*$/
/** The statement with which a `rescue` of Ruby begins its block again. */
const RETRY_LINE = /^\s*retry(?:\s+(?:if|unless)\b|\s*$)/

/** Turns the clauses behind one `try` into what a statement in it can reach. Called by {@link handlersOf}. @param options.isInCatch - Whether the statement stands in one of the clauses that catch, whose errors only a `finally` sees. @example reachedOf([{ kind: 'catch', firstLine: 4, lastLine: 5, repeats: false }], options) // the lines 4 to 5, behind which it goes on there and from line 6 on */
function reachedOf(
  clauses: readonly Clause[],
  {
    isInCatch,
    isThrow,
    isInLoop,
  }: { isInCatch: boolean; isThrow: boolean; isInLoop: boolean },
): SourceHandler[] {
  const linesOf = ({
    firstLine,
    lastLine,
    repeats,
  }: Clause): SourceHandler => ({
    firstLine,
    lastLine,
    goesOn: [],
    repeats: isInLoop || repeats,
  })
  const catching = clauses.filter(({ kind }) => kind === 'catch' && !isInCatch)
  const closing = clauses.filter(({ kind }) => kind === 'finally').map(linesOf)
  const behind: SourceHandler = {
    firstLine: Math.max(...clauses.map(({ lastLine }) => lastLine)) + 1,
    lastLine: Infinity,
    goesOn: [],
    repeats: isInLoop,
  }
  // An error that is caught lets the function go on, also when nobody cites its `catch`.
  const isCaught = isThrow && catching.length > 0
  return [
    // Behind the `finally` of a `return` or of an error nobody catches no loop goes on either.
    ...closing.map((lines) =>
      isCaught
        ? { ...lines, goesOn: [...closing, behind] }
        : { ...lines, repeats: false },
    ),
    ...catching.map((clause) => ({
      ...linesOf(clause),
      goesOn: [linesOf(clause), ...closing, behind],
    })),
    ...(isCaught ? [{ ...behind, goesOn: [behind] }] : []),
  ]
}

/** Lists what a statement can reach through every `try` around it. Called by {@link handlersInBraces} and {@link handlersByIndentation}. @param blocks - The blocks around it, from the inside out. */
function handlersOf(
  blocks: readonly BlockAround[],
  isThrow: boolean,
): SourceHandler[] {
  const lastLoop = blocks.findLastIndex(({ isLoop }) => isLoop)
  return blocks.flatMap(({ clauses, isCatch }, index) =>
    clauses.length
      ? reachedOf(clauses, {
          isInCatch: isCatch,
          isThrow,
          // A loop around the `try` runs it again.
          isInLoop: index <= lastLoop,
        })
      : [],
  )
}

/** Finds the block of a clause: what is caught stands before it, `(error)` or in Swift a pattern. Called by {@link clausesBehind}. @returns The token of its brace, or of what ends the search. */
function blockBehind(
  { text, tokens: { kinds, pairs }, tokens }: TokenizedSource,
  clause: number,
): number {
  let at = clause + 1
  while (
    kinds[at] !== undefined &&
    kinds[at] !== 'semicolon' &&
    tokenTextOf(text, tokens, at) !== '{'
  )
    at = Math.max(at, pairs[at]!) + 1
  return at
}

/** Lists the clauses that follow a closing brace (`} catch (error) { … } finally { … }`). Called by {@link handlersInBraces}. */
function clausesBehind(source: TokenizedSource, close: number): Clause[] {
  const { text, tokens } = source
  const clauses: Clause[] = []
  let at = close + 1
  for (;;) {
    while (tokens.kinds[at] === 'comment') at++
    const word = tokenTextOf(text, tokens, at)
    const end = /^(?:catch|finally)$/.test(word)
      ? (tokens.pairs[blockBehind(source, at)] ?? -1)
      : -1
    if (end === -1) return clauses
    clauses.push({
      kind: word === 'catch' ? 'catch' : 'finally',
      firstLine: lineOfToken(source, at),
      lastLine: lineOfToken(source, end),
      repeats: false,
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
 * @example handlersInBraces(sourceOf('try {\n  throw stop\n} catch {\n}'), 2, { path: 'src/a.ts', isThrow: true, body: -1 }).map(({ firstLine }) => firstLine) // => [3, 5]
 */
export function handlersInBraces(
  source: TokenizedSource,
  exit: number,
  { path, isThrow, body }: { path: string; isThrow: boolean; body: number },
): SourceHandler[] {
  const { text, tokens } = source
  const blocks: BlockAround[] = []
  for (
    let holder = tokens.parents[exit]!;
    holder !== -1 && holder !== body;
    holder = tokens.parents[holder]!
  ) {
    if (tokenTextOf(text, tokens, holder) !== '{') continue
    const clauses = clausesBehind(source, tokens.pairs[holder]!)
    const words = headOf(source, holder, path).map((index) =>
      tokenTextOf(text, tokens, index),
    )
    blocks.push({
      clauses,
      isCatch: words[0] === 'catch',
      // The `do` of Swift is a `try`: its clauses follow.
      isLoop: words.some(
        (word) =>
          LOOP_WORD.test(word) && !(word === 'do' && clauses.length > 0),
      ),
    })
  }
  return handlersOf(blocks, isThrow)
}

/** The number of blanks a line begins with. Called by {@link handlersByIndentation} and {@link clausesAt}. @example indentOf('  a') // => 2 */
const indentOf = (line: string): number => line.length - line.trimStart().length

/** Lists the clauses that follow a line of Python or Ruby with its own indentation, up to the next statement there. Called by {@link handlersByIndentation}. @param from - The line the search begins behind. */
function clausesAt(
  lines: readonly string[],
  from: number,
  indent: number,
): Clause[] {
  const clauses: Clause[] = []
  for (let line = from + 1; line <= lines.length; line++) {
    const text = lines[line - 1]!
    // An empty line and a comment end nothing.
    if (/^\s*(?:#|$)/.test(text)) continue
    const clause = clauses.at(-1)
    if (indentOf(text) > indent) {
      if (clause) {
        clause.lastLine = line
        clause.repeats ||= RETRY_LINE.test(text)
      }
      continue
    }
    const kind = CLAUSE_KINDS[CLAUSE_LINE.exec(text.slice(indent))?.[1] ?? '']
    if (!kind) break
    clauses.push({ kind, firstLine: line, lastLine: line, repeats: false })
  }
  return clauses
}

/**
 * Lists the same lines as {@link handlersInBraces} for Python and Ruby, whose blocks are told by indentation.
 * Called by the reader of a source's flow ({@link sourceFlowOf}) for a cited `return` or `raise`.
 * @param lines - The source's lines.
 * @param exitLine - The statement's line, counted from 1.
 * @param isThrow - Whether it raises an error.
 * @returns The lines, those of the innermost `try` first.
 * @example handlersByIndentation(['try:', '    raise stop', 'except Stop:', '    pass'], 2, true).map(({ firstLine }) => firstLine) // => [3, 5]
 */
export function handlersByIndentation(
  lines: readonly string[],
  exitLine: number,
  isThrow: boolean,
): SourceHandler[] {
  const blocks: BlockAround[] = []
  // The statement can stand on the line of its `try:`.
  let indent = indentOf(lines[exitLine - 1]!) + 1
  for (let line = exitLine; line >= 1 && indent > 0; line--) {
    const text = lines[line - 1]!
    // Only a line further left can hold the statement.
    if (!text.trim() || indentOf(text) >= indent) continue
    indent = indentOf(text)
    const head = text.trimStart()
    const clauses = clausesAt(lines, exitLine, indent)
    blocks.push({
      // The branches of an `if` or a loop follow each other the same way.
      clauses: clauses.every(({ kind }) => kind === 'else') ? [] : clauses,
      isCatch: /^(?:except|rescue|else)\b/.test(head),
      isLoop: LOOP_LINE.test(head),
    })
    if (/^(?:async\s+)?def\b/.test(head)) break
  }
  return handlersOf(blocks, isThrow)
}
