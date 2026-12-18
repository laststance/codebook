import { extname } from 'node:path'

/** Single-file component source extensions admitted for repository source reading, Wiki freshness, and browser Q&A (kept separate from Next.js Pages server-bundle citations). */
export const COMPONENT_SOURCE_EXTENSIONS = [
  '.svelte',
  '.vue',
  '.astro',
] as const

const COMPONENT_EXTENSION_SET: ReadonlySet<string> = new Set(
  COMPONENT_SOURCE_EXTENSIONS,
)

/** HTML `<script type="…">` values that hold executable JavaScript or TypeScript rather than JSON-LD, import maps, or plain data. */
const EXECUTABLE_SCRIPT_TYPES: ReadonlySet<string> = new Set([
  '',
  'module',
  'text/javascript',
  'application/javascript',
  'text/ecmascript',
  'application/ecmascript',
  'text/typescript',
  'application/typescript',
])

/** HTML raw-text and RCDATA elements whose bodies never contain nested `<script>` or `<template>` markup tags. */
const RAW_TEXT_TAGS: ReadonlySet<string> = new Set([
  'style',
  'textarea',
  'title',
])

/** HTML void elements that never require a matching closing tag inside JSX markup expressions. */
const HTML_VOID_TAGS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

const HTML_TAG_NAME = /[A-Za-z][A-Za-z0-9:_-]*(?:\.[A-Za-z0-9_$-]+)*/y
const HTML_CLOSING_TAG =
  /<\/(?:([A-Za-z][A-Za-z0-9:_-]*(?:\.[A-Za-z0-9_$-]+)*)\s*)?>/y
const SVELTE_CLOSING_BLOCK = /\{\s*\/[A-Za-z_][A-Za-z0-9_]*\s*\}/y

/** Maximum nested Astro JSX prop recursion depth before falling back to flat brace scanning so pathological nesting never overflows the stack. */
const MAX_JSX_PROP_DEPTH = 32

/** Svelte `{#...` block directives whose following expression can start directly with a regex literal. */
const SVELTE_HASH_DIRECTIVES: ReadonlySet<string> = new Set([
  'if',
  'each',
  'await',
  'key',
])

/** Svelte `{@...` tag directives whose following expression can start directly with a regex literal. */
const SVELTE_AT_DIRECTIVES: ReadonlySet<string> = new Set(['html', 'render'])

/** Keywords that can directly precede a JavaScript regular expression literal (`return /'/`, `export default /`/`, `{:else if /`/}`). */
const REGEX_PREFIX_KEYWORDS: ReadonlySet<string> = new Set([
  'return',
  'case',
  'default',
  'if',
  'throw',
  'yield',
  'await',
  'typeof',
  'void',
  'delete',
  'in',
  'of',
  'instanceof',
  'new',
  'else',
  'do',
])

/** Punctuation characters that can directly precede a JavaScript regular expression literal (excluding `)` and `]`, after which `/` is division). */
const REGEX_PREFIX_PUNCTUATION: ReadonlySet<string> = new Set([
  '=',
  '(',
  ',',
  ':',
  ';',
  '!',
  '&',
  '|',
  '?',
  '{',
  '}',
  '[',
  '>',
  '+',
  '-',
  '*',
  '%',
  '^',
  '~',
  '\n',
  '\r',
])

/** One contiguous executable script region extracted from a `.svelte`, `.vue`, or `.astro` file with its exact 0-based physical line bounds. */
export interface ComponentScriptBlock {
  /** Whether the block came from Astro leading `--- ... ---` frontmatter or an HTML `<script>` element. */
  kind: 'frontmatter' | 'script'
  /** Zero-based physical line index of the block's first line (`startLine + 1` is the 1-based physical line). */
  startLine: number
  /** Zero-based physical line index of the block's last line, inclusive. */
  endLine: number
  /** Script text for each physical line from `startLine` through `endLine`, preserving exact 1-to-1 line alignment. */
  lines: string[]
}

/** One executable script line extracted from a source file with its exact 1-based physical line number. */
interface ComponentScriptLine {
  /** One-based physical line number in the original file. */
  line: number
  /** Zero-based physical line index in the original file (`line - 1`). */
  index: number
  /** Executable script text on that physical line. */
  text: string
}

/** Optional SFC scope accepted by line-unit parsers: either a file path to inspect once or pre-extracted script blocks shared across anchors. */
export type ComponentScriptScope = string | readonly ComponentScriptBlock[]

type ComponentFileKind = 'svelte' | 'vue' | 'astro'

type OpeningTagScan =
  | { kind: 'tag'; end: number }
  | { kind: 'interrupted'; nextLt: number }
  | { kind: 'eof' }

/** Lazily allocated per-line failure bitmap (bit 1 = outside `[...]`, bit 2 = inside `[...]`) preventing quadratic re-scans on lines with unclosed regex candidates. Shared with `answerDeepWikiQuestion.ts`. */
export interface RegexFailureCache {
  lineStart: number
  lineEnd: number
  failed: Uint8Array | undefined
}

interface ExprFrame {
  kind: 'expr'
  braceDepth: number
  lastTokenEnd: number
  jsxTagCounts: Map<string, number>
}

interface JsxFrame {
  kind: 'jsx'
  tagName: string
  expr: ExprFrame
}

type MarkupFrame = ExprFrame | JsxFrame

/** Mutable scan state threaded across linear-time markup and `{...}` expression scanning. */
interface MarkupScanState {
  readonly text: string
  readonly lineStarts: readonly number[]
  readonly fileKind: ComponentFileKind
  readonly regexCache: RegexFailureCache
  readonly blocks: ComponentScriptBlock[]
  readonly frames: MarkupFrame[]
  readonly extractScripts: boolean
  readonly jsxPropDepth: number
  cursor: number
  templateDepth: number
}

/**
 * Reports whether `path` is a `.svelte`, `.vue`, or `.astro` single-file component source path.
 * Called by Wiki Q&A parsers and import resolvers to scope scanning to executable script blocks.
 *
 * @param path - Repository-relative or file path.
 * @returns `true` when the path's extension (case-insensitive) is `.svelte`, `.vue`, or `.astro`.
 *
 * @example
 * ```ts
 * isComponentSourcePath('src/components/Counter.svelte') // => true
 * isComponentSourcePath('src/utils/format.ts') // => false
 * ```
 */
export function isComponentSourcePath(path: string): boolean {
  return COMPONENT_EXTENSION_SET.has(extname(path.toLowerCase()))
}

/**
 * Allocates an empty per-line regex failure cache without creating a bitmap until a regex candidate actually fails to close on its line.
 * Called by {@link extractComponentScriptBlocks}, {@link isExecutableScriptAttributes}, and `answerDeepWikiQuestion.ts`.
 *
 * @returns Fresh {@link RegexFailureCache} with no allocated bitmap.
 *
 * @example
 * ```ts
 * const cache = createRegexFailureCache()
 * skipRegexLiteral('const re = /a/', 11, cache) // => 14
 * ```
 */
export function createRegexFailureCache(): RegexFailureCache {
  return { lineStart: 0, lineEnd: 0, failed: undefined }
}

/**
 * Reports whether `ch` ends a single-line JS token (`undefined` at EOF, `\n`, or `\r`).
 * Called by {@link isRegexLineEnd} and {@link skipRegexLiteral}.
 *
 * @param ch - Character to inspect.
 * @returns `true` at EOF, LF, or CR.
 */
function isLineBreakOrEnd(ch: string | undefined): boolean {
  return ch === undefined || ch === '\n' || ch === '\r'
}

/**
 * Reports whether `ch` is ASCII HTML whitespace (space, tab, LF, CR, or FF).
 * Called by HTML tag, attribute, and expression helpers across this module.
 *
 * @param ch - Character to inspect.
 * @returns `true` when `ch` is HTML ASCII whitespace.
 */
function isHtmlWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f'
}

/**
 * Walks left across ASCII horizontal whitespace (`' '` and `'\t'`) starting at `start`.
 * Called by {@link canStartRegexAt} and {@link isMemberAccessWord}.
 *
 * @param text - Joined source text.
 * @param start - Starting offset to walk left from.
 * @returns Offset of the first non-horizontal-whitespace character, or `-1`.
 */
function skipHorizontalWhitespaceBack(text: string, start: number): number {
  let cursor = start
  while (cursor >= 0 && (text[cursor] === ' ' || text[cursor] === '\t'))
    cursor--
  return cursor
}

/**
 * Builds the 0-based starting character offset of each line in `lines.join('\n')`.
 * Called by {@link extractComponentScriptBlocks}.
 *
 * @param lines - Physical source lines.
 * @returns Starting offsets, one per physical line.
 */
function buildLineStarts(lines: readonly string[]): number[] {
  const starts: number[] = []
  let offset = 0
  for (const line of lines) {
    starts.push(offset)
    offset += line.length + 1
  }
  return starts
}

/**
 * Maps a character offset in `lines.join('\n')` to its 0-based physical line index via binary search.
 * Called by {@link extractAstroFrontmatter} and {@link buildScriptBlock}.
 *
 * @param lineStarts - Monotonic starting offsets from {@link buildLineStarts}.
 * @param offset - Character offset within the joined text.
 * @returns Zero-based physical line index containing `offset`.
 */
function lineIndexAtOffset(
  lineStarts: readonly number[],
  offset: number,
): number {
  let low = 0
  let high = lineStarts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (lineStarts[mid]! <= offset) low = mid
    else high = mid - 1
  }
  return low
}

/**
 * Skips a single- or double-quoted JS string literal starting at `start`, supporting `\\\r\n` and `\\\n` line continuations while stopping at an unescaped newline.
 * Called by {@link skipJsLiteralOrRegex} and {@link stepTemplateExpression}.
 *
 * @param text - Joined source text.
 * @param start - Index of the opening `'` or `"`.
 * @param quote - Opening quote character.
 * @returns Index immediately after the closing quote, at an unescaped newline, or at EOF.
 */
