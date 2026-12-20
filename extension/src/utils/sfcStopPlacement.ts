import { viteRefusal } from '../viteRefusals'

import type { configuredStops } from './configuredStops'
import { createBindingLineRule } from './createBindingLineRule'
import { declaredInspectionBindings } from './declaredInspectionBindings'
import {
  isBlankOrCommentLine,
  isBlankOrCommentLineText,
} from './isBlankOrCommentLine'
import {
  extractScriptBlockLines,
  filterMappedPositionsBySfcRegion,
  isBlankOrCommentInSfcRegion,
  isLineAllowedBySfcRegion,
  isPositionInSfcRegion,
  isViteSfcPath,
  resolveSfcStopRegion,
  type SfcStopRegion,
} from './runtimeComponentScriptRange'
import type { MappedPositionsScan } from './sourceMapMappedPositions'

/**
 * Names the bindings of a stop's required inspections that its own declared line declares; respects SFC `<script>` boundaries so `<template>` lines never look like JS declarations.
 * @example requiredBindingsDeclaredOn(stop, ['const nextTheme = "dark";']) // => ['nextTheme']
 */
export function requiredBindingsDeclaredOn(
  stop: Pick<
    ReturnType<typeof configuredStops>[number],
    'source' | 'inspections'
  >,
  lines: readonly string[],
  sfcRegion?: SfcStopRegion,
): string[] {
  if (sfcRegion?.kind === 'template') return []
  const scopedLines =
    sfcRegion?.kind === 'script'
      ? extractScriptBlockLines(lines, sfcRegion.block)
      : lines
  return declaredInspectionBindings(
    scopedLines[stop.source.line - 1] ?? '',
    stop.inspections
      .filter((inspection) => inspection.required)
      .map((inspection) => inspection.path),
  )
}

/**
 * Resolves and validates the SFC region for a sealed `.svelte` or `.vue` stop and filters its source-map scan strictly to that block, refusing stops in `<style>` or on ambiguous block boundaries.
 *
 * @param params - Stop path, disk text, declared 1-based position, citation end line, raw map scan, and whether built-line library state applies.
 * @returns Resolved `sfcRegion` (or `undefined` for non-SFC files), filtered `scan`, pre-split `sourceLines`, and effective `citationEndLine`.
 * @throws `VITE_SEAL_FAILED` when the declared stop lands in `<style>` or an ambiguous/external-`src` block.
 * @example prepareSealedSfcStopState({ sourcePath: 'src/App.svelte', sourceText, declared: { line: 2, column: 3 }, citationEndLine: 4, rawScan, hasLibraryState: false })
 */
export function prepareSealedSfcStopState(params: {
  sourcePath: string
  sourceText: string
  declared: { line: number; column: number }
  citationEndLine: number
  rawScan: MappedPositionsScan
  hasLibraryState: boolean
}): {
  sfcRegion?: SfcStopRegion
  scan: MappedPositionsScan
  sourceLines: readonly string[]
  effectiveCitationEndLine: number
} {
  const {
    sourcePath,
    sourceText,
    declared,
    citationEndLine,
    rawScan,
    hasLibraryState,
  } = params
  const sourceLines = sourceText.split(/\r\n|\r|\n/)
  if (hasLibraryState || !isViteSfcPath(sourcePath))
    return {
      scan: rawScan,
      sourceLines,
      effectiveCitationEndLine: citationEndLine,
    }
  const resolved = resolveSfcStopRegion(
    sourceText,
    sourcePath,
    declared.line,
    declared.column,
  )
  if (resolved.kind === 'style')
    throw viteRefusal(
      'VITE_SEAL_FAILED',
      `Declared stop ${sourcePath}:${declared.line} cannot be sealed: line ${declared.line} lies inside a <style> block, which has no executable JavaScript. Move the stop into <script> or an event handler.`,
    )
  if (resolved.kind === 'ambiguous')
    throw viteRefusal(
      'VITE_SEAL_FAILED',
      `Declared stop ${sourcePath}:${declared.line} cannot be sealed: ${resolved.reason}. Move the stop to an unambiguous line inside <script> or an event handler.`,
    )
  const effectiveCitationEndLine =
    resolved.kind === 'script'
      ? Math.min(citationEndLine, resolved.block.endLine)
      : citationEndLine
  return {
    sfcRegion: resolved,
    scan: filterMappedPositionsBySfcRegion(rawScan, resolved),
    sourceLines,
    effectiveCitationEndLine,
  }
}

