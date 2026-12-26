/**
 * The second look at the source that the publisher asks of a chat before a Wiki is out.
 *
 * Why: a chat plans thirty pages from first lines and matches of a pattern and never opens the middle of a function, so its pages hold the result and leave out a step, a part of a condition, or who learns of a failure. A floor for length only made it add one paragraph to every page.
 * How: the publisher reads the files the pages explain and names places where they decide and no page links the line. Each is a question. A page answers it where its section belongs, or the manifest says why no reader needs it; the publisher judges neither.
 * Called by `publishWiki` for a publish from the command line, before the check of the chapter tree.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { articleTextOf, automationFilesIn, BLOCK_END, deeplyExplainedCodeIn, inlineSourceLinksOf, isTestPath, loadFigureReader, publishedManifestIn, sentenceFormOf, textWeightOf, writtenPagesOf } from './render-wiki.mjs';

/** How many places a Wiki and an update of a part of it are asked about, and how many of one file: twice the root of what it holds, so a long file is asked more, and never everything. */
const MAX_ASKED = 120, MAX_ASKED_IN_UPDATE = 40, askedOf = count => 2 * Math.ceil(Math.sqrt(count));
/** How many choices in an expression one file is asked about: most only word a label. */
const MAX_EITHER = 2;
/** The least text, in weighted characters, a paragraph holds beside each of its source links. A row of links behind a paragraph tells nothing of their lines. Read by {@link articleCitationsOf}. */
const MIN_TEXT_PER_LINK = 40;
/** The longest reason for a place left out, the longest piece of a line that is shown, and from how many uses on one reason is a frame. */
const MAX_REASON = 200, MAX_SHOWN = 110, FRAME_MIN_USES = 3;
/** Which places are asked first: a failure that is caught and a condition with several parts, then the other conditions and choices, then a choice in an expression. */
const RANK = { failure: 0, condition: 1, choice: 1, either: 2 };
/** The keys of a workflow that say what starts a run and when a part of it is skipped, for every host of `AUTOMATION_PLACES`. Read by {@link automationDecisionsOf}. */
const AUTOMATION_KEY = /^(\s*)(?:- )?(on|if|needs|paths|paths-ignore|branches|branches-ignore|tags|schedule|only|except|rules|when)\s*:/;

/** The lines an article cites, by its links to the source that stand in a block with enough words beside them. Called by {@link citationsOf}. @returns `{ path, line, endLine }` for each. @example articleCitationsOf('<p>The fourth try throws, and the caller sees the last error. <a href="vscode://laststance.codebook/source?path=a.ts&line=3">a.ts:3</a></p>') // => [{ path: 'a.ts', line: 3, endLine: 3 }] */
const articleCitationsOf = contentHtml => contentHtml.replace(/<!--[\s\S]*?-->/g, ' ').split(BLOCK_END).flatMap(block => {
  const links = inlineSourceLinksOf(block).filter(({ path, line }) => path && /^[1-9]\d*$/.test(line ?? ''));
  const words = textWeightOf(articleTextOf(block.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, ' ')));
  return words >= links.length * MIN_TEXT_PER_LINK ? links.map(({ path, line }) => ({ path, line: Number(line), endLine: Number(line) })) : [];
});
/** The line a record cites itself: in its own file, or in that of the code shown around it. Called by {@link recordCitationsOf}. @example ownCitationOf({ line: 4 }, 'a.ts') // => [{ path: 'a.ts', line: 4, endLine: 4 }] */
const ownCitationOf = ({ line, endLine = line }, path) => typeof path === 'string' && Number.isSafeInteger(line) ? [{ path, line, endLine }] : [];
/** The lines the records of a page's figures and diagrams cite, at any depth. The code a figure shows around its lines cites nothing. Called by {@link citationsOf}. @example recordCitationsOf({ code: { path: 'a.ts', line: 1, endLine: 9 }, callouts: [{ line: 4 }] }) // => [{ path: 'a.ts', line: 4, endLine: 4 }] */
function recordCitationsOf(value, around) {
  if (value === null || typeof value !== 'object') return [];
  const path = value.path ?? value.code?.path ?? around;
  return [...ownCitationOf(value, path), ...Object.entries(value).flatMap(([key, child]) => key === 'code' ? [] : recordCitationsOf(child, path))];
}
/** Every line a page cites where it says something about it. Called by {@link secondLookOf}. */
const citationsOf = page => [...articleCitationsOf(page.contentHtml), ...recordCitationsOf(page.diagrams ?? []), ...recordCitationsOf(page.explainers?.records ?? [])];

