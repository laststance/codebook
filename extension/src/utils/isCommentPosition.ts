/** Character offset range `[start, end)` and kind of a comment inside a JavaScript module. */
type CommentSpan = readonly [start: number, end: number, kind: 'line' | 'block']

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
const CONTROL_HEADER_WORDS = new Set(['for', 'if', 'while', 'with'])

/** Keywords whose following `{` opens an object literal rather than a statement block. */
const EXPRESSION_BRACE_WORDS = new Set(['return', 'throw', 'yield'])

/** Punctuators whose following `{` opens an object literal in expression position rather than a statement block. */
const EXPRESSION_BRACE_CHARS = new Set(['=', '(', ',', ':', '[', '?'])

/** Lexical state maintained across tokens (ignoring whitespace and comments) so `/` disambiguates regex literals from division. */
type LexState = {
  regexAllowed: boolean
  afterDot: boolean
  lastWord: string
  lastPunct: string
  parenIsControl: boolean[]
  braceIsExpression: boolean[]
}

/** Tells whether a character code is an ECMAScript ASCII identifier character. */
function isIdentifierChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 36
  )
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

/** Finds the end of a `//` line comment stopping at `\n`, `\r`, or EOF. */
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

/** Consumes one identifier or keyword at `cursor` and updates `state` for subsequent `/` disambiguation. */
function consumeIdentifier(
  text: string,
  cursor: number,
  state: LexState,
): number {
  let end = cursor + 1
  while (end < text.length && isIdentifierChar(text.charCodeAt(end))) end += 1
  const word = text.slice(cursor, end)
  const allowRegex = !state.afterDot && REGEX_PRECEDING_WORDS.has(word)
  state.regexAllowed = allowRegex
  state.afterDot = false
  state.lastWord = word
  state.lastPunct = ''
  return end
}

/** Updates `state` for `(` or `)` so control-statement headers (`if (ok) /re/`) permit a regex while grouped expressions (`(a + b) / 2`) divide. */
function updateParenState(ch: string, state: LexState): void {
  if (ch === '(') {
    state.parenIsControl.push(
      !state.afterDot && CONTROL_HEADER_WORDS.has(state.lastWord),
    )
    state.regexAllowed = true
  } else {
    state.regexAllowed = state.parenIsControl.pop() ?? false
  }
  state.afterDot = false
  state.lastWord = ''
  state.lastPunct = ch
}

/** Updates `state` for `{` or `}` so statement blocks (`function f() {}\n/re/`) permit a regex while object literals divide. */
function updateBraceState(ch: string, state: LexState): void {
  if (ch === '{') {
    const isExpr =
      EXPRESSION_BRACE_CHARS.has(state.lastPunct) ||
      EXPRESSION_BRACE_WORDS.has(state.lastWord)
    state.braceIsExpression.push(isExpr)
    state.regexAllowed = true
  } else {
    const wasExpr = state.braceIsExpression.pop() ?? false
    state.regexAllowed = !wasExpr
  }
  state.afterDot = false
  state.lastWord = ''
  state.lastPunct = ch
}

/** Updates `state` for non-brace punctuators, preserving postfix `++`/`--` as value-ending so `a++ / 2` stays division. */
function advancePunctuator(
  text: string,
  cursor: number,
  state: LexState,
): number {
  const ch = text[cursor]!
  if ((ch === '+' || ch === '-') && text[cursor + 1] === ch) {
    // Postfix `++`/`--` follows a value (`regexAllowed === false`) and keeps division; prefix keeps `regexAllowed === true`.
    state.afterDot = false
    state.lastWord = ''
    state.lastPunct = ch + ch
    return cursor + 2
  }
  if (ch === '.') {
    state.regexAllowed = false
    state.afterDot = true
    state.lastWord = ''
    state.lastPunct = '.'
    return cursor + 1
  }
  if (ch === '(' || ch === ')') {
    updateParenState(ch, state)
    return cursor + 1
  }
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

/** Tells whether a UTF-16 code unit is ASCII horizontal or vertical whitespace skipped between tokens. */
function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13
}

