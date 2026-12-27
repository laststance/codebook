import type { OneBasedLine } from '../domainTypes'

import {
  FUNCTION_WORDS,
  functionBodiesOf,
  headOf,
  lineOfToken,
  tokenBefore,
  type DeclaredFunction,
  type TokenizedSource,
} from './functionBodiesOf'
import { isScriptPath } from './parsedScriptOf'
import { scriptLevelsOf } from './scriptLevelsOf'
import { tokenFrom } from './sourcePlaces'
import { tokenTextOf } from './sourceTokens'
import { tokenizedSourceOf } from './tokenizedSourceOf'

/** With how much detail a line is first shown: 1 with the names alone, 2 with the calls that matter, 3 with everything. */
type DetailLevel = 1 | 2 | 3
/** The lines of a source by the detail they belong to. */
export type SourceLevels = {
  /** Whether the source could be read at all; a script with a mistake in its syntax cannot. */
  isRead: boolean
  /** The level of each line, the first line at 0. */
  levels: readonly DetailLevel[]
  /** The lines on which a function, a type or an exported value with a name begins, from top to bottom. */
  names: readonly number[]
}
/** The lines from the first word of a statement to the brace it opens. */
type Head = { first: number; last: number }
/** What a language tells of its structure: the tokens of what has a name, each with its head, and the heads around a token. */
type SourceStructure = {
  named: ReadonlyMap<number, Head>
  headsAround: (token: number) => Head[]
  /** The tokens that name a function where it is declared, which are no calls. */
  declared: ReadonlySet<number>
  /** The names of the source's own functions. */
  ownNames: ReadonlySet<string>
  /** The braces of types whose members only say what can be called. */
  typeBraces: ReadonlySet<number>
}

/** Languages whose blocks are told by indentation. */
const INDENTED_PATH = /\.(?:py|rb)$/i
/** Languages in which a command is called without brackets. */
const SHELL_PATH = /(?:\.sh|(?:^|\/)[^./]+)$/i
/** The first line of what has a name in a language that is read by indentation. */
const INDENTED_NAME =
  /^\s*(?:async\s+)?(?:def|class|module)\s+(?:self\.)?([\w?!]+)/
/** The head of a type with a name: `export class Door`, `type Row =`, `impl Door`; `chan struct` of Go names none. */
const NAMED_TYPE =
  /(?:^|\s)(?:type|class|struct|enum|interface|trait|impl|extension|protocol|mod|namespace|union) [\w$<]/
/** Languages in which a call can be followed by a function in braces, so only a word says that a head declares one. */
const CLOSURE_PATH = /\.(?:swift|kts?|scala)$/i
/** The head of a function or of a value with a body in such a language. */
const NAMED_BESIDE_CLOSURES =
  /(?:^|\s)(?:(?:func|fun|def|init|deinit|subscript)\b|(?:var|val|let) \w+ :)/
/** A line that declares something whose brace stands some lines further down, and the name of a function in it: a class of PHP, a function of Rust with `where`. */
const DECLARED_ABOVE =
  /^\s*(?:(?:pub|public|private|protected|internal|final|abstract|static|open|unsafe|async|const|extern|sealed|partial|export|default)\b(?:\([^)]*\))?\s+|"[^"]*"\s+)*(?:(?:fn|func|function|fun)\s+([\w$]+)|(?:class|interface|trait|struct|enum|impl|extension|protocol|namespace|union)\b)/
/** The same for a function of a language that declares one by its type alone: `static int count(int n)`. */
const DECLARED_BY_TYPE =
  /^\s*(?!return\b|else\b|new\b)[\w:<>,*&[\]~]+(?:\s+[\w:<>,*&[\]~]+)*\s+[*&]?([\w:~]+)\s*\([^;{}]*\)[\w\s]*$/
