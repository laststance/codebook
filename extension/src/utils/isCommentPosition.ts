/** Character offset range `[start, end)` and kind of a comment inside a JavaScript module. */
type CommentSpan = readonly [start: number, end: number, kind: 'line' | 'block']

/** Punctuators and characters after which `/` begins a regular expression literal rather than division. */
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
  '>',
])

/** Keywords after which `/` begins a regular expression literal rather than division. */
const REGEX_PRECEDING_WORDS = new Set([
  'await',
  'case',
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

/** Tells whether `/` at `index` can start a regular expression literal based on the previous non-whitespace token. */
function canStartRegex(text: string, index: number): boolean {
  let back = index - 1
  while (back >= 0 && /\s/.test(text[back]!)) back -= 1
  if (back < 0) return true
  const ch = text[back]!
  if (REGEX_PRECEDING_CHARS.has(ch)) return true
  if (!/[A-Za-z0-9_$]/.test(ch)) return false
  let wordStart = back
  while (wordStart > 0 && /[A-Za-z0-9_$]/.test(text[wordStart - 1]!))
    wordStart -= 1
  return REGEX_PRECEDING_WORDS.has(text.slice(wordStart, back + 1))
}

/** Skips a single-line regex literal starting at `index`; returns the index right after the closing `/` (or line end). */
function skipRegexLiteral(text: string, index: number): number {
  let cursor = index + 1
  let inClass = false
  while (cursor < text.length) {
    const ch = text[cursor]
    if (ch === '\n' || ch === '\r') return cursor
    if (ch === '\\') {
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

/** Skips a quoted string starting at `index` and returns the index right after its closing quote (or line break). */
function skipQuotedString(text: string, index: number): number {
  const quote = text[index]
  let cursor = index + 1
  while (cursor < text.length && text[cursor] !== quote) {
    if (text[cursor] === '\\') cursor += 2
    else if (text[cursor] === '\n' || text[cursor] === '\r') break
    else cursor += 1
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

/** Records a `//` or `/* … *\/` comment starting at `index` and returns the index after it (or `index` when none starts there). */
function readCommentSpan(
  text: string,
  index: number,
  spans: CommentSpan[],
): number {
  const pair = text.slice(index, index + 2)
  if (pair === '//') {
    const nl = text.indexOf('\n', index + 2)
    const end = nl === -1 ? text.length : nl
    spans.push([index, end, 'line'])
    return end
  }
  if (pair === '/*') {
    const close = text.indexOf('*/', index + 2)
    const end = close === -1 ? text.length : close + 2
    spans.push([index, end, 'block'])
    return end
  }
  return index
}

/** Advances past one non-brace token at `cursor` (quoted string, template literal, comment, or regex literal); returns the new cursor or `cursor` when none matched. */
function advanceNonBraceToken(
  text: string,
  cursor: number,
  spans: CommentSpan[],
): number {
  const ch = text[cursor]
  if (ch === "'" || ch === '"') return skipQuotedString(text, cursor)
  if (ch === '`') return skipTemplateLiteral(text, cursor, spans)
  const afterComment = readCommentSpan(text, cursor, spans)
  if (afterComment !== cursor) return afterComment
  if (ch === '/' && canStartRegex(text, cursor))
    return skipRegexLiteral(text, cursor)
  return cursor
}

/** Walks `text` from `start`, collecting comment spans while skipping strings and template text; stops at matching `}` when `insideTemplate` is true. */
function scanComments(
  text: string,
  start: number,
  spans: CommentSpan[],
  insideTemplate: boolean,
): number {
  let depth = 0
  let cursor = start
  while (cursor < text.length) {
    const advanced = advanceNonBraceToken(text, cursor, spans)
    if (advanced !== cursor) {
      cursor = advanced
      continue
    }
    const ch = text[cursor]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      if (insideTemplate && depth === 0) return cursor + 1
      depth -= 1
    }
    cursor += 1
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

/** Binary search telling whether `offset` lies inside any sorted non-overlapping `[start, end)` comment span. */
function isOffsetInsideSpans(
  spans: readonly CommentSpan[],
  offset: number,
): boolean {
  let low = 0
  let high = spans.length - 1
  while (low <= high) {
    const mid = (low + high) >>> 1
    const [start, end] = spans[mid]!
    if (offset < start) high = mid - 1
    else if (offset >= end) low = mid + 1
    else return true
  }
  return false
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
    if (!isOffsetInsideSpans(spans, offset)) return false
    sawCommentChar = true
  }
  return sawCommentChar
}

/**
 * Creates a fast lazy lookup that tells whether `(line, column)` lies inside a `//` or multiline `/* … *\/` comment in `text`, including interior columns and trailing whitespace on comment-only lines that Vite's `hires: 'boundary'` identity maps emit.
 *
 * Why it exists: single-line `isCommentAt(lineText, column)` inspects only `lineText.slice(column)`, so a column inside `// note` (e.g. column 3) or on an interior/closing line of a multiline block comment looked like code. Called by {@link createBundleVerifier}'s `isCodeAt`.
 *
 * @param text - Full generated JavaScript text in page coordinates.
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
    if (lineStart === undefined) return false
    const lineEnd =
      line + 1 < starts.length ? starts[line + 1]! - 1 : text.length
    if (isOffsetInsideSpans(spans, lineStart + column)) return true
    return isCommentOnlyLineAt(text, spans, lineStart, lineEnd, column)
  }
}
