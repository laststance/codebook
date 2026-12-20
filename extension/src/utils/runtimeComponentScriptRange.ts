import { extname } from 'node:path'

import { VITE_SFC_EXTENSIONS } from '../constants'

/** 1-based physical line and 1-based UTF-16 column span of a top-level `<script>` or `<style>` block in a `.svelte` or `.vue` file. */
type RuntimeSfcBlock = Readonly<{
  kind: 'script' | 'style'
  tagStartOffset: number
  contentStartOffset: number
  closeTagOffset: number
  tagEndOffset: number
  tagStartLine: number
  tagStartColumn: number
  startLine: number
  startColumn: number
  endLine: number
  endColumnExclusive: number
  tagEndLine: number
  tagEndColumnExclusive: number
  hasSrcAttr: boolean
}>

/** Result of scanning top-level `<script>` and `<style>` blocks of a `.svelte` or `.vue` file for runtime breakpoint safety. */
type RuntimeSfcScan = Readonly<{
  blocks: readonly RuntimeSfcBlock[]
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
): { line: number; column: number } {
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

/** Advances past a JS quoted string or template literal (including nested `${...}` interpolations). Returns offset after closing quote or `-1` when unclosed. */
function skipJsQuotedString(
  text: string,
  index: number,
  quote: "'" | '"' | '`',
): number {
  let i = index + 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (quote === '`' && ch === '$' && text[i + 1] === '{') {
      const afterSub = skipJsBraceExpression(text, i + 1)
      if (afterSub === -1) return -1
      i = afterSub
      continue
    }
    if (ch === quote) return i + 1
    i += 1
  }
  return -1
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

/** Advances past one JS lexical atom (string, template literal, comment, or regex literal when `regexAllowed`). Returns next offset, `index` when not an atom, or `-1` when unclosed. */
function skipJsExprAtom(
  text: string,
  index: number,
  regexAllowed: boolean,
): { next: number; allowsRegexAfter: boolean } | undefined {
  const ch = text[index]
  if (ch === "'" || ch === '"' || ch === '`')
    return {
      next: skipJsQuotedString(text, index, ch),
      allowsRegexAfter: false,
    }
  if (ch !== '/') return undefined
  const commentEnd = skipJsComment(text, index)
  if (commentEnd !== index)
    return { next: commentEnd, allowsRegexAfter: regexAllowed }
  if (!regexAllowed) return undefined
  return { next: skipJsRegexLiteral(text, index), allowsRegexAfter: false }
}

/** Reads an identifier starting at `index` and returns its end offset and whether a regex literal may follow it. */
function stepJsIdentifier(
  text: string,
  index: number,
  wasDot: boolean,
): { end: number; allowsRegexAfter: boolean } {
  let end = index + 1
  while (end < text.length && /[$_\w]/.test(text[end]!)) end += 1
  const word = text.slice(index, end)
  return {
    end,
    allowsRegexAfter: !wasDot && EXPR_REGEX_PRECEDING_WORDS.has(word),
  }
}

/** Updates regex-allowed lexical state for one non-atom token inside a JS expression. */
function advanceExprToken(
  text: string,
  i: number,
  regexAllowed: boolean,
): { next: number; regexAllowed: boolean } {
  const ch = text[i]!
  if (/\s/.test(ch)) return { next: i + 1, regexAllowed }
  if (/[A-Za-z_$]/.test(ch)) {
    const prev = i > 0 ? text[i - 1] : ''
    const ident = stepJsIdentifier(text, i, prev === '.')
    return { next: ident.end, regexAllowed: ident.allowsRegexAfter }
  }
  return {
    next: i + 1,
    regexAllowed: EXPR_REGEX_PRECEDING_CHARS.has(ch),
  }
}

/** Steps one character inside {@link skipBalancedJsExpr}, returning either `{ done: offset }` when the expression closes/fails or the updated cursor state. */
function stepBalancedJsExpr(
  text: string,
  state: { i: number; depth: number; regexAllowed: boolean },
  mode: 'brace' | 'vue',
): { done: number } | { i: number; depth: number; regexAllowed: boolean } {
  const atom = skipJsExprAtom(text, state.i, state.regexAllowed)
  if (atom)
    return atom.next === -1
      ? { done: -1 }
      : {
          i: atom.next,
          depth: state.depth,
          regexAllowed: atom.allowsRegexAfter,
        }
  const ch = text[state.i]!
  if (ch === '{')
    return { i: state.i + 1, depth: state.depth + 1, regexAllowed: true }
  if (ch === '}') {
    if (mode === 'vue' && state.depth === 0 && text[state.i + 1] === '}')
      return { done: state.i + 2 }
    if (mode === 'brace' && state.depth === 1) return { done: state.i + 1 }
    return {
      i: state.i + 1,
      depth: Math.max(0, state.depth - 1),
      regexAllowed: false,
    }
  }
  const stepped = advanceExprToken(text, state.i, state.regexAllowed)
  return {
    i: stepped.next,
    depth: state.depth,
    regexAllowed: stepped.regexAllowed,
  }
}

/** Advances past either a balanced `{...}` Svelte/template-literal expression (`mode === 'brace'`) or a Vue `{{ ... }}` mustache interpolation (`mode === 'vue'`), honoring strings, template literals, comments, regex literals, and nested `{}`. Returns offset after the closing delimiter or `-1` when unclosed. */
function skipBalancedJsExpr(
  text: string,
  openIndex: number,
  mode: 'brace' | 'vue',
): number {
  let state = {
    i: openIndex + (mode === 'brace' ? 1 : 2),
    depth: mode === 'brace' ? 1 : 0,
    regexAllowed: true,
  }
  while (state.i < text.length) {
    const next = stepBalancedJsExpr(text, state, mode)
    if ('done' in next) return next.done
    state = next
  }
  return -1
}

/** Advances past a balanced `{...}` JS expression starting at `{`. Returns offset after matching `}` or `-1` when unclosed. */
function skipJsBraceExpression(text: string, openBrace: number): number {
  return skipBalancedJsExpr(text, openBrace, 'brace')
}

/** Advances past a Vue `{{ ... }}` mustache interpolation starting at `{{`. Returns offset after `}}` or `-1` when unclosed. */
function skipVueInterpolation(text: string, openMustache: number): number {
  return skipBalancedJsExpr(text, openMustache, 'vue')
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

/** Scans an unquoted HTML/SFC attribute value starting at `start`, honoring embedded Svelte `{...}` expressions. Returns next offset or `-1` when unclosed. */
function skipUnquotedAttrValue(
  text: string,
  start: number,
  isSvelte: boolean,
): number {
  let i = start
  while (i < text.length && !/[\s>]/.test(text[i]!)) {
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

/** Scans one HTML/SFC attribute (name plus optional `=value`, or Svelte `{...}` shorthand/spread attribute). Returns next offset and whether the attribute name is `src`, or `undefined` when unclosed. */
function scanTagAttribute(
  text: string,
  start: number,
  isSvelte: boolean,
): { next: number; isSrc: boolean } | undefined {
  if (isSvelte && text[start] === '{') {
    const after = skipJsBraceExpression(text, start)
    return after === -1 ? undefined : { next: after, isSrc: false }
  }
  const nameEnd = readAttrNameEnd(text, start)
  if (nameEnd === start) return { next: start + 1, isSrc: false }
  const isSrc = text.slice(start, nameEnd).toLowerCase() === 'src'
  const i = skipWhitespace(text, nameEnd)
  if (text[i] !== '=') return { next: i, isSrc }
  const afterVal = skipAttrValue(text, i + 1, isSvelte)
  return afterVal === -1 ? undefined : { next: afterVal, isSrc }
}

/** Scans from immediately after `<tagName` to the closing `>`, honoring quoted attributes and Svelte `{...}` attribute expressions and detecting a real `src` attribute name. Returns `{ end, selfClosing, hasSrcAttr }` or `undefined` when unclosed. */
function scanOpeningTag(
  text: string,
  afterNameOffset: number,
  isSvelte: boolean,
): { end: number; selfClosing: boolean; hasSrcAttr: boolean } | undefined {
  let hasSrcAttr = false
  let lastWasSlash = false
  let i = afterNameOffset
  while (i < text.length) {
    const ch = text[i]!
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (ch === '>') return { end: i + 1, selfClosing: lastWasSlash, hasSrcAttr }
    if (ch === '/') {
      lastWasSlash = true
      i += 1
      continue
    }
    lastWasSlash = false
    const attr = scanTagAttribute(text, i, isSvelte)
    if (!attr) return undefined
    if (attr.isSrc) hasSrcAttr = true
    i = attr.next
  }
  return undefined
}

/** Finds the exact literal closing `</script>` or `</style>` tag per HTML5 / Svelte / Vue raw-text rules. */
function findRawClosingTag(
  text: string,
  fromOffset: number,
  tagName: 'script' | 'style',
): { closeStart: number; closeEnd: number } | undefined {
  const pattern =
    tagName === 'script'
      ? /<\/script(?:[\s/][^>]*)?>/gi
      : /<\/style(?:[\s/][^>]*)?>/gi
  pattern.lastIndex = fromOffset
  const match = pattern.exec(text)
  if (!match) return undefined
  return { closeStart: match.index, closeEnd: match.index + match[0].length }
}

/** Reads an ASCII/compound tag name (`div`, `Dialog.Root`, `svelte:head`, long component names) immediately after `<` or `</`. */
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
  return { name: match[0].toLowerCase(), end }
}

/** Inspects one `<...>` tag at `index` inside a Vue `<template>` block and returns its end offset and `<template>` depth delta, or `undefined` when unclosed. */
function stepVueTemplateTag(
  text: string,
  index: number,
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
  let depthDelta = 0
  if (tag.name === 'template')
    depthDelta = closing ? -1 : scanned.selfClosing ? 0 : 1
  return { nextIndex: scanned.end, depthDelta }
}

/** Scans inside a top-level Vue `<template ...>...</template>` block while tracking nested `<template>` depth and skipping HTML comments, quoted attributes, and `{{ ... }}` interpolations. Returns offset after closing `</template>` or `-1` when unclosed. */
function skipVueTemplateBlock(text: string, afterOpenTag: number): number {
  let depth = 1
  let i = afterOpenTag
  while (i < text.length) {
    const nextLt = text.indexOf('<', i)
    const nextMustache = text.indexOf('{{', i)
    if (nextLt === -1 && nextMustache === -1) return -1
    if (nextMustache !== -1 && (nextLt === -1 || nextMustache < nextLt)) {
      const afterInterp = skipVueInterpolation(text, nextMustache)
      if (afterInterp === -1) return -1
      i = afterInterp
      continue
    }
    const step = stepVueTemplateTag(text, nextLt)
    if (!step) return -1
    depth += step.depthDelta
    if (depth === 0) return step.nextIndex
    i = step.nextIndex
  }
  return -1
}

/** Advances past an embedded non-self-closing `<script>` or `<style>` inside `<svelte:head>`, or returns `scanned.end` for other tags. */
function advanceSvelteHeadElement(
  text: string,
  tagName: string,
  closing: boolean,
  scanned: { end: number; selfClosing: boolean },
): { nextIndex: number; closedHead: boolean } | undefined {
  if (closing && tagName === 'svelte:head')
    return { nextIndex: scanned.end, closedHead: true }
  if (closing || scanned.selfClosing)
    return { nextIndex: scanned.end, closedHead: false }
  if (tagName !== 'script' && tagName !== 'style')
    return { nextIndex: scanned.end, closedHead: false }
  const close = findRawClosingTag(text, scanned.end, tagName)
  return close ? { nextIndex: close.closeEnd, closedHead: false } : undefined
}

/** Inspects one `<...>` tag inside `<svelte:head>...</svelte:head>` and returns its next offset and whether it closes `svelte:head`, or `undefined` when unclosed. */
function stepSvelteHeadTag(
  text: string,
  index: number,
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
  return advanceSvelteHeadElement(text, tag.name, closing, scanned)
}

/** Skips a `<svelte:head>...</svelte:head>` block so embedded `<style>` or `<script type="application/ld+json">` inside `<svelte:head>` are never misclassified as top-level component blocks. Returns offset after `</svelte:head>` or `-1` when unclosed. */
function skipSvelteHeadBlock(text: string, afterOpenTag: number): number {
  let i = afterOpenTag
  while (i < text.length) {
    const nextLt = text.indexOf('<', i)
    const nextBrace = text.indexOf('{', i)
    if (nextLt === -1) return -1
    if (nextBrace !== -1 && nextBrace < nextLt) {
      const after = skipJsBraceExpression(text, nextBrace)
      if (after === -1) return -1
      i = after
      continue
    }
    const step = stepSvelteHeadTag(text, nextLt)
    if (!step) return -1
    if (step.closedHead) return step.nextIndex
    i = step.nextIndex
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

/** Records one top-level `<script>` or `<style>` block (self-closing or raw-text-closed) and returns the next scan offset or an ambiguity reason. */
function scanSfcRawBlock(
  sourceText: string,
  tagStartOffset: number,
  tagName: 'script' | 'style',
  scanned: { end: number; selfClosing: boolean; hasSrcAttr: boolean },
  lineStarts: readonly number[],
  blocks: RuntimeSfcBlock[],
): { nextIndex: number } | { ambiguousReason: string } {
  if (scanned.selfClosing) {
    blocks.push(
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
  const close = findRawClosingTag(sourceText, scanned.end, tagName)
  if (!close) return { ambiguousReason: `unclosed <${tagName}> block` }
  blocks.push(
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

/** Skips a paired container block (`<template>` in Vue or `<svelte:head>` in Svelte) if `tagName` matches, returning `undefined` when not a container block. */
function skipPairedContainerElement(
  sourceText: string,
  tagName: string,
  scanned: { end: number; selfClosing: boolean },
  isVue: boolean,
): { nextIndex: number } | { ambiguousReason: string } | undefined {
  if (scanned.selfClosing) return undefined
  if (isVue && tagName === 'template') {
    const after = skipVueTemplateBlock(sourceText, scanned.end)
    return after === -1
      ? { ambiguousReason: 'unclosed <template> block' }
      : { nextIndex: after }
  }
  if (!isVue && tagName === 'svelte:head') {
    const after = skipSvelteHeadBlock(sourceText, scanned.end)
    return after === -1
      ? { ambiguousReason: 'unclosed <svelte:head> block' }
      : { nextIndex: after }
  }
  return undefined
}

/** Handles a parsed opening top-level tag (`<template>`, `<svelte:head>`, `<script>`, `<style>`, or ordinary HTML element). */
function scanTopLevelOpeningElement(
  sourceText: string,
  i: number,
  tagName: string,
  scanned: { end: number; selfClosing: boolean; hasSrcAttr: boolean },
  isVue: boolean,
  lineStarts: readonly number[],
  blocks: RuntimeSfcBlock[],
): { nextIndex: number } | { ambiguousReason: string } {
  const skippedContainer = skipPairedContainerElement(
    sourceText,
    tagName,
    scanned,
    isVue,
  )
  if (skippedContainer) return skippedContainer
  if (tagName === 'script' || tagName === 'style')
    return scanSfcRawBlock(sourceText, i, tagName, scanned, lineStarts, blocks)
  return { nextIndex: scanned.end }
}

/** Advances one top-level HTML/SFC tag at `i` (`sourceText[i] === '<'`), pushing any `<script>` or `<style>` block or returning an ambiguity reason. */
function scanTopLevelTag(
  sourceText: string,
  i: number,
  isVue: boolean,
  lineStarts: readonly number[],
  blocks: RuntimeSfcBlock[],
): { nextIndex: number } | { ambiguousReason: string } {
  if (sourceText.startsWith('<!--', i)) return scanHtmlComment(sourceText, i)
  const closing = sourceText[i + 1] === '/'
  const tag = readTagName(sourceText, closing ? i + 2 : i + 1)
  if (!tag) return { nextIndex: i + 1 }
  const scanned = scanOpeningTag(sourceText, tag.end, !isVue)
  if (!scanned) return { ambiguousReason: `unclosed <${tag.name}> tag` }
  if (closing)
    return tag.name === 'script' || tag.name === 'style'
      ? { ambiguousReason: `stray closing </${tag.name}> tag` }
      : { nextIndex: scanned.end }
  return scanTopLevelOpeningElement(
    sourceText,
    i,
    tag.name,
    scanned,
    isVue,
    lineStarts,
    blocks,
  )
}

/**
 * Scans top-level `<script>` and `<style>` blocks of a `.svelte` or `.vue` file with strict HTML5/SFC raw-text closing rules and exact 1-based line + UTF-16 column boundaries.
 *
 * Why it exists: runtime breakpoint containment and Svelte HMR `<style>` verification need exact physical line/column bounds and must never let `// </script>` swallow markup or let `<script>` strings, Svelte attribute/mustache expressions, or `<svelte:head><style>` spoof top-level blocks.
 *
 * @param sourceText - Exact UTF-16 source text from disk.
 * @param sourcePath - Workspace-relative or absolute path whose extension selects `.svelte` vs `.vue` scanning.
 * @returns Top-level `<script>` and `<style>` blocks plus whether the structure was ambiguous.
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
  if (!isVue && !isSvelte) return { blocks: [], ambiguous: false }
  const lineStarts = computeLineStarts(sourceText)
  const blocks: RuntimeSfcBlock[] = []
  let i = 0
  while (i < sourceText.length) {
    const ch = sourceText[i]
    if (isSvelte && ch === '{') {
      const after = skipJsBraceExpression(sourceText, i)
      if (after === -1)
        return { blocks, ambiguous: true, reason: 'unclosed Svelte expression' }
      i = after
      continue
    }
    if (ch !== '<') {
      i += 1
      continue
    }
    const step = scanTopLevelTag(sourceText, i, isVue, lineStarts, blocks)
    if ('ambiguousReason' in step)
      return { blocks, ambiguous: true, reason: step.ambiguousReason }
    i = step.nextIndex
  }
  return { blocks, ambiguous: false }
}

/** Checks whether a 1-based `(line, column)` lies strictly inside one block's inner content span `[startLine:startColumn, endLine:endColumnExclusive)`. */
function isPositionInBlockContent(
  block: RuntimeSfcBlock,
  line: number,
  column: number,
): boolean {
  if (line < block.startLine || line > block.endLine) return false
  if (line === block.startLine && column < block.startColumn) return false
  if (line === block.endLine && column >= block.endColumnExclusive) return false
  return true
}

/** Checks whether a 1-based `(line, column)` lies anywhere within a block's outer tag span `[tagStartLine:tagStartColumn, tagEndLine:tagEndColumnExclusive)`. */
function isPositionInBlockOuterSpan(
  block: RuntimeSfcBlock,
  line: number,
  column: number,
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
  line: number,
  column: number,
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
  line: number,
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
  line: number,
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
  line: number,
  column: number,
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
  line: number,
  column = 1,
  preSplitLines?: readonly string[],
): SfcDeclaredRegionOutcome {
  const scanned = scanRuntimeComponentBlocks(sourceText, sourcePath)
  if (scanned.ambiguous)
    return {
      kind: 'ambiguous',
      reason: scanned.reason ?? 'ambiguous SFC block boundaries',
    }
  // Exact content-span hit always wins, disambiguating same-line `<script>a</script><script setup>b</script>`.
  const contentHit = scanned.blocks.find((block) =>
    isPositionInBlockContent(block, line, column),
  )
  if (contentHit) {
    if (contentHit.kind === 'style') return { kind: 'style', block: contentHit }
    if (contentHit.hasSrcAttr)
      return {
        kind: 'ambiguous',
        reason:
          'external <script src="..."> blocks are not sealed inline; declare the stop in the referenced script file instead',
      }
    return { kind: 'script', block: contentHit }
  }
  const sourceLines = preSplitLines ?? sourceText.split(/\r\n|\r|\n/)
  const lineBlocks = scanned.blocks.filter(
    (block) => line >= block.tagStartLine && line <= block.tagEndLine,
  )
  const tagHit = resolveLineTagHit(
    lineBlocks,
    sourceLines[line - 1] ?? '',
    line,
    column,
  )
  if (!tagHit)
    return {
      kind: 'template',
      forbiddenBlocks: scanned.blocks,
      forbiddenOnlyLines: computeForbiddenOnlyLines(
        sourceLines,
        scanned.blocks,
      ),
    }
  if (tagHit.kind === 'style') return { kind: 'style', block: tagHit }
  if (lineBlocks.length > 1)
    return {
      kind: 'ambiguous',
      reason: `multiple top-level SFC blocks share line ${line}; declare a column inside one block or place each block on its own line`,
    }
  if (tagHit.hasSrcAttr)
    return {
      kind: 'ambiguous',
      reason:
        'external <script src="..."> blocks are not sealed inline; declare the stop in the referenced script file instead',
    }
  return { kind: 'script', block: tagHit }
}

/** Returns the script-content slice of one 1-based physical line inside `block`, space-padded to preserve UTF-16 column offsets. */
function sliceScriptBlockLine(
  lineText: string,
  line: number,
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
  line: number,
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
