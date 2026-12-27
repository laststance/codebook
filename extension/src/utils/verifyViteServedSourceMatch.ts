import { extname } from 'node:path'

import { VITE_RAW_JS_EXTENSIONS } from '../constants'
import type { OneBasedLine } from '../domainTypes'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { verifySvelteStyleHmrMatch } from './svelteStyleHmrMatch'
import {
  isVerifiedIdentityMappings,
  stripTrailingInlineSourceMap,
} from './viteIdentitySourceMap'
import { lineIntersectsRange } from './viteImportRewrite'
import type { ViteImportRewriteVerifier } from './viteModuleTransformEvidence'

/** Result of checking whether a served Vite module's retained `sourcesContent` matches checked-out disk source. */
type ViteServedSourceMatchResult =
  | { kind: 'exact' }
  | { kind: 'verified-import-rewrite' }
  | { kind: 'verified-svelte-hmr' }
  | {
      kind: 'mismatch'
      reason: 'citation-line-shifted' | 'unverified-transform'
    }

/** Inputs needed to compare retained `sourcesContent` against checked-out disk bytes with optional launcher-verified import-rewrite fallback. */
type ViteServedSourceMatchRequest = Readonly<{
  /** Retained `sourcesContent` entry from the served inline source map. */
  retained: string
  /** Checked-out source text from disk. */
  sourceText: string
  /** Complete served JavaScript text (including inline map directive). */
  javascript: string
  /** Total entries in the inline map's `sources` array (must be 1 for synthetic identity fallback). */
  sourceCount: number
  /** VLQ `mappings` string of the inline source map. */
  mappings: string
  /** Served URL path on the owned Vite origin (for example `/@fs/repo/packages/lib/src/a.js` or `/src/a.js`). */
  modulePath: string
  /** Canonical symlink-resolved absolute path of the checked-out stop file. */
  realPath: string
  /** Inclusive 1-based line range of the stop's citation. */
  citationRange: { startLine: OneBasedLine; endLine: OneBasedLine }
  /** Launcher IPC verifier; absent when fallback is ineligible (packed libraries or built modules mapping another file). */
  verifyImportRewrite?: ViteImportRewriteVerifier
  /** True only for direct unpacked `.svelte` modules eligible for `@sveltejs/vite-plugin-svelte` dev `<style>` HMR matching (never for packed or built modules). */
  allowSvelteHmr?: boolean
}>

/**
 * Verifies whether a served Vite module's inline `sourcesContent` matches checked-out disk bytes exactly, through confirmed direct `.svelte` dev `<style>` HMR matching, or through a launcher-verified direct plain-JS `vite:import-analysis` ESM specifier rewrite.
 *
 * Why it exists: both workspace library selection ({@link selectViteLibraryCandidate}) and module sealing ({@link normalizeServedMap}) must apply identical identity-map, Svelte HMR, launcher-hash, AST-specifier, and citation-range checks so packed/built libraries keep strict exact equality while direct raw-JS and unpacked `.svelte` modules seal safely.
 *
 * @param request - Retained text, disk text, served JS, map metadata, citation line range, optional launcher IPC verifier, and optional direct `.svelte` HMR flag.
 * @returns `exact`, `verified-svelte-hmr`, `verified-import-rewrite`, or `mismatch` with its reason.
 * @example
 * await verifyViteServedSourceMatch({ retained: 'x', sourceText: 'x', javascript: 'x', sourceCount: 1, mappings: 'AAAA', modulePath: '/a.js', realPath: '/r/a.js', citationRange: { startLine: 1, endLine: 1 } })
 * // => { kind: 'exact' }
 */
export async function verifyViteServedSourceMatch(
  request: ViteServedSourceMatchRequest,
): Promise<ViteServedSourceMatchResult> {
  if (request.retained === request.sourceText) return { kind: 'exact' }
  if (
    request.allowSvelteHmr &&
    extname(request.realPath).toLowerCase() === '.svelte'
  ) {
    return verifySvelteStyleHmrMatch({
      retained: request.retained,
      sourceText: request.sourceText,
      realPath: request.realPath,
      citationRange: request.citationRange,
    })
  }
  if (
    !request.verifyImportRewrite ||
    request.sourceCount !== 1 ||
    !VITE_RAW_JS_EXTENSIONS.includes(extname(request.realPath).toLowerCase())
  )
    return { kind: 'mismatch', reason: 'unverified-transform' }
  const stripped = stripTrailingInlineSourceMap(request.javascript)
  if (stripped === undefined || stripped !== request.retained)
    return { kind: 'mismatch', reason: 'unverified-transform' }
  if (!isVerifiedIdentityMappings(request.mappings, request.retained))
    return { kind: 'mismatch', reason: 'unverified-transform' }
  const evidence = await request.verifyImportRewrite({
    modulePath: request.modulePath,
    expectedRealPath: request.realPath,
    expectedPreHash: sha256(request.sourceText),
    expectedPostHash: sha256(stripped),
  })
  if (!evidence.verified || !evidence.changedLines?.length)
    return { kind: 'mismatch', reason: 'unverified-transform' }
  if (
    lineIntersectsRange(
      evidence.changedLines,
      request.citationRange.startLine,
      request.citationRange.endLine,
    )
  )
    return { kind: 'mismatch', reason: 'citation-line-shifted' }
  return { kind: 'verified-import-rewrite' }
}
