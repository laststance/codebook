import { WIKI_PAGE_GUIDE_LINK_QUERY_CHARS } from '../constants'

import { WIKI_EDITOR_SCHEMES } from './wikiEditorSchemeOf'

/** A source link of an article: the file and the line it opens, and where it stands in the article. */
type InlineSourceLink = {
  path: string
  /** `undefined` for a link that names no line. */
  line: number | undefined
  index: number
}

/**
 * An inline editor source link of an article, the address the renderer counts as a citation of its page: an `href` attribute whose value starts with `vscode://`, `cursor://`, `devin://` or `antigravity-ide://laststance.codebook/` (attribute name, scheme and authority in any case) followed by a route that WHATWG URL normalizes to `/source` (including dot-segment spellings such as `/./source`) and its query up to the end of the value or {@link WIKI_PAGE_GUIDE_LINK_QUERY_CHARS} characters. The same address in the text, in a code example or in another attribute is no citation, as the renderer reads it (`render-wiki.mjs` `inlineSourceLinksOf`; Cycle 0119 hosted review).
 * The pattern holds no nested repetition, each optional run of spaces is fenced by a fixed character, and each match moves the search past the characters it read, so a scan of a whole article stays linear in its length.
 */
const INLINE_SOURCE_LINK = new RegExp(
  `(?<![\\w-])href\\s*=\\s*(?:["']\\s*)?((?:${WIKI_EDITOR_SCHEMES.map((scheme) => scheme.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})://laststance\\.codebook/[^"'<>\\s?#]{0,${WIKI_PAGE_GUIDE_LINK_QUERY_CHARS}})\\?([^"'<>\\s#]{0,${WIKI_PAGE_GUIDE_LINK_QUERY_CHARS}})`,
  'gi',
)

/** Whether a matched Codebook editor link prefix normalizes via WHATWG URL to `/source`, matching `render-wiki.mjs` `sourceQueryOf`. */
function isNormalizedSourceRoute(urlPrefix: string | undefined): boolean {
  if (!urlPrefix) return false
  try {
    return new URL(urlPrefix).pathname === '/source'
  } catch {
    return false
  }
}

/** Reads what one matched {@link INLINE_SOURCE_LINK} opens. Called by {@link inlineSourceLinksOf}. @returns `undefined` for another route and for a link without a path. */
function sourceLinkOf(link: RegExpExecArray): InlineSourceLink | undefined {
  if (!isNormalizedSourceRoute(link[1])) return undefined
  const parameters = new URLSearchParams(
    (link[2] ?? '').replace(/&(?:amp|#38|#x26);/gi, '&'),
  )
  const path = parameters.get('path')
  if (!path) return undefined
  const line = Number(parameters.get('line'))
  return {
    path,
    line: Number.isSafeInteger(line) && line > 0 ? line : undefined,
    index: link.index,
  }
}

/**
 * Lists the inline editor source links of an article ({@link INLINE_SOURCE_LINK}), which the renderer counts as citations of the page beside its source list and diagrams (`render-wiki.mjs` `citedPathsOf`).
 *
 * Called by {@link wikiPageGuideOf} for the files a page explains, and by {@link wikiSectionsOf} for the lines a section of an earlier version's page cites. The `&amp;` the publisher writes between parameters is read as `&`.
 * @param contentHtml - The page's article as published.
 * @returns The links that name a path, in article order, repeats included.
 * @example inlineSourceLinksOf('<a href="vscode://laststance.codebook/source?root=%2Frepo&amp;path=src%2Fauth.ts&amp;line=3">auth</a>') // => [{ path: 'src/auth.ts', line: 3, index: 3 }]
 */
export function inlineSourceLinksOf(contentHtml: string): InlineSourceLink[] {
  const links: InlineSourceLink[] = []
  // Each link is read as the scan finds it; the matches are never gathered first.
  for (const match of contentHtml.matchAll(INLINE_SOURCE_LINK)) {
    const link = sourceLinkOf(match)
    if (link) links.push(link)
  }
  return links
}
