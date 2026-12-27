import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, posix, relative, sep } from 'node:path';
import { explainerEarlierOf, explainerPathsOf, renderWikiExplainers } from './explainer-patterns.mjs';
import { browserText, contentIdsOf, escapeHtml, hasUnreadBrowserReference, renderWikiDiagrams, scriptingClauseOf, unbalancedClauseOf, unreadMarkupOf, wikiAsciiLowerCase, withAttributeValues, withInlineCode, withoutAddressEdgeControls, withoutCodeMarks } from './render-wiki-diagrams.mjs';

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
/** Prints a page's content with every renamed id under its new name: on its element, in the id lists of this page, in a link of this page to it and in a link to a renamed id of another page of the Wiki. A link is read as a browser reads it: the fragment after the first `#`, percent-decoded; the path before a query. Called by {@link renderWikiPages} for each page with the renames of all pages. @example withRenamedContentIds({ path: 'index.html', contentHtml: '<h2 id="qa-form">The form</h2><a href="#qa-form">up</a>' }, new Map([['index.html', new Map([['qa-form', 'page-qa-form']])]])) // => '<h2 id="page-qa-form">The form</h2><a href="#page-qa-form">up</a>' */
const withRenamedContentIds = (page, renamesByPage) => {
  const ownRenames = renamesByPage.get(page.path);
  /** The page of the Wiki the part of a link before its fragment names from this page; this page for a link without a path. A query is no part of the path. */
  const linkedPage = beforeFragment => {
    const [path] = beforeFragment.split('?');
    return path === '' ? page.path : posix.normalize(posix.join(posix.dirname(page.path), writtenPart(path)));
  };
  /** Whether a link can lead to an id of a page of this Wiki: it has a fragment and is written relative to its page. */
  const isLinkToAnId = address => address.includes('#') && !ABSOLUTE_ADDRESS.test(address);
  /** A link's address with its fragment renamed, when the address names this page or another page of the Wiki and that page renamed the fragment's id. */
  const renamedLink = address => {
    if (!isLinkToAnId(address)) return address;
    const fragmentStart = address.indexOf('#'), beforeFragment = address.slice(0, fragmentStart);
    const renamed = renamesByPage.get(linkedPage(beforeFragment))?.get(writtenPart(address.slice(fragmentStart + 1)));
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
const browserAddressText = value => withoutAddressEdgeControls(browserText(value)).replace(/[\t\n\r]/g, '');
/** Gives an address attribute the static page's VS Code fallback when a browser reads it as one of Codebook's editor addresses; every other address keeps its text. Called by {@link withStaticEditorAddresses}. @example staticEditorAddress('CURSOR://LastStance.Codebook/source?path=a.ts') // => 'vscode://laststance.codebook/source?path=a.ts' */
const staticEditorAddress = (written, unchanged) => {
  const read = browserAddressText(written), match = CODEBOOK_EDITOR_ADDRESS.exec(read);
  return match ? `${STATIC_EDITOR_ADDRESS_START}${read.slice(match[0].length)}` : unchanged;
};
/** Publishes every Codebook editor address of article markup under the static page's VS Code fallback, leaving relative, web and mail addresses and the text around tags alone. The written value is read once as a browser reads it before this rewrite; a changed value is printed escaped. Called by {@link renderWikiPages} before diagrams replace their slots. @example withStaticEditorAddresses('<a href="devin://laststance.codebook/source?path=a.ts">a</a>') // => '<a href="vscode://laststance.codebook/source?path=a.ts">a</a>' */
const withStaticEditorAddresses = contentHtml => withAttributeValues(contentHtml, (name, value, written) => ['href', 'src', 'cite'].includes(name) ? staticEditorAddress(written, value) : value);
/** Keeps generated files and source references within relative repository paths. @example safePath('../outside') // false */
const safePath = value => typeof value === 'string' && value !== '' && !isAbsolute(value) && !/[\\\x00-\x1f?#:]/.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..');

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
 * Refuses a manifest whose `generated.at` is missing or is no real ISO 8601 date ({@link isGeneratedTime}), because every page's header shows that date as "Indexed": a manifest that named the time under another key published each page as "Indexed Unknown" (Cycle 0140, Cursor's Wiki wrote `generatedAt`).
 * Called by {@link renderWikiPages} after {@link validatePages}, so `--render-only` and publication both refuse before any page is written.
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
export const publishedManifestIn = outputDirectory => readFile(join(outputDirectory, 'codebook-wiki.json'), 'utf8').then(JSON.parse).catch(() => undefined);
/**
 * Refuses an update whose `generated.at` is not later than the published Wiki's: `prepareWikiStage` copies the published manifest into the candidate, so a candidate whose agent kept that time would publish its new pages under the previous Indexed date (Cycle 0141 /ship review).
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
/** The elements an article must not hold, matched whole by name, also in a closing tag. Read by {@link requireArticleElements}. */
const UNWANTED_ELEMENT = /<\/?(html|head|body|main|article|form|script|style|iframe|object|embed|base|meta|link|title|h1|textarea|xmp|noembed|noframes|plaintext|noscript|template|select|frame|frameset)(?![\w-])/i;
/** Whether a value is text with something in it. Called by the checks of {@link validatePages}. @example isFilledText(' ') // => false */
const isFilledText = value => typeof value === 'string' && value.trim() !== '';
/** Refuses an element that makes a page's content a document, a form, a script or a drawing of its own. Called by {@link validatePage}. */
function requireArticleElements(page) {
  // Catch accidental old-page reuse; authored article HTML is not an untrusted-HTML sanitization API.
  // The content is read as raw text on purpose, here and for authored SVG: a comment or an attribute value that only shows one of these tags is refused too (escaped text, `&lt;form&gt;`, is not). Read so, the check can only refuse too much; one that skipped comments would miss an element wherever it took a place for a comment that a browser does not.
  // A name is matched whole: a custom element whose name starts with one of them and a hyphen (`<link-card>`) is another element.
  // With them are refused the elements whose content a browser reads as text (`textarea`, `xmp`, `noembed`, `noframes`, `plaintext`, and `noscript` on a page that runs a script, as the reader's does), keeps out of the document (`template`), parses by rules of its own (`select`) or drops (`frame`, `frameset`): an article needs none of them, the publisher would read tags and ids in their content that a browser does not, and one that is never closed takes the reader's own form, rail and script with it.
  // The refusal names the first such element it found, so the agent can search a long page for it, also inside a comment or an attribute value.
  const unwanted = UNWANTED_ELEMENT.exec(page.contentHtml);
  if (unwanted) throw new Error(`Wiki page ${page.path} must contain article sections, not a document, form or script: it holds <${unwanted[1].toLowerCase()}>.`);
  if (/<\/?svg(?![\w-])/i.test(page.contentHtml)) throw new Error(`Wiki page ${page.path} must use diagram records and figure slots instead of authored SVG.`);
}
/** Refuses content that a browser would read otherwise than the publisher, that is not balanced, or that runs something. Called by {@link validatePage}. */
function requireReadableContent(page) {
  // A page is published only when every `<` of its content begins something the publisher reads exactly as a browser does; otherwise the two would not agree on the page's tags and ids, and markup that never ends would take the reader's own controls with it. The reading is linear in the content's size, so it runs before any check that reads tags by a pattern.
  const unread = unreadMarkupOf(page.contentHtml);
  // A browser reads everything after a comment that never ends as comment: the rest of the article and, after it, the reader's question form, rail and script. Every comment read exactly ends, so the first place not read exactly is such a comment when it starts one.
  if (unread?.startsWith('<!--')) throw new Error(`Wiki page ${page.path} has a comment that never ends; close it with -->.`);
  if (unread !== undefined) throw new Error(`Wiki page ${page.path} has markup the publisher cannot read exactly as a browser does; write a < of the text as &lt;, close every tag and every quotation mark, quote an attribute value, name an attribute once and write an id as plain text, with & as &amp;; it starts: ${unread}`);
  // The content is one balanced piece of the page: what it opens it closes, so nothing of it reaches the reader's own form, rail and layout around it.
  // The content runs no script of its own, on the reader's origin or opened from disk: no event attribute, and no address of a scheme a browser runs (`javascript:`) or that leads elsewhere than a page, the web, mail or the editor.
  const clause = unbalancedClauseOf(page.contentHtml) ?? scriptingClauseOf(page.contentHtml);
  if (clause !== undefined) throw new Error(`Wiki page ${page.path} ${clause}`);
}
/** Refuses an outline entry without a label, with an anchor used before, or with one the article does not have. Called by {@link validatePage}. */
function requireOutlineAnchors(page) {
  // An outline entry names an anchor of its page: an id an element of the content really carries, not one a code example or a comment only shows.
  const anchors = new Set(), contentIds = contentIdsOf(page.contentHtml);
  const isAnchor = id => typeof id === 'string' && /^[A-Za-z][\w-]*$/.test(id) && !anchors.has(id) && contentIds.has(id);
  for (const entry of page.outline) {
    if (!isAnchor(entry?.id) || !isFilledText(entry.label)) throw new Error(`Wiki page ${page.path} has an invalid or missing outline anchor.`);
    anchors.add(entry.id);
  }
}
/** Whether a path names a page inside the Wiki folder. Called by {@link validatePage}. @example isPagePath('parts/cache.html') // => true */
const isPagePath = path => safePath(path) && path.endsWith('.html');
/** Checks one page of the reader data. Called by {@link validatePages}. @param paths - The paths of the pages before it, to which its own is added. */
function validatePage(page, paths) {
  if (!isPagePath(page?.path) || paths.has(page.path)) throw new Error('Wiki page paths must be distinct relative HTML paths.');
  paths.add(page.path);
  if (![page.title, page.section, page.contentHtml].every(isFilledText)) throw new Error(`Wiki page ${page.path} needs title, section and contentHtml.`);
  requireArticleElements(page);
  requireReadableContent(page);
  if (!Array.isArray(page.sources) || !page.sources.length || !Array.isArray(page.outline)) throw new Error(`Wiki page ${page.path} needs source references and an outline.`);
  requireOutlineAnchors(page);
}
/** Refuses a page whose `parent` is missing, lies in another section or leads back to the page. Called by {@link validatePages}. */
function requireParents(page, pages) {
  const visited = new Set([page.path]);
  for (let parent = page.parent; parent !== undefined;) {
    const ancestor = pages.find(candidate => candidate.path === parent);
    if (!ancestor || visited.has(parent) || ancestor.section !== page.section) throw new Error(`Wiki page ${page.path} has a missing, cyclic or cross-section parent.`);
    visited.add(parent); parent = ancestor.parent;
  }
}
/** Checks agent-authored reader data before {@link renderWikiPages} creates any page. @example validatePages({ readerVersion: 2, pages }) */
function validatePages(manifest) {
  if (manifest.readerVersion !== READER_VERSION) throw new Error('This Wiki stage needs readerVersion: 2 and semantic diagram records. Read the installed Codebook skill before publishing.');
  if (!Array.isArray(manifest.pages) || !manifest.pages.length || manifest.pages.length > MAX_PAGES) throw new Error('The Wiki needs 1–256 semantic pages.');
  const paths = new Set();
  for (const page of manifest.pages) validatePage(page, paths);
  if (!paths.has('index.html')) throw new Error('The Wiki needs an index.html overview.');
  for (const page of manifest.pages) requireParents(page, manifest.pages);
}

/** Names the shell's one inline script by its hash, as a Content-Security-Policy names a script, for the policy every published page carries in its head: that policy lets the shell's own script run and no script a page's content may carry (an event attribute, a `javascript:` address), also when the page is opened from disk, where no reader sends a policy. Under the reader its header policy holds too, and the two agree: it names the same hash and the page's own origin (`'self'`), where the reader's own script file is the one file served as script. The script holds no template field, so the template's script is the published one; the template comes with LF line endings, as a browser reads the page, so the hash is the one a browser computes and the one the reader knows (`WIKI_SHELL_SCRIPT_HASHES`) on every checkout. Called by {@link renderWikiPages} once. @throws When the shell holds another number of inline scripts, or one with a template field. @example shellScriptHashOf('<script>run()</script>') // => "'sha256-…'" */
const shellScriptHashOf = template => {
  const scripts = [...template.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, text]) => text);
  if (scripts.length !== 1 || scripts[0].includes('{{')) throw new Error('The reader shell must hold one inline script without template fields.');
  return scriptHashOf(scripts[0]);
};
/** Names an inline script by its hash, as a Content-Security-Policy does. Called by {@link shellScriptHashOf} and, for the script of a page with figures, by {@link renderWikiPages}. @example scriptHashOf('run()') // => "'sha256-…'" */
const scriptHashOf = script => `'sha256-${createHash('sha256').update(script).digest('base64')}'`;

/** Answers a rendered page the Codebook reader can open, so that a page it would refuse for good is refused here and the agent splits it instead of publishing a page nobody can read; called by {@link renderWikiPages} for each page, before anything is written. The page is counted as it can stand on disk, where the reader looks at its size: its bytes as written (UTF-8) and one byte more for each line end that no CR precedes, as a checkout with CRLF line ends (Git's `core.autocrlf` on Windows) writes each such LF as CRLF, so a committed Wiki cloned there grows by that much. @throws When the page has more than {@link PAGE_FILE_LIMIT_BYTES} bytes so counted. @example requireReadablePage('index.html', '<!doctype html>…') // => '<!doctype html>…' */
function requireReadablePage(path, pageHtml) {
  const pageBytes = Buffer.byteLength(pageHtml, 'utf8') + (pageHtml.match(/(?<!\r)\n/g)?.length ?? 0);
  if (pageBytes > PAGE_FILE_LIMIT_BYTES) throw new Error(`Wiki page ${path} renders to ${pageBytes} bytes with CRLF line ends, as a Windows checkout may hold it, more than the ${PAGE_FILE_LIMIT_BYTES} bytes (2 MiB) the Codebook reader opens; split its article into smaller pages, each with its own sources and outline, and link them from the page.`);
  return pageHtml;
}

