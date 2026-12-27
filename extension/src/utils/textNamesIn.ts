import {
  lineOfToken,
  tokenBefore,
  type TokenizedSource,
} from './functionBodiesOf'
import { tokenTextOf } from './sourceTokens'

/** The names a piece of a source gives a value and those it uses, each as `rows`, or `house.isArmed` where one property is meant. */
export type TextNames = { set: string[]; used: string[] }
/** Tells what stands at a token and beside it. */
type TokenReader = {
  source: TokenizedSource
  path: string
  wordAt: (index: number) => string
  isWord: (index: number) => boolean
}

/** Files of shell code, in which only `$name` reads a name. */
const SHELL_PATH = /(?:\.(?:ba|z|k)?sh|(?:^|\/)[^./]+)$/i
/** Languages in which `->` says what a name belongs to. */
const ARROW_HOLDER_PATH = /\.(?:php|[ch]|cc|cpp|hpp)$/i
/** What a text in quotes puts in, by the language: `$name` and `${…}`, `\(…)`, or `{…}`. */
const NAMES_IN_TEXT: readonly (readonly [RegExp, RegExp])[] = [
  [
    /(?:\.(?:ba|z|k)?sh|(?:^|\/)[^./]+|\.(?:php|kts?|scala))$/i,
    /\$\{?[#!]?(\w+)/g,
  ],
  [/\.swift$/i, /\\\(([^()]*)\)/g],
  [/\.rb$/i, /#\{([^{}]*)\}/g],
  [/\.(?:py|rs|cs)$/i, /\{([^{}:!]*)[^{}]*\}/g],
]
/** Words that bind the name behind them for this piece alone. */
const BINDING_WORD = /^(?:lambda|for|fn|func|def|class|function|catch|as)$/
/** Words whose condition ends with a colon in Python and Go. */
const CONTROL_WORD = /^(?:if|elif|else|for|while|with|case|default|try)$/
/** Words that are no name. */
const NO_NAME =
  /^(?:let|const|var|val|mut|auto|final|static|local|export|readonly|declare|my|our|await|async|if|else|while|return|guard|some|Some|Ok|Err|ref)$/

/** Whether nothing stands between a token and the next one. Called by the readers of a sign. @example isJoined(source, 0) // => true for `a=b` */
const isJoined = ({ tokens }: TokenizedSource, left: number): boolean =>
  tokens.ends[left] === tokens.starts[left + 1]
/** Whether a sign gives a name of a shell its value: `rows=1`, and not `a = 1` or `--format=short`. Called by {@link isGivingSign}. */
function isGivingInShell(
  { source, wordAt }: TokenReader,
  index: number,
): boolean {
  const name = wordAt(index - 1) === '+' ? index - 2 : index - 1
  const before = source.text[source.tokens.starts[name]! - 1] ?? ''
  return isJoined(source, index - 1) && !/[^\s;&|(]/.test(before)
}
/** Whether a token is the sign that gives a value: no comparison, no named argument. Called by {@link textNamesIn}. */
function isGivingSign(reader: TokenReader, index: number): boolean {
  const { source, path, wordAt } = reader
  const isInBrackets = /^[([]/.test(wordAt(source.tokens.parents[index]!))
  if (wordAt(index) !== '=' || isInBrackets) return false
  // `==`, `=>` and `=~`.
  if (isJoined(source, index) && /^[=>~]/.test(wordAt(index + 1))) return false
  if (SHELL_PATH.test(path)) return isGivingInShell(reader, index)
  return !isJoined(source, index - 1) || !/^[=!<>]$/.test(wordAt(index - 1))
}

/** A token left of a giving sign, or brackets with the tokens in them. */
type LeftToken = { index: number; group: number[] }
/** Lists the tokens left of a giving sign on its line, back to an earlier value. Called by {@link targetsOf}. @example leftOf(reader, 5, 0) // => the tokens of `a`, `,` and `b` for `a, b =` */
function leftOf(
  { source, wordAt }: TokenReader,
  sign: number,
  first: number,
): LeftToken[] {
  const { kinds, pairs, parents } = source.tokens
  const isEnd = (at: number): boolean =>
    /^(?:open|semicolon)$/.test(kinds[at]!) ||
    wordAt(at) === '=' ||
    lineOfToken(source, at) < lineOfToken(source, sign)
  const left: LeftToken[] = []
  for (let at = sign - 1; at >= first && !isEnd(at); at--) {
    const opener = pairs[at]!
    if (opener !== -1) {
      // Brackets are passed whole.
      left.unshift({
        index: opener,
        group: Array.from(
          { length: at - opener - 1 },
          (_unused, by) => opener + 1 + by,
        ),
      })
      at = opener
    } else if (parents[at] === parents[sign])
      left.unshift({ index: at, group: [] })
    else break
  }
  return left
}

/** Reads the names one side of a comma gives a value to. Called by {@link targetsOf}. @example targetIn(reader, tokensOf('house.isArmed')) // => ['house.isArmed'] */
function targetIn(
  { wordAt, isWord }: TokenReader,
  part: readonly LeftToken[],
): string[] {
  const last = part.at(-1)
  if (!last) return []
  // `(a, b) =` and `Some(row) =` name what stands in the brackets, `rows[0] =` what stands before them.
  if (last.group.length && wordAt(last.index) !== '[')
    return last.group.filter(isWord).map(wordAt)
  const words = part.filter(({ index }) => isWord(index))
  const signs = part.map(({ index }) => wordAt(index)).join(' ')
  const chain = /(?:^|\s)(\S+)(?: \.| - >) (\S+)(?: |$)/.exec(signs)
  if (chain) return [`${chain[1]!}.${chain[2]!}`]
  const name = words.at(-1)
  return name ? [wordAt(name.index)] : []
}

/** Takes the side of a colon on which the name stands: a type stands behind the name, a condition before it (`if ready: rows = 1`). Called by {@link targetsOf}. */
function besideColon(
  { wordAt }: TokenReader,
  left: readonly LeftToken[],
): readonly LeftToken[] {
  const colon = left.findIndex(({ index }) => wordAt(index) === ':')
  if (colon === -1) return left
  return CONTROL_WORD.test(wordAt(left[0]!.index))
    ? left.slice(colon + 1)
    : left.slice(0, colon)
}
/** Cuts what stands left of a sign at its commas. A comma can also stand in a type (`Map<String, Row> rows`) or behind an earlier value (`int a = 1, b`); then only the last part is a name. Called by {@link targetsOf}. */
function partsOfList(
  { wordAt }: TokenReader,
  named: readonly LeftToken[],
): LeftToken[][] {
  const parts: LeftToken[][] = [[]]
  for (const token of named)
    if (wordAt(token.index) === ',') parts.push([])
    else parts.at(-1)!.push(token)
  const isBehindValue = wordAt((named[0]?.index ?? 0) - 1) === '='
  const hasTypes = named.some(({ index }) => /^[<>]$/.test(wordAt(index)))
  return isBehindValue || hasTypes ? parts.slice(-1) : parts
}
/** Reads what a giving sign gives a value to, and whether the old value counts (`+=`). Called by {@link textNamesIn}. */
function targetsOf(
  reader: TokenReader,
  sign: number,
  first: number,
): { names: string[]; isChange: boolean } {
  const { source, wordAt } = reader
  const before = isJoined(source, sign - 1) ? wordAt(sign - 1) : ''
  const operator = /^[-+*/%|&^?:.]$/.test(before) ? before : ''
  const left = leftOf(reader, operator ? sign - 1 : sign, first)
  return {
    names: partsOfList(reader, besideColon(reader, left))
      .flatMap((part) => targetIn(reader, part))
      .filter((name) => !NO_NAME.test(name)),
    isChange: !/^:?$/.test(operator),
  }
}

/** Whether a word stands behind the sign of what it belongs to: `.name`, `::name`, `->name`. Called by {@link isPartWord}. @example isMemberWord(reader, 2) // => true for `name` in `row.name` */
function isMemberWord(
  { source, path, wordAt }: TokenReader,
  index: number,
): boolean {
  const last = tokenBefore(source, index)
  const signs = wordAt(tokenBefore(source, last)) + wordAt(last)
  // Two dots are a range.
  return (
    (signs.endsWith('.') && signs !== '..') ||
    signs === '::' ||
    (signs === '->' && ARROW_HOLDER_PATH.test(path))
  )
}
/** Whether a word names a member, a label or a named argument, and no value of its own. Called by {@link textNamesIn}. @example isPartWord(reader, 2) // => true for `limit` in `fetch(limit=5)` */
function isPartWord(reader: TokenReader, index: number): boolean {
  const { source, wordAt } = reader
  const isInBrackets = /^[([]/.test(wordAt(source.tokens.parents[index]!))
  const isNamedArgument =
    isInBrackets && wordAt(index + 1) === '=' && wordAt(index + 2) !== '='
  return (
    isNamedArgument || wordAt(index + 1) === ':' || isMemberWord(reader, index)
  )
}
/** Whether a piece binds a word for itself: the parameter of a closure, the name of a loop. Called by {@link textNamesIn}. @example isBoundHere(reader, 4) // => true for the first `row` of `rows.map(|row| row.name)` */
const isBoundHere = (
  { source, path, wordAt }: TokenReader,
  index: number,
): boolean =>
  BINDING_WORD.test(wordAt(tokenBefore(source, index))) ||
  wordAt(index + 1) === 'in' ||
  [wordAt(index - 1), wordAt(index + 1)].includes('|') ||
  (wordAt(index + 1) === '-' &&
    wordAt(index + 2) === '>' &&
    !ARROW_HOLDER_PATH.test(path))

/** Reads the name a word of the code uses, with its property unless that is called. Called by {@link textNamesIn}. @example usedAt(reader, 0) // => 'house.isArmed' */
function usedAt({ path, wordAt, isWord }: TokenReader, index: number): string {
  const name = wordAt(index)
  const isArrow =
    ARROW_HOLDER_PATH.test(path) &&
    wordAt(index + 1) === '-' &&
    wordAt(index + 2) === '>'
  const part = index + (isArrow ? 3 : 2)
  const hasPart = isArrow || wordAt(index + 1) === '.'
  return hasPart && isWord(part) && wordAt(part + 1) !== '('
    ? `${name}.${wordAt(part)}`
    : name
}
/** Lists the names a text in quotes puts in. Called by {@link textNamesIn}. @example namesInText('"$rows found"', 'a.sh') // => ['rows'] */
function namesInText(text: string, path: string): string[] {
  const pattern = NAMES_IN_TEXT.find(([language]) => language.test(path))?.[1]
  // A shell puts nothing into a text between single quotes.
  if (!pattern || (SHELL_PATH.test(path) && text.startsWith("'"))) return []
  return Array.from(text.matchAll(pattern)).flatMap(
    ([, code = '']) => code.match(/[A-Za-z_]\w*/g) ?? [],
  )
}

/**
 * Lists the names that a piece of a source in any language but JavaScript gives a value, and those it uses.
 *
 * Why: these languages have no parser here, so this proves only what words and signs show: two lines that share no name may still hang on each other.
 * Called by {@link textLineOrder}.
 *
 * @param source - The source with its tokens.
 * @param path - Its path, whose extension names the language.
 * @param indexes - The tokens of the piece, without comments.
 * @returns The names; one can stand more than once.
 * @example
 * textNamesIn(sourceOf('total = price * count'), 'a.py', [0, 1, 2, 3, 4])
 * // => { set: ['total'], used: ['price', 'count'] }
 */
export function textNamesIn(
  source: TokenizedSource,
  path: string,
  indexes: readonly number[],
): TextNames {
  const wordAt = (index: number): string =>
    tokenTextOf(source.text, source.tokens, index)
  const isWord = (index: number): boolean =>
    source.tokens.kinds[index] === 'word'
  const reader: TokenReader = { source, path, wordAt, isWord }
  const isShell = SHELL_PATH.test(path)
  const givens = indexes
    .filter((index) => isGivingSign(reader, index))
    .map((sign) => targetsOf(reader, sign, indexes[0] ?? 0))
  const set = givens.flatMap(({ names }) => names)
  const changed = givens.flatMap(({ names, isChange }) =>
    isChange ? names : [],
  )
  const inTexts = indexes
    .filter((index) => /^["'`]/.test(wordAt(index)))
    .flatMap((index) => namesInText(wordAt(index), path))
  if (isShell) {
    const read = indexes.filter(
      (index) => isWord(index) && isReadInShell(wordAt, index),
    )
    return {
      set,
      used: [
        ...changed,
        ...inTexts,
        ...read.map((index) => wordAt(index).replace(/^\$/, '')),
      ],
    }
  }
  const words = indexes.filter(isWord)
  const own = new Set(
    words.filter((index) => isBoundHere(reader, index)).map(wordAt),
  )
  const used = words
    .filter((index) => !isPartWord(reader, index) && !own.has(wordAt(index)))
    .map((index) => usedAt(reader, index))
  // The word that gets a value is not read there.
  for (const name of set) {
    const at = used.indexOf(name)
    if (at !== -1) used.splice(at, 1)
  }
  return { set, used: [...used, ...changed, ...inTexts] }
}
/** Whether a word of shell code reads a name: `$rows`, `${rows}`. Called by {@link textNamesIn}. @example isReadInShell(wordAt, 3) // => true */
const isReadInShell = (
  wordAt: (index: number) => string,
  index: number,
): boolean =>
  /^\$\w/.test(wordAt(index)) ||
  (wordAt(index - 1) === '{' && wordAt(index - 2) === '$')
