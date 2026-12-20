import { extname } from 'node:path'

import { VITE_SFC_EXTENSIONS } from '../constants'

import { nonCacheViteQueryPairs } from './stripViteCacheQuery'

/** Decodes percent-encoded path segments independently, leaving any malformed `%` segment raw without disabling decoding of later segments such as the filename extension. */
function safeDecodePathname(pathname: string): string {
  return pathname
    .split('/')
    .map((segment) => {
      try {
        return decodeURIComponent(segment)
      } catch {
        return segment
      }
    })
    .join('/')
}

/** Parses pathname and non-cache query pairs from an owned Vite URL or module path without ever throwing on malformed URLs. */
function parseSfcUrlParts(urlOrPath: string): {
  extension: string
  pairs: readonly [string, string][]
} {
  let parsed: URL
  try {
    parsed = new URL(urlOrPath, 'http://127.0.0.1')
  } catch {
    return { extension: '', pairs: [] }
  }
  const rawPairs = nonCacheViteQueryPairs(`${parsed.pathname}${parsed.search}`)
  return {
    extension: extname(safeDecodePathname(parsed.pathname)).toLowerCase(),
    pairs: rawPairs.map((pair): [string, string] => {
      const equals = pair.indexOf('=')
      return equals === -1
        ? [pair, '']
        : [pair.slice(0, equals), pair.slice(equals + 1)]
    }),
  }
}

/**
 * Reports whether a Vite module URL or path is a virtual SFC style sub-module request (`?svelte&type=style` or `?vue&type=style`, regardless of query parameter order or `index`/`scoped`/`lang.*` suffixes, using last-wins `type` semantics).
 *
 * Why it exists: `walkViteLibraryModules` must skip virtual SFC CSS sub-modules before counting walk budget so style chunks never exhaust module or byte limits before the next real component, without ever throwing on malformed module URLs.
 *
 * @param urlOrPath - Served module URL or path from Vite's module graph.
 * @returns `true` for a virtual `.svelte` or `.vue` style sub-module request; `false` for main SFC modules, script/template sub-modules, malformed URLs, and all other files.
 * @example
 * isVirtualSfcStyleRequest('/src/Card.vue?vue&type=style&index=0&scoped=1&lang.css') // => true
 * isVirtualSfcStyleRequest('/src/Card.vue?type=script&vue&lang.tsx') // => false
 */
export function isVirtualSfcStyleRequest(urlOrPath: string): boolean {
  const { extension, pairs } = parseSfcUrlParts(urlOrPath)
  if (extension !== '.svelte' && extension !== '.vue') return false
  const marker = extension === '.svelte' ? 'svelte' : 'vue'
  const hasMarker = pairs.some(([key]) => key === marker)
  const typePairs = pairs.filter(([key]) => key === 'type')
  return hasMarker && typePairs.at(-1)?.[1] === 'style'
}

/**
 * Reports whether a served Vite URL or path is an unsupported split or transformed SFC sub-module (such as `?vue&type=script&lang.tsx`, `?vue&type=template&lang.pug`, `?vue&type=style`, `?svelte&type=style`, `?raw`, `?url`, or `?worker`).
 *
 * Why it exists: Codebook seals inline `.svelte` and `.vue` SFC modules served at their main module path; rejecting split sub-modules (including percent-encoded extensions like `%2Evue`) before any exact-content shortcut prevents `?vue&type=script&lang.tsx` from qualifying through the library selector only to mismatch browser script matching.
 *
 * @param urlOrPath - Served module URL or path.
 * @returns `true` when the URL targets a `.svelte` or `.vue` file with any non-cache query parameter.
 * @example
 * isUnsupportedSplitSfcModuleUrl('/src/App.vue?vue&type=script&lang.tsx') // => true
 * isUnsupportedSplitSfcModuleUrl('/src/App.vue?t=12345') // => false
 */
export function isUnsupportedSplitSfcModuleUrl(urlOrPath: string): boolean {
  const { extension, pairs } = parseSfcUrlParts(urlOrPath)
  if (!VITE_SFC_EXTENSIONS.includes(extension)) return false
  return pairs.length > 0
}
