import { extname } from 'node:path'

import { VITE_SFC_EXTENSIONS } from '../constants'

import type { MappedPositionsScan } from './sourceMapMappedPositions'

/** 1-based physical line and 1-based UTF-16 column span of a top-level `<script>` or `<style>` block in a `.svelte` or `.vue` file. */
type RuntimeSfcBlock = Readonly<{
  kind: 'script' | 'style'
  /** UTF-16 offset of the opening `<script` or `<style` tag. */
  tagStartOffset: number
  /** UTF-16 offset immediately after the opening tag's closing `>`. */
  contentStartOffset: number
  /** UTF-16 offset of the closing `</script` or `</style` tag. */
  closeTagOffset: number
  /** UTF-16 offset immediately after the closing tag's `>`. */
  tagEndOffset: number
  /** 1-based physical line where the opening tag starts. */
  tagStartLine: number
  /** 1-based UTF-16 column where the opening tag starts on `tagStartLine`. */
  tagStartColumn: number
  /** 1-based physical line where the block's inner content starts. */
  startLine: number
  /** 1-based UTF-16 column where the block's inner content starts on `startLine`. */
  startColumn: number
  /** 1-based physical line where the closing tag begins (inclusive last line of inner content). */
  endLine: number
  /** 1-based UTF-16 column immediately after inner content on `endLine` (exclusive upper bound). */
  endColumnExclusive: number
  /** 1-based physical line where the closing tag's `>` ends. */
  tagEndLine: number
  /** 1-based UTF-16 column immediately after the closing tag's `>` on `tagEndLine` (exclusive upper bound). */
  tagEndColumnExclusive: number
  /** Whether the opening tag declared an external `src` attribute. */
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
  | Readonly<{ kind: 'template'; forbiddenBlocks: readonly RuntimeSfcBlock[] }>

/** Classification of a declared SFC stop position before breakpoint placement. */
type SfcDeclaredRegionOutcome =
  | SfcStopRegion
  | Readonly<{ kind: 'style'; block: RuntimeSfcBlock }>
  | Readonly<{ kind: 'ambiguous'; reason: string }>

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

/** Scans from immediately after `<tagName` to the closing `>` while respecting single- and double-quoted attributes. Returns `{ end, selfClosing, hasSrcAttr }` or `undefined` when unclosed. */
function scanOpeningTag(
  text: string,
  afterNameOffset: number,
): { end: number; selfClosing: boolean; hasSrcAttr: boolean } | undefined {
  let quote: '"' | "'" | undefined
  for (let i = afterNameOffset; i < text.length; i += 1) {
    const ch = text[i]!
    if (quote) {
      if (ch === quote) quote = undefined
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '>') {
      const attrText = text.slice(afterNameOffset, i)
      const selfClosing = /\/\s*$/.test(attrText)
      const hasSrcAttr = /(?:^|\s)src(?:\s*=|\s|$|\/)/i.test(attrText)
      return { end: i + 1, selfClosing, hasSrcAttr }
    }
  }
  return undefined
}

/** Advances past a quoted JS string or template literal (including nested `${...}` interpolations) inside a Svelte mustache. Returns offset after closing quote or `-1` when unclosed. */
function skipMustacheQuotedString(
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
      const afterSub = skipSvelteMustache(text, i + 1)
      if (afterSub === -1) return -1
      i = afterSub
      continue
    }
    if (ch === quote) return i + 1
    i += 1
  }
  return -1
}

/** Advances past a JS line or block comment starting at `index` inside a Svelte mustache. Returns offset after comment, `index` when not a comment, or `-1` when unclosed. */
function skipMustacheComment(text: string, index: number): number {
  const next = text[index + 1]
  if (next === '/') {
    const nl = text.indexOf('\n', index + 2)
    return nl === -1 ? text.length : nl + 1
  }
  if (next === '*') {
    const end = text.indexOf('*/', index + 2)
    return end === -1 ? -1 : end + 2
  }
  return index
}

/** Advances past a JS string, template literal, or comment starting at `index` inside a Svelte `{...}` mustache expression. Returns the next index or `-1` when unclosed. */
function skipSvelteMustacheAtom(text: string, index: number): number {
  const ch = text[index]
  if (ch === "'" || ch === '"' || ch === '`')
    return skipMustacheQuotedString(text, index, ch)
  if (ch === '/') return skipMustacheComment(text, index)
  return index
}

/** Advances past a balanced top-level Svelte `{...}` mustache expression starting at `{`. Returns the offset after `}` or `-1` when unclosed. */
function skipSvelteMustache(text: string, openBrace: number): number {
  let depth = 1
  let i = openBrace + 1
  while (i < text.length) {
    const atomEnd = skipSvelteMustacheAtom(text, i)
    if (atomEnd === -1) return -1
    if (atomEnd > i) {
      i = atomEnd
      continue
    }
    const ch = text[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i + 1
    }
    i += 1
  }
  return -1
}

/** Finds the exact literal closing `</script>` or `</style>` tag per HTML5 / Svelte / Vue raw-text rules. */
function findRawClosingTag(
  text: string,
  fromOffset: number,
  tagName: 'script' | 'style',
): { closeStart: number; closeEnd: number } | undefined {
  const pattern =
    tagName === 'script'
      ? /<\/script(?:\s[^>]*)?>/gi
      : /<\/style(?:\s[^>]*)?>/gi
  pattern.lastIndex = fromOffset
  const match = pattern.exec(text)
  if (!match) return undefined
  return { closeStart: match.index, closeEnd: match.index + match[0].length }
}

