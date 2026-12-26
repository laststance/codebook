import { escapeRegExp } from './escapeRegExp'
import {
  functionBodiesOf,
  lineOfToken,
  type SourceFunction,
  type TokenizedSource,
} from './functionBodiesOf'
import { lineStartsOf } from './maskedSource'
import { tokenFrom } from './sourcePlaces'
import { sourceTokensOf, tokenTextOf } from './sourceTokens'
import { textRegionsOf } from './textRegionsOf'
import { truthOfPiece } from './truthOfPiece'
import {
  handlersByIndentation,
  handlersInBraces,
  type SourceHandler,
} from './tryHandlersOf'

/** Lines a figure cites, counted from 1, with the piece of the first one that its author named. */
type CitedLines = { line: number; endLine?: number | undefined; has: string }
/** The end of a function in cited lines: the line of the statement, the last line it reaches, whether a condition on its line decides it, and the lines of a `try` around it that can run after it. */
type SourceExit = {
  line: number
  lastLine: number
  isConditional: boolean
  handlers: readonly SourceHandler[]
}
/** What the lines of a source do to the function they stand in. */
export type SourceFlow = {
  /** The function a line runs in; `undefined` outside every function this reader understands. */
  functionAt: (line: number) => SourceFunction | undefined
  /** Where the cited lines end their function; `undefined` when a path can go on behind them. */
  exitIn: (cited: CitedLines) => SourceExit | undefined
  /** Whether the cited lines call a function by its name, on whatever it belongs to. */
  isCallIn: (cited: CitedLines, name: string) => boolean
  /** Whether the cited lines, which stand in a function of that name, call this very function: `work()` or `this.work()`, not `queue.work()`. */
  isOwnCallIn: (cited: CitedLines, name: string) => boolean
  /** Whether a piece of the source has to be true, or false, for the cited line to return; `undefined` when the line does not tell. */
  truthNeededBy: (cited: CitedLines, piece: string) => boolean | undefined
}