function skipQuotedString(text: string, start: number, quote: string): number {
  for (let index = start + 1; index < text.length; index++) {
    const ch = text[index]
    if (ch === '\\') {
      // CRLF line continuation `\\\r\n` escapes both CR and LF before the loop's own `index++`.
      index += text[index + 1] === '\r' && text[index + 2] === '\n' ? 2 : 1
      continue
    }
    if (ch === quote) return index + 1
    if (ch === '\n') return index
  }
  return text.length
}

/**
 * Skips a `//` line comment or `/* ... *\/` block comment starting at `index`.
 * Called by {@link skipJsSlashToken}, {@link skipJsToken}, {@link stepExprMode}, and `answerDeepWikiQuestion.ts`.
 *
 * @param text - Joined source text.
 * @param index - Index of the leading `/`.
 * @returns Index immediately after the comment, or `undefined` when `index` does not begin a comment.
 *
 * @example
 * ```ts
 * skipJsComment('// note\nx', 0) // => 7
 * skipJsComment('/* note *\/x', 0) // => 10
 * ```
 */
export function skipJsComment(text: string, index: number): number | undefined {
  if (text[index] !== '/') return undefined
  const next = text[index + 1]
  if (next === '/') {
    const newline = text.indexOf('\n', index + 2)
    return newline >= 0 ? newline : text.length
  }
  if (next === '*') {
    const close = text.indexOf('*/', index + 2)
    return close >= 0 ? close + 2 : text.length
  }
  return undefined
}

/**
 * Reports whether punctuation at `back` is a postfix operator (`++`, `--`, or TypeScript non-null `!` after an identifier/call/index) after which `/` is division rather than a regex literal.
 * Called by {@link canStartRegexAt}.
 *
 * @param text - Joined source text.
 * @param back - Index of the punctuation character preceding `/`.
 * @returns `true` when `back` ends a postfix `++`, `--`, or TS `!`.
 */
function isPostfixOperatorBeforeSlash(text: string, back: number): boolean {
  if (back <= 0) return false
  const prev = text[back]!
  const before = text[back - 1]!
  if (prev === '!') return /[\w$)\]]/.test(before)
  return (prev === '+' || prev === '-') && before === prev
}

/**
 * Reports whether an identifier starting at `wordStart` is a member-access property name preceded by `.` or `?.` (ignoring horizontal whitespace), while still allowing `...` spread.
 * Called by {@link canStartRegexAt}.
 *
 * @param text - Joined source text.
 * @param wordStart - Index of the first character of the candidate keyword.
 * @returns `true` when preceded by member access `.` or `?.` rather than `...`.
 */
function isMemberAccessWord(text: string, wordStart: number): boolean {
  const cursor = skipHorizontalWhitespaceBack(text, wordStart - 1)
  if (cursor < 0 || text[cursor] !== '.') return false
  return !(cursor >= 2 && text.startsWith('...', cursor - 2))
}

/**
 * Checks whether a word preceded by `#` or `@` is a Svelte `{#if`/`{#each`/`{#await`/`{#key`/`{@html`/`{@render` directive directly after `{` (ignoring horizontal whitespace), rather than a JS private field such as `this.#if`.
 * Called by {@link canWordPrecedeRegex}.
 *
 * @param text - Joined source text.
 * @param wordStart - Index of the first character of `word` (immediately after `#` or `@`).
 * @param word - Candidate directive keyword.
 * @returns `true` only for recognized Svelte block/tag directives directly after `{`.
 */
function isSvelteDirectiveBeforeRegex(
  text: string,
  wordStart: number,
  word: string,
): boolean {
  const sigil = text[wordStart - 1]
  const beforeSigil = skipHorizontalWhitespaceBack(text, wordStart - 2)
  if (beforeSigil < 0 || text[beforeSigil] !== '{') return false
  return sigil === '#'
    ? SVELTE_HASH_DIRECTIVES.has(word)
    : SVELTE_AT_DIRECTIVES.has(word)
}

/**
 * Checks whether the identifier `word` at `wordStart` permits a following `/` to open a regex literal, handling Svelte `{#...`/`{@...` directives, JS private fields (`this.#if`), member access (`obj.if`), and prefix keywords.
 * Called by {@link canStartRegexAt}.
 *
 * @param text - Joined source text.
 * @param wordStart - Index of the first character of `word`.
 * @param word - Identifier immediately preceding `/`.
 * @returns `true` when `word` allows a following regex literal.
 */
function canWordPrecedeRegex(
  text: string,
  wordStart: number,
  word: string,
): boolean {
  const before = wordStart > 0 ? text[wordStart - 1] : undefined
  if (before === '#' || before === '@')
    return isSvelteDirectiveBeforeRegex(text, wordStart, word)
  if (isMemberAccessWord(text, wordStart)) return false
  return REGEX_PREFIX_KEYWORDS.has(word)
}

/**
 * Tells whether the `/` (or JSX `<`) at `index` sits in a token position that can open a JavaScript regular expression literal rather than division.
 * Called by {@link skipRegexLiteral} and {@link stepExprChar}.
 *
 * @param text - Joined source text.
 * @param index - Index of the candidate `/`.
 * @returns `true` when the preceding token allows a regex literal.
 */
function canStartRegexAt(text: string, index: number): boolean {
  const back = skipHorizontalWhitespaceBack(text, index - 1)
  if (back < 0) return true
  const prev = text[back]!
  if (REGEX_PREFIX_PUNCTUATION.has(prev))
    return !isPostfixOperatorBeforeSlash(text, back)
  if (!/[A-Za-z_$]/.test(prev)) return false
  let wordStart = back
  while (wordStart > 0 && /[\w$]/.test(text[wordStart - 1]!)) wordStart--
  return canWordPrecedeRegex(text, wordStart, text.slice(wordStart, back + 1))
}

/**
 * Computes the next regex-body character-class state (`1` = outside `[...]`, `2` = inside `[...]`) after consuming one unescaped non-closing character.
 * Called by {@link scanRegexBody} and {@link markRegexFailure}.
 *
 * @param state - Current state (`1` outside class, `2` inside class).
 * @param ch - Consumed character.
 * @returns Next state (`1` or `2`).
 */
function nextRegexState(state: 1 | 2, ch: string | undefined): 1 | 2 {
  if (state === 2) return ch === ']' ? 1 : 2
  return ch === '[' ? 2 : 1
}

/**
 * Checks whether `(offset, state)` is already recorded in the per-line regex failure bitmap.
 * Called by {@link scanRegexBody}.
 *
 * @param failed - Active line bitmap, or `undefined` if no failure occurred on this line yet.
 * @param offset - Character offset relative to the line's start.
 * @param state - Current state bit (`1` = outside class, `2` = inside class).
 * @returns `true` when this state is known to fail before `\n`/EOF.
 */
function isRegexStateFailed(
  failed: Uint8Array | undefined,
  offset: number,
  state: 1 | 2,
): boolean {
  return failed !== undefined && (failed[offset]! & state) !== 0
}

/**
 * Reports whether `cursor` cannot continue a single-line regex literal (line break, EOF, or backslash directly before a line break or EOF).
 * Called by {@link scanRegexBody}.
 *
 * @param text - Joined source text.
 * @param cursor - Current regex-body index.
 * @returns `true` when the candidate regex fails at `cursor`.
 */
function isRegexLineEnd(text: string, cursor: number): boolean {
  const ch = text[cursor]
  if (isLineBreakOrEnd(ch)) return true
  return ch === '\\' && isLineBreakOrEnd(text[cursor + 1])
}

/**
 * Returns the active per-line failure bitmap when `cache` already covers `index`.
 * Called by {@link skipRegexLiteral}.
 *
 * @param cache - Per-line failure cache.
 * @param index - Candidate regex opening index.
 * @returns Existing `Uint8Array` for this line, or `undefined`.
 */
function activeRegexFailureBitmap(
  cache: RegexFailureCache,
  index: number,
): Uint8Array | undefined {
  if (cache.failed && index >= cache.lineStart && index < cache.lineEnd)
    return cache.failed
  return undefined
}

/**
 * Ensures `cache` holds a `Uint8Array` bitmap sized to the physical line containing `offset` (allocated lazily only after a regex candidate fails on that line).
 * Called by {@link markRegexFailure}.
 *
 * @param text - Joined source text.
 * @param cache - Per-line failure cache.
 * @param offset - Character offset on the failing line.
 * @returns Line failure bitmap covering `offset`.
 */
function ensureRegexFailureBitmap(
  text: string,
  cache: RegexFailureCache,
  offset: number,
): Uint8Array {
  const existing = activeRegexFailureBitmap(cache, offset)
  if (existing) return existing
  const prevNewline = text.lastIndexOf('\n', offset - 1)
  const nextNewline = text.indexOf('\n', offset)
  cache.lineStart = prevNewline + 1
  cache.lineEnd = nextNewline >= 0 ? nextNewline : text.length
  cache.failed = new Uint8Array(cache.lineEnd - cache.lineStart)
  return cache.failed
}

/**
 * Records every `(offset, state)` visited during a failed regex scan `[bodyStart, stopAt)` into the per-line failure bitmap so later `/` candidates on the same line stop in O(1).
 * Called by {@link skipRegexLiteral}.
 *
 * @param text - Joined source text.
 * @param cache - Per-line failure cache.
 * @param bodyStart - First body character offset after the candidate `/`.
 * @param stopAt - Offset where the failed scan stopped.
 */
function markRegexFailure(
  text: string,
  cache: RegexFailureCache,
  bodyStart: number,
  stopAt: number,
): void {
  const failed = ensureRegexFailureBitmap(text, cache, bodyStart)
  const { lineStart } = cache
  let state: 1 | 2 = 1
  for (let cursor = bodyStart; cursor < stopAt;) {
    failed[cursor - lineStart]! |= state
    const ch = text[cursor]
    if (ch === '\\') {
      cursor += 2
      continue
    }
    state = nextRegexState(state, ch)
    cursor++
  }
}