/** Where a workflow file says what starts a run and what is skipped, each with the lines indented below it, which are no places of their own; what a job waits for comes after what lets it run. Called by {@link decisionsOf}. @example automationDecisionsOf(['on:', '  push:', 'jobs:']) // => [{ line: 1, endLine: 2, kind: 'condition', hasParts: true }] */
function automationDecisionsOf(lines) {
  const places = [];
  lines.forEach((text, index) => {
    const found = AUTOMATION_KEY.exec(text);
    if (!found || index < (places.at(-1)?.endLine ?? 0)) return;
    const next = lines.findIndex((other, at) => at > index && other.trim() && other.length - other.trimStart().length <= found[1].length);
    places.push({ line: index + 1, endLine: next === -1 ? lines.length : next, kind: 'condition', hasParts: found[2] !== 'needs' });
  });
  return places;
}
/** What a place shows of itself: its condition on one line, however many it takes; of a choice its first line. Called by {@link decisionsOf}. @example textAt(['if (', '  a &&', '  b', ') run()'], { line: 1, endLine: 4, kind: 'condition' }) // => 'if ( a && b ) run()' */
const textAt = (shown, { line, endLine, kind }) => shown.slice(line - 1, kind === 'condition' ? endLine : line).map(text => text.trim()).join(' ');
/** One place for those of a file that read alike, as `} catch (error) {` does in ten functions: an answer to one of them answers all. Two alike stay two. Called by {@link decisionsOf}. @returns The places in their order, each with the others it stands for as `alike`. */
const withoutAlike = places => [...Map.groupBy(places, ({ text }) => text).values()].flatMap(([first, ...alike]) => alike.length + 1 < FRAME_MIN_USES ? [first, ...alike].map(place => ({ ...place, alike: [] })) : [{ ...first, alike }]);
/** The places of a file that are asked about, the most telling first: chosen from the source alone, so an answer never brings up others. Called by {@link askedPlacesOf}. */
function decisionsOf({ path, lines, isAutomation }, readFigureSource) {
  const source = readFigureSource(lines, path), rankOf = ({ kind, hasParts }) => (hasParts ? 0 : RANK[kind]);
  const found = isAutomation ? automationDecisionsOf(lines) : source.decisions(), either = found.filter(({ kind }) => kind === 'either').slice(MAX_EITHER);
  const places = withoutAlike(found.filter(place => !either.includes(place)).map(place => ({ ...place, path, text: isAutomation ? source.shown[place.line - 1].trim() : textAt(source.shown, place) })));
  return places.sort((first, second) => rankOf(first) - rankOf(second) || first.line - second.line).slice(0, askedOf(places.length))
    .map(place => ({ ...place, name: isAutomation ? undefined : source.flow().functionAt(place.line)?.name }));
}
/** The places asked about in the files the written pages explain: the first one of each file, then the second ones, up to the most a look asks. Called by {@link secondLookOf}. */
function askedPlacesOf(files, readFigureSource, most) {
  const byFile = files.map(file => decisionsOf(file, readFigureSource)), deepest = Math.max(0, ...byFile.map(places => places.length));
  return Array.from({ length: deepest }, (_unused, depth) => byFile.map(places => places[depth]).filter(Boolean)).flat().slice(0, most);
}

/** The entries of the manifest's `leftOut` that count: a file, a line and a reason of its own. One sentence for three places or more is a frame and answers none of them. Called by {@link secondLookOf}. @returns `accepted`, and how many entries share a sentence. */
function leftOutOf(manifest) {
  const entries = (Array.isArray(manifest.leftOut) ? manifest.leftOut : []).filter(entry => typeof entry?.reason === 'string' && entry.reason.trim() && entry.reason.length <= MAX_REASON);
  const uses = Map.groupBy(entries, entry => sentenceFormOf(entry.reason));
  const accepted = entries.filter(entry => uses.get(sentenceFormOf(entry.reason)).length < FRAME_MIN_USES);
  return { accepted, framed: entries.length - accepted.length };
}
/** Whether a citation or an entry of `leftOut` names a line of a place, or of one it stands for. Called by {@link secondLookOf}. @example touches({ path: 'a.ts', line: 5 }, { path: 'a.ts', line: 4, endLine: 6, alike: [] }) // => true */
const touches = ({ path, line, endLine = line }, place) => path === place.path && [place, ...place.alike].some(one => line <= one.endLine && endLine >= one.line);

