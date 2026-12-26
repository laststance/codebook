import { extname } from 'node:path'

import { lineAt } from './sourcePlaces'
import { tokenTextOf, type SourceTokens } from './sourceTokens'

/** A source with its tokens and the places its lines begin at. */
export type TokenizedSource = {
  text: string
  tokens: SourceTokens
  lineStarts: readonly number[]
}
/** A function of a source: the line it begins on, counted from 1, and its name where it has one. */
export type SourceFunction = { firstLine: number; name: string | undefined }
/** What the braces of a source open, each by its token. A brace of neither list holds an object, a type or a class: no statement stands in it by itself. */
type SourceBraces = {
  /** The bodies of functions. */
  bodies: ReadonlyMap<number, SourceFunction>
  /** Parts of the function around them, as of an `if`. */
  blocks: ReadonlySet<number>
  /** Braces nobody here understands, so nobody may say which function a line in them runs in. */
  unread: ReadonlySet<number>
}
/** One entry of {@link SourceBraces}, or `members` for a brace of no list. */
type BraceMeaning = SourceFunction | 'block' | 'members' | 'unread'

const wordsOf = (text: string): ReadonlySet<string> => new Set(text.split(' '))
/** The words a function is declared with. */
const FUNCTION_WORDS = wordsOf('function fn func fun def')
/** The words whose braces hold a part of a function. */
const CONTROL_WORDS = wordsOf(
  'if elif else for while do switch try catch finally with match loop unless until guard when select',
)
/** The words whose braces hold a type or its members. */
const TYPE_WORDS = wordsOf(
  'class struct enum interface trait impl extension protocol mod namespace union',
)
/** The words a value or a type follows, so what stands behind them declares no method. */
const VALUE_WORDS = wordsOf(
  'return throw new in of import export default case as satisfies',
)
/** What can stand behind a `}` that ends a part of a type or a value and no statement; the brace itself can too. */
const BEHIND_A_TYPE = wordsOf('> [ | & =>')
/** What a sign does to the lists of types that are open, read from right to left. */
const TYPE_LIST_STEP: Readonly<Record<string, number>> = { '>': 1, '<': -1 }
/** The most tokens a head is read back for, so a line of a megabyte is read once and not for each of its braces. */
const HEAD_MAX_TOKENS = 100
/** Signs that can end the type a function returns; behind every other one stands a value. */
const TYPE_END_SIGN = /^[>?!*]$/
/** The words that can stand between the parameters of a method and its body. */
const METHOD_SUFFIX = /^(?:async|const|override|noexcept|final)$/
/** Languages in which a brace that belongs to no other word holds a function without a name (`items.map { … }`, `let run = { … }`). */
const CLOSURE_PATH = /\.(?:swift|kts?|scala)$/i
/** Languages in which `{ … }` groups commands. */
const SHELL_PATH = /(?:\.sh|(?:^|\/)[^./]+)$/i
/** The most characters of a line that are read before an arrow function for its name, so a long line is read once. */
const DECLARATION_MAX_CHARS = 200
/** The name an arrow function is given to on its own line. */
const DECLARED_NAME = /\b(?:const|let|var|val)\s+([\w$]+)/

/** The line a token begins on, counted from 1. Called by {@link functionBodiesOf} and the reader of a source's flow ({@link sourceFlowOf}). @example lineOfToken(source, 0) // => 1 */
export const lineOfToken = (
  { tokens, lineStarts }: TokenizedSource,
  index: number,
): number => lineAt(lineStarts, tokens.starts[index] ?? 0) + 1

/** The bracket a closing one pairs with, and every other token itself. Called by {@link headOf}. @example pairedStartOf(source, 3) // => 1 for the `)` of `run(a)` */
const pairedStartOf = ({ tokens }: TokenizedSource, index: number): number =>
  tokens.kinds[index] === 'close' && tokens.pairs[index] !== -1
    ? tokens.pairs[index]!
    : index

/** Whether a statement goes on over the end of a line: with a sign no statement begins with, or in TypeScript with the type a function returns. Called by {@link endsBefore}. @example goesOnOverLine(':', 'Row', 'src/a.ts') // => true */
const goesOnOverLine = (last: string, next: string, path: string): boolean =>
  /^[>|&]$/.test(next) ||
  (last === ':' && /\.[cm]?tsx?$/i.test(path) && !CONTROL_WORDS.has(next))

/** Whether a statement begins behind a token: a line or a block ends there, and no type or condition goes on. Called by {@link headOf}. @param next - The first token of the statement so far; `undefined` for the brace itself. @example endsBefore('}', 'const', { isOnLineBefore: false, path: 'src/a.ts' }) // => true */
function endsBefore(
  word: string,
  next: string | undefined,
  { isOnLineBefore, path }: { isOnLineBefore: boolean; path: string },
): boolean {
  // Right before the brace a `}` ends the type a function returns.
  if (next === undefined) return isOnLineBefore
  return (
    (isOnLineBefore && !goesOnOverLine(word, next, path)) ||
    (word === '}' && !BEHIND_A_TYPE.has(next))
  )
}

