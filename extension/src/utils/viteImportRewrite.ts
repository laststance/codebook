import type { OneBasedLine } from '../domainTypes'
import { sha256 } from '../runtimeSupport/utils/sha256'

/** AST node kinds whose `.source` property holds an ESM module specifier rewritten by `vite:import-analysis`. */
type EsmSpecifierKind =
  | 'ImportDeclaration'
  | 'ExportNamedDeclaration'
  | 'ExportAllDeclaration'
  | 'ImportExpression'

const ESM_SPECIFIER_KINDS: ReadonlySet<string> = new Set<EsmSpecifierKind>([
  'ImportDeclaration',
  'ExportNamedDeclaration',
  'ExportAllDeclaration',
  'ImportExpression',
])

/** Line separators whose handling can diverge from `\r\n`/`\n` coordinate counting. */
const UNSUPPORTED_LINE_SEPARATORS = /[\u2028\u2029]/

/** ASCII control characters or newlines disallowed inside a Vite-rewritten module URL literal. */
const CONTROL_OR_NEWLINE = /[\x00-\x1F\x7F\r\n]/

/** One ESTree module-specifier literal span inside a parsed ES module. */
type EsmSpecifierSpan = Readonly<{
  kind: EsmSpecifierKind
  start: number
  end: number
  value: string
}>

/** Outcome of {@link verifyImportSpecifierRewrite}. */
type ImportRewriteVerification =
  | {
      ok: true
      preHash: string
      postHash: string
      changedLines: number[]
    }
  | { ok: false; reason: string }

/** Checks that `[start, end)` is an in-bounds integer range within `sourceLength`. */
function isValidRange(
  start: unknown,
  end: unknown,
  sourceLength: number,
): start is number {
  return (
    typeof start === 'number' &&
    typeof end === 'number' &&
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    end > start &&
    end <= sourceLength
  )
}

/** Reads a static string literal (or a zero-expression template literal on dynamic `import(\`…\`)`) from an ESTree `.source` node. */
function readSpecifierNode(
  kind: EsmSpecifierKind,
  node: unknown,
  sourceLength: number,
): EsmSpecifierSpan | undefined {
  if (typeof node !== 'object' || node === null) return undefined
  const record = node as Record<string, unknown>
  const { type, start, end } = record
  if (!isValidRange(start, end, sourceLength)) return undefined
  const endOffset = end as number
  if (type === 'Literal' && typeof record.value === 'string')
    return { kind, start, end: endOffset, value: record.value }
  if (kind === 'ImportExpression' && type === 'TemplateLiteral')
    return readStaticTemplateSpecifier(record, start, endOffset)
  return undefined
}

/** Reads a template literal without substitutions (`import(\`./a.js\`)`); computed templates are rejected. */
function readStaticTemplateSpecifier(
  record: Record<string, unknown>,
  start: number,
  end: number,
): EsmSpecifierSpan | undefined {
  const { expressions, quasis } = record
  if (
    !Array.isArray(expressions) ||
    expressions.length !== 0 ||
    !Array.isArray(quasis) ||
    quasis.length !== 1
  )
    return undefined
  const quasi = quasis[0] as { value?: { cooked?: unknown } } | undefined
  const cooked = quasi?.value?.cooked
  if (typeof cooked !== 'string') return undefined
  return { kind: 'ImportExpression', start, end, value: cooked }
}

/** Pushes child ESTree values onto an explicit traversal stack in reverse order so popping visits in source order. */
function pushChildNodes(
  stack: unknown[],
  record: Record<string, unknown>,
): void {
  const values = Object.values(record)
  for (let index = values.length - 1; index >= 0; index -= 1) {
    const child = values[index]
    if (Array.isArray(child)) {
      for (let item = child.length - 1; item >= 0; item -= 1)
        stack.push(child[item])
    } else if (typeof child === 'object' && child !== null) {
      stack.push(child)
    }
  }
}

