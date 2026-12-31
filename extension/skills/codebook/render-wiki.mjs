import { createHash } from 'node:crypto';
import { constants, statSync } from 'node:fs';
import { open, readFile, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, posix, relative, sep } from 'node:path';
import { excerptOf, MASK, squeezed } from './explainer-kit.mjs';
import { EXPLAINER_SLOT, explainerEarlierOf, explainerPathsOf, pageGuardOf, renderWikiExplainers } from './explainer-patterns.mjs';
import { addressFaultOf, browserText, contentIdsOf, DIAGRAM_SLOT, escapeHtml, figureSlotsOf, firstPlacesOf, hasUnreadBrowserReference, MOST_LINE_CHARACTERS, renderWikiDiagrams, scriptingClausesOf, unbalancedClauseOf, unreadMarkupOf, wikiAsciiLowerCase, withAttributeValues, withInlineCode, withoutAddressEdgeControls, withoutCodeMarks, withoutElements } from './render-wiki-diagrams.mjs';
import { citedInFigures, COMMENT_OR_HEADING, DOCUMENT_EXTENSIONS } from './wiki-draft.mjs';

const READER_VERSION = 2;
const MAX_PAGES = 256;
const MAX_SOURCE_QUOTE_LINES = 40;
/** The largest page file the Codebook reader opens, in bytes (2 MiB): the extension's `WIKI_PAGE_FILE_LIMIT_BYTES`, which a test holds equal to this number, since a skill script imports nothing of the extension. The reader refuses a larger page file for good, and an update would render the same page again, so {@link renderWikiPages} refuses such a page before anything is written, counted as the page can stand on disk ({@link requireReadablePage}). */
const PAGE_FILE_LIMIT_BYTES = 2_097_152;
/** The ids the reader's own page scripts give an element of a served page, beside the ids the shell's template carries: the description of the rail entry's link, its file and line as written (the publisher prints it; the reader adds it to a site published without one), the region of the update status, and the heading and the tooltip of the keyboard help. A page's own content must not carry one of them a second time, so {@link contentIdRenames} gives such a content id another name. */
const READER_ELEMENT_IDS = ['codebook-open-target', 'codebook-update-status', 'shortcut-title', 'shortcut-tooltip'];
/** The attributes of authored HTML whose value is an id or a list of ids of the same page: the element's own `id` and the attributes that refer to elements by id; {@link withRenamedContentIds} renames an id in each of them. */
const ID_ATTRIBUTES = new Set(['id', 'anchor', 'aria-activedescendant', 'aria-controls', 'aria-describedby', 'aria-details', 'aria-errormessage', 'aria-flowto', 'aria-labelledby', 'aria-owns', 'commandfor', 'for', 'form', 'headers', 'itemref', 'list', 'popovertarget']);
/** Chooses another id for every id of a page's content that the reader uses itself: `page-` and the id, with a number where the page carries that one too. Called by {@link renderWikiPages} once per page, so the published page holds each id of the reader once and the agent's page data stay as authored. @example contentIdRenames('<h2 id="qa-form">The form</h2>', new Set(['qa-form'])) // => Map { 'qa-form' => 'page-qa-form' } */
const contentIdRenames = (contentHtml, readerIds) => {
  const contentIds = contentIdsOf(contentHtml), taken = new Set([...contentIds, ...readerIds]), renames = new Map();
  for (const id of contentIds) {
    if (!readerIds.has(id)) continue;
    let renamed = `page-${id}`;
    for (let count = 2; taken.has(renamed); count += 1) renamed = `page-${id}-${count}`;
    taken.add(renamed); renames.set(id, renamed);
  }
  return renames;
};
/** Reads a part of an address as an author writes it: percent-encoded; a text that is no valid encoding is taken as written. Called by {@link withRenamedContentIds} for the path and for the fragment of a link. @example writtenPart('my%20page.html') // => 'my page.html' */
const writtenPart = part => { try { return decodeURIComponent(part); } catch { return part; } };
/** An address that names its own place: one with a scheme, or one that starts at the root of its site. Where the root of a served or an opened Wiki lies is not the publisher's to know, so {@link withRenamedContentIds} leaves such a link alone. */
const ABSOLUTE_ADDRESS = /^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/)/;
/** The path of the page or image that the part of a link before its fragment names, read from the page that holds the link; that page for a link without a path. A query is no part of the path. Called by {@link withRenamedContentIds} and {@link innerLinkProblemOf}. @example linkedPathOf('parts/cache.html', '../index.html?from=cache') // => 'index.html' */
export const linkedPathOf = (pagePath, beforeFragment) => {
  const [path] = beforeFragment.split('?');
  return path === '' ? pagePath : posix.normalize(posix.join(posix.dirname(pagePath), writtenPart(path)));
};
/** Prints a page's content with every renamed id under its new name: on its element, in the id lists of this page, in a link of this page to it and in a link to a renamed id of another page of the Wiki. A link is read as a browser reads it: the fragment after the first `#`, percent-decoded; the path before a query. Called by {@link drawnPageOf} for each page with the renames of all pages. @example withRenamedContentIds({ path: 'index.html', contentHtml: '<h2 id="qa-form">The form</h2><a href="#qa-form">up</a>' }, new Map([['index.html', new Map([['qa-form', 'page-qa-form']])]])) // => '<h2 id="page-qa-form">The form</h2><a href="#page-qa-form">up</a>' */
const withRenamedContentIds = (page, renamesByPage) => {
  const ownRenames = renamesByPage.get(page.path);
  /** Whether a link can lead to an id of a page of this Wiki: it has a fragment and is written relative to its page. */
  const isLinkToAnId = address => address.includes('#') && !ABSOLUTE_ADDRESS.test(address);
  /** A link's address with its fragment renamed, when the address names this page or another page of the Wiki and that page renamed the fragment's id. */
  const renamedLink = address => {
    if (!isLinkToAnId(address)) return address;
    const fragmentStart = address.indexOf('#'), beforeFragment = address.slice(0, fragmentStart);
    const renamed = renamesByPage.get(linkedPathOf(page.path, beforeFragment))?.get(writtenPart(address.slice(fragmentStart + 1)));
    return renamed === undefined ? address : `${beforeFragment}#${renamed}`;
  };
  /** An id, or a list of ids with its spaces kept, with each renamed id of this page under its new name. */
  const renamedIds = ids => ids.split(/([\t\n\f\r ]+)/).map(part => ownRenames.get(part) ?? part).join('');
  return withAttributeValues(page.contentHtml, (name, value) => name === 'href' ? renamedLink(value) : ID_ATTRIBUTES.has(name) ? renamedIds(value) : value);
};
/** One of Codebook's editor addresses at the start of an address, however its scheme and authority are capitalized. The published static page binds every one to VS Code, its durable fallback editor; the serving reader rebinds it to the editor that serves it. */
const CODEBOOK_EDITOR_ADDRESS = /^(?:vscode|cursor|devin|antigravity-ide):\/\/laststance\.codebook\//i;
/** The start every Codebook editor address has in the published static page. */
const STATIC_EDITOR_ADDRESS_START = 'vscode://laststance.codebook/';
/** An address as a browser reads it for the scheme decision: its references and raw NUL as the tokenizer reads them, spaces and control characters nowhere at its ends ({@link withoutAddressEdgeControls}), and tab, line feed and carriage return nowhere. Matches the reader's accepted-address reading in linear time. */
export const browserAddressText = value => withoutAddressEdgeControls(browserText(value)).replace(/[\t\n\r]/g, '');
/** Gives an address attribute the static page's VS Code fallback when a browser reads it as one of Codebook's editor addresses; every other address keeps its text. Called by {@link withStaticEditorAddresses}. @example staticEditorAddress('CURSOR://LastStance.Codebook/source?path=a.ts') // => 'vscode://laststance.codebook/source?path=a.ts' */
const staticEditorAddress = (written, unchanged) => {
  const read = browserAddressText(written), match = CODEBOOK_EDITOR_ADDRESS.exec(read);
  return match ? `${STATIC_EDITOR_ADDRESS_START}${read.slice(match[0].length)}` : unchanged;
};
/** Publishes every Codebook editor address of article markup under the static page's VS Code fallback, leaving relative, web and mail addresses and the text around tags alone. The written value is read once as a browser reads it before this rewrite; a changed value is printed escaped. Called by {@link drawnPageOf} before diagrams replace their slots. @example withStaticEditorAddresses('<a href="devin://laststance.codebook/source?path=a.ts">a</a>') // => '<a href="vscode://laststance.codebook/source?path=a.ts">a</a>' */
const withStaticEditorAddresses = contentHtml => withAttributeValues(contentHtml, (name, value, written) => ['href', 'src', 'cite'].includes(name) ? staticEditorAddress(written, value) : value);
/** Whether a text is a path below a folder, written with `/`. Called by {@link isPagePath} and {@link unusablePathClauseOf}. @example isPathBelow('../outside') // => false */
const isPathBelow = value => typeof value === 'string' && value !== '' && !isAbsolute(value) && value.split('/').every(part => part && part !== '.' && part !== '..');
/** Says what keeps a path of the repository out of a Wiki, as the extension's `repositoryPathSchema` does: `C#/Door.cs`, `what?.md` and `a:b.ts` are ordinary names, whose signs an address carries encoded; a backslash is a separator on Windows, and a control character would break the lines of an answer. Called for each indexed source, for the files an answer names as left out and for the earlier path of a figure. @returns The clause, or undefined for a path that can be read. @example unusablePathClauseOf('a\\b.ts') // => 'its name holds a backslash, which Codebook reads as a separator' */
function unusablePathClauseOf(path) {
  if (!isPathBelow(path)) return 'it is no path below the project, written with “/”';
  if (path.includes('\\')) return 'its name holds a backslash, which is a separator on Windows';
  const control = /[\x00-\x1f\x7f]/.exec(path);
  return control ? `its name holds the control character U+${control[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}` : undefined;
}

/** Whether a manifest's `includedSources` is a list that names each file once, by its path in plain form ({@link unusablePathClauseOf}), with a hash: `./a.ts` beside `a.ts` would have one file read as often as a cloned repository's manifest names it. Called by the publisher for a published Wiki; the reader refuses such a list too. @example isReadableIndex([{ path: './a.ts', sha256 }]) // => false */
export const isReadableIndex = includedSources => Array.isArray(includedSources) && includedSources.every(source => unusablePathClauseOf(source?.path) === undefined && /^[a-f0-9]{64}$/i.test(source.sha256)) &&
  new Set(includedSources.map(({ path }) => path)).size === includedSources.length;

/** Whether something else than the project stands at a root a chat wrote; a place that cannot be looked at counts as something else. Called by {@link isSameProjectRoot}. @example isAnotherFolder('/work/gone', '/work/app') // => false */
const isAnotherFolder = (writtenRoot, projectRoot) => {
  try {
    const written = statSync(writtenRoot, { bigint: true, throwIfNoEntry: false });
    if (!written) return false;
    const project = statSync(projectRoot, { bigint: true });
    return written.dev !== project.dev || written.ino !== project.ino;
  } catch { return true; }
};
/** Whether a project root that a chat wrote names the project: macOS keeps a folder's name as it was made, often with an accent as a character of its own, and a chat writes it in one. Linux can hold both names side by side, so a folder that stands at the written root decides. The extension compares the same way. Called by {@link inlineLinkProblemsOf} and by the publisher for the manifest. @example isSameProjectRoot('/work/caf\u00e9', '/work/cafe\u0301') // => true */
export const isSameProjectRoot = (writtenRoot, projectRoot) => writtenRoot === projectRoot || (typeof writtenRoot === 'string' && writtenRoot.normalize('NFC') === projectRoot.normalize('NFC') && !isAnotherFolder(writtenRoot, projectRoot));
/** An ISO 8601 date, or a date and time with `Z` or a ±hh:mm offset, with the hour, minute and second in range and a period or a comma before fractional seconds (GNU `date --iso-8601=ns` writes a comma); the reader header's "Indexed" date is its first ten characters. Groups 1–3 are the written year, month and day. */
const GENERATED_AT = /^(\d{4})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:[.,]\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/;
/**
 * Tells whether a manifest's `generated.at` is one of the accepted ISO 8601 forms ({@link GENERATED_AT}) and its written year, month and day name a real calendar day.
 * Called by {@link requireGeneratedTime}. `Date.parse` cannot judge the day: V8 rolls an impossible one over (`2026-02-30` becomes March 2) instead of refusing it, and the header would show the written text. The day is built with `setUTCFullYear`, because `Date.UTC` reads a year below 100 as 19xx.
 * @param at - The `generated.at` value as the agent wrote it, of any type.
 * @returns `true` for a date the header can show as written.
 * @example isGeneratedTime('2028-02-29T05:00:00Z') // => true
 * @example isGeneratedTime('2026-02-29') // => false (2026 is no leap year)
 */
