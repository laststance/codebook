import type { ZeroBasedColumn, ZeroBasedLine } from '../domainTypes'

/** Character offset range `[start, end)` and kind of a comment inside a JavaScript module. */
type CommentSpan = readonly [start: number, end: number, kind: 'line' | 'block']

/** Parenthesis context tracked for regex disambiguation (`if (...) /re/`, `for (... of /re/)`, `switch (...) {`). */
type ParenKind = 'expr' | 'control' | 'for' | 'switch'

/** Brace context tracked for regex disambiguation (`{ a: 1 } / 2` vs `function f() {} /re/` vs `switch (x) {`). */
type BraceKind = 'block' | 'object' | 'switch'

/** Punctuators after which `/` begins a regular expression literal rather than division. */
const REGEX_PRECEDING_CHARS = new Set([
  '(',
  ',',
  '=',
  ':',
  '[',
  '!',
  '&',
  '|',
  '?',
  '{',
  ';',
  '+',
  '-',
  '*',
  '/',
  '%',
  '~',
  '^',
  '<',
  '>',
])

/** Keywords after which `/` begins a regular expression literal rather than division. */
const REGEX_PRECEDING_WORDS = new Set([
  'await',
  'case',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'in',
  'instanceof',
  'new',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
])

/** Control-statement keywords whose `(...)` header may be followed immediately by a regex literal (`if (ok) /re/`). */
const CONTROL_HEADER_WORDS = new Set(['if', 'while', 'with'])

/** Keywords whose following `{` opens an object literal rather than a statement block. */
const EXPRESSION_BRACE_WORDS = new Set([
  'await',
  'delete',
  'in',
  'instanceof',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
])

/** Punctuators whose following `{` opens an object literal in expression position rather than a statement block (`=>` is tracked separately as a 2-char token so arrow bodies stay blocks). */
const EXPRESSION_BRACE_CHARS = new Set([
  '=',
  '(',
  ',',
  ':',
  '[',
  '?',
  '|',
  '&',
  '!',
  '+',
  '-',
  '*',
  '/',
  '%',
  '~',
  '^',
  '<',
  '>',
])

/** Lexical state maintained across tokens (ignoring whitespace and comments) so `/` disambiguates regex literals from division. */
type LexState = {
  regexAllowed: boolean
  afterDot: boolean
  lastWord: string
  lastPunct: string
  parenKinds: ParenKind[]
  braceKinds: BraceKind[]
  ternaryDepths: number[]
  inSwitchCase: boolean
}

/** UTF-16 code units treated as ECMAScript horizontal, vertical, or Unicode whitespace (including BOM `\uFEFF`). */
const JS_WHITESPACE_CODES: ReadonlySet<number> = new Set([
  9, 10, 11, 12, 13, 32, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004,
  0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f,
  0x205f, 0x3000, 0xfeff,
])

/** Tells whether a UTF-16 code unit is ECMAScript horizontal, vertical, or Unicode whitespace (including BOM `\uFEFF`). */
function isJsWhitespace(code: number): boolean {
  return JS_WHITESPACE_CODES.has(code)
}

/** Tells whether a character code is an ECMAScript identifier character (ASCII letters/digits/`_`/`$` or non-ASCII non-whitespace code units). */
function isIdentifierChar(code: number): boolean {
  if (code >= 128) return !isJsWhitespace(code)
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 36
  )
}

/** Tells whether a character is an ASCII decimal digit (`0`–`9`). */
function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57
}

/** Tells whether a character is a CR or LF line terminator. */
function isLineBreak(ch: string | undefined): boolean {
  return ch === '\n' || ch === '\r'
}

/** Skips a single-line regex literal starting at `index`; returns the index right after the closing `/` (or line break). */
function skipRegexLiteral(text: string, index: number): number {
  let cursor = index + 1
  let inClass = false
  while (cursor < text.length) {
    const ch = text[cursor]
    if (isLineBreak(ch)) return cursor
    if (ch === '\\') {
      if (isLineBreak(text[cursor + 1])) return cursor + 1
      cursor += 2
      continue
    }
    if (ch === '[') inClass = true
    else if (ch === ']') inClass = false
    else if (ch === '/' && !inClass) return cursor + 1
    cursor += 1
  }
  return cursor
}

/** Skips a quoted string starting at `index` (handling `\\\r\n` continuations) and returns the index right after its closing quote (or line break). */
function skipQuotedString(text: string, index: number): number {
  const quote = text[index]
  let cursor = index + 1
  while (cursor < text.length && text[cursor] !== quote) {
    const ch = text[cursor]
    if (ch === '\\') {
      cursor += text[cursor + 1] === '\r' && text[cursor + 2] === '\n' ? 3 : 2
    } else if (ch === '\n' || ch === '\r') {
      break
    } else {
      cursor += 1
    }
  }
  return text[cursor] === quote ? cursor + 1 : cursor
}

