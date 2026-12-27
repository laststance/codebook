import type { ZeroBasedColumn, ZeroBasedLine } from '../domainTypes'
import {
  DEFAULT_SOURCE_MAP_LIMITS,
  type SourceMapLimits,
} from '../sourceMapLimits'

import { walkSourceMapSegments } from './walkSourceMapSegments'

/** Matches a single inline base64 JSON source map directive at the exact end of a served Vite module, preceded by Vite's appended LF. */
const TRAILING_INLINE_MAP =
  /\n\/\/# sourceMappingURL=data:application\/json(?:;charset=utf-8)?;base64,[A-Za-z\d+/=]+$/

/** Line separators that break 1:1 line-number agreement between Vite's identity map and line splitting. */
const UNSUPPORTED_LINE_SEPARATORS = /[\u2028\u2029]/

/**
 * Strips Vite's single trailing `//# sourceMappingURL=data:application/json…` directive and its one preceding LF without trimming any other trailing whitespace.
 *
 * Why it exists: Vite's `sourcemap.ts` appends `\n//# sourceMappingURL=…` to `transformResult.code`; stripping only that exact suffix lets verification compare the served body byte-for-byte against `sourcesContent[0]` and the launcher's `transformResult.code`. Called by {@link selectViteLibraryCandidate} and {@link normalizeServedMap}.
 *
 * @param javascript - The raw served JavaScript module text.
 * @returns The served module body before the appended LF and trailing map directive, or `undefined` when no inline map sits at the exact end (callers verify directive uniqueness separately via `readInlineServedMap`).
 * @example
 * stripTrailingInlineSourceMap('export const a = 1\n\n//# sourceMappingURL=data:application/json;base64,e30=')
 * // => 'export const a = 1\n'
 */
export function stripTrailingInlineSourceMap(
  javascript: string,
): string | undefined {
  const match = TRAILING_INLINE_MAP.exec(javascript)
  if (!match) return undefined
  return javascript.slice(0, match.index)
}

/** Checks that one decoded source-map segment maps strictly 1:1 from `(line, column)` of source index 0 to the same in-bounds coordinate in `lines`, in non-decreasing column order. */
function isIdentitySegment(
  segment: {
    generatedLine: ZeroBasedLine
    generatedColumn: ZeroBasedColumn
    original?: {
      sourceIndex: number
      line: ZeroBasedLine
      column: ZeroBasedColumn
    }
  },
  lines: readonly string[],
  cursor: { line: ZeroBasedLine; column: ZeroBasedColumn },
): boolean {
  const { original, generatedLine, generatedColumn } = segment
  if (
    original === undefined ||
    original.sourceIndex !== 0 ||
    original.line !== generatedLine ||
    original.column !== generatedColumn
  )
    return false
  const lineText = lines[generatedLine]
  if (lineText === undefined || generatedColumn > lineText.length) return false
  if (generatedLine === cursor.line && generatedColumn < cursor.column)
    return false
  cursor.line = generatedLine
  cursor.column = generatedColumn
  return true
}

/**
 * Verifies that a single-source Vite fallback map's `mappings` string is a complete, in-bounds, ordered 1:1 identity map against `text`.
 *
 * Why it exists: having `sourcesContent[0] === servedBody` alone does not prove `mappings` maps every position onto itself; verifying every segment closes the gap where a non-identity map could map generated lines to different original lines. Called by {@link selectViteLibraryCandidate} and {@link normalizeServedMap} before accepting an import-specifier rewrite fallback.
 *
 * @param mappings - The inline map's VLQ `mappings` string.
 * @param text - The retained source text (`sourcesContent[0]`) to check coordinates against.
 * @param limits - Source-map scan bounds; defaults to {@link DEFAULT_SOURCE_MAP_LIMITS}.
 * @returns `true` only when the entire scan completes, finds at least one segment, `text` carries no U+2028/U+2029, and every segment is an ordered in-bounds identity mapping onto source index 0.
 * @example
 * isVerifiedIdentityMappings('AAAA;AACA', 'a\nb') // => true
 */
export function isVerifiedIdentityMappings(
  mappings: string,
  text: string,
  limits: SourceMapLimits = DEFAULT_SOURCE_MAP_LIMITS,
): boolean {
  if (UNSUPPORTED_LINE_SEPARATORS.test(text)) return false
  const lines = text.split(/\r\n|\r|\n/)
  let valid = true
  let count = 0
  const cursor = { line: -1, column: -1 }
  try {
    const complete = walkSourceMapSegments(
      mappings,
      (segment) => {
        count += 1
        if (valid && !isIdentitySegment(segment, lines, cursor)) valid = false
      },
      limits,
    )
    return complete && valid && count > 0
  } catch {
    return false
  }
}