function isGeneratedTime(at) {
  const match = typeof at === 'string' ? GENERATED_AT.exec(at) : null;
  if (!match) return false;
  const [year, month, day] = match.slice(1, 4).map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
/** Key names an agent may give the generation time instead of `at`; a refusal names one of them, so no other text of the record reaches the agent's output. */
const GENERATED_AT_ALIASES = ['generatedAt', 'generated_at', 'generatedTime', 'time', 'timestamp', 'date', 'createdAt', 'created_at', 'updatedAt', 'updated_at', 'indexedAt', 'indexed_at'];
/**
 * Says what the manifest's `generated` record holds instead of a usable time, for the refusal of {@link requireGeneratedTime}, without repeating any text of it: a wrong value may hold something private an agent wrote by mistake, and the refusal reaches the agent's tool output.
 * @param generated - The manifest's `generated` value, of any type.
 * @returns A clause: no record; the kind of a wrong `at` (a text with its length, a number, a list …); the alias the time stands under ({@link GENERATED_AT_ALIASES}); or how many keys the record holds.
 * @example generatedRecordClause({ generatedAt: 'x' }) // => 'its generated record names the time generatedAt instead of at'
 * @example generatedRecordClause({ at: 'yesterday' }) // => 'its generated.at is a text of 9 characters that is no such date'
 */
function generatedRecordClause(generated) {
  if (!generated || typeof generated !== 'object' || Array.isArray(generated)) return 'it has no generated record';
  if (Object.hasOwn(generated, 'at')) return `its generated.at is ${valueKindOf(generated.at)}`;
  const alias = GENERATED_AT_ALIASES.find(name => Object.hasOwn(generated, name));
  if (alias) return `its generated record names the time ${alias} instead of at`;
  const count = Object.keys(generated).length;
  return `its generated record holds ${count === 1 ? '1 key' : `${count} keys`} and no at`;
}
/**
 * Names the kind of a wrong `generated.at` value without its content. Called by {@link generatedRecordClause}.
 * @param value - The value as parsed from the manifest.
 * @returns For example `a text of 9 characters that is no such date`, `a number`, `null`.
 * @example valueKindOf(20261122) // => 'a number'
 */
function valueKindOf(value) {
  if (typeof value === 'string') return `a text of ${value.length === 1 ? '1 character' : `${value.length} characters`} that is no such date`;
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  return typeof value === 'object' ? 'an object' : `a ${typeof value}`;
}
/**
 * Refuses a manifest whose `generated.at` is missing or is no real ISO 8601 date ({@link isGeneratedTime}), because every page's header shows that date as "Indexed": a manifest that named the time under another key published each page as "Indexed Unknown".
 * Called by {@link renderWikiPages} after {@link requireWikiForm}, so `--render-only` and publication both refuse before any page is written.
 * @param manifest - The agent-authored `codebook-wiki.json`.
 * @throws A sentence that names the key the publisher reads, an example value, and what the record holds instead ({@link generatedRecordClause}).
 * @example requireGeneratedTime({ generated: { revision: 'abc', at: '2026-11-22T05:00:00Z' } }) // => undefined
 * @example requireGeneratedTime({ generated: { generatedAt: '2026-11-22T05:00:00Z' } }) // throws, naming generatedAt
 */
function requireGeneratedTime(manifest) {
  if (isGeneratedTime(manifest.generated?.at)) return;
  throw new Error(`The Wiki manifest needs generated.at, the date and time of this generation in ISO 8601 (for example 2026-11-22T05:00:00Z), which every page's header shows as its Indexed date; ${generatedRecordClause(manifest.generated)}.`);
}

/** Reads the manifest of the Wiki that stands in the output folder. Called by {@link renderWikiPages}. @returns The manifest as parsed, unchecked, or undefined where no readable one stands. @example await publishedManifestIn('/repo/.codebook/wiki') // => { schemaVersion: 1, pages: […], … } */
const publishedManifestIn = outputDirectory => readFile(join(outputDirectory, 'codebook-wiki.json'), 'utf8').then(JSON.parse).catch(() => undefined);
/**
 * Refuses an update whose `generated.at` is not later than the published Wiki's: `prepareWikiStage` copies the published manifest into the candidate, so a candidate whose agent kept that time would publish its new pages under the previous Indexed date.
 * Called by {@link renderWikiPages} after {@link requireGeneratedTime}, so `--render-only` and publication refuse before any page is written. A published manifest that is missing, unreadable or holds no valid time (a first generation, or a Wiki an older skill wrote with another key) asks nothing, and so does a candidate whose manifest equals the published one (an unchanged republish).
 * @param manifest - The candidate's `codebook-wiki.json`, whose `generated.at` {@link requireGeneratedTime} has accepted.
 * @param publishedManifest - What {@link publishedManifestIn} answered.
 * @throws A sentence naming the published Wiki's time, which a valid ISO date makes safe to show.
 * @example requireLaterThanPublished({ generated: { at: '2026-11-22T05:00:00Z' } }, published) // => undefined when the published Wiki was generated earlier
 */
function requireLaterThanPublished(manifest, publishedManifest) {
  const published = publishedManifest?.generated?.at;
  // An unchanged republish (the prepared copy published again as it is) shows the time its pages were generated, which is still true.
  if (!isGeneratedTime(published) || JSON.stringify(publishedManifest) === JSON.stringify(manifest)) return;
  // A comma before fractional seconds is ISO 8601 but no form Date.parse reads.
  const timeOf = at => Date.parse(at.replace(',', '.'));
  if (timeOf(manifest.generated.at) > timeOf(published)) return;
  throw new Error(`The Wiki manifest's generated.at must be the date and time of this generation, later than the published Wiki's ${published}; write the current time there.`);
}
/** The elements an article must not hold; authored SVG is refused with a sentence of its own. Read by {@link UNWANTED_TAG} and {@link UNWANTED_NAMES}. */
const UNWANTED_ELEMENTS = ['html', 'head', 'body', 'main', 'article', 'form', 'script', 'style', 'iframe', 'object', 'embed', 'base', 'meta', 'link', 'title', 'h1', 'textarea', 'xmp', 'noembed', 'noframes', 'plaintext', 'noscript', 'template', 'select', 'frame', 'frameset'];
/** Those of them whose content a browser reads as text, so that a `<` in it begins no tag. Read by {@link readMarkupOf}. */
const TEXT_ELEMENTS = ['script', 'style', 'title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext', 'noscript'];
/** What goes when such an element is taken out: its tags ({@link UNWANTED_NAMES}), and of these also all they hold ({@link HELD_NAMES}). Read by {@link readMarkupOf}. */
const UNWANTED_NAMES = new Set([...UNWANTED_ELEMENTS, 'svg']), HELD_NAMES = new Set([...TEXT_ELEMENTS, 'template', 'select', 'object', 'frameset', 'svg']);
/** A tag of one of them, matched whole by name, also a closing one. Read by {@link elementNamesIn}. */
const UNWANTED_TAG = new RegExp(`</?(${UNWANTED_ELEMENTS.join('|')})(?![\\w-])`, 'gi');
/** Whether a value is text with something in it. Called by the checks of a page ({@link frameProblemOf}, {@link outlineProblemOf}). @example isFilledText(' ') // => false */
const isFilledText = value => typeof value === 'string' && value.trim() !== '';
/** Lists the different elements an article must not hold that a page's content names, in the order it names them. Called by {@link readMarkupOf}. @example elementNamesIn('<h1>A</h1><FORM>') // => ['h1', 'form'] */
const elementNamesIn = contentHtml => [...new Set([...contentHtml.matchAll(UNWANTED_TAG)].map(([, name]) => name.toLowerCase()))];
/** Names the elements that make a page's content a document, a form, a script or a drawing of its own. Called by {@link readMarkupOf}. @param names - Those {@link elementNamesIn} found. @example elementProblemsOf({ path: 'index.html', contentHtml: '<h2>A</h2>' }, []) // => [] */
function elementProblemsOf({ path, contentHtml }, names) {
  // Catch accidental old-page reuse; authored article HTML is not an untrusted-HTML sanitization API.
  // The content is read as raw text on purpose, here and for authored SVG: a comment or an attribute value that only shows one of these tags is refused too (escaped text, `&lt;form&gt;`, is not). Read so, the check can only refuse too much; one that skipped comments would miss an element wherever it took a place for a comment that a browser does not.
  // A name is matched whole: a custom element whose name starts with one of them and a hyphen (`<link-card>`) is another element.
  // With them are refused the elements whose content a browser reads as text (`textarea`, `xmp`, `noembed`, `noframes`, `plaintext`, and `noscript` on a page that runs a script, as the reader's does), keeps out of the document (`template`), parses by rules of its own (`select`) or drops (`frame`, `frameset`): an article needs none of them, the publisher would read tags and ids in their content that a browser does not, and one that is never closed takes the reader's own form, rail and script with it.
  // The refusal names every different one, so the agent can search a long page for it, also inside a comment or an attribute value.
  return [
    names.length > 0 && `Wiki page ${path} must contain article sections, not a document, form or script: it holds ${firstPlacesOf(names.map(name => `<${name}>`))}.`,
    /<\/?svg(?![\w-])/i.test(contentHtml) && `Wiki page ${path} must use diagram records and figure slots instead of authored SVG.`,
  ].filter(Boolean);
}
/** Says where a browser would read a page's content otherwise than the publisher. Called by {@link readMarkupOf}. @returns The sentence, or undefined for content that both read alike. @example unreadProblemOf({ path: 'index.html', contentHtml: '<p>a < b</p>' }) // => undefined */
function unreadProblemOf({ path, contentHtml }) {
  // A page is published only when every `<` of its content begins something the publisher reads exactly as a browser does; otherwise the two would not agree on the page's tags and ids, and markup that never ends would take the reader's own controls with it. The reading is linear in the content's size, so it runs before any check that reads tags by a pattern.
  const unread = unreadMarkupOf(contentHtml);
  // A browser reads everything after a comment that never ends as comment: the rest of the article and, after it, the reader's question form, rail and script. Every comment read exactly ends, so the first place not read exactly is such a comment when it starts one.
  if (unread?.startsWith('<!--')) return `Wiki page ${path} has a comment that never ends; close it with -->.`;
  return unread === undefined ? undefined : `Wiki page ${path} has markup the publisher cannot read exactly as a browser does; write a < of the text as &lt;, close every tag and every quotation mark, quote an attribute value, name an attribute once and write an id as plain text, with & as &amp;; it starts: ${unread}`;
}
/** The form of an id that the list “On this page” leads to. Read by {@link outlineProblemOf}. */
const HEADING_ID = /^[A-Za-z][\w-]*$/;
/** Says what is wrong with one entry of an outline: it needs a label and the id of an element the article really has, and no other entry has that id. The author of a draft wrote no outline, only headings, so the sentences speak of these. Called by {@link outlineProblemsOf}. @param page.contentIds - The ids of the page's elements. @param page.idsBefore - Those of the entries before it. @returns The sentence, or undefined. */
function outlineProblemOf(entry, { path, contentIds, idsBefore }) {
  if (typeof entry?.id !== 'string' || !isFilledText(entry.label)) return `Wiki page ${path} has an outline entry without an id or a label.`;
  const named = `Wiki page ${path}: the id “${excerptOf(entry.id)}”`;
  if (!HEADING_ID.test(entry.id)) return `${named} of a heading has the wrong form; an id begins with a Latin letter and holds only Latin letters, digits, “_” and “-”.`;
  if (idsBefore.has(entry.id)) return `${named} is that of two headings; give each heading an id of its own.`;
  return contentIds.has(entry.id) ? undefined : `${named} stands in the outline, but no element of the page carries it.`;
}
/** Lists what is wrong with the outline of a page, each once. Called by {@link checkedPageOf}. @example outlineProblemsOf({ path: 'index.html', contentHtml: '<h2 id="flow">Flow</h2>', outline: [{ id: 'flow', label: 'Flow' }] }) // => [] */
function outlineProblemsOf({ path, contentHtml, outline }) {
  // An outline entry names an anchor of its page: an id an element of the content really carries, not one a code example or a comment only shows.
  const contentIds = contentIdsOf(contentHtml), idsBefore = new Set(), problems = new Set();
  for (const entry of outline) {
    problems.add(outlineProblemOf(entry, { path, contentIds, idsBefore }));
    idsBefore.add(entry?.id);
  }
  return [...problems].filter(problem => problem !== undefined);
}
/** Whether a path names a page inside the Wiki folder: the author chooses it, so it holds no sign that an address reads as its own. Called by {@link frameProblemOf}. @example isPagePath('parts/cache.html') // => true */
const isPagePath = path => isPathBelow(path) && !/[\\\x00-\x1f?#:]/.test(path) && path.endsWith('.html');
/** Says what a page lacks without which nothing else of it can be looked at. Called by {@link framedPagesOf}. @param page - The page as its author wrote it. @param pathsBefore - The paths of the pages before it. @returns The sentence, or undefined. @example frameProblemOf({ path: 'index.html', title: 'A', section: 'B', contentHtml: '<p>C</p>' }, new Set()) // => undefined */
function frameProblemOf(page, pathsBefore) {
  if (!isPagePath(page?.path) || pathsBefore.has(page.path)) return 'Wiki page paths must be distinct relative HTML paths.';
  return [page.title, page.section, page.contentHtml].every(isFilledText) ? undefined : `Wiki page ${page.path} needs title, section and contentHtml.`;
}
/** Splits the pages into those that can be looked at and the paths of the others, which are refused; a link or a parent that names one of these is not called wrong. Called by {@link renderWikiPages}. @param refusals - Takes what is wrong ({@link createRefusals}). @throws When the overview is missing, unless a refused page can be it. @example framedPagesOf([{ path: 'a.htm' }], refusals) // => { framed: [], refusedPaths: Set { 'a.htm' } } */
function framedPagesOf(pages, refusals) {
  const framed = [], refusedPaths = new Set(), pathsBefore = new Set();
  for (const page of pages) {
    const problem = frameProblemOf(page, pathsBefore);
    if (problem === undefined) framed.push(page);
    else { refusals.add(problem, page?.path); refusedPaths.add(page?.path); }
    pathsBefore.add(page?.path);
  }
  if (!refusedPaths.size && !pathsBefore.has('index.html')) throw new Error('The Wiki needs an index.html overview.');
  return { framed, refusedPaths };
}
/** Says what is wrong with the `parent` of a page: it is missing, lies in another section or leads back to the page. Called by {@link checkedPageOf}. @param wiki - `framed` and `refusedPaths` of {@link framedPagesOf}. @returns The sentence, or undefined. */
function parentProblemOf(page, { framed, refusedPaths }) {
  const visited = new Set([page.path]);
  for (let parent = page.parent; parent !== undefined && !refusedPaths.has(parent);) {
    const ancestor = framed.find(candidate => candidate.path === parent);
    if (!ancestor) return `Wiki page ${page.path} stands below “${excerptOf(String(parent))}”, which is no page of this Wiki. Write the path of a page into parent, or take parent out.`;
    if (visited.has(parent)) return `Wiki page ${page.path} stands below itself: following parent leads back to ${parent}. Take parent out of the first of these pages.`;
    if (ancestor.section !== page.section) return `Wiki page ${page.path} of the section “${excerptOf(page.section)}” stands below ${parent} of “${excerptOf(ancestor.section)}”. Give both the same section, or take parent out.`;
    visited.add(parent); parent = ancestor.parent;
  }
  return undefined;
}
/**
 * Reads the markup of a page, as far as the publisher and a browser read it alike.
 * Called by {@link checkedPageOf}.
 * @param page - The page as its author wrote it.
 * @returns
 * - `problems`: a sentence for each thing that is wrong with it
 * - `contentHtml`: the content for the checks that follow, without the elements that are refused anyway
 * - `isRead`: whether its tags are read as a browser reads them; else nothing is known of its links and ids, and no pattern may look for them, which would take very long over tags that never end
 * - `isDrawable`: whether figures can be drawn into it
 * @example readMarkupOf({ path: 'index.html', contentHtml: '<main><p>a</p></main>' }).contentHtml // => '<p>a</p>'
 */
function readMarkupOf({ path, contentHtml: written }) {
  const names = elementNamesIn(written), elements = elementProblemsOf({ path, contentHtml: written }, names), unread = unreadProblemOf({ path, contentHtml: written });
  // A `<` in the text of a script is no mistake beside the script.
  if (unread !== undefined) return { problems: names.some(name => TEXT_ELEMENTS.includes(name)) ? elements : [...elements, unread], contentHtml: written, isRead: false, isDrawable: false };
  const contentHtml = elements.length ? withoutElements(written, UNWANTED_NAMES, HELD_NAMES) : written;
  // The content is one balanced piece of the page: what it opens it closes, so nothing of it reaches the reader's own form, rail and layout around it.
  // The content runs no script of its own, on the reader's origin or opened from disk: no event attribute, and no address of a scheme a browser runs (`javascript:`) or that leads elsewhere than a page, the web, mail or the editor.
  const unbalanced = unbalancedClauseOf(contentHtml), clauses = [...(unbalanced === undefined ? [] : [unbalanced]), ...scriptingClausesOf(contentHtml)];
  return { problems: [...elements, ...clauses.map(clause => `Wiki page ${path} ${clause}`)], contentHtml, isRead: true, isDrawable: unbalanced === undefined };
}
/**
 * Looks at one page by itself, before anything of it is drawn, and lists everything that is wrong.
 *
 * Why all of it: a page with six mistakes needed six refusals, each after another try of the chat.
 * Called by {@link renderWikiPages} for each page that has its frame.
 *
 * @param written - The page as its author wrote it.
 * @param wiki - `framed` and `refusedPaths` of {@link framedPagesOf}.
 * @returns `problems`, a sentence for each; `page`, the page for the checks that follow, with empty lists where it has none; and `isRead` and `isDrawable` of {@link readMarkupOf}.
 * @example checkedPageOf({ path: 'index.html', contentHtml: '<h1>A</h1>', sources: [{ path: 'a.ts', line: 1 }], outline: [] }, { framed: [], refusedPaths: new Set() }).problems.length // => 1
 */
function checkedPageOf(written, wiki) {
  const { problems, contentHtml, ...reading } = readMarkupOf(written), listOf = value => Array.isArray(value) ? value : [];
  const page = { ...written, contentHtml, sources: listOf(written.sources), outline: listOf(written.outline) };
  if (!page.sources.length || !Array.isArray(written.outline)) problems.push(`Wiki page ${page.path} needs source references and an outline.`);
  if (reading.isRead) problems.push(...outlineProblemsOf(page));
  const parent = parentProblemOf(page, wiki);
  return { ...reading, page, problems: parent === undefined ? problems : [...problems, parent] };
}
/** How many refusals one answer tells ({@link createRefusals}); a chat repairs these first. */
const MAX_NAMED_REFUSALS = 40;
/**
 * Gathers what is wrong with the pages of a Wiki, so that one answer tells a chat everything it has to correct.
 * Called by {@link renderWikiPages}, whose checks go on after a refusal.
 * @returns
 * - `add(refusal, pagePath)`: notes a sentence or an error, with the page it is about; the same one of a page counts once, because several checks meet one wrong source
 * - `from(pagePath, step)`: answers what a step answers, or undefined after noting why it refused
 * - `throwAll()`: refuses the Wiki when something is noted: a single refusal as it is, several as a list
 * @example
 * ```js
 * const refusals = createRefusals()
 * refusals.add('a.html needs a title.', 'a.html')
 * refusals.throwAll() // throws 'a.html needs a title.'
 * ```
 */
function createRefusals() {
  const refusals = new Map();
  const add = (refusal, pagePath) => {
    const error = refusal instanceof Error ? refusal : new Error(refusal), { message } = error;
    const sentence = typeof pagePath !== 'string' || message.includes(pagePath) ? message : `${pagePath}: ${message}`;
    if (!refusals.has(sentence)) refusals.set(sentence, error);
  };
  const from = async (pagePath, step) => {
    try { return await step(); }
    catch (error) { add(error, pagePath); return undefined; }
  };
  const throwAll = () => {
    const [[sentence, error] = [], ...others] = refusals;
    if (error === undefined) return;
    if (!others.length) throw sentence === error.message ? error : new Error(sentence, { cause: error });
    // The lines of one refusal stand further in than the refusals.
    const named = [...refusals.keys()].slice(0, MAX_NAMED_REFUSALS).map(text => `- ${text.replaceAll('\n', '\n  ')}`), left = refusals.size - named.length;
    throw Object.assign(new Error(['The pages of the Wiki have these problems. Correct them all:', ...named, ...(left > 0 ? [`- and ${left} more`] : [])].join('\n')), { problems: [...refusals.keys()] });
  };
  return { add, from, throwAll };
}

/** Refuses a manifest of another reader version or without pages, before {@link renderWikiPages} looks at its pages. @example requireWikiForm({ readerVersion: 2, pages: [{ path: 'index.html' }] }) // returns */
function requireWikiForm(manifest) {
  if (manifest.readerVersion !== READER_VERSION) throw new Error('This Wiki stage needs readerVersion: 2 and semantic diagram records. Read the installed Codebook skill before publishing.');
  if (!Array.isArray(manifest.pages) || !manifest.pages.length || manifest.pages.length > MAX_PAGES) throw new Error('The Wiki needs 1–256 semantic pages.');
}

/** Names the shell's two inline scripts by their hashes, the one in the head that sets the theme before anything is drawn and the one at the end of the body, as a Content-Security-Policy names a script, for the policy every published page carries in its head: that policy lets the shell's own scripts run and no script a page's content may carry (an event attribute, a `javascript:` address), also when the page is opened from disk, where no reader sends a policy. Under the reader its header policy holds too, and the two agree: it names the same hashes and the page's own origin (`'self'`), where the reader's own script file is the one file served as script. The scripts hold no template field, so the template's scripts are the published ones; the template comes with LF line endings, as a browser reads the page, so each hash is the one a browser computes and one the reader knows (`WIKI_SHELL_SCRIPT_HASHES`) on every checkout. Called by {@link readShell} once. @throws When the shell holds another number of inline scripts, or one with a template field. @example shellScriptHashesOf('<script>first()</script><script>last()</script>') // => ["'sha256-…'", "'sha256-…'"] */
const shellScriptHashesOf = template => {
  const scripts = [...template.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, text]) => text);
  if (scripts.length !== 2 || scripts.some(script => script.includes('{{'))) throw new Error('The reader shell must hold two inline scripts without template fields.');
  return scripts.map(scriptHashOf);
};
/** Names an inline script by its hash, as a Content-Security-Policy does. Called by {@link shellScriptHashesOf} and, for the script of a page with figures, by {@link scriptFieldsOf}. @example scriptHashOf('run()') // => "'sha256-…'" */
const scriptHashOf = script => `'sha256-${createHash('sha256').update(script).digest('base64')}'`;

/** Answers a rendered page the Codebook reader can open, so that a page it would refuse for good is refused here and the agent splits it instead of publishing a page nobody can read; called by {@link renderWikiPages} for each page, before anything is written. The page is counted as it can stand on disk, where the reader looks at its size: its bytes as written (UTF-8) and one byte more for each line end that no CR precedes, as a checkout with CRLF line ends (Git's `core.autocrlf` on Windows) writes each such LF as CRLF, so a committed Wiki cloned there grows by that much. @throws When the page has more than {@link PAGE_FILE_LIMIT_BYTES} bytes so counted. @example requireReadablePage('index.html', '<!doctype html>…') // => '<!doctype html>…' */
function requireReadablePage(path, pageHtml) {
  const pageBytes = Buffer.byteLength(pageHtml, 'utf8') + (pageHtml.match(/(?<!\r)\n/g)?.length ?? 0);
  if (pageBytes > PAGE_FILE_LIMIT_BYTES) throw new Error(`Wiki page ${path} renders to ${pageBytes} bytes with CRLF line ends, as a Windows checkout may hold it, more than the ${PAGE_FILE_LIMIT_BYTES} bytes (2 MiB) the Codebook reader opens; split its article into smaller pages, each with its own sources and outline, and link them from the page.`);
  return pageHtml;
}

