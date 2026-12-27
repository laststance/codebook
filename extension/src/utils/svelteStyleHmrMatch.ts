import { extname } from 'node:path'

import type { OneBasedLine } from '../domainTypes'

import { scanRuntimeComponentBlocks } from './runtimeComponentScriptRange'

/** Exact 4-byte CSS selector snippet `@sveltejs/vite-plugin-svelte` injects immediately before `</style>` in dev mode when `hmr: true` and `emitCss: true`. */
const SVELTE_DEV_HMR_STYLE_INSERTION = ' *{}'

/** Result of checking whether a served `.svelte` map's `sourcesContent` differs from disk exclusively by `@sveltejs/vite-plugin-svelte`'s confirmed top-level `</style>` HMR insertion. */
type SvelteStyleHmrMatchVerdict =
  | { kind: 'verified-svelte-hmr' }
  | {
      kind: 'mismatch'
      reason: 'citation-line-shifted' | 'unverified-transform'
    }

/**
 * Verifies whether a direct unpacked `.svelte` module's retained `sourcesContent` equals checked-out `sourceText` plus `@sveltejs/vite-plugin-svelte`'s 4-byte `' *{}'` insertion at a confirmed top-level `<style>...</style>` closing tag.
 *
 * Why it exists: `@sveltejs/vite-plugin-svelte` injects `' *{}'` before `code.lastIndexOf('</style>')` in dev mode and keeps that string in `sourcesContent[0]`. Matching a confirmed top-level `<style>` closing tag (and requiring it to equal `lastIndexOf('</style>')`) prevents a `</style>` literal inside `<script>` or a comment from certifying mutated JavaScript while allowing standard Svelte 5 Vite components with `<style>` blocks to seal cleanly.
 *
 * @param request.retained - Retained `sourcesContent` entry from the served inline source map.
 * @param request.sourceText - Exact checked-out `.svelte` source text from disk.
 * @param request.realPath - Canonical symlink-resolved path of the `.svelte` file.
 * @param request.citationRange - Inclusive 1-based line range of the stop's citation.
 * @returns `'verified-svelte-hmr'` when verified safe, `'citation-line-shifted'` when non-whitespace content after `</style>` on the same physical line (or a multi-line closing tag) shifts executable columns inside `citationRange`, or `'unverified-transform'` otherwise.
 * @example
 * verifySvelteStyleHmrMatch({ retained: '<script>let a=1</script><style>p{} *{}</style>', sourceText: '<script>let a=1</script><style>p{}</style>', realPath: '/repo/src/App.svelte', citationRange: { startLine: 1, endLine: 1 } })
 */
export function verifySvelteStyleHmrMatch(request: {
  retained: string
  sourceText: string
  realPath: string
  citationRange: { startLine: OneBasedLine; endLine: OneBasedLine }
}): SvelteStyleHmrMatchVerdict {
  const { retained, sourceText, realPath, citationRange } = request
  if (extname(realPath).toLowerCase() !== '.svelte')
    return { kind: 'mismatch', reason: 'unverified-transform' }
  const scanned = scanRuntimeComponentBlocks(sourceText, realPath)
  if (scanned.ambiguous)
    return { kind: 'mismatch', reason: 'unverified-transform' }
  const styleBlocks = scanned.blocks.filter((block) => block.kind === 'style')
  const lastStyle = styleBlocks.at(-1)
  if (!lastStyle) return { kind: 'mismatch', reason: 'unverified-transform' }
  // Upstream vite-plugin-svelte targets `code.lastIndexOf('</style>')`: require that offset to be the exact confirmed top-level `<style>` closing tag so a later `</style>` in `<script>` or markup never certifies altered JS.
  if (lastStyle.closeTagOffset !== sourceText.lastIndexOf('</style>'))
    return { kind: 'mismatch', reason: 'unverified-transform' }
  const expected =
    sourceText.slice(0, lastStyle.closeTagOffset) +
    SVELTE_DEV_HMR_STYLE_INSERTION +
    sourceText.slice(lastStyle.closeTagOffset)
  if (retained !== expected)
    return { kind: 'mismatch', reason: 'unverified-transform' }
  // Inserting `' *{}'` immediately before `</style>` adds zero newlines and never shifts columns before `closeTagOffset`; only non-whitespace content following `</style>` on the same physical line (or a multi-line `</style\n>` tag) can shift columns on that line.
  const restOfCloseLineEnd = sourceText.slice(lastStyle.tagEndOffset)
  const nextBreak = restOfCloseLineEnd.search(/\r|\n/)
  const trailingOnCloseLine =
    nextBreak === -1
      ? restOfCloseLineEnd
      : restOfCloseLineEnd.slice(0, nextBreak)
  const shiftsExecutableColumnsOnCloseLine =
    lastStyle.endLine !== lastStyle.tagEndLine ||
    trailingOnCloseLine.trim().length > 0
  if (
    shiftsExecutableColumnsOnCloseLine &&
    lastStyle.tagEndLine >= citationRange.startLine &&
    lastStyle.endLine <= citationRange.endLine
  )
    return { kind: 'mismatch', reason: 'citation-line-shifted' }
  return { kind: 'verified-svelte-hmr' }
}
