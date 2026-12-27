import type { OneBasedLine } from '../domainTypes'

import {
  headOf,
  lineOfToken,
  tokenBefore,
  type TokenizedSource,
} from './functionBodiesOf'
import { tokenTextOf } from './sourceTokens'

/** Lines a path can reach after a statement that ends its function, counted from 1: a `catch` or `finally` of a `try` around it, or what follows one that catches. */
export type SourceHandler = {
  firstLine: OneBasedLine
  /** `Infinity` for "to the end of the file". */
  lastLine: OneBasedLine
  /** Where the function goes on once these lines ran, never in the `try` that was left; empty behind a `finally`, where the statement ends it all the same. A `catch` that itself ends the function leads only to its own lines and a `finally`. */
  goesOn: readonly SourceHandler[]
  /** Whether the `try` can begin again, in a loop, so that every line can follow. */
  repeats: boolean
}
/** A clause behind a `try`, with the lines it covers, whether it starts the `try` again, whether a word in it can lead out of it, and whether it ends the function on every path. */
type Clause = {
  kind: 'catch' | 'finally' | 'else'
  firstLine: OneBasedLine
  lastLine: OneBasedLine
  repeats: boolean
  jumps: boolean
  leaves: boolean
}
/** One block around a statement, from the inside out: the clauses behind it, whether it is one of them or a loop itself, and whether the function can go on behind it after an error that leaves it. */
type BlockAround = {
  clauses: readonly Clause[]
  isCatch: boolean
  isLoop: boolean
  canCatch: boolean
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
/** The words with which a jump leaves a loop or a `switch`, and the heads of the two. */
const LEAVING_JUMP = /^(?:break|continue|goto)$/
const JUMP_TARGETS: Readonly<Record<string, RegExp>> = {
  break: /^(?:for|foreach|while|repeat|switch)$/,
  continue: /^(?:for|foreach|while|repeat)$/,
}
/** The words of a loop's head. */
const LOOP_WORD = /^(?:for|foreach|while|until|loop|repeat|do)$/
/** A line of Python or Ruby that begins a loop, or in Ruby a block that a method may run many times. */
const LOOP_LINE =
  /^(?:async\s+)?(?:for|while|until|loop)\b|\bdo(?:\s*\|[^|]*\|)?\s*$/
/** The statement with which a `rescue` of Ruby begins its block again. */
const RETRY_LINE = /^\s*retry(?:\s+(?:if|unless)\b|\s*$)/
/** A statement of Python that ends its function. */
const LEAVING_LINE = /^\s*(?:return|raise)\b/
/** The words of Python and Ruby that lead out of a clause and not out of its function. */
const JUMP_LINE = /\b(?:break|continue|next|redo|retry)\b/
/** The same words where blocks have braces. The end of a block without them (`endif`) and a branch (`case`) hide what stands under a condition. */
const JUMP_WORD =
  /^(?:break|continue|goto|fallthrough|case|end(?:if|for|foreach|while|switch))$/
/** Languages in which a line can end a statement without a semicolon. */
const LINE_ENDS_STATEMENT_PATH =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|swift|kts?)$/i
/** The words that put the statement on the next line under a condition, by themselves (`else`) or with brackets (`if (…)`). */
const HEAD_WORD = /^(?:if|for|while|with|await|else|do)$/

