import {
  WIKI_PAGE_GUIDE_LINK_QUERY_CHARS,
  WIKI_PAGE_GUIDE_SCAN_CHARS,
  WIKI_PAGE_GUIDE_SUMMARY_CHARS,
  WIKI_PAGE_GUIDE_TITLE_CHARS,
} from '../constants'

import { isKnownFigure } from './isKnownFigure'
import { textWithoutTags } from './textWithoutTags'
import { WIKI_EDITOR_SCHEMES } from './wikiEditorSchemeOf'

/** One page of a published Wiki as a reader question's route request sees it: what the page is called, what its first paragraph says and the source paths it cites. */
export type WikiPageGuide = {
  title: string
  summary: string
  sources: string[]
}

/** The text each character reference of a first paragraph stands for, for the references a generated article uses. */
const CHARACTER_REFERENCES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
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

/** Extracts the `path` query parameter from one matched {@link INLINE_SOURCE_LINK} when its normalized route is `/source`. */
function inlineSourcePathOf(link: RegExpExecArray): string | null {
  if (!isNormalizedSourceRoute(link[1])) return null
  return new URLSearchParams(
    (link[2] ?? '').replace(/&(?:amp|#38|#x26);/gi, '&'),
  ).get('path')
}

/**
 * The plain text of an article's first paragraph, cut to {@link WIKI_PAGE_GUIDE_SUMMARY_CHARS}: tags removed ({@link textWithoutTags}), the common character references decoded and whitespace collapsed.
 * Only {@link WIKI_PAGE_GUIDE_SCAN_CHARS} characters after the opening tag are read, and every step moves forward, so a paragraph that never closes or holds unfinished tags costs the same bounded scan as any other.
 * Called by {@link wikiPageGuideOf} for each page.
 * @param contentHtml - The page's article as published.
 * @returns The summary, or an empty string for an article without a paragraph.
 * @example firstParagraphOf('<h2>Flow</h2><p>Fetches &amp; caches.</p><p>More.</p>') // => 'Fetches & caches.'
 */
function firstParagraphOf(contentHtml: string): string {
  const opening = /<p[\s>]/i.exec(contentHtml)
  if (!opening) return ''
  const tagEnd = contentHtml.indexOf('>', opening.index)
  // An opening tag that never closes holds no paragraph text.
  if (tagEnd < 0) return ''
  const scanned = contentHtml.slice(
    tagEnd + 1,
    tagEnd + 1 + WIKI_PAGE_GUIDE_SCAN_CHARS,
  )
  const closing = /<\/p\s*>/i.exec(scanned)
  return textWithoutTags(closing ? scanned.slice(0, closing.index) : scanned)
    .replace(
      /&(?:amp|lt|gt|quot|#39|nbsp);/g,
      (reference) => CHARACTER_REFERENCES[reference] ?? reference,
    )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, WIKI_PAGE_GUIDE_SUMMARY_CHARS)
}

/**
 * The `path` of each reference object in a manifest list that has a string one; anything else in the list is skipped.
 * Called by {@link wikiPageGuideOf} for a page's source list and for each diagram node's and edge's sources.
 * @param references - A list from the manifest, as published.
 * @returns The paths, in list order.
 * @example pathsOf([{ path: 'src/a.ts', line: 1 }, 7]) // => ['src/a.ts']
 */
function pathsOf(references: unknown): string[] {
  if (!Array.isArray(references)) return []
  return references.flatMap((reference: unknown) =>
    typeof reference === 'object' &&
    reference !== null &&
    'path' in reference &&
    typeof reference.path === 'string'
      ? [reference.path]
      : [],
  )
}

/**
 * The source paths a page's diagrams cite, from every node's and edge's `sources`.
 * Called by {@link wikiPageGuideOf} after the page's own source list.
 * @param diagrams - The page's `diagrams`, as published.
 * @returns The paths, in diagram order, repeats included.
 * @example diagramSourcesOf([{ nodes: [{ sources: [{ path: 'src/a.ts', line: 1 }] }], edges: [] }]) // => ['src/a.ts']
 */
function diagramSourcesOf(diagrams: unknown): string[] {
  if (!Array.isArray(diagrams)) return []
  return diagrams.flatMap((diagram: unknown) => {
    if (typeof diagram !== 'object' || diagram === null) return []
    const nodes =
      'nodes' in diagram && Array.isArray(diagram.nodes) ? diagram.nodes : []
    const edges =
      'edges' in diagram && Array.isArray(diagram.edges) ? diagram.edges : []
    return [...nodes, ...edges].flatMap((element: unknown) =>
      typeof element === 'object' && element !== null && 'sources' in element
        ? pathsOf(element.sources)
        : [],
    )
  })
}

/**
 * The source paths a page's figures cite (Explainer Patterns, `explainer-patterns.mjs`), from every cited line of every record this version can draw ({@link isKnownFigure}), whatever version its field carries: the publisher checks and draws those in a field of a newer version too. A record with a kind or a field of a newer version is printed as a notice, so it counts for nothing.
 * Called by {@link citedSourcesOf} after the page's diagrams.
 * @param explainers - The page's `explainers` field, as published.
 * @returns The paths, in record order, repeats included.
 * @example explainerSourcesOf({ version: 1, records: [{ kind: 'numbered-callouts', code: { path: 'src/a.ts' }, callouts: [] }] }) // => ['src/a.ts']
 */
function explainerSourcesOf(explainers: unknown): string[] {
  if (typeof explainers !== 'object' || explainers === null) return []
  const records = 'records' in explainers ? explainers.records : undefined
  if (!Array.isArray(records)) return []
  return records.flatMap((record: unknown) => {
    if (!isKnownFigure(record)) return []
    // A small model cites in its `sources` alone: the names in its other fields are the author's, and one may be `path`.
    if ('sources' in record) return pathsOf(record.sources)
    // Any other record holds its cited lines in lists of items, or as one object for a piece of code.
    return pathsOf(Object.values(record).flat())
  })
}

/**
 * The source paths an article cites with inline editor source links ({@link INLINE_SOURCE_LINK}), which the renderer counts as citations of the page beside its source list and diagrams (`render-wiki.mjs` `citedPathsOfPage`).
 *
 * Why: a page may explain a file only through links in its text; without them the guide a routed question lists would never offer that file (Cycle 0119 `/ship` pass 1, Codex outside voice).
 * Called by {@link citedSourcesOf}. The `&amp;` the publisher writes between parameters is read as `&`; the reader keeps only paths that match a published, unchanged source, so a path here is a hint of what the page explains, not a verified citation.
 * @param contentHtml - The page's article as published.
 * @returns The `path` of each link that has one, in article order, repeats included.
 * @example inlineSourcePathsOf('<a href="vscode://laststance.codebook/source?root=%2Frepo&amp;path=src%2Fauth.ts&amp;line=3">auth</a>') // => ['src/auth.ts']
 */
function inlineSourcePathsOf(contentHtml: string): string[] {
  const paths: string[] = []
  // Each link is read as the scan finds it; the matches are never gathered first.
  for (const link of contentHtml.matchAll(INLINE_SOURCE_LINK)) {
    const path = inlineSourcePathOf(link)
    if (path) paths.push(path)
  }
  return paths
}

/**
 * Builds the guide of a published Wiki's pages that a reader question routes through: each page's title (its first {@link WIKI_PAGE_GUIDE_TITLE_CHARS} characters), the start of its first paragraph and the source paths it cites (its source list, its diagrams' node and edge sources, the lines its figures cite and the paths its article links inline), each path once.
 *
 * Why: a question whose words match no path or line, such as a Japanese question about English code, ranks every source alike, so on a large repository the route request listed sources in path order and ended before the implementation (Cycle 0119, F1: 298 of TanStack/query's 2,483 sources, none of them its core). The Wiki's own pages say which files explain what.
 * Called by the reader's question route in `deepWikiReader.ts` for each question, from the manifest it read for that question; other reader requests never build it. A page that is no object with a string `title`, or that cites no source, is left out; values that are not strings are skipped.
 * @param pages - The manifest's `pages` array, as published.
 * @returns One guide entry per page that has a title and cites a source, in page order.
 * @example wikiPageGuideOf([{ title: 'Query', contentHtml: '<p>Fetches &amp; caches.</p>', sources: [{ path: 'src/query.ts', line: 1 }] }]) // => [{ title: 'Query', summary: 'Fetches & caches.', sources: ['src/query.ts'] }]
 */
export function wikiPageGuideOf(pages: unknown[]): WikiPageGuide[] {
  return pages.flatMap((page: unknown) => {
    const entry = guideEntryOf(page)
    return entry ? [entry] : []
  })
}

/**
 * The source paths one manifest page cites, each once: its source list, then its diagrams' node and edge sources, then the lines its figures cite, then the paths its article links inline ({@link inlineSourcePathsOf}), as the renderer counts a page's citations.
 * Called by {@link guideEntryOf}.
 * @param page - One page of the manifest, known to be an object.
 * @param contentHtml - The page's article, or an empty string when it has none.
 * @returns The paths in citation order, repeats removed.
 * @example citedSourcesOf({ sources: [{ path: 'src/a.ts', line: 1 }], diagrams: [] }, '') // => ['src/a.ts']
 */
function citedSourcesOf(page: object, contentHtml: string): string[] {
  return [
    ...new Set([
      ...pathsOf('sources' in page ? page.sources : undefined),
      ...diagramSourcesOf('diagrams' in page ? page.diagrams : undefined),
      ...explainerSourcesOf('explainers' in page ? page.explainers : undefined),
      ...inlineSourcePathsOf(contentHtml),
    ]),
  ]
}

/**
 * The guide entry of one manifest page: its title cut to {@link WIKI_PAGE_GUIDE_TITLE_CHARS} characters, its summary ({@link firstParagraphOf}) and its cited sources ({@link citedSourcesOf}).
 * Called by {@link wikiPageGuideOf} for each page.
 * @param page - One entry of the manifest's `pages`, as published.
 * @returns The entry, or undefined for a page that is no object with a string `title` or that cites no source.
 * @example guideEntryOf({ title: 'Query', contentHtml: '<p>Fetches.</p>', sources: [{ path: 'src/query.ts', line: 1 }] }) // => { title: 'Query', summary: 'Fetches.', sources: ['src/query.ts'] }
 */
function guideEntryOf(page: unknown): WikiPageGuide | undefined {
  if (
    typeof page !== 'object' ||
    page === null ||
    !('title' in page) ||
    typeof page.title !== 'string'
  )
    return undefined
  const contentHtml =
    'contentHtml' in page && typeof page.contentHtml === 'string'
      ? page.contentHtml
      : ''
  const sources = citedSourcesOf(page, contentHtml)
  // A page that cites no source cannot route a question to one.
  if (!sources.length) return undefined
  return {
    title: page.title.slice(0, WIKI_PAGE_GUIDE_TITLE_CHARS),
    summary: firstParagraphOf(contentHtml),
    sources,
  }
}