/**
 * Builds a {@link createBindingLineRule} clamped and guarded by `sfcRegion` so breakpoints never slide across `.svelte` / `.vue` `<script>`, `<template>`, and `<style>` boundaries.
 * @example createSfcScopedBindingRule(2, { endLine: 8 }, scan, 2, sfcRegion)
 */
export function createSfcScopedBindingRule(
  declaredLine: number,
  citation: { endLine: number },
  scan: MappedPositionsScan,
  requestedLine: number,
  sfcRegion?: SfcStopRegion,
  breakLocationLines?: readonly number[],
  judgedBinding?: {
    line: number
    breakLocationLinesBetween: readonly number[]
  },
): ReturnType<typeof createBindingLineRule> {
  const effectiveCitation =
    sfcRegion?.kind === 'script'
      ? { endLine: Math.min(citation.endLine, sfcRegion.block.endLine) }
      : citation
  const base = createBindingLineRule(
    declaredLine,
    effectiveCitation,
    scan,
    requestedLine,
    breakLocationLines,
    judgedBinding,
  )
  if (!sfcRegion) return base
  return {
    accepts: (line: number): boolean =>
      isLineAllowedBySfcRegion(sfcRegion, line) && base.accepts(line),
    refusal: (line: number): string | undefined =>
      isLineAllowedBySfcRegion(sfcRegion, line)
        ? base.refusal(line)
        : `line ${line} lies outside the declared SFC ${sfcRegion.kind} block`,
  }
}

/**
 * Checks whether a line of a prepared stop is blank or comment-only, respecting SFC `<script>` vs `<template>` boundaries and reusing pre-split `sourceLines`.
 * @example isStopLineBlankOrComment(stop, 3) // => true
 */
export function isStopLineBlankOrComment(
  stop: {
    bundle: { source: string }
    sfcRegion?: SfcStopRegion
    sourceLines?: readonly string[]
  },
  line: number,
): boolean {
  if (stop.sfcRegion) {
    const lines = stop.sourceLines ?? stop.bundle.source.split(/\r\n|\r|\n/)
    return isBlankOrCommentInSfcRegion(
      lines,
      line,
      stop.sfcRegion,
      isBlankOrCommentLineText,
    )
  }
  if (stop.sourceLines) {
    const text = stop.sourceLines[line - 1]
    return text === undefined ? false : isBlankOrCommentLineText(text)
  }
  return isBlankOrCommentLine(stop.bundle.source, line)
}

/**
 * Checks whether a 1-based `(line, column)` lies inside a prepared stop's SFC region (always `true` for non-SFC stops).
 * @example isPositionAllowedForStop(stop, 2, 3) // => true
 */
export function isPositionAllowedForStop(
  stop: { sfcRegion?: SfcStopRegion },
  line: number,
  column: number,
): boolean {
  return !stop.sfcRegion || isPositionInSfcRegion(stop.sfcRegion, line, column)
}

/**
 * Returns declaration-scannable source lines and clamped end line for a prepared or declared stop (returns `undefined` for SFC `<template>` stops where JS declaration scans do not apply).
 * @example declarationScopeForStop(lines, 8, sfcRegion)
 */
export function declarationScopeForStop(
  lines: readonly string[],
  citationEndLine: number,
  sfcRegion?: SfcStopRegion,
): { lines: readonly string[]; endLine: number } | undefined {
  if (sfcRegion?.kind === 'template') return undefined
  if (sfcRegion?.kind === 'script')
    return {
      lines: extractScriptBlockLines(lines, sfcRegion.block),
      endLine: Math.min(citationEndLine, sfcRegion.block.endLine),
    }
  return { lines, endLine: citationEndLine }
}