/** The file extensions of included sources that count as application code: {@link requireCodeCoverage} refuses a Wiki that leaves such a file unexplained. Configuration, data, style and documentation files (`.json`, `.yaml`, `.css`, `.md`) are not listed, so they need no citation. */
const CODE_FILE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '.astro', '.py', '.go', '.rs', '.java', '.kt', '.kts', '.rb', '.php', '.cs', '.swift', '.c', '.cc', '.cpp', '.h', '.hpp', '.scala', '.sh']);
/** The first line of a script: a `#!` line, or the `# shellcheck shell=` line a sourced shell file carries in its place; the pattern never crosses a line end, so a second line decides nothing. Such a file without an extension (`scripts/build`) is code too. The same pattern as `isScriptFirstLine` of the extension, which a test compares. Read by {@link holdsReadableText}. */
const SCRIPT_FIRST_LINE = /^#!|^#[ \t]*shellcheck[ \t]+shell=/;
/** How many bytes {@link holdsReadableText} reads to see whether a file is a script: enough for a first line. */
const SCRIPT_FIRST_LINE_BYTES = 256;
/** How many bytes of a file {@link isText} looks at, the most a Wiki question reads of one (`WIKI_SOURCE_LIMIT_BYTES` of the extension), and how many it asks for at once. */
const QUESTION_SOURCE_LIMIT_BYTES = 1_048_576, READ_CHUNK_BYTES = 65_536;
/** The flags with which a file is opened to be read after a look at its path: read-only, never waiting (`O_NONBLOCK`: the open of a FIFO that no writer has open would wait for one for ever) and never through a link at the last name of the path (`O_NOFOLLOW`). Windows has neither flag and no FIFO in its file namespace, so only the read-only flag stays there. Read by {@link openProjectFile} and by `readRegularFile` of the publisher, which would wait with the publish lock held. */
export const READ_WITHOUT_WAITING = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
/** Whether a repository path is a script without an extension that a question can read ({@link holdsReadableText}), by its text at its real place in the project. Called by {@link markScripts} for indexed sources. @returns `false` for a path with an extension, and for a file that is missing, outside the project, unreadable or no text. @example await isScriptWithoutExtension('scripts/build', '/repo') // => true */
async function isScriptWithoutExtension(path, projectRoot) {
  const place = extname(path) === '' ? await realPlaceOf(path, projectRoot) : undefined;
  return place !== undefined && holdsReadableText(place, projectRoot, { asScript: true });
}
/** Whether the file at a real place of the project holds text a question reads ({@link isText}), through one open ({@link openProjectFile}); with `asScript` its first line must mark a script too ({@link SCRIPT_FIRST_LINE}), which is looked at before the rest is read. Called by {@link isScriptWithoutExtension} and {@link codeLeftOutOf}. @param place - The real place ({@link realPlaceOf}). @returns `false` also for a file that cannot be opened or read. @example await holdsReadableText('scripts/dw', '/repo', { asScript: true }) // => true for `#!/bin/bash` */
async function holdsReadableText(place, projectRoot, { asScript }) {
  const file = await openProjectFile(place, projectRoot);
  if (file === undefined) return false;
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(SCRIPT_FIRST_LINE_BYTES), 0, SCRIPT_FIRST_LINE_BYTES, 0);
    return (!asScript || SCRIPT_FIRST_LINE.test(buffer.toString('utf8', 0, bytesRead))) && await isText(file);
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
/** Marks each indexed source that is a script without an extension as `isScript`, on a copy, so {@link codeFilePathsOf} counts it as code; one the question box would never read ({@link isIndexablePath}: hidden, generated, named for secrets) stays unmarked and owes nothing. Called by {@link renderWikiPages} after the credential check. @example await markScripts(indexedSources, '/repo') */
async function markScripts(indexedSources, projectRoot) {
  for (const [path, source] of indexedSources) {
    if (isIndexablePath(path) && await isScriptWithoutExtension(path, projectRoot)) indexedSources.set(path, { ...source, isScript: true });
  }
}
/** How many uncovered paths the refusal of {@link requireCodeCoverage} names. */
const MAX_NAMED_UNCOVERED = 40;
/** The longest reason, in characters, a coverage exception may give. */
const MAX_EXCEPTION_REASON = 300;
/** Base names of files that can hold credentials, which a Wiki never indexes ({@link isCredentialPath}), compared case-insensitively. It is a list of names, not a proof that another file holds no secret: an environment file (`.env`, a name that starts with `.env.`, `.env-` or `.env_`, such as `.env.test`, `.env.sample` or `.env-local`, a name that ends with `.env`, `.envrc` and `.dev.vars`), a private key, key store or variables file (`.pem`, `.key`, `.p12`, `.pfx`, `.jks`, `.keystore`, `.p8`, `.ppk`, `.tfvars`, the extension alone included), an SSH private key (`id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519` and their `_sk` forms, never the `.pub` half), and the `.npmrc`, `.netrc`, `.pgpass`, `.pypirc`, `.htpasswd`, `.git-credentials`, `credentials` and `credentials.json` files. */
const CREDENTIAL_FILE_NAME = /^(?:\.env(?:[._-].*)?|.+\.env|\.envrc|\.dev\.vars|.*\.(?:pem|key|p12|pfx|jks|keystore|p8|ppk|tfvars)|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|\.npmrc|\.netrc|\.pgpass|\.pypirc|\.htpasswd|\.git-credentials|credentials(?:\.json)?)$/i;
/** A folder name whose files a Wiki never indexes ({@link isCredentialPath}): an environment folder (`.env/`), compared case-insensitively. */
const CREDENTIAL_FOLDER_NAME = /^\.env$/i;
/** Whether a repository-relative path names a file that can hold credentials: its base name matches {@link CREDENTIAL_FILE_NAME} or one of its folders matches {@link CREDENTIAL_FOLDER_NAME}. Called by {@link requireNoCredentialSources} for each indexed path and the file it resolves to, and by {@link requireNoCredentialLinks} for the paths a page's text links to. @example isCredentialPath('config/.env/db.ts') // => true @example isCredentialPath('src/env.ts') // => false */
const isCredentialPath = path => {
  const segments = path.split(/[\\/]/);
  return CREDENTIAL_FILE_NAME.test(segments.at(-1)) || segments.slice(0, -1).some(segment => CREDENTIAL_FOLDER_NAME.test(segment));
};
/** The refusal of a Wiki that indexes files that can hold credentials, by their names or the files they resolve to, naming them as given (sorted by the caller), up to {@link MAX_NAMED_UNCOVERED}. Called by {@link requireNoCredentialSources}. @example credentialRefusal(['.env.test']) // => "The Wiki's source index holds 1 file that can hold credentials: .env.test. …" */
const credentialRefusal = paths => {
  const more = paths.length > MAX_NAMED_UNCOVERED ? `, and ${paths.length - MAX_NAMED_UNCOVERED} more` : '';
  return `The Wiki's source index holds ${paths.length} file${paths.length === 1 ? '' : 's'} that can hold credentials: ${paths.slice(0, MAX_NAMED_UNCOVERED).join(', ')}${more}. Remove each from includedSources and list it under excludedPaths; a Wiki never indexes environment files, private keys or password files.`;
};
/** The number of explained code files from which {@link wikiDepthShortfallsOf} applies; a smaller repository is exempt unless its explained code files hold {@link DEPTH_MIN_EXPLAINED_LINES} lines. */
const DEPTH_MIN_EXPLAINED_FILES = 12;
/** The number of lines, in total over the explained code files, from which {@link wikiDepthShortfallsOf} applies even below {@link DEPTH_MIN_EXPLAINED_FILES} files. Why: Cycle 0123 found P06 (a Chrome extension of 7 code files holding 4,424 lines) whose Wikis both hosts published below every floor, because 7 files were exempt; 1,200 lines is 12 files of about 100 lines. */
const DEPTH_MIN_EXPLAINED_LINES = 1200;
/** The fewest pages with a `parent` (a chapter tree) a Wiki needs once {@link wikiDepthShortfallsOf} applies. */
const DEPTH_MIN_CHILD_PAGES = 2;
/** The Wiki needs at least one page for this many explained code files (rounded up) once {@link wikiDepthShortfallsOf} applies. */
const DEPTH_FILES_PER_PAGE = 8;
/** The weighted characters of counted explanation ({@link countedTextOf}) a Wiki needs for each explained code file. */
const DEPTH_TEXT_PER_FILE = 400;
/** The cap, in characters, on the total counted explanation {@link wikiDepthShortfallsOf} requires (reached at 150 explained files). */
const DEPTH_MAX_REQUIRED_TEXT = 60_000;
/** The cap on the pages {@link wikiDepthShortfallsOf} requires: past 240 explained files the page floor stays at a DeepWiki-sized chapter tree (DeepWiki gives TanStack/query, 2,498 code files, 47 pages) instead of one page per 8 files up to {@link MAX_PAGES}. */
const DEPTH_MAX_REQUIRED_PAGES = 30;
/** The fewest weighted characters of counted explanation ({@link countedTextOf}) any single page may have once {@link wikiDepthShortfallsOf} applies. */
const DEPTH_MIN_PAGE_TEXT = 1200;
/** A sentence form ({@link sentenceFormOf}) used this many times across a Wiki is template text: only its first use counts as explanation. */
const DEPTH_REPEATED_SENTENCE_USES = 3;
/** A sentence of at least this many words, nearly all of them names (identifiers, paths, file names), is a list of names, not explanation. */
const DEPTH_LIST_MIN_WORDS = 4;
/** The share of names among a sentence's words from which {@link isNameList} reads it as a list of names. */
const DEPTH_LIST_NAME_SHARE = 0.6;
/** A sentence of at least this many weighted characters that appears word for word in a source the page cites is copied text, not explanation. */
const DEPTH_MIN_COPIED_TEXT = 40;
/** How many of the thinnest pages the depth refusal names. */
const DEPTH_MAX_NAMED_PAGES = 10;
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
/** Whether a parsed URL is a canonical Codebook `/source` link with a non-empty query for code coverage counting. */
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
/** Reads the parameters (`root`, `path`, `line`, `sha256`) of every editor source address ({@link sourceQueryOf}) in an `href` attribute of authored HTML; a comment, escaped text and any other attribute name no link, and character references in the value are read as a browser reads them ({@link withAttributeValues}). Called by {@link verifiedInlinePathsOf}. @example inlineSourceLinksOf('<a href="vscode://laststance.codebook/source?path=a.ts&amp;line=1">a</a>') // => [{ root: undefined, path: 'a.ts', line: '1', sha256: undefined }] */
export function inlineSourceLinksOf(contentHtml) {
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
/** Whether an inline link's `line` is a whole number from 1, written as digits. Called by {@link namesIndexedSource}. @example hasWholeLine({ line: '12' }) // => true */
const hasWholeLine = link => /^[1-9]\d{0,15}$/.test(link.line ?? '');
/** Whether an inline link names the project root, an indexed source with that source's hash and a whole line, as the editor's URI handler needs them to open the file; the line's range is checked by the caller. Called by {@link verifiedInlinePathsOf}. @example namesIndexedSource({ root: '/repo', path: 'a.ts', line: '1', sha256 }, { path: 'a.ts', sha256 }, '/repo') // => true */
const namesIndexedSource = (link, source, projectRoot) => Boolean(source) && link.root === projectRoot && link.sha256 === source.sha256 && hasWholeLine(link);
/** Collects the paths of the inline editor source links that count as citations: the link names an indexed source with that source's indexed hash, a positive integer line within the file and the project root. A link that fails one of these does not count, so the file shows as uncovered. Called by {@link renderWikiPages} before {@link requireCodeCoverage}. @param manifest - The manifest's pages. @param indexedSources - The included sources by path. @param projectRoot - The project root the page sources are validated against. @param lineCountOf - Answers a source's line count. @returns The set of paths a valid inline link cites. @example await verifiedInlinePathsOf(manifest, indexedSources, '/repo', async () => 10) // => Set { 'a.ts' } */
async function verifiedInlinePathsOf(manifest, indexedSources, projectRoot, lineCountOf) {
  const verified = new Set();
  for (const page of manifest.pages) {
    for (const link of inlineSourceLinksOf(page.contentHtml)) {
      const source = indexedSources.get(link.path);
      // A link counts only when it would open the indexed file at an existing line.
      if (!namesIndexedSource(link, source, projectRoot)) continue;
      if (Number(link.line) <= await lineCountOf(source)) verified.add(link.path);
    }
  }
  return verified;
}
/** Collects every source path a Wiki cites: page source lists, diagram node and edge sources, and the paths the caller has verified itself: those of the drawn figures and of the inline links. Called by {@link requireCodeCoverage}. @example citedPathsOf(manifest, new Set(['b.ts'])) // => Set { 'src/a.ts', 'b.ts' } */
function citedPathsOf(manifest, otherPaths) {
  const references = manifest.pages.flatMap(page => [
    ...page.sources,
    ...(page.diagrams ?? []).flatMap(diagram => [...diagram.nodes, ...diagram.edges].flatMap(element => element.sources)),
  ]);
  return new Set([...references.map(reference => reference.path), ...otherPaths]);
}
/** Tells whether a coverage exception covers a file: the exception names it, or names a folder (ending with `/`) that holds it. Called by {@link requireCodeCoverage}. @example isExceptionFor({ path: 'gen/' }, 'gen/api.ts') // => true */
const isExceptionFor = (entry, path) => entry.path.endsWith('/') ? path.startsWith(entry.path) : path === entry.path;
/** Refuses a malformed, repeated or stale entry of the manifest's `coverageExceptions`. Called by {@link requireCodeCoverage}. @throws With a sentence that names the entry's path. @example requireValidExceptions([{ path: 'gen/', reason: 'Generated.' }], ['gen/api.ts']) */
function requireValidExceptions(exceptions, codeFiles) {
  if (!Array.isArray(exceptions)) throw new Error('coverageExceptions must be an array of { path, reason } entries.');
  const seen = new Set();
  for (const entry of exceptions) requireValidException(entry, seen, codeFiles);
}
/** An exception's path without the `/` that marks a folder, as {@link safePath} checks it; any other value as given. Called by {@link requireValidException}. @example folderlessPathOf({ path: 'gen/' }) // => 'gen' */
const folderlessPathOf = entry => (typeof entry?.path === 'string' && entry.path.endsWith('/') ? entry.path.slice(0, -1) : entry?.path);
/** Whether an exception gives a reason of 1 to {@link MAX_EXCEPTION_REASON} characters, spaces around it aside. Called by {@link requireValidException}. @example hasValidReason({ reason: 'Generated.' }) // => true */
const hasValidReason = entry => typeof entry.reason === 'string' && Boolean(entry.reason.trim()) && entry.reason.trim().length <= MAX_EXCEPTION_REASON;
/** Refuses one malformed, repeated or stale `coverageExceptions` entry, recording its path in `seen`. Called by {@link requireValidExceptions} for each entry in order. @throws With a sentence that names the entry's path. @example requireValidException({ path: 'gen/', reason: 'Generated.' }, new Set(), ['gen/api.ts']) */
function requireValidException(entry, seen, codeFiles) {
  if (!safePath(folderlessPathOf(entry))) throw new Error('A coverage exception needs a relative path of an included code file, or of a folder ending with /.');
  if (!hasValidReason(entry)) throw new Error(`The coverage exception for ${entry.path} needs a reason of 1–${MAX_EXCEPTION_REASON} characters saying why that code needs no explanation.`);
  if (seen.has(entry.path)) throw new Error(`The coverage exception for ${entry.path} is listed twice.`);
  seen.add(entry.path);
  if (!codeFiles.some(path => isExceptionFor(entry, path))) throw new Error(`The coverage exception for ${entry.path} matches no included code file; remove it.`);
}
/** Lists the included sources that count as application code, by {@link CODE_FILE_EXTENSIONS} or as a script without an extension ({@link markScripts}). Called by {@link requireCodeCoverage} and {@link explainedCodeFilesOf}. @example codeFilePathsOf(new Map([['a.ts', {}], ['b.json', {}]])) // => ['a.ts'] */
const codeFilePathsOf = indexedSources => [...indexedSources].filter(([path, source]) => source.isScript || CODE_FILE_EXTENSIONS.has(extname(path).toLowerCase())).map(([path]) => path);
/** The explained code files of a Wiki: included code files ({@link codeFilePathsOf}) that no entry of the manifest's `coverageExceptions` covers. Called by {@link wikiDepthShortfallsOf} and {@link workspaceShortfallsOf}, so a file the Wiki explicitly leaves unexplained owes neither depth nor a sentence about its imports. @example explainedCodeFilesOf({ coverageExceptions: [{ path: 'gen/', reason: 'generated' }] }, new Map([['gen/a.ts', {}], ['b.ts', {}]])) // => ['b.ts'] */
const explainedCodeFilesOf = (manifest, indexedSources) => codeFilePathsOf(indexedSources).filter(path => !(manifest.coverageExceptions ?? []).some(entry => isExceptionFor(entry, path)));
/** The tags of inline elements, which a reader sees joined to the text beside them: `<code>QueryCache</code>.` reads `QueryCache.`. A tag ends at the first `>` outside its quoted attribute values. */
const INLINE_TAG = /<\/?(?:a|abbr|b|bdi|bdo|cite|code|data|dfn|em|i|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
/** Reads a page's article as plain text: comments removed, inline tags ({@link INLINE_TAG}) removed with nothing in their place and other tags replaced by a space (a tag ends at the first `>` outside its quoted attribute values, as {@link validatePages} guarantees every quotation mark is closed), the common entities and numeric character references decoded (each to one character), whitespace runs collapsed. Called by {@link articleSentencesOf}. @example articleTextOf('<p>a &amp; <code>b</code>.</p>') // => 'a & b.' */
export const articleTextOf = contentHtml => contentHtml.replace(/<!--[\s\S]*?-->/g, ' ').replace(INLINE_TAG, '').replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, ' ').replace(/&#(x[0-9a-f]+|\d+);/gi, (match, code) => { const point = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code); return point <= 0x10ffff ? String.fromCodePoint(point) : match; }).replaceAll('&nbsp;', '\u00a0').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&').replace(/\s+/g, ' ').trim();
/** Matches the characters that carry about twice the content of a Latin one: Han ideographs, Hiragana, Katakana (halfwidth U+FF66–U+FF9F excluded), Hangul, the content-carrying Japanese marks of the Common script (U+30FC, U+30FB, U+3001, U+3002) and the fullwidth forms U+FF01–U+FF60. */
const DOUBLE_WEIGHT_CHARACTER = /(?![\uFF66-\uFF9F])[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u30FC\u30FB\u3001\u3002\uFF01-\uFF60]/u;
/** Matches the invisible format characters (Unicode category Cf, such as the zero-width space U+200B), which a reader never sees. Called by {@link characterWeightOf}. */
const FORMAT_CHARACTER = /\p{Cf}/u;
/** The weight of one character in English-equivalent characters: 0 for a format character ({@link FORMAT_CHARACTER}), 2 for a CJK or fullwidth one ({@link DOUBLE_WEIGHT_CHARACTER}), 1 for any other. Called by {@link textWeightOf}. @example characterWeightOf('日') // => 2 */
const characterWeightOf = character => (FORMAT_CHARACTER.test(character) ? 0 : DOUBLE_WEIGHT_CHARACTER.test(character) ? 2 : 1);
/** Measures text in English-equivalent characters, each code point by {@link characterWeightOf}: CJK and fullwidth characters count 2, invisible format characters 0, any other 1. Called by {@link depthShortfallsOf} so a Japanese Wiki is held to the same depth as an English one. @example textWeightOf('ab日本') // => 6 */
export const textWeightOf = text => [...text].reduce((sum, character) => sum + characterWeightOf(character), 0);
/** A private-use character standing for the end of a block element while a page is read as sentences; no article text holds it. */
const BLOCK_END_MARK = '';
/** The end tags (and the line break) that end a sentence as a reader sees the page: a paragraph, list item or list, heading, table cell, row or table, definition, caption, summary, preformatted block, quotation, or a division or section. */
export const BLOCK_END = /<\/(?:p|li|ul|ol|dl|h[1-6]|td|th|tr|table|dt|dd|caption|figcaption|summary|details|pre|blockquote|div|section|article|aside|header|footer|nav|figure)\s*>|<br\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
/** Where a sentence ends in plain text: at the end of a block, after sentence punctuation before a space, or after `。`. */
const SENTENCE_END = new RegExp(`\\s*${BLOCK_END_MARK}\\s*|(?<=[.!?])\\s+|(?<=。)`);
/** Splits plain text into its sentences, runs of white space as one space, so padding is no text. Called by {@link articleSentencesOf} and, for the texts of a page's drawn figures, by {@link countedTextOf}. @example plainSentencesOf('One.   Two') // => ['One.', 'Two'] */
const plainSentencesOf = text => text.replace(/\s+/g, ' ').split(SENTENCE_END).map(sentence => sentence.trim()).filter(Boolean);
/** Splits a page's article into the sentences a reader sees: a block end ({@link BLOCK_END}) or sentence punctuation (`.`, `!`, `?` before a space, or `。`) ends a sentence; comments, tags and character references are read as {@link articleTextOf} reads them. Called by {@link countedTextOf}. @example articleSentencesOf('<p>One. Two</p><li>Three</li>') // => ['One.', 'Two', 'Three'] */
const articleSentencesOf = contentHtml => plainSentencesOf(articleTextOf(contentHtml.replace(/<!--[\s\S]*?-->/g, ' ').replace(BLOCK_END, ` ${BLOCK_END_MARK} `)));
/** The form of a sentence that template text repeats: paths, file names, code names (camelCase, PascalCase with a second capital, snake_case) and numbers each read as one placeholder, letters lowercased, spaces collapsed. A path or file name is a run of ASCII name characters, so a Japanese sentence that names a path keeps its own words; each pattern starts only where its run starts, so a long run is read once. Called by {@link countedTextOf}. @example sentenceFormOf('Reading src/a.ts as QueryClient 2.') // => 'reading p as i n.' */
export const sentenceFormOf = sentence => sentence.replace(/(?<![\w.@$~:-])[\w.@$~:-]*[/\\][\w./\\@$~:-]*/g, 'P').replace(/(?<![\w.-])[\w.-]+\.[A-Za-z]{1,6}\b/g, 'F').replace(/(?<![\w$])[A-Za-z_$][\w$]*/g, word => (isCodeName(word) ? 'I' : word)).replace(/\d+(?:[.,]\d+)*/g, 'N').toLowerCase().replace(/\s+/g, ' ');
/** Whether a word is a code name: letters, digits, `_` or `$`, starting with a letter, `_` or `$`, with a capital, `_` or `$` after its first character (camelCase, PascalCase with a second capital, snake_case). Checked in two linear tests, so a long run is read once. Called by {@link sentenceFormOf} and {@link isNameWord}. @example isCodeName('QueryClient') // => true */
const isCodeName = word => /^[A-Za-z_$][\w$]*$/.test(word) && /[A-Z_$]/.test(word.slice(1));
/** Whether a word is a name rather than prose: a path or file name (it holds `/`, or a `.` followed by a letter), a code name ({@link isCodeName}), or a call such as `fetch()`. Called by {@link isNameList}. @example isNameWord('src/a.ts') // => true */
const isNameWord = word => /^[\w$@.-]*\/[\w$@./:-]*\w$/.test(word) || /^[\w$@-]*\.[A-Za-z][\w$@./:-]*$/.test(word) || isCodeName(word) || /^[\w$]+\(\)$/.test(word);
/** Whether a sentence is a list of names (identifiers, paths, file names, calls) rather than explanation: at least {@link DEPTH_LIST_MIN_WORDS} words, of which at least {@link DEPTH_LIST_NAME_SHARE} are names ({@link isNameWord}); a word's surrounding brackets, quotes and punctuation are removed, except the `()` of a call. Called by {@link sentenceKindOf}. @example isNameList('IsServerValue 、 isServer 、 environmentManager 、 FocusManager') // => true */
const isNameList = sentence => {
  // A call keeps its "()"; any other closing bracket or punctuation at a word's end is removed.
  const words = sentence.split(/[\s、,，;；]+/).map(word => word.replace(/^[(["'`「]+/, '').replace(/[\]"'`」:：.,。]+$/, '').replace(/(?<!\()\)+$/, '').replace(/[\]"'`」:：.,。]+$/, '')).filter(Boolean);
  return words.length >= DEPTH_LIST_MIN_WORDS && words.filter(isNameWord).length / words.length >= DEPTH_LIST_NAME_SHARE;
};
/** A source file's text as prose can quote it: comment markers at line starts and backticks removed, spaces collapsed. Called by the cited-text reader of {@link renderWikiPages}. @example quotableSourceTextOf([' * A `Query` runs.', ' *\/']) // => 'A Query runs. ' */
const quotableSourceTextOf = lines => lines.map(line => line.replace(/^\s*(?:\/\*\*?|\*\/|\*|\/\/+|#)\s?/, '')).join(' ').replace(/[`*]/g, '').replace(/\s+/g, ' ');
/** Whether a sentence of at least {@link DEPTH_MIN_COPIED_TEXT} weighted characters appears word for word in one of the page's cited sources ({@link quotableSourceTextOf}). Called by {@link sentenceKindOf}. @example isCopiedText('A QueryObserver watches a single query in the QueryCache.', ['/** A QueryObserver watches a single query in the QueryCache. *\/']) // => true */
const isCopiedText = (sentence, citedTexts) => textWeightOf(sentence) >= DEPTH_MIN_COPIED_TEXT && citedTexts.some(text => text.includes(sentence.replace(/[`*]/g, '').replace(/\s+/g, ' ')));
/** Which measure a sentence adds to: `listed` for a list of names ({@link isNameList}), `repeated` for a later use of a form used {@link DEPTH_REPEATED_SENTENCE_USES} or more times (its first use counts), `copied` for text copied from a cited source ({@link isCopiedText}), else `length`, the counted explanation. Called by {@link countedTextOf} for each sentence in page order; `counted` records the repeated forms whose first use has been counted. @param form - The sentence's form ({@link sentenceFormOf}). @example sentenceKindOf('Prose.', 'prose.', { uses: new Map(), counted: new Set(), citedTexts: [] }) // => 'length' */
function sentenceKindOf(sentence, form, { uses, counted, citedTexts }) {
  if (isNameList(sentence)) return 'listed';
  // Template text: only the first counted use of a form used three or more times counts; a copied use does not take that place.
  const isTemplate = uses.get(form) >= DEPTH_REPEATED_SENTENCE_USES;
  if (isTemplate && counted.has(form)) return 'repeated';
  if (isCopiedText(sentence, citedTexts)) return 'copied';
  if (isTemplate) counted.add(form);
  return 'length';
}
/** Measures each page's counted explanation in weighted characters ({@link textWeightOf}): its sentences ({@link articleSentencesOf}) and those of its drawn figures, except lists of names, later uses of a sentence form the Wiki repeats {@link DEPTH_REPEATED_SENTENCE_USES} or more times, and text copied from the page's cited sources; those are measured apart. Called by {@link depthShortfallsOf}. @param pages - The manifest's pages. @param pageTexts - `citedTextsOf` answers a page's cited sources as quotable text ({@link quotableSourceTextOf}), `figureTextsOf` the texts of its drawn figures. @returns One `{ path, length, repeated, listed, copied }` per page, `length` the counted explanation. @example countedTextOf(manifest.pages, { citedTextsOf: () => [], figureTextsOf: () => [] }) // => [{ path: 'index.html', length: 1500, repeated: 0, listed: 0, copied: 0 }] */
function countedTextOf(pages, { citedTextsOf, figureTextsOf }) {
  // Each sentence with its form, read once.
  const sentencesByPage = pages.map(page => [...articleSentencesOf(page.contentHtml), ...figureTextsOf(page).flatMap(plainSentencesOf)].map(sentence => ({ sentence, form: sentenceFormOf(sentence) })));
  const uses = new Map();
  for (const { form } of sentencesByPage.flat()) uses.set(form, (uses.get(form) ?? 0) + 1);
  const counted = new Set();
  return pages.map((page, index) => {
    const measure = { path: page.path, length: 0, repeated: 0, listed: 0, copied: 0 };
    const context = { uses, counted, citedTexts: citedTextsOf(page) };
    for (const { sentence, form } of sentencesByPage[index]) measure[sentenceKindOf(sentence, form, context)] += textWeightOf(sentence);
    return measure;
  });
}
/** The text a measured page or Wiki did not count, as a clause: repeated sentences, lists of names and copied text with their weighted characters; empty when everything counted. Called by {@link thinnestPagesOf} and {@link textShortfallsOf}. @example uncountedClauseOf({ repeated: 900, listed: 0, copied: 40 }) // => '; not counted: 900 in repeated sentences, 40 copied from cited sources' */
const uncountedClauseOf = ({ repeated, listed, copied }) => {
  const parts = [repeated && `${repeated} in repeated sentences`, listed && `${listed} in lists of names`, copied && `${copied} copied from cited sources`].filter(Boolean);
  return parts.length ? `; not counted: ${parts.join(', ')}` : '';
};
/** Names up to {@link DEPTH_MAX_NAMED_PAGES} of the thinnest pages with their counted explanation and what did not count. Called by {@link depthShortfallsOf}. @example thinnestPagesOf([{ path: 'a.html', length: 9, repeated: 0, listed: 0, copied: 0 }]) // => 'a.html (9 characters)' */
const thinnestPagesOf = measured => [...measured].sort((a, b) => a.length - b.length || a.path.localeCompare(b.path)).slice(0, DEPTH_MAX_NAMED_PAGES).map(page => `${page.path} (${page.length} characters${uncountedClauseOf(page)})`).join(', ');
/** Whether a page draws at least one figure: a flow or sequence diagram, or a figure of an Explainer Pattern. A figure only a newer Codebook draws counts too, so an update with this one does not ask for a second beside it. Called by {@link structureShortfallsOf}. @example hasFigure({ diagrams: [], explainers: { version: 1, records: [{ id: 'tour' }] } }) // => true @example hasFigure({ diagrams: [] }) // => false */
const hasFigure = page => Boolean(page.diagrams?.length || page.explainers?.records?.length);
/** Answers the failure sentences about the page tree: child pages, page count and pages without a figure. DeepWiki draws on every page, so one figure of any kind is the floor of each page; beyond it no number is asked for. An update is asked for the pages it writes anew alone: a Wiki published before this rule holds pages without one. Called by {@link depthShortfallsOf}. @example structureShortfallsOf(manifest.pages, 12, writtenBy(manifest, undefined)) // => [] */
function structureShortfallsOf(pages, explainedCount, written) {
  const children = pages.filter(page => page.parent).length;
  // Past 240 explained files the floor stays at DEPTH_MAX_REQUIRED_PAGES, as the text total stays at DEPTH_MAX_REQUIRED_TEXT.
  const neededPages = Math.min(Math.ceil(explainedCount / DEPTH_FILES_PER_PAGE), DEPTH_MAX_REQUIRED_PAGES);
  const bare = pages.filter(page => written.isAnew(page) && !hasFigure(page)).map(page => page.path);
  const shortfalls = [];
  if (children < DEPTH_MIN_CHILD_PAGES) shortfalls.push(`The Wiki has ${children} pages with a parent but needs at least ${DEPTH_MIN_CHILD_PAGES}: add child pages under subsystem chapters for their modules and flows.`);
  if (pages.length < neededPages) shortfalls.push(`The Wiki has ${pages.length} pages but needs at least ${neededPages} for ${explainedCount} explained code files (about one page per ${DEPTH_FILES_PER_PAGE} files, up to ${DEPTH_MAX_REQUIRED_PAGES}): split the large chapters by module and flow.`);
  if (bare.length) shortfalls.push(`${bare.length} page${bare.length === 1 ? ' has' : 's have'} no figure but every page needs at least one: write down the question each page answers and draw what answers it soonest, a flow or sequence diagram or an Explainer Pattern of references/explainer-patterns.md, on ${bare.slice(0, DEPTH_MAX_NAMED_PAGES).join(', ')}${bare.length > DEPTH_MAX_NAMED_PAGES ? ` and ${bare.length - DEPTH_MAX_NAMED_PAGES} more` : ''}.`);
  return shortfalls;
}
/** Answers the failure sentences about the explanation: the total and the stub pages, in weighted characters of counted explanation ({@link countedTextOf}), each naming what did not count. A stub that an update leaves as it was published is not asked for. Called by {@link depthShortfallsOf}. @example textShortfallsOf(measured, 12, new Set(['a.html'])) // => [] */
function textShortfallsOf(measured, explainedCount, anewPaths) {
  const sum = key => measured.reduce((total, page) => total + page[key], 0);
  const total = sum('length');
  const uncounted = uncountedClauseOf({ repeated: sum('repeated'), listed: sum('listed'), copied: sum('copied') });
  const neededText = Math.min(DEPTH_TEXT_PER_FILE * explainedCount, DEPTH_MAX_REQUIRED_TEXT);
  const stubs = measured.filter(page => anewPaths.has(page.path) && page.length < DEPTH_MIN_PAGE_TEXT);
  const shortfalls = [];
  if (total < neededText) shortfalls.push(`The Wiki has ${total} characters of explanation (CJK characters counted twice${uncounted}) but needs at least ${neededText} for ${explainedCount} explained code files: answer more of a newcomer's questions there (a branch, a limit, a failure the page leaves out), not one more general section on every page, starting with the thinnest pages: ${thinnestPagesOf(measured)}.`);
  if (stubs.length) shortfalls.push(`${stubs.length} page${stubs.length === 1 ? ' has' : 's have'} fewer than ${DEPTH_MIN_PAGE_TEXT} characters of explanation (CJK characters counted twice; repeated sentences count once, lists of names and text copied from cited sources do not count): deepen ${thinnestPagesOf(stubs)}.`);
  return shortfalls;
}
/** Measures a Wiki against the depth rules and answers one sentence for each rule it fails. Called by {@link wikiDepthShortfallsOf}. @param pages - The manifest's pages. @param explainedCount - The number of explained code files. @param pageTexts - What {@link countedTextOf} reads of a page beside its article. @param written - What the candidate writes itself ({@link writtenBy}). @returns The failure sentences; empty when the Wiki is deep enough. @example depthShortfallsOf(manifest.pages, 12, { citedTextsOf: () => [], figureTextsOf: () => [] }, writtenBy(manifest, undefined)) // => [] */
function depthShortfallsOf(pages, explainedCount, pageTexts, written) {
  const anewPaths = new Set(pages.filter(written.isAnew).map(page => page.path));
  return [...structureShortfallsOf(pages, explainedCount, written), ...textShortfallsOf(countedTextOf(pages, pageTexts), explainedCount, anewPaths)];
}
/** The number of lines of a text: its text split on `\n` (CRLF read as LF), a final line without a newline counted, an empty text 0. Called by {@link explainedLinesOf}. @example lineCountOf('a\nb') // => 2 @example lineCountOf('a\r\nb\r\n') // => 2 @example lineCountOf('') // => 0 */
const lineCountOf = text => (text === '' ? 0 : text.replace(/\r\n/g, '\n').split('\n').length - (text.endsWith('\n') ? 1 : 0));
/** The total lines of the given explained code files, read through `textOf`. Called by {@link wikiDepthShortfallsOf} for a repository below {@link DEPTH_MIN_EXPLAINED_FILES} files, to see whether it reaches {@link DEPTH_MIN_EXPLAINED_LINES}. @param paths - The explained code files ({@link explainedCodeFilesOf}). @param textOf - Reads an included source's text by path. @returns The summed line count ({@link lineCountOf}). @example await explainedLinesOf(['a.ts', 'b.ts'], textOf) // => 4424 */
async function explainedLinesOf(paths, textOf) {
  let total = 0;
  for (const path of paths) total += lineCountOf(await textOf(path));
  return total;
}
/** Whether a repository is too small for the depth rules: below both the file and the line threshold. Called by {@link wikiDepthShortfallsOf} and {@link deeplyExplainedCodeIn}. @example await isExemptFromDepth(['a.ts'], async () => 'one line') // => true */
const isExemptFromDepth = async (explained, textOf) => explained.length < DEPTH_MIN_EXPLAINED_FILES && await explainedLinesOf(explained, textOf) < DEPTH_MIN_EXPLAINED_LINES;
/** The code files a Wiki explains, told from its manifest and the files alone, or undefined for a repository the depth rules exempt. Called by the second look at the source (`second-look.mjs`), after the pages have rendered. @example await deeplyExplainedCodeIn(manifest, '/repo') // => ['src/a.ts', …] */
export async function deeplyExplainedCodeIn(manifest, projectRoot) {
  const indexedSources = new Map(manifest.includedSources.map(source => [source.path, { ...source }]));
  await markScripts(indexedSources, projectRoot);
  const explained = explainedCodeFilesOf(manifest, indexedSources);
  return await isExemptFromDepth(explained, path => readFile(join(projectRoot, path), 'utf8')) ? undefined : explained;
}
/** Measures a Wiki against the depth rules for the code it covers: from {@link DEPTH_MIN_EXPLAINED_FILES} explained code files (included code files no `coverageExceptions` entry covers), or fewer files that hold {@link DEPTH_MIN_EXPLAINED_LINES} lines in total, it needs a chapter tree, enough pages, a figure on every page ({@link hasFigure}), enough counted explanation in total (CJK counted twice; {@link countedTextOf}) and no stub page. Called by {@link requireWikiDepthAndWorkspace}, which {@link renderWikiPages} calls right after {@link requireCodeCoverage}, so a refusal comes before anything is written.
 * @param pageTexts - `citedTextsOf` answers a page's cited sources as quotable text, for the copied-text rule; `figureTextsOf` the texts of its drawn figures.
 * @param readers - `textOf` reads an included source's text by path, to count the lines of a repository below the file threshold; `automationShortfalls` answers the sentences about automation no page cites ({@link automationShortfallsOf}), asked only of a repository these rules hold for; `written` what the candidate writes itself.
 * @returns One sentence for each failed rule, naming the measured value, the required value and what to add; empty for a deep enough Wiki or a small repository (below the file threshold and below the line threshold). @example await wikiDepthShortfallsOf(manifest, indexedSources, { citedTextsOf: () => [], figureTextsOf: () => [] }, { textOf, automationShortfalls: async () => [], written }) // => [] */
async function wikiDepthShortfallsOf(manifest, indexedSources, pageTexts, { textOf, automationShortfalls, written }) {
  const explained = explainedCodeFilesOf(manifest, indexedSources);
  if (await isExemptFromDepth(explained, textOf)) return [];
  return [...depthShortfallsOf(manifest.pages, explained.length, pageTexts, written), ...await automationShortfalls()];
}
/** Where the hosts that build and test repositories keep what they run on their own: GitHub, Gitea and Forgejo Actions, CircleCI, Buildkite, Azure Pipelines, Woodpecker, Semaphore, and in the root GitLab, Travis, Drone, Cirrus, AppVeyor, Bitbucket, Google and AWS builds and Jenkins. Read by {@link automationFilesIn}. */
const AUTOMATION_PLACES = [
  ...['.github/workflows', '.gitea/workflows', '.forgejo/workflows', '.circleci', '.buildkite', '.azure-pipelines', '.woodpecker', '.semaphore'].map(folder => ({ folder, name: /\.ya?ml$/ })),
  { folder: '', name: /^(?:(?:\.gitlab-ci|\.travis|\.drone|\.woodpecker|\.cirrus|\.?appveyor|azure-pipelines|bitbucket-pipelines|cloudbuild|buildspec)\.ya?ml|Jenkinsfile)$/ },
];
/** How many automation files the refusal of {@link automationShortfallsOf} names. */
const MAX_NAMED_AUTOMATION = 10;
/** The files of a repository that say what a host runs on its own, by their places ({@link AUTOMATION_PLACES}). Only names are read. Called by {@link automationShortfallsOf}. @example await automationFilesIn('/repo') // => ['.github/workflows/test.yml'] */
export async function automationFilesIn(projectRoot) {
  const found = await Promise.all(AUTOMATION_PLACES.map(async ({ folder, name }) => {
    const names = await readdir(join(projectRoot, folder)).catch(() => []);
    return names.filter(file => name.test(file)).map(file => posix.join(folder, file));
  }));
  return found.flat().sort();
}
/**
 * Answers the failure sentence about a repository whose automation no page cites: what is linted, tested, built and published without anybody asking is a part of the repository, and it stands in configuration, which the coverage of code never asks for.
 * One cited file is enough: how much to say of the others is for the agent. An update is not asked for what no page of the published Wiki cited, so it stays about the changed source.
 * Called by {@link requireWikiDepthAndWorkspace} for a repository the depth rules hold for.
 * @param readers - `citedPathsOf` answers the paths a page cites, `projectRoot` the repository root, `written` what the candidate writes itself ({@link writtenBy}).
 * @returns One sentence, or none. @example await automationShortfallsOf(manifest, { citedPathsOf, projectRoot: '/repo', written }) // => []
 */
async function automationShortfallsOf(manifest, { citedPathsOf, projectRoot, written }) {
  const files = (await automationFilesIn(projectRoot)).filter(path => !isExcludedPath(path, manifest.excludedPaths)), cited = new Set(manifest.pages.flatMap(page => [...citedPathsOf(page)]));
  if (!files.length || files.some(path => cited.has(path))) return [];
  if (written.citedBefore && !files.some(path => written.citedBefore.has(path))) return [];
  const more = files.length > MAX_NAMED_AUTOMATION ? ` and ${files.length - MAX_NAMED_AUTOMATION} more` : '';
  return [`The Wiki does not say what runs on its own in this repository: no page cites ${files.slice(0, MAX_NAMED_AUTOMATION).join(', ')}${more}. Index these files and say in one page or section what starts each of them, what it does, and when it is skipped, with the lines that decide it.`];
}
/** On how many pages a heading, or the words beside a figure's line, are a frame instead of a fact, and how many of them, and pages of each, a refusal names. Read by {@link framesOf}. */
const FRAME_MIN_PAGES = 3, FRAME_MAX_NAMED = 10, FRAME_MAX_NAMED_PAGES = 3;
/** A heading of the two levels a reader sees as the parts of a page, with its text. Read by {@link sectionsOf}. */
const SECTION_HEADING = /<h([23])(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/h\1\s*>/gi;
/** A link with its text. Read by {@link isLinkList} and {@link sourceLabelsIn}. */
const LINK_WITH_TEXT = /<a(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/a\s*>/gi;
/** The sections of an article: each heading's text, level and id, and the HTML from it to the next heading. Called by {@link framableHeadingsOf} and {@link searchableHeadingsOf}. @example sectionsOf('<h2 id="a">One</h2><p>Text</p>') // => [{ heading: 'One', level: 2, id: 'a', body: '<p>Text</p>' }] */
const sectionsOf = contentHtml => {
  const html = contentHtml.replace(/<!--[\s\S]*?-->/g, ' '), starts = [...html.matchAll(SECTION_HEADING)];
  return starts.map((start, index) => ({ heading: articleTextOf(start[2]), level: Number(start[1]), id: [...contentIdsOf(start[0])][0], body: html.slice(start.index + start[0].length, starts[index + 1]?.index) }));
};
/** Whether a section only leads elsewhere: links make up at least half of its text and it holds no figure. Its heading names a list, as “Related chapters” does in any language, and states no fact. Called by {@link framableHeadingsOf}. @example isLinkList('<p>See also <a href="b.html">How the cache forgets</a>.</p>') // => true */
const isLinkList = body => {
  const linked = [...body.matchAll(LINK_WITH_TEXT)].reduce((sum, [, text]) => sum + textWeightOf(articleTextOf(text)), 0);
  return linked > 0 && linked * 2 >= textWeightOf(articleTextOf(body)) && !/<figure[\s>]/i.test(body);
};
/** A number that counts a part at the start of a heading, with the word before it and the sign behind it: `Part 2:`, `3.`, `第1章`. Any other number states something. Read by {@link headingFormOf}. */
const COUNTED_PART = /^(?:\p{L}+\s*)?\d+\s*(?:[:.)–—-](?=\s|$)|[：、．）章])/u;
/** What a script leaves of a heading when it fills a frame: the words without case, the title of their page and the number of a part ({@link COUNTED_PART}). Called by {@link framableHeadingsOf}. @returns The form; empty for a heading that holds nothing else. @example headingFormOf('What Page 2 is about', 'Page 2') // => 'what is about' */
const headingFormOf = (heading, title) => {
  const plain = text => withoutCodeMarks(text).toLowerCase().replace(/\s+/g, ' ').trim();
  const ownTitle = plain(title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return plain(heading).replace(new RegExp(`(?<!\\w)${ownTitle}(?!\\w)`, 'g'), ' ').trim().replace(COUNTED_PART, ' ').replace(/\s+/g, ' ').replace(/^[\s.:·–—-]+|[\s.:·–—-]+$/g, '');
};
/** The headings a reader chooses from on a page, in its article and in its outline, by their form ({@link headingFormOf}), except those above a list of links ({@link isLinkList}). Called by {@link headingShortfallsOf}. @returns A map from form to the heading as written. */
function framableHeadingsOf(page) {
  const formOf = heading => headingFormOf(heading, page.title), sections = sectionsOf(page.contentHtml);
  const lists = new Set(sections.filter(({ body }) => isLinkList(body)).map(({ heading }) => formOf(heading)));
  const headings = [...sections.map(({ heading }) => heading), ...page.outline.map(({ label }) => label)];
  return new Map(headings.map(heading => [formOf(heading), heading]).filter(([form]) => form && !lists.has(form)).reverse());
}
/** The items of a list by what a function answers for each, in their order, as `Map.groupBy` gives them, which Node.js 20 does not have. Called by {@link framesOf} and by the second look at the source (`second-look.mjs`). @example groupedBy([1, 2, 3], number => number % 2) // => Map { 1 => [1, 3], 0 => [2] } */
export function groupedBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item), group = groups.get(key);
    if (group) group.push(item); else groups.set(key, [item]);
  }
  return groups;
}
/** An article whose links to the source have another text. Called by {@link wordsOf} and {@link sentencesOf}. @param written - Answers the new text of such a link, whose old one it gets. @example withSourceLabels(html, () => '') // the article without the texts of its source links */
const withSourceLabels = (contentHtml, written) => contentHtml.replace(LINK_WITH_TEXT, (link, text) => inlineSourceLinksOf(link).length ? written(text) : link);
/** The words of an article without the numbers of cited lines, which move with the source: those in the text of a source link, and one behind a file name. Called by {@link writtenBy}. @example wordsOf({ contentHtml: '<p>It ends (<code>a.ts:12</code>).</p>' }) // => 'It ends (a.ts).' */
const wordsOf = ({ contentHtml }) => articleTextOf(withSourceLabels(contentHtml, text => text.replace(/(&#?\w+;)|[\d–—-]+/g, (_whole, reference) => reference ?? ''))).replace(/(\.[A-Za-z]\w*)(?:#L|:)\d+(?:[-–—]L?\d+)?/g, '$1');
/** The sentences of an article that tell something: neither its headings nor its source links. Called by {@link writtenBy}. @example sentencesOf({ contentHtml: '<h2 id="a">One</h2><p>It ends.</p>' }) // => Set { 'It ends.' } */
const sentencesOf = ({ contentHtml }) => new Set(articleSentencesOf(withSourceLabels(contentHtml.replace(SECTION_HEADING, ' '), () => ' ')).filter(sentence => /[\p{L}\p{N}]/u.test(sentence)));
/** The files a value names, at any depth, as the citations of a page's sources and records do. Called by {@link writtenBy}. @example pathsNamedIn([{ sources: [{ path: 'a.ts', line: 1 }] }]) // => ['a.ts'] */
const pathsNamedIn = value => value === null || typeof value !== 'object' ? [] : [...(typeof value.path === 'string' ? [value.path] : []), ...Object.values(value).flatMap(pathsNamedIn)];
/** A list of a published manifest, which nobody has checked; no list is an empty one. Called by {@link publishedPagesIn} and {@link writtenBy}. @example listIn({ pages: 3 }, 'pages') // => [] */
const listIn = (published, name) => Array.isArray(published?.[name]) ? published[name] : [];
/** The pages of a published manifest that have an article, each with the title and the outline the rules read. Called by {@link writtenBy}. @example publishedPagesIn({ pages: [{ contentHtml: '<p>It ends.</p>' }] })[0].outline // => [] */
const publishedPagesIn = published => listIn(published, 'pages').filter(page => typeof page?.contentHtml === 'string')
  .map(page => ({ ...page, title: String(page.title ?? ''), outline: listIn(page, 'outline').filter(entry => typeof entry?.label === 'string') }));
/**
 * What a candidate writes itself: the one answer for every rule that asks an update less than a first Wiki.
 * It is told from the published Wiki and the hashes of the sources alone. A page is written by the update when its words differ from the published page's; a moved line is no word ({@link wordsOf}). Its words count as written anew when half of the published page's sentences, or more, are gone: a page the update only adds to is held to what it adds, and an answer to a refusal, which adds words, never turns an update into a Wiki written anew.
 * Called by {@link requireWikiDepthAndWorkspace} and by the second look at the source (`second-look.mjs`).
 * @param manifest - The candidate's manifest.
 * @param published - The manifest that stands in the output folder, unchecked, or undefined.
 * @returns
 * - `pages`: the pages whose words the published Wiki does not hold, under whatever file name
 * - `ownOf(page, textsOf)`: the texts of a page, each as `[form, text]`, that the update writes: all of a page written anew, else those the published page does not have
 * - `isAnew(page)`: whether the page is new, or written anew
 * - `isUpdate`: whether at most half of the pages are written anew
 * - `isUnchanged(source)`: whether the published Wiki has a source with the same bytes
 * - `citedBefore`: the paths the published pages cite; undefined without a published Wiki
 * - `reasonsBefore`: the published manifest's `leftOut`
 * @example writtenBy(manifest, undefined).isUpdate // => false
 */
export function writtenBy(manifest, published) {
  const before = publishedPagesIn(published);
  const byWords = new Map(before.map(page => [wordsOf(page), page])), byPath = new Map(before.map(page => [page.path, page]));
  const pages = manifest.pages.filter(page => !byWords.has(wordsOf(page)));
  const isAnew = page => {
    const own = sentencesOf(page), old = [...sentencesOf(byPath.get(page.path) ?? { contentHtml: '' })];
    return old.filter(sentence => own.has(sentence)).length * 2 <= old.length;
  };
  // A second page with the words of a published one that still stands is new; one that only moved is not.
  const kept = new Set(manifest.pages.map(({ path }) => path)), isCopy = page => !byPath.has(page.path) && kept.has(byWords.get(wordsOf(page))?.path);
  const anew = new Set(pages.filter(isAnew)), hashes = new Set(listIn(published, 'includedSources').map(source => `${source?.path} ${source?.sha256}`));
  return {
    pages, isAnew: page => anew.has(page) || isCopy(page), isUpdate: anew.size * 2 <= manifest.pages.length, isUnchanged: ({ path, sha256 }) => hashes.has(`${path} ${sha256}`), reasonsBefore: listIn(published, 'leftOut'),
    citedBefore: published && new Set(before.flatMap(({ sources, diagrams, explainers, contentHtml }) => [...pathsNamedIn({ sources, diagrams, explainers }), ...inlineSourceLinksOf(contentHtml).map(({ path }) => path)])),
    ownOf: (page, textsOf) => {
      if (anew.has(page)) return textsOf(page);
      const old = new Set(textsOf(byWords.get(wordsOf(page)) ?? byPath.get(page.path)).map(([form]) => form));
      return textsOf(page).filter(([form]) => !old.has(form));
    },
  };
}
/** What stands on {@link FRAME_MIN_PAGES} or more of the pages, the most used first. Called by {@link headingShortfallsOf} and {@link figureTextShortfallsOf}. @param textsOf - Answers a page's texts, each with the form it is compared by, once a page. @returns How many there are, and the first ones named with their pages, each page with its own words where they differ. @example framesOf(pages, page => [['overview', page.title]]).named // => '“Overview” (3 pages: a.html, b.html, c.html)' */
function framesOf(pages, textsOf) {
  const uses = pages.flatMap(page => textsOf(page).map(([form, text]) => ({ form, text, path: page.path })));
  const frames = [...groupedBy(uses, ({ form }) => form).values()].filter(own => own.length >= FRAME_MIN_PAGES).sort((first, second) => second.length - first.length);
  const pathsOf = own => own.slice(0, FRAME_MAX_NAMED_PAGES).map(({ path, text }) => text === own[0].text ? path : `${path} as “${text}”`).join(', ') + (own.length > FRAME_MAX_NAMED_PAGES ? ' …' : '');
  const named = frames.slice(0, FRAME_MAX_NAMED).map(own => `“${own[0].text}” (${own.length} pages: ${pathsOf(own)})`).join(', ') + (frames.length > FRAME_MAX_NAMED ? ` and ${frames.length - FRAME_MAX_NAMED} more` : '');
  return { count: frames.length, named };
}
/**
 * Answers the failure sentence about headings that a candidate writes on {@link FRAME_MIN_PAGES} or more pages ({@link writtenBy}): a script that fills one frame gives every page the same ones, and a reader who chooses by headings has nothing to choose from.
 * A small repository is not exempt: its pages are chosen the same way.
 * Called by {@link requireWikiDepthAndWorkspace}. @param written - What the candidate writes itself. @returns One sentence, or none. @example headingShortfallsOf(manifest.pages, writtenBy(manifest, undefined)) // => []
 */
function headingShortfallsOf(pages, { ownOf }) {
  const { count, named } = framesOf(pages, page => ownOf(page, own => [...framableHeadingsOf(own)]));
  if (!count) return [];
  const [subject, reason] = count === 1 ? ['1 heading stands', 'it says nothing about its page'] : [`${count} headings stand`, 'they say nothing about their pages'];
  return [`${subject} on ${FRAME_MIN_PAGES} or more of the pages this candidate writes or changes, so ${reason}: ${named}. A reader chooses a page and a section by its heading, without the text below it: let each heading state the fact its section holds, such as “An entry expires after its limit”, in the article and in the outline. Only a heading above a list of links may repeat.`];
}
/** The words a figure's records give to single lines, by their form ({@link sentenceFormOf}): the `text` of a callout, a step or a detail. Called by {@link figureTextShortfallsOf}. @example lineTextsOf([{ callouts: [{ line: 3, text: 'It ends here.' }] }]) // => [['it ends here.', 'It ends here.']] */
const lineTextsOf = value => {
  if (value === null || typeof value !== 'object') return [];
  const own = Number.isSafeInteger(value.line) && typeof value.text === 'string' ? [[sentenceFormOf(value.text), value.text]] : [];
  return [...own, ...Object.values(value).flatMap(lineTextsOf)];
};
/**
 * Answers the failure sentence about words beside the lines of figures that a candidate writes on {@link FRAME_MIN_PAGES} or more pages ({@link writtenBy}): a script that words a callout from the shape of its line (“This line marks a step.”) draws a figure on every page and tells nothing on any.
 * Called by {@link requireWikiDepthAndWorkspace}. @param written - What the candidate writes itself. @returns One sentence, or none. @example figureTextShortfallsOf(manifest.pages, writtenBy(manifest, undefined)) // => []
 */
function figureTextShortfallsOf(pages, { ownOf }) {
  const { count, named } = framesOf(pages, page => ownOf(page, own => [...new Map(lineTextsOf(own.explainers?.records ?? []))]));
  if (!count) return [];
  return [`${count === 1 ? '1 text stands' : `${count} texts stand`} beside lines of figures on ${FRAME_MIN_PAGES} or more of the pages this candidate writes or changes: ${named}. Words that fit any line tell nothing of this one: read the line in its function and say what it does here, such as “The third failure is the last one”, or take a figure that needs no such words.`];
}
/** How many imported names, and how many of a package's pages, one sentence of {@link workspaceShortfallOf} names. */
const WORKSPACE_MAX_NAMED = 3;
/** Punctuation characters that directly allow a following `/` to open a JS regex literal (or `<` to open a JSX element inside `{...}`); `)` and `]` stay excluded so `fn() / 2` and `a[0] / 2` stay division, while `+`, `-`, and `!` are checked separately to reject postfix `++`/`--` and TypeScript postfix non-null `!`. */
const JS_REGEX_PREFIX_PUNCT = new Set(['=', '(', ',', ':', ';', '&', '|', '?', '{', '}', '[', '>', '*', '%', '^', '~', '\n', '\r']);
/** JS/TS keywords that directly allow a following `/` to open a regex literal (including `default` for `export default /re/` and `if` for Svelte `{:else if /re/}`). */
const JS_REGEX_PREFIX_KEYWORDS = new Set(['return', 'case', 'throw', 'yield', 'await', 'typeof', 'void', 'delete', 'in', 'of', 'instanceof', 'new', 'else', 'do', 'default', 'if']);
/** Svelte block/tag directives (`{#if`, `{#each`, `{#await`, `{#key`, `{@html`, `{@render`) that allow a following `/` to open a regex literal when immediately preceded by `{`. */
const SVELTE_REGEX_PREFIX_DIRECTIVES = new Set(['#if', '#each', '#await', '#key', '@html', '@render']);
/** Sticky single- or double-quoted JS string literal allowing LF and CRLF line continuations (`\\\n`, `\\\r\n`) while stopping before unescaped line breaks. */
const JS_QUOTED_STRING = /"(?:\\(?:\r\n|[\s\S])|[^"\\\r\n])*"?|'(?:\\(?:\r\n|[\s\S])|[^'\\\r\n])*'?/y;
/** Creates per-scan failure state for {@link scanSingleLineRegex} so repeated unclosed regexes such as `= /[` finish in O(n) time. */
const createRegexScanCache = () => ({ lineEnd: -1, classes: [], classCursor: 0 });
/** Whether a character terminates a single-line JS regex literal (`\n`, `\r`, or EOF). */
const isJsLineEnd = ch => ch === undefined || ch === '\n' || ch === '\r';
/** Walks backwards from `pos` over ASCII spaces and tabs. Called by {@link canStartJsRegexAt}, {@link isMemberAccessAt}, and {@link isSvelteRegexDirectiveAt}. */
function skipHorizontalSpaceBack(text, pos) {
  let back = pos;
  while (back >= 0 && (text[back] === ' ' || text[back] === '\t')) back -= 1;
  return back;
}
/** Whether `text[start - 1..back]` is a Svelte directive (`{#if`, `{#each`, `{#await`, `{#key`, `{@html`, `{@render`) directly after `{`, rejecting JS private fields such as `this.#if / 2`. Called by {@link isRegexPrefixKeywordAt}. */
function isSvelteRegexDirectiveAt(text, start, back) {
  if (!SVELTE_REGEX_PREFIX_DIRECTIVES.has(text.slice(start - 1, back + 1))) return false;
  const beforeSigil = skipHorizontalSpaceBack(text, start - 2);
  return beforeSigil >= 0 && text[beforeSigil] === '{';
}
/** Whether an identifier starting at `start` is a member-access property preceded by `.` / `?.` rather than spread `...`. Called by {@link isRegexPrefixKeywordAt}. */
function isMemberAccessAt(text, start) {
  const before = skipHorizontalSpaceBack(text, start - 1);
  if (before < 0 || text[before] !== '.') return false;
  // Allow spread `...` before a keyword, but reject single-dot member access (`metrics.in`, `obj?.if`).
  return text.slice(Math.max(0, before - 2), before + 1) !== '...';
}
/** Whether an identifier ending at `back` is a standalone JS regex-prefix keyword or Svelte `{#if`/`{@html` directive, rejecting `$`-prefixed names (`$in`), member access (`metrics.in`, `obj?.if`), and private fields (`this.#if`) while still allowing spread (`...`). Called by {@link canStartJsRegexAt}. */
function isRegexPrefixKeywordAt(text, back) {
  if (!/[A-Za-z]/.test(text[back])) return false;
  let start = back;
  while (start > 0 && /[\w$]/.test(text[start - 1])) start -= 1;
  const sigil = text[start - 1];
  if (sigil === '#' || sigil === '@') return isSvelteRegexDirectiveAt(text, start, back);
  return JS_REGEX_PREFIX_KEYWORDS.has(text.slice(start, back + 1)) && !isMemberAccessAt(text, start);
}
/** Whether `/` at `pos` sits in a token position that can open a JS regex literal rather than division: accepts start-of-file, line start, regex-prefix punctuation (excluding `)`/`]`, postfix `++`/`--`, and TypeScript postfix non-null `!`), and standalone regex-prefix keywords (including `default`, excluding `$in` and member access `obj.in`). Also used to recognise JSX opening tags inside `{...}` markup expressions. Called by {@link scanSingleLineRegex} and {@link stepSfcMarkupExpr}. */
function canStartJsRegexAt(text, pos) {
  const back = skipHorizontalSpaceBack(text, pos - 1);
  if (back < 0) return true;
  const prev = text[back];
  if (JS_REGEX_PREFIX_PUNCT.has(prev)) return true;
  if (prev === '+' || prev === '-') return text[back - 1] !== prev;
  if (prev === '!') return back === 0 || !/[\w$)\]]/.test(text[back - 1]);
  return isRegexPrefixKeywordAt(text, back);
}
/** Step width for one non-delimiter character in a single-line regex literal (2 for a valid `\` escape, 1 otherwise). Called by {@link findRegexClassClose}, {@link scanRegexInsideFailedClass}, and {@link scanRegexFreshLine}. */
const regexStepWidth = (text, pos) => (text[pos] === '\\' && !isJsLineEnd(text[pos + 1]) ? 2 : 1);
/** Advances past trailing ASCII lowercase regex flags after a closing `/`. Called by {@link scanRegexInsideFailedClass} and {@link scanRegexFreshLine}. */
function consumeRegexFlags(text, pos) {
  let end = pos;
  while (end < text.length && text[end] >= 'a' && text[end] <= 'z') end += 1;
  return end;
}
/** Saves failed-line `[...]` character-class bounds in `cache` so later `/` candidates on the same line finish in O(1). Called by {@link scanRegexFreshLine}. */
function recordRegexFail(cache, lineEnd, classes) {
  cache.lineEnd = lineEnd;
  cache.classes = classes;
  cache.classCursor = 0;
  return -1;
}
/** Finds the closing `]` of a regex character class starting at `start` before line end, returning `{ close }` or `{ failedAt }`. Called by {@link scanRegexFreshLine}. */
function findRegexClassClose(text, start) {
  for (let i = start; i < text.length; ) {
    const ch = text[i];
    if (isJsLineEnd(ch)) return { failedAt: i };
    if (ch === ']') return { close: i };
    i += regexStepWidth(text, i);
  }
  return { failedAt: text.length };
}
/** Scans a candidate regex starting inside a `[...]` span from an earlier failed scan on the same line, stopping at the first `/`, `[`, or span end so every character is checked at most once. Called by {@link scanSingleLineRegex}. */
function scanRegexInsideFailedClass(text, pos, classEnd) {
  for (let i = pos + 1; i < classEnd; ) {
    const ch = text[i];
    if (ch === '[') return -1;
    if (ch === '/') return consumeRegexFlags(text, i + 1);
    i += regexStepWidth(text, i);
  }
  return -1;
}
/** Scans a single-line regex literal on a line with no recorded failure yet, caching visited `[...]` spans on failure for O(n) worst-case time. Called by {@link scanSingleLineRegex}. */
function scanRegexFreshLine(text, pos, cache) {
  const classes = [];
  for (let i = pos + 1; i < text.length; ) {
    const ch = text[i];
    if (isJsLineEnd(ch)) return recordRegexFail(cache, i, classes);
    if (ch === '/') return consumeRegexFlags(text, i + 1);
    if (ch === '[') {
      const span = findRegexClassClose(text, i + 1);
      if (span.close === undefined) return recordRegexFail(cache, span.failedAt, [...classes, [i, span.failedAt]]);
      classes.push([i, span.close]);
      i = span.close + 1;
      continue;
    }
    i += regexStepWidth(text, i);
  }
  return recordRegexFail(cache, text.length, classes);
}
/** Scans a single-line JS regex literal starting at `pos` in O(n) amortized time across a file, returning its end offset (after flags) or `-1`. Called by {@link advanceJsSlashToken}. */
function scanSingleLineRegex(text, pos, cache) {
  if (!canStartJsRegexAt(text, pos)) return -1;
  if (pos >= cache.lineEnd) return scanRegexFreshLine(text, pos, cache);
  while (cache.classCursor < cache.classes.length && cache.classes[cache.classCursor][1] <= pos) cache.classCursor += 1;
  const active = cache.classes[cache.classCursor];
  if (!active || pos <= active[0]) return -1;
  return scanRegexInsideFailedClass(text, pos, active[1]);
}
/** Advances past a JS `//` line comment, `/* ... *\/` block comment, or single-line regex literal starting at `pos` (`text[pos] === '/'`), or returns `-1` when `/` is division. Called by {@link advanceNonTemplateJsToken} and {@link moduleTokenAt}. */
function advanceJsSlashToken(text, pos, regexCache) {
  const next = text[pos + 1];
  if (next === '/') {
    const nl = text.indexOf('\n', pos + 2);
    return nl >= 0 ? nl : text.length;
  }
  if (next === '*') {
    const close = text.indexOf('*/', pos + 2);
    return close >= 0 ? close + 2 : text.length;
  }
  // Ignore JSX closing (`</`) and self-closing (`/>`, excluding a `/>/` regex literal) slashes so following re-exports stay visible.
  if (text[pos - 1] === '<' || (next === '>' && text[pos + 2] !== '/')) return -1;
  return scanSingleLineRegex(text, pos, regexCache);
}
/** Advances past a non-template JS token (single/double-quoted string with LF/CRLF line continuations, line/block comment, or regex literal) at `pos`, or returns `-1`. Called by {@link stepSfcTemplateExpr} and {@link advanceSfcJsToken}. */
function advanceNonTemplateJsToken(text, pos, regexCache) {
  const ch = text[pos];
  if (ch === '"' || ch === "'") {
    JS_QUOTED_STRING.lastIndex = pos;
    return JS_QUOTED_STRING.exec(text) ? JS_QUOTED_STRING.lastIndex : pos + 1;
  }
  if (ch === '/') return advanceJsSlashToken(text, pos, regexCache);
  return -1;
}
/** Records one quoted or substitution-free template literal in `literals` and returns its `'N'` placeholder. Called by {@link moduleTokenAt}. */
function pushModuleLiteral(raw, literals) {
  const inner = raw.slice(1, raw.length > 1 && raw.at(-1) === raw[0] ? -1 : undefined);
  return `'${literals.push(inner) - 1}'`;
}
/** Consumes one JS string, template literal, comment, or regex literal starting at `pos` for {@link moduleTextOf}, returning `{ end, replacement }` or `undefined` when `/` is division. Keeps static quoted/no-substitution literals in `literals` and blanks comments, regexes, and interpolated templates (`${...}`) so nested backticks, quotes, or `/*` inside `${...}` never corrupt following imports. */
function moduleTokenAt(text, pos, literals, regexCache) {
  const ch = text[pos];
  if (ch === '"' || ch === "'") {
    JS_QUOTED_STRING.lastIndex = pos;
    const end = JS_QUOTED_STRING.exec(text) ? JS_QUOTED_STRING.lastIndex : pos + 1;
    return { end, replacement: pushModuleLiteral(text.slice(pos, end), literals) };
  }
  if (ch === '`') {
    const end = advanceSfcTemplate(text, pos, regexCache);
    const raw = text.slice(pos, end);
    return { end, replacement: raw.includes('${') ? ' ' : pushModuleLiteral(raw, literals) };
  }
  const end = advanceJsSlashToken(text, pos, regexCache);
  return end >= 0 ? { end, replacement: ' ' } : undefined;
}
/** A code file's text as {@link MODULE_STATEMENT}, {@link BOUND_LOAD} and {@link LOAD_EXPRESSION} read it: comments, regular-expression literals, and interpolated template literals removed ({@link moduleTokenAt}), each quoted or substitution-free template literal replaced by a numbered token `'N'` whose text `literals[N]` keeps, and every whitespace run one space. Single- and double-quoted strings allow LF and CRLF line continuations (`\\\n`, `\\\r\n`), template literals use {@link advanceSfcTemplate} so nested `${...}` expressions never terminate on inner backticks, and regex literals follow {@link canStartJsRegexAt} in linear O(n) time. Called by {@link moduleStatementsOf}. @example moduleTextOf("import {\n  a, // note\n  b\n} from 'x'") // => { code: "import { a, b } from '0'", literals: ['x'] } */
function moduleTextOf(text) {
  const literals = [], parts = [], regexCache = createRegexScanCache();
  const tokenStart = /["'`/]/g;
  let cursor = 0;
  for (let match = tokenStart.exec(text); match; match = tokenStart.exec(text)) {
    const token = moduleTokenAt(text, match.index, literals, regexCache);
    if (!token) continue;
    parts.push(text.slice(cursor, match.index), token.replacement);
    cursor = token.end;
    tokenStart.lastIndex = cursor;
  }
  parts.push(text.slice(cursor));
  return { code: parts.join('').replace(/\s+/g, ' '), literals };
}
/** A static `import` or `export … from` statement in {@link moduleTextOf} text: group 1 is `type ` for a type-only statement, group 2 the clause (default name, `{ … }` names, `* as` name), group 3 the string token of the module specifier. The clause holds only names, spaces, commas, braces and `*`, never another `import` or `export` keyword, and at most 2,000 characters: a declaration (`export function f() {…}`) or an `export { … }` without `from` never reaches a later statement's `from`, and a clause that never meets `from` stops after a bounded number of steps. A side-effect import (`import 'x'`) and a dynamic `import()` have no clause and do not match; {@link BOUND_LOAD} and {@link LOAD_EXPRESSION} read dynamic imports. */
const MODULE_STATEMENT = /\b(?:import|export) ?(type )?((?:(?!\b(?:import|export)\b)[\w$ ,{}*]){1,2000}?) ?\bfrom ?'(\d+)'/g;
/** A CommonJS `require` or a dynamic `import()` of a module, bound to a name or destructured, in {@link moduleTextOf} text (`const { a } = require('x')`, `const { a } = await import('x')`): group 1 the binding (`shared`, or `{ a, b: c }`), group 2 the string token of the module specifier. */
const BOUND_LOAD = /\b(?:const|let|var) (\{[\w$ ,:]{0,2000}\}|[\w$]+) ?= ?(?:require|(?:await )?import) ?\( ?'(\d+)' ?\)/g;
/** A load of a module written as an expression in {@link moduleTextOf} text, once {@link BOUND_LOAD} has taken the bound ones: any CommonJS `require('…')` call, with group 1 its string token and group 2 the property read from it (`require('x').localDay`), and a dynamic `import('…')` that is awaited (group 3) or followed by `.then` (group 4). A bare `import('…')` is left out, because TypeScript writes a type the same way (`import('x').Day`). */
const LOAD_EXPRESSION = /\brequire ?\( ?'(\d+)' ?\)(?: ?\. ?([A-Za-z_$][\w$]*))?|\bawait import ?\( ?'(\d+)' ?\)|\bimport ?\( ?'(\d+)' ?\) ?\. ?then\b/g;
/** Whether an imported name can stand in an article as a function or schema a package uses: an identifier other than `default`, and not a constant written in capitals only (`DAY_ROWS_MAX`). Called by {@link importedNamesOf}. @example isUsableImportName('localDay') // => true @example isUsableImportName('REFUSAL') // => false */
const isUsableImportName = name => /^[A-Za-z_$][\w$]*$/.test(name) && name !== 'default' && !/^[A-Z0-9_$]+$/.test(name);
/** What one statement's clause ({@link MODULE_STATEMENT}) brings in: `names`, each `{ … }` entry by its exported name (`a as b` gives `a`; an inline `type` entry gives nothing) kept when {@link isUsableImportName}, and `wholeModule`, true when the clause also has a default import or a `* as` namespace, whose local name is the importer's own choice. Called by {@link workspaceImportsOf}. @example importedNamesOf('Base, { localDay, type DayRow, dayBounds as bounds }') // => { names: ['localDay', 'dayBounds'], wholeModule: true } */
function importedNamesOf(clause) {
  const braced = /\{([^}]*)\}/.exec(clause)?.[1] ?? '';
  const exported = braced.split(',').map(entry => entry.trim()).filter(entry => entry && !entry.startsWith('type ')).map(entry => entry.split(/ as /)[0]);
  const names = exported.filter(isUsableImportName);
  // A default import, a `* as` namespace or a `{ default as x }` entry takes the whole module under the importer's own name.
  const wholeModule = exported.includes('default') || clause.replace(/\{[^}]*\}/, '').split(',').some(part => part.trim());
  return { names, wholeModule };
}
/** The `name` of a `package.json` text, or undefined for unreadable JSON or a missing or empty name. Called by {@link workspacePackagesOf}. @example packageNameOf('{"name":"@acme/shared"}') // => '@acme/shared' */
function packageNameOf(text) {
  try {
    const name = JSON.parse(text.replace(/^\uFEFF/, ''))?.name;
    return typeof name === 'string' && name ? name : undefined;
  } catch {
    return undefined;
  }
}
/** The workspace packages of a Wiki's source index: every included `package.json` below the repository root that names its package, with the folder (ending with `/`) that holds it. Called by {@link workspaceShortfallsOf}. @param textOf - Reads an included source's text by path. @example await workspacePackagesOf(indexedSources, textOf) // => [{ name: '@acme/shared', folder: 'packages/shared/' }] */
async function workspacePackagesOf(indexedSources, textOf) {
  const packages = [];
  for (const path of indexedSources.keys()) {
    const name = path.endsWith('/package.json') && !TEST_OR_FIXTURE_PATH.test(path) ? packageNameOf(await textOf(path)) : undefined;
    if (name) packages.push({ name, folder: path.slice(0, -'package.json'.length) });
  }
  return packages;
}
/** The workspace package that holds a path: the one whose folder holds it and is the deepest, so a package nested in another owns its own files. Called by {@link workspaceImportsOf} and {@link isMostlyAbout}. @example ownerOf('apps/app/src/a.ts', packages) // => { name: '@acme/app', folder: 'apps/app/' } */
const ownerOf = (path, packages) => packages.filter(candidate => path.startsWith(candidate.folder)).sort((first, second) => second.folder.length - first.folder.length)[0];
/** The workspace package a module specifier names: its package name alone or followed by a subpath (`@acme/shared/time`). Called by {@link workspaceImportsOf}. @example packageOfSpecifier('@acme/shared/time', packages) // => { name: '@acme/shared', folder: 'packages/shared/' } */
const packageOfSpecifier = (specifier, packages) => packages.find(candidate => specifier === candidate.name || specifier.startsWith(`${candidate.name}/`));
/** The import statements of one code file, ES modules ({@link MODULE_STATEMENT}), bound requires and dynamic imports ({@link BOUND_LOAD}) and loads written as expressions ({@link LOAD_EXPRESSION}): `{ typeOnly, clause, specifier }`, a binding's `{ a: b }` rename read as `a as b`, a property read from a `require` call as `{ a }`, and any other expression load as `*`, the whole module. Called by {@link workspaceImportsOf}. @example moduleStatementsOf("const { localDay } = require('@acme/shared')") // => [{ typeOnly: false, clause: '{ localDay }', specifier: '@acme/shared' }] @example moduleStatementsOf("const day = (await import('@acme/shared')).localDay") // => [{ typeOnly: false, clause: '*', specifier: '@acme/shared' }] */
export function moduleStatementsOf(text) {
  const { code, literals } = moduleTextOf(text);
  const modules = [...code.matchAll(MODULE_STATEMENT)].map(match => ({ typeOnly: Boolean(match[1]), clause: match[2], specifier: literals[match[3]] }));
  const bound = [...code.matchAll(BOUND_LOAD)].map(match => ({ typeOnly: false, clause: match[1].replace(/ ?: ?/g, ' as '), specifier: literals[match[2]] }));
  // The bound loads are taken out first, so each load counts once: a bound require keeps the names it destructures instead of also counting as the whole module.
  const expressions = [...code.replace(BOUND_LOAD, ' ').matchAll(LOAD_EXPRESSION)].map(match => ({ typeOnly: false, clause: match[2] ? `{ ${match[2]} }` : '*', specifier: literals[match[1] ?? match[3] ?? match[4]] }));
  return [...modules, ...bound, ...expressions];
}
/** The workspace package a statement of one file imports from: the package its specifier names ({@link packageOfSpecifier}), or for a relative specifier (`../../packages/shared/src/day`) the package that holds the path it resolves to ({@link ownerOf}). Called by {@link workspaceImportsOf}. @example importedPackageOf('../../packages/shared/src/day', 'apps/app/src/today.ts', packages) // => { name: '@acme/shared', folder: 'packages/shared/' } */
const importedPackageOf = (specifier, path, packages) => (specifier.startsWith('.') ? ownerOf(`${posix.join(posix.dirname(path), specifier)}/`, packages) : packageOfSpecifier(specifier, packages));
/** A test, a mock, a benchmark or a fixture for npm packages: a file below a `__tests__`, `__mocks__`, `__fixtures__`, `__testfixtures__`, `fixture(s)`, `test(s)` or `e2e` folder, or a JS/TS `*.test.*` / `*.spec.*` / `*.test-d.*` / `*.bench.*` file. Its imports say how a package is tested, not what its code uses, so {@link workspaceImportsOf} skips it while npm packages named `bench` stay verified. */
const TEST_OR_FIXTURE_PATH = /(?:^|\/)(?:__tests__|__mocks__|__fixtures__|__testfixtures__|fixtures?|tests?|e2e)\/|\.(?:test|spec|test-d|bench)\.[cm]?[jt]sx?$/;
/** A `bench/` or `benches/` folder relative to an npm package's own root, excluded by {@link workspaceImportsOf} without excluding a package whose own name is `bench`. */
const PACKAGE_BENCH_PATH = /(?:^|\/)bench(?:es)?\//;
/** A Rust test, benchmark or fixture path: adds Rust `bench/`/`benches/` folders and `tests.rs` / `benches.rs` / `*_test(s).rs` / `*_bench(es).rs` files on top of test/fixture folders so Cargo test and benchmark code owes no cross-crate explanation. */
const RUST_TEST_OR_BENCH_PATH = /(?:^|\/)(?:__tests__|__mocks__|__fixtures__|__testfixtures__|fixtures?|tests?|bench(?:es)?|e2e)\/|(?:^|\/)(?:tests|benches)\.rs$|_(?:tests?|bench(?:es)?)\.rs$/;
/** Whether a path belongs to a test, a mock, a benchmark or a fixture in any language of a Wiki. Called by the second look at the source (`second-look.mjs`). @example isTestPath('src/a.test.ts') // => true */
export const isTestPath = path => TEST_OR_FIXTURE_PATH.test(path) || RUST_TEST_OR_BENCH_PATH.test(path) || /(?:^|\/)Tests\/|Tests?\.swift$|(?:^|\/)test_[^/]*\.py$|_test\.(?:go|py)$/.test(path);
/** A Vue, Svelte or Astro single-file component, whose executable code runs only from Astro leading `--- ... ---` frontmatter and `<script>` elements: its template and styles are markup, so import text there (a code sample in the template) is no import. */
const COMPONENT_FILE = /\.(?:vue|svelte|astro)$/i;
/** An Astro component file, which may open with a leading `--- ... ---` frontmatter code block before its markup and `<script>` elements. */
const ASTRO_FILE = /\.astro$/i;
/** A Vue component file, whose markup interpolation uses `{{ ... }}` rather than single `{ ... }`. */
const VUE_FILE = /\.vue$/i;
/** Leading Astro frontmatter opening fence (`---`), allowing an optional UTF-8 BOM and leading blank lines. */
const ASTRO_OPEN_FENCE = /^(?:\uFEFF)?(?:[ \t]*\r?\n)*[ \t]*---[ \t]*(?:\r?\n|\r?$)/;
/** Sticky Astro frontmatter closing fence (`---`) tested only at physical line starts outside JS strings, templates, regexes and comments. */
const ASTRO_CLOSE_FENCE = /[ \t]*---[ \t]*(?=\r?\n|\r?$)/y;
/** HTML5 ASCII whitespace matcher (space, tab, LF, CR, FF — excluding U+00A0 NBSP and other Unicode spaces). */
const HTML_ASCII_SPACE = /[ \t\n\r\f]/;
/** Sticky ASCII HTML or dotted component tag name (e.g. `Code.Example`) followed by a legal HTML5 tag-name boundary (`>`, `/` or ASCII whitespace). */
const SFC_TAG_NAME = /([A-Za-z][A-Za-z0-9:_-]*(?:\.[A-Za-z0-9_$-]+)*)(?=[ \t\n\r\f/>])/y;
/** Sticky HTML/JSX closing tag matcher (including dotted names and empty JSX fragments `</>`). */
const SFC_CLOSE_TAG = /<\/(?:([A-Za-z][A-Za-z0-9:_-]*(?:\.[A-Za-z0-9_$-]+)*)[ \t\n\r\f]*)?>/y;
/** Sticky closing `</script>` tag matcher. */
const SFC_CLOSE_SCRIPT = /<\/script[ \t\n\r\f]*>/iy;
/** Raw-text and RCDATA elements (`<script>` data blocks, `<style>`, `<textarea>`, `<title>`) whose bodies cannot hold child HTML tags, mapped to their closing-tag matchers. */
const SFC_RAW_CLOSE_TAGS = new Map([
  ['script', /<\/script[ \t\n\r\f]*>/gi],
  ['style', /<\/style[ \t\n\r\f]*>/gi],
  ['textarea', /<\/textarea[ \t\n\r\f]*>/gi],
  ['title', /<\/title[ \t\n\r\f]*>/gi],
]);
/** HTML void elements that never take a closing tag (so they do not open JSX children mode inside `{...}` expressions). */
const SFC_VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** Sticky Svelte block closer (`{/if}`, `{/each}`, `{/await}`, `{/key}`, `{/snippet}`) so its leading `/` never opens a JS regex literal. */
const SFC_SVELTE_CLOSE_BLOCK = /\{[ \t\n\r\f]*\/[A-Za-z_][A-Za-z0-9_]*[ \t\n\r\f]*\}/y;
/** Sticky attribute separator (HTML5 ASCII whitespace or `/`) and `<script>` attribute name matchers for {@link scanSfcScriptOpenTag}. */
const SFC_ATTR_SEP = /[ \t\n\r\f/]*/y;
const SFC_SCRIPT_ATTR_NAME = /[^ \t\n\r\f=/{'">}<&|]+/y;
/** Maximum JSX-aware Astro attribute `{ ... }` recursion depth before falling back to iterative non-JSX brace skipping, preventing stack overflow on deeply nested `<Foo child={<Foo ... />} />`. */
const MAX_JSX_PROP_DEPTH = 32;
/** `<script type="…">` attribute values that hold executable JS/TS rather than JSON-LD, import maps or data. */
const SFC_EXECUTABLE_SCRIPT_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript', 'text/typescript', 'application/typescript']);
/** A Rust source file, scanned against Cargo workspace crates rather than npm packages. */
const RUST_FILE = /\.rs$/i;
/** A TOML table or array-of-tables header (`[package]`, `[lib]`, `[[bin]]`, `[dependencies]`) in a `Cargo.toml` file. */
const CARGO_SECTION = /^\s*\[(\[[^\]]+\]|[^\]]+)\]\s*(?:#.*)?$/;
/** A `name = "..."` or `name = '...'` entry in a `Cargo.toml` section, ignoring any trailing `#` comment. */
const CARGO_NAME = /^\s*name\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)')\s*(?:#.*)?$/;
/** An explicit `[package] workspace = "..."` path in a `Cargo.toml` file linking a member outside the workspace directory tree. */
const CARGO_PACKAGE_WORKSPACE = /^\s*workspace\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)')\s*(?:#.*)?$/;
/** A non-dev regular Cargo dependency table (`[dependencies]`, `[target.<cfg>.dependencies]`). */
const CARGO_DEP_SECTION = /^(?:target\..+\.)?dependencies$/;
/** A Cargo build-script dependency table (`[build-dependencies]`, `[target.<cfg>.build-dependencies]`). */
const CARGO_BUILD_DEP_SECTION = /^(?:target\..+\.)?build-dependencies$/;
/** A per-dependency regular Cargo subtable (`[dependencies.<alias>]`, `[target.<cfg>.dependencies.<alias>]`). */
const CARGO_DEP_SUBTABLE = /^(?:target\..+\.)?dependencies\.([A-Za-z_][\w-]*)$/;
/** A per-dependency build-script Cargo subtable (`[build-dependencies.<alias>]`, `[target.<cfg>.build-dependencies.<alias>]`). */
const CARGO_BUILD_DEP_SUBTABLE = /^(?:target\..+\.)?build-dependencies\.([A-Za-z_][\w-]*)$/;
/** A `[workspace.dependencies.<alias>]` subtable in a workspace root `Cargo.toml`. */
const CARGO_WORKSPACE_DEP_SUBTABLE = /^workspace\.dependencies\.([A-Za-z_][\w-]*)$/;
/** A single entry inside a `[dependencies]` or `[workspace.dependencies]` table (`fallow-core = { workspace = true }`, `engine.package = "fallow-core"`). */
const CARGO_DEP_ENTRY = /^\s*([A-Za-z_][\w-]*)(?:\.([A-Za-z_][\w-]*))?\s*=\s*(.+)$/;
/** An inline `package = "..."` or `package = '...'` rename inside a comment-stripped Cargo dependency specification. */
const CARGO_INLINE_PACKAGE = /\bpackage\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)')/;
/** An inline `path = "..."` or `path = '...'` local path inside a comment-stripped Cargo dependency specification. */
const CARGO_INLINE_PATH = /\bpath\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)')/;
/** An inline `workspace = true` inheritance flag inside a comment-stripped Cargo dependency specification. */
const CARGO_INLINE_WORKSPACE = /\bworkspace\s*=\s*true\b/;
/** A standalone quoted TOML string value (`"fallow-core"` or `'fallow-core'`). */
const CARGO_QUOTED_VALUE = /^(?:"([^"\r\n]+)"|'([^'\r\n]+)')\s*$/;
/** Characters that can open a Rust comment, string, raw string or char literal. */
const RUST_SPECIAL_CHARS = new Set(['/', '"', "'", 'r', 'b', 'c']);
/** The opening of a Rust raw string (`r"`, `r#"`, `br#"`, `cr#"`), capped at 255 `#` delimiters (Rust's own compiler maximum). */
const RUST_RAW_PREFIX = /^[bc]?r(#*)"/;
/** A Rust character literal (`'a'`, `'"'`, `'{'`, `'\''`, `'\x7f'`, `'\u{1F600}'`), distinct from lifetimes (`'a`, `'static`). */
const RUST_CHAR_LITERAL = /^'(?:\\(?:u\{[0-9a-fA-F_]{1,6}\}|x[0-9a-fA-F]{2}|.)|[^'\\\r\n])'/u;
/** Matches a TOML line up to (not including) the first `#` comment outside single- or double-quoted strings. */
const TOML_BEFORE_COMMENT = /^(?:"(?:\\.|[^"\\])*"|'[^']*'|[^#"'])*(?:"(?:\\.|[^"\\])*$|'[^']*$)?/;
/** A file-level inner `#![cfg(…)]` attribute that unconditionally disables the file (`test`, `false`, `any()`, `not(all())`, `not(true)`). */
const RUST_INNER_DISABLED_CFG = /^(?:\uFEFF)?(?:#![^[\r\n][^\r\n]*\r?\n)?(?:\s*#!\s*\[[^[\]]*\])*\s*#!\s*\[\s*cfg\s*\(\s*(?:test|false|any\s*\(\s*\)|not\s*\(\s*(?:all\s*\(\s*\)|true)\s*\))\s*\)\s*\]/;
/** An outer `#[cfg(…)]` attribute or inline `mod <name> { #![cfg(…)] … }` opening whose condition is unconditionally disabled (`test`, `false`, `any()`, `not(all())`, `not(true)`). */
const RUST_DISABLED_CFG = /#\s*\[\s*cfg\s*\(\s*(?:test|false|any\s*\(\s*\)|not\s*\(\s*(?:all\s*\(\s*\)|true)\s*\))\s*\)\s*\]|\bmod\s+(?:r#)?[A-Za-z_]\w*\s*(?=\{\s*#!\s*\[\s*cfg\s*\(\s*(?:test|false|any\s*\(\s*\)|not\s*\(\s*(?:all\s*\(\s*\)|true)\s*\))\s*\)\s*\])/g;
/** Opening of a Rust `macro_rules! <name> { … } / ( … ); / [ … ];` definition in comment-stripped code, whose unexpanded tokens declare no lexical items. */
const RUST_MACRO_RULES_OPEN = /(?<![.\w]|r#)\bmacro_rules\s*!\s*(?:r#)?[A-Za-z_]\w*\s*([{\[(])/g;
/** Opening of a raw string literal (`r"`, `r#"`, …) used when reading `#[path = r"…"]` attributes (excluding byte/C strings). */
const RUST_RAW_STRING_OPEN = /^r(#*)"/;
/** A Rust `use …;` statement in comment-stripped, test-free Rust code (ignoring raw identifier `r#use` and Rust 2024 `use <'a>` bounds). */
const RUST_USE_STATEMENT = /(?<!r#)\buse\s+([^;<][^;]*);/g;
/** A Rust `extern crate <ident> [as <alias>]` item in comment-stripped, test-free Rust code. */
const RUST_EXTERN_CRATE = /(?<!r#)\bextern\s+crate\s+(?:r#)?([A-Za-z_]\w*)(?:\s+as\s+(?:r#)?([A-Za-z_]\w*))?/g;
/** A direct qualified Rust crate path (`fallow_core::analyze::find_unused`, `::fallow_core::r#match`, `0..engine::limit()`, or paths with comment-replaced whitespace around `::`) outside `use` statements, capturing any leading `::` in group 1 so absolute extern paths stay distinct from locally shadowable relative paths. */
const RUST_QUALIFIED_PATH = /(?:^|[^\w$:.]|\.\.)(::\s*)?((?:r#)?[A-Za-z_]\w*)((?:\s*::\s*(?:r#)?[A-Za-z_]\w*)+)/g;
/** A local Rust type or module declaration (`mod`, `struct`, `enum`, `trait`, `union`, `type`) that shadows an extern prelude crate of the same name in Rust 2018+ within its scope; captures the keyword in group 1 so associated `type` items in `trait`/`impl` bodies stay excluded. */
const RUST_LOCAL_TYPE_DECL = /(?<![.:\w]|r#)\b(mod|struct|enum|trait|union|type)\s+(?:r#)?([A-Za-z_]\w*)/g;
/** Trailing `as <alias>` (including `as r#ident` and `as _`) on a Rust `use` path fragment. */
const RUST_USE_ALIAS = /\s+as\s+((?:r#)?[A-Za-z_]\w*)$/;
/** Matching closing delimiters for balanced Rust delimiter skipping inside item signatures and generics. */
const RUST_BALANCED_CLOSERS = { '{': '}', '(': ')', '[': ']' };
/** Matching opening delimiters for backward skipping of `(...)` and `[...]` groups in Rust item headers. */
const RUST_HEADER_OPENERS = { ')': '(', ']': '[' };
/** Matches the top-level header of a Rust `trait` or `impl` block (after skipping attributes and `(...)`/`[...]` groups). */
const RUST_TRAIT_OR_IMPL_HEADER = /^(?:#\s*)*(?:(?:pub|unsafe|default|auto)\s+)*(?:trait|impl)\b/;
/** Opening of a top-level Rust item keyword (after optional visibility and modifiers) whose `where` clauses may hold top-level commas before `{` or `;`. */
const RUST_ITEM_START = /\s*(?:pub(?:\s*\([^)]*\))?\s+)?(?:(?:default|auto|const|async|unsafe|extern(?:\s+"[^"]*")?)\s+)*(?:(?:mod|fn|struct|enum|trait|union|impl|type|const|static|use|extern)\b|macro_rules\s*!)/y;
/** Opening of a Rust block statement/expression (`if`, `while`, `for`, `loop`, `match`, `unsafe`, `async`, with optional `'label:`) that terminates at its closing `}` without requiring `;`. */
const RUST_BLOCK_EXPR_START = /\s*(?:'[A-Za-z_]\w*\s*:\s*)?(?:if|while|for|loop|match|unsafe|async)\b/y;
/** Closing delimiters that terminate an enclosing Rust construct when reached unmatched inside a `#[cfg(…)]`-annotated entry. */
const RUST_CLOSING_DELIMS = new Set(['}', ')', ']']);
/** Top-level separators that terminate a `#[cfg(…)]`-annotated non-item construct (match arm, struct field, enum variant or statement). */
const RUST_NON_ITEM_STOPS = new Set([',', ';']);
/** Single-character Rust string escape expansions for cooked `#[path = "…"]` literals. */
const RUST_SIMPLE_ESCAPES = { n: '\n', r: '\r', t: '\t', '0': '\0', '\\': '\\', '"': '"', "'": "'" };
/** Cooked Rust string escape sequences (line continuation, `\xNN`, `\u{…}` allowing arbitrary underscore separators, or single-char escape). */
const RUST_STRING_ESCAPE = /\\(?:\r?\n[ \t]*|x([0-9a-fA-F]{2})|u\{([0-9a-fA-F][0-9a-fA-F_]*)\}|(.))/g;
/** Opening of a semicolon-terminated Rust item after attributes (`const` other than `const [unsafe] [extern "..."] fn`, `static`, `type`, `use`), sticky-anchored so arbitrary stripped-comment whitespace stays O(1) without slicing. */
const RUST_SEMICOLON_ITEM = /\s*(?:pub(?:\s*\([^)]*\))?\s+)?(?:const(?!\s+(?:unsafe\s+)?(?:extern(?:\s+"[^"]*")?\s+)?fn\b)|static|type|use)\b/y;
/** Extracts the first or second quoted capture group from a TOML string regex match. Called by {@link cargoDepFromLine} and {@link cargoSubtableDepOf}. */
const cargoQuotedOf = match => (match ? (match[1] ?? match[2]) : undefined);
/** Removes any TOML `#` comment outside single- or double-quoted strings on one line. Called by {@link cargoDepFromLine} and {@link cargoSubtableDepOf}. */
const stripTomlComment = line => TOML_BEFORE_COMMENT.exec(line)?.[0] ?? '';
/** Splits a `Cargo.toml` file's lines by TOML `[section]` header, stripping any leading UTF-8 BOM. Called by {@link cargoManifestOf}. @example cargoSectionsOf('[package]\nname = "a"\n').get('package') // => ['name = "a"'] */
function cargoSectionsOf(text) {
  const sections = new Map();
  let section = '';
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const header = CARGO_SECTION.exec(line);
    if (header) { section = header[1].trim(); continue; }
    const lines = sections.get(section) ?? [];
    lines.push(line);
    sections.set(section, lines);
  }
  return sections;
}
/** Reads the first quoted field matching `pattern` in a TOML section's lines, or undefined when absent. Called by {@link cargoManifestOf}. */
const cargoFieldIn = (lines = [], pattern) => cargoQuotedOf(lines.map(line => pattern.exec(line)).find(Boolean));
/** Reads the first `name = "…"` or `name = '…'` value in a TOML section's lines, or undefined when absent. Called by {@link cargoManifestOf}. @example cargoNameIn(['name = "fallow-core"']) // => 'fallow-core' */
const cargoNameIn = (lines = []) => cargoFieldIn(lines, CARGO_NAME);
/** Reads one dotted-key or inline-table dependency field (`package`, `path`, `workspace`) from a comment-stripped Cargo dependency line. Called by {@link cargoDepFromLine}. */
function cargoDepFieldsOf(subkey, rest) {
  if (subkey === 'package') return { renamedTo: cargoQuotedOf(CARGO_QUOTED_VALUE.exec(rest)), localPath: undefined, workspace: false };
  if (subkey === 'path') return { renamedTo: undefined, localPath: cargoQuotedOf(CARGO_QUOTED_VALUE.exec(rest)), workspace: false };
  if (subkey === 'workspace') return { renamedTo: undefined, localPath: undefined, workspace: /^true\s*$/.test(rest) };
  return { renamedTo: cargoQuotedOf(CARGO_INLINE_PACKAGE.exec(rest)), localPath: cargoQuotedOf(CARGO_INLINE_PATH.exec(rest)), workspace: CARGO_INLINE_WORKSPACE.test(rest) };
}
/** Parses one dependency line from a comment-stripped Cargo table (`[dependencies]`, `[build-dependencies]`, `[workspace.dependencies]`). Called by {@link collectCargoDepSection}. */
function cargoDepFromLine(rawLine) {
  const match = CARGO_DEP_ENTRY.exec(stripTomlComment(rawLine));
  if (!match) return undefined;
  const [, key, subkey, rest] = match;
  const { renamedTo, localPath, workspace } = cargoDepFieldsOf(subkey, rest.trim());
  return { key, packageName: renamedTo ?? key, renamed: Boolean(renamedTo), localPath, workspace };
}
/** Merges a parsed dependency record into `deps`, combining dotted-key lines (`engine.path`, `engine.package`, `engine.workspace`) cleanly. Called by {@link collectCargoDepSection} and {@link collectCargoDepSubtable}. */
function addCargoDep(deps, dep) {
  if (!dep) return;
  const prev = deps.get(dep.key);
  if (!prev) { deps.set(dep.key, dep); return; }
  const renamed = prev.renamed || dep.renamed;
  deps.set(dep.key, { key: dep.key, packageName: dep.renamed ? dep.packageName : prev.packageName, renamed, localPath: dep.localPath ?? prev.localPath, workspace: prev.workspace || dep.workspace });
}
/** Parses a `[dependencies.<key>]` or `[workspace.dependencies.<key>]` subtable, ignoring `#` comments. Called by {@link collectCargoDepSubtable}. */
function cargoSubtableDepOf(key, lines) {
  const clean = lines.map(stripTomlComment);
  const renamedTo = cargoQuotedOf(clean.map(line => CARGO_INLINE_PACKAGE.exec(line)).find(Boolean));
  const localPath = cargoQuotedOf(clean.map(line => CARGO_INLINE_PATH.exec(line)).find(Boolean));
  const workspace = clean.some(line => CARGO_INLINE_WORKSPACE.test(line));
  return { key, packageName: renamedTo ?? key, renamed: Boolean(renamedTo), localPath, workspace };
}
/** Collects all Cargo dependency entries matching `sectionPattern` and `subtablePattern` into a `Map` keyed by dependency key. Called by {@link cargoManifestOf}. */
function cargoDepsMatching(sections, sectionPattern, subtablePattern) {
  const deps = new Map();
  for (const [section, lines] of sections) {
    if (sectionPattern.test(section)) lines.forEach(line => addCargoDep(deps, cargoDepFromLine(line)));
    const sub = subtablePattern.exec(section);
    if (sub) addCargoDep(deps, cargoSubtableDepOf(sub[1], lines));
  }
  return deps;
}
/** Parses a `Cargo.toml` manifest into its optional crate record (for `[package]`), optional `[workspace.dependencies]` table and whether it declares a Cargo workspace root. Called by {@link cargoWorkspaceOf}. */
function cargoManifestOf(text) {
  const sections = cargoSectionsOf(text);
  const workspaceDeps = cargoDepsMatching(sections, /^workspace\.dependencies$/, CARGO_WORKSPACE_DEP_SUBTABLE);
  const hasWorkspace = sections.has('workspace') || workspaceDeps.size > 0;
  const packageLines = sections.get('package');
  const name = cargoNameIn(packageLines);
  if (!name) return { crate: undefined, workspaceDeps, hasWorkspace };
  const libName = cargoNameIn(sections.get('lib')) ?? name;
  return {
    crate: {
      name,
      importName: libName.replace(/-/g, '_'),
      workspacePath: cargoFieldIn(packageLines, CARGO_PACKAGE_WORKSPACE),
      dependencies: [...cargoDepsMatching(sections, CARGO_DEP_SECTION, CARGO_DEP_SUBTABLE).values()],
      buildDependencies: [...cargoDepsMatching(sections, CARGO_BUILD_DEP_SECTION, CARGO_BUILD_DEP_SUBTABLE).values()],
    },
    workspaceDeps,
    hasWorkspace,
  };
}
/** Normalizes a Cargo `path = "…"` dependency relative to `baseFolder` (`""` for root, `"crates/cli/"` for member) into the crate folder prefix (`""` or `"crates/core/"`). Called by {@link cargoDepFolderOf}. */
function resolveCargoPathFolder(baseFolder, rawPath) {
  if (!rawPath) return undefined;
  const joined = posix.normalize(posix.join(baseFolder || '.', rawPath)).replace(/\/+$/, '');
  if (joined === '..' || joined.startsWith('../') || joined.startsWith('/')) return undefined;
  return joined === '.' || joined === '' ? '' : `${joined}/`;
}
/** Whether an indexed path is a non-test `Cargo.toml` manifest (at repository root or in a workspace member folder). Called by {@link cargoWorkspaceOf}. */
const isCargoManifestPath = path => (path === 'Cargo.toml' || path.endsWith('/Cargo.toml')) && !RUST_TEST_OR_BENCH_PATH.test(path);
/** Discovers Cargo workspace crates and per-workspace `[workspace.dependencies]` scopes from included `Cargo.toml` files (both root and nested manifests), sorted deepest workspace root first so independent Cargo workspaces in one repository never overwrite each other. Called by {@link workspaceShortfallsOf}. @param textOf - Reads an included source's text by path. */
async function cargoWorkspaceOf(indexedSources, textOf) {
  const manifestPaths = [...indexedSources.keys()].filter(isCargoManifestPath);
  const packages = [], workspaceScopes = [];
  for (const path of manifestPaths) {
    const folder = path === 'Cargo.toml' ? '' : path.slice(0, -'Cargo.toml'.length);
    const parsed = cargoManifestOf(await textOf(path));
    if (parsed.hasWorkspace) {
      const deps = new Map([...parsed.workspaceDeps].map(([key, dep]) => [key, { ...dep, baseFolder: folder }]));
      workspaceScopes.push({ folder, deps });
    }
    if (parsed.crate) packages.push({ ...parsed.crate, folder });
  }
  workspaceScopes.sort((first, second) => second.folder.length - first.folder.length);
  return { packages, workspaceScopes };
}
/** Advances past a Rust `//` line comment to its line break or the end of text. Called by {@link RUST_TOKEN_SKIPPERS}. */
const skipRustLineComment = (text, index) => {
  const end = text.indexOf('\n', index + 2);
  return end < 0 ? text.length : end;
};
/** Inspects the two characters at `cursor` inside a nested Rust block comment (`/*` opens, `*\/` closes, anything else advances by 1). Called by {@link skipRustBlockComment}. */
function rustBlockCommentDeltaAt(text, cursor) {
  if (text.startsWith('/*', cursor)) return { delta: 1, step: 2 };
  if (text.startsWith('*/', cursor)) return { delta: -1, step: 2 };
  return { delta: 0, step: 1 };
}
/** Advances past a nested Rust `/* … *\/` block comment in a single linear forward pass. Called by {@link RUST_TOKEN_SKIPPERS}. */
function skipRustBlockComment(text, index) {
  let depth = 1, cursor = index + 2;
  while (depth > 0 && cursor < text.length) {
    const { delta, step } = rustBlockCommentDeltaAt(text, cursor);
    depth += delta;
    cursor += step;
  }
  return cursor;
}
/** Advances past a double-quoted Rust string literal, honoring backslash escapes. Called by {@link RUST_TOKEN_SKIPPERS}. */
function skipRustQuotedString(text, index) {
  for (let cursor = index + 1; cursor < text.length; cursor++) {
    if (text[cursor] === '\\') cursor++;
    else if (text[cursor] === '"') return cursor + 1;
  }
  return text.length;
}
/** Advances past a Rust character literal (`'a'`, `'"'`, `'{'`, `'\''`) without disturbing lifetimes (`'a`, `'static`). Called by {@link RUST_TOKEN_SKIPPERS}. */
function matchRustCharLiteral(text, index) {
  const match = RUST_CHAR_LITERAL.exec(text.slice(index, index + 16));
  return match ? index + match[0].length : -1;
}
/** Advances past the closing `"` + matching `#`s of a Rust raw string literal. Called by {@link matchRustRawString}. */
function closeRustRawString(text, start, hashes) {
  const closer = `"${hashes}`;
  const end = text.indexOf(closer, start);
  return end < 0 ? text.length : end + closer.length;
}
/** Advances past a Rust raw string (`r"…"`, `r#"…"#`, `br#"…"#`, `cr#"…"#`) when not preceded by an identifier character, ignoring raw identifiers such as `r#type`. Called by {@link RUST_TOKEN_SKIPPERS}. */
function matchRustRawString(text, index) {
  if (/[\w$]/.test(text.charAt(index - 1))) return -1;
  const match = RUST_RAW_PREFIX.exec(text.slice(index, index + 260));
  return match ? closeRustRawString(text, index + match[0].length, match[1]) : -1;
}
/** Ordered token skippers for {@link rustSkipEndAt}: comments, strings, char literals and raw strings. */
const RUST_TOKEN_SKIPPERS = [
  (text, index) => (text.startsWith('//', index) ? skipRustLineComment(text, index) : -1),
  (text, index) => (text.startsWith('/*', index) ? skipRustBlockComment(text, index) : -1),
  (text, index) => (text[index] === '"' ? skipRustQuotedString(text, index) : -1),
  (text, index) => (text[index] === "'" ? matchRustCharLiteral(text, index) : -1),
  matchRustRawString,
];
/** Returns the end offset of a Rust comment, string or char literal at `index`, or `-1` when `index` holds ordinary code. Called by {@link stripRustCommentsAndStrings}. */
function rustSkipEndAt(text, index) {
  if (!RUST_SPECIAL_CHARS.has(text[index])) return -1;
  for (const skipper of RUST_TOKEN_SKIPPERS) {
    const end = skipper(text, index);
    if (end >= 0) return end;
  }
  return -1;
}
/** Replaces Rust comments (including nested block comments), strings, raw strings and char literals with equal-length spaces in linear time so character offsets match the original source while preserving lifetimes and ordinary code. Called by {@link parseRustFileScopes}. @example stripRustCommentsAndStrings('/* a *\/ use x::y;') // => '       use x::y;' */
function stripRustCommentsAndStrings(text) {
  const parts = [];
  let cursor = 0;
  while (cursor < text.length) {
    const skipped = rustSkipEndAt(text, cursor);
    if (skipped >= 0) { parts.push(' '.repeat(skipped - cursor)); cursor = skipped; }
    else { parts.push(text[cursor]); cursor++; }
  }
  return parts.join('');
}
/** Advances from an opening delimiter (`{` or `[`) in comment-stripped Rust code to the index after its matching closer. Called by {@link rustItemStopAt}. */
function skipBalanced(code, start, openChar, closeChar) {
  const deltas = { [openChar]: 1, [closeChar]: -1 };
  let depth = 0, cursor = start;
  while (cursor < code.length) {
    depth += deltas[code[cursor++]] ?? 0;
    if (depth === 0) return cursor;
  }
  return code.length;
}
/** Advances past any whitespace starting at `start` in comment-stripped Rust code. Called by {@link skipLeadingRustAttributes}. */
function skipRustWhitespace(code, start) {
  let cursor = start;
  while (cursor < code.length && /\s/.test(code[cursor])) cursor++;
  return cursor;
}
/** Skips any consecutive outer `#[…]` attributes starting at `start` in comment-stripped Rust code regardless of stripped-comment whitespace width. Called by {@link skipRustItemEnd}. */
function skipLeadingRustAttributes(code, start) {
  let cursor = skipRustWhitespace(code, start);
  while (cursor < code.length && code[cursor] === '#') {
    const bracket = skipRustWhitespace(code, cursor + 1);
    if (code[bracket] !== '[') return cursor;
    cursor = skipRustWhitespace(code, skipBalanced(code, bracket, '[', ']'));
  }
  return cursor;
}
/** Whether `code` at `cursor` aborts an unclosed `<…>` scan (statement terminator, unmatched closer, or match-arm `=>`). Called by {@link skipRustAngleList}. */
const rustAngleAbortAt = (code, cursor) =>
  code[cursor] === ';' || RUST_CLOSING_DELIMS.has(code[cursor]) || code.startsWith('=>', cursor);
/** Advances past a balanced Rust `<…>` generic/const-generic list in an item signature or expression (skipping nested `{ … }`, `( … )`, `[ … ]` and `->`), falling back to `start + 1` if unclosed before `;`, `=>`, an unmatched closing delimiter, or end of file. Called by {@link rustBlockItemStepAt} and {@link rustNonItemStepAt}. */
function skipRustAngleList(code, start) {
  let depth = 0, cursor = start;
  while (cursor < code.length) {
    const ch = code[cursor];
    const closer = RUST_BALANCED_CLOSERS[ch];
    if (closer) { cursor = skipBalanced(code, cursor, ch, closer); continue; }
    if (code.startsWith('->', cursor)) { cursor += 2; continue; }
    if (rustAngleAbortAt(code, cursor)) return start + 1;
    if (ch === '<') depth++;
    else if (ch === '>' && --depth === 0) return cursor + 1;
    cursor++;
  }
  return start + 1;
}
/** Advances one step through a semicolon-terminated Rust item (`const`, `static`, `type`, `use`): skips balanced `{ … }` and `[ … ]` inside initializers until top-level `;`. Called by {@link skipRustItemEnd}. */
function rustSemicolonItemStepAt(code, cursor) {
  const ch = code[cursor];
  if (ch === ';') return { done: true, next: cursor + 1 };
  if (ch === '{') return { done: false, next: skipBalanced(code, cursor, '{', '}') };
  return { done: false, next: ch === '[' ? skipBalanced(code, cursor, '[', ']') : cursor + 1 };
}
/** Advances one step through a block-or-semicolon Rust item (`mod`, `fn`, `struct`, `enum`, `trait`, `impl`): stops at top-level `;` or balanced `{ … }`, skipping balanced `( … )`, `[ … ]` and `< … >` in signatures so const-generic `{ … }` blocks never end the item early. Called by {@link skipRustItemEnd}. */
function rustBlockItemStepAt(code, cursor) {
  const ch = code[cursor];
  if (ch === ';') return { done: true, next: cursor + 1 };
  if (ch === '{') return { done: true, next: skipBalanced(code, cursor, '{', '}') };
  if (ch === '<') return { done: false, next: skipRustAngleList(code, cursor) };
  const closer = RUST_BALANCED_CLOSERS[ch];
  return { done: false, next: closer ? skipBalanced(code, cursor, ch, closer) : cursor + 1 };
}
/** Whether `<` at `cursor` opens a generic argument list (turbofish `::<` or an adjacent capitalized type name like `HashMap<…>`) rather than a comparison operator (`x < y`). Called by {@link rustNonItemStepAt}. */
function isRustGenericAngleAt(code, cursor) {
  const prev = walkBackWhile(code, cursor - 1, ch => /\s/.test(ch));
  if (prev >= 1 && code[prev] === ':' && code[prev - 1] === ':') return true;
  if (prev !== cursor - 1 || !/\w/.test(code[prev] ?? '')) return false;
  return /[A-Z]/.test(code[walkBackWhile(code, prev, ch => /\w/.test(ch)) + 1] ?? '');
}
/** Advances one step through a `#[cfg(…)]`-annotated non-item construct (match arm, struct field, enum variant or expression), skipping balanced `<…>` generic arguments (never comparison `<`) and stopping at `,`/`;`, an unmatched enclosing `}`/`)`/`]`, or a match-arm `=> { … }` block. Called by {@link skipRustNonItemEnd}. */
function rustNonItemStepAt(code, cursor, sawArrow) {
  const ch = code[cursor];
  if (RUST_NON_ITEM_STOPS.has(ch)) return { done: true, next: cursor + 1, sawArrow };
  if (RUST_CLOSING_DELIMS.has(ch)) return { done: true, next: cursor, sawArrow };
  if (code.startsWith('=>', cursor)) return { done: false, next: cursor + 2, sawArrow: true };
  if (ch === '<' && isRustGenericAngleAt(code, cursor)) return { done: false, next: skipRustAngleList(code, cursor), sawArrow };
  const closer = RUST_BALANCED_CLOSERS[ch];
  if (!closer) return { done: false, next: cursor + 1, sawArrow };
  const next = skipBalanced(code, cursor, ch, closer);
  return { done: ch === '{' && sawArrow, next, sawArrow };
}
/** Finds the end of a `#[cfg(…)]`-annotated non-item construct (match arm, struct field, variant, statement or expression) without swallowing sibling arms or closing braces. Called by {@link skipRustItemEnd}. */
function skipRustNonItemEnd(code, start) {
  let cursor = start, sawArrow = false;
  while (cursor < code.length) {
    const step = rustNonItemStepAt(code, cursor, sawArrow);
    if (step.done) return step.next;
    cursor = step.next;
    sawArrow = step.sawArrow;
  }
  return code.length;
}
/** Skips a leading block condition immediately after `if`/`while`/`match` (such as `if { enabled() } { body }`) before locating the statement body. Called by {@link skipRustBlockExprEnd}. */
function skipRustConditionBlock(code, start) {
  const kw = /^(?:if|while|match)\b/.exec(code.slice(start, start + 8));
  if (!kw) return start;
  const afterKw = skipRustWhitespace(code, start + kw[0].length);
  return code[afterKw] === '{' ? skipBalanced(code, afterKw, '{', '}') : start;
}
/** Finds the end of a `#[cfg(…)]`-annotated block statement/expression (`if … {} [else …]`, `while`, `for`, `loop`, `match`, `unsafe {}`, `async {}`), handling block conditions and postfix `.method(…)` continuations while stopping before the next live statement. Called by {@link skipRustItemEnd}. */
function skipRustBlockExprEnd(code, start) {
  let cursor = skipRustConditionBlock(code, skipRustWhitespace(code, start));
  while (cursor < code.length) {
    const step = rustBlockItemStepAt(code, cursor);
    cursor = step.next;
    if (!step.done) continue;
    const after = skipRustWhitespace(code, cursor);
    if (code[after] === '.') return skipRustNonItemEnd(code, after);
    if (!/^else\b/.test(code.slice(after, after + 8))) return cursor;
    cursor = skipRustConditionBlock(code, skipRustWhitespace(code, after + 4));
  }
  return code.length;
}
/** Finds the end of a Rust item or construct annotated with a disabled `#[cfg(…)]`, keeping `const`/`static` initializers skipped through `;`, block statements (`if`/`while`/`for`/`loop`/`match`/`unsafe`/`async`) bounded at `}`, and match arms / fields bounded to their own entry. Called by {@link stripRustCfgTestItems}. */
function skipRustItemEnd(code, start) {
  let cursor = skipLeadingRustAttributes(code, start);
  if (code[cursor] === '{') return skipBalanced(code, cursor, '{', '}');
  RUST_ITEM_START.lastIndex = cursor;
  if (!RUST_ITEM_START.test(code)) {
    RUST_BLOCK_EXPR_START.lastIndex = cursor;
    return RUST_BLOCK_EXPR_START.test(code) ? skipRustBlockExprEnd(code, cursor) : skipRustNonItemEnd(code, cursor);
  }
  RUST_SEMICOLON_ITEM.lastIndex = cursor;
  const stepAt = RUST_SEMICOLON_ITEM.test(code) ? rustSemicolonItemStepAt : rustBlockItemStepAt;
  while (cursor < code.length) {
    const step = stepAt(code, cursor);
    if (step.done) return step.next;
    cursor = step.next;
  }
  return code.length;
}
/** Space-masks every non-overlapping span matched by `pattern` through `endOf(code, match)` at equal length so offsets stay aligned. Called by {@link stripRustCfgTestItems} and {@link maskRustMacroRules}. */
function maskRustSpans(code, pattern, endOf) {
  const parts = [];
  let cursor = 0;
  for (const match of code.matchAll(pattern)) {
    if (match.index < cursor) continue;
    const end = endOf(code, match);
    parts.push(code.slice(cursor, match.index), ' '.repeat(end - match.index));
    cursor = end;
  }
  return [...parts, code.slice(cursor)].join('');
}
/** Space-masks unconditionally disabled `#![cfg(…)]` files and `#[cfg(…)]` items (`test`, `false`, `any()`, `not(all())`, `not(true)`) at matching offsets so test-only and dead declarations neither owe explanation nor shadow external crates. Called by {@link parseRustFileScopes}. */
const stripRustCfgTestItems = code =>
  RUST_INNER_DISABLED_CFG.test(code) ? '' : maskRustSpans(code, RUST_DISABLED_CFG, (src, match) => skipRustItemEnd(src, match.index + match[0].length));
/** Space-masks unexpanded `macro_rules! <name> { … } / ( … ); / [ … ];` definitions at matching offsets so unexpanded macro tokens never create lexical scopes or local declarations. Called by {@link parseRustFileScopes}. */
const maskRustMacroRules = code =>
  maskRustSpans(code, RUST_MACRO_RULES_OPEN, (src, match) => skipBalanced(src, match.index + match[0].length - 1, match[1], RUST_BALANCED_CLOSERS[match[1]]));
/** Splits a Rust `use` brace group on top-level commas without splitting nested `{ … }` groups. Called by {@link flattenRustUseTree}. @example splitTopLevelCommas('a, b::{c, d}') // => ['a', 'b::{c, d}'] */
function splitTopLevelCommas(body) {
  const deltas = { '{': 1, '}': -1 };
  const items = [];
  let depth = 0, start = 0;
  for (let index = 0; index < body.length; index++) {
    const ch = body[index];
    depth += deltas[ch] ?? 0;
    if (ch === ',' && depth === 0) { items.push(body.slice(start, index)); start = index + 1; }
  }
  return [...items, body.slice(start)].map(item => item.trim()).filter(Boolean);
}
/** Splits a Rust path fragment (`::fallow_core::analyze`) into non-empty identifier segments, stripping any trailing `as alias` or `as r#ident`. Called by {@link flattenRustUseEntry}. */
const splitRustPath = text => text.replace(RUST_USE_ALIAS, '').trim().split('::').map(part => part.trim()).filter(Boolean);
/** Expands one top-level entry of a Rust `use` tree into `{ absolute, segments, alias }` records, preserving leading `::` and recursing into `{ … }` groups. Called by {@link flattenRustUseTree}. */
function flattenRustUseEntry(prefix, absolute, entry) {
  const trimmed = entry.trim();
  const isAbsolute = absolute || (prefix.length === 0 && trimmed.startsWith('::'));
  const body = prefix.length === 0 ? trimmed.replace(/^::\s*/, '') : trimmed;
  const open = body.indexOf('{');
  if (open < 0 || !body.endsWith('}')) {
    const aliasMatch = RUST_USE_ALIAS.exec(body);
    return [{ absolute: isAbsolute, segments: [...prefix, ...splitRustPath(body)], alias: aliasMatch ? aliasMatch[1].replace(/^r#/, '') : undefined }];
  }
  const head = splitRustPath(body.slice(0, open).replace(/::\s*$/, ''));
  return flattenRustUseTree([...prefix, ...head], isAbsolute, body.slice(open + 1, -1));
}
/** Flattens a Rust `use` tree (`::fallow_core::analyze::{find_unused, unused_files as files}`) into leaf records preserving leading `::` and aliases. Called by {@link rustUseImportsOf} and {@link addLocalUseBindings}. */
function flattenRustUseTree(prefix, absolute, body) {
  return splitTopLevelCommas(body).flatMap(entry => flattenRustUseEntry(prefix, absolute, entry));
}
/** Walks backward from `start` while characters match `predicate`. Called by {@link isInlineModBrace}. */
function walkBackWhile(code, start, predicate) {
  let cursor = start;
  while (cursor >= 0 && predicate(code[cursor])) cursor--;
  return cursor;
}
/** Whether the word `mod` ends at an index and is no end of a longer name. Called by {@link inlineModNameAtBrace}. @example endsWithMod('pub mod', 6) // => true */
const endsWithMod = (code, end) => /(?<![\w$#])mod$/.test(code.slice(Math.max(0, end - 3), end + 1));
/** Returns the inline module identifier (stripped of `r#`) when `{` at `openIndex` opens `mod <ident> { … }`, or undefined otherwise. Called by {@link buildRustScopeTree}. */
function inlineModNameAtBrace(code, openIndex) {
  const isSpace = ch => /\s/.test(ch), isWord = ch => /\w/.test(ch);
  const identEnd = walkBackWhile(code, openIndex - 1, isSpace), wordStart = walkBackWhile(code, identEnd, isWord);
  if (wordStart === identEnd) return undefined;
  const isRaw = wordStart >= 1 && code.slice(wordStart - 1, wordStart + 1) === 'r#';
  const kwEnd = walkBackWhile(code, isRaw ? wordStart - 2 : wordStart, isSpace);
  return endsWithMod(code, kwEnd) ? code.slice(wordStart + 1, identEnd + 1) : undefined;
}
/** Skips backward from a closing delimiter (`}`, `)` or `]`) in stripped Rust code to the index before its matching opener. Called by {@link headerBeforeBrace}. */
function skipBalancedBackward(code, closeIndex, closeChar, openChar) {
  let depth = 0, cursor = closeIndex;
  while (cursor >= 0) {
    const ch = code[cursor];
    if (ch === closeChar) depth++;
    else if (ch === openChar && --depth === 0) return cursor - 1;
    cursor--;
  }
  return -1;
}
/** Returns the backward `<…>` depth change at `cursor` (`>` not in `->` opens an angle group, `<` closes one). Called by {@link headerStepBackward}. */
function angleDeltaBackward(code, cursor, angleDepth) {
  const ch = code[cursor];
  if (ch === '>' && code[cursor - 1] !== '-') return 1;
  return ch === '<' && angleDepth > 0 ? -1 : 0;
}
/** Matching opening delimiters for backward skipping of `(...)`, `[...]` and const-generic `{...}` groups in Rust item headers. */
const RUST_HEADER_STOP_CHARS = new Set([';', '{']);
/** Steps one character backward in {@link headerBeforeBrace}, returning `{ done, next, angleDelta, char }` and preserving a space token boundary when skipping `(...)`/`[...]`/`{...}` groups (such as `pub(crate)trait`). Called by {@link headerBeforeBrace}. */
function headerStepBackward(code, cursor, angleDepth) {
  const ch = code[cursor];
  if (RUST_HEADER_STOP_CHARS.has(ch) || (ch === '}' && angleDepth === 0)) return { done: true, next: cursor, angleDelta: 0, char: '' };
  const opener = ch === '}' ? '{' : RUST_HEADER_OPENERS[ch];
  if (opener) return { done: false, next: skipBalancedBackward(code, cursor, ch, opener), angleDelta: 0, char: ' ' };
  return { done: false, next: cursor - 1, angleDelta: angleDeltaBackward(code, cursor, angleDepth), char: ch };
}
/** Collects the top-level item header text immediately before `{` at `openIndex` (dropping balanced `(...)`, `[...]` and const-generic `{...}` groups inside `<...>`). Called by {@link isTraitOrImplBrace}. */
function headerBeforeBrace(code, openIndex) {
  const chars = [];
  let angleDepth = 0, cursor = openIndex - 1;
  while (cursor >= 0) {
    const step = headerStepBackward(code, cursor, angleDepth);
    if (step.done) break;
    angleDepth += step.angleDelta;
    if (step.char) chars.push(step.char);
    cursor = step.next;
  }
  return chars.reverse().join('').trim();
}
/** Tells whether the `{` at `openIndex` opens a Rust `trait` or `impl` body (where `type Foo` is an associated type, not a lexical type alias). Called by {@link scopeKindForBrace}. */
const isTraitOrImplBrace = (code, openIndex) => RUST_TRAIT_OR_IMPL_HEADER.test(headerBeforeBrace(code, openIndex));
/** Creates one empty scope node for {@link buildRustScopeTree}. */
const createRustScope = (kind, modName, start, end, parent) => ({
  kind, modName, start, end, parent, children: [], localNames: new Set(), declaredMods: new Set(), declaredModPaths: new Map(), moduleAliases: new Map(),
});
/** Builds the nested `{ … }` module/trait-or-impl/block scope tree for Rust code whose `use …;` statements and `macro_rules!` bodies have been space-masked at matching offsets, tagging inline `mod` scopes with `modName`. Called by {@link parseRustFileScopes}. */
function buildRustScopeTree(codeWithoutUse) {
  const root = createRustScope('module', undefined, 0, codeWithoutUse.length, null);
  let current = root;
  for (let index = 0; index < codeWithoutUse.length; index++) {
    const ch = codeWithoutUse[index];
    if (ch === '{') {
      const modName = inlineModNameAtBrace(codeWithoutUse, index);
      const kind = modName ? 'module' : (isTraitOrImplBrace(codeWithoutUse, index) ? 'trait-or-impl' : 'block');
      const child = createRustScope(kind, modName, index, codeWithoutUse.length, current);
      current.children.push(child);
      current = child;
    } else if (ch === '}' && current.parent) {
      current.end = index;
      current = current.parent;
    }
  }
  return root;
}
/** Binary-searches sorted child scopes for the one strictly containing `offset`. Called by {@link scopeContainingOffset}. */
function childScopeContaining(children, offset) {
  let low = 0, high = children.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const scope = children[mid];
    if (offset <= scope.start) high = mid - 1;
    else if (offset >= scope.end) low = mid + 1;
    else return scope;
  }
  return undefined;
}
/** Finds the innermost Rust scope node containing character offset `offset`. Called by {@link populateRustLocalScopes}, {@link rustUseImportsOf} and {@link rustDirectImportsOf}. */
function scopeContainingOffset(root, offset) {
  let scope = root;
  while (scope.children.length) {
    const next = childScopeContaining(scope.children, offset);
    if (!next) return scope;
    scope = next;
  }
  return scope;
}
/** Returns the local identifier a flattened Rust `use` entry binds in its scope, or undefined for globs and `_`. Called by {@link addLocalUseBindings}. */
function rustUseBoundNameOf(entry) {
  if (entry.alias) return entry.alias === '_' ? undefined : entry.alias;
  const last = entry.segments.at(-1);
  if (!last || last === '*') return undefined;
  return (last === 'self' ? entry.segments.at(-2) : last)?.replace(/^r#/, '');
}
/** Skips whitespace and comments starting at `start` in raw Rust source text up to `limit`. Called by {@link rustStringLiteralAt}. */
function skipRawRustTrivia(rawText, start, limit) {
  let cursor = start;
  while (cursor < limit) {
    if (/\s/.test(rawText[cursor])) { cursor++; continue; }
    if (rawText.startsWith('//', cursor)) { cursor = skipRustLineComment(rawText, cursor); continue; }
    if (rawText.startsWith('/*', cursor)) { cursor = skipRustBlockComment(rawText, cursor); continue; }
    break;
  }
  return cursor;
}
/** Decodes a Rust `\u{…}` Unicode escape safely (enforcing Rust's 1–6 hex-digit limit after stripping `_` separators), returning an empty string on out-of-range values. Called by {@link decodeRustStringEscapes}. */
function decodeRustUnicodeEscape(uni) {
  const digits = uni.replace(/_/g, '');
  if (!digits.length || digits.length > 6) return '';
  const cp = parseInt(digits, 16);
  return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
}
/** Decodes cooked Rust string literal escape sequences (`\xNN`, `\u{…}`, line continuations, and single-char escapes) for `#[path = "…"]` attributes. Called by {@link rustStringLiteralAt}. */
function decodeRustStringEscapes(body) {
  return body.replace(RUST_STRING_ESCAPE, (_, hex, uni, simple) => {
    if (hex) return String.fromCharCode(parseInt(hex, 16));
    if (uni) return decodeRustUnicodeEscape(uni);
    return simple ? (RUST_SIMPLE_ESCAPES[simple] ?? simple) : '';
  });
}
/** Reads the decoded value of a Rust quoted or raw string literal starting at `start` in raw source text, or undefined when none begins there. Called by {@link rustPathAttrValue}. */
function rustStringLiteralAt(rawText, start, limit) {
  const pos = skipRawRustTrivia(rawText, start, limit);
  if (pos >= limit) return undefined;
  if (rawText[pos] === '"') {
    const end = skipRustQuotedString(rawText, pos);
    return end <= limit ? decodeRustStringEscapes(rawText.slice(pos + 1, end - 1)) : undefined;
  }
  const raw = RUST_RAW_STRING_OPEN.exec(rawText.slice(pos, Math.min(limit, pos + 260)));
  if (!raw) return undefined;
  const end = closeRustRawString(rawText, pos + raw[0].length, raw[1]);
  return end <= limit ? rawText.slice(pos + raw[0].length, end - 1 - raw[1].length) : undefined;
}
/** Extracts the explicit path string from an outer `#[path = "…"]` attribute span `[openBracket, closeBracket]` if it is one, or undefined otherwise. Called by {@link rustModPathBefore}. */
function rustPathAttrValue(code, rawText, openBracket, closeBracket) {
  const body = code.slice(openBracket + 1, closeBracket);
  if (!/^\s*path\s*=\s+$/.test(body)) return undefined;
  return rustStringLiteralAt(rawText, openBracket + 1 + body.indexOf('=') + 1, closeBracket);
}
/** Walks backward past an optional `pub` / `pub(…)` visibility prefix immediately before `index`. Called by {@link rustModPathBefore}. */
function skipRustVisibilityBackward(code, index) {
  let cursor = walkBackWhile(code, index, ch => /\s/.test(ch));
  if (code[cursor] === ')') cursor = walkBackWhile(code, skipBalancedBackward(code, cursor, ')', '('), ch => /\s/.test(ch));
  if (cursor >= 2 && code.slice(cursor - 2, cursor + 1) === 'pub' && (cursor === 2 || !/[\w$#]/.test(code[cursor - 3]))) {
    return walkBackWhile(code, cursor - 3, ch => /\s/.test(ch));
  }
  return cursor;
}
/** Reads any outer `#[path = "…"]` attribute value attached to a `mod` keyword at `modIndex` (offsets aligned with `rawText`), walking past optional visibility and sibling attributes. Called by {@link parseRustFileScopes}. */
function rustModPathBefore(code, rawText, modIndex) {
  let cursor = skipRustVisibilityBackward(code, modIndex - 1);
  while (cursor >= 0 && code[cursor] === ']') {
    const openBracket = skipBalancedBackward(code, cursor, ']', '[') + 1;
    const hash = walkBackWhile(code, openBracket - 1, ch => /\s/.test(ch));
    if (hash < 0 || code[hash] !== '#') return undefined;
    const found = rustPathAttrValue(code, rawText, openBracket, cursor);
    if (found !== undefined) return found;
    cursor = walkBackWhile(code, hash - 1, ch => /\s/.test(ch));
  }
  return undefined;
}
/** Rust files whose direct child `mod foo;` files live in the same folder rather than in a `<stem>/` subfolder. */
const RUST_DIR_MOD_FILES = new Set(['lib.rs', 'main.rs', 'mod.rs', 'build.rs']);
/** Returns the repository-relative folder holding out-of-line `mod foo;` files declared at the top level of `filePath` (the containing folder for directory module files, `#[path]`-loaded files and Cargo target roots such as `src/bin/tool.rs`, otherwise `<stem>`). Called by {@link moduleBaseDirOf}, {@link walkTargetModules}, {@link localUseOriginsOf} and {@link descendOneRustModule}. */
function rustFileChildDir(filePath, owner, parsed) {
  if (parsed?.viaPathAttr || RUST_DIR_MOD_FILES.has(posix.basename(filePath))) return posix.dirname(filePath);
  return owner && isCargoTargetRoot(filePath, owner) ? posix.dirname(filePath) : filePath.slice(0, -'.rs'.length);
}
/** Returns the nearest enclosing `'module'` scope for `scope` (including `scope` itself). Called by {@link inlineModChildDir}, {@link declaredModFilePath}, {@link parentModulesOf} and {@link localUseOriginsOf}. */
function enclosingModuleOf(scope) {
  let cursor = scope;
  while (cursor && cursor.kind !== 'module') cursor = cursor.parent;
  return cursor;
}
/** Computes the child-module folder for an inline `mod <modName> { … }` declared inside `parentScope`, honoring any explicit `#[path = "…"]` attribute. Called by {@link moduleBaseDirOf}, {@link walkTargetModules} and {@link descendOneRustModule}. */
function inlineModChildDir(parentScope, parentBaseDir, parentFilePath, modName) {
  const explicit = parentScope.declaredModPaths.get(modName);
  if (explicit === undefined) return posix.join(parentBaseDir, modName);
  const pathBase = enclosingModuleOf(parentScope)?.parent ? parentBaseDir : posix.dirname(parentFilePath);
  return posix.normalize(posix.join(pathBase, explicit.replace(/\\/g, '/')));
}
/** Computes the child-module folder for an enclosing module scope inside `filePath` (walking any inline `mod <name>` ancestors from the file root and honoring `#[path]`). Called by {@link parentModulesOf} and {@link localUseOriginsOf}. */
function moduleBaseDirOf(moduleScope, filePath, owner, parsedFiles) {
  const chain = [];
  for (let cursor = moduleScope; cursor?.parent; cursor = cursor.parent) {
    if (cursor.modName) chain.push({ parent: cursor.parent, name: cursor.modName });
  }
  let base = rustFileChildDir(filePath, owner, parsedFiles?.get(filePath));
  for (const { parent, name } of chain.reverse()) base = inlineModChildDir(parent, base, filePath, name);
  return base;
}
/** Tells whether `filePath` is a standard Cargo target root inside `owner` (`build.rs`, `src/lib.rs`, `src/main.rs`, `src/bin/<name>.rs`, or `src/bin/<name>/main.rs`). Called by {@link collectModuleGraph} and {@link crateRootsOf}. */
function isCargoTargetRoot(filePath, owner) {
  const rel = filePath.slice(owner.folder.length);
  return rel === 'build.rs' || rel === 'src/lib.rs' || rel === 'src/main.rs' || /^src\/bin\/[^/]+(?:\.rs|\/main\.rs)$/.test(rel);
}
/** Finds the indexed child file for a declared out-of-line `mod <name>;` (honoring any explicit `#[path = "…"]` attribute first, otherwise checking `<baseDir>/<name>.rs` and `<baseDir>/<name>/mod.rs`). Called by {@link walkTargetModules} and {@link descendOneRustModule}. */
function declaredModFilePath(scope, baseDir, filePath, name, parsedFiles) {
  const explicit = scope.declaredModPaths.get(name);
  if (explicit !== undefined) {
    const pathBase = enclosingModuleOf(scope)?.parent ? baseDir : posix.dirname(filePath);
    const resolved = posix.normalize(posix.join(pathBase, explicit.replace(/\\/g, '/')));
    return parsedFiles.has(resolved) ? { path: resolved, viaPathAttr: true } : undefined;
  }
  const directPath = `${posix.join(baseDir, name)}.rs`;
  if (parsedFiles.has(directPath)) return { path: directPath, viaPathAttr: false };
  const modPath = `${posix.join(baseDir, name)}/mod.rs`;
  return parsedFiles.has(modPath) ? { path: modPath, viaPathAttr: false } : undefined;
}
/** Deduplicates module target `{ scope, baseDir, filePath }` entries by scope node. Called by {@link superUseOriginsOf} and {@link descendRustModules}. */
function uniqueModuleTargets(targets) {
  const seen = new Set();
  return targets.filter(target => (seen.has(target.scope) ? false : (seen.add(target.scope), true)));
}
/** Records a declaring parent module `{ scope, baseDir, filePath }` for out-of-line module file `childPath`, deduplicated by parent scope. Called by {@link walkTargetModules}. */
function recordParentModule(parentsByFile, childPath, parent) {
  const list = parentsByFile.get(childPath) ?? [];
  if (!list.some(item => item.scope === parent.scope && item.filePath === parent.filePath)) list.push(parent);
  parentsByFile.set(childPath, list);
}
/** Notes that a module's file belongs to a root and to the module that declares it. Called by {@link walkTargetModules}. */
function noteModuleFile({ path, viaPathAttr }, parent, rootPath, parsedFiles, state) {
  recordParentModule(state.parentsByFile, path, parent);
  state.rootsByFile.set(path, (state.rootsByFile.get(path) ?? new Set()).add(rootPath));
  if (viaPathAttr) parsedFiles.get(path).viaPathAttr = true;
}
/** Recursively records declaring Cargo target root(s) and declaring parent module(s) for every out-of-line `.rs` file reachable through declared `mod` hops from `scope`. Called by {@link collectModuleGraph}. */
function walkTargetModules(scope, baseDir, filePath, rootPath, parsedFiles, state, visited) {
  for (const child of scope.children) {
    const nextBase = child.modName ? inlineModChildDir(scope, baseDir, filePath, child.modName) : baseDir;
    walkTargetModules(child, nextBase, filePath, rootPath, parsedFiles, state, visited);
  }
  for (const name of scope.declaredMods) {
    const found = declaredModFilePath(scope, baseDir, filePath, name, parsedFiles);
    if (!found) continue;
    noteModuleFile(found, { scope: enclosingModuleOf(scope), baseDir, filePath }, rootPath, parsedFiles, state);
    if (visited.has(found.path)) continue;
    visited.add(found.path);
    const childBase = found.viaPathAttr ? posix.dirname(found.path) : rustFileChildDir(found.path);
    walkTargetModules(parsedFiles.get(found.path).scopeRoot, childBase, found.path, rootPath, parsedFiles, state, visited);
  }
}
/** Maps every out-of-line Rust submodule file to its declaring Cargo target root(s) (`rootsByFile`) and declaring parent module(s) (`parentsByFile`) so both `crate::…` and cross-file `super::…` resolve through declared `mod` chains. Called by {@link cargoWorkspaceImportsOf}. */
function collectModuleGraph(entries, parsedFiles) {
  const state = { rootsByFile: new Map(), parentsByFile: new Map() };
  for (const { path, owner, parsed } of entries) {
    if (isCargoTargetRoot(path, owner)) {
      walkTargetModules(parsed.scopeRoot, rustFileChildDir(path, owner, parsed), path, path, parsedFiles, state, new Set([path]));
    }
  }
  return state;
}
/** Returns the declaring Cargo target root path(s) for `crate::` lookups inside `filePath`. Called by {@link localUseOriginsOf}. */
function crateRootsOf(filePath, owner, targetRootsByFile) {
  if (isCargoTargetRoot(filePath, owner)) return [filePath];
  return [...(targetRootsByFile.get(filePath) ?? [])];
}
/** Returns the declaring parent module(s) one `super::` hop above `origin`, climbing enclosing inline modules first and then cross-file declaring parents recorded in `parentsByFile`. Called by {@link superUseOriginsOf}. */
function parentModulesOf(origin, context) {
  if (origin.scope.parent) {
    const parentMod = enclosingModuleOf(origin.scope.parent);
    return [{ scope: parentMod, baseDir: moduleBaseDirOf(parentMod, origin.filePath, context.owner, context.parsedFiles), filePath: origin.filePath }];
  }
  return context.parentsByFile.get(origin.filePath) ?? [];
}
/** Steps upward through enclosing inline and cross-file parent modules for leading `super::` segments in a relative Rust `use` path. Called by {@link localUseOriginsOf}. */
function superUseOriginsOf(clean, startOrigin, context) {
  let current = [startOrigin], index = 0;
  while (clean[index] === 'super' && current.length) {
    current = uniqueModuleTargets(current.flatMap(origin => parentModulesOf(origin, context)));
    index++;
  }
  return current.map(origin => ({ ...origin, rest: clean.slice(index) }));
}
/** Tells whether `scope` directly declares or aliases a local Rust module named `name`. Called by {@link findLocalModuleScope}. */
const hasDirectLocalModule = (scope, name) =>
  scope.declaredMods.has(name) || scope.moduleAliases.has(name) || scope.children.some(child => child.modName === name);
/** Finds the innermost visible scope (walking enclosing blocks up to the enclosing module) that declares or aliases local module `name`, or undefined if none does. Called by {@link localUseOriginsOf}. */
function findLocalModuleScope(scope, name) {
  for (let cursor = scope; cursor; cursor = cursor.parent) {
    if (hasDirectLocalModule(cursor, name)) return cursor;
    if (cursor.kind === 'module') return undefined;
  }
  return undefined;
}
/** Resolves the local-crate starting `{ scope, baseDir, filePath, rest }` origin(s) for a relative Rust `use` path (`crate::`, `self::`, `super::`, `self::super::`, or a locally visible module/alias), or returns `undefined` when the path starts at an external crate. Called by {@link resolveRustUseEntry}. */
function localUseOriginsOf(clean, scope, context) {
  if (clean[0] === 'crate') {
    return crateRootsOf(context.path, context.owner, context.targetRootsByFile)
      .map(rootPath => ({ rootPath, entry: context.parsedFiles.get(rootPath) }))
      .filter(({ entry }) => Boolean(entry))
      .map(({ rootPath, entry }) => ({ scope: entry.scopeRoot, baseDir: rustFileChildDir(rootPath, context.owner, entry), filePath: rootPath, rest: clean.slice(1) }));
  }
  let rest = clean;
  const hadSelf = rest[0] === 'self';
  while (rest[0] === 'self' && rest.length > 1) rest = rest.slice(1);
  const modScope = enclosingModuleOf(scope);
  const modOrigin = { scope: modScope, baseDir: moduleBaseDirOf(modScope, context.path, context.owner, context.parsedFiles), filePath: context.path };
  if (rest[0] === 'super') return superUseOriginsOf(rest, modOrigin, context);
  if (hadSelf) return [{ ...modOrigin, rest }];
  const ownerScope = findLocalModuleScope(scope, rest[0]);
  return ownerScope ? [{ scope: ownerScope, baseDir: modOrigin.baseDir, filePath: context.path, rest }] : undefined;
}
/** Descends one declared or aliased Rust module hop (inline `mod`, out-of-line `mod;` with `#[path]`, or recorded `moduleAliases`). Called by {@link descendRustModules}. */
function descendOneRustModule(current, segment, parsedFiles) {
  const inline = current.scope.children.find(child => child.modName === segment);
  if (inline) return [{ scope: inline, baseDir: inlineModChildDir(current.scope, current.baseDir, current.filePath, segment), filePath: current.filePath }];
  if (current.scope.declaredMods.has(segment)) {
    const found = declaredModFilePath(current.scope, current.baseDir, current.filePath, segment, parsedFiles);
    if (!found) return [];
    const childBase = found.viaPathAttr ? posix.dirname(found.path) : rustFileChildDir(found.path);
    return [{ scope: parsedFiles.get(found.path).scopeRoot, baseDir: childBase, filePath: found.path }];
  }
  return current.scope.moduleAliases.get(segment) ?? [];
}
/** Advances a frontier of module targets across one segment, deduplicating by scope node. Called by {@link resolveLocalOrigin}. */
const descendRustModules = (frontier, segment, parsedFiles) =>
  uniqueModuleTargets(frontier.flatMap(target => descendOneRustModule(target, segment, parsedFiles)));
/** Resolves one local-crate origin to `{ isType, moduleTargets }`, checking declared local names authoritatively (never guessing from capitalization) and collecting module targets when the leaf names a module. Called by {@link resolveLocalOrigins}. */
function resolveLocalOrigin(origin, parsedFiles) {
  const isSelfLeaf = origin.rest.at(-1) === 'self';
  let frontier = [origin];
  for (const segment of origin.rest.slice(0, -1)) {
    frontier = descendRustModules(frontier, segment, parsedFiles);
    if (!frontier.length) return { isType: false, moduleTargets: [] };
  }
  if (isSelfLeaf) return { isType: true, moduleTargets: frontier };
  const leaf = origin.rest.at(-1);
  if (!leaf || !frontier.every(target => target.scope.localNames.has(leaf))) return { isType: false, moduleTargets: [] };
  return { isType: true, moduleTargets: descendRustModules(frontier, leaf, parsedFiles) };
}
/** Resolves every local origin in `origins`, succeeding only when every declaring origin resolves to a local type/module declaration, and merges any resolved module targets. Called by {@link resolveRustUseEntry}. */
function resolveLocalOrigins(origins, parsedFiles) {
  if (!origins.length) return { isType: false, moduleTargets: [] };
  const results = origins.map(origin => resolveLocalOrigin(origin, parsedFiles));
  if (!results.every(result => result.isType)) return { isType: false, moduleTargets: [] };
  return { isType: true, moduleTargets: uniqueModuleTargets(results.flatMap(result => result.moduleTargets)) };
}
/** Whether a multi-segment external Rust `use` path ends in a mixed-case type name under a module (`std::string::String`, `std::ffi::CStr`) rather than an ALL_CAPS constant or an enum variant (`ErrorKind::NotFound`, whose parent segment is itself uppercase). Called by {@link resolveRustUseEntry}. */
function isMixedCaseTypePath(segments) {
  const last = segments.at(-1) ?? '';
  const parent = segments.at(-2) ?? '';
  return /^[A-Z]/.test(last) && /[a-z]/.test(last) && !/^[A-Z]/.test(parent);
}
/** Resolves a single-segment Rust `use` entry (`use helpers as facade;`, `use local_struct as engine;`, `use ::backend as engine;`) to `{ isType, moduleTargets }`. Called by {@link resolveRustUseEntry}. */
function resolveSingleSegmentUse(last, absolute, scope, context) {
  if (absolute) return { isType: context.cratesByIdent.has(last), moduleTargets: [] };
  const localOrigins = localUseOriginsOf([last], scope, context);
  if (localOrigins !== undefined) return resolveLocalOrigins(localOrigins, context.parsedFiles);
  return { isType: isLocallyShadowed(scope, last) || context.cratesByIdent.has(last), moduleTargets: [] };
}
/** Resolves a flattened Rust `use` entry into `{ isType, moduleTargets }`: local-crate paths (`crate::`, `self::`, `super::`, or locally visible modules/aliases) are checked authoritatively against declared local names (never using capitalization heuristics), while external paths use `::{self}`, extern crate matching, or mixed-case type heuristics. Called by {@link applyLocalUseEntry}. */
function resolveRustUseEntry(entry, scope, context) {
  const clean = entry.segments.map(part => part.replace(/^r#/, ''));
  const last = clean.at(-1);
  if (!last || last === '*') return { isType: false, moduleTargets: [] };
  if (clean.length === 1) return resolveSingleSegmentUse(last, entry.absolute, scope, context);
  const localOrigins = entry.absolute ? undefined : localUseOriginsOf(clean, scope, context);
  if (localOrigins !== undefined) return resolveLocalOrigins(localOrigins, context.parsedFiles);
  return { isType: last === 'self' || isMixedCaseTypePath(clean), moduleTargets: [] };
}
/** Merges newly discovered module alias targets for `bound` into `scope.moduleAliases`, returning whether any new target scope was added. Called by {@link applyLocalUseEntry}. */
function addModuleAliases(scope, bound, targets) {
  if (!targets.length) return false;
  const existing = scope.moduleAliases.get(bound) ?? [];
  const added = targets.filter(target => !existing.some(item => item.scope === target.scope));
  if (!added.length) return false;
  scope.moduleAliases.set(bound, [...existing, ...added]);
  return true;
}
/** Applies one flattened Rust `use` entry to `scope` (recording type/module `localNames` and any resolved `moduleAliases`), returning whether any new binding or target was added. Called by {@link addLocalUseBindings}. */
function applyLocalUseEntry(scope, entry, context) {
  const bound = rustUseBoundNameOf(entry);
  const first = entry.segments[0]?.replace(/^r#/, '');
  if (!bound || (first === bound && context.cratesByIdent.has(bound))) return false;
  const resolved = resolveRustUseEntry(entry, scope, context);
  if (!resolved.isType) return false;
  const addedName = !scope.localNames.has(bound);
  if (addedName) scope.localNames.add(bound);
  return addModuleAliases(scope, bound, resolved.moduleTargets) || addedName;
}
/** Records non-extern-crate type/module `use` bindings and their resolved module alias targets (`use crate::helpers as facade; use facade::engine;`) in their enclosing scope, returning whether any new binding or module target was added. Called by {@link populateLocalUseBindings}. */
function addLocalUseBindings(root, code, context) {
  let changed = false;
  for (const match of code.matchAll(RUST_USE_STATEMENT)) {
    const scope = scopeContainingOffset(root, match.index);
    for (const entry of flattenRustUseTree([], false, match[1])) {
      if (applyLocalUseEntry(scope, entry, context)) changed = true;
    }
  }
  return changed;
}
/** Propagates local type/module `use` bindings and module alias targets across all parsed Rust files until fixpoint (guaranteed to terminate because scope sets and alias target sets grow monotonically over finite names and scopes). Called by {@link cargoWorkspaceImportsOf}. */
function populateLocalUseBindings(entries, parsedFiles, targetRootsByFile, parentsByFile) {
  let changed = true;
  while (changed) {
    changed = false;
    for (const { path, owner, byIdent, parsed } of entries) {
      if (addLocalUseBindings(parsed.scopeRoot, parsed.codeForDecls, { path, owner, cratesByIdent: byIdent, parsedFiles, targetRootsByFile, parentsByFile })) changed = true;
    }
  }
}
/** Records one lexical Rust type/module declaration (`mod`, `struct`, `enum`, `trait`, `union`, non-associated `type`), along with any `#[path]` override and out-of-line `mod;` marker. Called by {@link parseRustFileScopes}. */
function recordRustTypeDecl(scopeRoot, codeForScopeTree, rawText, match) {
  const scope = scopeContainingOffset(scopeRoot, match.index);
  if (match[1] === 'type' && scope.kind === 'trait-or-impl') return;
  scope.localNames.add(match[2]);
  if (match[1] !== 'mod') return;
  const modPath = rustModPathBefore(codeForScopeTree, rawText, match.index);
  if (modPath !== undefined) scope.declaredModPaths.set(match[2], modPath);
  if (codeForScopeTree[skipRustWhitespace(codeForScopeTree, match.index + match[0].length)] === ';') scope.declaredMods.add(match[2]);
}
/** Strips comments/strings and unconditionally disabled `#[cfg(…)]` items from one Rust source file, masks unexpanded `macro_rules!` bodies for declaration scanning, and builds its base scope tree with lexical type/module declarations (`mod`, `struct`, `enum`, `trait`, `union`, non-associated `type`), `#[path]` overrides and aliased `extern crate` bindings. Called by {@link cargoWorkspaceImportsOf}. */
function parseRustFileScopes(text) {
  const code = stripRustCfgTestItems(stripRustCommentsAndStrings(text));
  // Mask `use …;` statements and unexpanded `macro_rules!` bodies with equal-length spaces so scope offsets match `text` and `code` 1-to-1.
  const codeWithoutUse = code.replace(RUST_USE_STATEMENT, match => ' '.repeat(match.length));
  const codeForDecls = maskRustMacroRules(code);
  const codeForScopeTree = codeForDecls.replace(RUST_USE_STATEMENT, match => ' '.repeat(match.length));
  const scopeRoot = buildRustScopeTree(codeForScopeTree);
  for (const match of codeForScopeTree.matchAll(RUST_LOCAL_TYPE_DECL)) recordRustTypeDecl(scopeRoot, codeForScopeTree, text, match);
  for (const match of codeForScopeTree.matchAll(RUST_EXTERN_CRATE)) {
    if (match[2] && match[2] !== '_' && match[2] !== match[1]) scopeContainingOffset(scopeRoot, match.index).localNames.add(match[2]);
  }
  return { code, codeWithoutUse, codeForDecls, scopeRoot, viaPathAttr: false };
}
/** Tells whether `ident` is shadowed by a local type/module declaration visible from `scope` in Rust 2018+ (walking enclosing blocks up to and including the nearest enclosing module scope, never past a module boundary). Called by {@link rustUseImportOf} and {@link rustQualifiedImportOf}. */
function isLocallyShadowed(scope, ident) {
  for (let cursor = scope; cursor; cursor = cursor.parent) {
    if (cursor.localNames.has(ident)) return true;
    if (cursor.kind === 'module') return false;
  }
  return false;
}
/** Tells whether a flattened Rust `use` path imports a whole crate or module (`use x;`, `use x::self;`, `use x::prelude::*;`). Called by {@link rustUseImportOf}. */
const isWholeRustUse = rest => rest.length === 0 || rest.at(-1) === '*' || (rest.length === 1 && rest[0] === 'self');
/** Names the item a flattened Rust `use` path ends in, without a raw identifier's `r#`; for a trailing `self` it is the module before it. Called by {@link rustUseImportOf}. */
const rustUseLeafOf = rest => (rest.at(-1) === 'self' ? rest.at(-2) : rest.at(-1))?.replace(/^r#/, '') ?? '';
/** Converts one flattened Rust `use` entry into a workspace import record, or undefined when locally shadowed in Rust 2018+, not a dependency crate, or importing only an uppercase constant. Called by {@link rustUseImportsOf}. */
function rustUseImportOf(entry, scope, path, owner, cratesByIdent) {
  const first = entry.segments[0]?.replace(/^r#/, '');
  if (!first || (!entry.absolute && isLocallyShadowed(scope, first))) return undefined;
  const bound = cratesByIdent.get(first);
  if (!bound) return undefined;
  const { target, alias } = bound;
  const rest = entry.segments.slice(1);
  if (isWholeRustUse(rest)) return { path, owner, target, alias };
  const leaf = rustUseLeafOf(rest);
  return isUsableImportName(leaf) ? { path, owner, target, alias, name: leaf } : undefined;
}
/** Extracts workspace crate imports from Rust `use …;` statements, respecting Rust 2018+ local shadowing on relative paths and always honoring leading `::`. Called by {@link rustImportsOf}. */
function rustUseImportsOf(code, scopeRoot, path, owner, cratesByIdent) {
  const imports = [];
  for (const match of code.matchAll(RUST_USE_STATEMENT)) {
    const scope = scopeContainingOffset(scopeRoot, match.index);
    for (const entry of flattenRustUseTree([], false, match[1])) {
      const record = rustUseImportOf(entry, scope, path, owner, cratesByIdent);
      if (record) imports.push(record);
    }
  }
  return imports;
}
/** Picks the representative imported item name from a direct qualified Rust path's tail segments (`WorkspaceConfig::load` -> `WorkspaceConfig`, `analyze::find_unused` -> `find_unused`). Called by {@link rustQualifiedImportOf}. */
function rustQualifiedNameOf(rest) {
  const cleaned = rest.map(part => part.replace(/^r#/, ''));
  return cleaned.find(part => /^[A-Z]/.test(part) && isUsableImportName(part)) ?? cleaned.at(-1) ?? '';
}
/** Converts one direct qualified Rust path match into a workspace import record, or undefined when relative and shadowed by an in-scope local declaration, not a dependency crate, or only a constant. Called by {@link rustDirectImportsOf}. */
function rustQualifiedImportOf(match, scope, path, owner, cratesByIdent) {
  const ident = match[2].replace(/^r#/, '');
  if (!match[1] && isLocallyShadowed(scope, ident)) return undefined;
  const bound = cratesByIdent.get(ident);
  if (!bound) return undefined;
  const rest = match[3].split('::').map(part => part.trim()).filter(Boolean);
  const name = rustQualifiedNameOf(rest);
  return isUsableImportName(name) ? { path, owner, target: bound.target, alias: bound.alias, name } : undefined;
}
/** Extracts workspace crate imports from Rust `extern crate` items and direct qualified crate paths outside `use` statements. Called by {@link rustImportsOf}. */
function rustDirectImportsOf(codeWithoutUse, scopeRoot, path, owner, cratesByIdent) {
  const externs = [...codeWithoutUse.matchAll(RUST_EXTERN_CRATE)].map(match => cratesByIdent.get(match[1])).filter(Boolean).map(({ target, alias }) => ({ path, owner, target, alias }));
  const qualified = [...codeWithoutUse.matchAll(RUST_QUALIFIED_PATH)].map(match => rustQualifiedImportOf(match, scopeContainingOffset(scopeRoot, match.index + match[0].length - 1), path, owner, cratesByIdent)).filter(Boolean);
  return [...externs, ...qualified];
}
/** Extracts every cross-crate workspace import in one parsed Rust source file (`use`, `extern crate` and direct qualified paths, excluding comments, strings, `#[cfg(test)]` items and locally shadowed relative paths). Called by {@link cargoWorkspaceImportsOf}. */
function rustImportsForParsedFile(parsed, path, owner, cratesByIdent) {
  return [...rustUseImportsOf(parsed.code, parsed.scopeRoot, path, owner, cratesByIdent), ...rustDirectImportsOf(parsed.codeWithoutUse, parsed.scopeRoot, path, owner, cratesByIdent)];
}
/** Picks the `[workspace.dependencies]` table for `owner`: when `[package] workspace = "…"` is declared, resolves strictly against that explicit workspace root (never falling back to an unrelated ancestor); otherwise uses the nearest ancestor Cargo workspace root owning `owner.folder`. Called by {@link cargoWorkspaceImportsOf}. */
function workspaceDepsForOwner(owner, workspaceScopes) {
  if (owner.workspacePath) {
    const explicitFolder = resolveCargoPathFolder(owner.folder, owner.workspacePath);
    return (explicitFolder === undefined ? undefined : workspaceScopes.find(scope => scope.folder === explicitFolder))?.deps ?? new Map();
  }
  return workspaceScopes.find(scope => owner.folder.startsWith(scope.folder))?.deps ?? new Map();
}
/** Resolves the normalized local crate folder referenced by `dep`, either directly via `dep.localPath` or inherited via `workspace = true` from the owning workspace's `[workspace.dependencies]`. Called by {@link resolveCargoWorkspaceDep}. */
function cargoDepFolderOf(dep, ownerFolder, workspaceDeps) {
  if (dep.localPath) return resolveCargoPathFolder(ownerFolder, dep.localPath);
  const inherited = dep.workspace ? workspaceDeps.get(dep.key) : undefined;
  return inherited ? resolveCargoPathFolder(inherited.baseFolder, inherited.localPath) : undefined;
}
/** Resolves one Cargo dependency entry (inheriting from `[workspace.dependencies]` when `workspace = true`) to its target workspace crate folder and effective rename, or undefined for registry dependencies without a local `path`. Called by {@link ownerCratesByIdent}. */
function resolveCargoWorkspaceDep(dep, ownerFolder, workspaceDeps, cratesByFolder) {
  const folder = cargoDepFolderOf(dep, ownerFolder, workspaceDeps);
  const target = folder === undefined ? undefined : cratesByFolder.get(folder);
  if (!target) return undefined;
  const renamed = dep.renamed || Boolean(dep.workspace && workspaceDeps.get(dep.key)?.renamed);
  const ident = renamed ? dep.key.replace(/-/g, '_') : target.importName;
  return { ident, target, alias: renamed ? ident : undefined };
}
/** Maps the Rust crate identifiers actually in scope for one dependency table (`[dependencies]` or `[build-dependencies]`) of `owner`, resolving only local workspace `path` dependencies (direct or inherited via `workspace = true`) so same-named registry crates never collide with workspace members. Called by {@link cargoWorkspaceImportsOf}. */
function ownerCratesByIdent(owner, depList, workspaceDeps, cratesByFolder) {
  const byIdent = new Map();
  for (const dep of depList) {
    const resolved = resolveCargoWorkspaceDep(dep, owner.folder, workspaceDeps, cratesByFolder);
    if (resolved && resolved.target !== owner) byIdent.set(resolved.ident, { target: resolved.target, alias: resolved.alias });
  }
  return byIdent;
}
/** Whether `path` is the build script `<owner.folder>build.rs`, which compiles with `[build-dependencies]` rather than `[dependencies]`. Called by {@link cargoWorkspaceImportsOf}. */
const isCrateBuildScript = (path, owner) => path === `${owner.folder}build.rs`;
/** Every cross-crate value a Cargo workspace crate's `.rs` files import from workspace crates listed in the matching Cargo dependency scope (`build.rs` uses `[build-dependencies]`, all other `.rs` files use `[dependencies]`). Called by {@link workspaceShortfallsOf}. */
async function cargoWorkspaceImportsOf(crates, workspaceScopes, codeFiles, textOf) {
  const cratesByFolder = new Map(crates.map(crate => [crate.folder, crate]));
  const depMaps = new Map(crates.map(crate => {
    const workspaceDeps = workspaceDepsForOwner(crate, workspaceScopes);
    return [crate, { normal: ownerCratesByIdent(crate, crate.dependencies, workspaceDeps, cratesByFolder), build: ownerCratesByIdent(crate, crate.buildDependencies, workspaceDeps, cratesByFolder) }];
  }));
  const rustFiles = codeFiles.filter(file => RUST_FILE.test(file) && !RUST_TEST_OR_BENCH_PATH.test(file));
  // Pre-parse lexical module declarations for every Rust file belonging to a crate with local deps so `use crate::…` resolves through actual declared `mod` hops.
  const entries = [], parsedFiles = new Map();
  for (const path of rustFiles) {
    const owner = ownerOf(path, crates);
    const scope = owner ? depMaps.get(owner) : undefined;
    const byIdent = scope ? (isCrateBuildScript(path, owner) ? scope.build : scope.normal) : undefined;
    if (!byIdent?.size) continue;
    const parsed = parseRustFileScopes(await textOf(path));
    parsedFiles.set(path, parsed);
    entries.push({ path, owner, byIdent, parsed });
  }
  const { rootsByFile, parentsByFile } = collectModuleGraph(entries, parsedFiles);
  populateLocalUseBindings(entries, parsedFiles, rootsByFile, parentsByFile);
  return entries.flatMap(({ path, owner, byIdent, parsed }) => rustImportsForParsedFile(parsed, path, owner, byIdent));
}
/** Replaces non-newline characters of a skipped SFC markup slice with nothing so every remaining script line keeps its exact 1-based physical line number. Called by {@link scriptTextOf}. */
const keepLineBreaks = slice => slice.replace(/[^\n]/g, '');
/** Width of a backslash escape in template text (`3` for `\\\r\n`, `2` otherwise). Called by {@link stepSfcTemplateBody}. */
const templateEscapeWidth = (text, pos) => (text[pos + 1] === '\r' && text[pos + 2] === '\n' ? 3 : 2);
/** Advances one character inside template-text mode of a JS template literal (handling LF/CRLF escapes, nested backticks, and `${` openings). Called by {@link advanceSfcTemplate}. */
function stepSfcTemplateBody(text, pos, exprDepths) {
  const ch = text[pos];
  if (ch === '\\') return { pos: pos + templateEscapeWidth(text, pos), inTemplate: true, done: false };
  if (ch === '`') return { pos: pos + 1, inTemplate: !exprDepths.length, done: !exprDepths.length };
  if (ch === '$' && text[pos + 1] === '{') { exprDepths.push(1); return { pos: pos + 2, inTemplate: false, done: false }; }
  return { pos: pos + 1, inTemplate: true, done: false };
}
/** Advances one step inside `${ ... }` expression mode of a JS template literal, skipping nested strings, comments, regexes, and backticks in linear time. Called by {@link advanceSfcTemplate}. */
function stepSfcTemplateExpr(text, pos, exprDepths, regexCache) {
  const skipped = advanceNonTemplateJsToken(text, pos, regexCache);
  if (skipped >= 0) return { pos: skipped, inTemplate: false };
  const ch = text[pos];
  if (ch === '`') return { pos: pos + 1, inTemplate: true };
  if (ch === '{') { exprDepths[exprDepths.length - 1] += 1; return { pos: pos + 1, inTemplate: false }; }
  if (ch === '}') {
    exprDepths[exprDepths.length - 1] -= 1;
    if (exprDepths[exprDepths.length - 1] === 0) { exprDepths.pop(); return { pos: pos + 1, inTemplate: true }; }
  }
  return { pos: pos + 1, inTemplate: false };
}
/** Advances past a JS template literal starting at `start` (handling nested `${...}` expressions and nested backticks) in linear time. Called by {@link moduleTokenAt} and {@link advanceSfcJsToken}. */
function advanceSfcTemplate(text, start, regexCache = createRegexScanCache()) {
  const exprDepths = [];
  let inTemplate = true, pos = start + 1;
  while (pos < text.length) {
    const step = inTemplate ? stepSfcTemplateBody(text, pos, exprDepths) : stepSfcTemplateExpr(text, pos, exprDepths, regexCache);
    if (step.done) return step.pos;
    pos = step.pos; inTemplate = step.inTemplate;
  }
  return text.length;
}
/** Advances past a JS string, template literal, comment or regex literal at `pos`, or returns `-1` when `pos` does not start one. Called by {@link sliceAstroFrontmatter}, {@link findSfcScriptClose}, {@link skipSfcBraces}, and {@link stepSfcMarkupExpr}. */
function advanceSfcJsToken(text, pos, regexCache) {
  if (text[pos] === '`') return advanceSfcTemplate(text, pos, regexCache);
  return advanceNonTemplateJsToken(text, pos, regexCache);
}
/** Whether `ch` is HTML5 ASCII whitespace (space, tab, LF, CR, FF). */
const isHtmlAsciiSpace = ch => ch !== undefined && HTML_ASCII_SPACE.test(ch);
/** Creates an `'expr'` frame with an O(1) open-JSX-tag count map. Called by {@link stepSfcMarkupOpenBrace} and {@link skipAstroAttrBraces}. */
const createExprFrame = lastTokenEnd => ({ kind: 'expr', braceDepth: 1, lastTokenEnd, jsxTagCounts: new Map() });
/** Advances past a balanced Astro `{ ... }` opening-tag attribute expression, allowing nested JSX markup (such as `header={<div>It's fine</div>}` or `text={<span>api/*</span>}`) without letting JSX text apostrophes or `/*` eat the closing `}`. Called by {@link skipSfcBraces}. */
function skipAstroAttrBraces(text, start, regexCache, propDepth) {
  const state = {
    parts: [],
    frames: [createExprFrame(start)],
    templateDepth: 1,
    fileKind: 'astro',
    propDepth,
    regexCache,
    htmlDelim: /[<{]/g,
    jsxDelim: /[<{}]/g,
    exprDelim: /["'`/{}<]/g,
  };
  let pos = start + 1;
  while (pos < text.length && state.frames.length > 0) {
    pos = state.frames.at(-1).kind === 'expr' ? stepSfcMarkupExpr(text, pos, state) : stepSfcMarkupHtml(text, pos, state);
  }
  return pos;
}
/** Advances past one JS token (or JSX `/>` closer in deep-prop fallback) inside {@link skipPlainSfcBraces}. */
function advancePlainBraceToken(text, pos, regexCache, skipJsxSelfClose) {
  if (skipJsxSelfClose && text[pos] === '/' && text[pos + 1] === '>') return pos + 2;
  return advanceSfcJsToken(text, pos, regexCache);
}
/** Advances past balanced `{ ... }` iteratively using JS token skipping (ignoring JSX `/>` closers when falling back past {@link MAX_JSX_PROP_DEPTH}). Called by {@link skipSfcBraces}. */
function skipPlainSfcBraces(text, start, regexCache, skipJsxSelfClose = false) {
  let depth = 1, pos = start + 1;
  while (pos < text.length) {
    const next = advancePlainBraceToken(text, pos, regexCache, skipJsxSelfClose);
    if (next >= 0) { pos = next; continue; }
    if (text[pos] === '{') depth += 1;
    else if (text[pos] === '}' && --depth === 0) return pos + 1;
    pos += 1;
  }
  return text.length;
}
/** Advances past balanced `{ ... }` inside an opening SFC HTML tag attribute so `>` inside expressions never ends the tag early (with bounded JSX-aware prop scanning for `.astro`). Called by {@link advanceSfcTagAttr}, {@link readSfcScriptAttrValue}, and {@link stepSfcScriptAttr}. */
function skipSfcBraces(text, start, regexCache, fileKind, propDepth = 0) {
  if (fileKind === 'astro' && propDepth < MAX_JSX_PROP_DEPTH) return skipAstroAttrBraces(text, start, regexCache, propDepth + 1);
  return skipPlainSfcBraces(text, start, regexCache, fileKind === 'astro');
}
/** Tells whether a quote at `pos` opens an HTML attribute value (preceded by `=`, ignoring HTML5 ASCII whitespace) rather than prose punctuation such as an apostrophe in `It's`. Called by {@link advanceSfcTagAttr}. */
function isSfcAttributeQuote(text, pos) {
  let back = pos - 1;
  while (back >= 0 && isHtmlAsciiSpace(text[back])) back -= 1;
  return back >= 0 && text[back] === '=';
}
/** Advances past a `=`-preceded quoted attribute value or balanced `{ ... }` expression inside an opening SFC tag; returns `-1` for an unclosed quote and `0` when `pos` opens neither. Called by {@link scanSfcOpenTagEnd}. */
function advanceSfcTagAttr(text, pos, regexCache, fileKind, propDepth) {
  const ch = text[pos];
  if (ch === '{') return skipSfcBraces(text, pos, regexCache, fileKind, propDepth);
  if ((ch !== '"' && ch !== "'") || !isSfcAttributeQuote(text, pos)) return 0;
  const close = text.indexOf(ch, pos + 1);
  return close >= 0 ? close + 1 : -1;
}
/** Returns the interrupt offset when `pos` inside an opening tag hits an unquoted `<`, bare `}`, or bare `&&`/`||`, or `-1` otherwise. Called by {@link scanSfcOpenTagEnd}, {@link scanSfcScriptOpenTag}, and {@link isUnquotedAttrChar}. */
function openTagInterruptAt(text, pos) {
  const ch = text[pos];
  if (ch === '<' || ch === '}') return pos;
  if ((ch === '&' && text[pos + 1] === '&') || (ch === '|' && text[pos + 1] === '|')) return pos + 2;
  return -1;
}
/** Scans a non-`<script>` opening SFC HTML tag after its tag name without backtracking: returns `{ end }` on `>`, `{ interrupted }` on an unquoted `<`, bare `}`, or bare `&&`/`||`, or `{ eof: true }`. Called by {@link stepSfcOpenTag}. */
function scanSfcOpenTagEnd(text, start, regexCache, fileKind, propDepth) {
  for (let pos = start; pos < text.length; ) {
    const attrEnd = advanceSfcTagAttr(text, pos, regexCache, fileKind, propDepth);
    if (attrEnd < 0) return { eof: true };
    if (attrEnd > 0) { pos = attrEnd; continue; }
    if (text[pos] === '>') return { end: pos + 1 };
    const interrupted = openTagInterruptAt(text, pos);
    if (interrupted >= 0) return { interrupted };
    pos += 1;
  }
  return { eof: true };
}
/** Advances `pos` past HTML5 ASCII whitespace. Called by {@link readSfcScriptAttrValue} and {@link stepSfcScriptAttr}. */
function skipAsciiSpace(text, pos) {
  let cursor = pos;
  while (cursor < text.length && isHtmlAsciiSpace(text[cursor])) cursor += 1;
  return cursor;
}
/** Trims leading and trailing HTML5 ASCII whitespace (space, tab, LF, CR, FF) in O(n) linear time without regex backtracking. Called by {@link isExecutableScriptType}. */
function trimHtmlAsciiSpace(value) {
  let start = 0, end = value.length;
  while (start < end && isHtmlAsciiSpace(value[start])) start += 1;
  while (end > start && isHtmlAsciiSpace(value[end - 1])) end -= 1;
  return value.slice(start, end);
}
/** Reports whether a captured first static top-level `type` attribute value denotes executable JS/TS. Called by {@link scanSfcScriptOpenTag}. */
function isExecutableScriptType(firstType) {
  if (firstType === undefined) return true;
  const semi = firstType.indexOf(';');
  const mime = semi >= 0 ? firstType.slice(0, semi) : firstType;
  return SFC_EXECUTABLE_SCRIPT_TYPES.has(wikiAsciiLowerCase(trimHtmlAsciiSpace(mime)));
}
/** Whether `text[pos]` continues an unquoted HTML attribute value inside an opening tag. Called by {@link readSfcScriptAttrValue}. */
const isUnquotedAttrChar = (text, pos) => !isHtmlAsciiSpace(text[pos]) && text[pos] !== '>' && openTagInterruptAt(text, pos) < 0;
/** Reports whether `inner` (a trimmed string already starting and ending with `quote`) holds no unescaped inner `quote`. Called by {@link staticBraceStringValue}. */
function isSingleStaticQuotedBody(inner, quote) {
  let pos = 1;
  while (pos < inner.length - 1) {
    if (inner[pos] === '\\') { pos += 2; continue; }
    if (inner[pos] === quote) return false;
    pos += 1;
  }
  return pos === inner.length - 1;
}
/** Extracts a single static JS string literal (`"..."`, `'...'`, or substitution-free template) from a `{ ... }` attribute expression, or `undefined` when dynamic. Called by {@link readSfcScriptAttrValue}. */
function staticBraceStringValue(text, braceStart, braceEnd) {
  const inner = trimHtmlAsciiSpace(text.slice(braceStart + 1, braceEnd - 1));
  const quote = inner[0];
  if (!/^(["'`])[^]*\1$/.test(inner)) return undefined;
  if (quote === '`' && inner.includes('${')) return undefined;
  return isSingleStaticQuotedBody(inner, quote) ? inner.slice(1, -1) : undefined;
}
/** Reads one attribute value after `=` inside a `<script>` opening tag in a single pass, returning `{ value, nextPos }` or `{ eof: true }` on an unclosed quote. Called by {@link stepSfcScriptAttr}. */
function readSfcScriptAttrValue(text, start, regexCache, fileKind, propDepth) {
  const pos = skipAsciiSpace(text, start), ch = text[pos];
  if (ch === '"' || ch === "'") {
    const close = text.indexOf(ch, pos + 1);
    return close < 0 ? { eof: true } : { value: text.slice(pos + 1, close), nextPos: close + 1 };
  }
  if (ch === '{') {
    const nextPos = skipSfcBraces(text, pos, regexCache, fileKind, propDepth);
    return { value: staticBraceStringValue(text, pos, nextPos), nextPos };
  }
  let end = pos;
  while (end < text.length && isUnquotedAttrChar(text, end)) end += 1;
  return { value: text.slice(pos, end), nextPos: end };
}
/** Reads one top-level attribute (or `{...}` spread) at `pos` inside a `<script>` opening tag. Called by {@link scanSfcScriptOpenTag}. */
function stepSfcScriptAttr(text, pos, regexCache, fileKind, propDepth) {
  if (text[pos] === '{') return { name: '', value: undefined, nextPos: skipSfcBraces(text, pos, regexCache, fileKind, propDepth) };
  SFC_SCRIPT_ATTR_NAME.lastIndex = pos;
  const nameMatch = SFC_SCRIPT_ATTR_NAME.exec(text);
  if (!nameMatch) return { name: '', value: undefined, nextPos: pos + 1 };
  const name = wikiAsciiLowerCase(nameMatch[0]);
  const afterName = skipAsciiSpace(text, SFC_SCRIPT_ATTR_NAME.lastIndex);
  if (text[afterName] !== '=') return { name, value: '', nextPos: afterName };
  const parsed = readSfcScriptAttrValue(text, afterName + 1, regexCache, fileKind, propDepth);
  return parsed.eof ? { eof: true } : { name, value: parsed.value, nextPos: parsed.nextPos };
}
/** Updates single-pass `<script>` attribute classification (`hasSrc` and first static `type`). Called by {@link scanSfcScriptOpenTag}. */
function recordScriptAttr(flags, attr) {
  if (attr.name === 'src') flags.hasSrc = true;
  else if (attr.name === 'type' && flags.firstType === undefined && attr.value !== undefined) flags.firstType = attr.value;
}
/** Scans a `<script ...>` opening tag and classifies its top-level `src` and first static `type` attributes in a single O(n) pass without reparsing braced attributes. Called by {@link stepSfcOpenTag}. */
function scanSfcScriptOpenTag(text, start, regexCache, fileKind, propDepth) {
  const flags = { hasSrc: false, firstType: undefined };
  for (let pos = start; pos < text.length; ) {
    SFC_ATTR_SEP.lastIndex = pos;
    SFC_ATTR_SEP.exec(text);
    pos = SFC_ATTR_SEP.lastIndex;
    if (pos >= text.length) return { eof: true };
    if (text[pos] === '>') return { end: pos + 1, executable: !flags.hasSrc && isExecutableScriptType(flags.firstType) };
    const interrupted = openTagInterruptAt(text, pos);
    if (interrupted >= 0) return { interrupted };
    const attr = stepSfcScriptAttr(text, pos, regexCache, fileKind, propDepth);
    if (attr.eof) return { eof: true };
    recordScriptAttr(flags, attr);
    pos = attr.nextPos;
  }
  return { eof: true };
}
/** Finds the closing `</script>` tag starting from `contentStart`, ignoring `</script>` inside JS strings, templates, regexes and comments. Called by {@link sliceSfcScriptElement}. */
function findSfcScriptClose(text, contentStart, regexCache) {
  for (let pos = contentStart; pos < text.length; ) {
    const next = advanceSfcJsToken(text, pos, regexCache);
    if (next >= 0) { pos = next; continue; }
    SFC_CLOSE_SCRIPT.lastIndex = pos;
    if (SFC_CLOSE_SCRIPT.exec(text)) return { contentEnd: pos, afterTag: SFC_CLOSE_SCRIPT.lastIndex };
    pos += 1;
  }
  return { contentEnd: text.length, afterTag: text.length };
}
/** Returns the offset immediately after a closing Astro `---` fence at line start `pos`, or `-1` when `pos` does not hold one. Called by {@link sliceAstroFrontmatter}. */
function astroCloseFenceEnd(text, pos) {
  ASTRO_CLOSE_FENCE.lastIndex = pos;
  if (!ASTRO_CLOSE_FENCE.exec(text)) return -1;
  const end = ASTRO_CLOSE_FENCE.lastIndex;
  if (text[end] === '\r') return text[end + 1] === '\n' ? end + 2 : end + 1;
  return text[end] === '\n' ? end + 1 : end;
}
/** Extracts Astro leading `--- ... ---` frontmatter while preserving exact 1-based physical line numbers and ignoring `---` inside JS strings, templates, regexes and comments. Called by {@link scriptTextOf}. */
function sliceAstroFrontmatter(text) {
  const open = ASTRO_OPEN_FENCE.exec(text);
  if (!open) return { chunk: '', nextPos: 0 };
  const start = open[0].length, regexCache = createRegexScanCache();
  for (let pos = start; pos < text.length; ) {
    const afterFence = pos === start || text[pos - 1] === '\n' ? astroCloseFenceEnd(text, pos) : -1;
    if (afterFence >= 0) return { chunk: keepLineBreaks(open[0]) + text.slice(start, pos) + keepLineBreaks(text.slice(pos, afterFence)), nextPos: afterFence };
    const next = advanceSfcJsToken(text, pos, regexCache);
    pos = next >= 0 ? next : pos + 1;
  }
  return { chunk: keepLineBreaks(open[0]) + text.slice(start), nextPos: text.length };
}
/** Advances past the closing tag of a raw-text/RCDATA element (`script`, `style`, `textarea`, `title`) from `openEnd`, or to `text.length` when unclosed. Called by {@link sliceSfcScriptElement} and {@link dispatchSfcOpenTag}. */
function advanceRawTagClose(text, openEnd, tagName) {
  const matcher = SFC_RAW_CLOSE_TAGS.get(tagName);
  matcher.lastIndex = openEnd;
  return matcher.exec(text) ? matcher.lastIndex : text.length;
}
/** Slices one `<script>` element for {@link dispatchSfcOpenTag}: non-JS or `src` data blocks advance via raw-text `</script>` matching (so `//` in `text/plain` or JSON URLs never hides `</script>`), while executable JS/TS blocks scan via {@link findSfcScriptClose} (even inside `<template>`) and emit their body only when `templateDepth === 0`. */
function sliceSfcScriptElement(text, lt, openEnd, executable, templateDepth, regexCache) {
  if (!executable) {
    const afterRaw = advanceRawTagClose(text, openEnd, 'script');
    return { chunk: keepLineBreaks(text.slice(lt, afterRaw)), nextPos: afterRaw, templateDepth };
  }
  const { contentEnd, afterTag } = findSfcScriptClose(text, openEnd, regexCache);
  const emit = templateDepth === 0;
  const scriptBody = emit ? text.slice(openEnd, contentEnd) : undefined;
  const body = emit ? scriptBody : keepLineBreaks(text.slice(openEnd, contentEnd));
  const closeBreaks = keepLineBreaks(text.slice(contentEnd, afterTag));
  const closeSep = emit && !closeBreaks ? ';' : closeBreaks;
  return { chunk: keepLineBreaks(text.slice(lt, openEnd)) + body + closeSep, nextPos: afterTag, templateDepth, scriptBody };
}
/** Whether the attribute slice of an opening tag ends with `/` (ignoring trailing HTML5 ASCII whitespace only). Called by {@link dispatchSfcOpenTag}. */
function isSelfClosingAttrSlice(text, afterName, openEnd) {
  let back = openEnd - 2;
  while (back >= afterName && isHtmlAsciiSpace(text[back])) back -= 1;
  return back >= afterName && text[back] === '/';
}
/** Applies tag-specific handling (`<script>`, raw RCDATA `<style>`/`<textarea>`/`<title>`, `<template>`, or ordinary element) once {@link stepSfcOpenTag} has found a complete opening tag. */
function dispatchSfcOpenTag(text, lt, tagName, afterName, open, templateDepth, regexCache) {
  if (isSelfClosingAttrSlice(text, afterName, open.end)) return { chunk: keepLineBreaks(text.slice(lt, open.end)), nextPos: open.end, templateDepth };
  if (tagName === 'script') return sliceSfcScriptElement(text, lt, open.end, open.executable, templateDepth, regexCache);
  if (SFC_RAW_CLOSE_TAGS.has(tagName)) {
    const afterRaw = advanceRawTagClose(text, open.end, tagName);
    return { chunk: keepLineBreaks(text.slice(lt, afterRaw)), nextPos: afterRaw, templateDepth };
  }
  if (tagName === 'template') return { chunk: keepLineBreaks(text.slice(lt, open.end)), nextPos: open.end, templateDepth: templateDepth + 1, openedTag: 'template' };
  const openedTag = SFC_VOID_ELEMENTS.has(tagName) ? undefined : tagName;
  return { chunk: keepLineBreaks(text.slice(lt, open.end)), nextPos: open.end, templateDepth, openedTag };
}
/** Handles one opening tag (or empty JSX fragment `<>`) encountered in {@link stepSfcTag} and returns the line-preserving output chunk, next scan offset, updated `<template>` nesting depth, and optional opened tag name. */
function stepSfcOpenTag(text, lt, templateDepth, regexCache, fileKind, propDepth) {
  if (text[lt + 1] === '>') return { chunk: '', nextPos: lt + 2, templateDepth, openedTag: '' };
  SFC_TAG_NAME.lastIndex = lt + 1;
  const tagMatch = SFC_TAG_NAME.exec(text);
  if (!tagMatch) return { chunk: '', nextPos: lt + 1, templateDepth };
  const tagName = wikiAsciiLowerCase(tagMatch[1]), afterName = SFC_TAG_NAME.lastIndex;
  const open = tagName === 'script'
    ? scanSfcScriptOpenTag(text, afterName, regexCache, fileKind, propDepth)
    : scanSfcOpenTagEnd(text, afterName, regexCache, fileKind, propDepth);
  if (open.eof) return { chunk: keepLineBreaks(text.slice(lt)), nextPos: text.length, templateDepth };
  if (open.interrupted !== undefined) return { chunk: keepLineBreaks(text.slice(lt, open.interrupted)), nextPos: open.interrupted, templateDepth };
  return dispatchSfcOpenTag(text, lt, tagName, afterName, open, templateDepth, regexCache);
}
/** Handles a sticky closing HTML/JSX tag at `lt` (`</name>` or `</>`), advancing only to `lt + 1` on non-match so `</b/.test(s)` or `</template+b}` never scans past a later `<script>`. Called by {@link stepSfcTag}. */
function stepSfcCloseTag(text, lt, templateDepth) {
  SFC_CLOSE_TAG.lastIndex = lt;
  const closed = SFC_CLOSE_TAG.exec(text);
  if (!closed) return { chunk: '', nextPos: lt + 1, templateDepth };
  const closedTag = closed[1] === undefined ? '' : wikiAsciiLowerCase(closed[1]);
  const nextDepth = closedTag === 'template' && templateDepth > 0 ? templateDepth - 1 : templateDepth;
  return { chunk: keepLineBreaks(closed[0]), nextPos: SFC_CLOSE_TAG.lastIndex, templateDepth: nextDepth, closedTag };
}
/** Dispatches one `<…>` token at `lt` (HTML comment including abrupt `<!-->`/`<!--->`, SVG `<![CDATA[...]]>`, closing tag, or opening tag) for {@link applySfcTag}. */
function stepSfcTag(text, lt, templateDepth, regexCache, fileKind, propDepth) {
  if (text.startsWith('<!--', lt)) {
    const endComment = text.indexOf('-->', lt + 2);
    const nextPos = endComment >= 0 ? endComment + 3 : text.length;
    return { chunk: keepLineBreaks(text.slice(lt, nextPos)), nextPos, templateDepth };
  }
  if (text.startsWith('<![CDATA[', lt)) {
    const endCdata = text.indexOf(']]>', lt + 9);
    const nextPos = endCdata >= 0 ? endCdata + 3 : text.length;
    return { chunk: keepLineBreaks(text.slice(lt, nextPos)), nextPos, templateDepth };
  }
  if (text[lt + 1] === '/') return stepSfcCloseTag(text, lt, templateDepth);
  return stepSfcOpenTag(text, lt, templateDepth, regexCache, fileKind, propDepth);
}
/** Whether `pos` sits on the closing `}}` of a Vue mustache interpolation at zero nested brace depth. Called by {@link skipVueMustache}. */
const isVueMustacheEnd = (text, pos, depth) => depth === 0 && text[pos] === '}' && text[pos + 1] === '}';
/** Skips a Vue `{{ ... }}` mustache interpolation inside `<template>`, respecting JS strings, templates, comments, regexes, and nested `{ ... }` object literals. Called by {@link stepSfcMarkupOpenBrace}. */
function skipVueMustache(text, start, regexCache) {
  let depth = 0;
  for (let pos = start + 2; pos < text.length; ) {
    const next = advanceSfcJsToken(text, pos, regexCache);
    if (next >= 0) { pos = next; continue; }
    if (isVueMustacheEnd(text, pos, depth)) return pos + 2;
    if (text[pos] === '{') depth += 1;
    else if (text[pos] === '}' && depth > 0) depth -= 1;
    pos += 1;
  }
  return text.length;
}
/** Updates the open-JSX-tag count map on an enclosing `'expr'` frame so unmatched closing tags reject in O(1). Called by {@link updateJsxFrame}, {@link popJsxFramesTo}, and {@link unwindSfcJsxOnBrace}. */
function adjustJsxTagCount(counts, tagName, delta) {
  const next = (counts.get(tagName) ?? 0) + delta;
  if (next <= 0) counts.delete(tagName);
  else counts.set(tagName, next);
}
/** Finds the nearest active `'jsx'` frame matching `tagName` above the innermost `'expr'` frame, rejecting unmatched tags in O(1) via `jsxTagCounts`. Called by {@link updateJsxFrame}. */
function findSfcJsxFrame(frames, tagName) {
  const top = frames.at(-1);
  if (!top || top.kind !== 'jsx' || !top.owner.jsxTagCounts.has(tagName)) return -1;
  for (let i = frames.length - 1; i >= 0; i -= 1) {
    if (frames[i].kind === 'expr') return -1;
    if (frames[i].tagName === tagName) return i;
  }
  return -1;
}
/** Pops `'jsx'` frames down through `matchIndex` (updating tag counts and releasing any leaked `<template>` depth) and refreshes the newly exposed `'expr'` frame's `lastTokenEnd` to `closeEnd - 1` so `canStartJsRegexAt` stays O(1). Called by {@link updateJsxFrame}. */
function popJsxFramesTo(state, matchIndex, closeEnd) {
  while (state.frames.length > matchIndex) {
    const popped = state.frames.pop();
    adjustJsxTagCount(popped.owner.jsxTagCounts, popped.tagName, -1);
    if (state.frames.length > matchIndex && popped.tagName === 'template' && state.templateDepth > 0) state.templateDepth -= 1;
  }
  const exposed = state.frames.at(-1);
  if (exposed?.kind === 'expr') exposed.lastTokenEnd = closeEnd - 1;
}
/** Updates active JSX frames in `state` when a complete opening or closing tag is consumed inside an Astro `{...}` expression. Called by {@link applySfcTag}. */
function updateJsxFrame(state, step) {
  const top = state.frames.at(-1);
  if (!top) return;
  if (step.openedTag !== undefined) {
    const owner = top.kind === 'expr' ? top : top.owner;
    adjustJsxTagCount(owner.jsxTagCounts, step.openedTag, 1);
    state.frames.push({ kind: 'jsx', tagName: step.openedTag, owner });
    return;
  }
  if (step.closedTag === undefined || top.kind !== 'jsx') return;
  const matchIndex = findSfcJsxFrame(state.frames, step.closedTag);
  if (matchIndex >= 0) popJsxFramesTo(state, matchIndex, step.nextPos);
}
/** Recovers from a bare `}` inside an unclosed JSX element within `{...}` by unwinding unclosed `'jsx'` frames back to the enclosing `'expr'` frame and closing that brace. Called by {@link stepSfcMarkupHtml}. */
function unwindSfcJsxOnBrace(state, pos) {
  while (state.frames.length > 0) {
    const top = state.frames.at(-1);
    if (top.kind === 'expr') {
      top.braceDepth -= 1;
      if (top.braceDepth === 0) state.frames.pop();
      else top.lastTokenEnd = pos;
      return;
    }
    state.frames.pop();
    adjustJsxTagCount(top.owner.jsxTagCounts, top.tagName, -1);
    if (top.tagName === 'template' && state.templateDepth > 0) state.templateDepth -= 1;
  }
}
/** Processes one `<…>` token at `lt` against `state`, appending its line-preserving chunk and updating `<template>` depth and JSX frames. Called by {@link stepSfcMarkupHtml} and {@link stepSfcExprLt}. */
function applySfcTag(text, lt, state) {
  const step = stepSfcTag(text, lt, state.templateDepth, state.regexCache, state.fileKind, state.propDepth);
  state.parts.push(step.chunk);
  if (step.scriptBody !== undefined) state.scriptBlocks.push(step.scriptBody);
  state.templateDepth = step.templateDepth;
  updateJsxFrame(state, step);
  return step.nextPos;
}
/** Handles `{` in HTML/JSX markup mode: Vue `{{ ... }}` inside `<template>`, Svelte `{/block}` closers (strictly in `.svelte`), and Svelte/Astro `{...}` expressions. Called by {@link stepSfcMarkupHtml}. */
function stepSfcMarkupOpenBrace(text, hit, state) {
  if (state.fileKind === 'vue') {
    if (state.templateDepth === 0 || text[hit + 1] !== '{') return hit + 1;
    const end = skipVueMustache(text, hit, state.regexCache);
    state.parts.push(keepLineBreaks(text.slice(hit, end)));
    return end;
  }
  if (state.fileKind === 'svelte') {
    SFC_SVELTE_CLOSE_BLOCK.lastIndex = hit;
    const closeBlock = SFC_SVELTE_CLOSE_BLOCK.exec(text);
    if (closeBlock) { state.parts.push(keepLineBreaks(closeBlock[0])); return SFC_SVELTE_CLOSE_BLOCK.lastIndex; }
  }
  state.frames.push(createExprFrame(hit));
  return hit + 1;
}
/** Advances one step in HTML/JSX markup mode (outside `{...}` JS expressions), handling `<…>` tags, `{` expressions, and bare `}` recovery inside unclosed JSX frames. Called by {@link extractSfcScripts} and {@link skipAstroAttrBraces}. */
function stepSfcMarkupHtml(text, pos, state) {
  const delim = state.frames.length ? state.jsxDelim : state.htmlDelim;
  delim.lastIndex = pos;
  const match = delim.exec(text);
  if (!match) { state.parts.push(keepLineBreaks(text.slice(pos))); return text.length; }
  const hit = match.index, ch = text[hit];
  state.parts.push(keepLineBreaks(text.slice(pos, hit)));
  if (ch === '<') return applySfcTag(text, hit, state);
  if (ch === '{') return stepSfcMarkupOpenBrace(text, hit, state);
  unwindSfcJsxOnBrace(state, hit);
  return hit + 1;
}
/** Returns the index of the last non-HTML5-ASCII-whitespace character in `text[from..to)`, or `-1` when the slice holds only ASCII whitespace. Called by {@link stepSfcMarkupExpr}. */
function lastNonSpaceIndex(text, from, to) {
  for (let i = to - 1; i >= from; i -= 1) {
    if (!isHtmlAsciiSpace(text[i])) return i;
  }
  return -1;
}
/** Handles `<` inside an active `{...}` markup expression, entering JSX tag/comment/CDATA mode only in `.astro` at an expression-start position (`canStartJsRegexAt`) so Svelte TS casts (`<string>"..."`) stay in JS mode. Called by {@link stepSfcMarkupExpr}. */
function stepSfcExprLt(text, hit, state, top) {
  if (state.fileKind !== 'astro' || !canStartJsRegexAt(text, top.lastTokenEnd + 1) || text[hit + 1] === '/') { top.lastTokenEnd = hit; return hit + 1; }
  const next = applySfcTag(text, hit, state);
  if (state.frames.at(-1) === top && next > hit) top.lastTokenEnd = next - 1;
  return next;
}
/** Handles a quote, backtick, or `/` token inside a `{...}` markup expression, updating `top.lastTokenEnd` for value literals (not comments). Called by {@link stepSfcMarkupExpr}. */
function stepSfcExprToken(text, hit, state, top) {
  const isComment = text[hit] === '/' && (text[hit + 1] === '/' || text[hit + 1] === '*');
  const next = advanceSfcJsToken(text, hit, state.regexCache);
  if (next < 0) { top.lastTokenEnd = hit; return hit + 1; }
  if (!isComment) top.lastTokenEnd = next - 1;
  state.parts.push(keepLineBreaks(text.slice(hit, next)));
  return next;
}
/** Advances one step inside a Svelte/Astro `{...}` markup expression, skipping JS strings, templates, comments, and regex literals while recognizing JSX elements and `<script>` tags in `.astro` at expression-start positions. Called by {@link extractSfcScripts} and {@link skipAstroAttrBraces}. */
function stepSfcMarkupExpr(text, pos, state) {
  state.exprDelim.lastIndex = pos;
  const match = state.exprDelim.exec(text);
  if (!match) { state.parts.push(keepLineBreaks(text.slice(pos))); return text.length; }
  const hit = match.index, ch = text[hit], top = state.frames.at(-1);
  state.parts.push(keepLineBreaks(text.slice(pos, hit)));
  const lastNonWs = lastNonSpaceIndex(text, pos, hit);
  if (lastNonWs >= 0) top.lastTokenEnd = lastNonWs;
  if (ch === '{') { top.braceDepth += 1; top.lastTokenEnd = hit; return hit + 1; }
  if (ch === '}') { if (--top.braceDepth === 0) state.frames.pop(); else top.lastTokenEnd = hit; return hit + 1; }
  if (ch === '<') return stepSfcExprLt(text, hit, state, top);
  return stepSfcExprToken(text, hit, state, top);
}
/** Maps an SFC path to its component dialect (`'astro'`, `'vue'`, or `'svelte'`). Called by {@link scriptTextOf}. */
function sfcFileKindOf(path) {
  if (ASTRO_FILE.test(path)) return 'astro';
  if (VUE_FILE.test(path)) return 'vue';
  return 'svelte';
}
/** Extracts separate executable `<script>` block texts from `text` starting at `startPos`, ignoring markup, expressions, comments, CDATA, `<style>`, `<textarea>`, `<title>`, and `<template>` sections so adjacent blocks never splice into one statement. Called by {@link scriptBlocksOf}. */
function extractSfcScriptBlocks(text, startPos, fileKind = 'svelte') {
  const state = {
    parts: [],
    scriptBlocks: [],
    frames: [],
    templateDepth: 0,
    fileKind,
    propDepth: 0,
    regexCache: createRegexScanCache(),
    htmlDelim: fileKind === 'vue' ? /<|\{\{/g : /[<{]/g,
    jsxDelim: /[<{}]/g,
    exprDelim: /["'`/{}<]/g,
  };
  for (let pos = startPos; pos < text.length; ) {
    const inExpr = state.frames.at(-1)?.kind === 'expr';
    pos = inExpr ? stepSfcMarkupExpr(text, pos, state) : stepSfcMarkupHtml(text, pos, state);
  }
  return state.scriptBlocks;
}
/** Separate executable script blocks of a code file, as {@link moduleStatementsOf} reads each independently: for a `.vue`, `.svelte` or `.astro` component ({@link COMPONENT_FILE}), Astro leading `--- ... ---` frontmatter (when present) followed by each executable `<script>` element so frontmatter and client scripts never splice across block boundaries; for any other file `[text]`. Called by {@link workspaceImportsOf}. */
function scriptBlocksOf(path, text) {
  if (!COMPONENT_FILE.test(path)) return [text];
  const fileKind = sfcFileKindOf(path);
  const frontmatter = fileKind === 'astro' ? sliceAstroFrontmatter(text) : { chunk: '', nextPos: 0 };
  const blocks = extractSfcScriptBlocks(text, frontmatter.nextPos, fileKind);
  return frontmatter.chunk ? [frontmatter.chunk, ...blocks] : blocks;
}
/** Appends cross-package runtime imports found in one executable script block (`block`) of `path` to `imports`. Called by {@link workspaceImportsOf}. */
function appendBlockWorkspaceImports(imports, path, owner, block, packages) {
  for (const statement of moduleStatementsOf(block)) {
    const target = importedPackageOf(statement.specifier, path, packages);
    if (statement.typeOnly || !target || target === owner) continue;
    const { names, wholeModule } = importedNamesOf(statement.clause);
    imports.push(...names.map(name => ({ path, owner, target, name })), ...(wholeModule ? [{ path, owner, target }] : []));
  }
}
/** A file whose text can hold JavaScript imports; an `import` line inside a shell script's here-document is none. Read by {@link workspaceImportsOf}. */
const JS_MODULE_FILE = /\.(?:[cm]?[jt]s|[jt]sx|vue|svelte|astro)$/i;
/** Every value a workspace package's code imports from another workspace package, by name or by a relative path into its folder ({@link importedPackageOf}), read from each statement ({@link moduleStatementsOf}) of each executable script block ({@link scriptBlocksOf}) of an explained code file: one `{ path, owner, target, name }` per imported name, and one with no `name` for a default or `* as` import of the whole module ({@link importedNamesOf}). A type-only statement imports nothing that runs, a package's own name points back into it, and tests and fixtures ({@link TEST_OR_FIXTURE_PATH}) are no part of what the package's code uses, so none of them counts. Called by {@link workspaceShortfallsOf}. @param codeFiles - The explained code files: included code files no coverage exception covers. @example await workspaceImportsOf(packages, ['apps/app/src/day.ts'], textOf) // => [{ path: 'apps/app/src/day.ts', owner: app, target: shared, name: 'localDay' }] */
async function workspaceImportsOf(packages, codeFiles, textOf) {
  const imports = [];
  for (const path of codeFiles.filter(file => JS_MODULE_FILE.test(file) && !TEST_OR_FIXTURE_PATH.test(file))) {
    const owner = ownerOf(path, packages);
    if (!owner || PACKAGE_BENCH_PATH.test(path.slice(owner.folder.length))) continue;
    for (const block of scriptBlocksOf(path, await textOf(path))) {
      appendBlockWorkspaceImports(imports, path, owner, block, packages);
    }
  }
  return imports;
}
/** Escapes a name for a regular expression. Called by {@link mentions} and {@link mentionsName}. @example escapedPattern('a.b') // => 'a\\.b' */
const escapedPattern = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whether an article's text names a package or folder as a word of its own: no name character (`\w`, `$`, `@`, `-`, `.`, `/`) right before it, and no word character, `$` or `-` right after it, so `packages/shared` is named in `packages/shared/src` but not in `packages/shared-ui`. Called by {@link explainsImport}. @example mentions('It imports @acme/shared.', '@acme/shared') // => true */
const mentions = (text, name) => new RegExp(`(?<![\\w$@./-])${escapedPattern(name)}(?![\\w$-])`).test(text);
/** Whether an article's text names an imported identifier as a word of its own: no word character or `$` on either side, so a call written through its module (`shared.localDay()`) names `localDay` too. Called by {@link explainsImport}. @example mentionsName('It calls shared.localDay() first.', 'localDay') // => true */
const mentionsName = (text, name) => new RegExp(`(?<![\\w$])${escapedPattern(name)}(?![\\w$])`).test(text);
/** Whether a page is mostly about one workspace package: more than half of its `sources` entries lie in files that package owns ({@link ownerOf}). Called by {@link shortfallsForPackages}. @example isMostlyAbout({ sources: [{ path: 'apps/app/a.ts' }] }, app, packages) // => true */
const isMostlyAbout = (page, owner, packages) => page.sources.filter(reference => ownerOf(reference.path, packages) === owner).length * 2 > page.sources.length;
/** A page's article split at its block ends ({@link BLOCK_END}) into the paragraphs, list items and table cells a reader sees, without code blocks: an import line pasted into a `<pre>` says nothing about what the code uses it for. Called by {@link explainsImport}. @example articleBlocksOf('<p>One. Two.</p><pre>import x</pre><li>Three</li>') // => ['One. Two.', 'Three'] */
const articleBlocksOf = contentHtml => articleTextOf(contentHtml.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<pre\b[\s\S]*?<\/pre\s*>/gi, ' ').replace(/<br\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, ' ').replace(BLOCK_END, ` ${BLOCK_END_MARK} `)).split(BLOCK_END_MARK).map(block => block.trim()).filter(Boolean);
/** Distinct non-empty names accepted for a target package or crate: package name, Rust import identifier, non-root folder and any Cargo dependency alias used by the importing crate. Called by {@link namesPackage} and {@link workspaceShortfallOf}. */
const targetLabelsListOf = (target, used) => [...new Set([target.name, target.importName, target.folder ? target.folder.slice(0, -1) : '', ...used.map(entry => entry.alias)].filter(Boolean))];
/** Whether a block of text names a workspace package or crate, by its package name, Rust import identifier, non-root folder or Cargo dependency alias. Called by {@link explainsImport}. @example namesPackage('It reads packages/shared.', shared, []) // => true */
const namesPackage = (text, target, used) => targetLabelsListOf(target, used).some(label => mentions(text, label));
/** Whether a page says what its package uses from another one: one paragraph, list item or table cell of its article ({@link articleBlocksOf}) names the target package (by name, crate identifier, non-root folder or dependency alias) and a function or schema that a file the page cites imports from it, so the two names stand in one statement rather than in unrelated sentences; for a default, `* as`, glob or `extern crate` import of the whole module, naming the package is enough. Called by {@link ownerShortfallsOf}. @param used - The owner's imports from the target. @param citedPaths - The paths the page cites. @example explainsImport(page, shared, used, new Set(['apps/app/src/day.ts'])) // => true */
function explainsImport(page, target, used, citedPaths) {
  const cited = used.filter(entry => citedPaths.has(entry.path));
  return articleBlocksOf(page.contentHtml).some(block => namesPackage(block, target, cited) && cited.some(entry => entry.name === undefined || mentionsName(block, entry.name)));
}
/** Joins accepted target names for {@link workspaceShortfallOf} (`a`, `a or b`, `a, b or c`). */
function formatTargetLabels(labels) {
  if (labels.length <= 1) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} or ${labels.at(-1)}`;
}
/** The refusal sentence for one package whose pages never say what it uses from another workspace package, naming up to {@link WORKSPACE_MAX_NAMED} imported names and pages (no names when it imports only the whole module). Called by {@link ownerShortfallsOf}. @example workspaceShortfallOf(app, shared, used, [appPage]) // => 'apps/app imports @acme/shared (localDay), but …' */
function workspaceShortfallOf(owner, target, used, ownPages) {
  const ownerLabel = owner.folder ? owner.folder.slice(0, -1) : owner.name;
  const names = [...new Set(used.map(entry => entry.name).filter(Boolean))].slice(0, WORKSPACE_MAX_NAMED).join(', ');
  const pages = ownPages.slice(0, WORKSPACE_MAX_NAMED).map(page => page.path).join(', ');
  return `${ownerLabel} imports ${target.name}${names ? ` (${names})` : ''}, but none of its pages (${pages}) names ${formatTargetLabels(targetLabelsListOf(target, used))} together with a function or schema that a file the page cites imports from it: on one of those pages, say what ${ownerLabel} uses from ${target.name} and for what, naming that function or schema and citing a file that imports it.`;
}
/** Checks every target imported by one package or crate that has pages mostly about it. Called by {@link shortfallsForPackages}. */
function ownerShortfallsOf(owner, ownPages, packages, imports, citedPathsOf) {
  const shortfalls = [];
  for (const target of packages) {
    const used = imports.filter(entry => entry.owner === owner && entry.target === target);
    if (!used.length) continue;
    if (!ownPages.some(page => explainsImport(page, target, used, citedPathsOf(page)))) shortfalls.push(workspaceShortfallOf(owner, target, used, ownPages));
  }
  return shortfalls;
}
/** Checks all packages of one workspace ecosystem (npm or Cargo) against the Wiki's pages. Called by {@link workspaceShortfallsOf}. */
function shortfallsForPackages(manifest, packages, imports, citedPathsOf) {
  const shortfalls = [];
  for (const owner of packages) {
    const ownPages = manifest.pages.filter(page => isMostlyAbout(page, owner, packages));
    if (ownPages.length) shortfalls.push(...ownerShortfallsOf(owner, ownPages, packages, imports, citedPathsOf));
  }
  return shortfalls;
}
/**
 * Measures how a Wiki of an npm or Cargo workspace explains the packages' or crates' use of each other: for each workspace package ({@link workspacePackagesOf}) or Cargo crate ({@link cargoWorkspacePackagesOf}) with a page mostly about it ({@link isMostlyAbout}) and each other package or crate its code imports values from ({@link workspaceImportsOf}, {@link cargoWorkspaceImportsOf}), one of those pages must name the imported package and a function or schema it uses from it ({@link explainsImport}).
 * Why: Cycle 0118 found a Wiki of P08 whose app and API pages never said what they take from the shared package, and Cycle 0178 extended the same guarantee to Cargo workspaces (P19–P22) independently so hybrid NAPI folders keep npm and Cargo ownership separate.
 * Called by {@link requireWikiDepthAndWorkspace} beside {@link wikiDepthShortfallsOf}, so both refusals come together and before anything is written. A package without a page of its own owes no sentence here; one package alone is no workspace.
 * @param textOf - Reads an included source's text by path.
 * @param citedPathsOf - Answers the paths a page cites.
 * @returns One sentence for each package and imported package left unexplained; empty otherwise.
 * @example await workspaceShortfallsOf(manifest, indexedSources, textOf, citedPathsOf) // => []
 */
async function workspaceShortfallsOf(manifest, indexedSources, textOf, citedPathsOf) {
  const codeFiles = explainedCodeFilesOf(manifest, indexedSources);
  const npmPackages = await workspacePackagesOf(indexedSources, textOf);
  const { packages: cargoPackages, workspaceScopes } = await cargoWorkspaceOf(indexedSources, textOf);
  const npmShortfalls = npmPackages.length < 2 ? [] : shortfallsForPackages(manifest, npmPackages, await workspaceImportsOf(npmPackages, codeFiles, textOf), citedPathsOf);
  const cargoShortfalls = cargoPackages.length < 2 ? [] : shortfallsForPackages(manifest, cargoPackages, await cargoWorkspaceImportsOf(cargoPackages, workspaceScopes, codeFiles, textOf), citedPathsOf);
  return [...npmShortfalls, ...cargoShortfalls];
}
/** The most other runtime contexts' main files a refusal of {@link extensionShortfallsOf} names; the rest are counted. */
const EXTENSION_MAX_NAMED = 4;
/** The `manifest_version` values that make a `manifest.json` a browser extension's manifest; a web-app manifest has none. */
const EXTENSION_MANIFEST_VERSIONS = new Set([2, 3]);
/** A folder with one of these names, at any depth below the manifest's folder, holds no extension page that owes a Wiki page (test fixtures, documentation, and build output such as `dist`, `build` and `out`; Cycle 0123 /ship review). A page the manifest declares there still counts. */
const EXTENSION_NON_PAGE_FOLDERS = new Set(['test', 'tests', '__tests__', 'e2e', 'fixtures', 'spec', 'docs', 'examples', 'dist', 'build', 'out']);
/** The `src` of a `<script>` tag in an extension page's HTML (group 1 double-quoted, group 2 single-quoted). The attribute name must not follow a word character or a hyphen, so `data-src` is skipped while a `src` after whitespace, a newline or `/` still matches (Cycle 0123 /ship hosted review). */
const SCRIPT_SRC = /<script\b[^>]*?(?<![\w-])src\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
/** An HTML comment; a `<script>` tag inside one loads nothing, so it is removed before {@link SCRIPT_SRC} reads a page (Cycle 0123 /ship review). */
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
/** The manifest keys that declare one HTML page each, with the label the refusal gives it. Read by {@link declaredContextsOf}. */
const EXTENSION_PAGE_KEYS = [
  ['the popup', manifest => manifest.action?.default_popup],
  ['the popup', manifest => manifest.browser_action?.default_popup],
  ['the popup', manifest => manifest.page_action?.default_popup],
  ['the options page', manifest => manifest.options_page],
  ['the options page', manifest => manifest.options_ui?.page],
  ['the side panel', manifest => manifest.side_panel?.default_path],
  ['the devtools page', manifest => manifest.devtools_page],
  ...['newtab', 'bookmarks', 'history'].map(key => [`the ${key} override page`, manifest => manifest.chrome_url_overrides?.[key]]),
];
/** The string entries of a manifest value that should be an array. */
const stringsOf = value => (Array.isArray(value) ? value : []).filter(entry => typeof entry === 'string');
/** The folder of a path as a prefix: empty for the repository root, else ending with `/`. Called by {@link extensionContextsOf} and {@link pageContextFilesOf}. @example folderPrefixOf('ext/manifest.json') // => 'ext/' */
const folderPrefixOf = path => (posix.dirname(path) === '.' ? '' : `${posix.dirname(path)}/`);
/**
 * Resolves a manifest or HTML reference to a repository path: relative to `folder`, query and hash stripped. An absolute path, a URL or a path that climbs out of `folder` answers null.
 * Called by {@link extensionContextsOf} and {@link pageContextFilesOf}.
 * @param folder - The folder the reference is relative to ({@link folderPrefixOf}).
 * @example extensionPathOf('ext/', 'popup/popup.html?x=1') // => 'ext/popup/popup.html'
 */
function extensionPathOf(folder, value) {
  if (typeof value !== 'string') return null;
  const local = posix.normalize(value.replace(/[?#].*$/, ''));
  // Absolute paths, URLs and values that leave the folder name no file of this extension.
  if (!local || local === '.' || local.startsWith('/') || local === '..' || local.startsWith('../') || /^[a-z][a-z\d+.-]*:/i.test(local)) return null;
  return posix.join(folder, local);
}
/** The runtime contexts a manifest declares, before any file is checked: `{ label, kind, values }` with `values` the raw file references. Called by {@link extensionContextsOf}. @example declaredContextsOf({ background: { service_worker: 'sw.js' } }) // => [{ label: 'the service worker', kind: 'script', values: ['sw.js'] }, …] */
function declaredContextsOf(manifest) {
  const background = manifest.background ?? {};
  const contentScripts = (Array.isArray(manifest.content_scripts) ? manifest.content_scripts : []).map((group, index) => ({
    label: `the content scripts for ${stringsOf(group?.matches)[0] ?? `group ${index + 1}`}`,
    kind: 'script',
    values: stringsOf(group?.js),
  }));
  return [
    { label: 'the service worker', kind: 'script', values: [background.service_worker] },
    { label: 'the background scripts', kind: 'script', values: stringsOf(background.scripts) },
    { label: 'the background page', kind: 'page', values: [background.page] },
    ...contentScripts,
    ...EXTENSION_PAGE_KEYS.map(([label, pick]) => ({ label, kind: 'page', values: [pick(manifest)] })),
  ];
}
/**
 * Resolves a page's `<script src>` to a repository path the way a browser extension page does: relative to the page's own folder (it may climb with `../` up to the extension root, never above), a single leading `/` relative to the extension root (the manifest's folder), query and hash stripped. A URL (a scheme, or a protocol-relative `//host/x.js`) and a path above the root answer null.
 * Why: Cycle 0123 /ship review found `popup/index.html` loading `../scripts/popup.js` gave the popup only its HTML, because {@link extensionPathOf} rejects every `../`; manifest values keep that stricter rule.
 * Called by {@link pageContextFilesOf}.
 * @param rootFolder - The manifest's folder prefix ({@link folderPrefixOf}).
 * @param pageFolder - The page's folder prefix.
 * @example pageScriptPathOf('ext/', 'ext/popup/', '../scripts/popup.js') // => 'ext/scripts/popup.js'
 * @example pageScriptPathOf('ext/', 'ext/popup/', '/scripts/popup.js') // => 'ext/scripts/popup.js'
 * @example pageScriptPathOf('ext/', 'ext/popup/', '//cdn.example.com/x.js') // => null
 */
function pageScriptPathOf(rootFolder, pageFolder, source) {
  const reference = typeof source === 'string' ? source.replace(/[?#].*$/, '') : '';
  // Empty references, URLs and protocol-relative URLs name no file of this extension.
  if (namesNoExtensionFile(reference)) return null;
  // A single leading slash is the extension root, not the page's folder.
  const resolved = reference.startsWith('/') ? posix.join(rootFolder, reference.slice(1)) : posix.join(pageFolder, reference);
  return isInsideExtensionRoot(resolved, rootFolder) ? resolved : null;
}
/** Answers whether a page's script reference (query and hash already stripped) names no file of the extension: an empty reference, a URL with a scheme, or a protocol-relative `//host/x.js`. Split out of {@link pageScriptPathOf} to keep it under Fallow's CRAP limit (Cycle 0123 /ship gate). Called by {@link pageScriptPathOf}. @example namesNoExtensionFile('//cdn.example.com/x.js') // => true @example namesNoExtensionFile('../scripts/popup.js') // => false */
const namesNoExtensionFile = reference => !reference || reference.startsWith('//') || /^[a-z][a-z\d+.-]*:/i.test(reference);
/** Answers whether a resolved script path is a file inside the extension root: below the manifest's folder, not the folder itself, and not climbing above the repository. Split out of {@link pageScriptPathOf} to keep it under Fallow's CRAP limit (Cycle 0123 /ship gate). Called by {@link pageScriptPathOf}. @param rootFolder - The manifest's folder prefix ({@link folderPrefixOf}). @example isInsideExtensionRoot('ext/scripts/popup.js', 'ext/') // => true @example isInsideExtensionRoot('scripts/popup.js', 'ext/') // => false */
const isInsideExtensionRoot = (resolved, rootFolder) => resolved.startsWith(rootFolder) && resolved !== rootFolder && !resolved.startsWith('../') && resolved !== '..';
/** An extension page's files: its HTML file, then each local included script its `<script src>` tags load (HTML comments ignored, {@link pageScriptPathOf} resolving each `src`). Called by {@link declaredExtensionContextsOf} and {@link undeclaredExtensionPagesOf}. @param rootFolder - The manifest's folder prefix. @example await pageContextFilesOf('popup/popup.html', '', indexedSources, textOf) // => ['popup/popup.html', 'popup/popup.js'] */
async function pageContextFilesOf(htmlPath, rootFolder, indexedSources, textOf) {
  const html = (await textOf(htmlPath)).replace(HTML_COMMENT, '');
  const folder = folderPrefixOf(htmlPath);
  const scripts = [...html.matchAll(SCRIPT_SRC)].map(match => pageScriptPathOf(rootFolder, folder, match[1] ?? match[2])).filter(path => path && indexedSources.has(path));
  return [htmlPath, ...new Set(scripts)];
}
/**
 * The runtime contexts of one extension manifest that have files in the Wiki's source index: each declared context ({@link declaredContextsOf}) with an included file, and each included `.html` file below the manifest's folder that no declaration names (outside {@link EXTENSION_NON_PAGE_FOLDERS}), which the extension's code opens in a tab.
 * Called by {@link extensionShortfallsOf}.
 * @param manifestPath - The manifest's indexed path.
 * @returns `{ label, main, files }` per context: its label, its main file and every file it loads.
 * @example await extensionContextsOf('manifest.json', manifest, indexedSources, textOf) // => [{ label: 'the popup', main: 'popup/popup.html', files: ['popup/popup.html', 'popup/popup.js'] }]
 */
async function extensionContextsOf(manifestPath, manifest, indexedSources, textOf) {
  const folder = folderPrefixOf(manifestPath);
  const declared = declaredContextsOf(manifest);
  const claimed = new Set(declared.flatMap(context => context.values).map(value => extensionPathOf(folder, value)).filter(Boolean));
  const { contexts, seenPages } = await declaredExtensionContextsOf(folder, declared, indexedSources, textOf);
  return [...contexts, ...await undeclaredExtensionPagesOf(folder, claimed, seenPages, indexedSources, textOf)];
}
/** The contexts a manifest declares whose files are included sources, each page counted once (a page declared twice, as `options_page` and `options_ui.page`, is one context). Called by {@link extensionContextsOf}, which adds the undeclared pages after them. @param folder - The manifest's folder prefix ({@link folderPrefixOf}). @param declared - The manifest's declared contexts ({@link declaredContextsOf}). @param indexedSources - The Wiki's indexed sources by path. @param textOf - Reads an included source's text by path. @returns The contexts and the main files of the page contexts kept. @example await declaredExtensionContextsOf('', [{ label: 'the popup', kind: 'page', values: ['popup/popup.html'] }], indexedSources, textOf) // => { contexts: [{ label: 'the popup', main: 'popup/popup.html', files: ['popup/popup.html', 'popup/popup.js'] }], seenPages: Set { 'popup/popup.html' } } */
async function declaredExtensionContextsOf(folder, declared, indexedSources, textOf) {
  const contexts = [];
  const seenPages = new Set();
  const seenContexts = new Set();
  for (const { label, kind, values } of declared) {
    const files = values.map(value => extensionPathOf(folder, value)).filter(path => path && indexedSources.has(path));
    // A context whose files are not included sources owes no page.
    if (!files.length) continue;
    // A page declared twice (options_page and options_ui.page), or script contexts that load the same files (two content_scripts entries with the same `js`), are one context: the first keeps its label (Cycle 0123 /ship review).
    const identity = kind === 'page' ? `page:${files[0]}` : `script:${[...new Set(files)].sort().join('\n')}`;
    if (seenContexts.has(identity)) continue;
    seenContexts.add(identity);
    if (kind === 'page') seenPages.add(files[0]);
    contexts.push({ label, main: files[0], files: kind === 'page' ? await pageContextFilesOf(files[0], folder, indexedSources, textOf) : [...new Set(files)] });
  }
  return { contexts, seenPages };
}
/** The extension pages no manifest key names, each a context of its own: an included HTML file under the manifest's folder, outside the folders {@link EXTENSION_NON_PAGE_FOLDERS} names, that the extension's code opens itself (a full-page or settings page). Called by {@link extensionContextsOf} after the declared contexts. @param folder - The manifest's folder prefix. @param claimed - The paths the manifest's keys name. @param seenPages - The main files of the declared page contexts. @param indexedSources - The Wiki's indexed sources by path. @param textOf - Reads an included source's text by path. @returns One context per undeclared page. @example await undeclaredExtensionPagesOf('', new Set(['popup/popup.html']), new Set(['popup/popup.html']), indexedSources, textOf) // => [{ label: 'the extension page settings/settings.html', main: 'settings/settings.html', files: ['settings/settings.html', 'settings/settings.js'] }] */
async function undeclaredExtensionPagesOf(folder, claimed, seenPages, indexedSources, textOf) {
  const pages = [];
  for (const path of indexedSources.keys()) {
    // An undeclared page is one the extension's code opens itself.
    if (isUndeclaredExtensionPage(path, folder, claimed, seenPages)) pages.push({ label: `the extension page ${path}`, main: path, files: await pageContextFilesOf(path, folder, indexedSources, textOf) });
  }
  return pages;
}
/** Answers whether an indexed path is an extension page no manifest key names: an HTML file under the manifest's folder, outside the folders {@link EXTENSION_NON_PAGE_FOLDERS} names, not claimed by a key and not already a page context. Called by {@link undeclaredExtensionPagesOf} for each indexed path. @example isUndeclaredExtensionPage('settings/settings.html', '', new Set(), new Set()) // => true @example isUndeclaredExtensionPage('tests/fixture.html', '', new Set(), new Set()) // => false */
function isUndeclaredExtensionPage(path, folder, claimed, seenPages) {
  if (!path.toLowerCase().endsWith('.html') || !path.startsWith(folder) || claimed.has(path) || seenPages.has(path)) return false;
  return !posix.dirname(path.slice(folder.length)).split('/').some(segment => EXTENSION_NON_PAGE_FOLDERS.has(segment));
}
/** Whether a page is the page of its own for a context: among the page's `sources` files that belong to some context (a shared file, or one two contexts load, counts for none), the context has at least one and strictly more than every other single context, so a tie gives no context the page. Called by {@link ownPageShortfallsOf}. @param owners - The owning context index of each file that exactly one context loads. @example isPageOfContext({ sources: [{ path: 'popup/popup.js' }] }, 0, new Map([['popup/popup.js', 0]])) // => true */
const isPageOfContext = (page, index, owners) => {
  const counts = new Map();
  for (const path of new Set((page.sources ?? []).map(source => source.path))) {
    const owner = owners.get(path);
    if (owner !== undefined) counts.set(owner, (counts.get(owner) ?? 0) + 1);
  }
  const own = counts.get(index) ?? 0;
  return own > 0 && [...counts].every(([owner, count]) => owner === index || count < own);
};
/** One refusal sentence per context of one manifest that owns a file and that no page is about alone (a context all of whose files another context also loads owes none), naming the context, its main file and up to {@link EXTENSION_MAX_NAMED} other contexts' main files. Called by {@link extensionShortfallsOf}. @example ownPageShortfallsOf(pages, 'manifest.json', contexts) // => ['The Wiki documents a browser extension (manifest.json) but gives the popup (popup.html) no page of its own: …'] */
function ownPageShortfallsOf(pages, manifestPath, contexts) {
  const counts = new Map();
  for (const context of contexts) for (const file of context.files) counts.set(file, (counts.get(file) ?? 0) + 1);
  const owners = new Map();
  contexts.forEach((context, index) => context.files.filter(file => counts.get(file) === 1).forEach(file => owners.set(file, index)));
  const owning = new Set(owners.values());
  const shortfalls = [];
  contexts.forEach((context, index) => {
    // A context whose every file another context also loads owns nothing a page could be about, so it owes no page (Cycle 0123 /ship review).
    if (!owning.has(index)) return;
    if (pages.some(page => isPageOfContext(page, index, owners))) return;
    const others = contexts.filter((_, other) => other !== index).map(other => other.main);
    const more = others.length > EXTENSION_MAX_NAMED ? `, and ${others.length - EXTENSION_MAX_NAMED} more` : '';
    const rest = others.length ? ` (${others.slice(0, EXTENSION_MAX_NAMED).join(', ')}${more})` : '';
    shortfalls.push(`The Wiki documents a browser extension (${manifestPath}) but gives ${context.label} (${context.main}) no page of its own: write a page whose sources name more files of ${context.label} (starting with ${context.main}) than of any other runtime context${rest}.`);
  });
  return shortfalls;
}
/**
 * The parsed manifest at `path` when it is a browser extension's (`manifest_version` 2 or 3), else null: a web-app manifest and invalid JSON are none. The read stays outside the `try`, so a manifest whose bytes changed since indexing (or that is gone) refuses the render instead of silently skipping the rule (Cycle 0123 /ship hosted review).
 * Called by {@link extensionShortfallsOf}.
 * @param path - The indexed `manifest.json` path.
 * @param textOf - Reads an included source's text by path; throws when the source changed.
 * @throws When `textOf` throws, e.g. `Wiki source changed: manifest.json. …`.
 * @example await extensionManifestOf('manifest.json', textOf) // => { manifest_version: 3, … } or null
 */
async function extensionManifestOf(path, textOf) {
  const text = await textOf(path);
  try {
    const parsed = JSON.parse(text);
    return EXTENSION_MANIFEST_VERSIONS.has(parsed?.manifest_version) ? parsed : null;
  } catch {
    // Invalid JSON is not an extension manifest.
    return null;
  }
}
/**
 * Answers whether one `excludedPaths` entry covers a path, as the extension's `matchesWikiExclusion` does (a test compares both): an entry equal to the path, a folder entry (with or without a trailing `/`) that holds it, or a glob that matches the path or a folder above it, where `**` crosses folders (a leading or inner `**` and its slash also match no folder), `*` stays within one folder name, `?` is one character, `{a,b}` is a choice and `[a-z]` a set. The skill gives `excludedPaths` no fixed syntax, so all three are accepted (Cycle 0123 /ship hosted review).
 * Called by {@link isExcludedPath}.
 * @param path - The repository path.
 * @param entry - One `excludedPaths` entry.
 * @example isExcludedEntry('background/sw.js', 'background/') // => true
 * @example isExcludedEntry('background/sw.js', 'background/**') // => true
 * @example isExcludedEntry('background/sw.js', '*.js') // => false
 */
function isExcludedEntry(path, entry) {
  const place = path.normalize('NFC'), written = entry.normalize('NFC');
  // An entry may begin with `./` or `/` or have spaces around it; a folder's own name may begin with a space, so the entry counts as written too.
  return [written, written.trim().replace(/^(?:\.?\/)+/, '')].some(spelling => {
    const folder = spelling.replace(/\/+$/, '');
    return folder !== '' && (place === folder || place.startsWith(`${folder}/`) || globPatternOf(folder).test(place));
  });
}
/** The parts of a glob that {@link globPatternOf} reads, longest first; every other character stands for itself. */
const GLOB_PART = /\*\*\/|\*\*|\*|\?|\{([^{}]*)\}|\[!?([^\]]+)\]|[^]/g;
/** Builds the pattern of a glob: it matches the glob's own paths and every path below them. A glob that makes no valid pattern matches nothing. Called by {@link isExcludedEntry}. @example globPatternOf('packages/*\/dist').test('packages/web/dist/app.js') // => true */
function globPatternOf(glob) {
  const escaped = text => text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
  const sourceOf = text => text.replace(GLOB_PART, (part, choices, set) => {
    if (part === '**/') return '(?:[^]*/)?';
    if (part === '**') return '[^]*';
    if (part === '*') return '[^/]*';
    if (part === '?') return '[^/]';
    if (choices !== undefined) return `(?:${choices.split(',').map(sourceOf).join('|')})`;
    if (set !== undefined) return `[${part[1] === '!' ? '^' : ''}${set.replace(/[\\\]^]/g, '\\$&')}]`;
    return escaped(part);
  });
  try {
    return new RegExp(`^${sourceOf(glob)}(?:/[^]*)?$`);
  } catch {
    return /(?!)/;
  }
}
/** Answers whether the Wiki manifest's `excludedPaths` covers a path ({@link isExcludedEntry}); a missing or malformed list covers nothing. Called by {@link leftOutDeclaredFilesOf} and {@link codeLeftOutOf}. @example isExcludedPath('dist/sw.js', ['dist']) // => true */
const isExcludedPath = (path, excludedPaths) => Array.isArray(excludedPaths) && excludedPaths.some(entry => typeof entry === 'string' && isExcludedEntry(path, entry));
/** The folders whose files are no source of a repository, at any depth: the same names as `REPOSITORY_EXCLUDED_DIRECTORIES` of the extension, which a test compares. Read by {@link isIndexablePath}. */
const NON_SOURCE_FOLDERS = new Set(['node_modules', 'dist', 'build', 'coverage', 'artifacts', 'vendor']);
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
/** The folders Cargo makes in `target/`, as `CARGO_TARGET_SUBDIRECTORIES` of the extension names them. Read by {@link isCargoOutputPath}. */
const CARGO_TARGET_FOLDERS = new Set(['debug', 'release', 'doc', 'package', 'tmp', 'cargo-timings', 'criterion', 'nextest', 'llvm-cov', 'tarpaulin', 'miri', 'wheels', 'rls', 'rust-analyzer']);
/** The folders Cargo makes in every profile's folder. Read by {@link isCargoOutputPath}. */
const CARGO_ARTIFACT_FOLDERS = new Set(['deps', 'incremental', 'examples', 'fingerprint', 'native']);
/** The name of a Rust target, such as `aarch64-apple-darwin` or `wasm32-wasip1`, which Cargo gives a folder in `target/`. Read by {@link isCargoOutputPath}. */
const CARGO_TARGET_NAME = /^(?:[a-z0-9_]+-[a-z0-9_]+-[a-z0-9_-]+|(?:wasm32|wasm32v1|wasm64|avr|msp430|xtensa|bpfel|bpfeb|riscv32[a-z0-9]*|riscv64[a-z0-9]*)-[a-z0-9_]+)$/;
/** Whether a path lies in the build output of Cargo, by the extension's rules (`sourceExclusion`, which a test compares); a `target` folder right inside `src` is source. Called by {@link isIndexablePath}. @example isCargoOutputPath('target/debug/build.rs') // => true */
const isCargoOutputPath = path => {
  const parts = path.toLowerCase().split('/');
  const isProfile = (folder, child) => folder !== undefined && (CARGO_TARGET_FOLDERS.has(folder) || CARGO_ARTIFACT_FOLDERS.has(child));
  return parts.slice(0, -1).some((part, index) => {
    if (part !== 'target' || parts[index - 1] === 'src') return false;
    const [entry, nested, third] = parts.slice(index + 1);
    return entry === 'cachedir.tag' || entry.startsWith('flycheck') || isProfile(entry, nested) || (CARGO_TARGET_NAME.test(entry) && isProfile(nested, third));
  });
};
/** Whether a repository path can be code a Wiki would index: not hidden, not in a folder of {@link NON_SOURCE_FOLDERS} or of Cargo's output, and with no name that can hold secrets ({@link isNamedForSecrets}). Called by {@link codeLeftOutOf} and {@link markScripts}. @example isIndexablePath('hud/Bar.swift') // => true */
const isIndexablePath = path => {
  const segments = path.split('/');
  return !segments.some(segment => segment.startsWith('.') || SECRET_NAME.test(segment)) && !segments.slice(0, -1).some(segment => NON_SOURCE_FOLDERS.has(segment.toLowerCase())) && !isCargoOutputPath(path) && !isCredentialPath(path) && (RUNTIME_CODE_EXTENSIONS.has(extname(path).toLowerCase()) || !isNamedForSecrets(path));
};
/** Whether a path names a code file, or a file without an extension, which only its first line can tell. Called by {@link codeLeftOutOf}. @example mayBeCode('scripts/dw') // => true; mayBeCode('README.md') // => false */
const mayBeCode = path => extname(path) === '' || CODE_FILE_EXTENSIONS.has(extname(path).toLowerCase());
/**
 * Lists the repository's code files that a Wiki neither indexes nor excludes, so its author sees a subsystem the index forgot.
 * Why: every other rule judges the indexed sources alone, so a Wiki that left out a whole folder, or the one script the repository is about, passed them all.
 * Called by the publisher for its answer to a preview and to a publish; it refuses nothing, because a Wiki published before this list existed may lack such files on purpose.
 * @param manifest - The Wiki manifest, for `includedSources` and `excludedPaths`.
 * @param repositoryPaths - The repository's files as Git lists them, relative to the project: tracked and new ones. A path may stand there more than once (a merge conflict) and may be no file (a submodule, a file deleted or left out of the checkout, a link out of the project).
 * @param projectRoot - The repository root.
 * @returns The paths of existing files that a question can read ({@link holdsReadableText}), each once, in the order given.
 * @example await codeLeftOutOf(manifest, ['hud/Bar.swift', 'LICENSE'], '/repo') // => ['hud/Bar.swift']
 */
export async function codeLeftOutOf(manifest, repositoryPaths, projectRoot) {
  const indexed = new Set(manifest.includedSources.map(source => source.path)), leftOut = [];
  const isReadable = path => isIndexablePath(path) && !isExcludedPath(path, manifest.excludedPaths);
  for (const path of new Set(repositoryPaths)) {
    if (indexed.has(path) || !isReadable(path) || !mayBeCode(path)) continue;
    // A link lends its own name to no file that is closed at its real place.
    const place = await realPlaceOf(path, projectRoot);
    if (place === undefined || !isReadable(place) || !mayBeCode(place)) continue;
    if (await holdsReadableText(place, projectRoot, { asScript: extname(place) === '' })) leftOut.push(path);
  }
  return leftOut;
}
/** Answers whether a repository path is a regular file that stays inside the project after symlinks resolve (as {@link renderWikiPages} reads a source); a missing file or an escaping link is none. Called by {@link leftOutDeclaredFilesOf}, which reads nothing of it. @example await isProjectFile('background/sw.js', '/repo') // => true */
async function isProjectFile(path, projectRoot) {
  const place = await realPlaceOf(path, projectRoot);
  return place !== undefined && stat(join(projectRoot, place)).then(found => found.isFile(), () => false);
}
/** Gives the real place of a repository path, relative to the project with `/` separators; `undefined` for a missing entry and a link that leaves the project. Called by {@link isProjectFile}, {@link isScriptWithoutExtension}, {@link codeLeftOutOf} and {@link isOpenedAt}. @example await realPlaceOf('tools/env', '/repo') // => '.envrc' for a link to it */
async function realPlaceOf(path, projectRoot) {
  const file = await realpath(join(projectRoot, path)).catch(() => undefined);
  if (file === undefined) return undefined;
  const withinRoot = relative(projectRoot, file);
  return withinRoot === '..' || withinRoot.startsWith(`..${sep}`) || isAbsolute(withinRoot) ? undefined : withinRoot.split(sep).join('/');
}
/** Opens the file at a real place of the project once, without waiting on a FIFO and without following a link put there since ({@link READ_WITHOUT_WAITING}), and keeps it open only when it is still that place's regular file ({@link isOpenedAt}). Why: the working tree may change between the look at a path and its open, and the open would then read outside the project or wait. Called by {@link holdsReadableText}, which closes it. @param place - The real place ({@link realPlaceOf}). @returns The open file, or undefined. @example await openProjectFile('scripts/dw', '/repo') // => <FileHandle> */
async function openProjectFile(place, projectRoot) {
  const file = await open(join(projectRoot, place), READ_WITHOUT_WAITING).catch(() => undefined);
  if (file === undefined || await isOpenedAt(file, place, projectRoot).catch(() => false)) return file;
  await file.close();
  return undefined;
}
/** Whether an open file is a regular file and the one a real place still names, by its device and file id: a folder on the way that became a link leads the place elsewhere. Called by {@link openProjectFile}. @example await isOpenedAt(file, 'scripts/dw', '/repo') // => true while nothing replaced it */
async function isOpenedAt(file, place, projectRoot) {
  const opened = await file.stat({ bigint: true });
  if (!opened.isFile() || await realPlaceOf(place, projectRoot) !== place) return false;
  const named = await stat(join(projectRoot, place), { bigint: true });
  return opened.dev === named.dev && opened.ino === named.ino;
}
/**
 * One refusal sentence per file a manifest declares for a runtime context that the project holds as a regular file but the Wiki's source index leaves out, unless `excludedPaths` covers it. A declared file absent from the project (a build output that is not checked in) owes nothing.
 * Why: Cycle 0123 /ship hosted review found a Wiki whose index simply left out the service worker file passed the rule with no worker page, because a context without indexed files owed nothing.
 * Called by {@link extensionShortfallsOf}.
 * @param manifestPath - The extension manifest's indexed path.
 * @param extensionManifest - The parsed extension manifest.
 * @param wikiManifest - The Wiki manifest, for `excludedPaths`.
 * @param indexedSources - The Wiki's indexed sources by path.
 * @param projectRoot - The repository root.
 * @returns One sentence per left-out file, each file once; empty when none.
 * @example await leftOutDeclaredFilesOf('manifest.json', extensionManifest, wikiManifest, indexedSources, '/repo') // => ["The Wiki's source index leaves out background/sw.js, which …"]
 */
async function leftOutDeclaredFilesOf(manifestPath, extensionManifest, wikiManifest, indexedSources, projectRoot) {
  const folder = folderPrefixOf(manifestPath);
  const sentences = new Map();
  for (const { label, values } of declaredContextsOf(extensionManifest)) {
    for (const value of values) {
      const path = extensionPathOf(folder, value);
      // Indexed files, excluded files and files already reported owe nothing here.
      if (!path || indexedSources.has(path) || sentences.has(path) || isExcludedPath(path, wikiManifest.excludedPaths)) continue;
      if (await isProjectFile(path, projectRoot)) sentences.set(path, `The Wiki's source index leaves out ${path}, which the browser extension (${manifestPath}) declares for ${label}: add it to includedSources, or list it under excludedPaths when it is generated output or private.`);
    }
  }
  return [...sentences.values()];
}
/**
 * Measures a Wiki of a browser extension against the runtime-context rule: for each included `manifest.json` with a `manifest_version` of 2 or 3, every runtime context ({@link extensionContextsOf}) needs a page whose `sources` name more files of that context than of any other single context (at least one; a tie gives no context the page), so a page may also cite another context's files. Shared files (the manifest, the README, shared libraries, a script two pages load) belong to no context. A web-app manifest, an unparsable one and a repository without a manifest owe nothing.
 * Why: the first version refused a popup page that also cited the service worker's message handler and a full-page page that cited the settings script, which pushed agents to drop good cross-context citations. Cycle 0123 found a Wiki that gave the service worker of a Chrome extension no page of its own, beside the settings page it shared one with, though the skill asked for a page per context.
 * Called by {@link requireWikiDepthAndWorkspace}.
 * A declared file the project holds but the source index leaves out is refused too ({@link leftOutDeclaredFilesOf}), before that manifest's own-page sentences (Cycle 0123 /ship hosted review).
 * @param projectRoot - The repository root, to tell a left-out file from a build output that is not checked in.
 * @returns One sentence per left-out file and per context without a page of its own; empty when every context has one or the repository holds no extension.
 * @example await extensionShortfallsOf(manifest, indexedSources, textOf, '/repo') // => []
 */
async function extensionShortfallsOf(manifest, indexedSources, textOf, projectRoot) {
  const shortfalls = [];
  for (const path of indexedSources.keys()) {
    if (basename(path) !== 'manifest.json') continue;
    const parsed = await extensionManifestOf(path, textOf);
    if (parsed) shortfalls.push(...await leftOutDeclaredFilesOf(path, parsed, manifest, indexedSources, projectRoot), ...ownPageShortfallsOf(manifest.pages, path, await extensionContextsOf(path, parsed, indexedSources, textOf)));
  }
  return shortfalls;
}
/**
 * Refuses a Wiki that fails the depth rules ({@link wikiDepthShortfallsOf}), the rules about frames ({@link headingShortfallsOf}, {@link figureTextShortfallsOf}), the workspace rule ({@link workspaceShortfallsOf}) or the browser-extension rule ({@link extensionShortfallsOf}), with one refusal that names everything the Wiki still lacks, so the editor AI fixes all of them in one pass.
 * Called by {@link renderWikiPages} once every citation has resolved and the code coverage holds, so a refusal comes before anything is written.
 * @param readers - `citedTextsOf` answers a page's cited sources as quotable text, `figureTextsOf` the texts of its drawn figures, `citedPathsOf` the paths a page cites, `textOf` an included source's text by path, `projectRoot` the repository root, `published` the manifest of the Wiki that stands in the output folder, if any.
 * @throws With the depth sentences first, then the sentences about frames, then the workspace sentences, then the extension sentences.
 * @example await requireWikiDepthAndWorkspace(manifest, indexedSources, { citedTextsOf, figureTextsOf, citedPathsOf, textOf, projectRoot, published })
 */
async function requireWikiDepthAndWorkspace(manifest, indexedSources, { citedTextsOf, figureTextsOf, citedPathsOf, textOf, projectRoot, published }) {
  const written = writtenBy(manifest, published), automationShortfalls = () => automationShortfallsOf(manifest, { citedPathsOf, projectRoot, written });
  const shortfalls = [...await wikiDepthShortfallsOf(manifest, indexedSources, { citedTextsOf, figureTextsOf }, { textOf, automationShortfalls, written }), ...headingShortfallsOf(manifest.pages, written), ...figureTextShortfallsOf(manifest.pages, written), ...await workspaceShortfallsOf(manifest, indexedSources, textOf, citedPathsOf), ...await extensionShortfallsOf(manifest, indexedSources, textOf, projectRoot)];
  if (shortfalls.length) throw new Error(shortfalls.join(' '));
}
/**
 * Refuses a Wiki whose source index holds a file that can hold credentials ({@link CREDENTIAL_FILE_NAME}), by its own name or by the file it resolves to, so a published Wiki never indexes, hashes or cites one and its answers never read one.
 * Why: Cycle 0116 found an editor agent that excluded `.env` but indexed the tracked `.env.e2e` and `.env.test` of the repository it documented; an indexed link such as `config/runtime.json` pointing at `.env.test` reaches the Wiki's answers even when no page cites it.
 * Called by {@link renderWikiPages} once the index is read and before any source is read, so a refusal comes before anything is written.
 * @param includedSources - The manifest's source index, already checked for valid relative paths.
 * @param projectRoot - The repository root those paths are relative to.
 * @throws When an included source's path, or the path it resolves to ({@link resolvedPathOf}), is credential-shaped ({@link isCredentialPath}); the message names the files, sorted, up to {@link MAX_NAMED_UNCOVERED}.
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
 * Called by {@link renderWikiPages} after {@link requireNoCredentialSources} and before any source is read.
 * @param manifest - The manifest's pages.
 * @param projectRoot - The repository root the links are opened in.
 * @throws When an editor source link in a page's text ({@link credentialSourcePathsOf}) reaches a credential-shaped path or holds an unsupported HTML character reference; the message names each page and path, and the file it reaches when that differs, up to {@link MAX_NAMED_UNCOVERED}.
 * @example await requireNoCredentialLinks({ pages: [{ path: 'index.html', contentHtml: '<a href="vscode://laststance.codebook/source?path=.env.test&amp;line=1">x</a>' }] }, '/repo') // throws "A page links to 1 file that can hold credentials: index.html → .env.test. …"
 */
async function requireNoCredentialLinks(manifest, projectRoot) {
  const root = await realpath(projectRoot);
  const pageLinks = manifest.pages.flatMap(page => credentialSourcePathsOf(page).map(path => ({ page: page.path, path })));
  const targets = await Promise.all(pageLinks.map(link => credentialLinkTargetOf(root, link.path)));
  const links = pageLinks.flatMap((link, index) => targets[index] === undefined ? [] : [credentialLinkLabel(link, targets[index])]);
  if (!links.length) return;
  const more = links.length > MAX_NAMED_UNCOVERED ? `, and ${links.length - MAX_NAMED_UNCOVERED} more` : '';
  throw new Error(`A page links to ${links.length} file${links.length === 1 ? '' : 's'} that can hold credentials: ${links.slice(0, MAX_NAMED_UNCOVERED).join(', ')}${more}. Remove each link; a Wiki never cites environment files, private keys or password files.`);
}
/** Refuses a Wiki that leaves an included code file unexplained: every included source with a code extension ({@link CODE_FILE_EXTENSIONS}) must be cited by a page, a diagram, a figure or an inline link, or be covered by an entry of the manifest's `coverageExceptions` (`{ path, reason }`, a file or a folder ending with `/`). Called by {@link renderWikiPages} once every citation has resolved, so a refusal comes before anything is written.
 * @throws When an exception is malformed, repeated or matches no included code file, or when code files stay uncited and unlisted; the message names the count and the first paths. @param otherPaths - The paths of verified inline links ({@link verifiedInlinePathsOf}) and those the drawn figures cite. @example requireCodeCoverage(manifest, indexedSources, new Set()) */
function requireCodeCoverage(manifest, indexedSources, otherPaths) {
  const codeFiles = codeFilePathsOf(indexedSources);
  const exceptions = manifest.coverageExceptions ?? [];
  requireValidExceptions(exceptions, codeFiles);
  const cited = citedPathsOf(manifest, otherPaths);
  const uncovered = codeFiles.filter(path => !cited.has(path) && !exceptions.some(entry => isExceptionFor(entry, path))).sort();
  if (!uncovered.length) return;
  const more = uncovered.length > MAX_NAMED_UNCOVERED ? `, and ${uncovered.length - MAX_NAMED_UNCOVERED} more` : '';
  throw new Error(`The Wiki leaves ${uncovered.length} included code file${uncovered.length === 1 ? '' : 's'} unexplained: ${uncovered.slice(0, MAX_NAMED_UNCOVERED).join(', ')}${more}. Explain each in a page and cite it, or list it (or its folder ending with /) under coverageExceptions with the reason it needs no explanation.`);
}
/** Whether a citation's `line` is a whole number from 1 and its optional `label` is text. Called by {@link citedSourceOf}. @example isCitableReference({ path: 'a.ts', line: 3 }) // => true */
const isCitableReference = reference => Number.isSafeInteger(reference.line) && reference.line >= 1 && (reference.label === undefined || typeof reference.label === 'string');
/** The indexed source a page or diagram citation names, refusing an unindexed path, a line below 1 or a label that is not text. Called by the citation resolver of {@link renderWikiPages}. @throws 'Wiki references an unindexed source or invalid line.' @example citedSourceOf({ path: 'src/a.ts', line: 1 }, indexedSources) // => { path: 'src/a.ts', sha256 } */
function citedSourceOf(reference, indexedSources) {
  const source = reference && indexedSources.get(reference.path);
  if (!source || !isCitableReference(reference)) throw new Error('Wiki references an unindexed source or invalid line.');
  return source;
}
/** Refuses a citation whose last line is not a whole number from its first line to the file's last. Called by the citation resolver of {@link renderWikiPages}. @throws Naming the file and the cited line. @example requireLineRange(source, { line: 2 }, 2, ['a', 'b']) // returns */
function requireLineRange(source, reference, endLine, lines) {
  const isInRange = Number.isSafeInteger(endLine) && endLine >= reference.line && endLine <= lines.length;
  if (!isInRange) throw new Error(`Wiki source line is out of range: ${source.path}:${reference.line}.`);
}
/** Whether a diagram citation's quote is the text of its cited lines, line ends and surrounding space aside. Called by {@link requireExactQuote}. @example quotesCitedLines({ line: 1, quote: 'a' }, 1, ['a']) // => true */
const quotesCitedLines = (reference, endLine, lines) => lines.slice(reference.line - 1, endLine).join('\n').trim() === reference.quote.replace(/\r\n/g, '\n').trim();
/** Refuses a diagram citation that quotes more than {@link MAX_SOURCE_QUOTE_LINES} lines, no text or other text than its lines: a matching file hash cannot rescue a quote attached to the wrong line range. Called by the citation resolver of {@link renderWikiPages}. @throws Naming the file and the line range. @example requireExactQuote(source, { line: 1, quote: 'a' }, 1, ['a']) // returns */
function requireExactQuote(source, reference, endLine, lines) {
  const hasQuote = typeof reference.quote === 'string' && Boolean(reference.quote.trim());
  if (endLine - reference.line >= MAX_SOURCE_QUOTE_LINES || !hasQuote || !quotesCitedLines(reference, endLine, lines)) throw new Error(`Diagram source quote does not match ${source.path}:${reference.line}-${endLine}. Cite at most ${MAX_SOURCE_QUOTE_LINES} exact lines.`);
}
/** The shown location of a citation: the file and its line, or its line range for a quote of several lines. Called by the citation resolver of {@link renderWikiPages}. @example citedLocationOf({ path: 'a.ts' }, { line: 2 }, 4) // => 'a.ts:2–4' */
const citedLocationOf = (source, reference, endLine) => `${source.path}:${reference.line}${endLine === reference.line ? '' : `–${endLine}`}`;
/** Where the extension keeps the reading of a source for figures (`src/wikiFigureSource.ts`), with the search that hides possible secrets before a Wiki question reads a source: the same compiled file, beside this skill in a checkout that was built and in every installed VSIX. So a figure hides all that an answer hides, and no second copy of the search can fall behind. The setup of every editor refuses an installation without it. */
const FIGURE_SOURCE_FILE = '../../dist/wikiFigureSource.js';
/**
 * Loads the extension's reading of a source for figures.
 * Called by {@link createExplainerReader} for a page with figures only, so a Wiki without figures needs no built extension.
 * @returns `readFigureSource(lines, path)`, which answers the lines as they may be shown, whether a text repeats something hidden, and how the lines run.
 * @throws When the file cannot be loaded: a figure is never drawn from a line that was not searched.
 * @example (await loadFigureReader())(["const apiKey = 'x1'"], 'src/a.ts').shown // => ['const apiKey = [masked]']
 */
export async function loadFigureReader() {
  try {
    const { readFigureSource } = await import(new URL(FIGURE_SOURCE_FILE, import.meta.url));
    if (typeof readFigureSource === 'function') return readFigureSource;
  } catch { /* Answered below: a search that is missing or broken refuses the figures either way. */ }
  throw new Error('Codebook could not load its search for secrets, so it draws no figure from source. Install the verified Codebook VSIX again, or build the extension in a checkout of Codebook.');
}
/**
 * Reads the files a page's figures cite and answers how to read them: each file's lines as they are, and as they may be shown, and the earlier versions a figure compares with, searched for secrets as today's files are, because one that was taken out of the code still stands there.
 * The search for secrets reads the whole file before any line is cut out, because a secret's name can stand on another line than its value.
 * Called by {@link renderWikiPages} for each page.
 * @param page - A page of the manifest.
 * @param sources.linesOf - Reads the lines of an indexed source once, refusing a changed one.
 * @param sources.addressOf - The editor address of a line.
 * @param sources.earlierTextOf - Reads a file of an earlier commit ({@link renderWikiPages}).
 * @returns What `renderWikiExplainers` reads with.
 * @example (await createExplainerReader(page, sources)).sourceOf('src/a.ts').shown // => ['const apiKey = [masked]']
 */
async function createExplainerReader(page, { indexedSources, linesOf, addressOf, earlierTextOf }) {
  const indexed = [...indexedSources.keys()], asked = explainerEarlierOf(page), sources = new Map(), waiting = explainerPathsOf(page, indexed);
  const readFigureSource = waiting.length || asked.length ? await loadFigureReader() : undefined;
  // A figure that follows a name through files asks for the next one when it has read the last; the list ends, because each file is read once.
  while (waiting.length) {
    for (const path of waiting.splice(0)) sources.set(path, readFigureSource(withoutLastEnd(await linesOf(indexedSources.get(path))), path));
    waiting.push(...explainerPathsOf(page, indexed, path => sources.get(path)).filter(path => !sources.has(path)));
  }
  const earlier = new Map(), nameOf = (commit, path) => `${path} at ${commit}`;
  for (const { commit, path } of asked) {
    const { text, ...found } = await earlierTextOf(commit, path);
    earlier.set(nameOf(commit, path), text === undefined ? found : { ...found, source: readFigureSource(withoutLastEnd(sourceLinesOf(text)), path) });
  }
  return {
    paths: indexed, sourceOf: path => sources.get(path), hrefOf: (path, line) => addressOf(indexedSources.get(path), line),
    earlierOf: (commit, path) => earlier.get(nameOf(commit, path)), earlierSources: [...earlier].flatMap(([name, { source }]) => source ? [[name, source]] : []),
  };
}
/** The lines of a text, each line end of Windows read as one of the others. Called for an indexed source and for an earlier version of one, so that the two compare. @example sourceLinesOf('a\r\nb') // => ['a', 'b'] */
const sourceLinesOf = text => text.replace(/\r\n/g, '\n').split('\n');
/** The lines of a file as a figure counts them: a file that ends with a line end has no line after it. Called by {@link createExplainerReader}. @example withoutLastEnd(['a', '']) // => ['a'] */
const withoutLastEnd = lines => lines.at(-1) === '' ? lines.slice(0, -1) : lines;
/** Whether no file stands at a path of the project today. On a disk that takes `Door.ts` for `door.ts`, a file under the other spelling is another one. Called by {@link renderWikiPages} for the earlier path of a figure. @param root - The repository root, already resolved. @example await isGoneFrom('/repo', 'src/old.ts') // => true */
async function isGoneFrom(root, path) {
  const [found, asked] = [await resolvedPathOf(root, path), path].map(place => place?.normalize('NFC'));
  return found === undefined || (found !== asked && found.toLowerCase() === asked.toLowerCase());
}
/** Says why no earlier version of a path may be shown, before Git is asked for it: it is no path below the project, or the Wiki leaves it out. Called by {@link renderWikiPages}. @returns The sentence, or undefined. @example closedEarlierPath('.env', []) // => '“.env” is left out of this Wiki …' */
function closedEarlierPath(path, excludedPaths) {
  if (!safePath(path)) return 'the earlier path must be one below the project, written with “/”.';
  // A folder may have had other capital letters then, so an excluded one is recognized without them.
  const isExcluded = isExcludedPath(path, excludedPaths) || Array.isArray(excludedPaths) && isExcludedPath(path.toLowerCase(), excludedPaths.map(entry => String(entry).toLowerCase()));
  return isCredentialPath(path) || isExcluded ? `“${path}” is left out of this Wiki (excludedPaths, or a file that can hold credentials), so no version of it is shown.` : undefined;
}
/**
 * The shell's fields that let a page run its scripts: the hashes its policy names and, for a page with figures, the style and the script of each family of its figures. Each script works without the others. A page without figures gets empty fields, so it is printed as if there were none.
 * Called by {@link renderWikiPages} for each page.
 * @param shellScriptHash - The hash of the shell's own script ({@link shellScriptHashOf}).
 * @param families - The families of `explainer-families.mjs` the page needs.
 * @returns The values of `SHELL_SCRIPT_HASH`, `FIGURE_STYLE` and `FIGURE_SCRIPT`.
 * @example scriptFieldsOf("'sha256-…'", []) // => { SHELL_SCRIPT_HASH: "'sha256-…'", FIGURE_STYLE: '', FIGURE_SCRIPT: '' }
 */
function scriptFieldsOf(shellScriptHash, families) {
  const scripts = families.map(({ script }) => script());
  return {
    SHELL_SCRIPT_HASH: [shellScriptHash, ...scripts.map(scriptHashOf)].join(' '),
    FIGURE_STYLE: families.map(({ styles }) => `\n<style>\n${styles}\n</style>`).join(''), FIGURE_SCRIPT: scripts.map(script => `\n<script>${script}</script>`).join(''),
  };
}
/** Draws a page's figures, naming the page in a refusal. Called by {@link renderWikiPages}. @throws What `renderWikiExplainers` refuses. @example explainersOf({ path: 'index.html', contentHtml: '<p>Text</p>' }, read) // => { contentHtml: '<p>Text</p>', families: [] } */
function explainersOf(page, read) {
  try { return renderWikiExplainers(page, read); }
  catch (error) { throw new Error(`Wiki page ${page.path}: ${error.message}`); }
}
/** A title, a section's name or an entry of an outline as a page shows it: escaped, without Markdown's backticks around code. Called by {@link renderWikiPages}. @example titleText('How `save` ends') // => 'How save ends' */
const titleText = text => escapeHtml(withoutCodeMarks(text));
/** The most bytes the list of all headings takes in each page, and the longest sentence it holds, in characters. Every page carries the whole list, so a page opened from disk searches without a server. Read by {@link fittingHeadingListOf} and {@link searchableHeadingsOf}. */
const HEADING_LIST_LIMIT_BYTES = 65_536, HEADING_SENTENCE_LIMIT = 160;
/** What the list holds beside the page titles, the most telling first: each heading with the first sentence below it, the headings, those of the first level, nothing. Read by {@link fittingHeadingListOf}. */
const HEADING_LISTS = [{ deepestLevel: 3, hasSentences: true }, { deepestLevel: 3, hasSentences: false }, { deepestLevel: 2, hasSentences: false }, { deepestLevel: 0, hasSentences: false }];
/** The entries of a page's outline with the ids its elements are published with. Called by {@link renderWikiPages} for the outline and for the list of headings. @param renames - The ids of the page that the reader has too, each with its new one. @example publishedOutlineOf({ outline: [{ id: 'qa-form', label: 'Ask' }] }, new Map([['qa-form', 'page-qa-form']])) // => [{ id: 'page-qa-form', label: 'Ask' }] */
const publishedOutlineOf = ({ outline }, renames) => outline.map(({ id, label }) => ({ id: renames.get(id) ?? id, label }));
/** The headings of a page that a reader may look for, each with its level, its anchor and the first sentence below it; a heading above a list of links leads elsewhere and is none. Called by {@link renderWikiPages}. @param page - The page as it is published: its content and its outline with the published ids. @returns `{ heading, level, id, sentence }` for each; `id` is undefined where neither the heading nor the outline names one. */
function searchableHeadingsOf({ contentHtml, outline }) {
  const idByLabel = new Map(outline.map(({ id, label }) => [withoutCodeMarks(label), id]).reverse());
  return sectionsOf(contentHtml).filter(({ body }) => !isLinkList(body)).map(({ heading, level, id, body }) => {
    const sentence = articleSentencesOf(body)[0] ?? '';
    return { heading, level, id: id ?? idByLabel.get(withoutCodeMarks(heading)), sentence: sentence.length > HEADING_SENTENCE_LIMIT ? `${sentence.slice(0, HEADING_SENTENCE_LIMIT - 1)}…` : sentence };
  });
}
/**
 * The list the field above the chapter list searches: every page with a link and the headings of its article, each a link to its section. It is hidden until the shell's script shows what a reader's words find.
 * Called by {@link renderWikiPages} for each page, whose links are relative to it.
 * @param pages - Each page with its `path`, `title` and `headings` ({@link searchableHeadingsOf}).
 * @param options.hrefOf - Answers the address of a page from the page that shows the list.
 * @param options.deepestLevel - The last level of headings it holds, 0 for none, and `hasSentences`, whether their first sentences stand with them ({@link HEADING_LISTS}).
 * @returns The list items.
 * @example headingListOf([{ path: 'a.html', title: 'A', headings: [{ heading: 'It ends', level: 2, id: 'end', sentence: '' }] }], { hrefOf: path => path, deepestLevel: 3, hasSentences: false }) // => '<li hidden><a class="hit-page" href="a.html">A</a><ul><li hidden><a href="a.html#end">It ends</a></li></ul></li>'
 */
const headingListOf = (pages, { hrefOf, deepestLevel, hasSentences }) => pages.map(({ path, title, headings }) => {
  const rows = headings.filter(({ level }) => level <= deepestLevel).map(({ heading, id, sentence }) => `<li hidden><a href="${hrefOf(path)}${id ? `#${escapeHtml(id)}` : ''}">${titleText(heading)}</a>${hasSentences && sentence ? `<span class="hit-sentence">${titleText(sentence)}</span>` : ''}</li>`);
  return `<li hidden><a class="hit-page" href="${hrefOf(path)}">${titleText(title)}</a><ul>${rows.join('')}</ul></li>`;
}).join('');
/** The first of {@link HEADING_LISTS} that stays below {@link HEADING_LIST_LIMIT_BYTES}, measured in a page of the Wiki's own folder; the last one where none does. Called by {@link renderWikiPages}. @example fittingHeadingListOf([]) // => { deepestLevel: 3, hasSentences: true } */
const fittingHeadingListOf = pages => HEADING_LISTS.find(kind => Buffer.byteLength(headingListOf(pages, { hrefOf: escapeHtml, ...kind })) <= HEADING_LIST_LIMIT_BYTES) ?? HEADING_LISTS.at(-1);
/** Renders shared offline pages for {@link publishWiki}; the agent still authors every article, diagram and figure record. @throws When the reader data are invalid ({@link validatePages}), the manifest names no ISO 8601 `generated.at` ({@link requireGeneratedTime}) or no time later than the published Wiki's ({@link requireLaterThanPublished}), the source index holds a file that can hold credentials or a page links to one ({@link requireNoCredentialSources}, {@link requireNoCredentialLinks}), a citation does not match its source, or a rendered page is larger than the reader opens ({@link PAGE_FILE_LIMIT_BYTES}). @param options.readEarlier - Reads a file of an earlier commit for a figure that compares two versions: `(commit, path) => { commit, date, isAside, isUnplaced, text }`, or `{ problem, isAboutCommit, isMissing }` with the sentence that says why not; without it no figure shows one. @example await renderWikiPages(manifest, { projectRoot: '/repo', outputDirectory: '/repo/.codebook/wiki' }) */
export async function renderWikiPages(manifest, { projectRoot, outputDirectory, readEarlier = () => ({ problem: 'the project’s Git history cannot be read here.', isAboutCommit: true }) }) {
  validatePages(manifest);
  requireGeneratedTime(manifest);
  const published = await publishedManifestIn(outputDirectory);
  requireLaterThanPublished(manifest, published);
  if (!Array.isArray(manifest.includedSources)) throw new Error('The Wiki needs an included-source index.');
  const indexedSources = new Map();
  for (const source of manifest.includedSources) {
    if (!source || !safePath(source.path) || !/^[a-f0-9]{64}$/.test(source.sha256) || indexedSources.has(source.path)) throw new Error('The Wiki source index has an invalid path, hash or duplicate.');
    indexedSources.set(source.path, source);
  }
  await requireNoCredentialSources(manifest.includedSources, projectRoot);
  await requireNoCredentialLinks(manifest, projectRoot);
  await markScripts(indexedSources, projectRoot);
  // A Windows checkout with core.autocrlf (and a VSIX packaged from one) holds the shell with CRLF line endings; a browser reads every CRLF and lone CR as LF before it hashes an inline script, so the pages are written, and their script hashed, with LF line endings.
  const template = (await readFile(new URL('./reader-shell.html', import.meta.url), 'utf8')).replace(/\r\n?/g, '\n'), shellScriptHash = shellScriptHashOf(template);
  const sourceLines = new Map(), pages = new Map(), figuresByPage = new Map();
  // The reader finds its own elements by id (the form, the question field, the answer, the theme button, the description of the entry's link, the status region), so an id of the shell or of its page scripts on an element of a page's content would stand twice in the served page. Such a content id is renamed on its page and in every link to it; nothing changes in the agent's page data.
  const readerIds = new Set([...[...template.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]), ...READER_ELEMENT_IDS]);
  const renamesByPage = new Map(manifest.pages.map(page => [page.path, contentIdRenames(page.contentHtml, readerIds)]));
  /** The editor address of one cited line; {@link sourceLink} wraps it in a citation's anchor, and the rail's entry ({@link openSourceEntry}) opens a page's first one. @example sourceAddress({ path: 'src/a.ts', sha256 }, 1) // => 'vscode://laststance.codebook/source?root=%2Frepo&path=src%2Fa.ts&line=1&sha256=…' */
  const sourceAddress = (source, line) => `vscode://laststance.codebook/source?${new URLSearchParams({ root: projectRoot, path: source.path, line: String(line), sha256: source.sha256 })}`;
  /** The rail's entry that opens a page's first cited source: a link that holds the approved label alone, exactly as 0.2.29.0 published it, so every reader since can name its own editor in it, and beside the link the file and line it opens. The shown target has a `<wbr>` after each slash and before the colon, so a long path wraps there and the line number stays whole; Chrome reads each `<wbr>` as a space, so the shown target is hidden from assistive technology (`aria-hidden`) and the link is described (`aria-describedby`) by a visually hidden copy of the file and line as written (`sr-only`). A page has one entry, so the description's id is fixed. @example openSourceEntry({ path: 'src/utils/a.ts', sha256 }, 12) // => '<p class="open-in-editor"><a href="vscode://…" aria-describedby="codebook-open-target">Open in VS Code</a> <span class="open-target" aria-hidden="true">src/<wbr>utils/<wbr>a.ts<wbr>:12</span><span class="sr-only" id="codebook-open-target">src/utils/a.ts:12</span></p>' */
  const openSourceEntry = (source, line) => `<p class="open-in-editor"><a href="${escapeHtml(sourceAddress(source, line))}" aria-describedby="codebook-open-target">Open in VS Code</a> <span class="open-target" aria-hidden="true">${escapeHtml(source.path).replaceAll('/', '/<wbr>')}<wbr>:${line}</span><span class="sr-only" id="codebook-open-target">${escapeHtml(source.path)}:${line}</span></p>`;
  /** Reads an indexed source's lines once, refusing a file that resolves outside the repository or whose hash changed; shared by {@link sourceLink} and the inline-link check. @example await linesOf({ path: 'src/a.ts', sha256 }) // => ['export const a = 1;', ''] */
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
  /** Reads an earlier version of a file for a figure, unless this Wiki leaves the path out, and says whether the file is gone today. @example await earlierTextOf('3f2a91c', 'src/a.ts') // => { commit: '3f2a91c0…', date: '2026-11-02', text: '…', isGone: false } */
  const earlierTextOf = async (commit, path) => {
    const problem = closedEarlierPath(path, manifest.excludedPaths);
    if (problem !== undefined) return { problem };
    return { ...await readEarlier(commit, path), isGone: !indexedSources.has(path) && await isGoneFrom(await realpath(projectRoot), path) };
  };
  /** Resolves page and graph citations through the same current-source boundary. @example await sourceLink({ path: 'src/a.ts', line: 1 }) */
  const sourceLink = async (reference, exactQuote = false) => {
    const source = citedSourceOf(reference, indexedSources);
    const lines = await linesOf(source), endLine = exactQuote ? reference.endLine : reference.line;
    requireLineRange(source, reference, endLine, lines);
    if (exactQuote) requireExactQuote(source, reference, endLine, lines);
    return `<a href="${escapeHtml(sourceAddress(source, reference.line))}">${escapeHtml(reference.label ?? citedLocationOf(source, reference, endLine))}</a>`;
  };
  const outlineOf = page => publishedOutlineOf(page, renamesByPage.get(page.path));
  const searchable = manifest.pages.map(page => ({ path: page.path, title: page.title, headings: searchableHeadingsOf({ contentHtml: withRenamedContentIds(page, renamesByPage), outline: outlineOf(page) }) }));
  const listKind = fittingHeadingListOf(searchable);
  for (const page of manifest.pages) {
    const sourceLinks = [];
    for (const reference of page.sources) sourceLinks.push(`<li>${await sourceLink(reference)}</li>`);
    const { contentHtml, families, ...figures } = explainersOf({ ...page, contentHtml: withInlineCode(withStaticEditorAddresses(withRenamedContentIds(page, renamesByPage))) }, await createExplainerReader(page, { indexedSources, linesOf, addressOf: sourceAddress, earlierTextOf }));
    figuresByPage.set(page.path, figures);
    const article = await renderWikiDiagrams({ ...page, contentHtml }, sourceLink);
    // The rail opens the page's first cited source through that citation's own address; every page has one, and the links above have checked it.
    const firstSource = page.sources[0];
    const pageHref = target => escapeHtml(posix.relative(posix.dirname(page.path), target));
    const navigationList = (section, parent) => `<ul>${manifest.pages.filter(candidate => candidate.section === section && candidate.parent === parent).map(candidate => `<li><a href="${pageHref(candidate.path)}"${candidate.path === page.path ? ' aria-current="page"' : ''}>${titleText(candidate.title)}</a>${manifest.pages.some(child => child.parent === candidate.path) ? navigationList(section, candidate.path) : ''}</li>`).join('')}</ul>`;
    const navigation = [...new Set(manifest.pages.map(candidate => candidate.section))].map(section => `<div class="chapter-group"><p class="group-label">${titleText(section)}</p>${navigationList(section, undefined)}</div>`).join('');
    const revision = manifest.generated?.revision ?? 'Unknown';
    const values = {
      TITLE: titleText(page.title), REPOSITORY: escapeHtml(basename(projectRoot)), NAVIGATION: navigation, HEADINGS: headingListOf(searchable, { hrefOf: pageHref, ...listKind }),
      ARTICLE: article, SOURCES: sourceLinks.join(''),
      OUTLINE: outlineOf(page).map(({ id, label }) => `<li><a href="#${escapeHtml(id)}">${titleText(label)}</a></li>`).join(''),
      REVISION: escapeHtml(String(revision).slice(0, 8)), DATE: escapeHtml(String(manifest.generated?.at ?? 'Unknown').slice(0, 10)),
      INDEX_TIME: escapeHtml(manifest.generated?.at ?? 'Unknown'), SOURCE_COUNT: String(indexedSources.size),
      EXCLUSIONS: escapeHtml(Array.isArray(manifest.excludedPaths) ? manifest.excludedPaths.join(', ') : 'Not recorded'),
      ROOT: escapeHtml(projectRoot), OUTPUT: escapeHtml(outputDirectory), FULL_REVISION: escapeHtml(revision),
      OUTPUT_LABEL: outputDirectory === join(projectRoot, '.codebook/wiki') ? 'Project folder' : 'Configured folder',
      UPDATE: escapeHtml(`vscode://laststance.codebook/update?${new URLSearchParams({ root: projectRoot })}`),
      SETTINGS: escapeHtml(`vscode://laststance.codebook/settings?${new URLSearchParams({ root: projectRoot })}`),
      OPEN_SOURCE: openSourceEntry(indexedSources.get(firstSource.path), firstSource.line),
      ...scriptFieldsOf(shellScriptHash, families),
    };
    const pageHtml = template.replace(/\{\{([A-Z_]+)\}\}/g, (match, key) => {
      if (!Object.hasOwn(values, key)) throw new Error(`Unknown reader template field: ${key}`);
      return values[key];
    });
    // Every page is written with LF only: its text may hold CRLF or a lone CR (an editor on Windows writes them), and a browser reads each as LF anyway. So the CRLF the publisher's refusal (lineEndRefusalOf in publish-wiki.mjs) looks for is only one that Git added at a checkout, never one the page's own text brought, and that refusal does not fire for a page that merely held CRLF.
    pages.set(page.path, requireReadablePage(page.path, pageHtml.replace(/\r\n?/g, '\n')));
  }
  // Every citation has resolved; now no included code file may stay unexplained.
  const inlinePaths = await verifiedInlinePathsOf(manifest, indexedSources, projectRoot, async source => (await linesOf(source)).length);
  requireCodeCoverage(manifest, indexedSources, new Set([...inlinePaths, ...[...figuresByPage.values()].flatMap(({ citedPaths }) => citedPaths)]));
  // A page's cited sources (its source list, diagram sources and inline links that name an indexed source at a line inside it, all read above) as quotable text, read once per file.
  const quotableTexts = new Map();
  const quotableTextOf = path => {
    if (!quotableTexts.has(path)) quotableTexts.set(path, quotableSourceTextOf(sourceLines.get(path) ?? []));
    return quotableTexts.get(path);
  };
  // An inline link counts for its page only as the coverage rule counts it (verifiedInlinePathsOf): a line past the end of the file cites nothing.
  const inlinePathsOf = page => inlineSourceLinksOf(page.contentHtml).filter(link => namesIndexedSource(link, indexedSources.get(link.path), projectRoot) && Number(link.line) <= (sourceLines.get(link.path) ?? []).length).map(link => link.path);
  const citedPathsOfPage = page => new Set([...figuresByPage.get(page.path).citedPaths, ...[...page.sources, ...(page.diagrams ?? []).flatMap(diagram => [...diagram.nodes, ...diagram.edges].flatMap(element => element.sources))].map(reference => reference.path), ...inlinePathsOf(page)]);
  const citedTextsOf = page => [...citedPathsOfPage(page)].map(quotableTextOf), figureTextsOf = page => figuresByPage.get(page.path).sentences;
  const textOf = async path => (await linesOf(indexedSources.get(path))).join('\n');
  await requireWikiDepthAndWorkspace(manifest, indexedSources, { citedTextsOf, figureTextsOf, citedPathsOf: citedPathsOfPage, textOf, projectRoot, published });
  return pages;
}