/** Checks whether an ESTree record carries an ESM module `.source` node and extracts its literal span. */
function inspectSpecifierRecord(
  record: Record<string, unknown>,
  sourceLength: number,
): { matched: false } | { matched: true; span: EsmSpecifierSpan | undefined } {
  if (typeof record.type !== 'string' || !ESM_SPECIFIER_KINDS.has(record.type))
    return { matched: false }
  if (record.source === null || record.source === undefined)
    return { matched: false }
  return {
    matched: true,
    span: readSpecifierNode(
      record.type as EsmSpecifierKind,
      record.source,
      sourceLength,
    ),
  }
}

/** Verifies ascending, non-overlapping spans after sorting by `start`. */
function hasOverlappingSpans(spans: readonly EsmSpecifierSpan[]): boolean {
  for (let index = 1; index < spans.length; index += 1)
    if (spans[index]!.start < spans[index - 1]!.end) return true
  return false
}

/**
 * Extracts every ESM static/dynamic module specifier literal span from an ESTree AST in ascending, non-overlapping source order.
 *
 * Why it exists: Vite's `this.parse(code)` returns a standard ESTree AST across Vite 6, 7 (Rollup/Acorn) and 8 (Rolldown/Oxc), avoiding regex heuristics on strings, comments, or regex literals. Called by {@link verifyImportSpecifierRewrite}.
 *
 * @param ast - Root ESTree `Program` node returned by `this.parse(code)`.
 * @param source - Exact module text that `ast` was parsed from.
 * @returns Sorted non-overlapping specifier spans, or `undefined` when an ESM `.source` node is non-literal (e.g. computed `import(expr)`) or spans overlap.
 * @example
 * extractEsmSpecifierSpans(ast, "import './a.js'") // => [{ kind: 'ImportDeclaration', start: 7, end: 15, value: './a.js' }]
 */
function extractEsmSpecifierSpans(
  ast: unknown,
  source: string,
): EsmSpecifierSpan[] | undefined {
  if (typeof ast !== 'object' || ast === null) return undefined
  const spans: EsmSpecifierSpan[] = []
  const stack: unknown[] = [ast]
  while (stack.length > 0) {
    const current = stack.pop()
    if (typeof current !== 'object' || current === null) continue
    const record = current as Record<string, unknown>
    const inspected = inspectSpecifierRecord(record, source.length)
    if (inspected.matched) {
      if (!inspected.span) return undefined
      spans.push(inspected.span)
    }
    pushChildNodes(stack, record)
  }
  spans.sort((left, right) => left.start - right.start)
  return hasOverlappingSpans(spans) ? undefined : spans
}

/** Tells whether a rewritten specifier value is a Vite-served same-origin root-relative module URL path (not protocol-relative `//` or `/\`, no backslashes, newlines, or control chars). */
function isViteRewrittenSpecifier(value: string): boolean {
  return (
    value.startsWith('/') &&
    !value.startsWith('//') &&
    !value.includes('\\') &&
    !CONTROL_OR_NEWLINE.test(value)
  )
}

/** Advances a monotonic 1-based line cursor through `text` up to `targetOffset` so specifier line lookup stays linear across large modules. */
function advanceLineCursor(
  text: string,
  cursor: { offset: number; line: OneBasedLine },
  targetOffset: number,
): number {
  for (let index = cursor.offset; index < targetOffset; index += 1) {
    const code = text.charCodeAt(index)
    if (code === 10) cursor.line += 1
    else if (code === 13 && text.charCodeAt(index + 1) !== 10) cursor.line += 1
  }
  cursor.offset = targetOffset
  return cursor.line
}

/** Compares one aligned pair of specifier literals, returning a failure reason or the changed 1-based line number (or `null` when identical). */
function compareSpecifierPair(
  preCode: string,
  postCode: string,
  preSpan: EsmSpecifierSpan,
  postSpan: EsmSpecifierSpan,
  lineCursor: { offset: number; line: OneBasedLine },
): { ok: true; changedLine: number | null } | { ok: false; reason: string } {
  if (preSpan.kind !== postSpan.kind)
    return { ok: false, reason: 'specifier-kind-changed' }
  const preRaw = preCode.slice(preSpan.start, preSpan.end)
  const postRaw = postCode.slice(postSpan.start, postSpan.end)
  if (preRaw === postRaw) return { ok: true, changedLine: null }
  if (/[\r\n]/.test(preRaw) || /[\r\n]/.test(postRaw))
    return { ok: false, reason: 'multiline-specifier' }
  if (!isViteRewrittenSpecifier(postSpan.value))
    return { ok: false, reason: 'non-vite-specifier' }
  return {
    ok: true,
    changedLine: advanceLineCursor(preCode, lineCursor, preSpan.start),
  }
}