/** Turns the clauses behind one `try` into what a statement in it can reach. Called by {@link handlersOf}. @param options.isInCatch - Whether the statement stands in one of the clauses that catch, whose errors only a `finally` sees. @param options.isAlone - Whether nothing around the `try` can catch an error of its clauses. @example reachedOf([{ kind: 'catch', firstLine: 4, lastLine: 5, repeats: false, jumps: false, leaves: false }], options) // the lines 4 to 5, behind which it goes on there and from line 6 on */
function reachedOf(
  clauses: readonly Clause[],
  {
    isInCatch,
    isThrow,
    isInLoop,
    isAlone,
  }: {
    isInCatch: boolean
    isThrow: boolean
    isInLoop: boolean
    isAlone: boolean
  },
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
  // A `break` in a `finally` takes the place of the `return` or the error that led there.
  const isOverridden = clauses.some(
    ({ kind, jumps }) => kind === 'finally' && jumps,
  )
  // A clause that ends the function goes on nowhere, unless another `try` can take up what it throws.
  const behindOf = ({ leaves }: Clause): SourceHandler[] =>
    leaves && isAlone && !isOverridden ? [] : [behind]
  // An error that is caught lets the function go on, also when nobody cites its `catch`.
  const isCaught = isThrow && catching.length > 0
  // One clause that goes on is enough: which of them catches is not known.
  const behindCaught = isCaught ? catching.flatMap(behindOf).slice(0, 1) : []
  const behindExit = isOverridden ? [behind] : behindCaught
  return [
    // Behind the `finally` of a `return` or of an error nobody catches no loop goes on either.
    ...closing.map((lines) =>
      isCaught || isOverridden
        ? { ...lines, goesOn: [...closing, ...behindExit] }
        : { ...lines, repeats: false },
    ),
    ...catching.map((clause) => ({
      ...linesOf(clause),
      goesOn: [linesOf(clause), ...closing, ...behindOf(clause)],
    })),
    ...behindExit.map((lines) => ({ ...lines, goesOn: [lines] })),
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
          isAlone: !blocks.slice(index + 1).some(({ canCatch }) => canCatch),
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

/** Whether a `return` or `throw` in a block runs whenever the block does: nothing on its line or the one before puts it under a condition. Called by {@link endOfBlock}. @example standsByItself(sourceOf('if (isFatal)\n  return 1'), 4, 'src/a.ts') // => false */
function standsByItself(
  source: TokenizedSource,
  exit: number,
  path: string,
): boolean {
  const { text, tokens } = source
  const before = tokenBefore(source, exit)
  if (/^[{;}]$/.test(tokenTextOf(text, tokens, before))) return true
  const canEndStatement =
    LINE_ENDS_STATEMENT_PATH.test(path) &&
    lineOfToken(source, before) < lineOfToken(source, exit) &&
    tokens.kinds[before] !== 'sign' &&
    tokens.kinds[before] !== 'comma'
  // The brackets of a call end a statement, those of an `if` do not.
  const head =
    tokens.kinds[before] === 'close'
      ? tokenBefore(source, tokens.pairs[before]!)
      : before
  return canEndStatement && !HEAD_WORD.test(tokenTextOf(text, tokens, head))
}

/** Whether a `break`, `continue` or `goto` leads out of a block. One without a label ends the loop or the `switch` around it, and stays where that stands in the block. Called by {@link endOfBlock}. @param open - The token of the block's brace. @example leavesBlock(sourceOf('{ while (a) { break } }'), 6, 0, 'src/a.ts') // => false */
function leavesBlock(
  source: TokenizedSource,
  jump: number,
  open: number,
  path: string,
): boolean {
  const { text, tokens } = source
  const wordOf = (index: number): string => tokenTextOf(text, tokens, index)
  const targets = JUMP_TARGETS[wordOf(jump)]
  // Behind the word of a plain jump the statement, its block or its line ends.
  const isPlain =
    /^[;}]$/.test(wordOf(jump + 1)) ||
    lineOfToken(source, jump + 1) > lineOfToken(source, jump)
  if (!targets || !isPlain) return true
  for (
    let holder = tokens.parents[jump]!;
    holder !== open && holder !== -1;
    holder = tokens.parents[holder]!
  ) {
    const isTarget =
      wordOf(holder) === '{' &&
      (headOf(source, holder, path).some((index) =>
        targets.test(wordOf(index)),
      ) ||
        // `do { … } while (…)`; the `do` of Swift is no loop.
        wordOf(tokens.pairs[holder]! + 1) === 'while')
    if (isTarget) return false
  }
  return true
}

/** Tells of the block of a clause whether a word in it can lead out of it, and whether it ends its function on every path. Where what holds a `return` is not plain, it does not. Called by {@link clausesBehind}. @param open - The token of the block's brace. @example endOfBlock(sourceOf('{ report(); return 1 }'), 0, 'src/a.ts') // => { jumps: false, leaves: true } */
function endOfBlock(
  source: TokenizedSource,
  open: number,
  path: string,
): Pick<Clause, 'jumps' | 'leaves'> {
  const { text, tokens } = source
  const inside = Array.from(
    { length: tokens.pairs[open]! - open - 1 },
    (_unused, offset) => open + 1 + offset,
  )
  const wordOf = (index: number): string => tokenTextOf(text, tokens, index)
  const holdsJump = inside.some((index) => JUMP_WORD.test(wordOf(index)))
  const jumps = inside.some(
    (index) =>
      LEAVING_JUMP.test(wordOf(index)) &&
      leavesBlock(source, index, open, path),
  )
  // Behind the end of an element (`</p>`) words of a page can look like code.
  const holdsWords = inside.some(
    (index) =>
      tokens.parents[index] === open &&
      wordOf(index) === '<' &&
      wordOf(index + 1) === '/',
  )
  const isExit = (index: number): boolean =>
    tokens.parents[index] === open &&
    /^(?:return|throw)$/.test(wordOf(index)) &&
    standsByItself(source, index, path)
  return { jumps, leaves: !holdsJump && !holdsWords && inside.some(isExit) }
}

/** Lists the clauses that follow a closing brace (`} catch (error) { … } finally { … }`). Called by {@link handlersInBraces}. */
function clausesBehind(
  source: TokenizedSource,
  close: number,
  path: string,
): Clause[] {
  const { text, tokens } = source
  const clauses: Clause[] = []
  let at = close + 1
  for (;;) {
    while (tokens.kinds[at] === 'comment') at++
    const word = tokenTextOf(text, tokens, at)
    const block = /^(?:catch|finally)$/.test(word)
      ? blockBehind(source, at)
      : -1
    const end = tokens.pairs[block] ?? -1
    if (end === -1) return clauses
    clauses.push({
      kind: word === 'catch' ? 'catch' : 'finally',
      firstLine: lineOfToken(source, at),
      lastLine: lineOfToken(source, end),
      repeats: false,
      ...endOfBlock(source, block, path),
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
    const clauses = clausesBehind(source, tokens.pairs[holder]!, path)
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
      canCatch: clauses.length > 0,
    })
  }
  return handlersOf(blocks, isThrow)
}

/** The number of blanks a line begins with. Called by {@link handlersByIndentation} and {@link clausesAt}. @example indentOf('  a') // => 2 */
const indentOf = (line: string): number => line.length - line.trimStart().length

/** Whether a jump on a line of a clause leads out of it, as {@link leavesBlock} tells it elsewhere. Called by {@link endOfLines}. @example leavesLines(['while a:', '    break'], 1) // => false */
function leavesLines(inside: readonly string[], at: number): boolean {
  let indent = indentOf(inside[at]!)
  for (let line = at - 1; line >= 0; line--) {
    if (indentOf(inside[line]!) >= indent) continue
    indent = indentOf(inside[line]!)
    if (LOOP_LINE.test(inside[line]!.trimStart())) return false
  }
  return true
}

/** Tells the same of a clause that is read by its indentation, as {@link endOfBlock} does elsewhere. Called by {@link clausesAt}. @example endOfLines(['except Stop:', '    return 1'], { firstLine: 1, lastLine: 2 }, 'src/a.py') // => { jumps: false, leaves: true } */
function endOfLines(
  lines: readonly string[],
  { firstLine, lastLine }: Pick<Clause, 'firstLine' | 'lastLine'>,
  path: string,
): Pick<Clause, 'jumps' | 'leaves'> {
  const inside = lines
    .slice(firstLine, lastLine)
    .filter((line) => !/^\s*(?:#|$)/.test(line))
  const indent = indentOf(inside[0] ?? '')
  const holdsJump = inside.some((line) => JUMP_LINE.test(line))
  const jumps = inside.some(
    (line, at) => JUMP_LINE.test(line) && leavesLines(inside, at),
  )
  // Ruby has texts, conditions behind a statement and blocks that no indentation tells.
  const isPlain =
    /\.py$/i.test(path) && !inside.some((line) => line.endsWith('\\'))
  return {
    jumps,
    leaves:
      isPlain &&
      !holdsJump &&
      inside.some(
        (line) => indentOf(line) === indent && LEAVING_LINE.test(line),
      ),
  }
}

/** Lists the clauses that follow a line of Python or Ruby with its own indentation, up to the next statement there. Called by {@link handlersByIndentation}. @param options.from - The line the search begins behind. */
function clausesAt(
  lines: readonly string[],
  { from, indent, path }: { from: number; indent: number; path: string },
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
    clauses.push({
      kind,
      firstLine: line,
      lastLine: line,
      repeats: false,
      jumps: false,
      leaves: false,
    })
  }
  return clauses.map((clause) => ({
    ...clause,
    ...endOfLines(lines, clause, path),
  }))
}

/**
 * Lists the same lines as {@link handlersInBraces} for Python and Ruby, whose blocks are told by indentation.
 * Called by the reader of a source's flow ({@link sourceFlowOf}) for a cited `return` or `raise`.
 * @param lines - The source's lines, empty where one begins inside a text.
 * @param exitLine - The statement's line, counted from 1.
 * @param options.path - The source's path.
 * @param options.isThrow - Whether it raises an error.
 * @returns The lines, those of the innermost `try` first.
 * @example handlersByIndentation(['try:', '    raise stop', 'except Stop:', '    pass'], 2, { path: 'src/a.py', isThrow: true }).map(({ firstLine }) => firstLine) // => [3, 5]
 */
export function handlersByIndentation(
  lines: readonly string[],
  exitLine: number,
  { path, isThrow }: { path: string; isThrow: boolean },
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
    const following = clausesAt(lines, { from: exitLine, indent, path })
    // The branches of an `if` or a loop follow each other the same way.
    const clauses = following.every(({ kind }) => kind === 'else')
      ? []
      : following
    blocks.push({
      clauses,
      isCatch: /^(?:except|rescue|else)\b/.test(head),
      isLoop: LOOP_LINE.test(head),
      // `with suppress(Stop):` of Python catches as well.
      canCatch: clauses.length > 0 || /^(?:async\s+)?with\b/.test(head),
    })
    if (/^(?:async\s+)?def\b/.test(head)) break
  }
  return handlersOf(blocks, isThrow)
}