/**
 * Lists the tokens that stand before a brace in its own statement, from left to right, a pair of brackets as its opening one.
 * Called by {@link meaningOf} for each brace and by {@link handlersInBraces}.
 * @param source - The source.
 * @param brace - The brace's token.
 * @param path - Its path; in Go a semicolon stands inside the head of an `if`.
 * @returns The tokens; none where the brace begins its statement.
 * @example headOf(source, braceOf('function a(b) {'), 'src/a.ts') // the tokens of `function`, `a` and `(`
 */
export function headOf(
  source: TokenizedSource,
  brace: number,
  path: string,
): number[] {
  const { kinds } = source.tokens
  const isEnd = (index: number): boolean =>
    kinds[index] === undefined ||
    kinds[index] === 'open' ||
    (kinds[index] === 'semicolon' && !path.endsWith('.go'))
  const head: number[] = []
  let next: string | undefined
  let line = lineOfToken(source, brace)
  // How many lists of types are open, from the `>` that begins a line to its `<`.
  let typeLists = 0
  for (
    let index = brace - 1;
    !isEnd(index) && head.length < HEAD_MAX_TOKENS;
    index--
  ) {
    if (kinds[index] === 'comment') continue
    const word = tokenTextOf(source.text, source.tokens, index)
    const isOnLineBefore = lineOfToken(source, index) < line
    if (isOnLineBefore && next === '>') typeLists ||= 1
    if (!typeLists && endsBefore(word, next, { isOnLineBefore, path })) break
    if (typeLists) typeLists += TYPE_LIST_STEP[word] ?? 0
    index = pairedStartOf(source, index)
    next = tokenTextOf(source.text, source.tokens, index)
    line = lineOfToken(source, index)
    head.unshift(index)
  }
  return head
}

/** Whether a head ends with the arrow of a function: `=>`, or `->` of Java; in Rust the bars or the type of a closure, or `async`. Called by {@link meaningOf}. @example endsWithArrow(['(', '=>'], '.ts') // => true */
function endsWithArrow(words: readonly string[], extension: string): boolean {
  const [before, last] = [words.at(-2), words.at(-1)]
  if (extension !== '.rs')
    return last === '=>' || (last === '>' && before === '-')
  if (last === 'async' || (last === 'move' && before === 'async')) return true
  const bars = words.lastIndexOf('|')
  if (bars === -1 || words.includes('fn')) return false
  return last === '|' || (words[bars + 1] === '-' && words[bars + 2] === '>')
}

/** Whether a head ends with the arrow of one case of a `match`, `when` or `switch`, whose braces are a part of the function around them. Called by {@link meaningOf}. @example endsWithCase(['1', '=>'], '.rs') // => true */
const endsWithCase = (words: readonly string[], extension: string): boolean =>
  extension === '.rs'
    ? words.at(-1) === '=>'
    : words.slice(-2).join('') === '->' &&
      (/^\.kts?$/.test(extension) || /^(?:case|default)$/.test(words[0]!))

/** Finds the parameters of a method in a head: the first brackets behind which only a type, what it throws or the body can follow. Called by {@link methodNameIn}. @returns Their place, or -1. @example parametersIn(['@', 'Get', '(', 'load', '(']) // => 4 */
const parametersIn = (words: readonly string[]): number =>
  words.findIndex((_, index) => holdsParameters(words, index))
/** Whether the brackets at a place of a head can hold the parameters of a method. Called by {@link parametersIn}. @example holdsParameters(['load', '(', ':', 'Row'], 1) // => true */
function holdsParameters(words: readonly string[], index: number): boolean {
  if (words[index] !== '(' || index === 0) return false
  const next = words[index + 1]
  if (next === undefined || next === ':' || next === 'throws') return true
  return (
    (next === '-' && words[index + 2] === '>') ||
    (METHOD_SUFFIX.test(next) && index + 2 === words.length)
  )
}

/** Finds the place of what names a method: before its parameters and the list of their types (`load<T>(`). Called by {@link methodNameIn}. @example namePlaceIn(['load', '<', 'T', '>', '('], 4) // => 0 */
function namePlaceIn(words: readonly string[], parameters: number): number {
  let place = parameters - 1
  for (let open = 0; place > 0; place--) {
    if (words[place] === '>') open++
    else if (words[place] === '<') open--
    else if (open === 0) break
  }
  return place
}