/** Reads an ASCII tag name immediately after `<` or `</`. */
function readTagName(
  text: string,
  start: number,
): { name: string; end: number } | undefined {
  const match = /^[A-Za-z][A-Za-z0-9:-]*/.exec(text.slice(start, start + 32))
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
    const endComment = text.indexOf('-->', index + 4)
    return endComment === -1
      ? undefined
      : { nextIndex: endComment + 3, depthDelta: 0 }
  }
  const closing = text[index + 1] === '/'
  const tag = readTagName(text, closing ? index + 2 : index + 1)
  if (!tag) return { nextIndex: index + 1, depthDelta: 0 }
  const scanned = scanOpeningTag(text, tag.end)
  if (!scanned) return undefined
  let depthDelta = 0
  if (tag.name === 'template')
    depthDelta = closing ? -1 : scanned.selfClosing ? 0 : 1
  return { nextIndex: scanned.end, depthDelta }
}

/** Scans inside a top-level Vue `<template ...>...</template>` block while tracking nested `<template>` depth and skipping HTML comments and quoted attributes. Returns offset after closing `</template>` or `-1` when unclosed. */
function skipVueTemplateBlock(text: string, afterOpenTag: number): number {
  let depth = 1
  let i = afterOpenTag
  while (i < text.length) {
    const nextLt = text.indexOf('<', i)
    if (nextLt === -1) return -1
    const step = stepVueTemplateTag(text, nextLt)
    if (!step) return -1
    depth += step.depthDelta
    if (depth === 0) return step.nextIndex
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
  const endComment = sourceText.indexOf('-->', i + 4)
  return endComment === -1
    ? { ambiguousReason: 'unclosed HTML comment' }
    : { nextIndex: endComment + 3 }
}

/** Handles a parsed opening top-level tag (`<template>`, `<script>`, `<style>`, or ordinary HTML element). */
function scanTopLevelOpeningElement(
  sourceText: string,
  i: number,
  tagName: string,
  scanned: { end: number; selfClosing: boolean; hasSrcAttr: boolean },
  isVue: boolean,
  lineStarts: readonly number[],
  blocks: RuntimeSfcBlock[],
): { nextIndex: number } | { ambiguousReason: string } {
  if (isVue && tagName === 'template' && !scanned.selfClosing) {
    const afterTemplate = skipVueTemplateBlock(sourceText, scanned.end)
    return afterTemplate === -1
      ? { ambiguousReason: 'unclosed <template> block' }
      : { nextIndex: afterTemplate }
  }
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
  const scanned = scanOpeningTag(sourceText, tag.end)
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
 * Why it exists: runtime breakpoint containment and Svelte HMR `<style>` verification need exact physical line/column bounds and must never let `// </script>` swallow markup or let `<script>` strings spoof `</style>`.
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
      const after = skipSvelteMustache(sourceText, i)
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

/** Checks whether a 1-based line can contain any position inside `region` (used by line-level binding rules). */
export function isLineAllowedBySfcRegion(
  region: SfcStopRegion,
  line: number,
): boolean {
  if (region.kind === 'script')
    return line >= region.block.startLine && line <= region.block.endLine
  // A line strictly inside a multi-line forbidden `<script>` or `<style>` interior holds no template code.
  return !region.forbiddenBlocks.some(
    (block) => line > block.tagStartLine && line < block.tagEndLine,
  )
}

/**
 * Classifies a declared stop's 1-based `(line, column)` within a `.svelte` or `.vue` file.
 *
 * @param sourceText - Sealed source text from disk.
 * @param sourcePath - Stop file path.
 * @param line - Declared 1-based line.
 * @param column - Declared 1-based UTF-16 column (defaults to `1`).
 * @returns The allowed region (`script` or `template`), or `style` / `ambiguous` for refusal.
 * @example
 * resolveSfcStopRegion('<script>\nconst x = 1\n</script>', 'src/App.svelte', 2, 1)
 */
export function resolveSfcStopRegion(
  sourceText: string,
  sourcePath: string,
  line: number,
  column = 1,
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
  // Fall back to outer tag span when column lands on `<script ...>` or `<style ...>` (e.g. default column 1).
  const lineBlocks = scanned.blocks.filter(
    (block) => line >= block.tagStartLine && line <= block.tagEndLine,
  )
  const tagHit = lineBlocks.find((block) =>
    isPositionInBlockOuterSpan(block, line, column),
  )
  if (!tagHit) return { kind: 'template', forbiddenBlocks: scanned.blocks }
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

/** Filters a source-map scan strictly to positions permitted by `region`. */
export function filterMappedPositionsBySfcRegion(
  scan: MappedPositionsScan,
  region: SfcStopRegion,
): MappedPositionsScan {
  return {
    complete: scan.complete,
    positions: scan.positions.filter((pos) =>
      isPositionInSfcRegion(region, pos.line, pos.column),
    ),
  }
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

export function extractScriptBlockLines(
  sourceLines: readonly string[],
  block: RuntimeSfcBlock,
): string[] {
  return sourceLines.map((lineText, zeroBased) =>
    sliceScriptBlockLine(lineText, zeroBased + 1, block),
  )
}

/** Strips any forbidden `<script>`/`<style>` outer tag spans on `line` so template blank/comment detection ignores sibling script/style tags sharing the same physical line. */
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
  return text.length === 0 || /^<!--[\s\S]*-->$/.test(text)
}