/**
 * Scans a single-line regex body starting at `bodyStart`, consulting `failed` to short-circuit states already proven not to close before `\n`/EOF.
 * Called by {@link skipRegexLiteral}.
 *
 * @param text - Joined source text.
 * @param bodyStart - Index immediately after the opening `/`.
 * @param failed - Active per-line failure bitmap, if allocated.
 * @param lineStart - Physical line start offset corresponding to `failed`.
 * @returns Closing index on success, or the offset where failure was detected.
 */
function scanRegexBody(
  text: string,
  bodyStart: number,
  failed: Uint8Array | undefined,
  lineStart: number,
): { closed: true; end: number } | { closed: false; stopAt: number } {
  let state: 1 | 2 = 1
  let cursor = bodyStart
  while (cursor < text.length) {
    if (
      isRegexStateFailed(failed, cursor - lineStart, state) ||
      isRegexLineEnd(text, cursor)
    )
      return { closed: false, stopAt: cursor }
    const ch = text[cursor]
    if (ch === '\\') {
      cursor += 2
      continue
    }
    if (state === 1 && ch === '/') return { closed: true, end: cursor + 1 }
    state = nextRegexState(state, ch)
    cursor++
  }
  return { closed: false, stopAt: text.length }
}

/**
 * Skips a single-line JS regular expression literal starting at `index` in amortized O(n) time using a lazily allocated per-line visited-failure bitmap so quotes or backticks inside `/.../` (such as `` /`/ ``) cannot start strings or templates.
 * Called by {@link skipJsSlashToken}, {@link skipJsLiteralOrRegex}, and `answerDeepWikiQuestion.ts`.
 *
 * @param text - Joined source text.
 * @param index - Index of the opening `/`.
 * @param regexCache - Shared per-line failure cache.
 * @returns Index immediately after the closing `/`, or `undefined` when no regex literal closes on the same line.
 *
 * @example
 * ```ts
 * skipRegexLiteral('return /`/g', 7, createRegexFailureCache()) // => 10
 * ```
 */
export function skipRegexLiteral(
  text: string,
  index: number,
  regexCache: RegexFailureCache,
): number | undefined {
  if (text[index] !== '/' || !canStartRegexAt(text, index)) return undefined
  const first = text[index + 1]
  if (isLineBreakOrEnd(first) || first === '/' || first === '*')
    return undefined
  const failed = activeRegexFailureBitmap(regexCache, index)
  const result = scanRegexBody(text, index + 1, failed, regexCache.lineStart)
  if (result.closed) return result.end
  if (result.stopAt > index + 1)
    markRegexFailure(text, regexCache, index + 1, result.stopAt)
  return undefined
}

/**
 * Skips a JS line/block comment or single-line regex literal starting at `/`.
 * Called by {@link stepTemplateExpression}.
 *
 * @param text - Joined source text.
 * @param index - Index of `/`.
 * @param regexCache - Shared per-line failure cache.
 * @returns Index after the comment or regex literal, or `undefined` when `/` is division.
 */
function skipJsSlashToken(
  text: string,
  index: number,
  regexCache: RegexFailureCache,
): number | undefined {
  if (text[index] !== '/') return undefined
  return skipJsComment(text, index) ?? skipRegexLiteral(text, index, regexCache)
}

/**
 * Skips a JS string literal, template literal, or single-line regex literal (excluding comments so callers can distinguish trivia from value tokens).
 * Called by {@link skipJsToken} and {@link stepExprMode}.
 *
 * @param text - Joined source text.
 * @param index - Current cursor position.
 * @param regexCache - Shared per-line failure cache.
 * @returns Index after the literal, or `undefined` when `text[index]` does not start one.
 */
function skipJsLiteralOrRegex(
  text: string,
  index: number,
  regexCache: RegexFailureCache,
): number | undefined {
  const ch = text[index]
  if (ch === "'" || ch === '"') return skipQuotedString(text, index, ch)
  if (ch === '`') return skipTemplateLiteral(text, index, regexCache)
  return skipRegexLiteral(text, index, regexCache)
}

/**
 * Advances one step inside the expression body `${ ... }` of a template literal.
 * Called by {@link skipTemplateLiteral}.
 *
 * @param text - Joined source text.
 * @param index - Current cursor index inside `${ ... }`.
 * @param exprBraceDepths - Stack of active `${ ... }` brace depths.
 * @param regexCache - Shared per-line failure cache.
 * @returns Next cursor index and whether execution returned to template-text mode.
 */
function stepTemplateExpression(
  text: string,
  index: number,
  exprBraceDepths: number[],
  regexCache: RegexFailureCache,
): { nextIndex: number; inTemplate: boolean } {
  const ch = text[index]!
  if (ch === "'" || ch === '"')
    return { nextIndex: skipQuotedString(text, index, ch), inTemplate: false }
  const slashEnd = skipJsSlashToken(text, index, regexCache)
  if (slashEnd !== undefined) return { nextIndex: slashEnd, inTemplate: false }
  if (ch === '`') return { nextIndex: index + 1, inTemplate: true }
  if (ch === '{') {
    exprBraceDepths[exprBraceDepths.length - 1]! += 1
    return { nextIndex: index + 1, inTemplate: false }
  }
  if (ch === '}') {
    const remaining = exprBraceDepths[exprBraceDepths.length - 1]! - 1
    if (remaining === 0) {
      exprBraceDepths.pop()
      return { nextIndex: index + 1, inTemplate: true }
    }
    exprBraceDepths[exprBraceDepths.length - 1] = remaining
    return { nextIndex: index + 1, inTemplate: false }
  }
  return { nextIndex: index + 1, inTemplate: false }
}

/**
 * Scans one raw-text segment of a JS template literal up to its closing backtick, next `${` interpolation, or EOF.
 * Called by {@link skipTemplateLiteral}.
 *
 * @param text - Joined source text.
 * @param start - Starting index inside template text.
 * @param exprBraceDepths - Stack of enclosing `${ ... }` brace depths.
 * @returns Next cursor offset and whether the outermost template literal closed or hit EOF.
 */
function skipTemplateTextSegment(
  text: string,
  start: number,
  exprBraceDepths: number[],
): { nextIndex: number; done: boolean } {
  for (let index = start; index < text.length;) {
    const ch = text[index]
    if (ch === '\\') {
      index += 2
      continue
    }
    if (ch === '`')
      return { nextIndex: index + 1, done: exprBraceDepths.length === 0 }
    if (ch === '$' && text[index + 1] === '{') {
      exprBraceDepths.push(1)
      return { nextIndex: index + 2, done: false }
    }
    index++
  }
  return { nextIndex: text.length, done: true }
}

/**
 * Skips a JS template literal starting at `start`, handling nested `${ ... }` expressions and nested backticks in linear time.
 * Called by {@link skipJsLiteralOrRegex} and `answerDeepWikiQuestion.ts`.
 *
 * @param text - Joined source text.
 * @param start - Index of the opening backtick.
 * @param regexCache - Shared per-line failure cache.
 * @returns Index immediately after the closing backtick, or EOF when unclosed.
 *
 * @example
 * ```ts
 * skipTemplateLiteral('`a ${1}` + x', 0, createRegexFailureCache()) // => 8
 * ```
 */
export function skipTemplateLiteral(
  text: string,
  start: number,
  regexCache: RegexFailureCache,
): number {
  const exprBraceDepths: number[] = []
  let inTemplate = true
  let index = start + 1
  while (index < text.length) {
    if (inTemplate) {
      const seg = skipTemplateTextSegment(text, index, exprBraceDepths)
      if (seg.done) return seg.nextIndex
      index = seg.nextIndex
      inTemplate = false
      continue
    }
    const step = stepTemplateExpression(
      text,
      index,
      exprBraceDepths,
      regexCache,
    )
    index = step.nextIndex
    inTemplate = step.inTemplate
  }
  return text.length
}

/**
 * Skips a JS string literal, template literal, line/block comment, or regex literal starting at `index`.
 * Called by {@link extractAstroFrontmatter}, {@link findScriptBlockClose}, {@link skipBalancedBraces}, and {@link skipVueMustache}.
 *
 * @param text - Joined source text.
 * @param index - Current cursor position.
 * @param regexCache - Shared per-line failure cache.
 * @returns Index after the skipped token, or `undefined` when `text[index]` does not start one.
 */
function skipJsToken(
  text: string,
  index: number,
  regexCache: RegexFailureCache,
): number | undefined {
  return (
    skipJsComment(text, index) ?? skipJsLiteralOrRegex(text, index, regexCache)
  )
}

/**
 * Tells whether the line beginning at `lineStart` is a standalone Astro `---` frontmatter fence.
 * Called by {@link isLineStartAstroFence}.
 *
 * @param text - Joined source text.
 * @param lineStart - Offset of the start of a line.
 * @returns `true` when the line contains only optional horizontal whitespace and `---`.
 */
function isAstroFenceLineAt(text: string, lineStart: number): boolean {
  let cursor = lineStart
  while (text[cursor] === ' ' || text[cursor] === '\t') cursor++
  if (!text.startsWith('---', cursor)) return false
  cursor += 3
  while (text[cursor] === ' ' || text[cursor] === '\t') cursor++
  if (text[cursor] === '\r') cursor++
  return cursor === text.length || text[cursor] === '\n'
}

/**
 * Tells whether `cursor` sits at the start of a physical line holding a standalone Astro `---` fence.
 * Called by {@link extractAstroFrontmatter}.
 *
 * @param text - Joined source text.
 * @param cursor - Current frontmatter scan cursor.
 * @param contentStart - First character offset of the frontmatter body.
 * @returns `true` when `cursor` opens the closing `---` line.
 */
function isLineStartAstroFence(
  text: string,
  cursor: number,
  contentStart: number,
): boolean {
  return (
    (cursor === contentStart || text[cursor - 1] === '\n') &&
    isAstroFenceLineAt(text, cursor)
  )
}

