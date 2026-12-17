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

const SCRIPT_TYPE_ATTRIBUTE =
  /(?:^|[\s/])type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i

const HTML_TAG_NAME = /[A-Za-z][A-Za-z0-9:_-]*/y
const SINGLE_LINE_REGEX_LITERAL =
  /\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\r\n])*\]|[^/\\\r\n[])+\//y

/** Keywords that can directly precede a JavaScript regular expression literal (`return /'/`, `typeof /a/`). */
const REGEX_PREFIX_KEYWORDS: ReadonlySet<string> = new Set([
  'return',
  'case',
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

type OpeningTagScan =
  | { kind: 'tag'; end: number }
  | { kind: 'interrupted'; nextLt: number }
  | { kind: 'eof' }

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
 * Skips a single- or double-quoted JS string literal starting at `start`, stopping at an unescaped newline so an unclosed quote cannot swallow later lines.
 * Called by {@link skipJsToken} and {@link stepTemplateExpression}.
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
      index++
      continue
    }
    if (ch === quote) return index + 1
    if (ch === '\n') return index
  }
  return text.length
}

/**
 * Skips a `//` line comment or `/* ... *\/` block comment starting at `index`.
 * Called by {@link skipJsToken} and {@link stepTemplateExpression}.
 *
 * @param text - Joined source text.
 * @param index - Index of the leading `/`.
 * @returns Index immediately after the comment, or `undefined` when `index` does not begin a comment.
 */
