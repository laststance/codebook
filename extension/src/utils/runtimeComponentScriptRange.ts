import { extname } from 'node:path'

import { VITE_SFC_EXTENSIONS } from '../constants'
import type { OneBasedColumn, OneBasedLine } from '../domainTypes'

/** 1-based physical line and 1-based UTF-16 column span of a top-level `<script>` or `<style>` block in a `.svelte` or `.vue` file. */
type RuntimeSfcBlock = Readonly<{
  kind: 'script' | 'style'
  tagStartOffset: number
  contentStartOffset: number
  closeTagOffset: number
  tagEndOffset: number
  tagStartLine: number
  tagStartColumn: number
  startLine: OneBasedLine
  startColumn: OneBasedColumn
  endLine: OneBasedLine
  endColumnExclusive: number
  tagEndLine: number
  tagEndColumnExclusive: number
  hasSrcAttr: boolean
}>

/** Result of scanning top-level `<script>` and `<style>` blocks (plus nested `<style>` blocks excluded from breakpoint placement) of a `.svelte` or `.vue` file. */
type RuntimeSfcScan = Readonly<{
  blocks: readonly RuntimeSfcBlock[]
  nestedStyleBlocks: readonly RuntimeSfcBlock[]
  ambiguous: boolean
  reason?: string
}>

/** Allowed source region for one sealed SFC browser stop. */
export type SfcStopRegion =
  | Readonly<{ kind: 'script'; block: RuntimeSfcBlock }>
  | Readonly<{
      kind: 'template'
      forbiddenBlocks: readonly RuntimeSfcBlock[]
      /** Boundary lines of `forbiddenBlocks` that hold zero non-whitespace template content outside those blocks. */
      forbiddenOnlyLines: ReadonlySet<number>
    }>

/** Classification of a declared SFC stop position before breakpoint placement. */
type SfcDeclaredRegionOutcome =
  | SfcStopRegion
  | Readonly<{ kind: 'style'; block: RuntimeSfcBlock }>
  | Readonly<{ kind: 'ambiguous'; reason: string }>

/** Punctuators after which `/` begins a JavaScript regex literal inside an inline expression. */
const EXPR_REGEX_PRECEDING_CHARS = new Set([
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

/** Keywords after which `/` begins a JavaScript regex literal inside an inline expression. */
const EXPR_REGEX_PRECEDING_WORDS = new Set([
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
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
])

/** Maximum nesting depth for mutually recursive JS template literals and `{...}` expressions before refusing as ambiguous (prevents stack overflow on adversarial input within the source byte limit). */
const MAX_JS_EXPR_NESTING = 64

/** Control-statement keywords whose parenthesized header `( ... )` allows a JS regex literal immediately after the closing `)`. */
const EXPR_CONTROL_PAREN_WORDS = new Set(['if', 'while', 'with', 'for'])

/** HTML void elements that never have a closing tag and therefore do not increase Svelte element nesting depth. */
const HTML_VOID_ELEMENTS = new Set([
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

/** HTML block tags that implicitly close an open `<p>` element in HTML5 / Svelte 5 markup. */
const HTML_CLOSES_P = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'dd',
  'details',
  'dialog',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'ul',
])

/** Implicit auto-close rules when opening a tag in Svelte 5 HTML markup: `[tagsToClose, scopeBoundaries]`. */
const IMPLICIT_CLOSE_RULES: Readonly<
  Record<string, readonly [ReadonlySet<string>, ReadonlySet<string>]>
> = {
  li: [new Set(['li']), new Set(['ul', 'ol', 'menu'])],
  dt: [new Set(['dt', 'dd']), new Set(['dl'])],
  dd: [new Set(['dt', 'dd']), new Set(['dl'])],
  option: [new Set(['option']), new Set(['select', 'optgroup'])],
  optgroup: [new Set(['option', 'optgroup']), new Set(['select'])],
  rt: [new Set(['rt', 'rp']), new Set(['ruby'])],
  rp: [new Set(['rt', 'rp']), new Set(['ruby'])],
  tr: [
    new Set(['tr', 'td', 'th']),
    new Set(['table', 'thead', 'tbody', 'tfoot']),
  ],
  td: [new Set(['td', 'th']), new Set(['tr', 'table'])],
  th: [new Set(['td', 'th']), new Set(['tr', 'table'])],
  thead: [
    new Set(['thead', 'tbody', 'tfoot', 'colgroup', 'tr', 'td', 'th']),
    new Set(['table']),
  ],
  tbody: [
    new Set(['thead', 'tbody', 'tfoot', 'colgroup', 'tr', 'td', 'th']),
    new Set(['table']),
  ],
  tfoot: [
    new Set(['thead', 'tbody', 'tfoot', 'colgroup', 'tr', 'td', 'th']),
    new Set(['table']),
  ],
  colgroup: [new Set(['colgroup']), new Set(['table'])],
}

/** Sticky matcher for Svelte template block closing tags (`{/if}`, `{/each}`, `{/await}`, `{/key}`, `{/snippet}`), distinct from leading regex expressions like `{/}/.test(x)`. */
const SVELTE_CLOSING_BLOCK_TAG = /\{\s*\/(?:if|each|await|key|snippet)\s*\}/y

/** Sticky matcher for Svelte template block/directive headers whose expression body starts with `regexAllowed: true`; group 1 holds `#...`, `:...`, or `@...`. */
const SVELTE_OPENING_TAG_HEADER =
  /\{\s*(#(?:if|each|await|key|snippet)|:(?:else\s+if|else|then|catch)|@(?:html|const|debug|render|attach))(?=[\s}])/y

/** Reports whether a path has a Vite-supported SFC extension (`.svelte` or `.vue`, case-insensitive). */
export function isViteSfcPath(path: string | undefined): boolean {
  if (!path) return false
  return VITE_SFC_EXTENSIONS.includes(extname(path).toLowerCase())
}

/** Computes the UTF-16 start offset of every 1-based physical line in `text` (handles LF, CRLF, and CR). */
function computeLineStarts(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1
      starts.push(i + 1)
    } else if (ch === '\n') {
      starts.push(i + 1)
    }
  }
  return starts
}

/** Converts a 0-based UTF-16 offset into a 1-based `{ line, column }` position using precomputed line starts. */
function offsetToLineColumn(
  lineStarts: readonly number[],
  offset: number,
): { line: OneBasedLine; column: OneBasedColumn } {
  let lo = 0
  let hi = lineStarts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (lineStarts[mid]! <= offset) lo = mid
    else hi = mid - 1
  }
  return { line: lo + 1, column: offset - lineStarts[lo]! + 1 }
}

/** Finds the end offset of an HTML comment starting at `<!--`, honoring HTML5 empty comments `<!-->` and `<!--->`. Returns `-1` when unclosed. */
function findHtmlCommentEnd(text: string, commentStart: number): number {
  if (text.startsWith('<!-->', commentStart)) return commentStart + 5
  if (text.startsWith('<!--->', commentStart)) return commentStart + 6
  const endComment = text.indexOf('-->', commentStart + 4)
  return endComment === -1 ? -1 : endComment + 3
}

/** Advances past a backslash escape sequence, consuming full CRLF (`\\\r\n`) line continuations. */
function skipJsEscape(text: string, slashIndex: number): number {
  return (
    slashIndex +
    (text[slashIndex + 1] === '\r' && text[slashIndex + 2] === '\n' ? 3 : 2)
  )
}

/** Advances past a single- or double-quoted JS string (rejecting unescaped newlines while honoring `\\\r\n` continuations). Returns offset after closing quote or `-1` when unclosed. */
function skipSimpleQuotedString(
  text: string,
  index: number,
  quote: "'" | '"',
): number {
  let i = index + 1
  while (i < text.length) {
    const ch = text[i]!
    if (ch === '\\') {
      i = skipJsEscape(text, i)
      continue
    }
    if (ch === '\n' || ch === '\r') return -1
    if (ch === quote) return i + 1
    i += 1
  }
  return -1
}

/** Advances past a JS backtick template literal (including bounded nested `${...}` interpolations). Returns offset after closing backtick or `-1` when unclosed or over nesting cap. */
function skipTemplateLiteral(
  text: string,
  index: number,
  nestDepth: number,
): number {
  let i = index + 1
  while (i < text.length) {
    const ch = text[i]!
    if (ch === '\\') {
      i = skipJsEscape(text, i)
      continue
    }
    if (ch === '$' && text[i + 1] === '{') {
      if (nestDepth >= MAX_JS_EXPR_NESTING) return -1
      const afterSub = skipBalancedJsExpr(text, i + 1, 'brace', nestDepth + 1)
      if (afterSub === -1) return -1
      i = afterSub
      continue
    }
    if (ch === '`') return i + 1
    i += 1
  }
  return -1
}

/** Advances past a JS quoted string or template literal. Returns offset after closing quote or `-1` when unclosed or over nesting cap. */
function skipJsQuotedString(
  text: string,
  index: number,
  quote: "'" | '"' | '`',
  nestDepth: number,
): number {
  return quote === '`'
    ? skipTemplateLiteral(text, index, nestDepth)
    : skipSimpleQuotedString(text, index, quote)
}

/** Advances past a JS line or block comment starting at `index` (stopping line comments at `\r` or `\n`). Returns next offset, `index` when not a comment, or `-1` when unclosed. */
function skipJsComment(text: string, index: number): number {
  const next = text[index + 1]
  if (next === '/') {
    let i = index + 2
    while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i += 1
    return i < text.length ? i + 1 : text.length
  }
  if (next === '*') {
    const end = text.indexOf('*/', index + 2)
    return end === -1 ? -1 : end + 2
  }
  return index
}

/** Advances past trailing ASCII flags after a closing regex literal `/`. */
function skipRegexFlags(text: string, from: number): number {
  let end = from
  while (end < text.length && /[A-Za-z]/.test(text[end]!)) end += 1
  return end
}

/** Advances past a JS regex literal starting at `/` (honoring `[...]` classes and `\.` escapes). Returns offset after closing `/` + flags, or `-1` when unclosed. */
function skipJsRegexLiteral(text: string, slashIndex: number): number {
  let inClass = false
  let i = slashIndex + 1
  while (i < text.length) {
    const ch = text[i]!
    if (ch === '\n' || ch === '\r') return -1
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '[') inClass = true
    else if (ch === ']') inClass = false
    else if (ch === '/' && !inClass) return skipRegexFlags(text, i + 1)
    i += 1
  }
  return -1
}