/**
 * Finds the first non-blank physical line index in an Astro file, stripping an optional UTF-8 BOM on line 0 and skipping only ASCII horizontal-whitespace blank lines (matching `render-wiki.mjs`'s `ASTRO_OPEN_FENCE`).
 * Called by {@link extractAstroFrontmatter}.
 *
 * @param lines - Physical source lines.
 * @returns First non-blank line index when that line is a `---` fence; otherwise `undefined`.
 */
function astroFrontmatterOpenLine(
  lines: readonly string[],
): number | undefined {
  for (let index = 0; index < lines.length; index++) {
    const raw = index === 0 ? lines[0]!.replace(/^\uFEFF/, '') : lines[index]!
    if (/^[ \t]*\r?$/.test(raw)) continue
    return /^[ \t]*---[ \t]*\r?$/.test(raw) ? index : undefined
  }
  return undefined
}

/**
 * Wraps a slice of Astro frontmatter lines as a {@link ComponentScriptBlock} when at least one line holds non-whitespace code.
 * Called by {@link extractAstroFrontmatter}.
 *
 * @param lines - Complete physical source lines.
 * @param startLine - Inclusive 0-based first body line.
 * @param endLine - Inclusive 0-based last body line.
 * @returns Frontmatter block, or `undefined` when empty/whitespace-only.
 */
function buildFrontmatterBlock(
  lines: readonly string[],
  startLine: number,
  endLine: number,
): ComponentScriptBlock | undefined {
  if (startLine > endLine) return undefined
  const bodyLines = lines.slice(startLine, endLine + 1)
  if (!bodyLines.some((line) => line.trim())) return undefined
  return { kind: 'frontmatter', startLine, endLine, lines: bodyLines }
}

/**
 * Extracts Astro's leading `--- ... ---` frontmatter block while preserving exact 0-based physical line numbers and ignoring `---` inside JS strings, backticks, regexes, or comments.
 * Called by {@link extractComponentScriptBlocks} for `.astro` files.
 *
 * @param lines - Complete physical source lines.
 * @param text - `lines.join('\n')`.
 * @param lineStarts - Starting character offsets from {@link buildLineStarts}.
 * @param regexCache - Shared per-line failure cache.
 * @returns The extracted frontmatter block (if non-empty) and the character offset where template/`<script>` scanning begins.
 */
function extractAstroFrontmatter(
  lines: readonly string[],
  text: string,
  lineStarts: readonly number[],
  regexCache: RegexFailureCache,
): { block?: ComponentScriptBlock; scanStartOffset: number } {
  const openLine = astroFrontmatterOpenLine(lines)
  if (openLine === undefined) return { scanStartOffset: 0 }
  if (openLine + 1 >= lines.length) return { scanStartOffset: text.length }
  const contentStart = lineStarts[openLine + 1]!
  for (let cursor = contentStart; cursor < text.length;) {
    // Only a `---` at the start of a line outside strings, templates, regexes, and comments closes frontmatter.
    if (isLineStartAstroFence(text, cursor, contentStart)) {
      const closeLine = lineIndexAtOffset(lineStarts, cursor)
      const scanStartOffset =
        closeLine + 1 < lines.length ? lineStarts[closeLine + 1]! : text.length
      return {
        block: buildFrontmatterBlock(lines, openLine + 1, closeLine - 1),
        scanStartOffset,
      }
    }
    cursor = skipJsToken(text, cursor, regexCache) ?? cursor + 1
  }
  // An unclosed Astro frontmatter fence runs cleanly to EOF without double-scanning.
  return {
    block: buildFrontmatterBlock(lines, openLine + 1, lines.length - 1),
    scanStartOffset: text.length,
  }
}

/**
 * Reads a lowercased ASCII HTML or dotted component tag name (such as `Code.Example`) immediately after `<`.
 * Called by {@link consumeOpeningTag}.
 *
 * @param text - Joined source text.
 * @param start - Index immediately after `<`.
 * @returns Tag name in lowercase, or `''` when `start` does not begin a tag name.
 */
function readHtmlTagName(text: string, start: number): string {
  HTML_TAG_NAME.lastIndex = start
  const match = HTML_TAG_NAME.exec(text)
  return match ? match[0].toLowerCase() : ''
}

/**
 * Checks whether the character immediately following an HTML tag name is a legal delimiter (HTML whitespace, `/`, or `>`).
 * Called by {@link consumeOpeningTag}.
 *
 * @param ch - Character right after the tag name, or `undefined` at EOF.
 * @returns `true` for HTML whitespace, `/`, or `>`.
 */
function isTagNameBoundary(ch: string | undefined): boolean {
  return ch === '>' || ch === '/' || isHtmlWhitespace(ch)
}

/**
 * Advances past a balanced `{ ... }` attribute expression inside an opening Svelte/Astro/Vue tag, respecting JS strings, templates, regexes, and comments inside the braces.
 * Called by {@link skipTagDelimitedValue}, {@link readHtmlAttributeValue}, and {@link readNextHtmlAttribute}.
 *
 * @param text - Source or attribute text.
 * @param start - Index of the opening `{`.
 * @param regexCache - Per-line regex failure cache bound to `text`.
 * @returns Index immediately after the matching `}`, or EOF when unclosed.
 */
function skipBalancedBraces(
  text: string,
  start: number,
  regexCache: RegexFailureCache,
): number {
  let depth = 1
  for (let cursor = start + 1; cursor < text.length;) {
    const skipped = skipJsToken(text, cursor, regexCache)
    if (skipped !== undefined) {
      cursor = skipped
      continue
    }
    const ch = text[cursor]
    if (ch === '{') depth++
    else if (ch === '}' && --depth === 0) return cursor + 1
    cursor++
  }
  return text.length
}

/**
 * Tells whether a quote at `quoteIndex` opens an HTML attribute value (preceded by `=`, ignoring HTML whitespace) rather than prose punctuation such as an apostrophe in `It's`.
 * Called by {@link skipTagDelimitedValue}.
 *
 * @param text - Joined source text.
 * @param quoteIndex - Index of `"` or `'`.
 * @returns `true` when `=` precedes the quote.
 */
function isAttributeQuoteStart(text: string, quoteIndex: number): boolean {
  let back = quoteIndex - 1
  while (back >= 0 && isHtmlWhitespace(text[back])) back--
  return back >= 0 && text[back] === '='
}

/**
 * Skips a `=`-preceded quoted attribute value or balanced `{ ... }` expression inside an opening HTML tag, delegating Astro JSX attribute expressions to {@link skipAstroBalancedBraces} when `nextJsxPropDepth >= 0`.
 * Returns `-1` for an unclosed attribute quote and `undefined` when `cursor` does not start a delimited attribute value.
 * Called by {@link findOpeningTagEnd}.
 *
 * @param text - Joined source text.
 * @param cursor - Candidate attribute value start index.
 * @param regexCache - Shared per-line failure cache.
 * @param nextJsxPropDepth - Non-negative nested Astro JSX prop depth, or `-1` for plain JS brace scanning.
 * @returns Next offset after the value, `-1` on unclosed quote, or `undefined`.
 */
function skipTagDelimitedValue(
  text: string,
  cursor: number,
  regexCache: RegexFailureCache,
  nextJsxPropDepth: number,
): number | undefined {
  const ch = text[cursor]
  if (ch === '{')
    return nextJsxPropDepth >= 0
      ? skipAstroBalancedBraces(text, cursor, regexCache, nextJsxPropDepth)
      : skipBalancedBraces(text, cursor, regexCache)
  if ((ch === '"' || ch === "'") && isAttributeQuoteStart(text, cursor)) {
    const close = text.indexOf(ch, cursor + 1)
    return close >= 0 ? close + 1 : -1
  }
  return undefined
}

/**
 * Reports whether `cursor` sits on a JS logical operator (`&&` or `||`) outside quotes/braces, which cannot appear directly inside an HTML opening tag attribute list.
 * Called by {@link openingTagBoundaryAt}.
 *
 * @param text - Joined source text.
 * @param cursor - Candidate operator offset.
 * @returns `true` for `&&` or `||`.
 */
function isLogicalOperatorAt(text: string, cursor: number): boolean {
  const ch = text[cursor]
  return (ch === '&' || ch === '|') && text[cursor + 1] === ch
}

/**
 * Checks whether `cursor` terminates or interrupts an opening HTML tag scan (`>`, `<`, bare `}`, or non-attribute `&&`/`||`).
 * Called by {@link findOpeningTagEnd}.
 *
 * @param text - Joined source text.
 * @param cursor - Current offset inside a candidate opening tag.
 * @returns Completed or interrupted scan outcome, or `undefined` to continue scanning.
 */
function openingTagBoundaryAt(
  text: string,
  cursor: number,
): OpeningTagScan | undefined {
  const ch = text[cursor]
  if (ch === '>') return { kind: 'tag', end: cursor + 1 }
  if (ch === '<' || ch === '}') return { kind: 'interrupted', nextLt: cursor }
  if (isLogicalOperatorAt(text, cursor))
    return { kind: 'interrupted', nextLt: cursor + 2 }
  return undefined
}

/**
 * Finds the end of an HTML opening tag starting right after its tag name, skipping `=`-preceded quoted attributes (`"..."`, `'...'`) and braced expressions (`{...}`) while rejecting non-attribute `&&`/`||` operators, unquoted `<`, and bare `}` in strictly linear O(n) time.
 * Called by {@link consumeOpeningTag}.
 *
 * @param text - Joined source text.
 * @param start - Index immediately after the tag name.
 * @param regexCache - Shared per-line failure cache.
 * @param nextJsxPropDepth - Non-negative nested Astro JSX prop depth, or `-1` for plain JS brace scanning.
 * @returns Tag end offset, interrupting offset, or EOF.
 */