/** Extensions that are known to be code. A file of any other kind is source where the Wiki reads its kind ({@link sourceExtensionsOf}); the extension's freshness check has the same list (`WIKI_CODE_EXTENSIONS`), which a test compares. */
const CODE_FILE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '.astro', '.py', '.go', '.rs', '.java', '.kt', '.kts', '.rb', '.php', '.cs', '.swift', '.c', '.cc', '.cpp', '.h', '.hpp', '.scala', '.sh']);
/** Lists the extensions that make a file source of a Wiki: those of the files it reads, in whatever language they are, and those of known code. So the answers need no list of languages, and what the freshness check would call added when it is new (`wikiSourceExtensionsOf` of the extension) is what they name as left out. Called by {@link notCitedByFolder} with the cited paths and by {@link codeLeftOutOf} with the indexed ones. @param kinds - The extensions the index was made by (`indexedKinds` of the manifest), so that a document counts before a page cites one. @example sourceExtensionsOf(['lib/door.ex']).has('.ex') // => true */
const sourceExtensionsOf = (paths, kinds = []) => new Set([...CODE_FILE_EXTENSIONS, ...kinds, ...[...paths].map(path => extname(path).toLowerCase())]);
/** The first line of a script: a `#!` line, or the `# shellcheck shell=` line a sourced shell file carries in its place; the pattern never crosses a line end, so a second line decides nothing. Such a file without an extension (`scripts/build`) is code too. The same pattern as `isScriptFirstLine` of the extension, which a test compares. Read by {@link holdsReadableText}. */
const SCRIPT_FIRST_LINE = /^#!|^#[ \t]*shellcheck[ \t]+shell=/;
/** A comment line that says a tool wrote the file: `@generated` as its first word or after "This file is", the line Go's tools write, or the one of .NET. The same pattern as in `generatedMarkLineOf` of the extension, which a test compares. Read by {@link holdsReadableText}. */
const GENERATED_MARK = /^[ \t/*#;%<!"'{-]*(?:(?:this file (?:is|was) (?:\w+ )?)?@generated(?![\w/.-])|code generated .* do not edit\b|<auto-generated\b)/im;
/** How much of a file's head {@link holdsReadableText} searches for that mark, a licence before it included, and how many bytes hold as many characters. */
const GENERATED_MARK_CHARS = 4_096, HEAD_BYTES = 3 * GENERATED_MARK_CHARS;
/** How many bytes of a file {@link isText} looks at, the most a Wiki question reads of one (`WIKI_SOURCE_LIMIT_BYTES` of the extension), and how many it asks for at once. */
const QUESTION_SOURCE_LIMIT_BYTES = 1_048_576, READ_CHUNK_BYTES = 65_536;
/** The flags with which a file is opened to be read after a look at its path: read-only, never waiting (`O_NONBLOCK`: the open of a FIFO that no writer has open would wait for one for ever) and never through a link at the last name of the path (`O_NOFOLLOW`). Windows has neither flag and no FIFO in its file namespace, so only the read-only flag stays there. Read by {@link openProjectFile} and by `readRegularFile` of the publisher, which would wait with the publish lock held. */
export const READ_WITHOUT_WAITING = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
/** Whether a repository path is a script without an extension that a question can read ({@link holdsReadableText}), by its text at its real place in the project. Called by {@link markScripts} for indexed sources. @returns `false` for a path with an extension, and for a file that is missing, outside the project, unreadable or no text. @example await isScriptWithoutExtension('scripts/build', '/repo') // => true */
async function isScriptWithoutExtension(path, projectRoot) {
  const place = extname(path) === '' ? await realPlaceOf(path, projectRoot) : undefined;
  return place !== undefined && holdsReadableText(place, projectRoot, { asScript: true });
}
/** Whether the file at a real place of the project holds text that no tool generated ({@link isText}, {@link GENERATED_MARK}), through one open ({@link openProjectFile}); with `asScript` its first line must mark a script too ({@link SCRIPT_FIRST_LINE}), which is looked at before the rest is read. Called by {@link isScriptWithoutExtension} and {@link codeLeftOutOf}. @param place - The real place ({@link realPlaceOf}). @returns `false` also for a file that cannot be opened or read. @example await holdsReadableText('scripts/check', '/repo', { asScript: true }) // => true for `#!/bin/bash` */
async function holdsReadableText(place, projectRoot, { asScript }) {
  const file = await openProjectFile(place, projectRoot);
  if (file === undefined) return false;
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    const head = buffer.toString('utf8', 0, bytesRead).slice(0, GENERATED_MARK_CHARS);
    return (!asScript || SCRIPT_FIRST_LINE.test(head)) && !GENERATED_MARK.test(head) && await isText(file);
  } catch {
    // A failed read, or bytes that are no UTF-8.
    return false;
  } finally {
    await file.close();
  }
}
/** Whether an open file is text as a question reads it: UTF-8 without a NUL. Of a file larger than {@link QUESTION_SOURCE_LIMIT_BYTES} only that much is looked at, as the extension's freshness check does, and the last character of that part may be unfinished. Called by {@link holdsReadableText}. @throws A `TypeError` for bytes that are no UTF-8, and what a read throws. @example await isText(file) // => false for a file with a NUL */
async function isText(file) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (let length = 0; length < QUESTION_SOURCE_LIMIT_BYTES;) {
    // No byte behind the limit is looked at.
    const size = Math.min(READ_CHUNK_BYTES, QUESTION_SOURCE_LIMIT_BYTES - length);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(size), 0, size, length);
    // While bytes come, the decoder keeps an unfinished character for the next read; at the end of the file it refuses one.
    if (decoder.decode(buffer.subarray(0, bytesRead), { stream: bytesRead > 0 }).includes('\0')) return false;
    if (bytesRead === 0) return true;
    length += bytesRead;
  }
  return true;
}
/** Marks each indexed source that is a script without an extension as `isScript`, on a copy, so {@link sourcePathsOf} counts it; one the question box would never read ({@link isIndexablePath}: hidden, an installed package, named for secrets) stays unmarked. Called by {@link sourceIndexOf} after the credential check. @example await markScripts(indexedSources, '/repo') */
async function markScripts(indexedSources, projectRoot) {
  for (const [path, source] of indexedSources) {
    if (isIndexablePath(path) && await isScriptWithoutExtension(path, projectRoot)) indexedSources.set(path, { ...source, isScript: true });
  }
}
/** How many files that can hold credentials a refusal names ({@link requireNoCredentialSources}, {@link requireNoCredentialLinks}). */
const MAX_NAMED_CREDENTIAL_FILES = 40;
/** Base names of files that can hold credentials, which a Wiki never indexes ({@link isCredentialPath}), compared case-insensitively. It is a list of names, not a proof that another file holds no secret: an environment file (`.env`, a name that starts with `.env.`, `.env-` or `.env_`, such as `.env.test`, `.env.sample` or `.env-local`, a name that ends with `.env`, `.envrc` and `.dev.vars`), a private key, key store or variables file (`.pem`, `.key`, `.p12`, `.pfx`, `.jks`, `.keystore`, `.p8`, `.ppk`, `.tfvars`, the extension alone included), an SSH private key (`id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519` and their `_sk` forms, never the `.pub` half), and the `.npmrc`, `.netrc`, `.pgpass`, `.pypirc`, `.htpasswd`, `.git-credentials`, `credentials` and `credentials.json` files. */
const CREDENTIAL_FILE_NAME = /^(?:\.env(?:[._-].*)?|.+\.env|\.envrc|\.dev\.vars|.*\.(?:pem|key|p12|pfx|jks|keystore|p8|ppk|tfvars)|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|\.npmrc|\.netrc|\.pgpass|\.pypirc|\.htpasswd|\.git-credentials|credentials(?:\.json)?)$/i;
/** A folder name whose files a Wiki never indexes ({@link isCredentialPath}): an environment folder (`.env/`), compared case-insensitively. */
const CREDENTIAL_FOLDER_NAME = /^\.env$/i;
/** Whether a repository-relative path names a file that can hold credentials: its base name matches {@link CREDENTIAL_FILE_NAME} or one of its folders matches {@link CREDENTIAL_FOLDER_NAME}. Called by {@link requireNoCredentialSources} for each indexed path and the file it resolves to, and by {@link requireNoCredentialLinks} for the paths a page's text links to. @example isCredentialPath('config/.env/db.ts') // => true @example isCredentialPath('src/env.ts') // => false */
export const isCredentialPath = path => {
  const segments = path.split(/[\\/]/);
  return CREDENTIAL_FILE_NAME.test(segments.at(-1)) || segments.slice(0, -1).some(segment => CREDENTIAL_FOLDER_NAME.test(segment));
};
/** The refusal of a Wiki that indexes files that can hold credentials, by their names or the files they resolve to, naming them as given (sorted by the caller), up to {@link MAX_NAMED_CREDENTIAL_FILES}. Called by {@link requireNoCredentialSources}. @example credentialRefusal(['.env.test']) // => "The Wiki's source index holds 1 file that can hold credentials: .env.test. …" */
const credentialRefusal = paths => {
  const more = paths.length > MAX_NAMED_CREDENTIAL_FILES ? `, and ${paths.length - MAX_NAMED_CREDENTIAL_FILES} more` : '';
  return `The Wiki's source index holds ${paths.length} file${paths.length === 1 ? '' : 's'} that can hold credentials: ${paths.slice(0, MAX_NAMED_CREDENTIAL_FILES).join(', ')}${more}. Remove each from includedSources and list it under excludedPaths; a Wiki never indexes environment files, private keys or password files.`;
};
/** Origins of Codebook's four editor URI handlers (lowercased scheme and authority, no port or userinfo), used by {@link isCodebookAuthority}. */
const CODEBOOK_ORIGINS = new Set(['vscode://laststance.codebook', 'cursor://laststance.codebook', 'devin://laststance.codebook', 'antigravity-ide://laststance.codebook']);
/** Parses a browser-normalized address with the WHATWG URL parser so path dot-segments (`/./source`, `/../source`, `/%2e/source`) normalize identically to browser protocol dispatch; returns `undefined` for non-URLs. */
const parsedUrlOf = text => {
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
};
/** Whether a parsed URL targets Codebook's own URI handler without userinfo or port, using ASCII case folding so non-ASCII letters (such as U+212A) never match. */
const isCodebookAuthority = parsed => CODEBOOK_ORIGINS.has(`${parsed.protocol}//${wikiAsciiLowerCase(parsed.host)}`) && !parsed.username && !parsed.password;
/** Whether `slice` is a valid standalone UTF-8 percent-encoded sequence. */
const isValidPercentSequence = slice => {
  try {
    decodeURIComponent(slice);
    return true;
  } catch {
    return false;
  }
};
/** Length in characters (3, 6, 9, or 12) of a valid UTF-8 `%XX` sequence ending at `end` inside `run`, or `0` when none fits. */
const validPercentStepBefore = (run, end) => {
  for (let len = 3; len <= 12 && len <= end; len += 3)
    if (isValidPercentSequence(run.slice(end - len, end))) return len;
  return 0;
};
/** Start offset of the longest valid UTF-8 `%XX` suffix of `run`, matching VS Code/Cursor/Devin/Antigravity `URI.parse` `decodeURIComponentGraceful` in linear time. */
const validUtf8SuffixStart = run => {
  let pos = run.length;
  while (pos >= 3) {
    const step = validPercentStepBefore(run, pos);
    if (step === 0) break;
    pos -= step;
  }
  return pos;
};
/** Decodes one contiguous run of `%XX` escapes identically to VS Code/Cursor/Devin/Antigravity `URI.parse` (`decodeURIComponentGraceful`). */
const decodeSingleRun = run => {
  try {
    return decodeURIComponent(run);
  } catch {
    const start = validUtf8SuffixStart(run);
    return start === run.length ? run : run.slice(0, start) + decodeURIComponent(run.slice(start));
  }
};
/** Percent-decodes `%XX` runs the same way VS Code, Cursor, Devin Desktop and Antigravity's `URI.parse` (`R4 = /(%[0-9A-Za-z]{2})+/g`) decode `path` and `query` before delivering `incomingUri` to `handleUri`. */
const decodeEditorPercentRuns = text => text.replace(/(?:%[0-9A-Za-z]{2})+/g, decodeSingleRun);
/** Whether a parsed URL targets Codebook's own URI handler. */
const isCodebookLink = parsed => Boolean(parsed) && isCodebookAuthority(parsed);
/** Whether a parsed URL is a canonical Codebook `/source` link with a non-empty query. Called by {@link sourceQueryOf}. */
const isCodebookSourceUrl = parsed => Boolean(parsed.search) && isCodebookAuthority(parsed) && parsed.pathname === '/source';
/** Whether a parsed URL reaches Codebook's `/source` handler once the editor's `URI.parse` percent-decodes `pathname`. */
const isEditorSourceUrl = parsed => Boolean(parsed.search) && isCodebookAuthority(parsed) && (parsed.pathname === '/source' || decodeEditorPercentRuns(parsed.pathname) === '/source');
/** Every `path` parameter a Codebook `/source` query exposes either on single parse or after `URI.parse` decodes `query` before `handleUri` runs `URLSearchParams`. */
const queryPathsOf = rawQuery => [
  ...new Set([
    ...new URLSearchParams(rawQuery).getAll('path'),
    ...new URLSearchParams(decodeEditorPercentRuns(rawQuery)).getAll('path'),
  ]),
];
/** The query of a Codebook editor source address as a browser and then the editor's URI handler read it: `vscode://`, `cursor://`, `devin://` or `antigravity-ide://laststance.codebook` (scheme and authority without ASCII case) whose WHATWG-normalized route is `/source` exactly, and the query without its `#fragment`; `undefined` for any other address. Called by {@link inlineSourceLinksOf}. @example sourceQueryOf('VSCODE://laststance.codebook/source?path=a.ts#L1') // => 'path=a.ts' */
function sourceQueryOf(address) {
  const parsed = parsedUrlOf(browserAddressText(address));
  if (!parsed || !isCodebookSourceUrl(parsed)) return undefined;
  return parsed.search.slice(1);
}
/** Inspects one `href` on `pagePath` for unsupported HTML character references (which browsers decode differently from `browserText`) and collects all candidate `/source` `path` parameters. */
const collectCredentialHrefPaths = (pagePath, written, paths) => {
  const parsed = parsedUrlOf(browserAddressText(written));
  if (!isCodebookLink(parsed)) return;
  // Refuse non-ASCII named entities (&eacute;, &nbsp;, &copy) and C1 numeric references (&#128;) on Codebook links so HTML5 browser decoding cannot smuggle path traversal past URLSearchParams.
  if (hasUnreadBrowserReference(written))
    throw new Error(`Wiki page ${pagePath} has a Codebook link with an unsupported HTML character reference; write & as &amp; and encode non-ASCII characters as UTF-8 or percent-encoding.`);
  if (isEditorSourceUrl(parsed)) paths.push(...queryPathsOf(parsed.search.slice(1)));
};
/** Reads every candidate `path` from Codebook `/source` `href` attributes (including percent-encoded routes such as `/%73ource` and double-encoded or `%26`/`%3D`-smuggled query parameters that VS Code/Antigravity `URI.parse` + `URLSearchParams` decode); called by {@link requireNoCredentialLinks}. */
function credentialSourcePathsOf(page) {
  const paths = [];
  withAttributeValues(page.contentHtml, (name, value, written) => {
    if (name === 'href') collectCredentialHrefPaths(page.path, written, paths);
    return value;
  });
  return paths;
}
/** Reads the parameters (`root`, `path`, `line`, `sha256`) of every editor source address ({@link sourceQueryOf}) in an `href` attribute of authored HTML; a comment, escaped text and any other attribute name no link, and character references in the value are read as a browser reads them ({@link withAttributeValues}). Called by {@link inlineCitationsOf}, {@link isLinkList} and {@link searchablePageOf}. @example inlineSourceLinksOf('<a href="vscode://laststance.codebook/source?path=a.ts&amp;line=1">a</a>') // => [{ root: undefined, path: 'a.ts', line: '1', sha256: undefined }] */
function inlineSourceLinksOf(contentHtml) {
  const links = [];
  withAttributeValues(contentHtml, (name, value, written) => {
    const query = name === 'href' ? sourceQueryOf(written) : undefined;
    if (query !== undefined) {
      const parameters = new URLSearchParams(query);
      links.push({ root: parameters.get('root') ?? undefined, path: parameters.get('path') ?? undefined, line: parameters.get('line') ?? undefined, sha256: parameters.get('sha256') ?? undefined });
    }
    return value;
  });
  return links;
}
/** Reads the file and the line an editor source link names, for the way back from a published page to a draft. Called by the publisher. @param written - The link's address as the page holds it. @returns Undefined for another address, or one that names no whole line. @example sourceOfLink('vscode://laststance.codebook/source?root=%2Frepo&amp;path=a.ts&amp;line=3&amp;sha256=…') // => { path: 'a.ts', line: 3 } */
export function sourceOfLink(written) {
  const query = sourceQueryOf(written), parameters = new URLSearchParams(query ?? ''), path = parameters.get('path') ?? '', line = parameters.get('line') ?? '';
  return path !== '' && hasWholeLine({ line }) ? { path, line: Number(line) } : undefined;
}
/** Whether an inline link's `line` is a whole number from 1, written as digits, as the editor's URI handler needs it. Called by {@link inlineLinkProblemsOf}. @example hasWholeLine({ line: '12' }) // => true */
const hasWholeLine = link => /^[1-9]\d{0,15}$/.test(link.line ?? '');
/**
 * Says what keeps an inline source link from opening the line it cites: the editor opens a link only with the project's root, the file's hash and a whole line, and a line past the end shows another place than the article speaks of.
 * Called by {@link inlineCitationsOf} for each link.
 * @param link - The link's parameters ({@link inlineSourceLinksOf}).
 * @param source - The indexed source of its path, or undefined.
 * @param options.projectRoot - The project root the link must name.
 * @param options.lineCountOf - Answers a source's line count.
 * @returns A clause for each thing that is wrong; none for a link that opens its line.
 * @example await inlineLinkProblemsOf({ root: '/repo', path: 'a.ts', line: '9', sha256 }, { path: 'a.ts', sha256 }, { projectRoot: '/repo', lineCountOf: async () => 4 }) // => ['the file has 4 lines']
 */