/** Advances past one JS lexical atom (string, template literal, comment, or regex literal when `regexAllowed`). Returns next offset, `undefined` when not an atom, or `next: -1` when unclosed. */
function skipJsExprAtom(
  text: string,
  index: number,
  regexAllowed: boolean,
  nestDepth: number,
): { next: number; allowsRegexAfter: boolean } | undefined {
  const ch = text[index]
  if (ch === "'" || ch === '"' || ch === '`')
    return {
      next: skipJsQuotedString(text, index, ch, nestDepth),
      allowsRegexAfter: false,
    }
  if (ch !== '/') return undefined
  const commentEnd = skipJsComment(text, index)
  if (commentEnd !== index)
    return { next: commentEnd, allowsRegexAfter: regexAllowed }
  if (!regexAllowed) return undefined
  return { next: skipJsRegexLiteral(text, index), allowsRegexAfter: false }
}

/** Reads an identifier starting at `index` and returns its end offset, whether a regex literal may follow it, and whether it opens a control-header parenthesized condition. */
function stepJsIdentifier(
  text: string,
  index: number,
  wasDot: boolean,
): {
  end: number
  allowsRegexAfter: boolean
  isControlParenWord: boolean
} {
  let end = index + 1
  while (end < text.length && /[$_\w]/.test(text[end]!)) end += 1
  const word = text.slice(index, end)
  return {
    end,
    allowsRegexAfter: !wasDot && EXPR_REGEX_PRECEDING_WORDS.has(word),
    isControlParenWord: !wasDot && EXPR_CONTROL_PAREN_WORDS.has(word),
  }
}

/** Mutable-free cursor state passed through {@link stepBalancedJsExpr}. */
type BalancedExprState = {
  i: number
  depth: number
  regexAllowed: boolean
  pendingControlParen: boolean
  parenStack: boolean[]
}

/** Updates lexical state for one punctuator token (`++`/`--`, `(`, `)`, or other single char) inside a JS expression. */
function stepExprPunctuator(
  text: string,
  state: BalancedExprState,
): BalancedExprState {
  const ch = text[state.i]!
  if (
    (ch === '+' && text[state.i + 1] === '+') ||
    (ch === '-' && text[state.i + 1] === '-')
  )
    return { ...state, i: state.i + 2, pendingControlParen: false }
  if (ch === '(') {
    state.parenStack.push(state.pendingControlParen)
    return {
      ...state,
      i: state.i + 1,
      regexAllowed: true,
      pendingControlParen: false,
    }
  }
  if (ch === ')')
    return {
      ...state,
      i: state.i + 1,
      regexAllowed: state.parenStack.pop() ?? false,
      pendingControlParen: false,
    }
  return {
    ...state,
    i: state.i + 1,
    regexAllowed: EXPR_REGEX_PRECEDING_CHARS.has(ch),
    pendingControlParen: false,
  }
}

/** Updates regex-allowed lexical state for one non-atom token inside a JS expression. */
function advanceExprToken(
  text: string,
  state: BalancedExprState,
): BalancedExprState {
  const ch = text[state.i]!
  if (/\s/.test(ch)) return { ...state, i: state.i + 1 }
  if (/[A-Za-z_$]/.test(ch)) {
    const prev = state.i > 0 ? text[state.i - 1] : ''
    const ident = stepJsIdentifier(text, state.i, prev === '.')
    return {
      ...state,
      i: ident.end,
      regexAllowed: ident.allowsRegexAfter,
      pendingControlParen: ident.isControlParenWord,
    }
  }
  return stepExprPunctuator(text, state)
}

/** Steps one character inside {@link skipBalancedJsExpr}, returning either `{ done: offset }` when the expression closes/fails or the updated cursor state. */
function stepBalancedJsExpr(
  text: string,
  state: BalancedExprState,
  mode: 'brace' | 'vue',
  nestDepth: number,
): { done: number } | BalancedExprState {
  const atom = skipJsExprAtom(text, state.i, state.regexAllowed, nestDepth)
  if (atom)
    return atom.next === -1
      ? { done: -1 }
      : { ...state, i: atom.next, regexAllowed: atom.allowsRegexAfter }
  const ch = text[state.i]!
  if (ch === '{')
    return {
      ...state,
      i: state.i + 1,
      depth: state.depth + 1,
      regexAllowed: true,
      pendingControlParen: false,
    }
  if (ch === '}') return stepClosingBrace(text, state, mode)
  return advanceExprToken(text, state)
}