function findOpeningTagEnd(
  text: string,
  start: number,
  regexCache: RegexFailureCache,
  nextJsxPropDepth: number,
): OpeningTagScan {
  for (let cursor = start; cursor < text.length;) {
    const skipped = skipTagDelimitedValue(
      text,
      cursor,
      regexCache,
      nextJsxPropDepth,
    )
    if (skipped === -1) return { kind: 'eof' }
    if (skipped !== undefined) {
      cursor = skipped
      continue
    }
    const boundary = openingTagBoundaryAt(text, cursor)
    if (boundary) return boundary
    cursor++
  }
  return { kind: 'eof' }
}

/**
 * Tells whether an opening HTML tag ending at `openEnd` is self-closing (`<script src="…" />`).
 * Called by {@link consumeOpeningTag}.
 *
 * @param text - Joined source text.
 * @param tagStart - Index of `<`.
 * @param openEnd - Index immediately after `>`.
 * @returns `true` when the last non-whitespace character before `>` is `/`.
 */
function isSelfClosingTag(
  text: string,
  tagStart: number,
  openEnd: number,
): boolean {
  let cursor = openEnd - 2
  while (cursor > tagStart && isHtmlWhitespace(text[cursor])) cursor--
  return text[cursor] === '/'
}

/**
 * Advances past consecutive HTML ASCII whitespace starting at `start`.
 * Called by {@link readNextHtmlAttribute}.
 *
 * @param text - Attribute slice text.
 * @param start - Starting offset.
 * @returns First offset at or after `start` that is not HTML whitespace.
 */
function skipHtmlWhitespace(text: string, start: number): number {
  let cursor = start
  while (cursor < text.length && isHtmlWhitespace(text[cursor])) cursor++
  return cursor
}

/**
 * Advances past HTML whitespace and stray `/` separators between attributes inside an opening tag.
 * Called by {@link readNextHtmlAttribute}.
 *
 * @param text - Attribute slice text.
 * @param start - Starting offset.
 * @returns Offset of the next attribute start or `text.length`.
 */
function skipHtmlAttrSeparators(text: string, start: number): number {
  let cursor = start
  while (
    cursor < text.length &&
    (isHtmlWhitespace(text[cursor]) || text[cursor] === '/')
  )
    cursor++
  return cursor
}

/**
 * Reports whether `ch` ends an HTML attribute name.
 * Called by {@link readNextHtmlAttribute}.
 *
 * @param ch - Candidate character.
 * @returns `true` when `ch` cannot continue an attribute name.
 */
function isHtmlAttrNameStop(ch: string | undefined): boolean {
  return (
    ch === undefined ||
    isHtmlWhitespace(ch) ||
    ch === '=' ||
    ch === '/' ||
    ch === '{' ||
    ch === '"' ||
    ch === "'"
  )
}

/**
 * Reads one HTML attribute value (quoted `"..."`/`'...'`, braced `{...}`, or unquoted token) starting at `start`.
 * Called by {@link readNextHtmlAttribute}.
 *
 * @param attributes - Raw attribute slice between `<script` and `>`.
 * @param start - First character of the attribute value after `=`.
 * @param regexCache - Per-line failure cache bound to `attributes`.
 * @returns Extracted string value (`undefined` for dynamic `{...}` expressions) and next cursor offset.
 */
function readHtmlAttributeValue(
  attributes: string,
  start: number,
  regexCache: RegexFailureCache,
): { value: string | undefined; nextCursor: number } {
  const ch = attributes[start]
  if (ch === '"' || ch === "'") {
    const close = attributes.indexOf(ch, start + 1)
    return close >= 0
      ? { value: attributes.slice(start + 1, close), nextCursor: close + 1 }
      : { value: attributes.slice(start + 1), nextCursor: attributes.length }
  }
  if (ch === '{')
    return {
      value: undefined,
      nextCursor: skipBalancedBraces(attributes, start, regexCache),
    }
  let end = start
  while (end < attributes.length && !isHtmlWhitespace(attributes[end])) end++
  return { value: attributes.slice(start, end), nextCursor: end }
}

/**
 * Reads the next top-level attribute name and optional value from `attributes` in linear time, skipping `{...}` spread/shorthand attributes and delimited values.
 * Called by {@link isExecutableScriptAttributes}.
 *
 * @param attributes - Raw attribute slice between `<script` and `>`.
 * @param start - Current scan offset inside `attributes`.
 * @param regexCache - Per-line failure cache bound to `attributes`.
 * @returns Parsed attribute entry, or `undefined` at end of `attributes`.
 */
function readNextHtmlAttribute(
  attributes: string,
  start: number,
  regexCache: RegexFailureCache,
): { name: string; value: string | undefined; nextCursor: number } | undefined {
  let cursor = skipHtmlAttrSeparators(attributes, start)
  if (cursor >= attributes.length) return undefined
  if (attributes[cursor] === '{')
    return {
      name: '',
      value: undefined,
      nextCursor: skipBalancedBraces(attributes, cursor, regexCache),
    }
  const nameStart = cursor
  while (!isHtmlAttrNameStop(attributes[cursor])) cursor++
  if (cursor === nameStart)
    return { name: '', value: undefined, nextCursor: cursor + 1 }
  const name = attributes.slice(nameStart, cursor).toLowerCase()
  const afterName = skipHtmlWhitespace(attributes, cursor)
  if (attributes[afterName] !== '=')
    return { name, value: '', nextCursor: afterName }
  const valueStart = skipHtmlWhitespace(attributes, afterName + 1)
  const parsed = readHtmlAttributeValue(attributes, valueStart, regexCache)
  return { name, value: parsed.value, nextCursor: parsed.nextCursor }
}

/**
 * Checks whether a `<script>` tag's top-level attributes permit executable inline JS/TS, rejecting external `src` scripts and non-JS `type` values while ignoring `type=`/`src` text inside quoted or `{...}` attribute values.
 * Called by {@link consumeScriptElement}.
 *
 * @param attributes - Raw attribute slice between `<script` and `>`.
 * @returns `true` when the tag holds executable inline JS/TS code.
 */
function isExecutableScriptAttributes(attributes: string): boolean {
  const attrRegexCache = createRegexFailureCache()
  let firstType: string | undefined
  let cursor = 0
  while (cursor < attributes.length) {
    const attr = readNextHtmlAttribute(attributes, cursor, attrRegexCache)
    if (!attr) break
    cursor = attr.nextCursor
    // External `<script src="...">` never executes its inline fallback body.
    if (attr.name === 'src') return false
    if (
      attr.name === 'type' &&
      firstType === undefined &&
      attr.value !== undefined
    )
      firstType = attr.value
  }
  if (firstType === undefined) return true
  const normalized = firstType.split(';')[0]!.trim().toLowerCase()
  return EXECUTABLE_SCRIPT_TYPES.has(normalized)
}

/**
 * Checks whether `text` at `index` starts a closing tag `</<tagName>` followed by optional HTML whitespace and `>`.
 * Called by {@link findScriptBlockClose} and {@link skipRawTextElement}.
 *
 * @param text - Joined source text.
 * @param index - Candidate index of `<`.
 * @param tagName - Lowercased tag name (`script`, `style`, `textarea`, or `title`).
 * @returns Index immediately after `>`, or `undefined` when `index` does not hold that closing tag.
 */
function closingTagEndAt(
  text: string,
  index: number,
  tagName: string,
): number | undefined {
  if (text[index] !== '<' || text[index + 1] !== '/') return undefined
  const endName = index + 2 + tagName.length
  if (text.slice(index + 2, endName).toLowerCase() !== tagName) return undefined
  let cursor = endName
  while (isHtmlWhitespace(text[cursor])) cursor++
  return text[cursor] === '>' ? cursor + 1 : undefined
}

/**
 * Finds the matching `</script>` closing tag starting from `contentStart`, ignoring `</script>` inside JS strings, backticks, regexes, and comments.
 * Called by {@link consumeScriptElement}.
 *
 * @param text - Joined source text.
 * @param contentStart - Index immediately after `<script ...>`.
 * @param regexCache - Shared per-line failure cache.
 * @returns Exclusive end of script content and cursor offset after `</script>` (both `text.length` when unclosed).
 */
function findScriptBlockClose(
  text: string,
  contentStart: number,
  regexCache: RegexFailureCache,
): { contentEnd: number; afterTag: number } {
  for (let cursor = contentStart; cursor < text.length;) {
    const skipped = skipJsToken(text, cursor, regexCache)
    if (skipped !== undefined) {
      cursor = skipped
      continue
    }
    const closeEnd = closingTagEndAt(text, cursor, 'script')
    if (closeEnd !== undefined)
      return { contentEnd: cursor, afterTag: closeEnd }
    cursor++
  }
  return { contentEnd: text.length, afterTag: text.length }
}

/**
 * Skips a raw-text or RCDATA element (`<style>`, `<textarea>`, `<title>`) up to its matching closing tag in linear time.
 * Called by {@link dispatchOpeningTag}.
 *
 * @param text - Joined source text.
 * @param contentStart - Index immediately after `<tagName ...>`.
 * @param tagName - Lowercased raw-text/RCDATA tag name.
 * @returns Offset immediately after `</tagName>`, or `text.length` when unclosed.
 */
function skipRawTextElement(
  text: string,
  contentStart: number,
  tagName: string,
): number {
  let cursor = contentStart
  while (cursor < text.length) {
    const nextLt = text.indexOf('</', cursor)
    if (nextLt < 0) return text.length
    const closeEnd = closingTagEndAt(text, nextLt, tagName)
    if (closeEnd !== undefined) return closeEnd
    cursor = nextLt + 2
  }
  return text.length
}

/**
 * Reads the leading ASCII horizontal indentation (`[ \t]*`) at the start of a physical line.
 * Called by {@link buildScriptBlock}.
 *
 * @param text - Joined source text.
 * @param lineStart - Character offset of the start of a physical line.
 * @returns Leading spaces/tabs slice of that physical line.
 */
function leadingIndentAt(text: string, lineStart: number): string {
  let end = lineStart
  while (text[end] === ' ' || text[end] === '\t') end++
  return text.slice(lineStart, end)
}

