import type { OneBasedColumn, OneBasedLine } from '../domainTypes'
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
  isBlankOrCommentInSfcRegion,
  isLineAllowedBySfcRegion,
  isPositionInSfcRegion,
  isViteSfcPath,
  resolveSfcStopRegion,
  scriptBlockLastContentLine,
  type SfcStopRegion,
} from './runtimeComponentScriptRange'
import type { MappedPositionsScan } from './sourceMapMappedPositions'

/** Computes the effective upper line bound of a citation clamped to a script block's last real content line (excluding an empty `</script>` line). */
export function effectiveSfcCitationEndLine(
  citationEndLine: number,
  sfcRegion?: SfcStopRegion,
): number {
  if (sfcRegion?.kind !== 'script') return citationEndLine
  const lastContent = scriptBlockLastContentLine(sfcRegion.block)
  return lastContent < sfcRegion.block.startLine
    ? Math.min(citationEndLine, sfcRegion.block.startLine)
    : Math.min(citationEndLine, lastContent)
}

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
 * Resolves and validates the SFC region for a sealed `.svelte` or `.vue` stop BEFORE scanning the source map, so `verifier.mappedPositions` filters positions inside the map scan prior to per-line earliest-column selection.
 *
 * @param params - Stop path, disk text, declared 1-based position, citation end line, and whether built-line library state applies.
 * @returns Resolved `sfcRegion` (or `undefined` for non-SFC files), pre-split `sourceLines`, clamped `effectiveCitationEndLine`, and optional `positionFilter` for `verifier.mappedPositions`.
 * @throws `VITE_SEAL_FAILED` when the declared stop lands in `<style>` or an ambiguous/external-`src` block.
 * @example resolveSealedSfcStopRegion({ sourcePath: 'src/App.svelte', sourceText, declared: { line: 2, column: 3 }, citationEndLine: 4, hasLibraryState: false })
 */
export function resolveSealedSfcStopRegion(params: {
  sourcePath: string
  sourceText: string
  declared: { line: OneBasedLine; column: OneBasedColumn }
  citationEndLine: number
  hasLibraryState: boolean
}): {
  sfcRegion?: SfcStopRegion
  sourceLines: readonly string[]
  effectiveCitationEndLine: number
  positionFilter?: (line: OneBasedLine, column: OneBasedColumn) => boolean
} {
  const { sourcePath, sourceText, declared, citationEndLine, hasLibraryState } =
    params
  const sourceLines = sourceText.split(/\r\n|\r|\n/)
  if (hasLibraryState || !isViteSfcPath(sourcePath))
    return {
      sourceLines,
      effectiveCitationEndLine: citationEndLine,
    }
  const resolved = resolveSfcStopRegion(
    sourceText,
    sourcePath,
    declared.line,
    declared.column,
    sourceLines,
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
  return {
    sfcRegion: resolved,
    sourceLines,
    effectiveCitationEndLine: effectiveSfcCitationEndLine(
      citationEndLine,
      resolved,
    ),
    positionFilter: (line: OneBasedLine, column: OneBasedColumn) =>
      isPositionInSfcRegion(resolved, line, column),
  }
}

/**
 * Builds a {@link createBindingLineRule} clamped and guarded by `sfcRegion` so breakpoints never slide across `.svelte` / `.vue` `<script>`, `<template>`, and `<style>` boundaries.
 * @example createSfcScopedBindingRule(2, { endLine: 8 }, scan, 2, sfcRegion)
 */
export function createSfcScopedBindingRule(
  declaredLine: OneBasedLine,
  citation: { endLine: OneBasedLine },
  scan: MappedPositionsScan,
  requestedLine: number,
  sfcRegion?: SfcStopRegion,
  breakLocationLines?: readonly number[],
  judgedBinding?: {
    line: OneBasedLine
    breakLocationLinesBetween: readonly number[]
  },
): ReturnType<typeof createBindingLineRule> {
  const effectiveCitation = sfcRegion
    ? { endLine: effectiveSfcCitationEndLine(citation.endLine, sfcRegion) }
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
    accepts: (line: OneBasedLine): boolean =>
      isLineAllowedBySfcRegion(sfcRegion, line) && base.accepts(line),
    refusal: (line: OneBasedLine): string | undefined =>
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
  line: OneBasedLine,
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
  line: OneBasedLine,
  column: OneBasedColumn,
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
): { lines: readonly string[]; endLine: OneBasedLine } | undefined {
  if (sfcRegion?.kind === 'template') return undefined
  if (sfcRegion?.kind === 'script') {
    const endLine = effectiveSfcCitationEndLine(citationEndLine, sfcRegion)
    return {
      lines: extractScriptBlockLines(lines, sfcRegion.block),
      endLine,
    }
  }
  return { lines, endLine: citationEndLine }
}