/** Languages whose functions are told by indentation. */
const INDENTED_PATH = /\.(?:py|rb)$/i
/** Languages that end a function with `exit` as well. */
const SHELL_PATH = /(?:\.sh|(?:^|\/)[^./]+)$/i
/** Languages that write the condition of a statement behind it. */
const TRAILING_CONDITION_PATH = /\.rb$/i
const EXIT_WORDS: ReadonlySet<string> = new Set(['return', 'throw', 'raise'])
/** What a name belongs to, where a sign for that stands right before it; the three dots of a list and the two of a range are none. */
const HOLDER_BEFORE = /([\w$]*)[?!]?(?:(?<!\.)\.|::|->)$/
/** The words for the object or the class a method runs on. */
const OWN_HOLDER = /^(?:\$?this|self|Self|cls|static)$/
/** The most characters read before a name for what it belongs to. */
const HOLDER_MAX_CHARS = 100
/** The brackets of a call behind the name, with the types it is given: `<User>(`, in Rust `::<User>(`. */
const CALL_WITH_TYPES = /(?:::)?<[^;]{0,200}?>\(/y
/** What a statement can begin behind on its line. */
const BEFORE_A_STATEMENT: ReadonlySet<string> = new Set([
  ...'{};):&|',
  'else',
  'then',
  'do',
])
/** The words that make what follows on their line depend on something. */
const CONDITION_WORDS: ReadonlySet<string> = new Set(
  'if elif else guard unless case default when while until for catch'.split(
    ' ',
  ),
)
/** The first line of a function in a language that is read by indentation. */
const INDENTED_FUNCTION = /^\s*(?:async\s+)?def\s+(?:self\.)?([\w?!]+)/

/** Finds the function a line stands in by indentation. Called by {@link sourceFlowOf} for Python and Ruby. @example indentedFunctionAt(['def a():', '    return 1'], 2) // => { firstLine: 1, name: 'a' } */
function indentedFunctionAt(
  lines: readonly string[],
  line: number,
): SourceFunction | undefined {
  const indentOf = (text: string): number =>
    text.length - text.trimStart().length
  let indent = indentOf(lines[line - 1] ?? '')
  for (let at = line - 1; at >= 1; at--) {
    const text = lines[at - 1]!
    // Only a line further left can hold the one asked for.
    if (!text.trim() || indentOf(text) >= indent) continue
    indent = indentOf(text)
    const name = INDENTED_FUNCTION.exec(text)?.[1]
    if (name) return { firstLine: at, name }
  }
  return undefined
}

/**
 * Reads what the lines of a source do to the function they stand in: where one ends, which lines run in one call, and under which condition a line returns.
 *
 * Why: a Code Step Tour must be one path that can really happen, and a Decision Table must not cite a return for the opposite of its condition.
 * How: with the tokens of the search for secrets, so a bracket or a word in a text or a comment is none. It answers only what the tokens show and says nothing where they do not.
 * Called by {@link readFigureSource} when a figure asks for it.
 *
 * @param lines - The source's lines.
 * @param path - Its path, whose extension names the language.
 * @returns The answers about its lines.
 * @example
 * const flow = sourceFlowOf(['function a(ok) {', '  if (ok) return 1', '  return 2', '}'], 'src/a.ts')
 * flow.functionAt(3)                          // => { firstLine: 1, name: 'a' }
 * flow.exitIn({ line: 3, has: 'return 2' })   // => { line: 3, lastLine: 3, isConditional: false }
 * flow.exitIn({ line: 2, has: 'if (ok)' })    // => undefined
 */
export function sourceFlowOf(
  lines: readonly string[],
  path: string,
): SourceFlow {
  const text = lines.join('\n')
  const tokens = sourceTokensOf(text, textRegionsOf(text, path))
  const source: TokenizedSource = {
    text,
    tokens,
    lineStarts: lineStartsOf(text),
  }
  const { bodies, blocks, unread } = functionBodiesOf(source, path)
  const wordAt = (index: number): string => tokenTextOf(text, tokens, index)
  const lineOf = (index: number): number => lineOfToken(source, index)

  /** The next token that is no comment in a direction, or `undefined`. */
  const besideOf = (index: number, step: 1 | -1): number | undefined => {
    let at = index + step
    while (tokens.kinds[at] === 'comment') at += step
    return tokens.kinds[at] === undefined ? undefined : at
  }
  /** The tokens of a range of lines, without comments. */
  const tokensOn = (line: number, endLine = line): number[] => {
    const from = tokenFrom(tokens.starts, source.lineStarts[line - 1] ?? 0)
    const to = tokenFrom(
      tokens.starts,
      source.lineStarts[endLine] ?? text.length + 1,
    )
    return Array.from(
      { length: to - from },
      (_unused, offset) => from + offset,
    ).filter((index) => tokens.kinds[index] !== 'comment')
  }
  /** Whether a brace is one nobody can read. */
  const isUnread = (holder: number): boolean =>
    unread.has(holder) ||
    (wordAt(holder) === '{' && tokens.pairs[holder] === -1)
  /** The brace that opens the function a token runs in, `-1` outside every function, and `undefined` where a brace around it cannot be read. */
  const bodyOf = (token: number | undefined): number | undefined => {
    let holder = token === undefined ? -1 : tokens.parents[token]!
    while (holder !== -1 && !bodies.has(holder)) {
      if (isUnread(holder)) return undefined
      holder = tokens.parents[holder]!
    }
    return holder
  }
  /** The same for a statement, which stands in a function or a block: in an object or a type it belongs to a function this reader does not know. */
  const bodyOfStatement = (token: number): number | undefined => {
    let holder = tokens.parents[token]!
    while (holder !== -1 && !bodies.has(holder)) {
      if (wordAt(holder) === '{' && !blocks.has(holder)) return undefined
      holder = tokens.parents[holder]!
    }
    return holder
  }
  const functionAt = (line: number): SourceFunction | undefined => {
    if (INDENTED_PATH.test(path)) return indentedFunctionAt(lines, line)
    const body = bodyOf(tokensOn(line)[0])
    return body === undefined ? undefined : bodies.get(body)
  }

  /** Whether a token is a statement that ends its function. */
  const isExit = (index: number): boolean => {
    const word = wordAt(index)
    if (!EXIT_WORDS.has(word) && !(word === 'exit' && SHELL_PATH.test(path)))
      return false
    const before = besideOf(index, -1)
    const after = besideOf(index, 1)
    const beginsStatement =
      before === undefined ||
      lineOf(before) < lineOf(index) ||
      BEFORE_A_STATEMENT.has(wordAt(before))
    // `return: 1` names a property.
    return beginsStatement && (after === undefined || wordAt(after) !== ':')
  }
  /** Whether a statement goes on from one token to a later line. */
  const goesOn = (last: number, next: number): boolean =>
    tokens.kinds[next] === 'sign' ||
    tokens.kinds[next] === 'comma' ||
    tokens.kinds[last] === 'sign' ||
    tokens.kinds[last] === 'comma'
  /** The last line of the statement a token begins. */
  const lastLineOf = (exit: number): number => {
    let last = exit
    for (
      let next = besideOf(exit, 1);
      next !== undefined;
      next = besideOf(last, 1)
    ) {
      const isEnd =
        tokens.kinds[next] === 'semicolon' || tokens.kinds[next] === 'close'
      if (isEnd || (lineOf(next) > lineOf(last) && !goesOn(last, next))) break
      // Brackets are passed whole, so what stands in them belongs to the statement.
      last = Math.max(next, tokens.pairs[next]!)
    }
    return lineOf(last)
  }
  /** Whether a token stands right behind `&&` or `||`. */
  const isBehindEither = (token: number): boolean => {
    const before = besideOf(token, -1) ?? -1
    return /^(?:&&|\|\|)$/.test(
      wordAt(besideOf(before, -1) ?? -1) + wordAt(before),
    )
  }
  /** Whether a block opens on the line of a statement and holds it: `check() || { return 1; }`, or the last line of a long condition. */
  const isInBlockOfLine = (token: number): boolean => {
    let holder = tokens.parents[token]!
    while (holder !== -1 && lineOf(holder) === lineOf(token)) {
      if (blocks.has(holder)) return true
      holder = tokens.parents[holder]!
    }
    return false
  }
  /** Whether a statement on a line depends on a condition the same line holds. */
  const isConditional = (exit: number): boolean =>
    isBehindEither(exit) ||
    isInBlockOfLine(exit) ||
    tokensOn(lineOf(exit)).some(
      (index) =>
        CONDITION_WORDS.has(wordAt(index)) &&
        (index < exit || TRAILING_CONDITION_PATH.test(path)),
    )
  /** The place behind the piece an author named of a line: the piece says which part of the line runs. */
  const pieceEndOf = ({ line, has }: CitedLines): number => {
    const piece = has.trim().split(/\s+/).map(escapeRegExp).join('\\s+')
    // The last place the piece stands at: where it could mean both parts, it means the return.
    const last = Array.from(
      lines[line - 1]!.matchAll(new RegExp(`(?=(${piece}))`, 'g')),
    ).at(-1)
    return (
      source.lineStarts[line - 1]! + (last ? last.index + last[1]!.length : 0)
    )
  }
  /** Whether a token of the cited lines ends the function the first of them runs in, on the part of the line the author named. */
  const isExitOf = (
    cited: CitedLines,
    { first, pieceEnd }: { first: number | undefined; pieceEnd: number },
    index: number,
  ): boolean =>
    isExit(index) &&
    // A return of a function written inside the line ends that one alone.
    bodyOfStatement(index) !== undefined &&
    bodyOfStatement(index) === bodyOf(first) &&
    (lineOf(index) > cited.line ||
      !isConditional(index) ||
      tokens.starts[index]! < pieceEnd)
  /** The lines of the `try` statements around a statement that can run after it. */
  const handlersOf = (exit: number): SourceHandler[] => {
    const isThrow = wordAt(exit) === 'throw' || wordAt(exit) === 'raise'
    return INDENTED_PATH.test(path)
      ? handlersByIndentation(lines, lineOf(exit), isThrow)
      : handlersInBraces(source, exit, {
          path,
          isThrow,
          body: bodyOf(exit) ?? -1,
        })
  }
  const exitIn = (cited: CitedLines): SourceExit | undefined => {
    const cites = tokensOn(cited.line, cited.endLine)
    const named = { first: cites[0], pieceEnd: pieceEndOf(cited) }
    const exit = cites.find((index) => isExitOf(cited, named, index))
    return exit === undefined
      ? undefined
      : {
          line: lineOf(exit),
          lastLine: lastLineOf(exit),
          isConditional: isConditional(exit),
          handlers: handlersOf(exit),
        }
  }

  /** Whether a name is declared on a line, where the brackets behind it hold its parameters. */
  const isDeclaredOn = (line: number, name: string): boolean =>
    Array.from(bodies.values()).some(
      (found) => found.firstLine === line && found.name === name,
    )
  /** Whether a token calls a function of a name. */
  const isCallOf = (index: number, name: string): boolean => {
    if (wordAt(index) !== name || isDeclaredOn(lineOf(index), name))
      return false
    const before = besideOf(index, -1)
    const after = besideOf(index, 1)
    CALL_WITH_TYPES.lastIndex = tokens.ends[index]!
    // A component is called by its element.
    return (
      (after !== undefined && wordAt(after) === '(') ||
      CALL_WITH_TYPES.test(text) ||
      (before !== undefined && wordAt(before) === '<')
    )
  }
  const isCallIn = (cited: CitedLines, name: string): boolean =>
    tokensOn(cited.line, cited.endLine).some((index) => isCallOf(index, name))
  /** Whether a name stands by itself or on the object its method runs on. */
  const isOwnName = (index: number): boolean => {
    const start = tokens.starts[index]!
    const holder = HOLDER_BEFORE.exec(
      text.slice(Math.max(0, start - HOLDER_MAX_CHARS), start),
    )?.[1]
    return holder === undefined || OWN_HOLDER.test(holder)
  }
  const isOwnCallIn = (cited: CitedLines, name: string): boolean =>
    tokensOn(cited.line, cited.endLine).some(
      (index) => isCallOf(index, name) && isOwnName(index),
    )

  const truthNeededBy = (
    cited: CitedLines,
    piece: string,
  ): boolean | undefined => {
    const onLine = tokensOn(cited.line)
    const word = onLine.find((index) => /^(?:if|guard)$/.test(wordAt(index)))
    // With two returns on a line the condition says only which of them runs.
    const [exit, another] = onLine.filter((index) => isExit(index))
    if (word === undefined || exit === undefined || another !== undefined)
      return undefined
    if (exit < word || tokens.starts[exit]! >= pieceEndOf(cited))
      return undefined
    // The condition ends before the return, its brace, colon and `else`.
    const condition = text
      .slice(tokens.ends[word], tokens.starts[exit])
      .replace(/(?:\belse\b)?\s*[{:]?\s*$/, '')
    return truthOfPiece(piece, condition, wordAt(word) === 'if')
  }
  return { functionAt, exitIn, isCallIn, isOwnCallIn, truthNeededBy }
}