/** Skips a template literal starting at `index`, recursively scanning `${…}` code expressions for comments. */
function skipTemplateLiteral(
  text: string,
  index: number,
  spans: CommentSpan[],
): number {
  let cursor = index + 1
  while (cursor < text.length && text[cursor] !== '`') {
    if (text[cursor] === '\\') cursor += 2
    else if (text.startsWith('${', cursor))
      cursor = scanComments(text, cursor + 2, spans, true)
    else cursor += 1
  }
  return cursor < text.length ? cursor + 1 : cursor
}

/** Finds the end of a `//` or `#!` line comment stopping at `\n`, `\r`, or EOF. */
function findLineCommentEnd(text: string, start: number): number {
  let cursor = start
  while (cursor < text.length) {
    const code = text.charCodeAt(cursor)
    if (code === 10 || code === 13) return cursor
    cursor += 1
  }
  return cursor
}

/** Records a `//` or `/* … *\/` comment starting at `index` and returns the index after it (or `index` when none starts there). */
function readCommentSpan(
  text: string,
  index: number,
  spans: CommentSpan[],
): number {
  if (text.charCodeAt(index) !== 47) return index
  const second = text.charCodeAt(index + 1)
  if (second === 47) {
    const end = findLineCommentEnd(text, index + 2)
    spans.push([index, end, 'line'])
    return end
  }
  if (second === 42) {
    const close = text.indexOf('*/', index + 2)
    const end = close === -1 ? text.length : close + 2
    spans.push([index, end, 'block'])
    return end
  }
  return index
}

/** Marks that a value-producing literal or identifier ended, so `/` starts division rather than a regex literal. */
function markValueToken(state: LexState, word = ''): void {
  state.regexAllowed = false
  state.afterDot = false
  state.lastWord = word
  state.lastPunct = ''
}

/** Tells whether a non-member identifier `word` permits a regex literal right after it (including contextual `of` in `for (... of /re/)`). */
function allowsRegexAfterWord(word: string, state: LexState): boolean {
  if (REGEX_PRECEDING_WORDS.has(word)) return true
  return (
    word === 'of' &&
    state.parenKinds.at(-1) === 'for' &&
    state.lastPunct !== '='
  )
}

/** Consumes one identifier or keyword at `cursor` and updates `state` for subsequent `/` disambiguation (handling member suppression, `for await`, and contextual `of`). */
function consumeIdentifier(
  text: string,
  cursor: number,
  state: LexState,
): number {
  let end = cursor + 1
  while (end < text.length && isIdentifierChar(text.charCodeAt(end))) end += 1
  const word = text.slice(cursor, end)
  const wasMember = state.afterDot
  state.afterDot = false
  if (wasMember) {
    // Suppress `lastWord` on member properties (`.with()`, `#return`) so subsequent `(` is never mistaken for a control header.
    state.regexAllowed = false
    state.lastWord = ''
    state.lastPunct = ''
    return end
  }
  // Evaluate contextual `of` against the preceding punctuator before clearing `state.lastPunct`.
  state.regexAllowed = allowsRegexAfterWord(word, state)
  state.lastWord = word === 'await' && state.lastWord === 'for' ? 'for' : word
  state.lastPunct = ''
  if (word === 'case' || word === 'default') state.inSwitchCase = true
  return end
}

/** Classifies a `(` token from the immediately preceding non-member keyword. */
function classifyOpenParen(lastWord: string): ParenKind {
  if (lastWord === 'for') return 'for'
  if (lastWord === 'switch') return 'switch'
  return CONTROL_HEADER_WORDS.has(lastWord) ? 'control' : 'expr'
}

/** Updates `state` for `(` or `)` so control headers (`if (ok) /re/`, `for (...) /re/`) permit a regex while grouped expressions divide. */
function updateParenState(ch: string, state: LexState): void {
  if (ch === '(') {
    state.parenKinds.push(classifyOpenParen(state.lastWord))
    state.ternaryDepths.push(0)
    state.regexAllowed = true
    state.lastWord = ''
  } else {
    const kind = state.parenKinds.pop() ?? 'expr'
    if (state.ternaryDepths.length > 1) state.ternaryDepths.pop()
    state.regexAllowed = kind === 'control' || kind === 'for'
    state.lastWord = kind === 'switch' ? 'switch' : ''
  }
  state.afterDot = false
  state.lastPunct = ch
}

