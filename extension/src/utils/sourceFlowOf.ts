import type { OneBasedLine } from '../domainTypes'

import { bindsItsNameInFile } from './bindsItsNameInFile'
import { escapeRegExp } from './escapeRegExp'
import {
  functionBodiesOf,
  lineOfToken,
  tokenBefore,
  type SourceFunction,
} from './functionBodiesOf'
import { isBareCall } from './isBareCall'
import { tokenFrom } from './sourcePlaces'
import { tokenTextOf } from './sourceTokens'
import { JAVASCRIPT_PATH } from './textRegionsOf'
import { tokenizedSourceOf } from './tokenizedSourceOf'
import { truthOfPiece } from './truthOfPiece'
import {
  handlersByIndentation,
  handlersInBraces,
  type SourceHandler,
} from './tryHandlersOf'

/** Lines a figure cites, counted from 1, with the piece of the first one that its author named. */
type CitedLines = {
  line: OneBasedLine
  endLine?: OneBasedLine | undefined
  has: string
}
/** The end of a function in cited lines: the line of the statement, the last line it reaches, whether a condition on its line decides it, and the lines of a `try` around it that can run after it. */
type SourceExit = {
  line: OneBasedLine
  lastLine: OneBasedLine
  isConditional: boolean
  handlers: readonly SourceHandler[]
}
/** A place that names a function. */
export type NamedPlace = {
  line: OneBasedLine
  isCall: boolean
  holder: string | undefined
  /** The name with what it belongs to, as the code writes it: `$this->load`. */
  written: string
  /** Whether it is given back there: `return load`. */
  isGivenBack: boolean
  /** The functions it stands in that begin behind the first of the asked lines, the nearest one first. */
  inners: readonly SourceFunction[]
}
/** What the lines of a source do to the function they stand in. */
export type SourceFlow = {
  /** The function a line runs in; `undefined` outside every function this reader understands. */
  functionAt: (line: OneBasedLine) => SourceFunction | undefined
  /** Where the cited lines end their function; `undefined` when a path can go on behind them. */
  exitIn: (cited: CitedLines) => SourceExit | undefined
  /** Whether the cited lines call a function by its name, on whatever it belongs to. */
  isCallIn: (cited: CitedLines, name: string) => boolean
  /** Whether the cited lines, which stand in a function of that name, call this very function: `work()` or `this.work()`, not `queue.work()`. */
  isOwnCallIn: (cited: CitedLines, name: string) => boolean
  /** Whether a call by a bare name can mean only a function of this very file, never one of another. */
  isOnlyItsOwn: (name: string) => boolean
  /** Whether the cited piece begins in an arrow function without braces, or with it: that runs when it is called and not where it is written. */
  isInPlainArrow: (cited: CitedLines) => boolean
  /** Each place from one line to another that calls a function by its name, or hands it on (`map(load, rows)`), with what the name belongs to there: `queue` of `queue.work()`, an empty text for something without a name. For the languages no parser reads here. */
  namedIn: (first: number, last: number, name: string) => NamedPlace[]
  /** The last line of what a line declares under a name: a function, a class, or a value it is given to. `undefined` when the line declares no such name. For the languages no parser reads here. */
  endOfDeclaration: (line: OneBasedLine, name: string) => number | undefined
  /** Whether a piece of the source has to be true, or false, for the cited line to return; `undefined` when the line does not tell. */
  truthNeededBy: (cited: CitedLines, piece: string) => boolean | undefined
}

