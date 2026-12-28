import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { basename, dirname, extname, join, posix } from 'node:path';
import { excerptOf, squeezed } from './explainer-kit.mjs';
import { contentIdsOf, unreadMarkupOf, withAttributeValues } from './render-wiki-diagrams.mjs';

/** The plan of a draft: its language, its pages in reading order and what it leaves out. Read by {@link readDraft}. */
const DRAFT_PLAN = 'wiki.json';
/** What stands behind the name of a page in the name of the file with its figures: `index.figures.json` for `index.html`. Read by {@link readDraft}. */
const FIGURES_SUFFIX = '.figures.json';
/** What a citation of an article begins with. A repository often has an `index.html` of its own, so a file's bare name would read as a link to a page. Read by {@link citationOf}. */
const CITATION_PREFIX = 'source:';
/** The fewest characters by which a line is looked for: fewer stand on many lines. */
const FEWEST_CHARACTERS = 3;
/** The most lines that an error names as the ones that hold the words. */
const MOST_NAMED_LINES = 5;
/** The most problems of a draft that one answer names; a chat repairs these first. */
const MOST_NAMED_PROBLEMS = 40;
/** The fields of a page in the plan. */
const PAGE_FIELDS = new Set(['path', 'section', 'title', 'parent', 'sources', 'outline']);
/** The fields of the plan. */
const PLAN_FIELDS = new Set(['language', 'pages', 'excludedPaths']);

const isFilled = value => typeof value === 'string' && value.trim() !== '';
const readOptional = path => readFile(path, 'utf8').catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });

/** Reads a JSON file of a draft and tells what is wrong with it in place of throwing. Called by {@link readDraft}. @param text - The file's text. @param name - Its name in the draft. @param problems - Takes the problem. @returns The value, or undefined. @example parsedOf('{', 'wiki.json', []) // => undefined */
function parsedOf(text, name, problems) {
  try { return JSON.parse(text); }
  catch (error) { problems.push(`${name}: is no valid JSON: ${error.message}.`); return undefined; }
}

/**
 * Finds a link on the way from a folder to one of its files, the file itself included.
 *
 * Why: a draft and a candidate lie in the project, where a cloned repository can bring links. What is read or written through one lies somewhere else, perhaps outside the project.
 * Called by {@link draftTextOf} before a file of a draft is read, and by the publisher before it fills a candidate.
 *
 * @param folder - The folder, which itself is not looked at.
 * @param name - The file's path in it, with `/`.
 * @returns The part of the path that is a link, or undefined where none is.
 * @example await linkOnWayTo('/repo/.codebook/scratch/run-1/draft', 'guides/first.html') // => 'guides' where that folder is a link
 */
export async function linkOnWayTo(folder, name) {
  const parts = name.split('/'), ways = parts.map((_part, index) => parts.slice(0, index + 1).join('/'));
  for (const way of ways) if ((await lstat(join(folder, way)).catch(() => undefined))?.isSymbolicLink()) return way;
  return undefined;
}

/** Reads a file that a chat wrote into its draft, never through a link. Called by {@link readDraft}. @param problems - Takes why a file that is there cannot be read, so that one such file keeps nobody from the other pages and drafts. @returns Its text, or undefined where it is not there or cannot be read. @example await draftTextOf('/repo/.codebook/scratch/run-1/draft', 'index.html', []) // => '<h2>…' */
async function draftTextOf(folder, name, problems) {
  const link = await linkOnWayTo(folder, name);
  if (link !== undefined) { problems.push(`${name}: ${link === name ? 'it' : link} is a link, and Codebook follows none in a draft. Write the file itself there.`); return undefined; }
  try { return await readOptional(join(folder, name)); }
  catch (error) { problems.push(`${name}: cannot be read (${error.code}). It has to be a file that this account can read.`); return undefined; }
}

