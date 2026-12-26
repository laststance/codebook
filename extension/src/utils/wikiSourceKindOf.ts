import { extname } from 'node:path'

import { WIKI_CODE_EXTENSIONS } from '../constants'

import { isNamedForSecrets } from './isNamedForSecrets'
import { sourceExclusion } from './sourceExclusion'

/** What a path alone tells about a file as source of the Wiki: read it, never read it, or let its first line decide ({@link isScriptFirstLine}). */
export type WikiSourceKind = 'source' | 'excluded' | 'needs-first-line'

const codeExtensions: ReadonlySet<string> = new Set(WIKI_CODE_EXTENSIONS)

/**
 * Tells what a repository path is to the Wiki: every kind of code its renderer explains, beside the page, style, data and Markdown files a live explanation may cite.
 *
 * Why: {@link sourceExclusion} serves live explanations too, which run TypeScript, JavaScript and Rust alone; a Wiki explains a Swift or shell part of the same repository, and its question box and freshness check must know the same files.
 * Called by the question path ({@link indexedWikiSourceKindOf}, which adds the settings a Wiki indexes), by the freshness check and by the reader's file watch ({@link isWikiSourceCandidate}).
 *
 * @param path - Project-relative path with `/` separators.
 * @returns
 * - `source` for a file the Wiki may read; `Lock.swift` and `lock.go` are code, since no lockfile has the extension of a language
 * - `needs-first-line` for a file without an extension, which is code only as a script (`gui-lock` too)
 * - `excluded` for hidden, generated, lock and all other files, and for names that can hold secrets, which these languages write in more ways ({@link isNamedForSecrets})
 * @example
 * ```ts
 * wikiSourceKindOf('hud/BorderGlow.swift') // => 'source'
 * wikiSourceKindOf('scripts/dw')           // => 'needs-first-line'
 * wikiSourceKindOf('.env')                 // => 'excluded'
 * ```
 */
export function wikiSourceKindOf(path: string): WikiSourceKind {
  const exclusion = sourceExclusion(path, { includeComponents: true })
  if (exclusion === undefined) return 'source'
  // Hidden, generated and secret-named files stay closed whatever their extension.
  if (exclusion !== 'unsupported-extension' && exclusion !== 'lockfile')
    return 'excluded'
  if (isNamedForSecrets(path)) return 'excluded'
  const extension = extname(path).toLowerCase()
  if (extension === '') return 'needs-first-line'
  return codeExtensions.has(extension) ? 'source' : 'excluded'
}