/**
 * Converts a script content span `[contentStart, contentEnd)` in `lines.join('\n')` into a {@link ComponentScriptBlock} preserving exact 0-based physical line indices and physical leading indentation when code begins on `<script>`'s own line.
 * Called by {@link consumeScriptElement}.
 *
 * @param text - Joined source text.
 * @param lineStarts - Starting character offsets from {@link buildLineStarts}.
 * @param contentStart - Index immediately after `<script ...>`.
 * @param contentEnd - Index of `</script>` (or `text.length` when unclosed).
 * @returns Physical-line-aligned block, or `undefined` when the span contains only whitespace.
 */
function buildScriptBlock(
  text: string,
  lineStarts: readonly number[],
  contentStart: number,
  contentEnd: number,
): ComponentScriptBlock | undefined {
  let startLine = lineIndexAtOffset(lineStarts, contentStart)
  const rawLines = text.slice(contentStart, contentEnd).split('\n')
  let startedOnTagLine = true
  // Strip the opening `<script>` tag's trailing empty segment while advancing `startLine` by 1 so every remaining line keeps its exact physical index.
  if (rawLines.length > 1 && !rawLines[0]!.trim()) {
    rawLines.shift()
    startLine += 1
    startedOnTagLine = false
  }
  // Strip the closing `</script>` tag's leading indentation segment when the tag sits on its own line.
  if (
    rawLines.length > 1 &&
    !rawLines.at(-1)!.trim() &&
    contentEnd < text.length
  )
    rawLines.pop()
  if (!rawLines.some((line) => line.trim())) return undefined
  // Preserve the physical line's leading indentation when inline script code starts on the same line as `<script ...>`.
  if (startedOnTagLine)
    rawLines[0] = leadingIndentAt(text, lineStarts[startLine]!) + rawLines[0]!
  return {
    kind: 'script',
    startLine,
    endLine: startLine + rawLines.length - 1,
    lines: rawLines,
  }
}

/**
 * Handles one `<script ...>` opening tag: classifies attributes first so non-JS data/external scripts advance via HTML raw-text `</script>` scanning (ignoring `//` in URLs), while executable scripts advance via JS-aware scanning and emit blocks only when outside `<template>`.
 * Called by {@link dispatchOpeningTag}.
 *
 * @param text - Joined source text.
 * @param lineStarts - Starting character offsets from {@link buildLineStarts}.
 * @param attributes - Raw attribute text between `<script` and `>`.
 * @param openEnd - Index immediately after `<script ...>`.
 * @param extract - Whether top-level extraction is active (`extractScripts && templateDepth === 0`).
 * @param blocks - Accumulator for extracted script blocks.
 * @param regexCache - Shared per-line failure cache.
 * @returns Offset immediately after `</script>` (or EOF when unclosed).
 */
function consumeScriptElement(
  text: string,
  lineStarts: readonly number[],
  attributes: string,
  openEnd: number,
  extract: boolean,
  blocks: ComponentScriptBlock[],
  regexCache: RegexFailureCache,
): number {
  // Non-JS data scripts (`type="text/plain"`, `type="application/ld+json"`, `src=...`) use raw-text closing detection so `//` in URLs never swallows `</script>`.
  if (!isExecutableScriptAttributes(attributes))
    return skipRawTextElement(text, openEnd, 'script')
  const { contentEnd, afterTag } = findScriptBlockClose(
    text,
    openEnd,
    regexCache,
  )
  if (extract) {
    const block = buildScriptBlock(text, lineStarts, openEnd, contentEnd)
    if (block) blocks.push(block)
  }
  return afterTag
}

/**
 * Skips an HTML comment (`<!-- ... -->`, including abrupt HTML5 `<!-->` and `<!--->`) or SVG `<![CDATA[...]]>` section starting at `lt`.
 * Called by {@link stepMarkupLt} and {@link stepExprLt}.
 *
 * @param text - Joined source text.
 * @param lt - Index of `<`.
 * @returns Offset immediately after the comment or CDATA section (or `text.length` when unclosed), or `undefined` when `lt` starts neither.
 */
function skipMarkupCommentOrCdata(
  text: string,
  lt: number,
): number | undefined {
  if (text.startsWith('<!--', lt)) {
    if (text.startsWith('<!-->', lt)) return lt + 5
    if (text.startsWith('<!--->', lt)) return lt + 6
    const commentEnd = text.indexOf('-->', lt + 4)
    return commentEnd >= 0 ? commentEnd + 3 : text.length
  }
  if (text.startsWith('<![CDATA[', lt)) {
    const cdataEnd = text.indexOf(']]>', lt + 9)
    return cdataEnd >= 0 ? cdataEnd + 3 : text.length
  }
  return undefined
}

/**
 * Checks whether `cursor` sits on the closing `}}` of a Vue mustache interpolation at zero nested brace depth.
 * Called by {@link skipVueMustache}.
 *
 * @param text - Joined source text.
 * @param cursor - Current cursor offset.
 * @param braceDepth - Current nested `{ ... }` object-literal depth inside `{{ ... }}`.
 * @returns `true` when `cursor` closes the mustache interpolation.
 */
function isVueMustacheClose(
  text: string,
  cursor: number,
  braceDepth: number,
): boolean {
  return braceDepth === 0 && text[cursor] === '}' && text[cursor + 1] === '}'
}

/**
 * Skips a Vue `{{ ... }}` mustache interpolation inside `<template>`, respecting JS strings, template literals, comments, regexes, and nested `{ ... }` object literals.
 * Called by {@link stepMarkupOpenBrace}.
 *
 * @param text - Joined source text.
 * @param start - Index of the opening `{{`.
 * @param regexCache - Shared per-line failure cache.
 * @returns Offset immediately after `}}`, or `text.length` when unclosed.
 */
function skipVueMustache(
  text: string,
  start: number,
  regexCache: RegexFailureCache,
): number {
  let braceDepth = 0
  for (let cursor = start + 2; cursor < text.length;) {
    const skipped = skipJsToken(text, cursor, regexCache)
    if (skipped !== undefined) {
      cursor = skipped
      continue
    }
    if (isVueMustacheClose(text, cursor, braceDepth)) return cursor + 2
    const ch = text[cursor]
    if (ch === '{') braceDepth++
    else if (ch === '}' && braceDepth > 0) braceDepth--
    cursor++
  }
  return text.length
}

/**
 * Allocates a fresh `'expr'` frame anchored at the opening `{` offset.
 * Called by {@link stepMarkupOpenBrace} and {@link skipAstroBalancedBraces}.
 *
 * @param braceOffset - Index of the opening `{`.
 * @returns New {@link ExprFrame} with empty JSX tag counts.
 */
function createExprFrame(braceOffset: number): ExprFrame {
  return {
    kind: 'expr',
    braceDepth: 1,
    lastTokenEnd: braceOffset,
    jsxTagCounts: new Map(),
  }
}

/**
 * Pushes a `'jsx'` frame onto `state.frames` when inside an active expression/JSX context and increments its enclosing `'expr'` frame's O(1) tag counter.
 * Called by {@link dispatchOpeningTag} and {@link consumeOpeningTag}.
 *
 * @param state - Active markup scan state.
 * @param tagName - Lowercased opening tag name (`''` for `<>`).
 */
function pushJsxFrame(state: MarkupScanState, tagName: string): void {
  const top = state.frames.at(-1)
  if (!top) return
  const expr = top.kind === 'expr' ? top : top.expr
  expr.jsxTagCounts.set(tagName, (expr.jsxTagCounts.get(tagName) ?? 0) + 1)
  state.frames.push({ kind: 'jsx', tagName, expr })
}

/**
 * Pops the top `'jsx'` frame from `state.frames` and decrements its enclosing `'expr'` frame's O(1) tag counter.
 * Called by {@link popJsxFramesForCloseTag} and {@link unwindJsxFramesOnCloseBrace}.
 *
 * @param state - Active markup scan state.
 * @returns Popped {@link JsxFrame}, or `undefined` if the top frame was not `'jsx'`.
 */
function popJsxFrame(state: MarkupScanState): JsxFrame | undefined {
  const popped = state.frames.pop()
  if (popped?.kind !== 'jsx') return undefined
  const counts = popped.expr.jsxTagCounts
  const remaining = (counts.get(popped.tagName) ?? 1) - 1
  if (remaining <= 0) counts.delete(popped.tagName)
  else counts.set(popped.tagName, remaining)
  return popped
}

/**
 * Finds the nearest enclosing `'jsx'` frame matching `tagName` above the innermost `'expr'` frame, returning `-1` in O(1) when the enclosing `'expr'` frame tracks zero open instances of `tagName`.
 * Called by {@link popJsxFramesForCloseTag}.
 *
 * @param frames - Active markup/expression frame stack.
 * @param tagName - Lowercased closing tag name (`''` for `</>`).
 * @returns Stack index of the matching `'jsx'` frame, or `-1`.
 */
function findMatchingJsxFrame(
  frames: readonly MarkupFrame[],
  tagName: string,
): number {
  const top = frames.at(-1)
  if (top?.kind !== 'jsx') return -1
  if ((top.expr.jsxTagCounts.get(tagName) ?? 0) === 0) return -1
  for (let index = frames.length - 1; index >= 0; index--) {
    const frame = frames[index]!
    if (frame.kind === 'expr') return -1
    if (frame.tagName === tagName) return index
  }
  return -1
}

/**
 * Pops active `'jsx'` frames up to the matching closing tag, releasing any leaked `<template>` depth and refreshing an exposed `'expr'` frame's `lastTokenEnd` to the closing `>` offset so later JSX checks stay O(1).
 * Called by {@link consumeClosingTag}.
 *
 * @param state - Active markup scan state.
 * @param tagName - Lowercased closing tag name (`''` for `</>`).
 */
function popJsxFramesForCloseTag(
  state: MarkupScanState,
  tagName: string,
): void {
  const matchIndex = findMatchingJsxFrame(state.frames, tagName)
  if (matchIndex < 0) return
  while (state.frames.length > matchIndex + 1) {
    const skipped = popJsxFrame(state)
    if (skipped?.tagName === 'template')
      state.templateDepth = Math.max(0, state.templateDepth - 1)
  }
  popJsxFrame(state)
  const exposed = state.frames.at(-1)
  if (exposed?.kind === 'expr') exposed.lastTokenEnd = state.cursor - 1
}