async function inlineLinkProblemsOf(link, source, { projectRoot, lineCountOf }) {
  const problems = isSameProjectRoot(link.root, projectRoot) ? [] : [`its root is not this project, ${projectRoot}`];
  if (!source) return [...problems, 'the Wiki does not index this file'];
  if (link.sha256 !== source.sha256) problems.push('its sha256 is not that of the indexed file, so the line may have moved');
  if (!hasWholeLine(link)) return [...problems, 'its line is no whole number from 1'];
  const lineCount = await lineCountOf(source);
  return Number(link.line) > lineCount ? [...problems, `the file has ${lineCount} lines`] : problems;
}
/** Names the place a link cites, on one line: a path or a line may decode to a line end, which would read as a line of the refusal. Called by {@link inlineCitationsOf}. @example citedPlaceOf({ path: 'a.ts', line: '9' }) // => 'a.ts:9' */
const citedPlaceOf = ({ path = '(no path)', line = '(no line)' }) => `${path}:${line}`.replace(/[\x00-\x1f\x7f]/g, '\ufffd');
/** How many wrong links a refusal names ({@link refusalOf}). */
const MAX_NAMED_LINKS = 10;
/** Words the refusal of wrong links: what they are, then the first {@link MAX_NAMED_LINKS} of them and the number of the others. Called by {@link inlineCitationsOf} and {@link innerLinksProblemOf}. @example refusalOf('2 links …', ['a', 'b']) // => '2 links …\n- a\n- b' */
const refusalOf = (sentence, wrong) => [sentence, ...wrong.slice(0, MAX_NAMED_LINKS).map(link => `- ${link}`), ...(wrong.length > MAX_NAMED_LINKS ? [`- and ${wrong.length - MAX_NAMED_LINKS} more`] : [])].join('\n');
/** The addresses of an article that lead to a place inside the Wiki, as a browser reads them: its links and images without a scheme, each with whether it is shown as an image. One that {@link scriptingClausesOf} refuses is none: that is told once. Called by {@link innerLinksProblemOf}. @example innerAddressesOf('<a href="#flow">Flow</a><a href="https://example.org">Web</a>') // => [{ address: '#flow', isImage: false }] */
function innerAddressesOf(contentHtml) {
  const addresses = [];
  withAttributeValues(contentHtml, (name, value, written) => {
    const address = ['href', 'src'].includes(name) && addressFaultOf('a', name, written) === undefined ? browserAddressText(written) : undefined;
    if (address !== undefined && (address.startsWith('/') || !ABSOLUTE_ADDRESS.test(address))) addresses.push({ address, isImage: name === 'src' });
    return value;
  });
  return addresses;
}
/** Whether a fragment leads to a place of a page: an id of it, or its top, which every page has. What stands behind `:~:` only marks words. Called by {@link innerLinkProblemOf}. @example leadsToAPlace('flow', new Set(['flow'])) // => true */
const leadsToAPlace = (fragment, ids) => {
  const [name] = fragment.split(':~:');
  return name === '' || name.toLowerCase() === 'top' || ids.has(name) || ids.has(writtenPart(name));
};
/**
 * Says why an address of an article leads nowhere inside the Wiki.
 * Called by {@link innerLinksProblemOf} for each one.
 * @param pagePath - The page that holds it.
 * @param written - The address, and whether it is shown as an image ({@link innerAddressesOf}).
 * @param idsByPath - The ids of each page by its path, as {@link linkableIdsOf} answers them; an image has none, so its entry is undefined.
 * @returns The clause, or undefined for an address that leads to a page, a place of one or an image.
 * @example innerLinkProblemOf('index.html', { address: 'parts/gone.html', isImage: false }, new Map([['index.html', new Set()]])) // => 'the Wiki has no page or image parts/gone.html'
 */
function innerLinkProblemOf(pagePath, { address, isImage }, idsByPath) {
  if (address.startsWith('/')) return 'it begins at the root of the site, not at the page; write the way from the page';
  const [beforeFragment] = address.split('#', 1), path = linkedPathOf(pagePath, beforeFragment), ids = idsByPath.get(path);
  if (!idsByPath.has(path)) return `the Wiki has no page or image ${path}`;
  if (isImage && ids !== undefined) return `${path} is a page and no image; write a link to it`;
  const isPlace = ids === undefined || leadsToAPlace(address.slice(beforeFragment.length + 1), ids);
  return isPlace ? undefined : `${path === pagePath ? 'the page' : path} has no element with this id`;
}
/** Stands for the ids of a page that is refused before they can be read: a link to a place on it is not called wrong. Read by {@link innerLinksProblemOf}. */
const ANY_ID = { has: () => true };
/** The start of an id inside a drawn figure. Read by {@link linkableIdsOf}. */
const FIGURE_ID = /^codebook-(?:diagram|explainer)-/;
/** The ids a link can lead to on a page: those of its elements and those of the reader, and any id of a figure where the page's figures are refused. Called by {@link renderWikiPages} for {@link innerLinksProblemOf}. @param drawn - The page's `article` with its figures or, without them, its `renamedHtml`. @returns An object whose `has` tells of an id. @example linkableIdsOf({ article: '<h2 id="flow">Flow</h2>' }, new Set()).has('flow') // => true */
function linkableIdsOf({ article, renamedHtml }, readerIds) {
  const ids = new Set([...contentIdsOf(article ?? renamedHtml), ...readerIds]);
  return article === undefined ? { has: id => ids.has(id) || FIGURE_ID.test(id) } : ids;
}
/**
 * Names the links and images of articles that lead nowhere inside the Wiki, because its reader would press a link and stay where they are. Links to the web are not looked at.
 * Called by {@link renderWikiPages} once every page is drawn, so the ids of its figures count too.
 * @param articles - Each page's `path`, its `contentHtml` as written, with the ids it is published with, and the `ids` a link can lead to ({@link linkableIdsOf}).
 * @param places - `assets`, the images of the manifest, and `refusedPaths`, the pages that are refused before they are drawn.
 * @returns The refusal with the first {@link MAX_NAMED_LINKS} wrong links, each with its page, its address and what is wrong; undefined when every link leads somewhere.
 * @example innerLinksProblemOf([{ path: 'index.html', contentHtml: '<a href="#flow">Flow</a>', ids: new Set(['flow']) }], { assets: [], refusedPaths: new Set() }) // => undefined
 */
function innerLinksProblemOf(articles, { assets, refusedPaths }) {
  const idsByPath = new Map([...assets.map(path => [path, undefined]), ...articles.map(({ path, ids }) => [path, ids]), ...[...refusedPaths].map(path => [path, ANY_ID])]), wrong = new Set();
  for (const { path, contentHtml } of articles) {
    for (const written of innerAddressesOf(contentHtml)) {
      const problem = innerLinkProblemOf(path, written, idsByPath);
      if (problem !== undefined) wrong.add(`${path} → ${written.address.replace(/[\x00-\x1f\x7f]/g, '\ufffd')}: ${problem}`);
    }
  }
  return wrong.size ? refusalOf(`${wrong.size} ${wrong.size === 1 ? 'link or image of an article leads' : 'links or images of articles lead'} nowhere inside the Wiki. Correct the address, or remove the link and keep its words:`, [...wrong]) : undefined;
}
/**
 * Looks at every source link of the articles: a reader trusts a link beside a sentence as its proof, so one that does not open the line it cites ({@link inlineLinkProblemsOf}) is refused.
 * Called by {@link renderWikiPages} for the pages whose tags can be read.
 * @param pages - The pages with the content their author wrote.
 * @param indexedSources - The included sources by path.
 * @param options - What {@link inlineLinkProblemsOf} reads with, and `refusals`, which takes a source that changed.
 * @returns `paths`, the files the links cite, and `problem`, the refusal with the first {@link MAX_NAMED_LINKS} wrong links, each with its page, its path, its line and what is wrong; undefined when every link opens its line.
 * @example await inlineCitationsOf(pages, indexedSources, { projectRoot: '/repo', lineCountOf: async () => 10, refusals }) // => { paths: Set { 'a.ts' }, problem: undefined }
 */
async function inlineCitationsOf(pages, indexedSources, { refusals, ...options }) {
  const paths = new Set(), wrong = new Set();
  const links = pages.flatMap(page => inlineSourceLinksOf(page.contentHtml).map(link => ({ page, link })));
  for (const { page, link } of links) {
    const problems = await refusals.from(page.path, () => inlineLinkProblemsOf(link, indexedSources.get(link.path), options));
    if (problems?.length) wrong.add(`${page.path} → ${citedPlaceOf(link)}: ${problems.join('; ')}`);
    else paths.add(link.path);
  }
  return { paths, problem: wrong.size ? refusalOf(`${wrong.size} source ${wrong.size === 1 ? 'link of an article does' : 'links of articles do'} not open the cited line. Read the source again and correct:`, [...wrong]) : undefined };
}
/** Collects every source path a Wiki cites: page source lists, diagram node and edge sources, and the paths the caller has verified itself: those of the drawn figures and of the inline links. Called by {@link renderWikiPages} for {@link notCitedByFolder}. @example citedPathsOf(manifest, new Set(['b.ts'])) // => Set { 'src/a.ts', 'b.ts' } */
function citedPathsOf(manifest, otherPaths) {
  const references = manifest.pages.flatMap(page => [
    ...page.sources,
    ...(page.diagrams ?? []).flatMap(diagram => [...diagram.nodes, ...diagram.edges].flatMap(element => element.sources)),
  ]);
  return new Set([...references.map(reference => reference.path), ...otherPaths]);
}
/** Lists the included sources of the given extensions, and the scripts without one ({@link markScripts}). Called by {@link notCitedByFolder}. @example sourcePathsOf(new Map([['a.ts', {}], ['b.json', {}]]), new Set(['.ts'])) // => ['a.ts'] */
const sourcePathsOf = (indexedSources, extensions) => [...indexedSources].filter(([path, source]) => source.isScript || extname(path) !== '' && extensions.has(extname(path).toLowerCase())).map(([path]) => path);
/** The name an answer gives the root of the repository, for a file that lies in no folder. Read by {@link notCitedByFolder} and by the publisher's chapter tree. */
export const ROOT_FOLDER = '(root)';
/** The folders above a path, the nearest last. Called by {@link notCitedByFolder} and by the publisher, for a path of an earlier commit. @example foldersAbove('src/a/b.ts') // => ['src', 'src/a'] */
export const foldersAbove = path => path.split('/').slice(0, -1).map((_name, index, names) => names.slice(0, index + 1).join('/'));
/** How many folders {@link notCitedOf} and {@link untoldSentenceOf} name. */
const MAX_NAMED_FOLDERS = 20;
/**
 * Counts the indexed files that no page cites, of known code, of the kinds the pages cite and of those the index was made by ({@link sourceExtensionsOf}): each in the highest folder above it that holds no cited file, or in its own folder where every folder above it holds one.
 * Called by {@link renderWikiPages} once every citation has resolved, for {@link notCitedOf} and {@link untoldSentenceOf}.
 * @param indexedSources - The included sources by path, scripts marked ({@link markScripts}).
 * @param cited - Every path the Wiki cites ({@link citedPathsOf}).
 * @param kinds - `indexedKinds` of the manifest, which one of an earlier release has not.
 * @returns Each folder with its `count` and whether no page cites any file of it (`isUntold`), the largest first.
 * @example notCitedByFolder(new Map([['src/a.ts', {}], ['docs/b.md', {}]]), new Set(['src/a.ts']), ['.md']) // => [{ folder: 'docs', count: 1, isUntold: true }]
 */