/** Handles `}` inside {@link stepBalancedJsExpr}, closing the expression or decrementing nested brace depth. */
function stepClosingBrace(
  text: string,
  state: BalancedExprState,
  mode: 'brace' | 'vue',
): { done: number } | BalancedExprState {
  if (mode === 'vue' && state.depth === 0 && text[state.i + 1] === '}')
    return { done: state.i + 2 }
  if (mode === 'brace' && state.depth === 1) return { done: state.i + 1 }
  return {
    ...state,
    i: state.i + 1,
    depth: Math.max(0, state.depth - 1),
    regexAllowed: false,
    pendingControlParen: false,
  }
}

/** Advances past a balanced `{...}` expression or Vue `{{ ... }}` interpolation starting at `bodyStart` with initial `depth`. Returns offset after closing delimiter or `-1` when unclosed. */
function scanBalancedJsExprBody(
  text: string,
  bodyStart: number,
  mode: 'brace' | 'vue',
  nestDepth: number,
): number {
  let state: BalancedExprState = {
    i: bodyStart,
    depth: mode === 'brace' ? 1 : 0,
    regexAllowed: true,
    pendingControlParen: false,
    parenStack: [],
  }
  while (state.i < text.length) {
    const next = stepBalancedJsExpr(text, state, mode, nestDepth)
    if ('done' in next) return next.done
    state = next
  }
  return -1
}

/** Advances past either a balanced `{...}` Svelte/template-literal expression (`mode === 'brace'`) or a Vue `{{ ... }}` mustache interpolation (`mode === 'vue'`). Returns offset after the closing delimiter or `-1` when unclosed. */
function skipBalancedJsExpr(
  text: string,
  openIndex: number,
  mode: 'brace' | 'vue',
  nestDepth = 0,
): number {
  return scanBalancedJsExprBody(
    text,
    openIndex + (mode === 'brace' ? 1 : 2),
    mode,
    nestDepth,
  )
}

/** Advances past a balanced `{...}` JS expression starting at `{`. Returns offset after matching `}` or `-1` when unclosed. */
function skipJsBraceExpression(text: string, openBrace: number): number {
  return skipBalancedJsExpr(text, openBrace, 'brace', 0)
}

/** Advances past a Svelte markup `{...}` tag, recognizing closing block tags (`{/if}`, `{/each}`, `{/await}`, `{/key}`, `{/snippet}`) and opening block/directive headers (`{#if`, `{:else if`, `{#each`, `{@html`, …) and returning the control-block nesting delta. */
function skipSvelteTemplateTag(
  text: string,
  openBrace: number,
): { nextIndex: number; blockDepthDelta: number } {
  SVELTE_CLOSING_BLOCK_TAG.lastIndex = openBrace
  const closeMatch = SVELTE_CLOSING_BLOCK_TAG.exec(text)
  if (closeMatch)
    return {
      nextIndex: closeMatch.index + closeMatch[0].length,
      blockDepthDelta: -1,
    }
  SVELTE_OPENING_TAG_HEADER.lastIndex = openBrace
  const headerMatch = SVELTE_OPENING_TAG_HEADER.exec(text)
  if (headerMatch) {
    const nextIndex = scanBalancedJsExprBody(
      text,
      headerMatch.index + headerMatch[0].length,
      'brace',
      0,
    )
    return {
      nextIndex,
      blockDepthDelta: headerMatch[1]!.startsWith('#') ? 1 : 0,
    }
  }
  return {
    nextIndex: skipBalancedJsExpr(text, openBrace, 'brace', 0),
    blockDepthDelta: 0,
  }
}

/** Advances past a Vue `{{ ... }}` mustache interpolation starting at `{{`. Returns offset after `}}` or `-1` when unclosed. */
function skipVueInterpolation(text: string, openMustache: number): number {
  return skipBalancedJsExpr(text, openMustache, 'vue', 0)
}

/** Advances past a single- or double-quoted HTML/SFC attribute value starting at `quoteIndex`; honors Svelte `{...}` interpolations inside quoted values when `isSvelte` is true. Returns offset after closing quote or `-1` when unclosed. */
function skipQuotedAttrValue(
  text: string,
  quoteIndex: number,
  isSvelte: boolean,
): number {
  const quote = text[quoteIndex]!
  let i = quoteIndex + 1
  while (i < text.length) {
    const ch = text[i]!
    if (isSvelte && ch === '{') {
      const after = skipJsBraceExpression(text, i)
      if (after === -1) return -1
      i = after
      continue
    }
    if (ch === quote) return i + 1
    i += 1
  }
  return -1
}

/** Advances past horizontal/vertical whitespace starting at `from`. */
function skipWhitespace(text: string, from: number): number {
  let i = from
  while (i < text.length && /\s/.test(text[i]!)) i += 1
  return i
}

/** Scans an unquoted HTML/SFC attribute value starting at `start`, honoring embedded Svelte `{...}` expressions and stopping before `/>`. Returns next offset or `-1` when unclosed. */
function skipUnquotedAttrValue(
  text: string,
  start: number,
  isSvelte: boolean,
): number {
  let i = start
  while (
    i < text.length &&
    !/[\s>]/.test(text[i]!) &&
    !(text[i] === '/' && text[i + 1] === '>')
  ) {
    if (isSvelte && text[i] === '{') {
      const after = skipJsBraceExpression(text, i)
      if (after === -1) return -1
      i = after
      continue
    }
    i += 1
  }
  return i
}

/** Scans one attribute value immediately following `=` (quoted, Svelte `{...}` expression, or unquoted value). Returns next offset or `-1` when unclosed. */
function skipAttrValue(
  text: string,
  afterEquals: number,
  isSvelte: boolean,
): number {
  const i = skipWhitespace(text, afterEquals)
  if (i >= text.length) return -1
  const ch = text[i]!
  if (ch === '"' || ch === "'") return skipQuotedAttrValue(text, i, isSvelte)
  if (isSvelte && ch === '{') return skipJsBraceExpression(text, i)
  return skipUnquotedAttrValue(text, i, isSvelte)
}

