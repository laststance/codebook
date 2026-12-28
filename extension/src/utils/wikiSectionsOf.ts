import { z } from 'zod'

import { WIKI_READER_ELEMENT_IDS } from '../constants'

import type { WikiIncludedSource } from './answerDeepWikiQuestion'
import { browserAttributeText } from './browserAttributeText'
import type { CitedPlace } from './citedPlacesOfFigure'
import { figureCitationsOf } from './figureCitationsOf'
import { inlineSourceLinksOf } from './inlineSourceLinksOf'

/** A line that a section cites, or the lines one of its figures shows, in the version of the file that the Wiki indexes. */
type CitedLine = WikiIncludedSource & { line: number; endLine?: number }

/** A part of a Wiki's page that a link can lead to, with the lines it cites, each once. */
export type WikiSection = {
  /** Where it stands, as an address below that of the reader: `guides/queue.html#retry`. */
  address: string
  /** The page and its heading as the reader writes them, `The queue › How a job is tried again`; the page alone for what stands above its first heading. */
  label: string
  cited: CitedLine[]
}

/** What is read of a page of the manifest. A field of another form counts as one that is not there. */
const pageSchema = z.object({
  path: z.string().min(1),
  title: z.string(),
  contentHtml: z.string().catch(''),
  outline: z.array(z.object({ id: z.string(), label: z.string() })).catch([]),
  diagrams: z.unknown().optional(),
  explainers: z.unknown().optional(),
})
type ManifestPage = z.infer<typeof pageSchema>