/**
 * Consumes one closing `}` inside an active `'expr'` frame, popping the frame when its brace depth returns to zero.
 * Called by {@link stepExprChar} and {@link unwindJsxFramesOnCloseBrace}.
 *
 * @param state - Active markup scan state.
 * @param frame - Innermost active `'expr'` frame.
 */
function closeExprBrace(state: MarkupScanState, frame: ExprFrame): void {
  frame.braceDepth -= 1
  if (frame.braceDepth === 0) state.frames.pop()
  else frame.lastTokenEnd = state.cursor
  state.cursor += 1
}

/**
 * Recovers from a bare `}` encountered inside an unclosed JSX element within `{ ... }` by unwinding unclosed `'jsx'` frames back to the enclosing `'expr'` frame and closing that brace.
 * Called by {@link stepMarkupMode}.
 *
 * @param state - Active markup scan state.
 */
function unwindJsxFramesOnCloseBrace(state: MarkupScanState): void {
  while (state.frames.length > 0) {
    const top = state.frames.at(-1)!
    if (top.kind === 'expr') {
      closeExprBrace(state, top)
      return
    }
    popJsxFrame(state)
    if (top.tagName === 'template')
      state.templateDepth = Math.max(0, state.templateDepth - 1)
  }
  state.cursor += 1
}

/**
 * Validates and advances past a closing HTML/JSX tag (`</name>` or `</>`), advancing only by 1 on non-closing sequences such as `</*` or `</template+b}`.
 * Called by {@link stepMarkupLt}.
 *
 * @param state - Active markup scan state.
 */
function consumeClosingTag(state: MarkupScanState): void {
  HTML_CLOSING_TAG.lastIndex = state.cursor
  const match = HTML_CLOSING_TAG.exec(state.text)
  if (!match) {
    state.cursor += 1
    return
  }
  const tagName = (match[1] ?? '').toLowerCase()
  state.cursor = HTML_CLOSING_TAG.lastIndex
  if (tagName === 'template' && state.templateDepth > 0)
    state.templateDepth -= 1
  if (state.frames.at(-1)?.kind === 'jsx')
    popJsxFramesForCloseTag(state, tagName)
}

/**
 * Computes the next nested Astro JSX attribute-expression depth, or `-1` when JSX prop scanning does not apply or hits {@link MAX_JSX_PROP_DEPTH}.
 * Called by {@link consumeOpeningTag}.
 *
 * @param state - Active markup scan state.
 * @returns Next JSX prop depth, or `-1`.
 */
function nextAstroPropDepth(state: MarkupScanState): number {
  return state.fileKind === 'astro' && state.jsxPropDepth < MAX_JSX_PROP_DEPTH
    ? state.jsxPropDepth + 1
    : -1
}

/**
 * Applies tag-specific handling (`<style>`/`<textarea>`/`<title>`, `<script>`, `<template>`, or ordinary/JSX element) once {@link consumeOpeningTag} has located a complete opening tag.
 * Called by {@link consumeOpeningTag}.
 *
 * @param state - Active markup scan state.
 * @param tagName - Lowercased tag name.
 * @param afterName - Offset immediately after the tag name.
 * @param openEnd - Offset immediately after `>`.
 * @param selfClosing - Whether the tag ends in `/>`.
 */
function dispatchOpeningTag(
  state: MarkupScanState,
  tagName: string,
  afterName: number,
  openEnd: number,
  selfClosing: boolean,
): void {
  if (selfClosing) {
    state.cursor = openEnd
    return
  }
  if (RAW_TEXT_TAGS.has(tagName)) {
    state.cursor = skipRawTextElement(state.text, openEnd, tagName)
    return
  }
  if (tagName === 'script') {
    state.cursor = consumeScriptElement(
      state.text,
      state.lineStarts,
      state.text.slice(afterName, openEnd - 1),
      openEnd,
      state.extractScripts && state.templateDepth === 0,
      state.blocks,
      state.regexCache,
    )
    return
  }
  if (tagName === 'template') state.templateDepth += 1
  if (state.frames.length > 0 && !HTML_VOID_TAGS.has(tagName))
    pushJsxFrame(state, tagName)
  state.cursor = openEnd
}

/**
 * Dispatches one opening HTML or JSX tag (including `<>` fragments) at `state.cursor` and advances the cursor cleanly in linear time.
 * Called by {@link stepMarkupLt} and {@link stepExprLt}.
 *
 * @param state - Active markup scan state.
 */
function consumeOpeningTag(state: MarkupScanState): void {
  const { text } = state
  const lt = state.cursor
  if (text[lt + 1] === '>') {
    pushJsxFrame(state, '')
    state.cursor = lt + 2
    return
  }
  const tagName = readHtmlTagName(text, lt + 1)
  const afterName = lt + 1 + tagName.length
  if (!tagName || !isTagNameBoundary(text[afterName])) {
    state.cursor = lt + 1
    return
  }
  const open = findOpeningTagEnd(
    text,
    afterName,
    state.regexCache,
    nextAstroPropDepth(state),
  )
  if (open.kind === 'eof') {
    state.cursor = text.length
    return
  }
  if (open.kind === 'interrupted') {
    state.cursor = open.nextLt
    return
  }
  dispatchOpeningTag(
    state,
    tagName,
    afterName,
    open.end,
    isSelfClosingTag(text, lt, open.end),
  )
}

/**
 * Handles `<` in markup mode (HTML comment, `<![CDATA[...]]>`, closing tag, or opening tag).
 * Called by {@link stepMarkupMode}.
 *
 * @param state - Active markup scan state.
 */
function stepMarkupLt(state: MarkupScanState): void {
  const skipped = skipMarkupCommentOrCdata(state.text, state.cursor)
  if (skipped !== undefined) {
    state.cursor = skipped
    return
  }
  if (state.text[state.cursor + 1] === '/') {
    consumeClosingTag(state)
    return
  }
  consumeOpeningTag(state)
}

/**
 * Handles `{` in markup mode: Vue `{{ ... }}` inside `<template>`, Svelte `{/block}` closers, and Svelte/Astro `{ ... }` expressions.
 * Called by {@link stepMarkupMode}.
 *
 * @param state - Active markup scan state.
 */
function stepMarkupOpenBrace(state: MarkupScanState): void {
  const { text, cursor, fileKind } = state
  if (fileKind === 'vue') {
    state.cursor =
      state.templateDepth > 0 && text[cursor + 1] === '{'
        ? skipVueMustache(text, cursor, state.regexCache)
        : cursor + 1
    return
  }
  // Svelte closing blocks (`{/if}`, `{/each}`, `{/snippet}`) start with `{/` which is not a JS regex literal.
  if (fileKind === 'svelte') {
    SVELTE_CLOSING_BLOCK.lastIndex = cursor
    if (SVELTE_CLOSING_BLOCK.exec(text)) {
      state.cursor = SVELTE_CLOSING_BLOCK.lastIndex
      return
    }
  }
  state.frames.push(createExprFrame(cursor))
  state.cursor = cursor + 1
}

/**
 * Advances one step while scanning HTML or JSX child markup.
 * Called by {@link stepMarkupScan}.
 *
 * @param state - Active markup scan state.
 */
function stepMarkupMode(state: MarkupScanState): void {
  const ch = state.text[state.cursor]
  if (ch === '<') {
    stepMarkupLt(state)
    return
  }
  if (ch === '{') {
    stepMarkupOpenBrace(state)
    return
  }
  if (ch === '}' && state.frames.length > 0) {
    unwindJsxFramesOnCloseBrace(state)
    return
  }
  state.cursor += 1
}

/**
 * Handles `<` in expression-start position inside Astro `{ ... }` expressions so JSX elements (including `<script is:inline>` and `<p>It's fine</p>`) enter markup mode without confusing JS comparisons.
 * Called by {@link stepExprChar}.
 *
 * @param state - Active markup scan state.
 * @param frame - Active `'expr'` frame.
 */
function stepExprLt(state: MarkupScanState, frame: ExprFrame): void {
  const { text, cursor } = state
  const skipped = skipMarkupCommentOrCdata(text, cursor)
  if (skipped !== undefined) {
    frame.lastTokenEnd = skipped - 1
    state.cursor = skipped
    return
  }
  if (text[cursor + 1] === '/') {
    frame.lastTokenEnd = cursor
    state.cursor = cursor + 1
    return
  }
  const start = cursor
  consumeOpeningTag(state)
  if (state.frames.at(-1) === frame && state.cursor > start)
    frame.lastTokenEnd = state.cursor - 1
}

/**
 * Handles one non-comment, non-literal character inside an active `{ ... }` expression frame.
 * Only Astro expressions enter JSX tag mode on `<`; Svelte expressions keep `<string>` angle-bracket TypeScript casts in JS expression mode.
 * Called by {@link stepExprMode}.
 *
 * @param state - Active markup scan state.
 * @param frame - Active `'expr'` frame.
 */
function stepExprChar(state: MarkupScanState, frame: ExprFrame): void {
  const { text, cursor } = state
  const ch = text[cursor]
  if (ch === '{') {
    frame.braceDepth += 1
    frame.lastTokenEnd = cursor
    state.cursor = cursor + 1
    return
  }
  if (ch === '}') {
    closeExprBrace(state, frame)
    return
  }
  if (
    ch === '<' &&
    state.fileKind === 'astro' &&
    canStartRegexAt(text, frame.lastTokenEnd + 1)
  ) {
    stepExprLt(state, frame)
    return
  }
  if (!isHtmlWhitespace(ch)) frame.lastTokenEnd = cursor
  state.cursor = cursor + 1
}