/**
 * Proves that `postCode` differs from `preCode` exclusively in single-line ESM module specifier literals rewritten by Vite into root-relative module URLs.
 *
 * Why it exists: Vite's `vite:import-analysis` rewrites ESM specifiers on un-transpiled `.js` modules without emitting an original-source map. Running this check inside the owned launcher against the exact `preCode` entering `vite:import-analysis` and the resulting `transformResult.code` proves zero logic, comment, attribute, or HMR mutations occurred. Called by {@link createViteTransformObserver}.
 *
 * @param preCode - Exact module source entering `vite:import-analysis`.
 * @param postCode - Exact module source produced by `vite:import-analysis` (`transformResult.code`).
 * @param parse - ESTree parser (`this.parse` from Vite's plugin context).
 * @returns Verification result with `preHash`, `postHash`, and sorted 1-based `changedLines` on success.
 * @example
 * verifyImportSpecifierRewrite("import './a.js'\n", 'import "/@fs/a.js"\n', parse)
 * // => { ok: true, preHash: '…', postHash: '…', changedLines: [1] }
 */
export function verifyImportSpecifierRewrite(
  preCode: string,
  postCode: string,
  parse: (code: string) => unknown,
): ImportRewriteVerification {
  if (
    UNSUPPORTED_LINE_SEPARATORS.test(preCode) ||
    UNSUPPORTED_LINE_SEPARATORS.test(postCode)
  )
    return { ok: false, reason: 'unsupported-line-separator' }
  let preAst: unknown
  let postAst: unknown
  try {
    preAst = parse(preCode)
    postAst = parse(postCode)
  } catch {
    return { ok: false, reason: 'parse-failed' }
  }
  const preSpans = extractEsmSpecifierSpans(preAst, preCode)
  const postSpans = extractEsmSpecifierSpans(postAst, postCode)
  if (!preSpans || !postSpans || preSpans.length !== postSpans.length)
    return { ok: false, reason: 'specifier-count-mismatch' }
  if (preSpans.length === 0) return { ok: false, reason: 'no-specifiers' }
  const changed = new Set<number>()
  const lineCursor = { offset: 0, line: 1 }
  let preCursor = 0
  let postCursor = 0
  for (let index = 0; index < preSpans.length; index += 1) {
    const preSpan = preSpans[index]!
    const postSpan = postSpans[index]!
    if (
      preCode.slice(preCursor, preSpan.start) !==
      postCode.slice(postCursor, postSpan.start)
    )
      return { ok: false, reason: 'non-specifier-diff' }
    const comparison = compareSpecifierPair(
      preCode,
      postCode,
      preSpan,
      postSpan,
      lineCursor,
    )
    if (!comparison.ok) return comparison
    if (comparison.changedLine !== null) changed.add(comparison.changedLine)
    preCursor = preSpan.end
    postCursor = postSpan.end
  }
  if (preCode.slice(preCursor) !== postCode.slice(postCursor))
    return { ok: false, reason: 'non-specifier-diff' }
  if (changed.size === 0) return { ok: false, reason: 'no-changed-specifiers' }
  return {
    ok: true,
    preHash: sha256(preCode),
    postHash: sha256(postCode),
    changedLines: [...changed].sort((left, right) => left - right),
  }
}

/** Tells whether any 1-based line in `changedLines` falls inside `[startLine, endLine]` inclusive. */
export function lineIntersectsRange(
  changedLines: readonly number[],
  startLine: OneBasedLine,
  endLine: OneBasedLine,
): boolean {
  return changedLines.some((line) => line >= startLine && line <= endLine)
}