/** Updates `state` for `{` or `}` so statement and `switch` blocks permit a regex after `}` while object literals divide. */
function updateBraceState(ch: string, state: LexState): void {
  if (ch === '{') {
    const kind: BraceKind =
      state.lastWord === 'switch'
        ? 'switch'
        : EXPRESSION_BRACE_CHARS.has(state.lastPunct) ||
            EXPRESSION_BRACE_WORDS.has(state.lastWord)
          ? 'object'
          : 'block'
    state.braceKinds.push(kind)
    state.ternaryDepths.push(0)
    state.regexAllowed = true
  } else {
    const kind = state.braceKinds.pop() ?? 'block'
    if (state.ternaryDepths.length > 1) state.ternaryDepths.pop()
    state.regexAllowed = kind !== 'object'
    if (kind === 'switch') state.inSwitchCase = false
  }
  state.afterDot = false
  state.lastWord = ''
  state.lastPunct = ch
}

/** Handles `?` (`??` nullish coalescing, `?.` optional chaining, and ternary `?`) so only real ternaries claim a later `:`. */
function advanceQuestionPunctuator(
  text: string,
  cursor: number,
  state: LexState,
): number {
  const next = text[cursor + 1]
  if (next === '?') {
    state.regexAllowed = true
    state.afterDot = false
    state.lastWord = ''
    state.lastPunct = '?'
    return cursor + 2
  }
  if (next === '.' && !isAsciiDigit(text.charCodeAt(cursor + 2))) {
    state.regexAllowed = false
    state.afterDot = true
    state.lastWord = ''
    state.lastPunct = '.'
    return cursor + 2
  }
  state.ternaryDepths[state.ternaryDepths.length - 1] =
    (state.ternaryDepths.at(-1) ?? 0) + 1
  state.regexAllowed = true
  state.afterDot = false
  state.lastWord = ''
  state.lastPunct = '?'
  return cursor + 1
}

/** Handles `:` by distinguishing ternary / object-property colons (expression position) from statement labels and `switch` `case`/`default` colons (block position). */
function advanceColonPunctuator(state: LexState): void {
  const depthIndex = state.ternaryDepths.length - 1
  const ternaryDepth = state.ternaryDepths[depthIndex] ?? 0
  if (ternaryDepth > 0) {
    state.ternaryDepths[depthIndex] = ternaryDepth - 1
    state.lastPunct = ':'
  } else if (state.braceKinds.at(-1) === 'object' && !state.inSwitchCase) {
    state.lastPunct = ':'
  } else {
    // Statement label (`outer: {`) or `switch` case (`case 1: {`): a following `{` opens a statement block, not an object literal.
    state.inSwitchCase = false
    state.lastPunct = ';'
  }
  state.regexAllowed = true
  state.afterDot = false
  state.lastWord = ''
}

/** Handles multi-character punctuators (`++`, `--`, `=>`) when present at `cursor`; returns `cursor` if none matches. */
function advanceCompoundPunctuator(
  text: string,
  cursor: number,
  state: LexState,
): number {
  const ch = text[cursor]!
  const next = text[cursor + 1]
  if ((ch === '+' || ch === '-') && next === ch) {
    // Postfix `++`/`--` follows a value (`regexAllowed === false`) and keeps division; prefix keeps `regexAllowed === true`.
    state.afterDot = false
    state.lastWord = ''
    state.lastPunct = ch + ch
    return cursor + 2
  }
  if (ch === '=' && next === '>') {
    // Arrow function `=>` opens a statement block when followed by `{` (`lastPunct = '=>'`, outside `EXPRESSION_BRACE_CHARS`).
    state.regexAllowed = true
    state.afterDot = false
    state.lastWord = ''
    state.lastPunct = '=>'
    return cursor + 2
  }
  return cursor
}

/** Handles single-character stateful punctuators (`.`, `#`, `?`, `:`, `(`, `)`); returns `cursor` when `ch` is a plain punctuator. */
function advanceSpecialPunctuator(
  text: string,
  cursor: number,
  ch: string,
  state: LexState,
): number {
  if (ch === '.' || ch === '#') {
    state.regexAllowed = false
    state.afterDot = true
    state.lastWord = ''
    state.lastPunct = ch
    return cursor + 1
  }
  if (ch === '?') return advanceQuestionPunctuator(text, cursor, state)
  if (ch === ':') {
    advanceColonPunctuator(state)
    return cursor + 1
  }
  if (ch === '(' || ch === ')') {
    updateParenState(ch, state)
    return cursor + 1
  }
  return cursor
}