/**
 * Advances one step while scanning a JS/JSX `{ ... }` expression embedded in Svelte or Astro markup.
 * Called by {@link stepMarkupScan}.
 *
 * @param state - Active markup scan state.
 * @param frame - Active `'expr'` frame.
 */
function stepExprMode(state: MarkupScanState, frame: ExprFrame): void {
  const { text, cursor } = state
  const commentEnd = skipJsComment(text, cursor)
  if (commentEnd !== undefined) {
    state.cursor = commentEnd
    return
  }
  const literalEnd = skipJsLiteralOrRegex(text, cursor, state.regexCache)
  if (literalEnd !== undefined) {
    frame.lastTokenEnd = literalEnd - 1
    state.cursor = literalEnd
    return
  }
  stepExprChar(state, frame)
}

/**
 * Advances one markup or `{ ... }` expression step on `state`.
 * Called by {@link extractScriptTagBlocks} and {@link skipAstroBalancedBraces}.
 *
 * @param state - Active markup scan state.
 */
function stepMarkupScan(state: MarkupScanState): void {
  const top = state.frames.at(-1)
  if (top?.kind === 'expr') stepExprMode(state, top)
  else stepMarkupMode(state)
}

/**
 * Advances past a balanced `{ ... }` Astro attribute expression while honoring embedded JSX elements and fragments (such as `header={<div>It's fine</div>}` or `text={<span>api/*</span>}`) so child text apostrophes or globs do not swallow `}` and following `<script>` blocks.
 * Called by {@link skipTagDelimitedValue}.
 *
 * @param text - Joined source text.
 * @param start - Index of the opening `{`.
 * @param regexCache - Shared per-line failure cache.
 * @param jsxPropDepth - Current nested JSX prop recursion depth.
 * @returns Offset immediately after the matching `}`, or `text.length` when unclosed.
 */
function skipAstroBalancedBraces(
  text: string,
  start: number,
  regexCache: RegexFailureCache,
  jsxPropDepth: number,
): number {
  const state: MarkupScanState = {
    text,
    lineStarts: [],
    fileKind: 'astro',
    regexCache,
    blocks: [],
    frames: [createExprFrame(start)],
    extractScripts: false,
    jsxPropDepth,
    cursor: start + 1,
    templateDepth: 0,
  }
  while (state.cursor < text.length && state.frames.length > 0)
    stepMarkupScan(state)
  return state.cursor
}

/**
 * Scans SFC markup from `scanStartOffset` for executable `<script>` blocks while skipping HTML comments, `<![CDATA[...]]>`, raw-text/RCDATA elements (`<style>`, `<textarea>`, `<title>`), `<template>` blocks, and JS literals inside `{...}`/`{{...}}` expressions in strictly linear O(n) time.
 * Called by {@link extractComponentScriptBlocks}.
 *
 * @param text - Joined source text.
 * @param lineStarts - Starting character offsets from {@link buildLineStarts}.
 * @param scanStartOffset - Offset after any Astro frontmatter fence (0 for `.svelte` and `.vue`).
 * @param fileKind - Component dialect (`svelte`, `vue`, or `astro`).
 * @param regexCache - Shared per-line failure cache.
 * @returns Executable `<script>` blocks in source order.
 */
function extractScriptTagBlocks(
  text: string,
  lineStarts: readonly number[],
  scanStartOffset: number,
  fileKind: ComponentFileKind,
  regexCache: RegexFailureCache,
): ComponentScriptBlock[] {
  const state: MarkupScanState = {
    text,
    lineStarts,
    fileKind,
    regexCache,
    blocks: [],
    frames: [],
    extractScripts: true,
    jsxPropDepth: 0,
    cursor: scanStartOffset,
    templateDepth: 0,
  }
  while (state.cursor < text.length) stepMarkupScan(state)
  return state.blocks
}

/**
 * Maps a validated SFC path extension to its component dialect.
 * Called by {@link extractComponentScriptBlocks}.
 *
 * @param path - Component source path.
 * @returns `'astro'`, `'vue'`, or `'svelte'`.
 */
function componentFileKind(path: string): ComponentFileKind {
  const ext = extname(path.toLowerCase())
  if (ext === '.astro') return 'astro'
  if (ext === '.vue') return 'vue'
  return 'svelte'
}

/**
 * Extracts executable script blocks from a `.svelte`, `.vue`, or `.astro` single-file component while strictly preserving original 0-based physical line indices (`startLine`..`endLine`).
 *
 * Supports Svelte `<script>` / `<script module>` / `<script context="module">` / `<script lang="ts">`, Vue `<script>` / `<script setup>` / `<script lang="ts">`, and Astro leading `--- ... ---` frontmatter plus `<script>` blocks.
 * Ignores HTML comments, `<![CDATA[...]]>`, `<style>`, `<textarea>`, `<title>`, `<template>` markup, external `<script src="...">`, and non-JS `<script type="application/ld+json">` data scripts.
 * For non-component paths, returns one whole-file block covering every line unchanged.
 *
 * @param lines - Complete source lines of the file, indexed from zero.
 * @param path - File path whose extension selects SFC extraction (`.svelte`, `.vue`, `.astro`).
 * @returns Ordered executable script blocks, each carrying exact 0-based physical `startLine` and `endLine`.
 *
 * @example
 * ```ts
 * extractComponentScriptBlocks(
 *   ['---', 'export function load() {', '  return 1', '}', '---', '<main />'],
 *   'src/pages/index.astro',
 * )
 * // => [{ kind: 'frontmatter', startLine: 1, endLine: 3, lines: ['export function load() {', '  return 1', '}'] }]
 * ```
 */
export function extractComponentScriptBlocks(
  lines: readonly string[],
  path: string,
): ComponentScriptBlock[] {
  if (!lines.length) return []
  if (!isComponentSourcePath(path)) {
    return [
      {
        kind: 'script',
        startLine: 0,
        endLine: lines.length - 1,
        lines: [...lines],
      },
    ]
  }
  const text = lines.join('\n')
  const lineStarts = buildLineStarts(lines)
  const fileKind = componentFileKind(path)
  const regexCache = createRegexFailureCache()
  const blocks: ComponentScriptBlock[] = []
  let scanStartOffset = 0
  if (fileKind === 'astro') {
    const frontmatter = extractAstroFrontmatter(
      lines,
      text,
      lineStarts,
      regexCache,
    )
    if (frontmatter.block) blocks.push(frontmatter.block)
    scanStartOffset = frontmatter.scanStartOffset
  }
  blocks.push(
    ...extractScriptTagBlocks(
      text,
      lineStarts,
      scanStartOffset,
      fileKind,
      regexCache,
    ),
  )
  return blocks
}

/**
 * Resolves an optional {@link ComponentScriptScope} into pre-extracted blocks for an SFC source, or `undefined` when the file is not an SFC.
 * Called by {@link codeUnitOfLine}, {@link longDeclarationHeadOfLine}, and {@link enclosingLongDeclarationOf}.
 *
 * @param lines - Complete physical source lines.
 * @param scope - Optional file path or pre-extracted blocks.
 * @returns Extracted script blocks for an SFC, or `undefined` for non-SFC sources.
 *
 * @example
 * ```ts
 * resolveComponentScriptBlocks(['<script>export const x = 1</script>'], 'App.svelte')
 * // => [{ kind: 'script', startLine: 0, endLine: 0, lines: ['export const x = 1'] }]
 * ```
 */
export function resolveComponentScriptBlocks(
  lines: readonly string[],
  scope: ComponentScriptScope | undefined,
): readonly ComponentScriptBlock[] | undefined {
  if (scope === undefined) return undefined
  if (typeof scope !== 'string') return scope
  return isComponentSourcePath(scope)
    ? extractComponentScriptBlocks(lines, scope)
    : undefined
}

/**
 * Flattens extracted component script blocks into 1-based physical line records so callers can inspect declarations or imports without shifting citation line numbers.
 * Called by {@link declaredNamesOf} and tests verifying exact 1-based physical line alignment.
 *
 * @param lines - Complete source lines of the file, indexed from zero.
 * @param path - File path whose extension selects SFC extraction (`.svelte`, `.vue`, `.astro`).
 * @returns Executable script lines in source order with exact 1-based `line` and 0-based `index`.
 *
 * @example
 * ```ts
 * componentScriptLines(['<template><div>hi</div></template>', '<script>', 'export function run() {}', '</script>'], 'App.vue')
 * // => [{ line: 3, index: 2, text: 'export function run() {}' }]
 * ```
 */
export function componentScriptLines(
  lines: readonly string[],
  path: string,
): ComponentScriptLine[] {
  const result: ComponentScriptLine[] = []
  for (const block of extractComponentScriptBlocks(lines, path)) {
    for (let offset = 0; offset < block.lines.length; offset++) {
      const index = block.startLine + offset
      result.push({ line: index + 1, index, text: block.lines[offset]! })
    }
  }
  return result
}

/**
 * Maps each 0-based physical line index belonging to an executable script block to its extracted script text segments (supporting multiple inline `<script>` elements on one physical line).
 * Called by {@link selectWikiSourceLines} so template lines never receive declaration priority bonuses while keeping exact physical indices.
 *
 * @param blocks - Pre-extracted script blocks from {@link extractComponentScriptBlocks}.
 * @returns Map from 0-based physical line index to script text segments on that line.
 *
 * @example
 * ```ts
 * componentScriptTextsByLine(extractComponentScriptBlocks(['<template>function fake() {}</template>', '<script>function real() {}</script>'], 'App.vue'))
 * // => Map { 1 => ['function real() {}'] }
 * ```
 */
export function componentScriptTextsByLine(
  blocks: readonly ComponentScriptBlock[],
): ReadonlyMap<number, readonly string[]> {
  const byLine = new Map<number, string[]>()
  for (const block of blocks) {
    for (let offset = 0; offset < block.lines.length; offset++) {
      const index = block.startLine + offset
      const existing = byLine.get(index)
      if (existing) existing.push(block.lines[offset]!)
      else byLine.set(index, [block.lines[offset]!])
    }
  }
  return byLine
}