/** Lists the files of a draft by their paths in it. A link is no file of the draft. Called by {@link readDraft}. @example await filesIn('/repo/.codebook/scratch/run-1/draft') // => ['index.html', 'wiki.json'] */
async function filesIn(folder, prefix = '') {
  const entries = await readdir(join(folder, prefix), { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  const lists = await Promise.all(entries.map(entry => {
    const path = posix.join(prefix, entry.name);
    return entry.isDirectory() ? filesIn(folder, path) : entry.isFile() ? [path] : [];
  }));
  return lists.flat().sort();
}

/** Tells whether a path of the plan stays in the folder it is read from. Called by {@link pathProblemsOf}. @example isPathInside('../notes.html') // => false */
const isPathInside = path => !path.includes('\\') && !posix.isAbsolute(path) && posix.normalize(path) === path && path.split('/')[0] !== '..';

/** Tells what is wrong with the path of a page. Called by {@link pageProblemsOf}. @example pathProblemsOf('notes.md', 'wiki.json: pages[0]') // => ['wiki.json: pages[0].path is “notes.md”; it has to end with .html, …'] */
const pathProblemsOf = (path, place) => [
  ...(isPathInside(path) ? [] : [`${place}.path is “${path}”; it has to lead to a place inside the Wiki, as index.html or guides/first-steps.html.`]),
  ...(path.endsWith('.html') ? [] : [`${place}.path is “${path}”; it has to end with .html, as index.html or guides/first-steps.html.`]),
];

/** Tells what is wrong with one page of the plan. Called by {@link readDraft}. */
function pageProblemsOf(page, index) {
  const place = `${DRAFT_PLAN}: pages[${index}]`;
  if (page === null || typeof page !== 'object') return [`${place} has to be an object with path, section and title.`];
  const missing = ['path', 'section', 'title'].filter(name => !isFilled(page[name])), other = Object.keys(page).filter(name => !PAGE_FIELDS.has(name));
  return [
    ...missing.map(name => `${place} needs “${name}”.`),
    ...other.map(name => `${place} has “${name}”, which is no field of a page. A page has path, section, title and, where it stands below another one, parent.`),
    ...(page.sources === undefined || Array.isArray(page.sources) && page.sources.every(source => isFilled(source?.path)) ? [] : [`${place}.sources has to be a list of { "path", "line" }.`]),
    ...(isFilled(page.path) ? pathProblemsOf(page.path, place) : []),
  ];
}

/**
 * Reads what a chat has written of a Wiki so far: the plan, the article of each page and its figures.
 *
 * Why: a chat writes pages, and Codebook puts the Wiki together. Until every page is written the draft is read too, so that the first page can be looked at and a stopped generation can go on.
 * Called by the publisher for a preview, a publish and the state of a draft.
 *
 * @param folder - The draft's folder.
 * @returns The plan's language and exclusions, its pages with `contentHtml` and `figures` where they are written, the images, and the problems of its files.
 * @example
 * ```js
 * await readDraft('/repo/.codebook/scratch/run-1/draft')
 * // => { language: 'ja', excludedPaths: [], pages: [{ path: 'index.html', section: '概要', title: 'これは何か', contentHtml: '<h2>…' }], images: [], problems: [] }
 * ```
 */
export async function readDraft(folder) {
  const unread = [], text = await draftTextOf(folder, DRAFT_PLAN, unread), { plan, problems } = unread.length ? { problems: unread } : planOf(text, folder);
  if (problems.length) return { pages: [], images: [], excludedPaths: [], problems };
  const names = await filesIn(folder), planned = new Set(plan.pages.flatMap(({ path }) => [path, figuresNameOf(path)]));
  // A page that the plan does not name would be left out without a word.
  problems.push(...names.filter(name => (name.endsWith('.html') || name.endsWith(FIGURES_SUFFIX)) && !planned.has(name)).map(name => `${name} belongs to no page of ${DRAFT_PLAN}. Add its page there, or take the file out of the draft.`));
  const pages = [];
  for (const page of plan.pages) {
    const contentHtml = await draftTextOf(folder, page.path, problems), figuresText = await draftTextOf(folder, figuresNameOf(page.path), problems);
    pages.push({ ...page, contentHtml, figures: figuresText === undefined ? undefined : parsedOf(figuresText, figuresNameOf(page.path), problems) });
  }
  return { language: plan.language, excludedPaths: plan.excludedPaths ?? [], pages, images: names.filter(name => /\.(?:png|jpe?g|gif|webp|avif)$/i.test(name)), problems };
}
/** Reads the plan of a draft. Called by {@link readDraft}. @returns The plan, with every problem that keeps its pages from being read. */
function planOf(text, folder) {
  if (text === undefined) return { problems: [`${DRAFT_PLAN} is missing in ${folder}. Write the plan first: { "language": "…", "pages": [{ "path": "index.html", "section": "…", "title": "…" }] }.`] };
  const problems = [], plan = parsedOf(text, DRAFT_PLAN, problems);
  if (problems.length) return { problems };
  if (!Array.isArray(plan?.pages) || !plan.pages.length) return { problems: [`${DRAFT_PLAN} needs “pages”, a list with at least one page.`] };
  const unknown = Object.keys(plan).filter(name => !PLAN_FIELDS.has(name)).map(name => `${DRAFT_PLAN} has “${name}”, which it does not know. It holds language, pages and excludedPaths.`);
  return { plan, problems: [...unknown, ...plan.pages.flatMap(pageProblemsOf)] };
}

/** The file that holds the figures of a page. @example figuresNameOf('guides/start.html') // => 'guides/start.figures.json' */
const figuresNameOf = path => path.replace(/\.html$/, FIGURES_SUFFIX);

/**
 * Reads a citation of an article: a file of the repository, words that stand on the line and, where the chat gave one, its number.
 *
 * A file's name may hold “#” or “:”, so the file is the longest beginning that the repository has.
 *
 * @param address - The address as it is read from the article.
 * @param has - Tells whether the repository holds a file.
 * @returns The citation, a problem, or undefined for an address that cites no source.
 * @example citationOf('source:src/queue.ts:12#async flush(', path => path === 'src/queue.ts') // => { path: 'src/queue.ts', line: 12, has: 'async flush(' }
 */
export function citationOf(address, has) {
  if (!address.startsWith(CITATION_PREFIX)) return undefined;
  const written = address.slice(CITATION_PREFIX.length);
  for (const text of [written, decodedOf(written)]) {
    // The marks from the last to the first, so that a name that holds one is found whole.
    const ends = [text.length, ...[...text.matchAll(/#/g)].map(match => match.index).reverse()];
    const citation = ends.map(end => citationEndingAt(text, end, has)).find(found => found !== undefined);
    if (citation !== undefined) return citation;
  }
  // The words behind the name are left out: nobody can say yet whether they hold a hidden value.
  return { problem: `“${excerptOf(written.split('#', 1)[0])}” names no file that this Wiki can cite: the project has none there, it can hold credentials, or excludedPaths leaves it out. Write source:, the file’s path from the project’s root, # and words that stand on the line.` };
}
/** Reads a citation whose file and line number end at one place and whose words follow it. Called by {@link citationOf}. @returns Undefined when the repository has no such file. */
function citationEndingAt(text, end, has) {
  const place = text.slice(0, end), words = text.slice(end + 1), [, path, , line] = /^([^]*?)(:(\d+)(?:-\d+)?)?$/.exec(place);
  const named = [place, path].find(has);
  return named === undefined ? undefined : { path: named, ...(named === path && line !== undefined ? { line: Number(line) } : {}), ...(words === '' ? {} : { has: words }) };
}
const decodedOf = text => { try { return decodeURIComponent(text); } catch { return text; } };

/**
 * Finds the line of a citation by its words.
 *
 * Why: a chat miscounts lines and copies words well, and on an update a line moves while its words stay.
 *
 * @param citation - The file, the words and the number, if there is one.
 * @param source - The file's lines: `raw` as it holds them, `shown` with possible secrets hidden; `repeatsHidden` tells whether words repeat one, of this file or of another one of the page.
 * @returns The line, or the problem with what the chat needs to repair it. No hidden text is told.
 * @example lineOfCitation({ path: 'a.ts', line: 9, has: 'flush()' }, { raw: ['', 'flush()'], shown: ['', 'flush()'] }) // => { line: 2 }
 */
export function lineOfCitation({ path, line, has }, source) {
  const words = squeezed(String(has ?? ''));
  if (words.length < FEWEST_CHARACTERS) return { problem: wordsNeededIn({ path, line }, source) };
  const holding = source.raw.flatMap((text, index) => squeezed(text).includes(words) ? [index + 1] : []);
  const shown = holding.filter(number => squeezed(source.shown[number - 1] ?? '').includes(words));
  const found = shown.length === 1 ? shown[0] : shown.find(number => number === line);
  if (found !== undefined) return { line: found };
  if (shown.length) return { problem: `${path} holds “${excerptOf(words)}” on the lines ${shown.slice(0, MOST_NAMED_LINES).join(', ')}${shown.length > MOST_NAMED_LINES ? ` and ${shown.length - MOST_NAMED_LINES} more` : ''}. Add the number of the line you mean, or take words that stand on one line only.` };
  return { problem: holding.length ? `${path} hides the line that holds these words, because it can hold a secret. Cite another line.` : wordsNotFoundIn(path, words, source) };
}
/** Says that a citation has no words, with those of the line that its number names. Called by {@link lineOfCitation}. */
function wordsNeededIn({ path, line }, { shown }) {
  const place = line === undefined ? path : `${path}:${line}`, text = shown[line - 1];
  return `${place} needs words that stand on the line: source:${path}#….${text === undefined ? '' : ` Line ${line} is “${excerptOf(squeezed(text))}”.`}`;
}
/** Says that no line holds the words of a citation, with the one that comes nearest. Called by {@link lineOfCitation}. */
function wordsNotFoundIn(path, words, source) {
  // The words themselves can hold a hidden value, so they are not repeated.
  if (source.repeatsHidden?.(words)) return `The words you look for in ${path} hold a part that Codebook hides, because it can be a secret. Cite other words.`;
  const nearest = nearestLineOf(words, source.shown);
  return `${path} has no line with “${excerptOf(words)}”.${nearest === undefined ? '' : ` Line ${nearest} comes nearest: “${excerptOf(squeezed(source.shown[nearest - 1]))}”.`}`;
}

/** Finds the line that shares most words with a citation that stands nowhere, to help a chat that wrote the line from memory. Called by {@link lineOfCitation}. @returns Its number, or undefined when no line shares half of them. */
function nearestLineOf(words, lines) {
  const sought = new Set(words.match(/[\p{L}\p{N}_$]{2,}/gu) ?? []);
  let best = 0, bestLine;
  for (const [index, text] of lines.entries()) {
    const shared = new Set((text.match(/[\p{L}\p{N}_$]{2,}/gu) ?? []).filter(word => sought.has(word))).size;
    if (shared > best) { best = shared; bestLine = index + 1; }
  }
  return best * 2 >= sought.size ? bestLine : undefined;
}

/** A comment, a tag that begins no heading (its attributes can hold the text of one), or a heading of the second or third level with its attributes and its content. Read by {@link withHeadingIds} and, for the search of a page, by `render-wiki.mjs`. */
export const COMMENT_OR_HEADING = /<!--[\s\S]*?-->|<(?!h[23][\s>])\/?[a-z](?:[^>"']|"[^"]*"|'[^']*')*>|<h([23])(?=[\s>])((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/h\1\s*>/gi;

/** Makes the id of a heading that has none: its Latin letters and digits, or its place on the page where it has too few. Called by {@link withHeadingIds}. @example newHeadingId('How a retry works', 2, new Set()) // => 'how-a-retry-works' @example newHeadingId('再送のしくみ', 2, new Set()) // => 'section-2' */
function newHeadingId(label, place, taken) {
  const slug = label.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
  const base = slug.length >= 3 ? slug : `section-${place}`;
  let id = base;
  for (let count = 2; taken.has(id); count += 1) id = `${base}-${count}`;
  return id;
}

/** Gives every heading of an article an id and lists them, for the list "On this page". Called by {@link pageOf}. @param contentHtml - The article. @param textOf - The text of a piece of HTML. @example withHeadingIds('<h2>Send</h2>', html => html) // => { contentHtml: '<h2 id="send">Send</h2>', outline: [{ id: 'send', label: 'Send' }] } */
export function withHeadingIds(contentHtml, textOf) {
  const taken = new Set(contentIdsOf(contentHtml)), outline = [];
  const html = contentHtml.replace(COMMENT_OR_HEADING, (markup, level, attributes, inner) => {
    if (level === undefined) return markup;
    const label = textOf(inner), own = [...contentIdsOf(`<h2${attributes}>`)][0];
    if (label === '') return markup;
    const id = own ?? newHeadingId(label, outline.length + 1, taken);
    taken.add(id); outline.push({ id, label });
    return own === undefined ? `<h${level} id="${id}"${attributes}>${inner}</h${level}>` : markup;
  });
  return { contentHtml: html, outline };
}

/** Cuts an article before each heading, so that a citation is told with the heading it stands under. A heading inside a comment cuts nothing, or the rest of the comment would be read as text of the page. Called by {@link pageOf}. @example partsUnderHeadings('<p>a</p><h2>b</h2>') // => ['<p>a</p>', '<h2>b</h2>'] */
function partsUnderHeadings(contentHtml) {
  const starts = [...contentHtml.matchAll(COMMENT_OR_HEADING)].filter(([, level]) => level !== undefined).map(({ index }) => index);
  return [0, ...starts].map((start, at) => contentHtml.slice(start, starts[at]));
}

/** Replaces the words of a diagram's source by the quotation that the publisher compares and the page shows; a source with a problem stays as it is, and its problem is told. Called by {@link diagramsOf}. */
function quotedSourceOf(source, place, { sourceOf, problems }) {
  if (source === null || typeof source !== 'object' || source.quote === undefined && source.has === undefined) return source;
  const file = sourceOf(source.path), quoted = file === undefined ? { problem: `“${excerptOf(String(source.path))}” names no file that this Wiki can cite.` } : source.quote === undefined ? quotationOf(source, file) : givenQuotationOf(source, file);
  if (quoted.problem !== undefined) { problems.push(`${place}: ${quoted.problem}`); return source; }
  const { has, ...rest } = source;
  return { ...rest, ...quoted };
}

/** Finds the lines that a diagram's source quotes. Called by {@link quotedSourceOf}. @returns The first and the last line with their text, or the problem: words that stand nowhere, a range that moved, or a line that can hold a secret. */
function quotationOf(source, file) {
  const { line, problem } = lineOfCitation(source, file), written = source.line ?? line;
  if (problem !== undefined) return { problem };
  // Where a range moved its end may have moved otherwise, so the chat reads it again.
  if (source.endLine !== undefined && written !== line) return { problem: `${source.path}:${written} does not hold “${excerptOf(squeezed(source.has))}”; line ${line} does. Read the lines again and correct line and endLine.` };
  const endLine = source.endLine ?? line;
  return hiddenLineProblemOf(source.path, line, endLine, file) ?? { line, endLine, quote: file.raw.slice(line - 1, endLine).join('\n') };
}
/** Lets a quotation through that the chat, or the Wiki before an update, wrote itself. The publisher compares it with its lines; whether they hold a secret is asked here. Called by {@link quotedSourceOf}. */
const givenQuotationOf = (source, file) => hiddenLineProblemOf(source.path, source.line, source.endLine ?? source.line, file) ?? { quote: source.quote };

/** Tells of the first line of a quotation that can hold a secret: what a figure hides stays out of a diagram too. Called by {@link quotationOf} and {@link givenQuotationOf}. @returns Undefined where every line may be shown. */
function hiddenLineProblemOf(path, line, endLine, file) {
  const hidden = file.raw.findIndex((text, index) => index >= line - 1 && index < endLine && file.shown[index] !== text);
  return hidden === -1 ? undefined : { problem: `${path}:${hidden + 1} can hold a secret, so it is not quoted. Cite another line.` };
}

/** Reads the diagrams of a page's figures with their quotations filled in. Called by {@link pageOf}. */
const diagramsOf = (diagrams, name, tools) => diagrams.map((diagram, index) => {
  const place = `${name}: diagram ${diagram?.id ?? index + 1}`;
  const quoted = (items, kind) => Array.isArray(items) ? items.map((item, at) => Array.isArray(item?.sources) ? { ...item, sources: item.sources.map(source => quotedSourceOf(source, `${place}, ${kind} ${item.id ?? at + 1}`, tools)) } : item) : items;
  return diagram !== null && typeof diagram === 'object' ? { ...diagram, nodes: quoted(diagram.nodes, 'node'), edges: quoted(diagram.edges, 'edge') } : diagram;
});

/** Tells whether a part of a figure cites lines that are gone: their numbers and words are those of an earlier commit, so nothing about them holds for the file of today. The extension's `citedPlacesOfFigure` draws the same line. Called by {@link withLines} and {@link citedInFigures}. @example citesEarlierCommit({ change: 'removed', path: 'a.ts', line: 60 }) // => true */
const citesEarlierCommit = value => value.change === 'removed';

/** Gives a figure's citation the number of its line where the chat left it away and the words stand on one line only. Called by {@link pageOf}. @example withLines({ path: 'a.ts', has: 'flush()' }, 'index.figures.json', tools) // => { path: 'a.ts', line: 2, has: 'flush()' } */
function withLines(value, name, tools) {
  if (Array.isArray(value)) return value.map(item => withLines(item, name, tools));
  if (value === null || typeof value !== 'object' || citesEarlierCommit(value)) return value;
  const filled = Object.fromEntries(Object.entries(value).map(([field, item]) => [field, withLines(item, name, tools)]));
  return isWithoutLine(value) && tools.has(value.path) ? withFoundLine(value, filled, name, tools) : filled;
}
const isWithoutLine = ({ path, has, line }) => typeof path === 'string' && typeof has === 'string' && line === undefined;
/** Adds the line on which the words of a citation stand, or tells why none is known. Called by {@link withLines}. */
function withFoundLine(value, filled, name, tools) {
  const found = lineOfCitation(value, tools.sourceOf(value.path));
  if (found.problem) { tools.problems.push(`${name}: ${found.problem}`); return filled; }
  return { ...filled, line: found.line };
}

/** Collects the places that figures cite, wherever they stand in them, with their words where a figure names some. Called by {@link pageOf} and, for the search of a page, by `render-wiki.mjs`. @example citedInFigures({ steps: [{ path: 'a.ts', line: 2, has: 'x' }] }) // => [{ path: 'a.ts', line: 2, has: 'x' }] */
export function citedInFigures(value) {
  if (Array.isArray(value)) return value.flatMap(citedInFigures);
  if (value === null || typeof value !== 'object' || citesEarlierCommit(value)) return [];
  return [...ownCitationOf(value), ...Object.values(value).flatMap(citedInFigures)];
}
/** Reads the citation that an object of a figure is by itself. Called by {@link citedInFigures}. @returns None for one that names no line, as a folder of a file tree. */
function ownCitationOf({ path, line, has }) {
  const isWithWords = typeof has === 'string';
  return typeof path === 'string' && (isWithWords || Number.isSafeInteger(line)) ? [{ path, line: line ?? 1, ...(isWithWords ? { has } : {}) }] : [];
}

/**
 * Turns one written page of a draft into the page of the manifest: links that open the cited lines, headings with ids, the list of its sources, quotations of diagrams.
 *
 * Called by the publisher for each written page. Problems are gathered over all pages, so that one answer tells a chat everything.
 *
 * @param page - The page as {@link readDraft} gives it.
 * @param tools - `has` and `sourceOf` for the files of the repository, `isKeptLine` for a link of the published Wiki whose line holds no words and whose file is the same, `addressOf` for the editor link of a line, `textOf` for the text of HTML, and `problems`, which takes what is wrong.
 * @returns The page of the manifest.
 */
export function pageOf({ contentHtml: written, figures, sources: others, outline: ownOutline, ...page }, tools) {
  const { has, textOf, problems } = tools, cited = [], before = problems.length;
  // Links are looked up only in an article that is read as a browser reads it; the renderer says what is wrong with another one.
  if (unreadMarkupOf(written) !== undefined) return { ...page, contentHtml: written, sources: [], outline: [] };
  const { contentHtml: withIds, outline } = withHeadingIds(written, textOf);
  const contentHtml = partsUnderHeadings(withIds).map(part => {
    const heading = /^<h[23]/i.test(part) ? [...contentIdsOf(part.slice(0, part.indexOf('>') + 1))][0] : undefined;
    return withAttributeValues(part, (name, value) => {
      const citation = name === 'href' ? citationOf(value.trim(), has) : undefined;
      return citation === undefined ? value : linkedPlaceOf(citation, { heading, cited, pagePath: page.path }, tools) ?? value;
    });
  }).join('');
  const drawn = figuresOf(figures, figuresNameOf(page.path), tools);
  const listed = listedSourcesOf(others, page.path, tools), named = new Set(listed.map(({ path }) => path));
  // A list of the plan stays as it is, also where it names a file twice.
  const sources = [...listed, ...sourceListOf([...cited, ...citedInFigures(drawn.diagrams), ...citedInFigures(drawn.explainers)].filter(({ path }) => has(path) && !named.has(path)))];
  if (!sources.length && problems.length === before) problems.push(`${page.path}: cites no line of the source, so nobody can check it. Link the words that a line proves: <a href="source:src/file.ts#words on the line">…</a>.`);
  return { ...page, contentHtml, sources, outline: ownOutline ?? outline, ...drawn, cited };
}

/** Reads the figures file of a page with its lines and quotations filled in. Called by {@link pageOf}. @returns `diagrams` and `explainers`, each only where the page has some. */
function figuresOf(figures = {}, name, tools) {
  // JSON can be `null` or a list as well.
  if (figures === null || typeof figures !== 'object' || Array.isArray(figures)) { tools.problems.push(`${name}: has to be an object that holds diagrams, explainers or both.`); return {}; }
  const { diagrams, explainers, ...unknown } = figures;
  tools.problems.push(...Object.keys(unknown).map(field => `${name}: has “${field}”; it holds diagrams and explainers.`));
  return {
    ...(diagrams === undefined ? {} : { diagrams: Array.isArray(diagrams) ? diagramsOf(diagrams, name, tools) : diagrams }),
    ...(explainers === undefined ? {} : { explainers: withLines(explainers, name, tools) }),
  };
}

/** Finds the line of a link and notes it with the heading above it. Called by {@link pageOf}. @returns The address that opens the line, or undefined for a citation whose problem was told. */
function linkedPlaceOf(citation, { heading, cited, pagePath }, tools) {
  const { problem, line, has } = foundPlaceOf(citation, tools);
  if (problem) { tools.problems.push(`${pagePath}: ${problem}`); return undefined; }
  cited.push({ path: citation.path, line, ...(has === undefined ? {} : { has: squeezed(has) }), ...(heading === undefined ? {} : { heading }) });
  return tools.addressOf(citation.path, line);
}

/** The list "Relevant source files" of a page: each file once, at the first line that is named of it. Called by {@link pageOf} and {@link plannedPageOf}. @example sourceListOf([{ path: 'a.ts', line: 4 }, { path: 'a.ts', line: 9 }]) // => [{ path: 'a.ts', line: 4 }] */
const sourceListOf = places => [...new Map([...places].reverse().map(({ path, line, label }) => [path, { path, line, ...(label === undefined ? {} : { label }) }])).values()].reverse();

/** Finds the line of a link, by its words as they are written or, where they stand nowhere so, by what they say decoded. A link of the published Wiki whose line holds no words keeps its number. Called by {@link pageOf} and {@link listedSourcesOf}. @returns The line with the words that found it, or the problem. */
function foundPlaceOf(citation, { isKeptLine = () => false, sourceOf }) {
  if (citation.problem) return citation;
  if (citation.has === undefined && isKeptLine(citation)) return { line: citation.line };
  const wordings = [...new Set([citation.has, decodedOf(String(citation.has ?? ''))])];
  const found = wordings.map(has => ({ has, ...lineOfCitation({ ...citation, has }, sourceOf(citation.path)) }));
  return found.find(({ problem }) => problem === undefined) ?? found[0];
}

/** The sources that the plan names for a page, each at its line of today. Called by {@link pageOf}. */
function listedSourcesOf(sources = [], pagePath, tools) {
  return sources.flatMap(({ path, line, label, has }) => {
    const found = tools.has(path) ? foundPlaceOf({ path, line, has }, tools) : { problem: `“${excerptOf(path)}” names no file that this Wiki can cite.` };
    if (found.problem) { tools.problems.push(`${DRAFT_PLAN}, sources of ${pagePath}: ${found.problem}`); return []; }
    return [{ path, line: found.line, ...(label === undefined ? {} : { label }) }];
  });
}

/** Lists the files of the repository that a draft cites, so that each is read once and stands in the index. Called by the publisher before {@link pageOf}. @param sourceOfLink - Reads the file of an editor link, which a chat can copy from a published page; undefined for another address. */
export function citedFilesOf(pages, has, sourceOfLink = () => undefined) {
  const paths = new Set();
  for (const { contentHtml = '', figures, sources = [] } of pages) {
    withAttributeValues(contentHtml, (name, value, written) => {
      const citation = name === 'href' ? citationOf(value.trim(), has) ?? sourceOfLink(written) : undefined;
      if (citation?.path !== undefined && has(citation.path)) paths.add(citation.path);
      return value;
    });
    for (const path of [...pathsNamedIn(figures), ...sources.map(source => source.path)]) if (has(path)) paths.add(path);
  }
  return paths;
}

/** Every path that figures name, also without a line, as a file tree does: a figure shows only files of the index. Called by {@link citedFilesOf}. @example pathsNamedIn({ rows: [{ path: 'Dockerfile' }] }) // => ['Dockerfile'] */
function pathsNamedIn(value) {
  if (value === null || typeof value !== 'object') return [];
  return [...(typeof value.path === 'string' ? [value.path] : []), ...Object.values(value).flatMap(pathsNamedIn)];
}

/** Writes the refusal of a draft: every problem by its page and place, the first {@link MOST_NAMED_PROBLEMS} of them. @example draftRefusalOf(['index.html: …']) // => 'The draft has 1 problem. …' */
export const draftRefusalOf = problems => [
  `The draft has ${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}. Correct ${problems.length === 1 ? 'it' : 'them'} and run the same command again.`,
  // The lines of one problem stand further in than the problems.
  ...problems.slice(0, MOST_NAMED_PROBLEMS).map(problem => `- ${problem.replaceAll('\n', '\n  ')}`),
  ...(problems.length > MOST_NAMED_PROBLEMS ? [`- and ${problems.length - MOST_NAMED_PROBLEMS} more`] : []),
].join('\n');

/** The endings of files that document a repository; the index holds them beside the code. */
export const DOCUMENT_EXTENSIONS = ['.md', '.mdx', '.rst', '.adoc', '.txt'];

/** The endings by which the index of a draft is made: documents and the kinds of file the draft cites; the code's own endings are the renderer's. */
export const indexedKindsOf = cited => [...new Set([...DOCUMENT_EXTENSIONS, ...[...cited].map(path => extname(path).toLowerCase()).filter(Boolean)])].sort();

/** Codebook's record of a draft, in the scratch folder above it: the project, the output, the candidate, the Wiki it was begun from and the number of the folder itself. Read by {@link ownRecordOf}. */
export const RUN_RECORD = 'run.json';
/** The folder of a scratch folder that a chat writes its pages into. Read by {@link draftStateOf}. */
export const DRAFT_FOLDER = 'draft';
/** The chat's notes, beside the draft. Read by {@link draftStateOf}. */
const NOTES = 'notes.md';

/** The number the file system gave a folder. Codebook notes it in the record of a draft, so that a copy, as a clone of a repository brings one, is not taken for work of this computer. Called by the publisher and {@link ownRecordOf}. @example await folderNumberOf('/repo/.codebook/scratch/run-1') // => '48291733' */
export const folderNumberOf = async folder => String((await lstat(folder, { bigint: true })).ino);

/** Reads Codebook's record of a draft. It is written last, so a preparation that was ended half way leaves none. Called by {@link draftStateOf} and by the publisher for the draft that a chat names. @returns Undefined without a record of this very folder. */
export async function ownRecordOf(scratch) {
  const text = await readOptional(join(scratch, RUN_RECORD)).catch(() => undefined), record = text === undefined ? undefined : parsedOf(text, RUN_RECORD, []);
  if (record === null || typeof record !== 'object' || typeof record.repositoryRoot !== 'string' || typeof record.output !== 'string') return undefined;
  return record.folder === await folderNumberOf(scratch).catch(() => undefined) ? record : undefined;
}

/** The hash of each file of a draft by its name. Called by the publisher, for the pages it wrote back, and by {@link rewrittenIn}. @example await draftHashesOf('/repo/.codebook/scratch/run-1/draft') // => { 'index.html': '9f86…', 'wiki.json': '60a3…' } */
export async function draftHashesOf(draft) {
  const names = await filesIn(draft);
  return Object.fromEntries(await Promise.all(names.map(async name => [name, createHash('sha256').update(await readFile(join(draft, name))).digest('hex')])));
}

/** Lists the files of an update's draft that are no longer as Codebook wrote them back from the Wiki. Called by {@link draftStateOf}. @param asPublished - Their hashes then. @returns The names, a page that was taken out included. */
async function rewrittenIn(draft, asPublished) {
  const hashes = await draftHashesOf(draft);
  return [...new Set([...Object.keys(asPublished), ...Object.keys(hashes)])].filter(name => hashes[name] !== asPublished[name]).sort();
}

/**
 * Tells how far a draft is: the pages planned, written and missing, and when the chat last wrote.
 *
 * Why: a chat whose context was summarized, a new chat and Codebook's view all ask the same, and what stands on the disk is the one thing they share.
 * Called by {@link openDraftsOf} and by the publisher.
 *
 * @param scratch - The scratch folder that holds the draft.
 * @returns Its state, or undefined where Codebook began no draft in this folder. With a plan that cannot be read, `written` lists the page files that lie there and `planProblem` says why. For an update, whose pages all stand there from the beginning, `rewritten` lists the files that a chat has changed since.
 * @example
 * ```js
 * await draftStateOf('/repo/.codebook/scratch/run-1')
 * // => { scratch: '/repo/.codebook/scratch/run-1', draft: '/repo/.codebook/scratch/run-1/draft', record: { … }, written: ['index.html'], notWritten: ['send.html'], hasNotes: true, lastWriteMs: 1790000000000 }
 * ```
 */
async function draftStateOf(scratch) {
  const record = await ownRecordOf(scratch);
  if (record === undefined) return undefined;
  const draft = join(scratch, DRAFT_FOLDER), names = await filesIn(scratch), read = await readDraft(draft);
  const times = await Promise.all(names.map(name => lstat(join(scratch, name)).then(status => status.mtimeMs, () => 0)));
  const rewritten = record.asPublished === undefined ? {} : { rewritten: await rewrittenIn(draft, record.asPublished) };
  return { scratch, draft, record, ...progressOf(read, names), ...rewritten, hasNotes: names.includes(NOTES), lastWriteMs: Math.max(0, ...times) };
}

/** Lists the written and the missing pages of a draft. Called by {@link draftStateOf}. @param read - What {@link readDraft} answered. @param names - The files of the scratch folder. */
function progressOf({ pages, problems }, names) {
  const pathsOf = isWritten => pages.filter(page => (page.contentHtml !== undefined) === isWritten).map(({ path }) => path);
  if (pages.length) return { written: pathsOf(true), notWritten: pathsOf(false) };
  const inDraft = names.filter(name => name.startsWith(`${DRAFT_FOLDER}/`)).map(name => name.slice(DRAFT_FOLDER.length + 1));
  // Without a plan there is nothing to say of a draft that holds notes alone.
  return { written: inDraft.filter(name => name.endsWith('.html')), notWritten: [], ...(inDraft.length ? { planProblem: problems[0] } : {}) };
}

/** Tells whether somebody has worked in a draft. The pages of an update stand there from the beginning, so only what a chat changed counts. Called by {@link openDraftsOf}. */
const holdsWork = ({ hasNotes, rewritten, written, notWritten, planProblem }) => hasNotes || (rewritten === undefined ? written.length + notWritten.length > 0 || planProblem !== undefined : rewritten.length > 0);

/** Lists the folders in which drafts of a Wiki can lie: those of the project's scratch folder, and those beside an output for which the project takes none. Called by {@link openDraftsOf}. */
async function scratchFoldersOf(root, output) {
  const scratchRoot = join(root, '.codebook', 'scratch'), beside = `${basename(output)}.scratch-`;
  const namesIn = async (folder, isScratch) => (await readdir(folder, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory() && isScratch(entry.name)).map(entry => join(folder, entry.name));
  return [...await namesIn(scratchRoot, name => name.startsWith('run-')), ...await namesIn(dirname(output), name => name.startsWith(beside))];
}

/**
 * Lists the drafts of a Wiki that were begun from what is published now, the one written last first.
 *
 * Why the comparison: once a draft, or another one, is published, the pages it was begun from are no longer the Wiki, so going on with it would bring back old text.
 * Called by the publisher for `--status` and `--prepare --resume`, and by the extension for the view.
 *
 * @param root - The project's folder, at its real place.
 * @param output - The Wiki's folder.
 * @param baseline - The hash of the published manifest; null where no Wiki is published.
 * @returns The open drafts in which somebody has worked, notes alone included: reading is the longer part of the work, and notes hold what it gave.
 * @example (await openDraftsOf('/repo', '/repo/.codebook/wiki', null))[0]?.notWritten // => ['send.html']
 */
export async function openDraftsOf(root, output, baseline) {
  // A folder that cannot be read keeps nobody from the other drafts, nor from a Wiki of another output.
  const states = await Promise.all((await scratchFoldersOf(root, output)).map(scratch => draftStateOf(scratch).catch(() => undefined)));
  const isOpen = state => state !== undefined && state.record.repositoryRoot === root && state.record.output === output && (state.record.baseline ?? null) === baseline && holdsWork(state);
  return states.filter(isOpen).sort((one, other) => other.lastWriteMs - one.lastWriteMs);
}

/** The citations of a page that hold for the text its Wiki was made from. An earlier Codebook that updates the Wiki takes the list over as it is, so it counts only while its time is that of the Wiki. Called by {@link pathsWithoutWordsOf} and {@link draftOfWiki}. */
const citedNowOf = (page, manifest) => manifest.citedAt !== undefined && manifest.citedAt === manifest.generated?.at ? [...page.cited ?? []] : [];

/** Takes the entry of a link out of the citations that are left, so that two links to one line keep their own words. Called by {@link pathsWithoutWordsOf} and {@link wordsOfLink}. */
function takeCited({ path, line }, cited) {
  const at = cited.findIndex(place => place.path === path && place.line === line);
  return at === -1 ? undefined : cited.splice(at, 1)[0];
}

/** The words by which a published link finds its line again: those the chat cited, else the whole line of the text the Wiki was made from. Called by {@link authoredArticleOf}. @returns Undefined where the line is not known, says too little or can hold a secret. */
function wordsOfLink({ path, line }, cited, linesOf) {
  const known = takeCited({ path, line }, cited);
  if (known !== undefined) return known.has;
  const source = linesOf(path), text = source?.shown[line - 1];
  return text === undefined || text !== source.raw[line - 1] || squeezed(text).length < FEWEST_CHARACTERS ? undefined : squeezed(text);
}

/** Turns the quotation of a published diagram into the words of its first line. Called by {@link draftOfWiki}. @example citedSourceOf({ path: 'a.ts', line: 1, endLine: 2, quote: 'send()\nend()' }) // => { path: 'a.ts', line: 1, endLine: 2, has: 'send()' } */
function citedSourceOf({ quote, ...source }) {
  const has = typeof quote === 'string' ? squeezed(quote.split('\n')[0]) : '';
  // A quotation whose first line says nothing is kept as it is: it is compared whole.
  return has.length < FEWEST_CHARACTERS ? { ...source, quote } : { ...source, ...(source.endLine === source.line ? { endLine: undefined } : {}), has };
}

/** Writes the diagrams of a published page as a chat writes them. Called by {@link draftOfWiki}. */
const authoredDiagramsOf = diagrams => diagrams.map(diagram => {
  const items = list => list?.map(item => Array.isArray(item.sources) ? { ...item, sources: item.sources.map(citedSourceOf) } : item);
  return { ...diagram, nodes: items(diagram.nodes), edges: items(diagram.edges) };
});

/** Lists the files whose text the publisher has to read before {@link draftOfWiki}: all files of a page on which a link or a listed source stands without words, because a value that one of them hides is hidden in the others too. Called by the publisher. @param sourceOfLink - Reads path and line of an editor link; undefined for another address. */
export const pathsWithoutWordsOf = (manifest, sourceOfLink) => new Set(manifest.pages.flatMap(page => {
  const cited = citedNowOf(page, manifest), isWithoutWords = sourcesLinkedBy(page, sourceOfLink).filter(source => takeCited(source, cited) === undefined).length > 0;
  return isWithoutWords || ownSourceListOf(page, sourceOfLink) !== undefined ? [...citedPathsOfPage(page, sourceOfLink)] : [];
}));

/** Lists the lines of the source to which the article of a published page links. Called by {@link pathsWithoutWordsOf} and {@link citedPathsOfPage}. */
function sourcesLinkedBy(page, sourceOfLink) {
  const sources = [];
  withAttributeValues(page.contentHtml, (name, value, written) => {
    const source = name === 'href' ? sourceOfLink(written) : undefined;
    if (source !== undefined) sources.push(source);
    return value;
  });
  return sources;
}

/**
 * Writes a published Wiki back as the draft it could have come from, so that an update changes pages and nothing else.
 *
 * Called by the publisher when it prepares an update. What the page's own article and figures do not give again (a heading list of its own, a further source) stands in the plan.
 *
 * @param manifest - The published manifest, of this or an earlier version.
 * @param tools.sourceOfLink - Reads path and line of an editor link.
 * @param tools.linesOf - For a page, how to read the lines of a file as they were when the Wiki was made (`raw`, and `shown` with all hidden that any file of the page hides), where they are known.
 * @param tools.textOf - The text of a piece of HTML.
 * @returns The draft's files by name, and the links for whose line no words are known.
 * @example draftOfWiki(manifest, tools).files.get('index.html') // => '<h2>…<a href="source:src/queue.ts:8#splice(0, 20)">…'
 */
export function draftOfWiki(manifest, tools) {
  const files = new Map(), withoutWords = [], pages = [];
  for (const page of manifest.pages) {
    const linesOf = tools.linesOf(page), article = authoredArticleOf(page, citedNowOf(page, manifest), { ...tools, linesOf }), planned = plannedPageOf(page, article.contentHtml, { ...tools, linesOf }), figures = authoredFiguresOf(page);
    const listed = (planned.sources ?? []).filter(({ has }) => has === undefined);
    withoutWords.push(...[...article.withoutWords, ...listed].map(({ path, line }) => ({ page: page.path, path, line })));
    files.set(page.path, article.contentHtml);
    if (figures !== undefined) files.set(figuresNameOf(page.path), figures);
    pages.push(planned);
  }
  files.set(DRAFT_PLAN, jsonFileOf({ language: manifest.language, pages, excludedPaths: manifest.excludedPaths?.length ? manifest.excludedPaths : undefined }));
  return { files, withoutWords };
}
/** Writes the figures file of a published page. Called by {@link draftOfWiki}. @returns Undefined for a page without figures. */
const authoredFiguresOf = ({ diagrams = [], explainers }) => diagrams.length || explainers !== undefined ? jsonFileOf({ diagrams: diagrams.length ? authoredDiagramsOf(diagrams) : undefined, explainers }) : undefined;
/** Prints a file of a draft; a field without a value is left out. Called by {@link draftOfWiki}. */
const jsonFileOf = value => `${JSON.stringify(value, null, 2)}\n`;

/** Writes the article of a published page with the citations of a draft instead of editor links. Called by {@link draftOfWiki}. @returns The article, and the links for whose line no words are known. */
function authoredArticleOf(page, cited, { sourceOfLink, linesOf }) {
  const withoutWords = [];
  const contentHtml = withAttributeValues(page.contentHtml, (name, value, written) => {
    const source = name === 'href' ? sourceOfLink(written) : undefined;
    if (source === undefined) return value;
    const { path, line } = source, words = wordsOfLink(source, cited, linesOf);
    if (words === undefined) withoutWords.push({ path, line });
    return `${CITATION_PREFIX}${path}:${line}${words === undefined ? '' : `#${words}`}`;
  });
  return { contentHtml, withoutWords };
}

/** The source list of a published page where its article and figures do not give the same one, as an earlier skill wrote it. Called by {@link plannedPageOf} and {@link pathsWithoutWordsOf}. @returns Undefined where nothing would be lost without it. */
function ownSourceListOf(page, sourceOfLink) {
  const given = sourceListOf([...sourcesLinkedBy(page, sourceOfLink), ...citedInFigures(page.diagrams), ...citedInFigures(page.explainers)]);
  const own = (page.sources ?? []).map(({ path, line, label }) => ({ path, line, ...(label === undefined ? {} : { label }) }));
  return !own.length || JSON.stringify(given) === JSON.stringify(own) ? undefined : page.sources;
}

/** Writes the plan's entry of a published page: its place, and its source list and headings where its article and figures give others. Called by {@link draftOfWiki}. */
function plannedPageOf(page, contentHtml, { sourceOfLink, textOf, linesOf }) {
  const isOwnOutline = JSON.stringify(withHeadingIds(contentHtml, textOf).outline) === JSON.stringify(page.outline ?? []);
  // With its words a source is found again when its line has moved.
  const withWords = source => { const has = wordsOfLink(source, [], linesOf); return { ...source, ...(has === undefined ? {} : { has }) }; };
  return { path: page.path, section: page.section, title: page.title, parent: page.parent, sources: ownSourceListOf(page, sourceOfLink)?.map(withWords), outline: isOwnOutline ? undefined : page.outline };
}

/** Lists the files that a published page cites: in its article, its figures and its source list. Called by the publisher, to name the pages that a change reaches. */
export const citedPathsOfPage = (page, sourceOfLink) => new Set([...sourcesLinkedBy(page, sourceOfLink), ...citedInFigures(page.diagrams), ...citedInFigures(page.explainers), ...page.sources ?? []].map(({ path }) => path));
