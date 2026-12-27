import type { NonCodeRegion } from './textRegionsOf'

/** What a token of a source is. */
type SourceTokenKind =
  | 'word'
  | 'number'
  /** A text in quotes that holds something, a regular expression, or a sign no name or call needs. */
  | 'opaque'
  | 'empty-text'
  | 'comment'
  | 'open'
  | 'close'
  | 'comma'
  | 'semicolon'
  | 'sign'

/** The tokens of a source in parallel lists, so a file of a megabyte costs no object per token. */
export type SourceTokens = {
  kinds: SourceTokenKind[]
  starts: number[]
  ends: number[]
  /** For a bracket the index of the one it pairs with; `-1` for one that pairs with none, and for every other token. */
  pairs: number[]
  /** The opening bracket each token stands in; `-1` for one that stands in none. */
  parents: number[]
}

/** Gives the text of a token; an empty one for a place the list does not have. Called by {@link maskSecretSourceValues} and its parts. @example tokenTextOf('run()', tokens, 0) // => 'run' */
export function tokenTextOf(
  text: string,
  { starts, ends }: SourceTokens,
  index: number,
): string {
  const start = starts[index]
  return start === undefined ? '' : text.slice(start, ends[index])
}

const TOKEN = /[A-Za-z_$\u0080-\uffff][\w$\u0080-\uffff]*|\d[\w.]*|=>|\S/g
/** Signs that names, members, calls, types and conditions are written with, the backslash of a PHP namespace among them. A division sign is none: it can begin a regular expression or close a tag. */
const PLAIN_SIGNS: ReadonlySet<string> = new Set(['=>', ...'.?!&|+-*<>=@:\\'])
const BRACKET_KINDS: ReadonlyMap<string, SourceTokenKind> = new Map([
  ['(', 'open'],
  ['[', 'open'],
  ['{', 'open'],
  [')', 'close'],
  [']', 'close'],
  ['}', 'close'],
  [',', 'comma'],
  [';', 'semicolon'],
])

/** Tells what a token outside comments and texts is. Called by {@link sourceTokensOf}. @example kindOf('=>') // => 'sign' */
function kindOf(token: string): SourceTokenKind {
  const bracket = BRACKET_KINDS.get(token)
  if (bracket) return bracket
  if (/^\d/.test(token)) return 'number'
  if (/^[A-Za-z_$\u0080-\uffff]/.test(token)) return 'word'
  return PLAIN_SIGNS.has(token) ? 'sign' : 'opaque'
}

/** What stands around the code of a PHP file: it begins behind a closing tag, or ends with an opening one ({@link phpRegionsOf}). */
const INLINE_HTML = /^\?>|<\?(?:php|=)?$/i

/** Tells what a text or a comment is among the tokens. The page around PHP code ends the statement before it, as a semicolon does. Called by {@link sourceTokensOf}. */
function kindOfRegion(
  text: string,
  { start, end, kind }: NonCodeRegion,
): SourceTokenKind {
  if (kind === 'comment') return 'comment'
  if (end - start <= 2) return 'empty-text'
  const edges = text.slice(start, start + 2) + text.slice(end - 5, end)
  return INLINE_HTML.test(edges) ? 'semicolon' : 'opaque'
}

/** The opening bracket of each closing one. */
const OPENER_OF: Readonly<Record<string, string>> = {
  ')': '(',
  ']': '[',
  '}': '{',
}

/** Pairs the brackets of a token list and notes for each token the bracket it stands in. A closing bracket pairs with the last open one of its kind, and the open ones between pair with none; so does a closing one without an opener. Called by {@link sourceTokensOf}. */
function pairBrackets(
  text: string,
  { kinds, starts, pairs, parents }: SourceTokens,
): void {
  const open: number[] = []
  const openCounts = new Map<string, number>()
  const count = (bracket: string, step: number): void => {
    openCounts.set(bracket, (openCounts.get(bracket) ?? 0) + step)
  }
  for (let index = 0; index < kinds.length; index++) {
    parents.push(open.at(-1) ?? -1)
    const bracket = text[starts[index]!]!
    if (kinds[index] === 'open') {
      open.push(index)
      count(bracket, 1)
    }
    const opener = kinds[index] === 'close' ? OPENER_OF[bracket]! : undefined
    // Counted, so a closing bracket that has no opener does not walk through all that are open.
    if (opener === undefined || !openCounts.get(opener)) continue
    let last = open.pop()!
    while (text[starts[last]!] !== opener) {
      count(text[starts[last]!]!, -1)
      last = open.pop()!
    }
    count(opener, -1)
    pairs[last] = index
    pairs[index] = last
  }
}

/**
 * Cuts a source into its tokens, with every comment, text and regular expression as one, and pairs its brackets.
 * Called by {@link maskSecretSourceValues} once for a source that names a secret, so the end of a value is found by its structure and not by what values were met before.
 * @param text - The whole source.
 * @param regions - Its comments, texts and regular expressions, in order ({@link textRegionsOf}).
 * @returns The tokens in order.
 * @example sourceTokensOf("run('a')", regions).kinds // => ['word', 'open', 'opaque', 'close']
 */
export function sourceTokensOf(
  text: string,
  regions: readonly NonCodeRegion[],
): SourceTokens {
  const tokens: SourceTokens = {
    kinds: [],
    starts: [],
    ends: [],
    pairs: [],
    parents: [],
  }
  const push = (kind: SourceTokenKind, start: number, end: number): void => {
    tokens.kinds.push(kind)
    tokens.starts.push(start)
    tokens.ends.push(end)
    tokens.pairs.push(-1)
  }
  const pushCode = (from: number, to: number): void => {
    TOKEN.lastIndex = from
    for (
      let found = TOKEN.exec(text);
      found && found.index < to;
      found = TOKEN.exec(text)
    )
      push(kindOf(found[0]), found.index, found.index + found[0].length)
  }
  let readUpTo = 0
  for (const region of regions) {
    pushCode(readUpTo, region.start)
    push(kindOfRegion(text, region), region.start, region.end)
    readUpTo = region.end
  }
  pushCode(readUpTo, text.length)
  pairBrackets(text, tokens)
  return tokens
}