const BY_TYPE_PATH = /\.(?:c|h|cc|cpp|cxx|hpp|cs|java|m|mm|dart)$/i
/** The start of a line that ends a declaration begun above it: the brace alone, or what a function gives back before it. */
const GOES_ON_ABOVE = /^\s*(?:\{|->|(?:where|throws|rethrows|async)\b)/
/** The end of a line no declaration goes on behind. */
const ENDS_STATEMENT = /^\s*$|[;{}]\s*$/
/** The most lines a declaration can stand above its brace. */
const HEAD_MAX_LINES = 40
/** The words a statement begins with that takes names from other files. */
const IMPORT_WORD = /^(?:import|from|use|using|require)$/
/** The last part of a path in quotes, by which Go names a package. */
const PACKAGE_NAME = /([\w-]+)["`]$/
/** The words that end a function or hand its result on. */
const EXIT_WORD = /^(?:return|throw|raise)$/
/** Words with brackets behind them that call nothing of this project: those of a statement, and what a language brings along. */
const NO_CALL: ReadonlySet<string> = new Set(
  'pub if elif else for foreach while do switch match catch except finally with when guard unless until function func fn def return throw raise typeof await yield new delete void in of and or not is as case assert super self this len str int float bool list dict set tuple range print isinstance enumerate zip sorted append make cap copy panic parseInt parseFloat isNaN require import'.split(
    ' ',
  ),
)
/** The brackets of a call behind the name, with the types it is given. */
const CALL_BRACKETS = /\s*(?:(?:::)?<[^;()]{0,200}?>)?\(/y

const wordOf = ({ text, tokens }: TokenizedSource, index: number): string =>
  tokenTextOf(text, tokens, index)

/**
 * Reads the statement that stands before a token: its words as one text, a pair of brackets as its opening one, and its lines.
 * Called by {@link braceOf}.
 * @example statementBefore(source, braceOf('add: (a) => {'), 'src/a.ts') // => { text: 'add : ( =>', lines: { first: 3, last: 3 } }
 */
function statementBefore(
  source: TokenizedSource,
  token: number,
  path: string,
): { text: string; lines: Head } {
  const last = lineOfToken(source, token)
  const head = headOf(source, token, path)
  const first = head[0] === undefined ? last : lineOfToken(source, head[0])
  return {
    text: head.map((index) => wordOf(source, index)).join(' '),
    lines: { first, last },
  }
}

/** Whether a function has a name a reader knows it by. Called by {@link braceOf}. */
const isNamedFunction = (
  { nameToken }: DeclaredFunction,
  head: string,
  path: string,
): boolean =>
  CLOSURE_PATH.test(path)
    ? NAMED_BESIDE_CLOSURES.test(head)
    : nameToken !== undefined

/** What a brace opens for the levels of detail. */
type LeveledBrace = {
  lines: Head
  /** Whether a reader knows it by its name. */
  isNamed: boolean
  /** The name others call it by. */
  ownName: string | undefined
  /** Whether its members only say what can be called, as those of an interface. */
  isType: boolean
}

/** The text of a line, counted from 1. Called by {@link declaredAbove}. */
const lineTextOf = (
  { text, lineStarts }: TokenizedSource,
  line: OneBasedLine,
): string =>
  text.slice(lineStarts[line - 1], (lineStarts[line] ?? text.length + 1) - 1)
/** Finds the declaration of a brace some lines above it, where its line only ends one. Called by {@link braceOf}. @returns `undefined` for every other brace, and where no declaration leads to it. */
function declaredAbove(
  source: TokenizedSource,
  brace: number,
  path: string,
): LeveledBrace | undefined {
  const last = lineOfToken(source, brace)
  if (!GOES_ON_ABOVE.test(lineTextOf(source, last))) return undefined
  for (let line = last - 1; line > last - HEAD_MAX_LINES; line--) {
    const text = lineTextOf(source, line)
    if (line < 1 || ENDS_STATEMENT.test(text)) return undefined
    const byType = BY_TYPE_PATH.test(path)
      ? DECLARED_BY_TYPE.exec(text)
      : undefined
    const found = DECLARED_ABOVE.exec(text) ?? byType
    if (!found) continue
    const isType = found[1] === undefined && !/\bclass\b/.test(text)
    return {
      lines: { first: line, last },
      isNamed: true,
      ownName: found[1],
      isType,
    }
  }
  return undefined
}
/** Reads what a brace opens from the statement before it. Called by {@link bracedStructureOf} for each brace. */
function braceOf(
  source: TokenizedSource,
  brace: number,
  body: DeclaredFunction | undefined,
  path: string,
): LeveledBrace {
  const { text: head, lines } = statementBefore(source, brace, path)
  const isNamed = body
    ? isNamedFunction(body, head, path)
    : NAMED_TYPE.test(head)
  const above = isNamed ? undefined : declaredAbove(source, brace, path)
  if (above) return above
  if (!body)
    return {
      lines,
      isNamed,
      ownName: undefined,
      isType: isNamed && !/\bclass\b/.test(head),
    }
  return {
    lines: { ...lines, first: body.firstLine },
    isNamed,
    ownName: isNamed ? body.name : undefined,
    isType: false,
  }
}

/**
 * Reads the structure of a source from its braces.
 * Called by {@link sourceLevelsOf} for every language but those read by indentation.
 * @example bracedStructureOf(source, 'src/a.ts').ownNames // => Set { 'load' }
 */
function bracedStructureOf(
  source: TokenizedSource,
  path: string,
): SourceStructure {
  const { kinds, parents } = source.tokens
  const { bodies } = functionBodiesOf(source, path)
  const braces = new Map<number, LeveledBrace>()
  for (const [index, kind] of kinds.entries()) {
    if (kind !== 'open' || wordOf(source, index) !== '{') continue
    braces.set(index, braceOf(source, index, bodies.get(index), path))
  }
  const namedBraces = Array.from(braces).filter(([, { isNamed }]) => isNamed)
  return {
    named: new Map(namedBraces.map(([token, { lines }]) => [token, lines])),
    ownNames: new Set(namedBraces.flatMap(([, { ownName }]) => ownName ?? [])),
    typeBraces: new Set(
      namedBraces.flatMap(([token, { isType }]) => (isType ? [token] : [])),
    ),
    declared: new Set(
      Array.from(bodies.values(), ({ nameToken }) => nameToken ?? -1),
    ),
    headsAround: (token) => {
      const around: Head[] = []
      let holder = parents[token]!
      while (holder !== -1) {
        around.push(...(braces.has(holder) ? [braces.get(holder)!.lines] : []))
        holder = parents[holder]!
      }
      return around
    },
  }
}

/** Whether a line begins with code: one inside a text or a comment of several lines does not. Called by {@link indentedStructureOf} and {@link linesAbove}. */
function beginsWithCode(
  { tokens, lineStarts }: TokenizedSource,
  line: string,
  index: number,
): boolean {
  const start = lineStarts[index]! + line.search(/\S|$/)
  const token = tokenFrom(tokens.starts, start)
  return tokens.starts[token] === start && tokens.kinds[token] !== 'comment'
}
/** For each line the one it stands under: the nearest before it that is indented less, or 0; a line without code stands under none. Called by {@link indentedStructureOf}. @example linesAbove(source, ['if a:', '  b()']) // => [0, 1] */
function linesAbove(
  source: TokenizedSource,
  lines: readonly string[],
): number[] {
  // The first entry is indented less than every line, so the walk below always ends.
  const open = [{ line: 0, indent: -1 }]
  const above: number[] = []
  for (const [index, line] of lines.entries()) {
    const indent = line.search(/\S/)
    if (indent !== -1 && beginsWithCode(source, line, index)) {
      while (open.at(-1)!.indent >= indent) open.pop()
      above.push(open.at(-1)!.line)
      open.push({ line: index + 1, indent })
    } else above.push(0)
  }
  return above
}

/** Reads the structure of a source from its indentation. Called by {@link sourceLevelsOf} for Python and Ruby. @example indentedStructureOf(source, ['def load():', '  pass']).ownNames // => Set { 'load' } */
function indentedStructureOf(
  source: TokenizedSource,
  lines: readonly string[],
): SourceStructure {
  const above = linesAbove(source, lines)
  const named = new Map<number, Head>()
  const declared = new Set<number>()
  const ownNames = new Set<string>()
  for (const [index, text] of lines.entries()) {
    const name = INDENTED_NAME.exec(text)?.[1]
    if (name === undefined || !beginsWithCode(source, text, index)) continue
    const token = tokenFrom(source.tokens.starts, source.lineStarts[index]!)
    named.set(token, { first: index + 1, last: index + 1 })
    ownNames.add(name)
    // The name follows `def`, `async def` or `def self.` on its line.
    for (let place = token; place < token + 5; place++)
      if (wordOf(source, place) === name) declared.add(place)
  }
  return {
    named,
    declared,
    ownNames,
    typeBraces: new Set(),
    headsAround: (token) => {
      const around: Head[] = []
      let line = above[lineOfToken(source, token) - 1]!
      while (line > 0) {
        around.push({ first: line, last: line })
        line = above[line - 1]!
      }
      return around
    },
  }
}

/** The token behind a statement that takes names from other files: it goes on over the lines of its brackets. Called by {@link importedNamesOf}. */
function endOfImport(source: TokenizedSource, start: number): number {
  const { kinds, pairs } = source.tokens
  let last = start
  for (let next = start + 1; kinds[next] !== undefined; next = last + 1) {
    const isOnNextLine = lineOfToken(source, next) > lineOfToken(source, last)
    if (kinds[next] === 'semicolon' || isOnNextLine) break
    last = Math.max(next, pairs[next]!)
  }
  return last + 1
}

/** The name a token of such a statement gives: a word, and in Go the last part of a path. Called by {@link importedNamesOf}. */
const nameGivenBy = (word: string, path: string): string =>
  path.endsWith('.go') ? (PACKAGE_NAME.exec(word)?.[1] ?? word) : word

/** Lists the names a source takes from other files. Called by {@link callReaderOf}. @example importedNamesOf(sourceOf("import { load } from './load'"), 'src/a.ts').has('load') // => true */
function importedNamesOf(
  source: TokenizedSource,
  path: string,
): ReadonlySet<string> {
  const names = new Set<string>()
  const { starts, parents } = source.tokens
  for (const index of starts.keys()) {
    if (parents[index] !== -1 || !IMPORT_WORD.test(wordOf(source, index)))
      continue
    // `const load = require('./load')` names it before the call.
    const line = source.lineStarts[lineOfToken(source, index) - 1]!
    const end = endOfImport(source, index)
    for (let at = tokenFrom(starts, line); at < end; at++) {
      const word = wordOf(source, at)
      if (!IMPORT_WORD.test(word)) names.add(nameGivenBy(word, path))
    }
  }
  return names
}

/** The token a name belongs to: `store` for the `dispatch` of `store.dispatch`, `store?.dispatch` and `store::dispatch`; `undefined` for a name by itself. Called by {@link chainStartOf}. */
function holderBefore(
  source: TokenizedSource,
  index: number,
): number | undefined {
  const sign = tokenBefore(source, index)
  const before = tokenBefore(source, sign)
  const joined = wordOf(source, before) + wordOf(source, sign)
  if (joined === '::' || joined === '?.' || joined === '!.')
    return tokenBefore(source, before)
  return wordOf(source, sign) === '.' ? before : undefined
}

/** The first name of a chain: `store` for `store.api.load(`; an empty text where it begins with no name. Called by {@link callReaderOf}. */
function chainStartOf(source: TokenizedSource, index: number): string {
  let first = index
  for (
    let holder = holderBefore(source, first);
    holder !== undefined;
    holder = holderBefore(source, first)
  )
    first = holder
  return wordOf(source, first)
}

/** Whether the brackets of a call stand behind a token. Called by {@link callReaderOf}. */
function isCalledAt(source: TokenizedSource, index: number): boolean {
  CALL_BRACKETS.lastIndex = source.tokens.ends[index]!
  return CALL_BRACKETS.test(source.text)
}

/** Whether a token is a name by itself that can hold a function, such as a callback: no word of the language, no member of a type, and nothing that is written about a function in Rust (`#[derive(Clone)]`). Called by {@link callReaderOf}. */
function isBareName(
  source: TokenizedSource,
  index: number,
  typeBraces: ReadonlySet<number>,
): boolean {
  const name = wordOf(source, index)
  if (!/^[a-z_$]/.test(name) || NO_CALL.has(name)) return false
  const holder = source.tokens.parents[index]!
  return (
    !typeBraces.has(holder) &&
    wordOf(source, holder - 1) !== '#' &&
    chainStartOf(source, index) === name
  )
}

/** Whether a token is a word that does not name a function where it is declared. Called by {@link callReaderOf}. */
const isUsedName = (
  source: TokenizedSource,
  index: number,
  declared: ReadonlySet<number>,
): boolean =>
  source.tokens.kinds[index] === 'word' &&
  !declared.has(index) &&
  !FUNCTION_WORDS.has(wordOf(source, tokenBefore(source, index)))

/**
 * Makes the question whether a token calls a function that matters: one of the source's own, one it takes from another file, or one that a bare name holds, such as a callback. What a value or the language brings along (`rows.map(`, `String(`) is none.
 * Called by {@link sourceLevelsOf} once for a source.
 */
function callReaderOf(
  source: TokenizedSource,
  path: string,
  { declared, ownNames, typeBraces }: SourceStructure,
): (index: number) => boolean {
  const imported = importedNamesOf(source, path)
  const doesMatter = (index: number): boolean =>
    ownNames.has(wordOf(source, index)) ||
    imported.has(chainStartOf(source, index)) ||
    isBareName(source, index, typeBraces)
  const isShell = SHELL_PATH.test(path)
  return (index) => {
    if (!isUsedName(source, index, declared)) return false
    if (isShell) return ownNames.has(wordOf(source, index))
    return isCalledAt(source, index) && doesMatter(index)
  }
}

/** Whether a token ends a function or throws; `return: 1` names a property. Called by {@link sourceLevelsOf}. */
const isExit = (source: TokenizedSource, index: number): boolean =>
  EXIT_WORD.test(wordOf(source, index)) &&
  wordOf(source, tokenBefore(source, index)) !== '.' &&
  wordOf(source, index + 1) !== ':'

/** Empties the lines Ruby sets aside between `=begin` and `=end`, which the reading of its texts does not know. Called by {@link wordLevelsOf}. @example withoutRubyNotes(['=begin', 'class Old', '=end']) // => ['', '', ''] */
function withoutRubyNotes(lines: readonly string[]): string[] {
  let isNote = false
  return lines.map((line) => {
    isNote ||= line.startsWith('=begin')
    const read = isNote ? '' : line
    // The line that ends them is one of them.
    isNote &&= !line.startsWith('=end')
    return read
  })
}
/** Reads the levels of a source by its words and brackets, or by its indentation. Called by {@link sourceLevelsOf} for every language without a parser here. */
function wordLevelsOf(
  lines: readonly string[],
  path: string,
): Omit<SourceLevels, 'isRead'> {
  const read = /\.rb$/i.test(path) ? withoutRubyNotes(lines) : lines
  const source = tokenizedSourceOf(read, path)
  const structure = INDENTED_PATH.test(path)
    ? indentedStructureOf(source, read)
    : bracedStructureOf(source, path)
  const levels = lines.map((): DetailLevel => 3)
  const show = (level: DetailLevel, first: number, last = first): void => {
    for (let line = first; line <= last; line++)
      if (levels[line - 1]! > level) levels[line - 1] = level
  }
  const names = new Set<number>()
  for (const [token, head] of structure.named) {
    names.add(head.first)
    show(1, head.first)
    show(2, head.first, head.last)
    for (const { first } of structure.headsAround(token)) show(1, first)
  }
  const isCall = callReaderOf(source, path, structure)
  source.tokens.kinds.forEach((_kind, index) => {
    if (!isCall(index) && !isExit(source, index)) return
    show(2, lineOfToken(source, index))
    for (const { first, last } of structure.headsAround(index))
      show(2, first, last)
  })
  return { levels, names: [...names].sort((one, other) => one - other) }
}
/** The level of a line of a script. Called by {@link sourceLevelsOf}. */
function scriptLevelOf(
  line: OneBasedLine,
  {
    named,
    called,
  }: { named: ReadonlySet<number>; called: ReadonlySet<number> },
): DetailLevel {
  if (named.has(line)) return 1
  return called.has(line) ? 2 : 3
}

/**
 * Tells for each line of a source with how much detail it is first shown: with the names alone, with the calls that matter, or with everything.
 *
 * Why: a figure shows the same code at three levels, and the levels come from the structure of the source instead of from an author.
 * How: names are functions, types and what a module exports. Calls that matter go to a function of the source itself, to one it takes from another file or to one a bare name holds; what a function gives back or throws stands beside them. A line that is shown brings the statements it stands in. A parser reads JavaScript and TypeScript; of the other languages the words and brackets are read, and where a brace cannot be read, its lines show only with everything.
 * Called by {@link readFigureSource} when a figure asks for it.
 *
 * @param lines - The source's lines.
 * @param path - Its path, whose extension names the language.
 * @returns The levels, and the lines of the names.
 * @example
 * sourceLevelsOf(['function a() {', '  b()', '  let c = 1', '}', 'function b() {', '}'], 'src/a.ts')
 * // => { isRead: true, levels: [1, 2, 3, 3, 1, 3], names: [1, 5] }
 */
export function sourceLevelsOf(
  lines: readonly string[],
  path: string,
): SourceLevels {
  if (!isScriptPath(path)) return { isRead: true, ...wordLevelsOf(lines, path) }
  const found = scriptLevelsOf(lines, path)
  if (!found)
    return { isRead: false, levels: lines.map((): DetailLevel => 3), names: [] }
  return {
    isRead: true,
    levels: lines.map((_line, index) => scriptLevelOf(index + 1, found)),
    names: [...found.names].sort((one, other) => one - other),
  }
}