/** Advances past one non-brace token at `cursor` (whitespace, literal, comment, regex, identifier, or punctuator). */
function stepNonBraceToken(
  text: string,
  cursor: number,
  spans: CommentSpan[],
  state: LexState,
): number {
  const code = text.charCodeAt(cursor)
  if (isAsciiWhitespace(code)) return cursor + 1
  const advanced = advanceLiteralOrComment(text, cursor, spans, state)
  if (advanced !== cursor) return advanced
  if (isIdentifierChar(code)) return consumeIdentifier(text, cursor, state)
  return advancePunctuator(text, cursor, state)
}

/** Walks `text` from `start`, collecting comment spans while skipping strings, templates, and regex literals; stops at matching `}` when `insideTemplate` is true. */
function scanComments(
  text: string,
  start: number,
  spans: CommentSpan[],
  insideTemplate: boolean,
): number {
  let depth = 0
  let cursor = start
  const state: LexState = {
    regexAllowed: true,
    afterDot: false,
    lastWord: '',
    lastPunct: '',
    parenIsControl: [],
    braceIsExpression: [],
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

/** Tells whether `column` sits in trailing whitespace on a line whose every non-whitespace character belongs to a comment (for example after `*\/` closing a multiline block comment). */
function isCommentOnlyLineAt(
  text: string,
  spans: readonly CommentSpan[],
  lineStart: number,
  lineEnd: number,
  column: number,
): boolean {
  if (text.slice(lineStart + column, lineEnd).trim() !== '') return false
  let sawCommentChar = false
  for (let offset = lineStart; offset < lineEnd; offset += 1) {
    const ch = text[offset]!
    if (ch === ' ' || ch === '\t' || ch === '\r') continue
    if (findSpanAtOffset(spans, offset) === undefined) return false
    sawCommentChar = true
  }
  return sawCommentChar
}

/** Tells whether a comment span covering `offset` excludes `(line, column)` as non-code, keeping leading single-line annotation comments followed by code on the same line (such as `/* @__PURE__ *\/ fn()`) mapped at their opening column. */
function isBlockingCommentSpan(
  text: string,
  span: CommentSpan,
  offset: number,
  lineEnd: number,
): boolean {
  if (span[2] === 'line' || offset > span[0] || span[1] >= lineEnd) return true
  // Opening column of a single-line `/* … */` comment: only exclude when nothing except whitespace follows on the line (code like `/* @__PURE__ */ fn()` stays executable at col 0).
  return text.slice(span[1], lineEnd).trim() === ''
}

/**
 * Creates a fast lazy lookup that tells whether `(line, column)` lies inside a `//` or multiline `/* … *\/` comment in `text`, including interior columns and trailing whitespace on comment-only lines that Vite's `hires: 'boundary'` identity maps emit.
 *
 * Why it exists: single-line `isCommentAt(lineText, column)` inspects only `lineText.slice(column)`, so a column inside `// note` (e.g. column 3) or on an interior/closing line of a multiline block comment looked like code. Called by {@link createBundleVerifier}'s `isCodeAt`.
 *
 * @param text - Full generated JavaScript text in page coordinates.
 * @param options - When `blockComments` is `false`, only `//` line comments are checked (preserving legacy block-comment fixtures on non-Vite adapters).
 * @returns Predicate taking zero-based `(line, column)` and returning `true` when that offset lies inside a comment or trailing whitespace of a comment-only line.
 * @example
 * const inComment = createCommentPositionChecker('// note\nconst x = 1')
 * inComment(0, 3) // => true
 * inComment(1, 0) // => false
 */
export function createCommentPositionChecker(
  text: string,
  options: { blockComments?: boolean } = {},
): (line: number, column: number) => boolean {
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
  return (line: number, column: number): boolean => {
    const { starts, spans } = ensurePrepared()
    const lineStart = starts[line]
    if (lineStart === undefined || column < 0) return false
    const lineEnd =
      line + 1 < starts.length ? starts[line + 1]! - 1 : text.length
    const offset = lineStart + column
    if (offset > lineEnd) return false
    const span = findSpanAtOffset(spans, offset)
    if (span !== undefined)
      return isBlockingCommentSpan(text, span, offset, lineEnd)
    return isCommentOnlyLineAt(text, spans, lineStart, lineEnd, column)
  }
}