function skipJsComment(text: string, index: number): number | undefined {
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
 * Tells whether the `/` at `index` sits in a token position that can open a JavaScript regular expression literal rather than division.
 * Called by {@link skipRegexLiteral}.
 *
 * @param text - Joined source text.
 * @param index - Index of the candidate `/`.
 * @returns `true` when the preceding token allows a regex literal.
 */
function canStartRegexAt(text: string, index: number): boolean {
  let back = index - 1
  while (back >= 0 && (text[back] === ' ' || text[back] === '\t')) back--
  if (back < 0) return true
  const prev = text[back]!
  if (REGEX_PREFIX_PUNCTUATION.has(prev)) return true
  if (!/[A-Za-z_$]/.test(prev)) return false
  let wordStart = back
  while (wordStart > 0 && /[\w$]/.test(text[wordStart - 1]!)) wordStart--
  return REGEX_PREFIX_KEYWORDS.has(text.slice(wordStart, back + 1))
}

/**
 * Skips a single-line JS regular expression literal starting at `index` so quotes or backticks inside `/.../` (such as `` /`/ ``) cannot start strings or templates.
 * Called by {@link skipJsToken}.
 *
 * @param text - Joined source text.
 * @param index - Index of the opening `/`.
 * @returns Index immediately after the closing `/`, or `undefined` when no regex literal closes on the same line.
 */
function skipRegexLiteral(text: string, index: number): number | undefined {
  if (text[index] !== '/' || !canStartRegexAt(text, index)) return undefined
  SINGLE_LINE_REGEX_LITERAL.lastIndex = index
  return SINGLE_LINE_REGEX_LITERAL.exec(text)
    ? SINGLE_LINE_REGEX_LITERAL.lastIndex
    : undefined
}

/**
 * Skips a JS line/block comment or single-line regex literal starting at `/`.
 * Called by {@link skipJsToken} and {@link stepTemplateExpression}.
 *
 * @param text - Joined source text.
 * @param index - Index of `/`.
 * @returns Index after the comment or regex literal, or `undefined` when `/` is division.
 */
function skipJsSlashToken(text: string, index: number): number | undefined {
  if (text[index] !== '/') return undefined
  return skipJsComment(text, index) ?? skipRegexLiteral(text, index)
}

/**
 * Advances one step inside the expression body `${ ... }` of a template literal.
 * Called by {@link skipTemplateLiteral}.
 *
 * @param text - Joined source text.
 * @param index - Current cursor index inside `${ ... }`.
 * @param exprBraceDepths - Stack of active `${ ... }` brace depths.
 * @returns Next cursor index and whether execution returned to template-text mode.
 */
function stepTemplateExpression(
  text: string,
  index: number,
  exprBraceDepths: number[],
): { nextIndex: number; inTemplate: boolean } {
  const ch = text[index]!
  if (ch === "'" || ch === '"')
    return { nextIndex: skipQuotedString(text, index, ch), inTemplate: false }
  const slashEnd = skipJsSlashToken(text, index)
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
 * Skips a JS template literal starting at `start`, handling nested `${ ... }` expressions and nested backticks in linear time.
 * Called by {@link skipJsToken}.
 *
 * @param text - Joined source text.
 * @param start - Index of the opening backtick.
 * @returns Index immediately after the closing backtick, or EOF when unclosed.
 */
function skipTemplateLiteral(text: string, start: number): number {
  const exprBraceDepths: number[] = []
  let inTemplate = true
  let index = start + 1
  while (index < text.length) {
    if (!inTemplate) {
      const step = stepTemplateExpression(text, index, exprBraceDepths)
      index = step.nextIndex
      inTemplate = step.inTemplate
      continue
    }
    const ch = text[index]
    if (ch === '\\') {
      index += 2
      continue
    }
    if (ch === '`') {
      if (exprBraceDepths.length === 0) return index + 1
      inTemplate = false
      index++
      continue
    }
    if (ch === '$' && text[index + 1] === '{') {
      exprBraceDepths.push(1)
      inTemplate = false
      index += 2
      continue
    }
    index++
  }
  return text.length
}

/**
 * Skips a JS string literal, template literal, line/block comment, or regex literal starting at `index`.
 * Called by {@link extractAstroFrontmatter}, {@link findScriptBlockClose}, and {@link skipBalancedBraces}.
 *
 * @param text - Joined source text.
 * @param index - Current cursor position.
 * @returns Index after the skipped token, or `undefined` when `text[index]` does not start one.
 */
function skipJsToken(text: string, index: number): number | undefined {
  const ch = text[index]
  if (ch === "'" || ch === '"') return skipQuotedString(text, index, ch)
  if (ch === '`') return skipTemplateLiteral(text, index)
  return skipJsSlashToken(text, index)
}

/**
 * Tells whether the line beginning at `lineStart` is a standalone Astro `---` frontmatter fence.
 * Called by {@link extractAstroFrontmatter}.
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
 * Finds the first non-blank physical line index in an Astro file, stripping an optional UTF-8 BOM on line 0.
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
    if (!raw.trim()) continue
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
 * @returns The extracted frontmatter block (if non-empty) and the character offset where template/`<script>` scanning begins.
 */
function extractAstroFrontmatter(
  lines: readonly string[],
  text: string,
  lineStarts: readonly number[],
): { block?: ComponentScriptBlock; scanStartOffset: number } {
  const openLine = astroFrontmatterOpenLine(lines)
  if (openLine === undefined) return { scanStartOffset: 0 }
  if (openLine + 1 >= lines.length) return { scanStartOffset: text.length }
  const contentStart = lineStarts[openLine + 1]!
  for (let cursor = contentStart; cursor < text.length;) {
    // Only a `---` at the start of a line outside strings, templates, regexes, and comments closes frontmatter.
    if (
      (cursor === contentStart || text[cursor - 1] === '\n') &&
      isAstroFenceLineAt(text, cursor)
    ) {
      const closeLine = lineIndexAtOffset(lineStarts, cursor)
      const scanStartOffset =
        closeLine + 1 < lines.length ? lineStarts[closeLine + 1]! : text.length
      return {
        block: buildFrontmatterBlock(lines, openLine + 1, closeLine - 1),
        scanStartOffset,
      }
    }
    cursor = skipJsToken(text, cursor) ?? cursor + 1
  }
  // An unclosed Astro frontmatter fence runs cleanly to EOF without double-scanning.
  return {
    block: buildFrontmatterBlock(lines, openLine + 1, lines.length - 1),
    scanStartOffset: text.length,
  }
}

/**
 * Reads a lowercased ASCII HTML tag name immediately after `<` or `</`.
 * Called by {@link consumeClosingTag} and {@link consumeOpeningTag}.
 *
 * @param text - Joined source text.
 * @param start - Index immediately after `<` or `</`.
 * @returns Tag name in lowercase, or `''` when `start` does not begin a tag name.
 */
function readHtmlTagName(text: string, start: number): string {
  HTML_TAG_NAME.lastIndex = start
  const match = HTML_TAG_NAME.exec(text)
  return match ? match[0].toLowerCase() : ''
}

/**
 * Checks whether the character immediately following an HTML tag name is a legal delimiter (whitespace, `/`, or `>`).
 * Called by {@link consumeOpeningTag}.
 *
 * @param ch - Character right after the tag name, or `undefined` at EOF.
 * @returns `true` for whitespace, `/`, or `>`.
 */
function isTagNameBoundary(ch: string | undefined): boolean {
  return (
    ch === '>' ||
    ch === '/' ||
    ch === ' ' ||
    ch === '\t' ||
    ch === '\n' ||
    ch === '\r'
  )
}

/**
 * Advances past a balanced `{ ... }` attribute expression inside an opening Svelte/Astro/Vue tag, respecting JS strings and comments inside the braces.
 * Called by {@link findOpeningTagEnd}.
 *
 * @param text - Joined source text.
 * @param start - Index of the opening `{`.
 * @returns Index immediately after the matching `}`, or EOF when unclosed.
 */
function skipBalancedBraces(text: string, start: number): number {
  let depth = 1
  for (let cursor = start + 1; cursor < text.length;) {
    const skipped = skipJsToken(text, cursor)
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
 * Tells whether a quote at `quoteIndex` opens an HTML attribute value (preceded by `=`, ignoring ASCII whitespace) rather than prose punctuation such as an apostrophe in `It's`.
 * Called by {@link findOpeningTagEnd}.
 *
 * @param text - Joined source text.
 * @param quoteIndex - Index of `"` or `'`.
 * @returns `true` when `=` precedes the quote.
 */
function isAttributeQuoteStart(text: string, quoteIndex: number): boolean {
  let back = quoteIndex - 1
  while (
    back >= 0 &&
    (text[back] === ' ' ||
      text[back] === '\t' ||
      text[back] === '\n' ||
      text[back] === '\r')
  )
    back--
  return back >= 0 && text[back] === '='
}

/**
 * Skips a `=`-preceded quoted attribute value or balanced `{ ... }` expression inside an opening HTML tag.
 * Returns `-1` for an unclosed attribute quote and `undefined` when `cursor` does not start a delimited attribute value.
 * Called by {@link findOpeningTagEnd}.
 *
 * @param text - Joined source text.
 * @param cursor - Candidate attribute value start index.
 * @returns Next offset after the value, `-1` on unclosed quote, or `undefined`.
 */
function skipTagDelimitedValue(
  text: string,
  cursor: number,
): number | undefined {
  const ch = text[cursor]
  if (ch === '{') return skipBalancedBraces(text, cursor)
  if ((ch === '"' || ch === "'") && isAttributeQuoteStart(text, cursor)) {
    const close = text.indexOf(ch, cursor + 1)
    return close >= 0 ? close + 1 : -1
  }
  return undefined
}

/**
 * Finds the end of an HTML opening tag starting right after its tag name, skipping `=`-preceded quoted attributes (`"..."`, `'...'`) and braced expressions (`{...}`) so `generics="T extends Record<string, any>"` or `on:click={() => a > b}` never end the tag early, while a comparison like `{a<b && ok} It's` stops at bare `}` or unquoted `<` instead of swallowing later `<script>` blocks.
 * Never backtracks: an unquoted `<` or bare `}` stops and yields `nextLt` so scans remain strictly linear O(n).
 * Called by {@link consumeOpeningTag}.
 *
 * @param text - Joined source text.
 * @param start - Index immediately after the tag name.
 * @returns Tag end offset, interrupting offset, or EOF.
 */
function findOpeningTagEnd(text: string, start: number): OpeningTagScan {
  for (let cursor = start; cursor < text.length;) {
    const skipped = skipTagDelimitedValue(text, cursor)
    if (skipped === -1) return { kind: 'eof' }
    if (skipped !== undefined) {
      cursor = skipped
      continue
    }
    const ch = text[cursor]
    if (ch === '>') return { kind: 'tag', end: cursor + 1 }
    if (ch === '<') return { kind: 'interrupted', nextLt: cursor }
    if (ch === '}') return { kind: 'interrupted', nextLt: cursor + 1 }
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
  while (
    cursor > tagStart &&
    (text[cursor] === ' ' ||
      text[cursor] === '\t' ||
      text[cursor] === '\n' ||
      text[cursor] === '\r')
  )
    cursor--
  return text[cursor] === '/'
}

/**
 * Checks whether a `<script>` tag's attributes permit executable JS/TS (rejecting data scripts such as `type="application/ld+json"` or `type="importmap"`).
 * Called by {@link consumeScriptElement}.
 *
 * @param attributes - Raw attribute slice between `<script` and `>`.
 * @returns `true` when the tag holds JS/TS script code.
 */
function isExecutableScriptAttributes(attributes: string): boolean {
  const match = SCRIPT_TYPE_ATTRIBUTE.exec(attributes)
  if (!match) return true
  const rawType = (match[1] ?? match[2] ?? match[3] ?? '')
    .split(';')[0]!
    .trim()
    .toLowerCase()
  return EXECUTABLE_SCRIPT_TYPES.has(rawType)
}

/**
 * Checks whether `text` at `index` starts a closing tag `</<tagName>` followed by optional whitespace and `>`.
 * Called by {@link findScriptBlockClose} and {@link skipStyleElement}.
 *
 * @param text - Joined source text.
 * @param index - Candidate index of `<`.
 * @param tagName - Lowercased tag name (`script` or `style`).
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
  while (
    text[cursor] === ' ' ||
    text[cursor] === '\t' ||
    text[cursor] === '\n' ||
    text[cursor] === '\r'
  )
    cursor++
  return text[cursor] === '>' ? cursor + 1 : undefined
}

/**
 * Finds the matching `</script>` closing tag starting from `contentStart`, ignoring `</script>` inside JS strings, backticks, regexes, and comments.
 * Called by {@link consumeScriptElement}.
 *
 * @param text - Joined source text.
 * @param contentStart - Index immediately after `<script ...>`.
 * @returns Exclusive end of script content and cursor offset after `</script>` (both `text.length` when unclosed).
 */
function findScriptBlockClose(
  text: string,
  contentStart: number,
): { contentEnd: number; afterTag: number } {
  for (let cursor = contentStart; cursor < text.length;) {
    const skipped = skipJsToken(text, cursor)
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
 * Skips a raw `<style>` element's body up to its matching `</style>` closing tag in linear time.
 * Called by {@link consumeOpeningTag}.
 *
 * @param text - Joined source text.
 * @param contentStart - Index immediately after `<style ...>`.
 * @returns Offset immediately after `</style>`, or `text.length` when unclosed.
 */
function skipStyleElement(text: string, contentStart: number): number {
  let cursor = contentStart
  while (cursor < text.length) {
    const nextLt = text.indexOf('</', cursor)
    if (nextLt < 0) return text.length
    const closeEnd = closingTagEndAt(text, nextLt, 'style')
    if (closeEnd !== undefined) return closeEnd
    cursor = nextLt + 2
  }
  return text.length
}

/**
 * Converts a script content span `[contentStart, contentEnd)` in `lines.join('\n')` into a {@link ComponentScriptBlock} preserving exact 0-based physical line indices.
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
  // Strip the opening `<script>` tag's trailing empty segment while advancing `startLine` by 1 so every remaining line keeps its exact physical index.
  if (rawLines.length > 1 && !rawLines[0]!.trim()) {
    rawLines.shift()
    startLine += 1
  }
  // Strip the closing `</script>` tag's leading indentation segment when the tag sits on its own line.
  if (
    rawLines.length > 1 &&
    !rawLines.at(-1)!.trim() &&
    contentEnd < text.length
  )
    rawLines.pop()
  if (!rawLines.some((line) => line.trim())) return undefined
  return {
    kind: 'script',
    startLine,
    endLine: startLine + rawLines.length - 1,
    lines: rawLines,
  }
}

/**
 * Handles one `<script ...>` opening tag: skips to its JS-aware `</script>` closer and records its physical-line-aligned block when executable.
 * Called by {@link consumeOpeningTag}.
 *
 * @param text - Joined source text.
 * @param lineStarts - Starting character offsets from {@link buildLineStarts}.
 * @param attributes - Raw attribute text between `<script` and `>`.
 * @param openEnd - Index immediately after `<script ...>`.
 * @param blocks - Accumulator for extracted script blocks.
 * @returns Offset immediately after `</script>` (or EOF when unclosed).
 */
function consumeScriptElement(
  text: string,
  lineStarts: readonly number[],
  attributes: string,
  openEnd: number,
  blocks: ComponentScriptBlock[],
): number {
  const { contentEnd, afterTag } = findScriptBlockClose(text, openEnd)
  if (isExecutableScriptAttributes(attributes)) {
    const block = buildScriptBlock(text, lineStarts, openEnd, contentEnd)
    if (block) blocks.push(block)
  }
  return afterTag
}

/**
 * Advances past a closing HTML tag (`</name>`) and updates active `<template>` nesting depth.
 * Called by {@link extractScriptTagBlocks}.
 *
 * @param text - Joined source text.
 * @param lt - Index of `<` in `</...`.
 * @param templateDepth - Current `<template>` nesting depth.
 * @returns Updated cursor offset and `<template>` depth.
 */
function consumeClosingTag(
  text: string,
  lt: number,
  templateDepth: number,
): { nextCursor: number; templateDepth: number } {
  const tagName = readHtmlTagName(text, lt + 2)
  const gt = text.indexOf('>', lt + 2)
  const nextCursor = gt >= 0 ? gt + 1 : text.length
  const nextDepth =
    tagName === 'template' && templateDepth > 0
      ? templateDepth - 1
      : templateDepth
  return { nextCursor, templateDepth: nextDepth }
}

/**
 * Applies tag-specific handling (`<template>`, `<style>`, `<script>`, or ordinary element) once {@link consumeOpeningTag} has located a complete opening tag.
 * Called by {@link consumeOpeningTag}.
 *
 * @param text - Joined source text.
 * @param lineStarts - Starting character offsets from {@link buildLineStarts}.
 * @param tagName - Lowercased tag name.
 * @param afterName - Offset immediately after the tag name.
 * @param openEnd - Offset immediately after `>`.
 * @param selfClosing - Whether the tag ends in `/>`.
 * @param templateDepth - Current `<template>` nesting depth.
 * @param blocks - Accumulator for extracted script blocks.
 * @returns Next cursor offset and updated `<template>` depth.
 */
function dispatchOpeningTag(
  text: string,
  lineStarts: readonly number[],
  tagName: string,
  afterName: number,
  openEnd: number,
  selfClosing: boolean,
  templateDepth: number,
  blocks: ComponentScriptBlock[],
): { nextCursor: number; templateDepth: number } {
  if (selfClosing) return { nextCursor: openEnd, templateDepth }
  if (tagName === 'template')
    return { nextCursor: openEnd, templateDepth: templateDepth + 1 }
  if (tagName === 'style')
    return { nextCursor: skipStyleElement(text, openEnd), templateDepth }
  if (tagName === 'script' && templateDepth === 0)
    return {
      nextCursor: consumeScriptElement(
        text,
        lineStarts,
        text.slice(afterName, openEnd - 1),
        openEnd,
        blocks,
      ),
      templateDepth,
    }
  return { nextCursor: openEnd, templateDepth }
}

/**
 * Dispatches one opening HTML tag at `lt` (`<template>`, `<style>`, `<script>`, or ordinary element) and advances the cursor cleanly in linear time.
 * Called by {@link extractScriptTagBlocks}.
 *
 * @param text - Joined source text.
 * @param lineStarts - Starting character offsets from {@link buildLineStarts}.
 * @param lt - Index of `<`.
 * @param templateDepth - Current `<template>` nesting depth.
 * @param blocks - Accumulator for extracted script blocks.
 * @returns Next cursor offset and updated `<template>` depth.
 */
function consumeOpeningTag(
  text: string,
  lineStarts: readonly number[],
  lt: number,
  templateDepth: number,
  blocks: ComponentScriptBlock[],
): { nextCursor: number; templateDepth: number } {
  const tagName = readHtmlTagName(text, lt + 1)
  const afterName = lt + 1 + tagName.length
  if (!tagName || !isTagNameBoundary(text[afterName]))
    return { nextCursor: lt + 1, templateDepth }
  const open = findOpeningTagEnd(text, afterName)
  if (open.kind === 'eof') return { nextCursor: text.length, templateDepth }
  if (open.kind === 'interrupted')
    return { nextCursor: open.nextLt, templateDepth }
  return dispatchOpeningTag(
    text,
    lineStarts,
    tagName,
    afterName,
    open.end,
    isSelfClosingTag(text, lt, open.end),
    templateDepth,
    blocks,
  )
}

/**
 * Scans SFC markup from `scanStartOffset` for executable `<script>` blocks while skipping HTML comments, `<style>`, and `<template>` blocks in strictly linear O(n) time.
 * Called by {@link extractComponentScriptBlocks}.
 *
 * @param text - Joined source text.
 * @param lineStarts - Starting character offsets from {@link buildLineStarts}.
 * @param scanStartOffset - Offset after any Astro frontmatter fence (0 for `.svelte` and `.vue`).
 * @returns Executable `<script>` blocks in source order.
 */
function extractScriptTagBlocks(
  text: string,
  lineStarts: readonly number[],
  scanStartOffset: number,
): ComponentScriptBlock[] {
  const blocks: ComponentScriptBlock[] = []
  let templateDepth = 0
  let cursor = scanStartOffset
  while (cursor < text.length) {
    const lt = text.indexOf('<', cursor)
    if (lt < 0) break
    if (text.startsWith('<!--', lt)) {
      const commentEnd = text.indexOf('-->', lt + 4)
      cursor = commentEnd >= 0 ? commentEnd + 3 : text.length
      continue
    }
    const step =
      text[lt + 1] === '/'
        ? consumeClosingTag(text, lt, templateDepth)
        : consumeOpeningTag(text, lineStarts, lt, templateDepth, blocks)
    cursor = step.nextCursor
    templateDepth = step.templateDepth
  }
  return blocks
}

/**
 * Extracts executable script blocks from a `.svelte`, `.vue`, or `.astro` single-file component while strictly preserving original 0-based physical line indices (`startLine`..`endLine`).
 *
 * Supports Svelte `<script>` / `<script module>` / `<script context="module">` / `<script lang="ts">`, Vue `<script>` / `<script setup>` / `<script lang="ts">`, and Astro leading `--- ... ---` frontmatter plus `<script>` blocks.
 * Ignores HTML comments, `<style>`, `<template>` markup, and non-JS `<script type="application/ld+json">` data scripts.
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
  const blocks: ComponentScriptBlock[] = []
  let scanStartOffset = 0
  if (extname(path.toLowerCase()) === '.astro') {
    const frontmatter = extractAstroFrontmatter(lines, text, lineStarts)
    if (frontmatter.block) blocks.push(frontmatter.block)
    scanStartOffset = frontmatter.scanStartOffset
  }
  blocks.push(...extractScriptTagBlocks(text, lineStarts, scanStartOffset))
  return blocks
}

/**
 * Resolves an optional {@link ComponentScriptScope} into pre-extracted blocks for an SFC source, or `undefined` when the file is not an SFC.
 * Called by {@link codeUnitOfLine}, {@link longDeclarationHeadOfLine}, and {@link enclosingLongDeclarationOf}.
 *
 * @param lines - Complete physical source lines.
 * @param scope - Optional file path or pre-extracted blocks.
 * @returns Extracted script blocks for an SFC, or `undefined` for non-SFC sources.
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