function notCitedByFolder(indexedSources, cited, kinds) {
  const foldersWithCited = new Set([...cited].flatMap(foldersAbove)), counts = new Map();
  for (const path of sourcePathsOf(indexedSources, sourceExtensionsOf(cited, Array.isArray(kinds) ? kinds : []))) {
    if (cited.has(path)) continue;
    const above = foldersAbove(path), folder = above.find(name => !foldersWithCited.has(name)) ?? above.at(-1) ?? ROOT_FOLDER;
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return [...counts].map(([folder, count]) => ({ folder, count, isUntold: folder !== ROOT_FOLDER && !foldersWithCited.has(folder) })).sort((first, second) => second.count - first.count || first.folder.localeCompare(second.folder));
}
/**
 * Says which indexed files no page cites, so the agent and the learner see what the Wiki does not explain. It refuses nothing: whether that matters is theirs to judge.
 * Called by {@link renderWikiPages}.
 * @param folders - What {@link notCitedByFolder} counted.
 * @returns `count`, the number of such files, and `folders`, up to {@link MAX_NAMED_FOLDERS} of the folders with their numbers, the largest first; undefined when every such file is cited.
 * @example notCitedOf([{ folder: 'src/gen', count: 2, isUntold: true }]) // => { count: 2, folders: [{ folder: 'src/gen', count: 2 }] }
 */
function notCitedOf(folders) {
  return folders.length ? { count: folders.reduce((sum, { count }) => sum + count, 0), folders: folders.slice(0, MAX_NAMED_FOLDERS).map(({ folder, count }) => ({ folder, count })) } : undefined;
}
/**
 * Tells a reader, in the page's Index details, which folders with indexed files no page cites, so that they know what the Wiki leaves out and do not take its silence for an absence.
 * Called by {@link renderWikiPages}.
 * @param folders - What {@link notCitedByFolder} counted.
 * @returns The sentence as HTML with up to {@link MAX_NAMED_FOLDERS} folders, the largest first; an empty text when every folder is cited.
 * @example untoldSentenceOf([{ folder: 'src/gen', count: 1, isUntold: true }]) // => '<p>No page cites a file of this folder: <code>src/gen</code> (1 file).</p>'
 */
function untoldSentenceOf(folders) {
  const untold = folders.filter(({ isUntold }) => isUntold), others = untold.length - MAX_NAMED_FOLDERS;
  const named = untold.slice(0, MAX_NAMED_FOLDERS).map(({ folder, count }) => `<code>${escapeHtml(folder)}</code> (${count} ${count === 1 ? 'file' : 'files'})`);
  return untold.length ? `<p>No page cites a file of ${untold.length === 1 ? 'this folder' : 'these folders'}: ${named.join(', ')}${others > 0 ? ` and ${others} more` : ''}.</p>` : '';
}
/** The tags of inline elements, which a reader sees joined to the text beside them: `<code>OrderCache</code>.` reads `OrderCache.`. A tag ends at the first `>` outside its quoted attribute values. */
const INLINE_TAG = /<\/?(?:a|abbr|b|bdi|bdo|cite|code|data|dfn|em|i|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
/** Reads a page's article as plain text: comments removed, inline tags ({@link INLINE_TAG}) removed with nothing in their place and other tags replaced by a space (a tag ends at the first `>` outside its quoted attribute values, as {@link unreadProblemOf} guarantees every quotation mark is closed), the common entities and numeric character references decoded (each to one character), whitespace runs collapsed. Called by {@link articleSentencesOf}, {@link sectionsOf} and {@link isLinkList}. @example articleTextOf('<p>a &amp; <code>b</code>.</p>') // => 'a & b.' */
export const articleTextOf = contentHtml => contentHtml.replace(/<!--[\s\S]*?-->/g, ' ').replace(INLINE_TAG, '').replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, ' ').replace(/&#(x[0-9a-f]+|\d+);/gi, (match, code) => { const point = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code); return point <= 0x10ffff ? String.fromCodePoint(point) : match; }).replaceAll('&nbsp;', '\u00a0').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&').replace(/\s+/g, ' ').trim();
/** Matches the characters that carry about twice the content of a Latin one: Han ideographs, Hiragana, Katakana (halfwidth U+FF66–U+FF9F excluded), Hangul, the content-carrying Japanese marks of the Common script (U+30FC, U+30FB, U+3001, U+3002) and the fullwidth forms U+FF01–U+FF60. */
const DOUBLE_WEIGHT_CHARACTER = /(?![\uFF66-\uFF9F])[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u30FC\u30FB\u3001\u3002\uFF01-\uFF60]/u;
/** Matches the invisible format characters (Unicode category Cf, such as the zero-width space U+200B), which a reader never sees. Called by {@link characterWeightOf}. */
const FORMAT_CHARACTER = /\p{Cf}/u;
/** The weight of one character in English-equivalent characters: 0 for a format character ({@link FORMAT_CHARACTER}), 2 for a CJK or fullwidth one ({@link DOUBLE_WEIGHT_CHARACTER}), 1 for any other. Called by {@link textWeightOf}. @example characterWeightOf('日') // => 2 */
const characterWeightOf = character => (FORMAT_CHARACTER.test(character) ? 0 : DOUBLE_WEIGHT_CHARACTER.test(character) ? 2 : 1);
/** Measures text in English-equivalent characters, each code point by {@link characterWeightOf}: CJK and fullwidth characters count 2, invisible format characters 0, any other 1. Called by {@link isLinkList}, so a link in one script weighs the same as text in another. @example textWeightOf('ab日本') // => 6 */
const textWeightOf = text => [...text].reduce((sum, character) => sum + characterWeightOf(character), 0);
/** A private-use character standing for the end of a block element while a page is read as sentences; no article text holds it. */
const BLOCK_END_MARK = '';
/** The end tags (and the line break) that end a sentence as a reader sees the page: a paragraph, list item or list, heading, table cell, row or table, definition, caption, summary, preformatted block, quotation, or a division or section. */
const BLOCK_END = /<\/(?:p|li|ul|ol|dl|h[1-6]|td|th|tr|table|dt|dd|caption|figcaption|summary|details|pre|blockquote|div|section|article|aside|header|footer|nav|figure)\s*>|<br\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
/** Where a sentence ends in plain text: at the end of a block, after sentence punctuation before a space, or after `。`. */
const SENTENCE_END = new RegExp(`\\s*${BLOCK_END_MARK}\\s*|(?<=[.!?])\\s+|(?<=。)`);
/** Splits a page's article into the sentences a reader sees: a block end ({@link BLOCK_END}) or sentence punctuation (`.`, `!`, `?` before a space, or `。`) ends a sentence; comments, tags and character references are read as {@link articleTextOf} reads them. Called by {@link searchableHeadingsOf}. @example articleSentencesOf('<p>One. Two</p><li>Three</li>') // => ['One.', 'Two', 'Three'] */
const articleSentencesOf = contentHtml => articleTextOf(contentHtml.replace(/<!--[\s\S]*?-->/g, ' ').replace(BLOCK_END, ` ${BLOCK_END_MARK} `)).split(SENTENCE_END).map(sentence => sentence.trim()).filter(Boolean);
/** A link with its text. Read by {@link isLinkList}. */
const LINK_WITH_TEXT = /<a(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/a\s*>/gi;
/** The sections of an article: each heading's text, level and id, and the HTML from it to the next heading. Called by {@link searchableHeadingsOf}. @example sectionsOf('<h2 id="a">One</h2><p>Text</p>') // => [{ heading: 'One', level: 2, id: 'a', body: '<p>Text</p>' }] */
const sectionsOf = contentHtml => {
  const html = contentHtml.replace(/<!--[\s\S]*?-->/g, ' '), starts = [...html.matchAll(COMMENT_OR_HEADING)].filter(([, level]) => level !== undefined);
  return starts.map((start, index) => ({ heading: articleTextOf(start[3]), level: Number(start[1]), id: [...contentIdsOf(start[0])][0], body: html.slice(start.index + start[0].length, starts[index + 1]?.index) }));
};
/** Whether a section only leads elsewhere: links to pages or the web make up at least half of its text and it holds no figure. Its heading names a list, as “Related chapters” does in any language, and not something the page tells. A link into the source stands on the words it proves, so it counts as text. Called by {@link searchableHeadingsOf}. @example isLinkList('<p>See also <a href="b.html">How the cache forgets</a>.</p>') // => true */
const isLinkList = body => {
  const leading = [...body.matchAll(LINK_WITH_TEXT)].filter(([link]) => !inlineSourceLinksOf(link).length);
  const linked = leading.reduce((sum, [, text]) => sum + textWeightOf(articleTextOf(text)), 0);
  return linked > 0 && linked * 2 >= textWeightOf(articleTextOf(body)) && !/<figure[\s>]/i.test(body);
};
/**
 * Answers whether one `excludedPaths` entry covers a path, as the extension's `matchesWikiExclusion` does (a test compares both): an entry equal to the path, a folder entry (with or without a trailing `/`) that holds it, or a glob ({@link stepsOfExclusion}) that matches the path or a folder above it. The skill gives `excludedPaths` no fixed syntax, so all three are accepted.
 * Called by {@link isExcludedPath}.
 * @param path - The repository path.
 * @param entry - One `excludedPaths` entry.
 * @example isExcludedEntry('background/sw.js', 'background/') // => true
 * @example isExcludedEntry('background/sw.js', 'background/**') // => true
 * @example isExcludedEntry('background/sw.js', '*.js') // => false
 */
function isExcludedEntry(path, entry) {
  // An entry longer than any path covers none, and a glob of an unknown form covers nothing: the publisher refuses both ({@link unreadExclusionProblemOf}).
  if (entry.length > MAX_EXCLUSION_CHARS) return false;
  const place = path.normalize('NFC'), written = entry.normalize('NFC');
  // An entry may begin with `./` or `/`, have spaces around it or, from Windows, backslashes; a folder's own name may begin with a space, so the entry counts as written too.
  return [written, written.trim().replaceAll('\\', '/').replace(/^(?:\.?\/)+/, '')].some(spelling => {
    const folder = spelling.replace(/\/+$/, '');
    if (folder === '') return false;
    if (place === folder || place.startsWith(`${folder}/`)) return true;
    const steps = stepsOfExclusion(folder) ?? [];
    // A glob covers the path that it matches and every path below that one.
    return steps.length > 0 && endsOf(steps, [0], place).some(end => end === place.length || place[end] === '/');
  });
}
/** What makes an entry of `excludedPaths` a glob. Read by {@link stepsOfExclusion}. */
const GLOB_SIGN = /[*?[{]|[+@!]\(/;
/** The forms of a shell's globs that no entry may have: `+(a|b)` and its like, a range of numbers or letters in braces, and a named set of characters. Read by {@link stepsOfExclusion}. */
const UNREAD_GLOB = /[?*+@!]\(|\{(?:-?\d+|[a-z])\.\.(?:-?\d+|[a-z])(?:\.\.-?\d+)?\}|\[\[:/i;
/** The longest entry of `excludedPaths` that is read, in characters: no path that a Wiki reads is this long. The extension's `WIKI_EXCLUSION_LIMIT_CHARS`. Read by {@link stepsOfExclusion}. */
const MAX_EXCLUSION_CHARS = 1000;
/** The most characters that all entries of `excludedPaths` have together, so that a long list keeps no reader waiting either. The extension's `WIKI_EXCLUSIONS_LIMIT_CHARS`. Read by {@link unreadExclusionProblemOf}. */
const MAX_EXCLUSIONS_CHARS = 50_000;
/** The parts of a glob: each that stands for more than itself, each sign of braces, and the text between them. Read by {@link globStepsOf}. */
const GLOB_PART = /\*\*\/|\*\*|\*|\?|\[([!^]?)([^\]]+)\]|[^*?[{},]+|[^]/y;
/** The step of a glob over one character, as {@link globStepsOf} uses it: from the places in the path where it may begin to those where it may end, each list in order. A place is judged once however many ways lead there, so the time of a glob is its length times the path's, whatever a cloned repository writes: as a regular expression one took minutes for one path. @example takeOne(sign => sign === 'a')([0], 'abc') // => [1] */
const takeOne = isTaken => (starts, path) => starts.filter(at => at < path.length && isTaken(path[at])).map(at => at + 1);
/** The step over a text that stands for itself ({@link takeOne}). @example takeText('ab')([0, 1], 'abc') // => [2] */
const takeText = text => (starts, path) => starts.filter(at => path.startsWith(text, at)).map(at => at + text.length);
/** The step over any number of characters, none included ({@link takeOne}). @example takeMany(sign => sign !== '/')([0], 'ab/c') // => [0, 1, 2] */
const takeMany = isTaken => (starts, path) => {
  const ends = [];
  for (const start of starts) {
    // The run from an earlier place came by here already.
    if (start <= ends.at(-1)) continue;
    ends.push(start);
    for (let at = start; at < path.length && isTaken(path[at]); at++) ends.push(at + 1);
  }
  return ends;
};
/** The step over one of several sequences of steps ({@link takeOne}). */
const takeChoice = choices => (starts, path) => [...new Set(choices.flatMap(steps => endsOf(steps, starts, path)))].sort((one, other) => one - other);
/** The places where a sequence of steps may end. Called by {@link isExcludedEntry} and {@link takeChoice}. */
const endsOf = (steps, starts, path) => steps.reduce((ends, step) => ends.length ? step(ends, path) : ends, starts);
/** Whether a character is in a set of a glob, as `a-z_` lists it. Called by {@link globStepsOf}. @example isInSet('a-z', 'q') // => true */
const isInSet = (members, sign) => {
  for (let at = 0; at < members.length; at++) {
    // A hyphen at either end of the set stands for itself.
    const isRange = members[at + 1] === '-' && at + 2 < members.length, first = members[at], last = isRange ? members[at += 2] : first;
    if (first <= sign && sign <= last) return true;
  }
  return false;
};
const isInName = sign => sign !== '/', isAny = () => true;
/** The step of each part of a glob that stands for more than itself. Read by {@link globStepsOf}. */
const GLOB_STEPS = { '**': takeMany(isAny), '*': takeMany(isInName), '?': takeOne(isInName), '**/': takeChoice([[], [takeMany(isAny), takeText('/')]]) };
/** Reads a glob: `**` crosses folders (`**` with its slash also stands for no folder), `*` stays within one name, `?` is one character of a name, `{a,b}` is a choice, and `[a-z]` or `[!a-z]` a set; every other character stands for itself. The extension reads it the same way (`src/utils/wikiGlob.ts`). Called by {@link stepsOfExclusion}. @returns The steps; undefined for braces that do not pair. @example globStepsOf('a{b') // => undefined */
function globStepsOf(glob) {
  // One list of choices for each open brace, the glob's own first; each choice is a list of steps.
  const open = [[[]]];
  for (GLOB_PART.lastIndex = 0; GLOB_PART.lastIndex < glob.length;) takePart(open, GLOB_PART.exec(glob));
  return open.length === 1 ? open[0][0] : undefined;
}
/** Adds a part of a glob to its steps. Called by {@link globStepsOf} for each. @param open - The open braces with their choices, which this changes. */
function takePart(open, [part, ...set]) {
  const isInBraces = open.length > 1, choices = open.at(-1), steps = choices.at(-1);
  if (part === '{') open.push([[]]);
  else if (isInBraces && part === ',') choices.push([]);
  else if (isInBraces && part === '}') {
    open.pop();
    // Braces around a single choice stand for themselves, as in a shell.
    open.at(-1).at(-1).push(...(choices.length > 1 ? [takeChoice(choices)] : [takeText('{'), ...steps, takeText('}')]));
  }
  else steps.push(stepOf(part, ...set));
}
/** The step of a part of a glob that is no sign of its braces. Called by {@link takePart}. */
const stepOf = (part, negation, members) => members === undefined ? GLOB_STEPS[part] ?? takeText(part) : takeOne(sign => isInName(sign) && isInSet(members, sign) === (negation === ''));
/** Reads an entry of `excludedPaths`. Called by {@link isExcludedEntry} and {@link unreadExclusionProblemOf}. @returns The steps of a glob, none for a path, and undefined for an entry that cannot be read: a glob of another form ({@link UNREAD_GLOB}, {@link globStepsOf}) and one of more than {@link MAX_EXCLUSION_CHARS} characters. @example stepsOfExclusion('+(a|aa)b') // => undefined */
function stepsOfExclusion(entry) {
  if (entry.length > MAX_EXCLUSION_CHARS) return undefined;
  if (!GLOB_SIGN.test(entry)) return [];
  return UNREAD_GLOB.test(entry) ? undefined : globStepsOf(entry);
}
/** Says that an entry of `excludedPaths` cannot be read ({@link stepsOfExclusion}), or that there are too many ({@link MAX_EXCLUSIONS_CHARS}), so that the chat writes them in another form: the reader would not say then what the Wiki leaves out. Called by {@link requireReadableExclusions}. @returns The sentence, for the first such entry, or undefined. @example unreadExclusionProblemOf(['dist', '+(a|b)/*.ts']) // => 'excludedPaths has “+(a|b)/*.ts”, which Codebook does not read. …' */
export function unreadExclusionProblemOf(excludedPaths) {
  const entries = Array.isArray(excludedPaths) ? excludedPaths.filter(entry => typeof entry === 'string') : [], unread = entries.find(entry => stepsOfExclusion(entry) === undefined);
  if (unread === undefined && entries.reduce((sum, entry) => sum + entry.length, 0) > MAX_EXCLUSIONS_CHARS) return `excludedPaths holds more than ${MAX_EXCLUSIONS_CHARS} characters. Name folders or patterns in place of single files.`;
  return unread === undefined ? undefined : `excludedPaths has “${excerptOf(unread)}”, which Codebook does not read. Write a file, a folder, or a pattern with *, **, ?, {a,b} and [a-z], each of at most ${MAX_EXCLUSION_CHARS} characters.`;
}
/** Refuses a manifest whose `excludedPaths` holds an entry that cannot be read ({@link unreadExclusionProblemOf}). Called by {@link renderWikiPages} before any source is looked at. */
function requireReadableExclusions({ excludedPaths }) {
  const problem = unreadExclusionProblemOf(excludedPaths);
  if (problem !== undefined) throw new Error(problem);
}
/** Answers whether the Wiki manifest's `excludedPaths` covers a path ({@link isExcludedEntry}); a missing or malformed list covers nothing. Called by {@link codeLeftOutOf} and {@link closedEarlierPath}. @example isExcludedPath('dist/sw.js', ['dist']) // => true */
export const isExcludedPath = (path, excludedPaths) => Array.isArray(excludedPaths) && excludedPaths.some(entry => typeof entry === 'string' && isExcludedEntry(path, entry));
/** A path segment that names secrets, as the extension's source rules read it. Read by {@link isIndexablePath}. */
const SECRET_NAME = /(?:^|[-_.])(?:credentials?|secrets?|private[-_]?key)(?:[-_.]|$)/i;
/** The code whose names only {@link SECRET_NAME} judges, as the extension does for the languages it also explains live: `src/appSecrets.ts` is read. Read by {@link isIndexablePath}. */
const RUNTIME_CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.rs', '.vue', '.svelte', '.astro']);
/** The words that name a secret when a name ends with them, as `SECRET_NOUNS` of the extension. Read by {@link endsWithSecretNoun}. */
const SECRET_NOUNS = new Set(['secret', 'secrets', 'credential', 'credentials']);
/** Whether the last word of a name part names a secret; digits, signs and the Finder's `copy` after it do not count. Called by {@link isNamedForSecrets}. @example endsWithSecretNoun('awsCredentials2') // => true */
const endsWithSecretNoun = part => {
  const words = part.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(word => word && word !== 'copy');
  const last = words.at(-1);
  return SECRET_NOUNS.has(last) || last === 'privatekey' || (last === 'key' && words.at(-2) === 'private');
};
/** Whether a file or one of its folders is named for the secrets it holds, by the rules of the extension's `isNamedForSecrets`, which a test compares: `AppSecrets.swift`, `Secrets (1).swift`, `env.prod.sh`, `envrc`, `id_ed25519_sk.sh`; `SecretsManager.swift` only handles them. Called by {@link isIndexablePath}. @example isNamedForSecrets('App/AppSecrets.swift') // => true */
const isNamedForSecrets = path => {
  const segments = path.split('/'), name = segments.at(-1);
  return /(?:^|\.)env(?:\.[^/]*)?\.(?:sh|bash)$/i.test(name) || /^(?:envrc(?:\.|$)|id_(?:rsa|dsa|ecdsa|ed25519)(?:[._-]|$))/i.test(name) || segments.some(segment => segment.split('.').some(endsWithSecretNoun));
};
/** The names package managers give the list of versions they write, compared in lower case. The same pattern as `LOCKFILE_NAME` of the extension, which a test compares. Read by {@link isIndexablePath}. */
const LOCKFILE_NAME = /(?:\.lock|\.lockfile|[.-]lock\.(?:json|ya?ml|hcl)|^npm-shrinkwrap\.json|^go\.(?:work\.)?sum|^package\.resolved)$/;
/** Whether a repository path can be source a Wiki would index, whatever its folder is called: Git decides what belongs to the repository. Hidden files, packages below `node_modules`, lock files, paths the index refuses ({@link unusablePathClauseOf}) and names that can hold secrets ({@link isNamedForSecrets}) are none. The extension has the same rules (`wikiSourceKindOf`), which a test compares. Called by {@link codeLeftOutOf} and {@link markScripts}. @example isIndexablePath('app/build/Bar.swift') // => true */
const isIndexablePath = path => {
  const segments = path.split('/');
  return unusablePathClauseOf(path) === undefined && !LOCKFILE_NAME.test(segments.at(-1).toLowerCase()) && !segments.some(segment => segment.startsWith('.') || SECRET_NAME.test(segment)) && !segments.slice(0, -1).some(segment => segment.toLowerCase() === 'node_modules') && !isCredentialPath(path) && (RUNTIME_CODE_EXTENSIONS.has(extname(path).toLowerCase()) || !isNamedForSecrets(path));
};
/** Whether a file lies in the `vendor` folder beside a `composer.json`, where Composer installs packages; any other `vendor` folder is the project's own. Called by {@link codeLeftOutOf}. @example await isComposerPackage('vendor/acme/Door.php', '/repo') // => true beside /repo/composer.json */
async function isComposerPackage(path, projectRoot) {
  const segments = path.split('/');
  for (const [index, segment] of segments.slice(0, -1).entries())
    if (segment === 'vendor' && await stat(join(projectRoot, ...segments.slice(0, index), 'composer.json')).then(found => found.isFile(), () => false)) return true;
  return false;
}
/**
 * Lists the repository's source files that a Wiki neither indexes nor excludes, of known code and of the kinds it indexes ({@link sourceExtensionsOf}), so its author sees a subsystem the index forgot.
 * Why: every other rule judges the indexed sources alone, so a Wiki that left out a whole folder, or the one script the repository is about, passed them all.
 * Called by the publisher for its answer to a preview and to a publish; it refuses nothing, because a Wiki published before this list existed may lack such files on purpose.
 * @param manifest - The Wiki manifest, for `includedSources` and `excludedPaths`.
 * @param repositoryPaths - The repository's files as Git lists them, relative to the project: tracked and new ones. A path may stand there more than once (a merge conflict) and may be no file (a submodule, a file deleted or left out of the checkout, a link out of the project).
 * @param projectRoot - The repository root.
 * @returns The paths of existing files that people wrote ({@link holdsReadableText}, {@link isComposerPackage}), each once, in the order given.
 * @example await codeLeftOutOf(manifest, ['app/Bar.swift', 'LICENSE'], '/repo') // => ['app/Bar.swift']
 */
export async function codeLeftOutOf(manifest, repositoryPaths, projectRoot, kinds = []) {
  const indexed = new Set(manifest.includedSources.map(source => source.path)), leftOut = [];
  const extensions = sourceExtensionsOf(indexed, kinds);
  /** Whether a path may be such a file; one without an extension is told by its first line below. */
  const mayBeSource = path => (extname(path) === '' || extensions.has(extname(path).toLowerCase())) && isIndexablePath(path) && !isExcludedPath(path, manifest.excludedPaths);
  for (const path of new Set(repositoryPaths)) {
    if (indexed.has(path) || !mayBeSource(path)) continue;
    // A link lends its own name to no file that is closed at its real place.
    const place = await realPlaceOf(path, projectRoot);
    if (place === undefined || !mayBeSource(place) || await isComposerPackage(place, projectRoot)) continue;
    if (await holdsReadableText(place, projectRoot, { asScript: extname(place) === '' })) leftOut.push(path);
  }
  return leftOut;
}
/** Gives the real place of a repository path, relative to the project with `/` separators; `undefined` for a missing entry and a link that leaves the project. Called by {@link isScriptWithoutExtension}, {@link codeLeftOutOf} and {@link isOpenedAt}. @example await realPlaceOf('tools/env', '/repo') // => '.envrc' for a link to it */
export async function realPlaceOf(path, projectRoot) {
  const file = await realpath(join(projectRoot, path)).catch(() => undefined);
  if (file === undefined) return undefined;
  const withinRoot = relative(projectRoot, file);
  return withinRoot === '..' || withinRoot.startsWith(`..${sep}`) || isAbsolute(withinRoot) ? undefined : withinRoot.split(sep).join('/');
}
/** Opens the file at a real place of the project once, without waiting on a FIFO and without following a link put there since ({@link READ_WITHOUT_WAITING}), and keeps it open only when it is still that place's regular file ({@link isOpenedAt}). Why: the working tree may change between the look at a path and its open, and the open would then read outside the project or wait. Called by {@link holdsReadableText}, which closes it. @param place - The real place ({@link realPlaceOf}). @returns The open file, or undefined. @example await openProjectFile('scripts/deploy', '/repo') // => <FileHandle> */
async function openProjectFile(place, projectRoot) {
  const file = await open(join(projectRoot, place), READ_WITHOUT_WAITING).catch(() => undefined);
  if (file === undefined || await isOpenedAt(file, place, projectRoot).catch(() => false)) return file;
  await file.close();
  return undefined;
}
/** Whether an open file is a regular file and the one a real place still names, by its device and file id: a folder on the way that became a link leads the place elsewhere. Called by {@link openProjectFile}. @example await isOpenedAt(file, 'scripts/deploy', '/repo') // => true while nothing replaced it */
async function isOpenedAt(file, place, projectRoot) {
  const opened = await file.stat({ bigint: true });
  if (!opened.isFile() || await realPlaceOf(place, projectRoot) !== place) return false;
  const named = await stat(join(projectRoot, place), { bigint: true });
  return opened.dev === named.dev && opened.ino === named.ino;
}
/**
 * Refuses a Wiki whose source index holds a file that can hold credentials ({@link CREDENTIAL_FILE_NAME}), by its own name or by the file it resolves to, so a published Wiki never indexes, hashes or cites one and its answers never read one.
 * Why: an agent that excludes `.env` may still index a tracked `.env.e2e` or `.env.test`; an indexed link such as `config/runtime.json` pointing at `.env.test` reaches the Wiki's answers even when no page cites it.
 * Called by {@link sourceIndexOf} once the index is read and before any source is read, so a refusal comes before anything is written.
 * @param includedSources - The manifest's source index, already checked for valid relative paths.
 * @param projectRoot - The repository root those paths are relative to.
 * @throws When an included source's path, or the path it resolves to ({@link resolvedPathOf}), is credential-shaped ({@link isCredentialPath}); the message names the files, sorted, up to {@link MAX_NAMED_CREDENTIAL_FILES}.
 * @example await requireNoCredentialSources([{ path: 'src/env.ts' }], '/repo') // => undefined (a code file named env is no environment file)
 * @example await requireNoCredentialSources([{ path: '.env.test' }], '/repo') // throws "The Wiki's source index holds 1 file that can hold credentials: .env.test. …"
 */
async function requireNoCredentialSources(includedSources, projectRoot) {
  const root = await realpath(projectRoot), credentialPaths = [];
  for (const { path } of includedSources) {
    if (isCredentialPath(path)) {
      credentialPaths.push(path);
      continue;
    }
    // A link (config/runtime.json pointing at .env.test) is refused by the file it resolves to, cited or not; a missing file holds nothing.
    const target = await resolvedPathOf(root, path);
    if (target !== undefined && isCredentialPath(target)) credentialPaths.push(`${path} (it resolves to ${target})`);
  }
  if (credentialPaths.length) throw new Error(credentialRefusal(credentialPaths.sort()));
}
/** The errors of `realpath` that mean a path reaches no file this user can open: missing, under a file, a link loop, too long, or behind a folder the user may not enter. The editor and the Wiki's answers resolve the path the same way and fail the same way, so such a path exposes nothing. */
const UNREACHABLE_PATH_ERRORS = new Set(['ENOENT', 'ENOTDIR', 'ELOOP', 'ENAMETOOLONG', 'EACCES', 'EPERM']);
/** The path, relative to the repository root and with `/` separators, of the file a repository path resolves to through any link, as the editor's source handler opens it (`realpath` of the joined path); undefined for a path that reaches no file ({@link UNREACHABLE_PATH_ERRORS}). Called by {@link requireNoCredentialSources} and {@link credentialLinkTargetOf}. @param root - The repository root, already resolved. @example await resolvedPathOf('/repo', 'config/runtime.json') // => '.env.test' @example await resolvedPathOf('/repo', 'docs/removed.md') // => undefined */
async function resolvedPathOf(root, path) {
  const file = await realpath(join(root, path)).catch(error => {
    if (UNREACHABLE_PATH_ERRORS.has(error.code)) return undefined;
    throw error;
  });
  return file === undefined ? undefined : relative(root, file).split(sep).join('/');
}
/**
 * The credential-shaped path ({@link isCredentialPath}) an editor link's path reaches: the path as written, or the file the editor's source handler would open for it ({@link resolvedPathOf}), which folds `.` and `..` and follows links.
 * Called by {@link requireNoCredentialLinks} for each inline link of a page.
 * @param root - The repository root, already resolved.
 * @param path - The link's `path` parameter, as the page wrote it.
 * @returns
 * - the path itself, when its own name is credential-shaped (even when no such file exists);
 * - the file it opens, when that one is (`.env.test/x/..` or a link `config/runtime.json` reaches `.env.test`);
 * - undefined, when neither names a file that can hold credentials, or the path holds a NUL byte, which the editor refuses to open.
 * @example await credentialLinkTargetOf('/repo', '.env.test') // => '.env.test'
 * @example await credentialLinkTargetOf('/repo', '.env.test/x/..') // => '.env.test'
 * @example await credentialLinkTargetOf('/repo', 'src/a.ts') // => undefined
 */
async function credentialLinkTargetOf(root, path) {
  if (isCredentialPath(path)) return path;
  // The editor's handler refuses a path holding a NUL byte before resolving it, so such a link opens nothing; resolving it here would throw.
  if (path.includes('\0')) return undefined;
  const target = await resolvedPathOf(root, path);
  return target !== undefined && isCredentialPath(target) ? target : undefined;
}
/** How the refusal of {@link requireNoCredentialLinks} names one refused link: the page and the path it wrote, and the file it opens when the page spelled it otherwise, so the agent sees why the link is refused. @example credentialLinkLabel({ page: 'index.html', path: 'config/runtime.json' }, '.env.test') // => 'index.html → config/runtime.json (it resolves to .env.test)' */
const credentialLinkLabel = (link, target) => target === link.path ? `${link.page} → ${link.path}` : `${link.page} → ${link.path} (it resolves to ${target})`;
/**
 * Refuses a page whose text links to a file that can hold credentials, indexed or not, by the link's own name or the file it opens in the editor ({@link credentialLinkTargetOf}), so an update that moves such a file to `excludedPaths` cannot keep an old inline citation of it, with its path and hash, and no spelling or link opens one in the editor.
 * Called by {@link sourceIndexOf} after {@link requireNoCredentialSources} and before any source is read.
 * @param manifest - The manifest's pages.
 * @param projectRoot - The repository root the links are opened in.
 * @throws When an editor source link in a page's text ({@link credentialSourcePathsOf}) reaches a credential-shaped path or holds an unsupported HTML character reference; the message names each page and path, and the file it reaches when that differs, up to {@link MAX_NAMED_CREDENTIAL_FILES}.
 * @example await requireNoCredentialLinks({ pages: [{ path: 'index.html', contentHtml: '<a href="vscode://laststance.codebook/source?path=.env.test&amp;line=1">x</a>' }] }, '/repo') // throws "A page links to 1 file that can hold credentials: index.html → .env.test. …"
 */
async function requireNoCredentialLinks(manifest, projectRoot) {
  const root = await realpath(projectRoot);
  const pageLinks = manifest.pages.flatMap(page => credentialSourcePathsOf(page).map(path => ({ page: page.path, path })));
  const targets = await Promise.all(pageLinks.map(link => credentialLinkTargetOf(root, link.path)));
  const links = pageLinks.flatMap((link, index) => targets[index] === undefined ? [] : [credentialLinkLabel(link, targets[index])]);
  if (!links.length) return;
  const more = links.length > MAX_NAMED_CREDENTIAL_FILES ? `, and ${links.length - MAX_NAMED_CREDENTIAL_FILES} more` : '';
  throw new Error(`A page links to ${links.length} file${links.length === 1 ? '' : 's'} that can hold credentials: ${links.slice(0, MAX_NAMED_CREDENTIAL_FILES).join(', ')}${more}. Remove each link; a Wiki never cites environment files, private keys or password files.`);
}
/** Refuses an entry of the source index that names no readable path, no whole hash or a path it holds already. Called by {@link sourceIndexOf} for each entry. @throws Naming the path and what is wrong with it. @example requireSourceEntry({ path: 'C#/Door.cs', sha256 }, new Map()) // returns */
function requireSourceEntry(source, indexedSources) {
  const clause = unusablePathClauseOf(source?.path);
  // Written as JSON, a line end in a name does not break the refusal's line.
  const named = `includedSources entry ${JSON.stringify(source?.path ?? null)}`;
  if (clause !== undefined) throw new Error(`The Wiki cannot index its ${named}: ${clause}. Leave it out of includedSources.`);
  if (!/^[a-f0-9]{64}$/.test(source.sha256)) throw new Error(`The Wiki's ${named} needs sha256, the SHA-256 of the whole file as 64 lower-case hexadecimal digits.`);
  if (indexedSources.has(source.path)) throw new Error(`The Wiki's ${named} stands there twice.`);
}
/** Whether a citation's `line` is a whole number from 1 and its optional `label` is text. Called by {@link citedSourceOf}. @example isCitableReference({ path: 'a.ts', line: 3 }) // => true */
const isCitableReference = reference => Number.isSafeInteger(reference.line) && reference.line >= 1 && (reference.label === undefined || typeof reference.label === 'string');
/** The indexed source a page or diagram citation names, refusing an unindexed path, a line below 1 or a label that is not text. Called by {@link createSourceReader} for each citation. @throws 'Wiki references an unindexed source or invalid line.' @example citedSourceOf({ path: 'src/a.ts', line: 1 }, indexedSources) // => { path: 'src/a.ts', sha256 } */
function citedSourceOf(reference, indexedSources) {
  const source = reference && indexedSources.get(reference.path);
  if (!source || !isCitableReference(reference)) throw new Error('Wiki references an unindexed source or invalid line.');
  return source;
}
/** Refuses a citation whose last line is not a whole number from its first line to the file's last. Called by {@link createSourceReader} for each citation. @throws Naming the file and the cited line. @example requireLineRange(source, { line: 2 }, 2, ['a', 'b']) // returns */
function requireLineRange(source, reference, endLine, lines) {
  const isInRange = Number.isSafeInteger(endLine) && endLine >= reference.line && endLine <= lines.length;
  if (!isInRange) throw new Error(`Wiki source line is out of range: ${source.path}:${reference.line}.`);
}
/** Whether a diagram citation's quote is the text of its cited lines, line ends and surrounding space aside. Called by {@link requireExactQuote}. @example quotesCitedLines({ line: 1, quote: 'a' }, 1, ['a']) // => true */
const quotesCitedLines = (reference, endLine, lines) => lines.slice(reference.line - 1, endLine).join('\n').trim() === reference.quote.replace(/\r\n/g, '\n').trim();
/** Refuses a diagram citation that quotes more than {@link MAX_SOURCE_QUOTE_LINES} lines, no text or other text than its lines: a matching file hash cannot rescue a quote attached to the wrong line range. Called by {@link createSourceReader} for each citation. @throws Naming the file and the line range. @example requireExactQuote(source, { line: 1, quote: 'a' }, 1, ['a']) // returns */
function requireExactQuote(source, reference, endLine, lines) {
  const hasQuote = typeof reference.quote === 'string' && Boolean(reference.quote.trim());
  if (endLine - reference.line >= MAX_SOURCE_QUOTE_LINES || !hasQuote || !quotesCitedLines(reference, endLine, lines)) throw new Error(`Diagram source quote does not match ${source.path}:${reference.line}-${endLine}. Cite at most ${MAX_SOURCE_QUOTE_LINES} exact lines.`);
}
/** The shown location of a citation: the file and its line, or its line range for a quote of several lines. Called by {@link createSourceReader} for each citation. @example citedLocationOf({ path: 'a.ts' }, { line: 2 }, 4) // => 'a.ts:2–4' */
const citedLocationOf = (source, reference, endLine) => `${source.path}:${reference.line}${endLine === reference.line ? '' : `–${endLine}`}`;
/** Where the extension keeps the reading of a source for figures (`src/wikiFigureSource.ts`), with the search that hides possible secrets before a Wiki question reads a source: the same compiled file, beside this skill in a checkout that was built and in every installed VSIX, and in the skill's own folder of a VSIX, because VS Code hands a chat a copy of that folder alone. So a figure hides all that an answer hides, and no second copy of the search can fall behind. The setup of every editor refuses an installation without it. */
const FIGURE_SOURCE_FILES = ['../../dist/wikiFigureSource.js', './wiki-figure-source.cjs'];
/**
 * Loads the extension's reading of a source for figures.
 * Called by {@link createExplainerReader} for a page with figures, whose refusal it is when the file cannot be loaded, by {@link createNameReader}, which then answers no name, and by the publisher.
 * @returns `readFigureSource(lines, path)`, which answers the lines as they may be shown, whether a text repeats something hidden, and how the lines run.
 * @throws When the file cannot be loaded: a figure is never drawn from a line that was not searched.
 * @example (await loadFigureReader())(["const apiKey = 'x1'"], 'src/a.ts').shown // => ['const apiKey = [masked]']
 */
export async function loadFigureReader() {
  for (const file of FIGURE_SOURCE_FILES) try {
    const { readFigureSource } = await import(new URL(file, import.meta.url));
    if (typeof readFigureSource === 'function') return readFigureSource;
  } catch { /* Answered below: a search that is missing or broken refuses the figures either way. */ }
  throw new Error('Codebook could not load its search for secrets, so it draws no figure from source. Install the verified Codebook VSIX again, or build the extension in a checkout of Codebook.');
}
/**
 * Reads the files a page's figures cite and answers how to read them: each file's lines as they are, and as they may be shown, and the earlier versions a figure compares with, searched for secrets as today's files are, because one that was taken out of the code still stands there.
 * The search for secrets reads the whole file before any line is cut out, because a secret's name can stand on another line than its value.
 * Called by {@link drawnPageOf} for each page.
 * @param page - A page of the manifest.
 * @param sources - `linesOf`, `addressOf` and `earlierTextOf` of {@link createSourceReader}, and the included sources by path as `indexedSources`.
 * @returns What `renderWikiExplainers` reads with.
 * @example (await createExplainerReader(page, sources)).sourceOf('src/a.ts').shown // => ['const apiKey = [masked]']
 */
async function createExplainerReader(page, { indexedSources, linesOf, addressOf, earlierTextOf }) {
  const indexed = [...indexedSources.keys()], asked = explainerEarlierOf(page), sources = new Map(), waiting = explainerPathsOf(page, indexed), further = furtherPathsOf(page, indexedSources);
  const readFigureSource = waiting.length || asked.length || further.length ? await loadFigureReader() : undefined, sourceAt = async path => readFigureSource(withoutLastEnd(await linesOf(indexedSources.get(path))), path);
  // A figure that follows a name through files asks for the next one when it has read the last; the list ends, because each file is read once.
  while (waiting.length) {
    for (const path of waiting.splice(0)) sources.set(path, await sourceAt(path));
    waiting.push(...explainerPathsOf(page, indexed, path => sources.get(path)).filter(path => !sources.has(path)));
  }
  // A value that one file of the page hides is hidden in all of them, so the figures hear of the others too.
  const furtherSources = await Promise.all(further.filter(path => !sources.has(path)).map(async path => [path, await sourceAt(path)]));
  const earlier = await earlierSourcesOf(asked, { earlierTextOf, readFigureSource });
  return {
    paths: indexed, sourceOf: path => sources.get(path), hrefOf: (path, line) => addressOf(indexedSources.get(path), line),
    earlierOf: (commit, path) => earlier.get(earlierNameOf(commit, path)), earlierSources: [...earlier].flatMap(([name, { source }]) => source ? [[name, source]] : []), furtherSources,
  };
}
/** Reads the earlier versions that a page's figures show. Called by {@link createExplainerReader}. @returns Each by its name, with its source or the sentence that says why there is none. */
async function earlierSourcesOf(asked, { earlierTextOf, readFigureSource }) {
  const earlier = new Map();
  for (const { commit, path } of asked) {
    const { text, ...found } = await earlierTextOf(commit, path);
    earlier.set(earlierNameOf(commit, path), text === undefined ? found : { ...found, source: readFigureSource(withoutLastEnd(sourceLinesOf(text)), path) });
  }
  return earlier;
}
/** The name of an earlier version, as a refusal says it. @example earlierNameOf('3f2a91c', 'a.ts') // => 'a.ts at 3f2a91c' */
const earlierNameOf = (commit, path) => `${path} at ${commit}`;
/** The indexed files that a page with figures cites outside its Explainer Patterns: in its text, its diagrams and its list of sources. Called by {@link createExplainerReader}. @returns None for a page without a figure, which shows no line of a source. */
function furtherPathsOf(page, indexedSources) {
  if (!hasFigures(page)) return [];
  const paths = [...page.sources, ...diagramsIn(page).flatMap(diagram => diagramItemsOf(diagram).flatMap(sourcesOf)), ...inlineSourceLinksOf(page.contentHtml)].map(source => source?.path);
  return [...new Set(paths)].filter(path => indexedSources.has(path));
}
const hasFigures = page => diagramsIn(page).length > 0 || page.explainers !== undefined;
/** The diagrams of a page as far as they have the form of some; what is wrong with them is told by `render-wiki-diagrams.mjs`. */
const diagramsIn = ({ diagrams }) => Array.isArray(diagrams) ? diagrams.filter(diagram => diagram !== null && typeof diagram === 'object') : [];
const diagramItemsOf = ({ nodes, edges }) => [nodes, edges].flatMap(items => Array.isArray(items) ? items : []);
const sourcesOf = item => Array.isArray(item?.sources) ? item.sources : [];
/**
 * Refuses a page whose diagrams or links would show what Codebook hides, because it can be a secret: a quoted line, a word of a diagram, and the words a link was found by, which stand in the manifest.
 * Called by {@link renderWikiPages} for each page with a figure. Explainer Patterns are checked where they are drawn, behind the same gate.
 * @param guard - What the page may show ({@link pageGuardOf}).
 * @throws Naming each place and never the value.
 * @example requireNothingHidden({ path: 'index.html', diagrams: [] }, guard) // => undefined
 */
function requireNothingHidden(page, guard) {
  const links = Array.isArray(page.cited) ? page.cited.filter(({ has }) => typeof has === 'string' && guard.isHidden(has)) : [];
  const problems = new Set([
    ...diagramsIn(page).flatMap(diagram => hiddenPlacesOf(diagram, guard)),
    ...links.map(({ path, line }) => `the words of the link to ${path}:${line} repeat a value that Codebook hides, because it can be a secret. Cite other words.`),
  ]);
  if (problems.size) throw new Error(`Wiki page ${page.path}: ${[...problems].join('\n  ')}`);
}
/** Names the places of a diagram that would show something hidden. Called by {@link requireNothingHidden}. */
function hiddenPlacesOf(diagram, guard) {
  const name = `diagram ${diagram.id}`, items = diagramItemsOf(diagram);
  const lines = items.flatMap(sourcesOf).map(({ path, line, endLine = line }) => ({ path, hidden: guard.hiddenLineOf(path, line, endLine) })).filter(({ hidden }) => hidden !== undefined);
  const words = [diagram, ...items].flatMap(item => ['title', 'caption', 'label', 'condition'].map(field => item?.[field])).filter(text => typeof text === 'string');
  return [
    ...lines.map(({ path, hidden }) => `${name} quotes ${path}:${hidden}, which can hold a secret. Cite another line.`),
    ...(words.some(guard.isHidden) ? [`a text of ${name} repeats a value that Codebook hides, because it can be a secret. Say it in other words.`] : []),
  ];
}
/** The lines of a text, each line end of Windows read as one of the others. Called for an indexed source and for an earlier version of one, so that the two compare. @example sourceLinesOf('a\r\nb') // => ['a', 'b'] */
const sourceLinesOf = text => text.replace(/\r\n/g, '\n').split('\n');
/** The lines of a file as a figure counts them: a file that ends with a line end has no line after it. Called by {@link createExplainerReader}. @example withoutLastEnd(['a', '']) // => ['a'] */
const withoutLastEnd = lines => lines.at(-1) === '' ? lines.slice(0, -1) : lines;
/** Whether no file stands at a path of the project today. On a disk that takes `Door.ts` for `door.ts`, a file under the other spelling is another one. Called by {@link createSourceReader} for the earlier path of a figure. @param root - The repository root, already resolved. @example await isGoneFrom('/repo', 'src/old.ts') // => true */
async function isGoneFrom(root, path) {
  const [found, asked] = [await resolvedPathOf(root, path), path].map(place => place?.normalize('NFC'));
  return found === undefined || (found !== asked && found.toLowerCase() === asked.toLowerCase());
}
/** Says why no earlier version of a path may be shown, before Git is asked for it: it is no path below the project, or the Wiki leaves it out. Called by {@link createSourceReader}. @returns The sentence, or undefined. @example closedEarlierPath('.env', []) // => '“.env” is left out of this Wiki …' */
function closedEarlierPath(path, excludedPaths) {
  const clause = unusablePathClauseOf(path);
  if (clause !== undefined) return `the earlier path cannot be read: ${clause}.`;
  // A folder may have had other capital letters then, so an excluded one is recognized without them.
  const isExcluded = isExcludedPath(path, excludedPaths) || Array.isArray(excludedPaths) && isExcludedPath(path.toLowerCase(), excludedPaths.map(entry => String(entry).toLowerCase()));
  return isCredentialPath(path) || isExcluded ? `“${path}” is left out of this Wiki (excludedPaths, or a file that can hold credentials), so no version of it is shown.` : undefined;
}
/**
 * The shell's fields that let a page run its scripts: the hashes its policy names and, for a page with figures, the style and the script of each family of its figures. Each script works without the others. A page without figures gets empty fields, so it is printed as if there were none.
 * Called by {@link printedPagesOf} for each page.
 * @param shellScriptHashes - The hashes of the shell's own scripts ({@link shellScriptHashesOf}).
 * @param families - The families of `explainer-families.mjs` the page needs.
 * @returns The values of `SHELL_SCRIPT_HASHES`, `FIGURE_STYLE` and `FIGURE_SCRIPT`.
 * @example scriptFieldsOf(["'sha256-…'"], []) // => { SHELL_SCRIPT_HASHES: "'sha256-…'", FIGURE_STYLE: '', FIGURE_SCRIPT: '' }
 */
function scriptFieldsOf(shellScriptHashes, families) {
  const scripts = families.map(({ script }) => script());
  return {
    SHELL_SCRIPT_HASHES: [...shellScriptHashes, ...scripts.map(scriptHashOf)].join(' '),
    FIGURE_STYLE: families.map(({ styles }) => `\n<style>\n${styles}\n</style>`).join(''), FIGURE_SCRIPT: scripts.map(script => `\n<script>${script}</script>`).join(''),
  };
}
/** Draws a page's figures, naming the page in a refusal. Called by {@link drawnPageOf}. @throws What `renderWikiExplainers` refuses. @example explainersOf({ path: 'index.html', contentHtml: '<p>Text</p>' }, read) // => { contentHtml: '<p>Text</p>', families: [] } */
function explainersOf(page, read) {
  try { return renderWikiExplainers(page, read); }
  catch (error) { throw new Error(`Wiki page ${page.path}: ${error.message}`); }
}
/** A title, a section's name or an entry of an outline as a page shows it: escaped, without Markdown's backticks around code. Called by {@link printedPagesOf}. @example titleText('How `save` ends') // => 'How save ends' */
const titleText = text => escapeHtml(withoutCodeMarks(text));
/** A language as HTML names it, such as `ja` or `pt-BR`. Read by {@link languageOf}. */
export const LANGUAGE_TAG = /^[a-z]{2,3}(?:-[a-z\d]{1,8})*$/i;
/** The language a Wiki is written in, as its manifest names it, so that its pages can declare it. Called by {@link renderWikiPages}. @returns Undefined for a manifest without the field and for one whose field is no {@link LANGUAGE_TAG}; its pages declare what they always did. @example languageOf({ language: 'ja' }) // => 'ja' */
const languageOf = ({ language }) => typeof language === 'string' && LANGUAGE_TAG.test(language) ? language : undefined;
/** The attribute that declares a language, or nothing without one. Called by {@link renderWikiPages} and {@link headingListOf}. @example langAttributeOf('ja') // => ' lang="ja"' */
const langAttributeOf = language => language === undefined ? '' : ` lang="${language}"`;
/** What a Wiki leaves out, for its Index details. Called by {@link wikiValuesOf}. @example exclusionsOf({ excludedPaths: [] }) // => 'Nothing' */
const exclusionsOf = ({ excludedPaths }) => Array.isArray(excludedPaths) ? excludedPaths.join(', ') || 'Nothing' : 'Not recorded';
/**
 * The template fields that are the same on every page of a Wiki: its repository, its language, its index and where it was written.
 * Called by {@link renderWikiPages} once.
 * @param manifest - The Wiki's manifest.
 * @param options - The project's root, the Wiki's folder, the number of indexed files and what no page cites ({@link untoldSentenceOf}).
 * @returns The values by the name of their field.
 * @example wikiValuesOf({ language: 'ja' }, { projectRoot: '/shop', outputDirectory: '/shop/.codebook/wiki', sourceCount: 3, untold: '' }).OUTPUT_LABEL // => 'Project folder'
 */
function wikiValuesOf(manifest, { projectRoot, outputDirectory, sourceCount, untold }) {
  const revision = manifest.generated?.revision ?? 'Unknown', at = manifest.generated?.at ?? 'Unknown', language = languageOf(manifest);
  const addressOf = action => escapeHtml(`vscode://laststance.codebook/${action}?${new URLSearchParams({ root: projectRoot })}`);
  return {
    REPOSITORY: escapeHtml(basename(projectRoot)), LANGUAGE: langAttributeOf(language), ENGLISH: langAttributeOf(language && 'en'),
    REVISION: escapeHtml(String(revision).slice(0, 8)), DATE: escapeHtml(String(at).slice(0, 10)), INDEX_TIME: escapeHtml(at), SOURCE_COUNT: String(sourceCount),
    EXCLUSIONS: escapeHtml(exclusionsOf(manifest)), NOT_CITED: untold,
    ROOT: escapeHtml(projectRoot), OUTPUT: escapeHtml(outputDirectory), FULL_REVISION: escapeHtml(revision),
    OUTPUT_LABEL: outputDirectory === join(projectRoot, '.codebook/wiki') ? 'Project folder' : 'Configured folder',
    UPDATE: addressOf('update'), SETTINGS: addressOf('settings'),
  };
}
/** The most pages of a Wiki whose chapters all stand open in the list. A longer list opens the chapter of the open page alone, so that a reader sees the chapters before the pages. Read by {@link navigationOf}. */
const MOST_PAGES_WITH_OPEN_CHAPTERS = 12;
/**
 * The chapter list of a page: each section of the Wiki as a chapter that opens and closes, also without a script, with its pages, and below a page the pages that name it as their parent.
 * Called by {@link printedPagesOf} for each page.
 * @param pages - The pages of the manifest.
 * @param page - The page that shows the list; its chapter stands open.
 * @param hrefOf - Answers the address of a page from this one.
 * @returns The chapters.
 * @example navigationOf([{ path: 'index.html', section: 'Guide', title: 'Overview' }], { path: 'index.html', section: 'Guide' }, path => path) // => '<details class="chapter-group" open><summary class="group-label">Guide</summary><ul><li><a href="index.html" aria-current="page">Overview</a></li></ul></details>'
 */
function navigationOf(pages, page, hrefOf) {
  const listOf = (section, parent) => {
    const rows = pages.filter(candidate => candidate.section === section && candidate.parent === parent);
    return rows.length ? `<ul>${rows.map(({ path, title }) => `<li><a href="${hrefOf(path)}"${path === page.path ? ' aria-current="page"' : ''}>${titleText(title)}</a>${listOf(section, path)}</li>`).join('')}</ul>` : '';
  };
  const isOpen = section => section === page.section || pages.length <= MOST_PAGES_WITH_OPEN_CHAPTERS;
  return [...new Set(pages.map(({ section }) => section))].map(section => `<details class="chapter-group"${isOpen(section) ? ' open' : ''}><summary class="group-label">${titleText(section)}</summary>${listOf(section, undefined)}</details>`).join('');
}
/** The way to a page, which stands above its title: its section, the pages above it as links, and the page itself. A page that is named like its section stands there once. Called by {@link printedPagesOf}, which has found every parent. @example pathOf([], { section: 'Guide', title: 'Overview' }, path => path) // => '<li>Guide</li><li aria-current="page">Overview</li>' */
function pathOf(pages, { section, title, parent }, hrefOf) {
  const above = [];
  for (let at = pages.find(({ path }) => path === parent); at !== undefined; at = pages.find(({ path }) => path === at.parent)) above.unshift(`<li><a href="${hrefOf(at.path)}">${titleText(at.title)}</a></li>`);
  return `${section === title ? '' : `<li>${titleText(section)}</li>`}${above.join('')}<li aria-current="page">${titleText(title)}</li>`;
}
/** The names on a cited line: its words of three signs or more, as code writes them. Read by {@link createNameReader}. */
const CITED_NAME = /[\p{L}_$][\p{L}\p{N}_$]{2,}/gu;
/** The part of a line that a page shows of it, without a name that the cut would leave half. Read by {@link createNameReader}. */
const SHOWN_LINE = new RegExp(`^[^]{0,${MOST_LINE_CHARACTERS}}(?![\\p{L}\\p{N}_$])`, 'u');
/** The most bytes the list of all headings takes in each page, and the longest sentence it holds, in characters. Every page carries the whole list, so a page opened from disk searches without a server. Read by {@link fittingHeadingListOf} and {@link searchableHeadingsOf}. */
const HEADING_LIST_LIMIT_BYTES = 65_536, HEADING_SENTENCE_LIMIT = 160;
/** What the list holds beside the page titles, the most telling first: each heading with the first sentence below it, the files it cites and the names on the cited lines; then without the names, with them and without the sentences, without both, the headings alone, those of the first level, nothing. Read by {@link fittingHeadingListOf}. */
const HEADING_LISTS = [{ deepestLevel: 3, hasSentences: true, hasFiles: true, hasNames: true }, { deepestLevel: 3, hasSentences: true, hasFiles: true }, { deepestLevel: 3, hasFiles: true, hasNames: true }, { deepestLevel: 3, hasFiles: true }, { deepestLevel: 3 }, { deepestLevel: 2 }, { deepestLevel: 0 }];
/** The entries of a page's outline with the ids its elements are published with. Called by {@link printedPagesOf} for the outline and for the list of headings. @param renames - The ids of the page that the reader has too, each with its new one. @example publishedOutlineOf({ outline: [{ id: 'qa-form', label: 'Ask' }] }, new Map([['qa-form', 'page-qa-form']])) // => [{ id: 'page-qa-form', label: 'Ask' }] */
const publishedOutlineOf = ({ outline }, renames) => outline.map(({ id, label }) => ({ id: renames.get(id) ?? id, label }));
/** The headings of a page that a reader may look for, each with its level, its anchor, the first sentence below it and its text as HTML; a heading above a list of links leads elsewhere and is none. Called by {@link searchablePageOf}. @param page - The page as it is published: its content and its outline with the published ids. @returns `{ heading, level, id, sentence, body }` for each; `id` is undefined where neither the heading nor the outline names one. */
function searchableHeadingsOf({ contentHtml, outline }) {
  const idByLabel = new Map(outline.map(({ id, label }) => [withoutCodeMarks(label), id]).reverse());
  return sectionsOf(contentHtml).filter(({ body }) => !isLinkList(body)).map(({ heading, level, id, body }) => {
    const sentence = articleSentencesOf(body)[0] ?? '';
    return { heading, level, id: id ?? idByLabel.get(withoutCodeMarks(heading)), sentence: sentence.length > HEADING_SENTENCE_LIMIT ? `${sentence.slice(0, HEADING_SENTENCE_LIMIT - 1)}…` : sentence, body };
  });
}
/**
 * Reads the names that stand on cited lines, as a page may show these lines.
 *
 * Why not the words beside a citation: a chat copies a piece of the line, often without the name a reader remembers, and nobody compared them in a manifest that a chat wrote itself. A line of a document gives none, because its words are prose.
 * Called by {@link printedPagesOf} once, with every citation of the Wiki.
 *
 * @param citations - The citations, whose files are read.
 * @param sources - The included sources by path as `indexedSources`, and `linesOf` ({@link createSourceReader}).
 * @returns A function that answers the names on the line of a citation; none for a hidden part, for a line that does not hold the citation's `has`, as one that a figure shows of an earlier version, for a file that changed, and where the search for secrets cannot be loaded.
 * @example (await createNameReader(citations, sources))({ path: 'src/a.ts', line: 2 }) // => ['export', 'const', 'flushQueue']
 */
async function createNameReader(citations, { indexedSources, linesOf }) {
  const paths = [...new Set(citations.map(({ path }) => path))].filter(path => indexedSources.has(path) && !DOCUMENT_EXTENSIONS.includes(extname(path).toLowerCase()));
  const readFigureSource = paths.length ? await loadFigureReader().catch(() => undefined) : undefined, read = [];
  for (const path of readFigureSource ? paths : []) {
    // What cannot be read is refused by the checks of the page, where it matters.
    const lines = await linesOf(indexedSources.get(path)).catch(() => undefined);
    if (lines) read.push([path, readFigureSource(withoutLastEnd(lines), path)]);
  }
  // The names stand on every page, so one gate holds for all of these files: a value that one hides is no name of another.
  const [first, ...others] = read.map(([, source]) => source), gate = first?.gateWith(others), shownByPath = new Map(read.map(([path, source]) => [path, source.behind(gate).shown]));
  return ({ path, line, has = '' }) => {
    const text = shownByPath.get(path)?.[Number(line) - 1] ?? '', isCitedLine = squeezed(text).includes(squeezed(has));
    return isCitedLine ? SHOWN_LINE.exec(text.replaceAll(MASK, ' '))?.[0].match(CITED_NAME) ?? [] : [];
  };
}
/** Gathers citations by their file, each file once with the names on its cited lines ({@link createNameReader}). Called by {@link searchablePageOf}. @example namesByFileOf([{ path: 'a.ts', line: 2 }], () => ['async', 'flush']) // => Map { 'a.ts' => Set { 'async', 'flush' } } */
function namesByFileOf(citations, namesOn) {
  const files = new Map();
  for (const citation of citations) files.set(citation.path, new Set([...files.get(citation.path) ?? [], ...namesOn(citation)]));
  return files;
}
/** Gives the figures that are drawn in a piece of an article. Called by {@link searchablePageOf}. @example figuresIn('<figure data-codebook-diagram="way"></figure>', { diagrams: [{ id: 'way' }, { id: 'end' }] }) // => [{ id: 'way' }] */
function figuresIn(html, { diagrams = [], explainers }) {
  const drawn = (figures, attribute) => { const ids = new Set(figureSlotsOf(html, attribute).ids); return figures.filter(({ id }) => ids.has(id)); };
  return [...drawn(diagrams, DIAGRAM_SLOT), ...drawn(explainers?.records ?? [], EXPLAINER_SLOT)];
}
/** The lines a piece of an article cites, in its links and in the figures drawn there. Called by {@link searchablePageOf} and, for a whole page, by {@link printedPagesOf}. @example citationsIn('<a href="vscode://laststance.codebook/source?path=a.ts&amp;line=1">a</a>', {})[0].path // => 'a.ts' */
const citationsIn = (html, page) => [...inlineSourceLinksOf(html), ...citedInFigures(figuresIn(html, page))];
/**
 * What the field above the chapter list finds of a page: its title, its headings, and the files each section cites in its text and its figures. What stands in no section, in a list of links or in the list of sources belongs to the page itself.
 * Called by {@link printedPagesOf} for each page.
 * @param page - The page as it is published.
 * @param options.isIndexed - Whether the Wiki indexes a file.
 * @param options.namesOn - Answers the names on a cited line ({@link createNameReader}).
 * @returns `path`, `title`, `headings` ({@link searchableHeadingsOf}) and `cited`, the files of the page and of each heading with their names ({@link namesByFileOf}); a file of a section stands with the page only for names that no section has.
 * @example searchablePageOf({ path: 'a.html', title: 'A', contentHtml: '<h2 id="end">It ends</h2>', outline: [], sources: [{ path: 'a.ts', line: 1 }] }, { isIndexed: () => true, namesOn: () => [] }).cited // => Map { 'a.ts' => Set {} }
 */
function searchablePageOf(page, { isIndexed, namesOn }) {
  const { path, title, contentHtml, sources } = page;
  const filesOf = citations => namesByFileOf(citations.filter(citation => isIndexed(citation.path)), namesOn);
  const headings = searchableHeadingsOf(page).map(({ body, ...heading }) => ({ ...heading, cited: filesOf(citationsIn(body, page)) }));
  // The list of sources names a file, and one of its lines only to open it there.
  const cited = filesOf([...citationsIn(contentHtml, page), ...sources.map(source => ({ path: source.path }))]);
  for (const [file, names] of cited) {
    const inSections = headings.flatMap(heading => heading.cited.has(file) ? [heading.cited.get(file)] : []);
    for (const name of names) if (inSections.some(held => held.has(name))) names.delete(name);
    if (inSections.length && !names.size) cited.delete(file);
  }
  return { path, title, headings, cited };
}
/**
 * The list the field above the chapter list searches: every page with a link and the headings of its article, each a link to its section. It is hidden until the shell's script shows what a reader's words find.
 * Called by {@link printedPagesOf} for each page, whose links are relative to it.
 * Files and names stand once, in two lists of the whole; a page or a heading names its files by their numbers there, each with the numbers of its names, as in `3:0,7 5`.
 * @param pages - Each page as {@link searchablePageOf} answers it.
 * @param options.hrefOf - Answers the address of a page from the page that shows the list.
 * @param options.language - The Wiki's language, if it names one.
 * @param options.deepestLevel - The last level of headings it holds, 0 for none; `hasSentences`, `hasFiles` and `hasNames` say what stands with them ({@link HEADING_LISTS}).
 * @returns `HEADINGS`, the list items, and `CITED`, the attributes with the files and the names.
 * @example headingListOf([{ path: 'a.html', title: 'A', cited: new Map(), headings: [{ heading: 'It ends', level: 2, id: 'end', sentence: '', cited: new Map([['a.ts', new Set(['stop'])]]) }] }], { hrefOf: path => path, deepestLevel: 3, hasFiles: true, hasNames: true }) // => { HEADINGS: '<li hidden><a class="hit-page" href="a.html">A</a><ul><li hidden data-cited="0:0"><a href="a.html#end">It ends</a></li></ul></li>', CITED: ' data-files="a.ts" data-names="stop"' }
 */
function headingListOf(pages, { hrefOf, language, deepestLevel, hasSentences, hasFiles, hasNames }) {
  const files = new Map(), names = new Map();
  const numberIn = (list, text) => { if (!list.has(text)) list.set(text, list.size); return list.get(text); };
  const numbersOf = ([path, held]) => `${numberIn(files, path)}${hasNames && held.size ? `:${[...held].map(name => numberIn(names, name)).join()}` : ''}`;
  const citedAttribute = cited => hasFiles && cited.size ? ` data-cited="${[...cited].map(numbersOf).join(' ')}"` : '';
  const listAttribute = (name, list, mark) => list.size ? ` ${name}="${escapeHtml([...list.keys()].join(mark))}"` : '';
  const items = pages.map(({ path, title, headings, cited }) => {
    const rows = headings.filter(({ level }) => level <= deepestLevel).map(({ heading, id, sentence, cited: own }) => `<li hidden${citedAttribute(own)}><a href="${hrefOf(path)}${id ? `#${escapeHtml(id)}` : ''}">${titleText(heading)}</a>${hasSentences && sentence ? `<span class="hit-sentence">${titleText(sentence)}</span>` : ''}</li>`);
    return `<li hidden${langAttributeOf(language)}${citedAttribute(cited)}><a class="hit-page" href="${hrefOf(path)}">${titleText(title)}</a><ul>${rows.join('')}</ul></li>`;
  });
  return { HEADINGS: items.join(''), CITED: `${listAttribute('data-files', files, '\n')}${listAttribute('data-names', names, ' ')}` };
}
/** The first of {@link HEADING_LISTS} that stays below {@link HEADING_LIST_LIMIT_BYTES}, measured in a page of the Wiki's own folder; the last one where none does. Called by {@link printedPagesOf}. @example fittingHeadingListOf([]) // => { deepestLevel: 3, hasSentences: true, hasFiles: true, hasNames: true } */
const fittingHeadingListOf = pages => HEADING_LISTS.find(kind => Buffer.byteLength(Object.values(headingListOf(pages, { hrefOf: escapeHtml, ...kind })).join('')) <= HEADING_LIST_LIMIT_BYTES) ?? HEADING_LISTS.at(-1);
/** Reads the source index of a manifest: each entry has a path that can be read, a hash and one place, and none of them, and no link of a page, leads to a file that can hold credentials. Called by {@link renderWikiPages} before any source is read. @returns The included sources by path, scripts marked ({@link markScripts}). @throws What {@link requireSourceEntry}, {@link requireNoCredentialSources} and {@link requireNoCredentialLinks} refuse. */
async function sourceIndexOf(manifest, pages, projectRoot) {
  if (!Array.isArray(manifest.includedSources)) throw new Error('The Wiki needs an included-source index.');
  const indexedSources = new Map();
  for (const source of manifest.includedSources) {
    requireSourceEntry(source, indexedSources);
    indexedSources.set(source.path, source);
  }
  await requireNoCredentialSources(manifest.includedSources, projectRoot);
  await requireNoCredentialLinks({ pages }, projectRoot);
  await markScripts(indexedSources, projectRoot);
  return indexedSources;
}
/** Reads the shell of a page. Called by {@link renderWikiPages} once. @returns `template`, its text; `scriptHashes`, the hashes of its scripts; and `readerIds`, every id the reader itself uses in a served page. */
async function readShell() {
  // A Windows checkout with core.autocrlf (and a VSIX packaged from one) holds the shell with CRLF line endings; a browser reads every CRLF and lone CR as LF before it hashes an inline script, so the pages are written, and their scripts hashed, with LF line endings.
  const template = (await readFile(new URL('./reader-shell.html', import.meta.url), 'utf8')).replace(/\r\n?/g, '\n');
  // The reader finds its own elements by id (the form, the question field, the answer, the theme button, the description of the entry's link, the status region), so an id of the shell or of its page scripts on an element of a page's content would stand twice in the served page. Such a content id is renamed on its page and in every link to it; nothing changes in the agent's page data.
  return { template, scriptHashes: shellScriptHashesOf(template), readerIds: new Set([...[...template.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]), ...READER_ELEMENT_IDS]) };
}
/**
 * Reads the project's sources for the pages of a Wiki, each file once, and writes the links that open them.
 * Called by {@link renderWikiPages} once.
 * @param manifest - The Wiki's manifest, for what it leaves out.
 * @param options - The project's root, the included sources by path and `readEarlier` of {@link renderWikiPages}.
 * @returns
 * - `linesOf(source)`: the lines of an indexed source; refuses a file that resolves outside the repository or whose hash changed
 * - `addressOf(source, line)`: the editor address of one line
 * - `linkOf(reference, isQuoted)`: the link of a citation, compared with the source, and with its quotation where a diagram gives one
 * - `earlierTextOf(commit, path)`: an earlier version of a file for a figure, unless this Wiki leaves the path out, and whether the file is gone today
 * @example createSourceReader(manifest, options).addressOf({ path: 'src/a.ts', sha256 }, 1) // => 'vscode://laststance.codebook/source?root=%2Frepo&path=src%2Fa.ts&line=1&sha256=…'
 */
function createSourceReader(manifest, { projectRoot, indexedSources, readEarlier }) {
  const sourceLines = new Map();
  const addressOf = (source, line) => `vscode://laststance.codebook/source?${String(new URLSearchParams({ root: projectRoot, path: source.path, line: String(line), sha256: source.sha256 })).replaceAll('+', '%20')}`;
  const linesOf = async source => {
    if (!sourceLines.has(source.path)) {
      const file = await realpath(join(projectRoot, source.path)), withinRoot = relative(projectRoot, file);
      if (withinRoot === '..' || withinRoot.startsWith(`..${sep}`) || isAbsolute(withinRoot)) throw new Error('A Wiki source reference resolves outside its repository.');
      const bytes = await readFile(file);
      if (createHash('sha256').update(bytes).digest('hex') !== source.sha256) throw new Error(`Wiki source changed: ${source.path}. Refresh its content and citations.`);
      sourceLines.set(source.path, sourceLinesOf(bytes.toString('utf8')));
    }
    return sourceLines.get(source.path);
  };
  const linkOf = async (reference, isQuoted = false) => {
    const source = citedSourceOf(reference, indexedSources);
    const lines = await linesOf(source), endLine = isQuoted ? reference.endLine : reference.line;
    requireLineRange(source, reference, endLine, lines);
    if (isQuoted) requireExactQuote(source, reference, endLine, lines);
    return `<a href="${escapeHtml(addressOf(source, reference.line))}">${escapeHtml(reference.label ?? citedLocationOf(source, reference, endLine))}</a>`;
  };
  const earlierTextOf = async (commit, path) => {
    const problem = closedEarlierPath(path, manifest.excludedPaths);
    if (problem !== undefined) return { problem };
    return { ...await readEarlier(commit, path), isGone: !indexedSources.has(path) && await isGoneFrom(await realpath(projectRoot), path) };
  };
  return { linesOf, addressOf, linkOf, earlierTextOf };
}
/** The rail's entry that opens a page's first cited source: a link that holds the approved label alone, exactly as 0.2.29.0 published it, so every reader since can name its own editor in it, and beside the link the file and line it opens. The shown target has a `<wbr>` after each slash and before the colon, so a long path wraps there and the line number stays whole; Chrome reads each `<wbr>` as a space, so the shown target is hidden from assistive technology (`aria-hidden`) and the link is described (`aria-describedby`) by a visually hidden copy of the file and line as written (`sr-only`). A page has one entry, so the description's id is fixed. Called by {@link printedPagesOf} for each page. @param address - The editor address of the line. @example openSourceEntry('vscode://…', { path: 'src/utils/a.ts', line: 12 }) // => '<p class="open-in-editor"><a href="vscode://…" aria-describedby="codebook-open-target">Open in VS Code</a> <span class="open-target" aria-hidden="true">src/<wbr>utils/<wbr>a.ts<wbr>:12</span><span class="sr-only" id="codebook-open-target">src/utils/a.ts:12</span></p>' */
const openSourceEntry = (address, { path, line }) => `<p class="open-in-editor"><a href="${escapeHtml(address)}" aria-describedby="codebook-open-target">Open in VS Code</a> <span class="open-target" aria-hidden="true">${escapeHtml(path).replaceAll('/', '/<wbr>')}<wbr>:${line}</span><span class="sr-only" id="codebook-open-target">${escapeHtml(path)}:${line}</span></p>`;
/**
 * Draws what a page's author wrote into the parts of a page: its article with the figures, and the list of its sources. A step that is refused is noted, and the others go on, so that one answer names everything.
 * Called by {@link renderWikiPages} for each page that {@link checkedPageOf} looked at.
 * @param checked - What {@link checkedPageOf} answered.
 * @param wiki - `renamesByPage`, the ids that get another name; `language`; the included sources by path as `indexedSources`; `sources`, the reader of {@link createSourceReader}; and `refusals` ({@link createRefusals}).
 * @returns The page with `sourceLinks`; where its tags can be read, `renamedHtml`, its content with its published ids; and where figures can be drawn into it, `article`, `families` and `citedPaths`.
 */
async function drawnPageOf({ page, isRead, isDrawable }, { renamesByPage, language, indexedSources, sources, refusals }) {
  const renamedHtml = isRead ? withRenamedContentIds(page, renamesByPage) : undefined, sourceLinks = [];
  for (const reference of page.sources) sourceLinks.push(await refusals.from(page.path, () => sources.linkOf(reference)));
  const drawn = { page, renamedHtml, sourceLinks };
  if (!isDrawable) return drawn;
  const authored = { ...page, language, contentHtml: withInlineCode(withStaticEditorAddresses(renamedHtml)) };
  const read = await refusals.from(page.path, () => createExplainerReader(page, { indexedSources, ...sources }));
  // Without its sources nobody can say what a figure would show; what kept them from being read is noted, and the page is refused.
  if (read !== undefined && hasFigures(page)) await refusals.from(page.path, async () => requireNothingHidden(page, pageGuardOf(page, read)));
  const figures = read && await refusals.from(page.path, async () => explainersOf(authored, read));
  // Where a figure is refused its place stays empty, and the diagrams are looked at all the same.
  const article = await refusals.from(page.path, () => renderWikiDiagrams({ ...authored, ...figures }, sources.linkOf));
  return figures === undefined ? drawn : { ...drawn, ...figures, article };
}
/** Fills the shell of a page. Called by {@link printedPagesOf} for each page once nothing is refused. @throws For a field of the template that has no value. @example filledShellOf('<h1>{{TITLE}}</h1>', { TITLE: 'Overview' }) // => '<h1>Overview</h1>' */
function filledShellOf(template, values) {
  const pageHtml = template.replace(/\{\{([A-Z_]+)\}\}/g, (_match, key) => {
    if (!Object.hasOwn(values, key)) throw new Error(`Unknown reader template field: ${key}`);
    return values[key];
  });
  // Every page is written with LF only: its text may hold CRLF or a lone CR (an editor on Windows writes them), and a browser reads each as LF anyway. So the CRLF the publisher's refusal (lineEndRefusalOf in publish-wiki.mjs) looks for is only one that Git added at a checkout, never one the page's own text brought, and that refusal does not fire for a page that merely held CRLF.
  return pageHtml.replace(/\r\n?/g, '\n');
}
/**
 * Prints the pages of a Wiki once everything in them is accepted. The size of a page is known only here, with what the whole Wiki gives it: the chapters, the headings of all pages and what no page cites.
 * Called by {@link renderWikiPages}.
 * @param drawn - What {@link drawnPageOf} answered for each page.
 * @param wiki - The `manifest`; the `shell` ({@link readShell}); `values`, the fields that are the same on every page ({@link wikiValuesOf}); the included sources by path as `indexedSources`, their reader as `sources`; `renamesByPage` and `language`.
 * @returns The text of each page by its path.
 * @throws Naming every page that is larger than the reader opens ({@link requireReadablePage}).
 */
async function printedPagesOf(drawn, { manifest, shell, values, indexedSources, sources, renamesByPage, language }) {
  const refusals = createRefusals(), printed = new Map();
  const published = drawn.map(({ page, renamedHtml }) => ({ ...page, contentHtml: renamedHtml, outline: publishedOutlineOf(page, renamesByPage.get(page.path)) }));
  const namesOn = await createNameReader(published.flatMap(page => citationsIn(page.contentHtml, page)), { indexedSources, linesOf: sources.linesOf });
  const searchable = published.map(page => searchablePageOf(page, { isIndexed: path => indexedSources.has(path), namesOn })), listKind = fittingHeadingListOf(searchable);
  for (const [index, { path, title, outline }] of published.entries()) {
    // The rail opens the page's first cited source through that citation's own address; every page has one, and its links are checked.
    const { page, article, families, sourceLinks } = drawn[index], [firstSource] = page.sources, pageHref = target => escapeHtml(posix.relative(posix.dirname(path), target));
    const pageHtml = filledShellOf(shell.template, {
      ...values, TITLE: titleText(title),
      NAVIGATION: navigationOf(manifest.pages, page, pageHref), PATH: pathOf(manifest.pages, page, pageHref), ...headingListOf(searchable, { hrefOf: pageHref, language, ...listKind }),
      ARTICLE: article, SOURCES: sourceLinks.map(link => `<li>${link}</li>`).join(''),
      OUTLINE: outline.map(({ id, label }) => `<li><a href="#${escapeHtml(id)}">${titleText(label)}</a></li>`).join(''),
      OPEN_SOURCE: openSourceEntry(sources.addressOf(indexedSources.get(firstSource.path), firstSource.line), firstSource),
      ...scriptFieldsOf(shell.scriptHashes, families),
    });
    printed.set(path, await refusals.from(path, () => requireReadablePage(path, pageHtml)));
  }
  refusals.throwAll();
  return printed;
}
/**
 * Renders shared offline pages for {@link publishWiki}; the agent still authors every article, diagram and figure record.
 *
 * What is wrong with the pages is told in one answer: every check of every page goes on after a refusal, and only then the Wiki is refused. A manifest that is wrong itself ends it at once.
 * Called by the publisher for a preview and for a publish, which write the pages.
 *
 * @param manifest - The Wiki's manifest.
 * @param options.projectRoot - The project's folder.
 * @param options.outputDirectory - The Wiki's folder.
 * @param options.readEarlier - Reads a file of an earlier commit for a figure that compares two versions: `(commit, path) => { commit, date, isAside, isUnplaced, text }`, or `{ problem, isAboutCommit, isMissing }` with the sentence that says why not; without it no figure shows one.
 * @returns `pages`, the text of each page by its path, and `notCited`, the indexed files no page cites ({@link notCitedOf}).
 * @throws
 * - At once: a manifest of another version or without pages ({@link requireWikiForm}) or without an overview ({@link framedPagesOf}), without an ISO 8601 `generated.at` ({@link requireGeneratedTime}) or with one that is not later than the published Wiki's ({@link requireLaterThanPublished}), and a source index that cannot be read or leads to a file that can hold credentials ({@link sourceIndexOf}).
 * - Together, by page: what {@link checkedPageOf} finds, a figure, a diagram or a citation that does not match its source ({@link drawnPageOf}), a link or an image that leads nowhere inside the Wiki ({@link innerLinksProblemOf}) and a source link that does not open its line ({@link inlineCitationsOf}).
 * - Last: pages larger than the reader opens ({@link PAGE_FILE_LIMIT_BYTES}).
 * @example await renderWikiPages(manifest, { projectRoot: '/repo', outputDirectory: '/repo/.codebook/wiki' })
 */
export async function renderWikiPages(manifest, { projectRoot, outputDirectory, readEarlier = () => ({ problem: 'the project’s Git history cannot be read here.', isAboutCommit: true }) }) {
  requireWikiForm(manifest);
  requireReadableExclusions(manifest);
  requireGeneratedTime(manifest);
  requireLaterThanPublished(manifest, await publishedManifestIn(outputDirectory));
  const refusals = createRefusals(), wiki = framedPagesOf(manifest.pages, refusals);
  const checked = wiki.framed.map(page => checkedPageOf(page, wiki)), readPages = checked.filter(({ isRead }) => isRead).map(({ page }) => page);
  const indexedSources = await sourceIndexOf(manifest, readPages, projectRoot), shell = await readShell(), language = languageOf(manifest);
  const renamesByPage = new Map(readPages.map(page => [page.path, contentIdRenames(page.contentHtml, shell.readerIds)]));
  const sources = createSourceReader(manifest, { projectRoot, indexedSources, readEarlier }), drawn = [];
  for (const page of checked) {
    for (const problem of page.problems) refusals.add(problem, page.page.path);
    drawn.push(await drawnPageOf(page, { renamesByPage, language, indexedSources, sources, refusals }));
  }
  // A page whose tags cannot be read is still a page that others may link to.
  const linked = drawn.filter(({ renamedHtml }) => renamedHtml !== undefined), refusedPaths = new Set([...wiki.refusedPaths, ...drawn.filter(page => !linked.includes(page)).map(({ page }) => page.path)]);
  const innerLinks = innerLinksProblemOf(linked.map(({ page, ...parts }) => ({ path: page.path, contentHtml: parts.renamedHtml, ids: linkableIdsOf(parts, shell.readerIds) })), { assets: manifest.assets ?? [], refusedPaths });
  if (innerLinks !== undefined) refusals.add(innerLinks);
  const inline = await inlineCitationsOf(readPages, indexedSources, { projectRoot, lineCountOf: async source => (await sources.linesOf(source)).length, refusals });
  if (inline.problem !== undefined) refusals.add(inline.problem);
  refusals.throwAll();
  // Every citation has resolved, so what no page cites can be told.
  const folders = notCitedByFolder(indexedSources, citedPathsOf(manifest, [...inline.paths, ...drawn.flatMap(({ citedPaths }) => citedPaths)]), manifest.indexedKinds);
  const values = wikiValuesOf(manifest, { projectRoot, outputDirectory, sourceCount: indexedSources.size, untold: untoldSentenceOf(folders) });
  return { pages: await printedPagesOf(drawn, { manifest, shell, values, indexedSources, sources, renamesByPage, language }), notCited: notCitedOf(folders) };
}