const COMMENT = /<!--[\s\S]*?(?:-->|$)/g
/** A start tag up to its `id`. A quoted value may hold any sign; the number of steps is bounded, so a tag that never ends costs a short look. */
const TAG_WITH_ID =
  /<[a-z][a-z0-9]*(?=\s)(?:[^>"']|"[^"]*"|'[^']*'){0,400}?\sid\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi
/** Code as Markdown writes it, which the page shows without its backticks: `CODE_SPAN` of `render-wiki-diagrams.mjs`. */
const CODE_SPAN = /(?<![\w\\`])`(?![\s`])([^`]*[^\s`])`(?!`)/g

/** Writes a name as the page's title and its outline show it. Called by {@link sectionsOfPage}. @example shownName('How `save` ends') // => 'How save ends' */
const shownName = (text: string): string => text.replace(CODE_SPAN, '$1')

/** Writes a part of an address. A half of a surrogate pair, which JSON can hold and an address cannot, becomes a replacement character. Called by {@link addressOf}. @example addressPart('my page.html') // => 'my%20page.html' */
const addressPart = (text: string): string =>
  encodeURIComponent(Buffer.from(text).toString())

/** Writes where a section stands. A heading whose id the reader's own page uses was published as `page-` and that id. Called by {@link sectionsOfPage}. @example addressOf('guides/a.html', 'theme-toggle') // => 'guides/a.html#page-theme-toggle' */
function addressOf(path: string, id: string | undefined): string {
  const page = path.split('/').map(addressPart).join('/')
  if (id === undefined) return page
  const publishedId = WIKI_READER_ELEMENT_IDS.has(id) ? `page-${id}` : id
  return `${page}#${addressPart(publishedId)}`
}

/** Lists the ids of an article with their places, in order. Called by {@link citationsUnderHeadings}. @example idsIn('<h2 id="flow">Flow</h2>') // => [{ id: 'flow', index: 0 }] */
const idsIn = (html: string): { id: string; index: number }[] =>
  Array.from(html.matchAll(TAG_WITH_ID), (match) => ({
    // The outline names the id as the browser reads it, not as it is written.
    id: browserAttributeText(match[1] ?? match[2] ?? match[3] ?? ''),
    index: match.index,
  }))

/** The start of the empty figure that stands in an article where a diagram or an Explainer Pattern is drawn: `slotPatternOf` of `render-wiki-diagrams.mjs`. */
const FIGURE_SLOT =
  /<figure[\t\n\f\r ]{1,20}data-codebook-(diagram|explainer)=(["'])([A-Za-z][\w-]{0,63})\2/g

/** Lists the lines the figures of an article cite, each where its figure stands. Called by {@link citationsUnderHeadings}. */
function citationsOfFigures(
  page: ManifestPage,
  article: string,
): (CitedPlace & { index: number })[] {
  const placesBySlot = new Map(
    figureCitationsOf(page).map(({ slot, places }) => [slot, places]),
  )
  return Array.from(article.matchAll(FIGURE_SLOT)).flatMap(
    ({ 1: kind, 3: id, index }) =>
      (placesBySlot.get(`${kind}:${id}`) ?? []).map((place) => ({
        ...place,
        index,
      })),
  )
}

/**
 * Lists the citations of a page, those of its text and those of its figures, each with the id of the nearest heading above it that the outline names, which is the one a reader finds it under.
 *
 * Why it reads the article and not the page's `cited`: an earlier Codebook that updates the Wiki takes that list over as it is, and its lines would then be those of an earlier text.
 * Called by {@link sectionsOfPage}.
 */
function citationsUnderHeadings(
  page: ManifestPage,
): (CitedPlace & { id: string | undefined })[] {
  const named = new Set(page.outline.map(({ id }) => id))
  const article = page.contentHtml.replace(COMMENT, '')
  const headings = idsIn(article).filter(({ id }) => named.has(id))
  return [...inlineSourceLinksOf(article), ...citationsOfFigures(page, article)]
    .sort((first, second) => first.index - second.index)
    .map(({ index, ...place }) => ({
      ...place,
      id: headings.findLast((heading) => heading.index <= index)?.id,
    }))
}

/** Makes the sections of one page. Called by {@link wikiSectionsOf}. */
function sectionsOfPage(
  page: ManifestPage,
  hashes: ReadonlyMap<string, string>,
): WikiSection[] {
  const labels = new Map(page.outline.map(({ id, label }) => [id, label]))
  const linesById = new Map<string | undefined, Map<string, CitedLine>>()
  for (const { path, line, endLine, id } of citationsUnderHeadings(page)) {
    const sha256 = hashes.get(path)
    // A file that the Wiki does not index has no version to compare an answer's with.
    if (sha256 === undefined || line === undefined) continue
    const lines = linesById.get(id) ?? new Map<string, CitedLine>()
    const place = { path, line, ...(endLine === undefined ? {} : { endLine }) }
    linesById.set(id, lines.set(JSON.stringify(place), { ...place, sha256 }))
  }
  return Array.from(linesById, ([id, lines]) => {
    const heading = id === undefined ? undefined : labels.get(id)
    return {
      address: addressOf(page.path, id),
      label: [page.title, ...(heading === undefined ? [] : [heading])]
        .map(shownName)
        .join(' › '),
      cited: [...lines.values()],
    }
  })
}

/**
 * Lists the sections of a published Wiki that cite source lines, in reading order, so an answer can name the ones that explain the lines it rests on ({@link sectionsNearCitations}).
 *
 * Called by the conversation's routes when a page shows an answer, once for each manifest: what it keeps is small, and the articles are not needed after it.
 *
 * @param pages - The manifest's `pages`, as published; an entry that is no page is left out.
 * @param sources - The manifest's included sources, whose hashes say which version of a file a section cites.
 * @returns The sections; one that cites no indexed file is none.
 * @example
 * ```ts
 * wikiSectionsOf(
 *   [{ path: 'queue.html', title: 'The queue', outline: [{ id: 'retry', label: 'A second try' }], contentHtml: '<h2 id="retry">A second try</h2><p><a href="vscode://laststance.codebook/source?path=src%2Fqueue.ts&amp;line=40">…</a></p>' }],
 *   [{ path: 'src/queue.ts', sha256 }],
 * ) // => [{ address: 'queue.html#retry', label: 'The queue › A second try', cited: [{ path: 'src/queue.ts', line: 40, sha256 }] }]
 * ```
 */
export function wikiSectionsOf(
  pages: readonly unknown[],
  sources: readonly WikiIncludedSource[],
): WikiSection[] {
  const hashes = new Map(sources.map(({ path, sha256 }) => [path, sha256]))
  return pages.flatMap((page) => {
    const { success, data } = pageSchema.safeParse(page)
    return success ? sectionsOfPage(data, hashes) : []
  })
}