/** The first text of a list that can name a function; an empty one when none can. Called by {@link meaningOf} and {@link methodNameIn}. @example nameIn(['*', 'load']) // => 'load' */
const nameIn = (words: readonly string[]): string =>
  words.find((word) => /^[\w$\u0080-\uffff]+$/.test(word)) ?? ''

/** Whether statements stand in what a brace opens. Called by {@link methodNameIn} and {@link meaningWithoutHead}. @example isBody('members') // => false */
const isBody = (meaning: BraceMeaning): boolean =>
  meaning === 'block' || typeof meaning === 'object'

/**
 * Finds the name of a method, a function that needs no word to declare it.
 * Among the members of an object any word can name one: `match(path) { … }`. In a body such a head is a statement of the language (`using (file) { … }`), except where a type stands before the name, in shell code and in a language of {@link CLOSURE_PATH}.
 * Called by {@link meaningOf}.
 * @returns The name, an empty text for a method without one, and `undefined` for a head that declares none.
 * @example methodNameIn(['async', 'load', '('], 'src/a.ts', 'members') // => 'load'
 */
function methodNameIn(
  words: readonly string[],
  path: string,
  around: BraceMeaning,
): string | undefined {
  const parameters = parametersIn(words)
  if (parameters === -1) return undefined
  const place = namePlaceIn(words, parameters)
  const canDeclare =
    !isBody(around) ||
    place > 0 ||
    SHELL_PATH.test(path) ||
    CLOSURE_PATH.test(path)
  // What stands behind the name is a type.
  const named = words.slice(0, around === 'members' ? place : place + 1)
  const isStatement = named.some((word) =>
    [CONTROL_WORDS, TYPE_WORDS, VALUE_WORDS].some((list) => list.has(word)),
  )
  return canDeclare && !isStatement ? nameIn([words[place]!]) : undefined
}

/** Finds the name of the function a head declares, with a word or as a method. Called by {@link meaningOf}. @returns As {@link methodNameIn}. @example declaredNameIn(['function', '*', 'load', '('], 'src/a.ts', 'block') // => 'load' */
function declaredNameIn(
  words: readonly string[],
  path: string,
  around: BraceMeaning,
): string | undefined {
  const keyword = words.findIndex((word) => FUNCTION_WORDS.has(word))
  return keyword === -1
    ? methodNameIn(words, path, around)
    : nameIn(words.slice(keyword + 1))
}