/** Languages whose functions are told by indentation. */
const INDENTED_PATH = /\.(?:py|rb)$/i
/** Languages that end a function with `exit` as well. */
const SHELL_PATH = /(?:\.sh|(?:^|\/)[^./]+)$/i
/** Languages that write the condition of a statement behind it. */
const TRAILING_CONDITION_PATH = /\.rb$/i
/** Languages whose texts run over lines in ways {@link textRegionsOf} does not read: `@"…"` of C#, `R"(…)"` of C++. */
const OPEN_TEXT_PATH = /\.(?:cs|cc|cpp|h|hpp)$/i
/** Languages that call a function without brackets. */
const BARE_CALL_PATH = /(?:\.(?:sh|rb)|(?:^|\/)[^./]+)$/i
const EXIT_WORDS: ReadonlySet<string> = new Set(['return', 'throw'])
/** Languages in which `->` says what a name belongs to; in every other one it is the arrow of a function, a type or a case. */
const ARROW_HOLDER_PATH = /\.(?:php|[ch]|cc|cpp|hpp)$/i
/** Languages in which a dot joins two texts. */
const JOINING_DOT_PATH = /\.php$/i
/** The words for the object or the class a method runs on. */
const OWN_HOLDER = /^(?:\$?this|self|Self|cls|static)$/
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
/** The words that declare what stands behind them. */
const DECLARING_WORDS: ReadonlySet<string> = new Set(
  'const let var val function class fn func fun def struct enum trait impl interface type object module record extension protocol actor'.split(
    ' ',
  ),
)
/** The first line of a function or a class in a language that is read by indentation. */
const INDENTED_DECLARATION =
  /^\s*(?:async\s+)?(?:def|class|module)\s+(?:self\.)?([\w?!\u0080-\uffff]+)/
/** The first line of a function in a language that is read by indentation. */
const INDENTED_FUNCTION = /^\s*(?:async\s+)?def\s+(?:self\.)?([\w?!]+)/

/** Finds the function a line stands in by indentation. Called by {@link sourceFlowOf} for Python and Ruby. @example indentedFunctionAt(['def a():', '    return 1'], 2) // => { firstLine: 1, name: 'a' } */
function indentedFunctionAt(
  lines: readonly string[],
  line: OneBasedLine,
): SourceFunction | undefined {
  const indentOf = (text: string): number =>
    text.length - text.trimStart().length
  let indent = indentOf(lines[line - 1] ?? '')
  for (let at = line - 1; at >= 1; at--) {
    const text = lines[at - 1]!
    // Only a line further left can hold the one asked for.
    if (!text.trim() || indentOf(text) >= indent) continue
    indent = indentOf(text)
    // The head of this function runs over several lines, and its name stands on another one.
    if (/^\s*\)/.test(text)) return undefined
    const name = INDENTED_FUNCTION.exec(text)?.[1]
    if (name) return { firstLine: at, name }
  }
  return undefined
}