/** Reads the end offset of an HTML/SFC attribute name starting at `start`. */
function readAttrNameEnd(text: string, start: number): number {
  let nameEnd = start
  while (nameEnd < text.length && !/[\s=/>"'{}]/.test(text[nameEnd]!))
    nameEnd += 1
  return nameEnd
}

/** Scans one HTML/SFC attribute (name plus optional `=value`, or Svelte `{...}` shorthand/spread attribute). Returns next offset and whether the attribute name is `src` or Vue `v-pre`, or `undefined` when unclosed. */
function scanTagAttribute(
  text: string,
  start: number,
  isSvelte: boolean,
): { next: number; isSrc: boolean; isVPre: boolean } | undefined {
  if (isSvelte && text[start] === '{') {
    const after = skipJsBraceExpression(text, start)
    return after === -1
      ? undefined
      : { next: after, isSrc: false, isVPre: false }
  }
  const nameEnd = readAttrNameEnd(text, start)
  if (nameEnd === start) return { next: start + 1, isSrc: false, isVPre: false }
  const attrName = text.slice(start, nameEnd).toLowerCase()
  const isSrc = attrName === 'src'
  const isVPre = attrName === 'v-pre'
  const i = skipWhitespace(text, nameEnd)
  if (text[i] !== '=') return { next: i, isSrc, isVPre }
  const afterVal = skipAttrValue(text, i + 1, isSvelte)
  return afterVal === -1 ? undefined : { next: afterVal, isSrc, isVPre }
}

/** Scans from immediately after `<tagName` to the closing `>`, honoring quoted attributes and Svelte `{...}` attribute expressions and detecting `src` and Vue `v-pre` attributes. Returns `{ end, selfClosing, hasSrcAttr, hasVPreAttr }` or `undefined` when unclosed. */
function scanOpeningTag(
  text: string,
  afterNameOffset: number,
  isSvelte: boolean,
):
  | {
      end: number
      selfClosing: boolean
      hasSrcAttr: boolean
      hasVPreAttr: boolean
    }
  | undefined {
  let hasSrcAttr = false
  let hasVPreAttr = false
  let lastWasSlash = false
  let i = afterNameOffset
  while (i < text.length) {
    const ch = text[i]!
    if (/\s/.test(ch)) {
      lastWasSlash = false
      i += 1
      continue
    }
    if (ch === '>')
      return { end: i + 1, selfClosing: lastWasSlash, hasSrcAttr, hasVPreAttr }
    if (ch === '/') {
      lastWasSlash = true
      i += 1
      continue
    }
    lastWasSlash = false
    const attr = scanTagAttribute(text, i, isSvelte)
    if (!attr) return undefined
    if (attr.isSrc) hasSrcAttr = true
    if (attr.isVPre) hasVPreAttr = true
    i = attr.next
  }
  return undefined
}

/** Escapes regex metacharacters in a tag name for raw closing-tag lookup. */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Finds the closing `</script>`, `</style>`, or custom Vue block tag (`</tagName>` with optional whitespace before `>`). Svelte matches strictly case-sensitively (`</SCRIPT>` inside JS strings never closes `<script>`); Vue matches case-insensitively per `@vue/compiler-sfc`. */
function findRawClosingTag(
  text: string,
  fromOffset: number,
  tagName: string,
  caseInsensitive: boolean,
): { closeStart: number; closeEnd: number } | undefined {
  const flags = caseInsensitive ? 'gi' : 'g'
  const pattern = new RegExp(`</${escapeRegex(tagName)}\\s*>`, flags)
  pattern.lastIndex = fromOffset
  const match = pattern.exec(text)
  if (!match) return undefined
  return { closeStart: match.index, closeEnd: match.index + match[0].length }
}

/** Reads an ASCII/compound tag name (`div`, `Dialog.Root`, `svelte:head`, `Script`, long component names) immediately after `<` or `</`, preserving exact original case so capitalized components like `<Script>`/`<Style>` are never mistaken for lowercase SFC `<script>`/`<style>` blocks. */
function readTagName(
  text: string,
  start: number,
): { name: string; end: number } | undefined {
  const pattern = /[A-Za-z][A-Za-z0-9:._-]*/y
  pattern.lastIndex = start
  const match = pattern.exec(text)
  if (!match) return undefined
  const end = start + match[0].length
  const next = text[end]
  if (next !== undefined && next !== '>' && next !== '/' && !/\s/.test(next))
    return undefined
  return { name: match[0], end }
}

/** Updates the active Vue `v-pre` element stack when stepping across an opening or closing tag inside `<template>`. */
function updateVueVPreStack(
  vPreStack: string[],
  tagName: string,
  closing: boolean,
  selfClosing: boolean,
  hasVPreAttr: boolean,
): void {
  const lower = tagName.toLowerCase()
  if (HTML_VOID_ELEMENTS.has(lower)) return
  if (closing) {
    for (let idx = vPreStack.length - 1; idx >= 0; idx -= 1) {
      if (vPreStack[idx] === lower) {
        vPreStack.length = idx
        return
      }
    }
    return
  }
  if (!selfClosing && (vPreStack.length > 0 || hasVPreAttr))
    vPreStack.push(lower)
}

/** Inspects one `<...>` tag at `index` inside a Vue `<template>` block, updates `vPreStack`, and returns its end offset and `<template>` depth delta, or `undefined` when unclosed. */
function stepVueTemplateTag(
  text: string,
  index: number,
  vPreStack: string[],
): { nextIndex: number; depthDelta: number } | undefined {
  if (text.startsWith('<!--', index)) {
    const endComment = findHtmlCommentEnd(text, index)
    return endComment === -1
      ? undefined
      : { nextIndex: endComment, depthDelta: 0 }
  }
  const closing = text[index + 1] === '/'
  const tag = readTagName(text, closing ? index + 2 : index + 1)
  if (!tag) return { nextIndex: index + 1, depthDelta: 0 }
  const scanned = scanOpeningTag(text, tag.end, false)
  if (!scanned) return undefined
  updateVueVPreStack(
    vPreStack,
    tag.name,
    closing,
    scanned.selfClosing,
    scanned.hasVPreAttr,
  )
  let depthDelta = 0
  if (tag.name === 'template')
    depthDelta = closing ? -1 : scanned.selfClosing ? 0 : 1
  return { nextIndex: scanned.end, depthDelta }
}

/** Advances one token (`{{ ... }}` outside `v-pre`, or one `<...>` tag) inside a Vue `<template>` block. Returns `{ nextIndex, depthDelta }` or `undefined` when unclosed. */
function stepVueTemplateToken(
  text: string,
  from: number,
  vPreStack: string[],
): { nextIndex: number; depthDelta: number } | undefined {
  const nextLt = text.indexOf('<', from)
  // Inside Vue `v-pre`, mustache delimiters are literal text and never require a closing `}}`.
  const nextMustache = vPreStack.length > 0 ? -1 : text.indexOf('{{', from)
  if (nextLt === -1 && nextMustache === -1) return undefined
  if (nextMustache !== -1 && (nextLt === -1 || nextMustache < nextLt)) {
    const afterInterp = skipVueInterpolation(text, nextMustache)
    return afterInterp === -1
      ? undefined
      : { nextIndex: afterInterp, depthDelta: 0 }
  }
  return stepVueTemplateTag(text, nextLt, vPreStack)
}

/** Scans inside a top-level Vue `<template ...>...</template>` block while tracking nested `<template>` depth, skipping HTML comments, quoted attributes, and non-`v-pre` `{{ ... }}` interpolations. Returns offset after closing `</template>` or `-1` when unclosed. */
function skipVueTemplateBlock(
  text: string,
  afterOpenTag: number,
  startsInVPre: boolean,
): number {
  let depth = 1
  let i = afterOpenTag
  const vPreStack = startsInVPre ? ['template'] : []
  while (i < text.length) {
    const step = stepVueTemplateToken(text, i, vPreStack)
    if (!step) return -1
    depth += step.depthDelta
    if (depth === 0) return step.nextIndex
    i = step.nextIndex
  }
  return -1
}

/** Advances past an embedded non-self-closing `<script>` or `<style>` inside `<svelte:head>`, recording any embedded `<style>` in `nestedStyleBlocks` so breakpoints are still refused inside CSS. */
function advanceSvelteHeadElement(
  text: string,
  tagStartOffset: number,
  tagName: string,
  closing: boolean,
  scanned: { end: number; selfClosing: boolean; hasSrcAttr: boolean },
  lineStarts: readonly number[],
  nestedStyleBlocks: RuntimeSfcBlock[],
): { nextIndex: number; closedHead: boolean } | undefined {
  if (closing && tagName === 'svelte:head')
    return { nextIndex: scanned.end, closedHead: true }
  if (closing || scanned.selfClosing)
    return { nextIndex: scanned.end, closedHead: false }
  if (tagName !== 'script' && tagName !== 'style')
    return { nextIndex: scanned.end, closedHead: false }
  const close = findRawClosingTag(text, scanned.end, tagName, false)
  if (!close) return undefined
  if (tagName === 'style')
    nestedStyleBlocks.push(
      buildRuntimeSfcBlock(lineStarts, 'style', {
        tagStartOffset,
        contentStartOffset: scanned.end,
        closeTagOffset: close.closeStart,
        tagEndOffset: close.closeEnd,
        hasSrcAttr: scanned.hasSrcAttr,
      }),
    )
  return { nextIndex: close.closeEnd, closedHead: false }
}

/** Inspects one `<...>` tag inside `<svelte:head>...</svelte:head>` and returns its next offset and whether it closes `svelte:head`, or `undefined` when unclosed. */
function stepSvelteHeadTag(
  text: string,
  index: number,
  lineStarts: readonly number[],
  nestedStyleBlocks: RuntimeSfcBlock[],
): { nextIndex: number; closedHead: boolean } | undefined {
  if (text.startsWith('<!--', index)) {
    const endComment = findHtmlCommentEnd(text, index)
    return endComment === -1
      ? undefined
      : { nextIndex: endComment, closedHead: false }
  }
  const closing = text[index + 1] === '/'
  const tag = readTagName(text, closing ? index + 2 : index + 1)
  if (!tag) return { nextIndex: index + 1, closedHead: false }
  const scanned = scanOpeningTag(text, tag.end, true)
  if (!scanned) return undefined
  return advanceSvelteHeadElement(
    text,
    index,
    tag.name,
    closing,
    scanned,
    lineStarts,
    nestedStyleBlocks,
  )
}

/** Skips a `<svelte:head>...</svelte:head>` block so embedded `<style>` or `<script type="application/ld+json">` inside `<svelte:head>` are never misclassified as top-level component blocks while recording embedded `<style>` ranges for breakpoint exclusion. Returns offset after `</svelte:head>` or `-1` when unclosed. */
function skipSvelteHeadBlock(
  text: string,
  afterOpenTag: number,
  lineStarts: readonly number[],
  nestedStyleBlocks: RuntimeSfcBlock[],
): number {
  let i = afterOpenTag
  while (i < text.length) {
    const nextLt = text.indexOf('<', i)
    const nextBrace = text.indexOf('{', i)
    if (nextLt === -1) return -1
    if (nextBrace !== -1 && nextBrace < nextLt) {
      const after = skipSvelteTemplateTag(text, nextBrace)
      if (after.nextIndex === -1) return -1
      i = after.nextIndex
      continue
    }
    const step = stepSvelteHeadTag(text, nextLt, lineStarts, nestedStyleBlocks)
    if (!step) return -1
    if (step.closedHead) return step.nextIndex
    i = step.nextIndex
  }
  return -1
}

/** Skips a Svelte RCDATA element (`<textarea>` or `<title>`) whose body holds literal text and `{...}` interpolations rather than nested HTML elements. Returns offset after closing `</tagName>` or `-1` when unclosed. */
function skipSvelteRcdataElement(
  text: string,
  afterOpenTag: number,
  tagName: string,
): number {
  const closePattern = new RegExp(`</${escapeRegex(tagName)}\\s*>`, 'gi')
  let i = afterOpenTag
  while (i < text.length) {
    closePattern.lastIndex = i
    const closeMatch = closePattern.exec(text)
    if (!closeMatch) return -1
    const nextBrace = text.indexOf('{', i)
    if (nextBrace !== -1 && nextBrace < closeMatch.index) {
      const after = skipSvelteTemplateTag(text, nextBrace)
      if (after.nextIndex === -1) return -1
      i = after.nextIndex
      continue
    }
    return closeMatch.index + closeMatch[0].length
  }
  return -1
}

/** Builds one immutable `RuntimeSfcBlock` from verified UTF-16 offsets. */
function buildRuntimeSfcBlock(
  lineStarts: readonly number[],
  kind: 'script' | 'style',
  offsets: {
    tagStartOffset: number
    contentStartOffset: number
    closeTagOffset: number
    tagEndOffset: number
    hasSrcAttr: boolean
  },
): RuntimeSfcBlock {
  const tagStart = offsetToLineColumn(lineStarts, offsets.tagStartOffset)
  const start = offsetToLineColumn(lineStarts, offsets.contentStartOffset)
  const end = offsetToLineColumn(lineStarts, offsets.closeTagOffset)
  const tagLastChar = offsetToLineColumn(
    lineStarts,
    Math.max(offsets.tagEndOffset - 1, offsets.tagStartOffset),
  )
  return {
    kind,
    ...offsets,
    tagStartLine: tagStart.line,
    tagStartColumn: tagStart.column,
    startLine: start.line,
    startColumn: start.column,
    endLine: end.line,
    endColumnExclusive: end.column,
    tagEndLine: tagLastChar.line,
    tagEndColumnExclusive:
      offsets.tagEndOffset > offsets.tagStartOffset
        ? tagLastChar.column + 1
        : tagStart.column,
  }
}

/** Records one `<script>` or `<style>` block (self-closing or raw-text-closed) into `targetBlocks` and returns the next scan offset or an ambiguity reason. */
function scanSfcRawBlock(
  sourceText: string,
  tagStartOffset: number,
  tagName: 'script' | 'style',
  scanned: { end: number; selfClosing: boolean; hasSrcAttr: boolean },
  caseInsensitiveClose: boolean,
  lineStarts: readonly number[],
  targetBlocks: RuntimeSfcBlock[],
): { nextIndex: number } | { ambiguousReason: string } {
  if (scanned.selfClosing) {
    targetBlocks.push(
      buildRuntimeSfcBlock(lineStarts, tagName, {
        tagStartOffset,
        contentStartOffset: scanned.end,
        closeTagOffset: scanned.end,
        tagEndOffset: scanned.end,
        hasSrcAttr: scanned.hasSrcAttr,
      }),
    )
    return { nextIndex: scanned.end }
  }
  const close = findRawClosingTag(
    sourceText,
    scanned.end,
    tagName,
    caseInsensitiveClose,
  )
  if (!close) return { ambiguousReason: `unclosed <${tagName}> block` }
  targetBlocks.push(
    buildRuntimeSfcBlock(lineStarts, tagName, {
      tagStartOffset,
      contentStartOffset: scanned.end,
      closeTagOffset: close.closeStart,
      tagEndOffset: close.closeEnd,
      hasSrcAttr: scanned.hasSrcAttr,
    }),
  )
  return { nextIndex: close.closeEnd }
}

/** Advances past an HTML comment starting at `i`, or returns an ambiguity reason if unclosed. */
function scanHtmlComment(
  sourceText: string,
  i: number,
): { nextIndex: number } | { ambiguousReason: string } {
  const endComment = findHtmlCommentEnd(sourceText, i)
  return endComment === -1
    ? { ambiguousReason: 'unclosed HTML comment' }
    : { nextIndex: endComment }
}

/** Skips a Vue top-level `<template>` or custom raw block (`<docs>`, `<i18n>`, `<route>`, …), returning `undefined` for `<script>` and `<style>`. */
function skipVueTopLevelContainer(
  sourceText: string,
  tagName: string,
  afterOpenTag: number,
  hasVPreAttr: boolean,
): { nextIndex: number } | { ambiguousReason: string } | undefined {
  if (tagName === 'template') {
    const after = skipVueTemplateBlock(sourceText, afterOpenTag, hasVPreAttr)
    return after === -1
      ? { ambiguousReason: 'unclosed <template> block' }
      : { nextIndex: after }
  }
  if (tagName === 'script' || tagName === 'style') return undefined
  const close = findRawClosingTag(sourceText, afterOpenTag, tagName, true)
  return close
    ? { nextIndex: close.closeEnd }
    : { ambiguousReason: `unclosed <${tagName}> block` }
}

/** Skips a paired container block (`<template>` or custom raw blocks in Vue, or `<svelte:head>`, `<textarea>`, `<title>` in Svelte), returning `undefined` when not a skipped container. */
function skipPairedContainerElement(
  sourceText: string,
  tagName: string,
  scanned: { end: number; selfClosing: boolean; hasVPreAttr: boolean },
  isVue: boolean,
  lineStarts: readonly number[],
  nestedStyleBlocks: RuntimeSfcBlock[],
): { nextIndex: number } | { ambiguousReason: string } | undefined {
  if (scanned.selfClosing) return undefined
  if (isVue)
    return skipVueTopLevelContainer(
      sourceText,
      tagName,
      scanned.end,
      scanned.hasVPreAttr,
    )
  if (tagName === 'svelte:head') {
    const after = skipSvelteHeadBlock(
      sourceText,
      scanned.end,
      lineStarts,
      nestedStyleBlocks,
    )
    return after === -1
      ? { ambiguousReason: 'unclosed <svelte:head> block' }
      : { nextIndex: after }
  }
  // Svelte only treats exact lowercase HTML `<textarea>`/`<title>` as RCDATA; capitalized `<Title>`/`<Textarea>` are Svelte components.
  if (tagName === 'textarea' || tagName === 'title') {
    const after = skipSvelteRcdataElement(sourceText, scanned.end, tagName)
    return after === -1
      ? { ambiguousReason: `unclosed <${tagName}> element` }
      : { nextIndex: after }
  }
  return undefined
}

/** Pops implicitly closed HTML5 ancestors from `openElements` before pushing `openingTag` (exact lowercase HTML tags only, never capitalized Svelte components). */
function autoCloseImplicitSvelteAncestors(
  openElements: string[],
  openingTag: string,
): void {
  if (HTML_CLOSES_P.has(openingTag) && openElements.at(-1) === 'p')
    openElements.pop()
  const rule = IMPLICIT_CLOSE_RULES[openingTag]
  if (!rule) return
  const [closable, boundaries] = rule
  for (let idx = openElements.length - 1; idx >= 0; idx -= 1) {
    const open = openElements[idx]!
    if (boundaries.has(open)) break
    if (closable.has(open)) {
      openElements.length = idx
      break
    }
  }
}

/** Closes the nearest matching open element in `openElements` for `</closingTag>`, implicitly closing any unclosed descendants inside it. */
function popMatchingSvelteElement(
  openElements: string[],
  closingTag: string,
): void {
  for (let idx = openElements.length - 1; idx >= 0; idx -= 1) {
    if (openElements[idx] === closingTag) {
      openElements.length = idx
      return
    }
  }
}

/** Mutable scanning context shared across helpers during one {@link scanRuntimeComponentBlocks} pass. */
type SfcScanContext = {
  isVue: boolean
  lineStarts: readonly number[]
  blocks: RuntimeSfcBlock[]
  nestedStyleBlocks: RuntimeSfcBlock[]
  openElements: string[]
  blockDepth: number
}

/** Records a root-level `<script>`/`<style>` block into `ctx.blocks`, or handles a nested Svelte `<script>`/`<style>` (recording nested `<style>` in `ctx.nestedStyleBlocks` for breakpoint exclusion while excluding it from HMR root styles). */
function scanOpeningScriptOrStyle(
  sourceText: string,
  i: number,
  tagName: 'script' | 'style',
  scanned: { end: number; selfClosing: boolean; hasSrcAttr: boolean },
  ctx: SfcScanContext,
): { nextIndex: number } | { ambiguousReason: string } {
  const isRootLevel = ctx.openElements.length === 0 && ctx.blockDepth === 0
  if (isRootLevel)
    return scanSfcRawBlock(
      sourceText,
      i,
      tagName,
      scanned,
      ctx.isVue,
      ctx.lineStarts,
      ctx.blocks,
    )
  if (tagName === 'style')
    return scanSfcRawBlock(
      sourceText,
      i,
      'style',
      scanned,
      false,
      ctx.lineStarts,
      ctx.nestedStyleBlocks,
    )
  if (scanned.selfClosing) return { nextIndex: scanned.end }
  const close = findRawClosingTag(sourceText, scanned.end, tagName, false)
  return close
    ? { nextIndex: close.closeEnd }
    : { ambiguousReason: `unclosed <${tagName}> block` }
}

/** Handles a parsed opening element, tracking open Svelte elements (with HTML5 implicit closures) and separating root-level SFC blocks from nested markup styles. */
function scanTopLevelOpeningElement(
  sourceText: string,
  i: number,
  tagName: string,
  scanned: {
    end: number
    selfClosing: boolean
    hasSrcAttr: boolean
    hasVPreAttr: boolean
  },
  ctx: SfcScanContext,
): { nextIndex: number } | { ambiguousReason: string } {
  const skippedContainer = skipPairedContainerElement(
    sourceText,
    tagName,
    scanned,
    ctx.isVue,
    ctx.lineStarts,
    ctx.nestedStyleBlocks,
  )
  if (skippedContainer) return skippedContainer
  if (tagName === 'script' || tagName === 'style')
    return scanOpeningScriptOrStyle(sourceText, i, tagName, scanned, ctx)
  if (!ctx.isVue && !scanned.selfClosing) {
    autoCloseImplicitSvelteAncestors(ctx.openElements, tagName)
    // Only exact lowercase HTML void elements lack closing tags in Svelte; capitalized components like `<Input>` have paired closing tags.
    if (!HTML_VOID_ELEMENTS.has(tagName)) ctx.openElements.push(tagName)
  }
  return { nextIndex: scanned.end }
}

/** Handles a closing HTML/SFC tag at `i`, flagging stray root-level `</script>`/`</style>` and unwinding `ctx.openElements`. */
function scanClosingTag(
  tagName: string,
  end: number,
  ctx: SfcScanContext,
): { nextIndex: number } | { ambiguousReason: string } {
  const isRootLevel = ctx.openElements.length === 0 && ctx.blockDepth === 0
  if (isRootLevel && (tagName === 'script' || tagName === 'style'))
    return { ambiguousReason: `stray closing </${tagName}> tag` }
  if (!ctx.isVue && !HTML_VOID_ELEMENTS.has(tagName))
    popMatchingSvelteElement(ctx.openElements, tagName)
  return { nextIndex: end }
}

/** Advances one HTML/SFC tag at `i` (`sourceText[i] === '<'`), pushing root-level `<script>` or `<style>` blocks, tracking Svelte open elements and nested styles, or returning an ambiguity reason. */
function scanTopLevelTag(
  sourceText: string,
  i: number,
  ctx: SfcScanContext,
): { nextIndex: number } | { ambiguousReason: string } {
  if (sourceText.startsWith('<!--', i)) return scanHtmlComment(sourceText, i)
  const closing = sourceText[i + 1] === '/'
  const tag = readTagName(sourceText, closing ? i + 2 : i + 1)
  if (!tag) return { nextIndex: i + 1 }
  // Top-level `<script>`/`<style>` attributes (such as Svelte 5 `generics="T extends Record<string, '{'>"`) are static HTML attributes, not Svelte JS expressions.
  const allowSvelteAttrExpr =
    !ctx.isVue && tag.name !== 'script' && tag.name !== 'style'
  const scanned = scanOpeningTag(sourceText, tag.end, allowSvelteAttrExpr)
  if (!scanned) return { ambiguousReason: `unclosed <${tag.name}> tag` }
  if (closing) return scanClosingTag(tag.name, scanned.end, ctx)
  return scanTopLevelOpeningElement(sourceText, i, tag.name, scanned, ctx)
}

/**
 * Scans top-level `<script>` and `<style>` blocks of a `.svelte` or `.vue` file with framework-accurate raw-text closing rules and exact 1-based line + UTF-16 column boundaries, while also recording nested Svelte `<style>` ranges for breakpoint exclusion.
 *
 * Why it exists: runtime breakpoint containment and Svelte HMR `<style>` verification need exact physical line/column bounds and must never let `// </script>` swallow markup, let `<script>` strings, Svelte attribute/mustache expressions, nested `<div><style>`, `{#if}<style>`, Vue custom blocks, or `<svelte:head><style>` spoof top-level blocks, or allow breakpoints inside nested CSS.
 *
 * @param sourceText - Exact UTF-16 source text from disk.
 * @param sourcePath - Workspace-relative or absolute path whose extension selects `.svelte` vs `.vue` scanning.
 * @returns Root-level `<script>`/`<style>` blocks, nested `<style>` blocks, and whether the structure was ambiguous.
 * @example
 * scanRuntimeComponentBlocks('<script>\nconst x = 1\n</script>', 'src/App.svelte')
 */
export function scanRuntimeComponentBlocks(
  sourceText: string,
  sourcePath: string,
): RuntimeSfcScan {
  const ext = extname(sourcePath).toLowerCase()
  const isVue = ext === '.vue'
  const isSvelte = ext === '.svelte'
  if (!isVue && !isSvelte)
    return { blocks: [], nestedStyleBlocks: [], ambiguous: false }
  const ctx: SfcScanContext = {
    isVue,
    lineStarts: computeLineStarts(sourceText),
    blocks: [],
    nestedStyleBlocks: [],
    openElements: [],
    blockDepth: 0,
  }
  let i = 0
  while (i < sourceText.length) {
    const ch = sourceText[i]
    if (isSvelte && ch === '{') {
      const tag = skipSvelteTemplateTag(sourceText, i)
      if (tag.nextIndex === -1)
        return {
          blocks: ctx.blocks,
          nestedStyleBlocks: ctx.nestedStyleBlocks,
          ambiguous: true,
          reason: 'unclosed Svelte expression',
        }
      ctx.blockDepth = Math.max(0, ctx.blockDepth + tag.blockDepthDelta)
      i = tag.nextIndex
      continue
    }
    if (ch !== '<') {
      i += 1
      continue
    }
    const step = scanTopLevelTag(sourceText, i, ctx)
    if ('ambiguousReason' in step)
      return {
        blocks: ctx.blocks,
        nestedStyleBlocks: ctx.nestedStyleBlocks,
        ambiguous: true,
        reason: step.ambiguousReason,
      }
    i = step.nextIndex
  }
  return {
    blocks: ctx.blocks,
    nestedStyleBlocks: ctx.nestedStyleBlocks,
    ambiguous: false,
  }
}

/** Checks whether a 1-based `(line, column)` lies strictly inside one block's inner content span `[startLine:startColumn, endLine:endColumnExclusive)`. */
function isPositionInBlockContent(
  block: RuntimeSfcBlock,
  line: OneBasedLine,
  column: OneBasedColumn,
): boolean {
  if (line < block.startLine || line > block.endLine) return false
  if (line === block.startLine && column < block.startColumn) return false
  if (line === block.endLine && column >= block.endColumnExclusive) return false
  return true
}

/** Checks whether a 1-based `(line, column)` lies anywhere within a block's outer tag span `[tagStartLine:tagStartColumn, tagEndLine:tagEndColumnExclusive)`. */
function isPositionInBlockOuterSpan(
  block: RuntimeSfcBlock,
  line: OneBasedLine,
  column: OneBasedColumn,
): boolean {
  if (line < block.tagStartLine || line > block.tagEndLine) return false
  if (line === block.tagStartLine && column < block.tagStartColumn) return false
  if (line === block.tagEndLine && column >= block.tagEndColumnExclusive)
    return false
  return true
}

/** Returns the inclusive last 1-based line that can hold inner script content for `block` (excluding a `</script>` line whose `endColumnExclusive === 1`), or `-1` when the block is empty. */
export function scriptBlockLastContentLine(block: RuntimeSfcBlock): number {
  if (
    block.startLine === block.endLine &&
    block.startColumn >= block.endColumnExclusive
  )
    return -1
  if (block.endColumnExclusive === 1 && block.endLine > block.startLine)
    return block.endLine - 1
  return block.endLine
}

/** Checks whether a 1-based `(line, column)` lies inside a sealed SFC stop's allowed region. */
export function isPositionInSfcRegion(
  region: SfcStopRegion,
  line: OneBasedLine,
  column: OneBasedColumn,
): boolean {
  if (region.kind === 'script')
    return isPositionInBlockContent(region.block, line, column)
  return !region.forbiddenBlocks.some((block) =>
    isPositionInBlockOuterSpan(block, line, column),
  )
}

/** Checks whether a 1-based line can contain any executable position inside `region` (used by line-level binding rules). */
export function isLineAllowedBySfcRegion(
  region: SfcStopRegion,
  line: OneBasedLine,
): boolean {
  if (region.kind === 'script') {
    const lastLine = scriptBlockLastContentLine(region.block)
    return (
      lastLine >= region.block.startLine &&
      line >= region.block.startLine &&
      line <= lastLine
    )
  }
  if (region.forbiddenOnlyLines.has(line)) return false
  // A line strictly inside a multi-line forbidden `<script>` or `<style>` interior holds no template code.
  return !region.forbiddenBlocks.some(
    (block) => line > block.tagStartLine && line < block.tagEndLine,
  )
}

/** Strips any forbidden `<script>`/`<style>` outer tag spans on `line` so template checks ignore sibling script/style tags sharing the same physical line. */
function stripForbiddenSpansOnLine(
  lineText: string,
  line: OneBasedLine,
  forbiddenBlocks: readonly RuntimeSfcBlock[],
): string {
  let result = lineText
  for (const block of forbiddenBlocks) {
    if (line < block.tagStartLine || line > block.tagEndLine) continue
    const startCol = line === block.tagStartLine ? block.tagStartColumn - 1 : 0
    const endCol =
      line === block.tagEndLine
        ? block.tagEndColumnExclusive - 1
        : result.length
    const clampedStart = Math.min(Math.max(startCol, 0), result.length)
    const clampedEnd = Math.min(Math.max(endCol, clampedStart), result.length)
    result =
      result.slice(0, clampedStart) +
      ' '.repeat(clampedEnd - clampedStart) +
      result.slice(clampedEnd)
  }
  return result
}

/** Computes the set of boundary lines of `forbiddenBlocks` that hold zero non-whitespace template content outside those blocks. */
function computeForbiddenOnlyLines(
  sourceLines: readonly string[],
  forbiddenBlocks: readonly RuntimeSfcBlock[],
): ReadonlySet<number> {
  const result = new Set<number>()
  for (const block of forbiddenBlocks) {
    for (const line of [block.tagStartLine, block.tagEndLine]) {
      const stripped = stripForbiddenSpansOnLine(
        sourceLines[line - 1] ?? '',
        line,
        forbiddenBlocks,
      )
      if (stripped.trim().length === 0) result.add(line)
    }
  }
  return result
}

/** Resolves a tag-line hit when the declared column lands on a `<script>`/`<style>` tag or in leading indentation before an indented block opening tag. */
function resolveLineTagHit(
  lineBlocks: readonly RuntimeSfcBlock[],
  lineText: string,
  line: OneBasedLine,
  column: OneBasedColumn,
): RuntimeSfcBlock | undefined {
  const direct = lineBlocks.find((block) =>
    isPositionInBlockOuterSpan(block, line, column),
  )
  if (direct) return direct
  const first = lineBlocks[0]
  if (
    first &&
    first.tagStartLine === line &&
    column <= first.tagStartColumn &&
    lineText.slice(0, first.tagStartColumn - 1).trim().length === 0
  )
    return first
  return undefined
}

/** Classifies a line that contains only `<script>`/`<style>` tag spans and whitespace when the declared column landed outside the tag span (such as trailing whitespace after `</style>` or whitespace between sibling blocks). */
function classifyBlockOnlyLine(
  lineBlocks: readonly RuntimeSfcBlock[],
  line: OneBasedLine,
): SfcDeclaredRegionOutcome {
  if (lineBlocks.length > 1)
    return {
      kind: 'ambiguous',
      reason: `multiple top-level SFC blocks share line ${line}; declare a column inside one block or place each block on its own line`,
    }
  const block = lineBlocks[0]!
  if (block.kind === 'style') return { kind: 'style', block }
  if (block.hasSrcAttr)
    return {
      kind: 'ambiguous',
      reason:
        'external <script src="..."> blocks are not sealed inline; declare the stop in the referenced script file instead',
    }
  return { kind: 'script', block }
}

/**
 * Classifies a declared stop's 1-based `(line, column)` within a `.svelte` or `.vue` file.
 *
 * @param sourceText - Sealed source text from disk.
 * @param sourcePath - Stop file path.
 * @param line - Declared 1-based line.
 * @param column - Declared 1-based UTF-16 column (defaults to `1`).
 * @param preSplitLines - Optional pre-split physical lines to avoid redundant splitting.
 * @returns The allowed region (`script` or `template`), or `style` / `ambiguous` for refusal.
 * @example
 * resolveSfcStopRegion('<script>\nconst x = 1\n</script>', 'src/App.svelte', 2, 1)
 */
export function resolveSfcStopRegion(
  sourceText: string,
  sourcePath: string,
  line: OneBasedLine,
  column = 1,
  preSplitLines?: readonly string[],
): SfcDeclaredRegionOutcome {
  const scanned = scanRuntimeComponentBlocks(sourceText, sourcePath)
  if (scanned.ambiguous)
    return {
      kind: 'ambiguous',
      reason: scanned.reason ?? 'ambiguous SFC block boundaries',
    }
  // Include nested `<style>` blocks (inside `<div>`, `{#if}`, or `<svelte:head>`) in breakpoint exclusion so stops inside CSS never slide onto markup handlers.
  const allBlocks = [...scanned.blocks, ...scanned.nestedStyleBlocks]
  // Exact content-span hit always wins, disambiguating same-line `<script>a</script><script setup>b</script>`.
  const contentHit = allBlocks.find((block) =>
    isPositionInBlockContent(block, line, column),
  )
  if (contentHit) return classifyBlockOnlyLine([contentHit], line)
  const sourceLines = preSplitLines ?? sourceText.split(/\r\n|\r|\n/)
  const lineText = sourceLines[line - 1] ?? ''
  const lineBlocks = allBlocks.filter(
    (block) => line >= block.tagStartLine && line <= block.tagEndLine,
  )
  const tagHit = resolveLineTagHit(lineBlocks, lineText, line, column)
  if (!tagHit) {
    if (
      lineBlocks.length > 0 &&
      stripForbiddenSpansOnLine(lineText, line, allBlocks).trim().length === 0
    )
      return classifyBlockOnlyLine(lineBlocks, line)
    return {
      kind: 'template',
      forbiddenBlocks: allBlocks,
      forbiddenOnlyLines: computeForbiddenOnlyLines(sourceLines, allBlocks),
    }
  }
  if (tagHit.kind === 'style') return { kind: 'style', block: tagHit }
  return classifyBlockOnlyLine(lineBlocks, line)
}

/** Returns the script-content slice of one 1-based physical line inside `block`, space-padded to preserve UTF-16 column offsets. */
function sliceScriptBlockLine(
  lineText: string,
  line: OneBasedLine,
  block: RuntimeSfcBlock,
): string {
  if (line < block.startLine || line > block.endLine) return ''
  const startCol = line === block.startLine ? block.startColumn - 1 : 0
  const endCol =
    line === block.endLine ? block.endColumnExclusive - 1 : lineText.length
  const clampedStart = Math.min(Math.max(startCol, 0), lineText.length)
  const clampedEnd = Math.min(Math.max(endCol, clampedStart), lineText.length)
  return ' '.repeat(clampedStart) + lineText.slice(clampedStart, clampedEnd)
}

/**
 * Extracts a line array for one `<script>` block where every line outside the block is `''` and boundary lines replace non-script tag characters before `startColumn` with spaces and slice off closing `</script>` text, preserving exact 1-based lines and UTF-16 column offsets.
 *
 * @param sourceLines - Pre-split lines of the full SFC file.
 * @param block - Verified `<script>` block.
 * @returns Script-only line array aligned 1:1 with `sourceLines`.
 * @example
 * extractScriptBlockLines(['<script>const x = 1</script>', '<p>{x}</p>'], block)
 * // => ['        const x = 1', '']
 */
export function extractScriptBlockLines(
  sourceLines: readonly string[],
  block: RuntimeSfcBlock,
): string[] {
  return sourceLines.map((lineText, zeroBased) =>
    sliceScriptBlockLine(lineText, zeroBased + 1, block),
  )
}

/** Checks whether a line of an SFC file contains non-blank, non-comment code allowed by `region` (used for oversized-map incomplete-scan fallback without treating `<template>`/`<style>` as script code). */
export function isBlankOrCommentInSfcRegion(
  sourceLines: readonly string[],
  line: OneBasedLine,
  region: SfcStopRegion,
  isBlankOrCommentText: (lineText: string) => boolean,
): boolean {
  if (!isLineAllowedBySfcRegion(region, line)) return true
  const rawLine = sourceLines[line - 1] ?? ''
  if (region.kind === 'script')
    return isBlankOrCommentText(
      sliceScriptBlockLine(rawLine, line, region.block),
    )
  const text = stripForbiddenSpansOnLine(
    rawLine,
    line,
    region.forbiddenBlocks,
  ).trim()
  return text.replace(/<!--[\s\S]*?-->/g, '').trim().length === 0
}