/** Whether a sign gives or separates a value, so a brace behind it holds one. Called by {@link functionOfHead} and {@link meaningOfStatement}. @example isValueSign(',') // => true */
const isValueSign = (word: string): boolean =>
  word === '=>' ||
  (/^[^\w\s$()[\]{}"'`\u0080-\uffff]$/.test(word) && !TYPE_END_SIGN.test(word))

/** Tells what a brace opens that begins its statement, by the token before it. Called by {@link meaningOf}. @example meaningWithoutHead('}', false, 'members') // => 'block' */
function meaningWithoutHead(
  before: string,
  isShell: boolean,
  around: BraceMeaning,
): BraceMeaning {
  // Shell code ends a statement with its line; behind `)` stands the body of a function.
  if (isShell) return before === ')' ? 'unread' : 'block'
  if (/^[;}]?$/.test(before) || (before === '{' && isBody(around)))
    return 'block'
  const isValue = isValueSign(before) || /^[([{>]$/.test(before)
  return isValue ? 'members' : 'unread'
}

/** Whether a head opens a part of a function by the signs or words it ends with: a group of commands in shell code, a branch of a `switch`, or `unsafe`. Called by {@link meaningOfStatement}. @example endsWithBlock(['case', '1', ':'], 'src/a.ts') // => true */
const endsWithBlock = (words: readonly string[], path: string): boolean =>
  words.at(-1) === 'unsafe' ||
  (/^[|&]$/.test(words.at(-1)!) && SHELL_PATH.test(path)) ||
  (words.at(-1) === ':' && /^(?:case|default)$/.test(words[0]!))

/** Finds the word of a head that says what its braces hold. Called by {@link meaningOfStatement}. @example decidingWordIn(['pub', 'struct', 'Door']) // => 'struct' */
const decidingWordIn = (words: readonly string[]): string | undefined =>
  words.find(
    (word) =>
      TYPE_WORDS.has(word) ||
      // `try load { … }` of Swift hands a closure to a call.
      (CONTROL_WORDS.has(word) &&
        (word !== 'try' || /^(?:try|\()$/.test(words.at(-1)!))),
  )

/** Tells what a brace opens that no function's head stands before. Called by {@link meaningOf}. @example meaningOfStatement(['if', '('], 'src/a.ts') // => 'block' */
function meaningOfStatement(
  words: readonly string[],
  path: string,
): BraceMeaning {
  const last = words.at(-1)!
  if (endsWithBlock(words, path)) return 'block'
  // What stands behind a sign or a comma is a value, but not behind the step of a loop in Go.
  if (isValueSign(last) && !/(?:\+ \+|- -)$/.test(words.join(' ')))
    return 'members'
  const deciding = decidingWordIn(words)
  if (deciding !== undefined)
    return TYPE_WORDS.has(deciding) ? 'members' : 'block'
  // A statement this list does not know, such as `using (file) {`: a method was looked for before.
  if (words.length === 2 && last === '(') return 'block'
  const isValue = VALUE_WORDS.has(last) || TYPE_END_SIGN.test(last)
  return isValue ? 'members' : 'unread'
}

/** Finds the function whose body a brace opens from the tokens before it. Called by {@link meaningOf}. @returns The function, or `undefined` for a brace that opens another thing. */
function functionOfHead(
  { text, tokens, lineStarts }: TokenizedSource,
  {
    words,
    start,
    firstLine,
  }: { words: readonly string[]; start: number; firstLine: number },
  path: string,
  around: BraceMeaning,
): SourceFunction | undefined {
  if (endsWithArrow(words, extname(path).toLowerCase())) {
    const end = tokens.starts[start]!
    const line = text.slice(
      Math.max(lineStarts[firstLine - 1]!, end - DECLARATION_MAX_CHARS),
      end,
    )
    const name = DECLARED_NAME.exec(`${line}${words.join(' ')}`)?.[1]
    return { firstLine, name }
  }
  if (isValueSign(words.at(-1)!)) return undefined
  const name = declaredNameIn(words, path, around)
  return name === undefined ? undefined : { firstLine, name: name || undefined }
}

/** Tells what a brace opens from the tokens before it. Called by {@link functionBodiesOf} for each brace. @param around - What the brace around it opens; `unread` for one that stands in none. */
function meaningOf(
  source: TokenizedSource,
  brace: number,
  path: string,
  around: BraceMeaning,
): BraceMeaning {
  const { text, tokens } = source
  const head = headOf(source, brace, path)
  const words = head.map((index) => tokenTextOf(text, tokens, index))
  const start = head[0] ?? brace
  const firstLine = lineOfToken(source, start)
  if (words.length) {
    if (endsWithCase(words, extname(path).toLowerCase())) return 'block'
    const found = functionOfHead(
      source,
      { words, start, firstLine },
      path,
      around,
    )
    if (found) return found
  }
  let before = brace - 1
  while (tokens.kinds[before] === 'comment') before--
  const meaning = words.length
    ? meaningOfStatement(words, path)
    : meaningWithoutHead(
        tokenTextOf(text, tokens, before),
        SHELL_PATH.test(path),
        around,
      )
  const isClosure =
    CLOSURE_PATH.test(path) &&
    meaning !== 'block' &&
    !words.some((word) => TYPE_WORDS.has(word))
  return isClosure ? { firstLine, name: undefined } : meaning
}

/**
 * Finds what the braces of a source open, so a reader of its lines knows which of them run in one call.
 *
 * Why by tokens: a bracket in a text, a comment or a regular expression is none, and a brace of an `if`, a type or an object opens no function.
 * Called by {@link sourceFlowOf} once for a source. A brace this does not understand is listed as one, so the reader says nothing about what stands in it.
 *
 * @param source - The source with its tokens.
 * @param path - Its path, whose extension names the language.
 * @returns The functions by the token of the brace that opens their body, and the braces that open a part of one or cannot be read.
 * @example
 * functionBodiesOf(sourceOf('export function work() {\n}'), 'src/a.ts').bodies // => Map { 5 => { firstLine: 1, name: 'work' } }
 */
export function functionBodiesOf(
  source: TokenizedSource,
  path: string,
): SourceBraces {
  const { kinds, pairs, parents } = source.tokens
  // What stands in each bracket; a round or square one passes on what the brace around it opens.
  const inside = new Map<number, BraceMeaning>()
  const braces: { index: number; meaning: BraceMeaning }[] = []
  for (const [index, kind] of kinds.entries()) {
    if (kind !== 'open') continue
    const around = inside.get(parents[index]!) ?? 'unread'
    const isBrace =
      pairs[index] !== -1 &&
      tokenTextOf(source.text, source.tokens, index) === '{'
    const meaning = isBrace ? meaningOf(source, index, path, around) : around
    inside.set(index, meaning)
    if (isBrace) braces.push({ index, meaning })
  }
  const listOf = (wanted: BraceMeaning): ReadonlySet<number> =>
    new Set(
      braces.flatMap(({ index, meaning }) =>
        meaning === wanted ? [index] : [],
      ),
    )
  const bodies = new Map(
    braces.flatMap(({ index, meaning }) =>
      typeof meaning === 'object' ? [[index, meaning]] : [],
    ),
  )
  return { bodies, blocks: listOf('block'), unread: listOf('unread') }
}