/** Updates `state` for non-brace punctuators, preserving member access (`.` / `#`), ternary/label `:`, and C-style `for (;;)` semicolons. */
function advancePunctuator(
  text: string,
  cursor: number,
  state: LexState,
): number {
  const compound = advanceCompoundPunctuator(text, cursor, state)
  if (compound !== cursor) return compound
  const ch = text[cursor]!
  const special = advanceSpecialPunctuator(text, cursor, ch, state)
  if (special !== cursor) return special
  // Once `;` appears inside `for (...)`, it is a classic 3-clause loop where `of` is a normal identifier.
  if (ch === ';' && state.parenKinds.at(-1) === 'for')
    state.parenKinds[state.parenKinds.length - 1] = 'control'
  state.regexAllowed = REGEX_PRECEDING_CHARS.has(ch)
  state.afterDot = false
  state.lastWord = ''
  state.lastPunct = ch
  return cursor + 1
}

/** Advances past one string, template, comment, or regex literal at `cursor`; returns `cursor` when none matched. */
function advanceLiteralOrComment(
  text: string,
  cursor: number,
  spans: CommentSpan[],
  state: LexState,
): number {
  const ch = text[cursor]
  if (ch === "'" || ch === '"') {
    markValueToken(state)
    return skipQuotedString(text, cursor)
  }
  if (ch === '`') {
    markValueToken(state)
    return skipTemplateLiteral(text, cursor, spans)
  }
  const afterComment = readCommentSpan(text, cursor, spans)
  if (afterComment !== cursor) return afterComment
  if (ch === '/' && state.regexAllowed) {
    markValueToken(state)
    return skipRegexLiteral(text, cursor)
  }
  return cursor
}

/** Advances past one non-brace token at `cursor` (whitespace, literal, comment, regex, identifier, or punctuator). */
function stepNonBraceToken(
  text: string,
  cursor: number,
  spans: CommentSpan[],
  state: LexState,
): number {
  const code = text.charCodeAt(cursor)
  if (isJsWhitespace(code)) return cursor + 1
  const advanced = advanceLiteralOrComment(text, cursor, spans, state)
  if (advanced !== cursor) return advanced
  if (isIdentifierChar(code)) return consumeIdentifier(text, cursor, state)
  return advancePunctuator(text, cursor, state)
}

/** Walks `text` from `start`, collecting comment spans while skipping hashbangs, strings, templates, and regex literals; stops at matching `}` when `insideTemplate` is true. */
function scanComments(
  text: string,
  start: number,
  spans: CommentSpan[],
  insideTemplate: boolean,
): number {
  let depth = 0
  let cursor = start
  if (!insideTemplate && start === 0 && text.startsWith('#!')) {
    const end = findLineCommentEnd(text, 2)
    spans.push([0, end, 'line'])
    cursor = end
  }
  const state: LexState = {
    regexAllowed: true,
    afterDot: false,
    lastWord: '',
    lastPunct: '',
    parenKinds: [],
    braceKinds: [],
    ternaryDepths: [0],
    inSwitchCase: false,
  }
  while (cursor < text.length) {
    const ch = text[cursor]!
    if (ch === '{') {
      depth += 1
      updateBraceState('{', state)
      cursor += 1
      continue
    }
    if (ch === '}') {
      if (insideTemplate && depth === 0) return cursor + 1
      depth -= 1
      updateBraceState('}', state)
      cursor += 1
      continue
    }
    cursor = stepNonBraceToken(text, cursor, spans, state)
  }
  return cursor
}

/** Builds zero-based line start offsets matching `text.split(/\r\n|\r|\n/)`. */
function lineStartOffsets(text: string): number[] {
  const starts = [0]
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code === 13) {
      if (text.charCodeAt(index + 1) === 10) index += 1
      starts.push(index + 1)
    } else if (code === 10) {
      starts.push(index + 1)
    }
  }
  return starts
}

/** Finds the comment span containing `offset` via binary search, or `undefined` when none covers `offset`. */
function findSpanAtOffset(
  spans: readonly CommentSpan[],
  offset: number,
): CommentSpan | undefined {
  let low = 0
  let high = spans.length - 1
  while (low <= high) {
    const mid = (low + high) >>> 1
    const span = spans[mid]!
    if (offset < span[0]) high = mid - 1
    else if (offset >= span[1]) low = mid + 1
    else return span
  }
  return undefined
}