/** The page that says most about a file, the first one of several. Called by {@link askedLinesOf}. */
const pageAbout = (path, pages) => pages.map(page => ({ page, uses: page.citations.filter(citation => citation.path === path).length })).reduce((most, own) => (own.uses > most.uses ? own : most)).page;
/** The open places as the refusal lists them: below their page, each file's function with its lines. Called by {@link secondLookOf}. */
function askedLinesOf(open, pages) {
  const byPage = Map.groupBy(open, place => pageAbout(place.path, pages));
  const shown = ({ line, text, alike }) => `${line} ${text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…` : text}${alike.length ? ` (and ${alike.length} alike)` : ''}`;
  return pages.filter(page => byPage.has(page)).flatMap(page => [
    `  ${page.title} (${page.path})`,
    ...[...Map.groupBy(byPage.get(page), ({ path, name }) => `${path}${name ? `, ${name}` : ''}`)]
      .map(([place, own]) => `    ${place}: ${own.sort((first, second) => first.line - second.line).map(shown).join(' · ')}`),
  ]);
}

/** The hashes of the files as an update finds them in the published Wiki, or none where the candidate writes more than half of its pages: that is a Wiki written anew, and every file of it is looked at. Called by {@link secondLookOf}. */
const settledFilesOf = (published, written, all) => new Set(published && written.length * 2 <= all.length ? (published.includedSources ?? []).map(({ path, sha256 }) => `${path} ${sha256}`) : []);
/** The code and workflow files that the written pages cite by a line, with their lines; a test decides nothing a reader asks about. Called by {@link secondLookOf}. @param settled - The files that are not asked about ({@link settledFilesOf}). */
async function explainedFilesOf(manifest, { code, pages, settled, projectRoot }) {
  const cited = new Set(pages.flatMap(page => page.citations.map(({ path }) => path))), automation = new Set(await automationFilesIn(projectRoot));
  const files = [];
  for (const { path, sha256 } of manifest.includedSources) {
    const isAutomation = automation.has(path);
    const isExplained = cited.has(path) && (isAutomation || code.has(path));
    if (!isExplained || isTestPath(path) || settled.has(`${path} ${sha256}`)) continue;
    const bytes = await readFile(join(projectRoot, path));
    // The renderer has refused a changed source; one that changes while the publisher runs is asked about next time.
    if (createHash('sha256').update(bytes).digest('hex') === sha256) files.push({ path, isAutomation, lines: bytes.toString('utf8').replace(/\r\n/g, '\n').split('\n') });
  }
  return files;
}

/**
 * The second look at the source, as the lines of a refusal.
 * An update of a few pages is asked only about files that changed since the published Wiki, so it stays about them. A repository the depth rules exempt is not asked.
 * Called by `publishWiki` once the pages have rendered.
 * @param manifest - The candidate's manifest, rendered without a refusal.
 * @param places.projectRoot - The repository root.
 * @param places.outputDirectory - The folder of the published Wiki, if one stands there.
 * @returns The lines; none once every place is linked or left out.
 * @example await secondLookOf(manifest, { projectRoot: '/repo', outputDirectory: '/repo/.codebook/wiki' }) // => []
 */
export async function secondLookOf(manifest, { projectRoot, outputDirectory }) {
  const code = await deeplyExplainedCodeIn(manifest, projectRoot);
  if (!code) return [];
  const published = await publishedManifestIn(outputDirectory), citing = page => ({ ...page, citations: citationsOf(page) });
  const pages = writtenPagesOf(manifest.pages, published).map(citing), citations = manifest.pages.flatMap(citationsOf);
  const settled = settledFilesOf(published, pages, manifest.pages), files = await explainedFilesOf(manifest, { code: new Set(code), pages, settled, projectRoot });
  if (!files.length) return [];
  const { accepted, framed } = leftOutOf(manifest), asked = askedPlacesOf(files, await loadFigureReader(), settled.size ? MAX_ASKED_IN_UPDATE : MAX_ASKED);
  const open = asked.filter(place => ![...citations, ...accepted].some(citation => touches(citation, place)));
  if (!open.length) return [];
  return [
    `Publication waits for a second look at the source; nothing was written. The pages explain files that decide something at ${open.length} of ${asked.length} places looked at, and no page links these lines:`,
    ...askedLinesOf(open, pages),
    '- Go back to the source, not to your page, your plan or a list of matches: open each named function and read it whole.',
    '- Ask what somebody who works on exactly this code asks: what happens in which order, with every step between the first and the last; what decides, with all parts of the condition; what fails, when, and who learns of it.',
    '- Tell what the page leaves out in the section whose heading asks for it, or in a section of its own, and link the line beside the sentence that tells it. One more paragraph at the end of every page answers nobody, and a link without its sentence counts for nothing.',
    '- A place no reader of the Wiki needs goes into the manifest’s `leftOut` as { "path", "line", "reason" }, each with a reason of its own.',
    ...(framed ? [`- ${framed} entries of \`leftOut\` share one sentence with two others or more; they answer nothing.`] : []),
    'Then run --render-only and publish again. The places are chosen from the source alone, so your answers bring up no others in the same files.',
  ];
}