/** Finds the last line of what a line declares, by indentation. Called by {@link sourceFlowOf} for Python and Ruby. @example indentedEndOf(['def a():', '    return 1', 'a()'], 1, 'a') // => 2 */
function indentedEndOf(
  lines: readonly string[],
  line: OneBasedLine,
  name: string,
): number | undefined {
  const indentOf = (text: string): number =>
    text.length - text.trimStart().length
  const first = lines[line - 1] ?? ''
  if (INDENTED_DECLARATION.exec(first)?.[1] !== name) return undefined
  let last = line
  for (const [offset, text] of lines.slice(line).entries()) {
    // An empty line and a comment end nothing, wherever they stand.
    if (!text.trim() || /^\s*#/.test(text)) continue
    // The brackets of a head over several lines close where the head begins: `) -> None:`.
    if (indentOf(text) <= indentOf(first) && !/^\s*[)\]}]/.test(text)) break
    last = line + offset + 1
  }
  return last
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
  const source = tokenizedSourceOf(lines, path)
  const { text, tokens } = source
  const { bodies, blocks, unread } = functionBodiesOf(source, path)
  const nameTokens = new Set(
    Array.from(bodies.values(), ({ nameToken }) => nameToken),
  )
  /** The signs of two characters that say what a name belongs to. */
  const holderPairs = new Set(
    ARROW_HOLDER_PATH.test(path) ? ['::', '->'] : ['::'],
  )
  const wordAt = (index: number): string => tokenTextOf(text, tokens, index)
  const lineOf = (index: number): number => lineOfToken(source, index)

  /** The lines for a reader by indentation, without those that begin inside a text or a comment. */
  const indentedLines = lines.map((line, index) => {
    const start = source.lineStarts[index]!
    const before = tokenFrom(tokens.starts, start) - 1
    return (tokens.ends[before] ?? 0) > start ? '' : line
  })
  /** Where a text begins that nobody here can read to its end. */
  const openTexts = OPEN_TEXT_PATH.test(path)
    ? tokens.starts.flatMap((start, index) =>
        /^["'`]/.test(text.slice(start, start + 1)) &&
        tokens.ends[index] === start + 1
          ? [index]
          : [],
      )
    : []

  /** The next token that is no comment in a direction, or `undefined`. */
  const besideOf = (index: number, step: 1 | -1): number | undefined => {
    let at = index + step
    while (tokens.kinds[at] === 'comment') at += step
    return tokens.kinds[at] === undefined ? undefined : at
  }
  /** The tokens of a range of lines, without comments. */
  const tokensOn = (line: OneBasedLine, endLine = line): number[] => {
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
  /** Whether a brace is one nobody can read, also for a text in it that has no end here. */
  const isUnread = (holder: number): boolean =>
    unread.has(holder) ||
    (wordAt(holder) === '{' && tokens.pairs[holder] === -1) ||
    openTexts.some((at) => at > holder && at < tokens.pairs[holder]!)
  /** The brace that opens the function a token runs in, `-1` outside every function, and `undefined` where a brace around it cannot be read. */
  const bodyOf = (token: number | undefined): number | undefined => {
    let holder = token === undefined ? -1 : tokens.parents[token]!
    while (holder !== -1) {
      if (isUnread(holder)) return undefined
      if (bodies.has(holder)) break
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
  const functionAt = (line: OneBasedLine): SourceFunction | undefined => {
    if (INDENTED_PATH.test(path)) return indentedFunctionAt(indentedLines, line)
    const body = bodyOf(tokensOn(line)[0])
    return body === undefined ? undefined : bodies.get(body)
  }

  /** Whether a token is a statement that ends its function. */
  const isExit = (index: number): boolean => {
    const word = wordAt(index)
    const isExitWord =
      EXIT_WORDS.has(word) ||
      (word === 'exit' && SHELL_PATH.test(path)) ||
      (word === 'raise' && INDENTED_PATH.test(path))
    // Round and square brackets hold no statement, but words of a page.
    if (!isExitWord || /^[([]/.test(wordAt(tokens.parents[index]!)))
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
  const lastLineOf = (first: number): number => {
    let last = first
    for (
      let next = besideOf(first, 1);
      next !== undefined;
      next = besideOf(last, 1)
    ) {
      const kind = tokens.kinds[next]!
      const isEnd = kind === 'semicolon' || kind === 'close'
      if (isEnd || (lineOf(next) > lineOf(last) && !goesOn(last, next))) break
      // Brackets are passed whole, so what stands in them belongs to the statement.
      last = Math.max(next, tokens.pairs[next]!)
    }
    return lineOf(last)
  }
  /** Whether a token stands right behind `&&` or `||`, or behind `?:` of Kotlin and PHP. */
  const isBehindEither = (token: number): boolean => {
    const before = besideOf(token, -1) ?? -1
    return /^(?:&&|\|\||\?:)$/.test(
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
  /** The place of the piece an author named of a line: the piece says which part of the line runs. */
  const pieceOf = ({
    line,
    has,
  }: CitedLines): { start: number; end: number } => {
    const piece = has.trim().split(/\s+/).map(escapeRegExp).join('\\s+')
    // The last place the piece stands at: where it could mean both parts, it means the return.
    const last = Array.from(
      lines[line - 1]!.matchAll(new RegExp(`(?=(${piece}))`, 'g')),
    ).at(-1)
    const start = source.lineStarts[line - 1]! + (last?.index ?? 0)
    return { start, end: start + (last?.[1]?.length ?? 0) }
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
      ? handlersByIndentation(indentedLines, lineOf(exit), { path, isThrow })
      : handlersInBraces(source, exit, {
          path,
          isThrow,
          body: bodyOf(exit) ?? -1,
        })
  }
  const exitIn = (cited: CitedLines): SourceExit | undefined => {
    const cites = tokensOn(cited.line, cited.endLine)
    const named = { first: cites[0], pieceEnd: pieceOf(cited).end }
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

  /** Whether a token is the arrow of a function without braces. */
  const isPlainArrow = (index: number): boolean =>
    wordAt(index) === '=>' && wordAt(besideOf(index, 1) ?? -1) !== '{'
  /** Whether a statement, or an item between commas, begins with a token. */
  const isFirstOfPart = (index: number): boolean => {
    const before = tokenBefore(source, index)
    const parent = tokens.parents[index]!
    const canLineEnd = parent === -1 || bodies.has(parent) || blocks.has(parent)
    return (
      before === parent ||
      tokens.kinds[before] === 'comma' ||
      tokens.kinds[before] === 'semicolon' ||
      (canLineEnd && lineOf(before) < lineOf(index) && !goesOn(before, index))
    )
  }
  /** Whether a token stands in the expression of an arrow function without braces, looked for from its own part outwards up to the body it runs in. */
  const isBehindPlainArrow = (token: number): boolean => {
    let at = token
    while (at !== -1) {
      if (isPlainArrow(at)) return true
      if (isFirstOfPart(at)) {
        at = tokens.parents[at]!
        if (bodies.has(at)) return false
      } else {
        const before = tokenBefore(source, at)
        const opener = tokens.pairs[before]!
        // Brackets that closed before are passed whole.
        at = tokens.kinds[before] === 'close' && opener !== -1 ? opener : before
      }
    }
    return false
  }
  /** Whether an arrow function without braces begins with a token: `(row) => …`, `row => …`, `async (row) => …`. */
  const beginsPlainArrow = (token: number): boolean => {
    const first = wordAt(token) === 'async' ? token + 1 : token
    const behind = Math.max(first, tokens.pairs[first] ?? -1) + 1
    // The type it returns can stand between: `(row): boolean => …`.
    const hasType = wordAt(first) === '(' && wordAt(behind) === ':'
    return (
      isPlainArrow(behind) ||
      (hasType &&
        tokensOn(lineOf(token)).some(
          (index) => index > behind && isPlainArrow(index),
        ))
    )
  }
  const isInPlainArrow = (cited: CitedLines): boolean => {
    if (!JAVASCRIPT_PATH.test(path)) return false
    const { start } = pieceOf(cited)
    // The token the piece begins in, or the next one.
    const before = tokenFrom(tokens.starts, start + 1) - 1
    const first = (tokens.ends[before] ?? 0) > start ? before : before + 1
    return beginsPlainArrow(first) || isBehindPlainArrow(first)
  }

  /** Whether a name is called where it stands, in a language that needs no brackets for that. */
  const isBareCallAt = (index: number): boolean => {
    const end = tokens.ends[index]!
    let line = lineOf(index)
    let before = text.slice(source.lineStarts[line - 1], tokens.starts[index])
    // A line that ends with a backslash goes on in the next one.
    for (; lines[line - 2]?.endsWith('\\'); line--)
      before = `${lines[line - 2]!.slice(0, -1)} ${before}`
    const behind = text.slice(end, source.lineStarts[lineOf(index)])
    return isBareCall(before, behind, INDENTED_PATH.test(path))
  }
  /** Whether a token calls a function of a name. */
  const isCallOf = (index: number, name: string): boolean => {
    // Where a function is declared, the brackets behind its name hold its parameters.
    if (wordAt(index) !== name || nameTokens.has(index)) return false
    if (BARE_CALL_PATH.test(path)) return isBareCallAt(index)
    const before = besideOf(index, -1)
    const after = besideOf(index, 1)
    CALL_WITH_TYPES.lastIndex = tokens.ends[index]!
    // A component is called by its element, and a block can stand for the brackets: `work { … }`.
    return (
      (after !== undefined && /^[({]$/.test(wordAt(after))) ||
      CALL_WITH_TYPES.test(text) ||
      (before !== undefined && wordAt(before) === '<')
    )
  }
  const isCallIn = (cited: CitedLines, name: string): boolean =>
    tokensOn(cited.line, cited.endLine).some((index) => isCallOf(index, name))
  /** The token before the sign that says what a name belongs to (`queue.work`), and `undefined` for a bare name. */
  const holderEndOf = (index: number): number | undefined => {
    const last = tokenBefore(source, index)
    const first = tokenBefore(source, last)
    if (holderPairs.has(wordAt(first) + wordAt(last)))
      return tokenBefore(source, first)
    // The three dots of a list and the two of a range are no such sign.
    const isDot = wordAt(last) === '.' && wordAt(first) !== '.'
    return isDot && !JOINING_DOT_PATH.test(path) ? first : undefined
  }
  /** What a name belongs to; an empty text for something without a name, and `undefined` for a bare name. */
  const holderOf = (index: number): string | undefined => {
    const end = holderEndOf(index)
    if (end === undefined) return undefined
    // `queue?.work()` and `queue!.work()` belong to the queue.
    return wordAt(/^[?!]$/.test(wordAt(end)) ? tokenBefore(source, end) : end)
  }
  /** Whether a name stands by itself or on the object its method runs on. */
  const isOwnName = (index: number): boolean => {
    const holder = holderOf(index)
    return holder === undefined || OWN_HOLDER.test(holder)
  }
  const isOwnCallIn = (cited: CitedLines, name: string): boolean =>
    tokensOn(cited.line, cited.endLine).some(
      (index) => isCallOf(index, name) && isOwnName(index),
    )
  const isOnlyItsOwn = (name: string): boolean => {
    // Elsewhere files share names without an import, or give one name to several functions.
    if (!JAVASCRIPT_PATH.test(path)) return false
    const places = tokens.kinds.flatMap((_kind, index) =>
      wordAt(index) === name ? [index] : [],
    )
    return (
      places.some(
        (index) =>
          nameTokens.has(index) && bindsItsNameInFile(source, index, path),
      ) &&
      // An import, a parameter or a variable of that name can hold a function of another file.
      places.every(
        (index) =>
          nameTokens.has(index) ||
          (isCallOf(index, name) && holderOf(index) === undefined),
      )
    )
  }

  /** Whether a name stands at a token. A name of shell code can hold a `-` and one of Ruby end with `?`, which cuts it into several tokens. */
  const isNameAt = (index: number, name: string): boolean => {
    if (wordAt(index) === name) return true
    const start = tokens.starts[index]!
    const isWhole =
      !/[\w-]/.test(text[start - 1] ?? '') &&
      !/[\w-]/.test(text[start + name.length] ?? '')
    return (
      /[-?!]/.test(name) &&
      BARE_CALL_PATH.test(path) &&
      isWhole &&
      text.startsWith(name, start)
    )
  }
  /** Whether a name stands where a function goes on as a value: in brackets or a list, behind `=` or `return`, or behind the `trap` of shell code. */
  const isHandedOnAt = (index: number): boolean => {
    const before = wordAt(besideOf(index, -1) ?? -1)
    if (SHELL_PATH.test(path)) return before === 'trap'
    const after = besideOf(index, 1)
    return (
      /^(?:[([,=]|return)$/.test(before) &&
      (after === undefined ||
        /^[)\],;}]$/.test(wordAt(after)) ||
        lineOf(after) > lineOf(index))
    )
  }
  /** Whether a brace behind a name is no block that is handed to it: `for row in rows {`, `struct Home: View {`. */
  const isBlockOfStatement = (index: number): boolean =>
    wordAt(besideOf(index, 1) ?? -1) === '{' &&
    (wordAt(besideOf(index, -1) ?? -1) === ':' ||
      tokensOn(lineOf(index)).some(
        (word) =>
          word < index &&
          (CONDITION_WORDS.has(wordAt(word)) ||
            /^(?:match|switch)$/.test(wordAt(word))),
      ))
  /** Whether a name is called at its token. `size < load` compares, and a name in angle brackets is a type. */
  const isCalledAt = (index: number, name: string): boolean => {
    if (wordAt(index) !== name) {
      const start = tokens.starts[index]!
      const line = lineOf(index)
      return isBareCall(
        text.slice(source.lineStarts[line - 1], start),
        text.slice(start + name.length, source.lineStarts[line]),
        INDENTED_PATH.test(path),
      )
    }
    const isBehindAngle = wordAt(besideOf(index, -1) ?? -1) === '<'
    return !isBehindAngle && !isBlockOfStatement(index) && isCallOf(index, name)
  }
  /** The functions around a token that begin behind a line, the nearest one first. */
  const functionsAround = (index: number, first: number): SourceFunction[] => {
    const around: SourceFunction[] = []
    if (INDENTED_PATH.test(path)) {
      const outside = (line: OneBasedLine): SourceFunction | undefined =>
        indentedFunctionAt(indentedLines, line)
      let at = outside(lineOf(index))
      for (; at && at.firstLine > first; at = outside(at.firstLine))
        around.push(at)
      return around
    }
    for (let at = tokens.parents[index]!; at !== -1; at = tokens.parents[at]!) {
      const body = bodies.get(at)
      if (body && body.firstLine > first) around.push(body)
    }
    return around
  }
  const namedIn = (first: number, last: number, name: string): NamedPlace[] =>
    tokensOn(first, last)
      .filter(
        (index) =>
          isNameAt(index, name) &&
          !nameTokens.has(index) &&
          !DECLARING_WORDS.has(wordAt(besideOf(index, -1) ?? -1)),
      )
      .map((index) => ({
        line: lineOf(index),
        isCall: isCalledAt(index, name),
        isHandedOn: isHandedOnAt(index),
        holder: holderOf(index),
        written: text.slice(
          tokens.starts[holderOf(index) ? holderEndOf(index)! : index],
          tokens.starts[index]! + name.length,
        ),
        isGivenBack: wordAt(besideOf(index, -1) ?? -1) === 'return',
        inners: functionsAround(index, first),
      }))
      .filter(({ isCall, isHandedOn }) => isCall || isHandedOn)
  /** Whether a token is declared by the word before it, or by the sign that gives it its value. */
  const isDeclared = (index: number): boolean => {
    const before = besideOf(index, -1)
    if (before !== undefined && DECLARING_WORDS.has(wordAt(before))) return true
    const after = besideOf(index, 1) ?? -1
    return wordAt(after) === '=' && wordAt(besideOf(after, 1) ?? -1) !== '='
  }
  const endOfDeclaration = (
    line: OneBasedLine,
    name: string,
  ): number | undefined => {
    if (INDENTED_PATH.test(path))
      return indentedEndOf(indentedLines, line, name)
    const named = tokensOn(line).filter((index) => isNameAt(index, name))
    const body = Array.from(bodies).find(
      ([, { nameToken }]) =>
        nameToken !== undefined && named.includes(nameToken),
    )
    if (body) return lineOf(tokens.pairs[body[0]]!)
    if (SHELL_PATH.test(path)) return endOfLongFunction(line, name)
    const declared = named.find(isDeclared)
    return declared === undefined ? undefined : lastLineOf(declared)
  }
  /** The end of a function of shell code whose name holds a `-`. */
  const endOfLongFunction = (
    line: OneBasedLine,
    name: string,
  ): number | undefined => {
    const head = new RegExp(
      `^\\s*(?:function\\s+${escapeRegExp(name)}\\b(?!-)|${escapeRegExp(name)}\\s*\\(\\s*\\))`,
    )
    if (!head.test(lines[line - 1] ?? '')) return undefined
    const opener = tokensOn(line, line + 1).find(
      (index) => wordAt(index) === '{',
    )
    return opener === undefined
      ? undefined
      : lineOf(Math.max(opener, tokens.pairs[opener]!))
  }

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
    if (exit < word || tokens.starts[exit]! >= pieceOf(cited).end)
      return undefined
    // The condition ends before the return, its brace, colon and `else`.
    const condition = text
      .slice(tokens.ends[word], tokens.starts[exit])
      .replace(/(?:\belse\b)?\s*[{:]?\s*$/, '')
    return truthOfPiece(piece, condition, {
      holds: wordAt(word) === 'if',
      path,
    })
  }
  return {
    functionAt,
    exitIn,
    isCallIn,
    isOwnCallIn,
    isOnlyItsOwn,
    isInPlainArrow,
    namedIn,
    endOfDeclaration,
    truthNeededBy,
  }
}