/** Checks whether every non-whitespace character in `[start, end)` lies inside a comment span, reporting whether at least one comment character was seen. */
function scanLineCommentContent(
  text: string,
  spans: readonly CommentSpan[],
  start: number,
  end: number,
): { onlyComments: boolean; sawComment: boolean } {
  let sawComment = false
  for (let offset = start; offset < end; offset += 1) {
    if (isJsWhitespace(text.charCodeAt(offset))) continue
    const found = findSpanAtOffset(spans, offset)
    if (found === undefined) return { onlyComments: false, sawComment }
    sawComment = true
    offset = Math.min(found[1], end) - 1
  }
  return { onlyComments: true, sawComment }
}

/** Tells whether `column` sits in trailing whitespace on a line whose every non-whitespace character belongs to a comment (for example after `*\/` closing a multiline block comment). */
function isCommentOnlyLineAt(
  text: string,
  spans: readonly CommentSpan[],
  lineStart: number,
  lineEnd: number,
  column: ZeroBasedColumn,
): boolean {
  if (text.slice(lineStart + column, lineEnd).trim() !== '') return false
  const scan = scanLineCommentContent(text, spans, lineStart, lineEnd)
  return scan.onlyComments && scan.sawComment
}

/** Tells whether a comment span covering `offset` excludes `(line, column)` as non-code, keeping leading single-line annotation comments followed by code on the same line (such as `/* @__PURE__ *\/ fn()`) mapped at their opening column. */
function isBlockingCommentSpan(
  text: string,
  spans: readonly CommentSpan[],
  span: CommentSpan,
  offset: number,
  lineEnd: number,
): boolean {
  if (span[2] === 'line' || offset > span[0] || span[1] >= lineEnd) return true
  // Opening column of a single-line `/* … */` comment: exclude when only whitespace and further comments follow on the line (code like `/* @__PURE__ */ fn()` stays executable at col 0).
  return scanLineCommentContent(text, spans, span[1], lineEnd).onlyComments
}

/** Computes the exclusive end offset of `line`, excluding any `\r` or `\n` line terminator (so CRLF matches LF column bounds). */
function lineContentEnd(
  text: string,
  starts: readonly number[],
  line: ZeroBasedLine,
  lineStart: number,
): number {
  let end = line + 1 < starts.length ? starts[line + 1]! - 1 : text.length
  if (
    end > lineStart &&
    text.charCodeAt(end) === 10 &&
    text.charCodeAt(end - 1) === 13
  )
    end -= 1
  return end
}

/**
 * Creates a fast lazy lookup that tells whether `(line, column)` lies inside a `//`, `#!`, or multiline `/* … *\/` comment in `text`, including interior columns and trailing whitespace on comment-only lines that Vite's `hires: 'boundary'` identity maps emit.
 *
 * Why it exists: single-line `isCommentAt(lineText, column)` inspects only `lineText.slice(column)`, so a column inside `// note` (e.g. column 3) or on an interior/closing line of a multiline block comment looked like code. Called by {@link createBundleVerifier}'s `isCodeAt`.
 *
 * @param text - Full generated JavaScript text in page coordinates.
 * @param options - When `blockComments` is `false`, only `//` / `#!` line comments are checked (preserving legacy block-comment fixtures on non-Vite adapters).
 * @returns Predicate taking zero-based `(line, column)` and returning `true` when that offset lies inside a comment or trailing whitespace of a comment-only line.
 * @example
 * const inComment = createCommentPositionChecker('// note\nconst x = 1')
 * inComment(0, 3) // => true
 * inComment(1, 0) // => false
 */
export function createCommentPositionChecker(
  text: string,
  options: { blockComments?: boolean } = {},
): (line: ZeroBasedLine, column: ZeroBasedColumn) => boolean {
  const includeBlockComments = options.blockComments !== false
  let prepared:
    { starts: readonly number[]; spans: readonly CommentSpan[] } | undefined
  const ensurePrepared = () => {
    if (prepared) return prepared
    const allSpans: CommentSpan[] = []
    scanComments(text, 0, allSpans, false)
    const spans = includeBlockComments
      ? allSpans
      : allSpans.filter((span) => span[2] === 'line')
    prepared = { starts: lineStartOffsets(text), spans }
    return prepared
  }
  return (line: ZeroBasedLine, column: ZeroBasedColumn): boolean => {
    const { starts, spans } = ensurePrepared()
    const lineStart = starts[line]
    if (lineStart === undefined || column < 0) return false
    const lineEnd = lineContentEnd(text, starts, line, lineStart)
    const offset = lineStart + column
    if (offset > lineEnd) return false
    const span = findSpanAtOffset(spans, offset)
    if (span !== undefined)
      return isBlockingCommentSpan(text, spans, span, offset, lineEnd)
    return isCommentOnlyLineAt(text, spans, lineStart, lineEnd, column)
  }
}
