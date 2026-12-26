/**
 * The second look at the source that the publisher asks of a chat before a Wiki is out.
 *
 * Why: a chat plans thirty pages from first lines and matches of a pattern and never opens the middle of a function, so its pages hold the result and leave out a step, a part of a condition, or who learns of a failure. A floor for length only made it add one paragraph to every page.
 * How: the publisher reads the files the pages explain and names places where they decide and no page tells of the line beside a link to it. Each is a question. A page answers it where its section belongs, or the manifest says why no reader needs it; the publisher judges neither.
 * Called by `publishWiki` for a publish from the command line, before the check of the chapter tree.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { articleTextOf, automationFilesIn, BLOCK_END, deeplyExplainedCodeIn, groupedBy, inlineSourceLinksOf, isTestPath, loadFigureReader, publishedManifestIn, sentenceFormOf, textWeightOf, writtenBy } from './render-wiki.mjs';

/** How many places a Wiki and an update of a part of it are asked about, and how many of one file: twice the root of what it holds, so a long file is asked more, and never everything. */
const MAX_ASKED = 120, MAX_ASKED_IN_UPDATE = 40, askedOf = count => 2 * Math.ceil(Math.sqrt(count));
/** How many choices in an expression one file is asked about: most only word a label. */
const MAX_EITHER = 2;
/** The least text, in weighted characters, a paragraph holds beside each of its source links. A row of links behind a paragraph tells nothing of their lines. Read by {@link articleCitationsOf}. */
const MIN_TEXT_PER_LINK = 40;
/** What parts a paragraph or the row of a table, whose words tell of all links in it. Read by {@link articleCitationsOf}. */
const PART_END = /<\/t[dh]\s*>|<br\b[^>]*>/gi;
/** The longest reason for a place left out, the longest piece of a line that is shown, from how many uses on one reason is a frame, and how many lines a sentence of the refusal names. */
const MAX_REASON = 200, MAX_SHOWN = 110, FRAME_MIN_USES = 3, MAX_NAMED = 10;
/** Which places are asked first: a failure that is caught and a condition with several parts, then the other conditions and choices, then a choice in an expression. */
const RANK = { failure: 0, condition: 1, choice: 1, either: 2 };
/** The keys of a workflow that say what starts a run and when a part of it is skipped, for every host of `AUTOMATION_PLACES`. Read by {@link automationDecisionsOf}. */
const AUTOMATION_KEY = /^(\s*)(?:- )?(on|if|needs|paths|paths-ignore|branches|branches-ignore|tags|schedule|only|except|rules|when)\s*:/;

/** The lines an article cites, by its links to the source. Called by {@link citationsOf}. @returns `{ path, line, endLine, isTold }` for each; `isTold` says whether enough words stand beside it, in its sentence, its paragraph or its row of a table. @example articleCitationsOf('<p>The fourth try throws, and the caller sees the last error. <a href="vscode://laststance.codebook/source?path=a.ts&line=3">a.ts:3</a></p>') // => [{ path: 'a.ts', line: 3, endLine: 3, isTold: true }] */
const articleCitationsOf = contentHtml => contentHtml.replace(/<!--[\s\S]*?-->/g, ' ').replace(PART_END, ' ').split(BLOCK_END).flatMap(block => {
  const links = inlineSourceLinksOf(block).filter(({ path, line }) => path && /^[1-9]\d*$/.test(line ?? ''));
  const words = textWeightOf(articleTextOf(block.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, ' ')));
  return links.map(({ path, line }) => ({ path, line: Number(line), endLine: Number(line), isTold: words >= links.length * MIN_TEXT_PER_LINK }));
});
/** The line a record cites itself: in its own file, or in that of the code shown around it. Called by {@link recordCitationsOf}. @example ownCitationOf({ line: 4 }, 'a.ts') // => [{ path: 'a.ts', line: 4, endLine: 4, isTold: true }] */
const ownCitationOf = ({ line, endLine = line }, path) => typeof path === 'string' && Number.isSafeInteger(line) ? [{ path, line, endLine, isTold: true }] : [];
/** The lines the records of a page's figures and diagrams cite, at any depth, each with the record's own words. The code a figure shows around its lines cites nothing. Called by {@link citationsOf}. @example recordCitationsOf({ code: { path: 'a.ts', line: 1, endLine: 9 }, callouts: [{ line: 4 }] }) // => [{ path: 'a.ts', line: 4, endLine: 4, isTold: true }] */
function recordCitationsOf(value, around) {
  if (value === null || typeof value !== 'object') return [];
  const path = value.path ?? value.code?.path ?? around;
  return [...ownCitationOf(value, path), ...Object.entries(value).flatMap(([key, child]) => key === 'code' ? [] : recordCitationsOf(child, path))];
}
/** Every line a page cites. Called by {@link secondLookOf}. */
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
const withoutAlike = places => [...groupedBy(places, ({ text }) => text).values()].flatMap(([first, ...alike]) => alike.length + 1 < FRAME_MIN_USES ? [first, ...alike].map(place => ({ ...place, alike: [] })) : [{ ...first, alike }]);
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

/** Whether a value can be the reason of a place left out. Called by {@link leftOutOf}. @example isReason('Nobody asks for it.') // => true */
const isReason = value => typeof value === 'string' && value.trim() !== '' && value.length <= MAX_REASON;
/** Why an entry of `leftOut` answers nothing, for one and for several, and what the chat does about it. Read by {@link leftOutOf} and {@link faultLinesOf}. */
const REASON_FAULTS = {
  noLine: ['it names no line of a file', 'they name no line of a file', 'Write "path" and the number of one line as "line".'],
  reason: [`its reason has more than ${MAX_REASON} characters or is empty`, `their reasons have more than ${MAX_REASON} characters or are empty`, 'Say it in one short sentence.'],
  frame: ['it shares one sentence with two others or more', 'they share one sentence with two others or more', 'Give each line a reason of its own.'],
  earlier: ['the published Wiki had it for an earlier version of its file', 'the published Wiki had them for an earlier version of their files', 'Read the line as it is now, then tell of it or give it a reason in new words.'],
};
/**
 * The entries of the manifest's `leftOut`, each with what keeps it from counting, if anything: a file, a line and a reason of its own. One sentence for three places or more is a frame. A reason the published Wiki had says nothing of a file that changed since, whose lines hold other code.
 * Called by {@link secondLookOf}.
 * @param written - What the candidate writes itself (`writtenBy` of `render-wiki.mjs`).
 * @returns The entries with `line` as a number and `fault`, a key of {@link REASON_FAULTS}; an entry that is no object is left out.
 */
function leftOutOf({ leftOut, includedSources }, written) {
  const entries = (Array.isArray(leftOut) ? leftOut : []).filter(entry => entry !== null && typeof entry === 'object'), formOf = ({ reason }) => sentenceFormOf(String(reason));
  const uses = groupedBy(entries, formOf), unchanged = new Set(includedSources.filter(written.isUnchanged).map(({ path }) => path));
  const keyOf = ({ path, line, reason }) => JSON.stringify([path, Number(line), reason]), before = new Set(written.reasonsBefore.filter(entry => entry?.reason).map(keyOf));
  const faultOf = entry => {
    if (typeof entry.path !== 'string' || !/^[1-9]\d*$/.test(String(entry.line))) return 'noLine';
    if (!isReason(entry.reason)) return 'reason';
    if (uses.get(formOf(entry)).length >= FRAME_MIN_USES) return 'frame';
    return before.has(keyOf(entry)) && !unchanged.has(entry.path) ? 'earlier' : undefined;
  };
  return entries.map(entry => ({ path: entry.path, line: Number(entry.line), place: `${entry.path}:${entry.line}`, fault: faultOf(entry) }));
}
/** The first places of a list as a sentence of the refusal names them. Called by {@link faultLinesOf} and {@link untoldLineOf}. @example namedPlaces(['a.ts:2', 'a.ts:5']) // => 'a.ts:2, a.ts:5' */
const namedPlaces = places => places.slice(0, MAX_NAMED).join(', ') + (places.length > MAX_NAMED ? ` and ${places.length - MAX_NAMED} more` : '');
/** One line of the refusal for each {@link REASON_FAULTS} that keeps an open place unanswered. Called by {@link secondLookOf}. @param entries - What {@link leftOutOf} answers. */
function faultLinesOf(entries, open) {
  const missed = entries.filter(entry => entry.fault === 'noLine' || (entry.fault && open.some(place => touches(entry, place))));
  return [...groupedBy(missed, ({ fault }) => fault)].map(([fault, own]) => {
    const [one, several, advice] = REASON_FAULTS[fault], subject = own.length === 1 ? `1 entry of \`leftOut\` answers nothing, because ${one}` : `${own.length} entries of \`leftOut\` answer nothing, because ${several}`;
    return `- ${subject}: ${namedPlaces(own.map(({ place }) => place))}. ${advice}`;
  });
}
/** The line of the refusal about open places a page links without words. Called by {@link secondLookOf}. @returns It, or none. */
function untoldLineOf(citations, open) {
  const untold = open.filter(place => citations.some(citation => touches(citation, place))).map(({ path, line }) => `${path}:${line}`);
  return untold.length ? [`- These lines are linked, but with fewer than ${MIN_TEXT_PER_LINK} characters of text for each link beside them: ${namedPlaces(untold)}. Put each link into the sentence, the table row or the list item that tells of its line.`] : [];
}
/** Whether a citation or an entry of `leftOut` names a line of a place, or of one it stands for. Called by {@link secondLookOf}. @example touches({ path: 'a.ts', line: 5 }, { path: 'a.ts', line: 4, endLine: 6, alike: [] }) // => true */
const touches = ({ path, line, endLine = line }, place) => path === place.path && [place, ...place.alike].some(one => line <= one.endLine && endLine >= one.line);

/** The page that says most about a file, the first one of several. Called by {@link askedLinesOf}. */
const pageAbout = (path, pages) => pages.map(page => ({ page, uses: page.citations.filter(citation => citation.path === path).length })).reduce((most, own) => (own.uses > most.uses ? own : most)).page;
/** The open places as the refusal lists them: below their page, each file's function with its lines. Called by {@link secondLookOf}. */
function askedLinesOf(open, pages) {
  const byPage = groupedBy(open, place => pageAbout(place.path, pages));
  const shown = ({ line, text, alike }) => `${line} ${text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…` : text}${alike.length ? ` (and ${alike.length} alike)` : ''}`;
  return pages.filter(page => byPage.has(page)).flatMap(page => [
    `  ${page.title} (${page.path})`,
    ...[...groupedBy(byPage.get(page), ({ path, name }) => `${path}${name ? `, ${name}` : ''}`)]
      .map(([place, own]) => `    ${place}: ${own.sort((first, second) => first.line - second.line).map(shown).join(' · ')}`),
  ]);
}

/** The code and workflow files that the written pages cite by a line, with their lines; a test decides nothing a reader asks about. Called by {@link secondLookOf}. @param isSettled - Whether a source is not asked about, because an update finds it as the published Wiki has it. */
async function explainedFilesOf(manifest, { code, pages, isSettled, projectRoot }) {
  const cited = new Set(pages.flatMap(page => page.citations.map(({ path }) => path))), automation = new Set(await automationFilesIn(projectRoot));
  const files = [];
  for (const source of manifest.includedSources) {
    const { path, sha256 } = source, isAutomation = automation.has(path);
    const isExplained = cited.has(path) && (isAutomation || code.has(path));
    if (!isExplained || isTestPath(path) || isSettled(source)) continue;
    const bytes = await readFile(join(projectRoot, path));
    // The renderer has refused a changed source; one that changes while the publisher runs is asked about next time.
    if (createHash('sha256').update(bytes).digest('hex') === sha256) files.push({ path, isAutomation, lines: bytes.toString('utf8').replace(/\r\n/g, '\n').split('\n') });
  }
  return files;
}

/**
 * The second look at the source, as the lines of a refusal.
 * An update is asked only about files that changed since the published Wiki, so it stays about them (`writtenBy` of `render-wiki.mjs` says what an update is). A repository the depth rules exempt is not asked.
 * Called by `publishWiki` once the pages have rendered.
 * @param manifest - The candidate's manifest, rendered without a refusal.
 * @param places.projectRoot - The repository root.
 * @param places.outputDirectory - The folder of the published Wiki, if one stands there.
 * @returns The lines; none once every place is told beside a link or left out.
 * @example await secondLookOf(manifest, { projectRoot: '/repo', outputDirectory: '/repo/.codebook/wiki' }) // => []
 */
export async function secondLookOf(manifest, { projectRoot, outputDirectory }) {
  const code = await deeplyExplainedCodeIn(manifest, projectRoot);
  if (!code) return [];
  const written = writtenBy(manifest, await publishedManifestIn(outputDirectory)), isSettled = source => written.isUpdate && written.isUnchanged(source);
  const pages = written.pages.map(page => ({ ...page, citations: citationsOf(page) })), citations = manifest.pages.flatMap(citationsOf);
  const files = await explainedFilesOf(manifest, { code: new Set(code), pages, isSettled, projectRoot });
  if (!files.length) return [];
  const leftOut = leftOutOf(manifest, written), answers = [...citations.filter(({ isTold }) => isTold), ...leftOut.filter(({ fault }) => !fault)];
  const asked = askedPlacesOf(files, await loadFigureReader(), written.isUpdate ? MAX_ASKED_IN_UPDATE : MAX_ASKED), open = asked.filter(place => !answers.some(answer => touches(answer, place)));
  if (!open.length) return [];
  return [
    `Publication waits for a second look at the source; nothing was written. The pages explain files that decide something at ${open.length} of ${asked.length} places looked at, and no page tells of these lines beside a link to them:`,
    ...askedLinesOf(open, pages),
    '- Go back to the source, not to your page, your plan or a list of matches: open each named function and read it whole.',
    '- Ask what somebody who works on exactly this code asks: what happens in which order, with every step between the first and the last; what decides, with all parts of the condition; what fails, when, and who learns of it.',
    '- Tell what the page leaves out in the section whose heading asks for it, or in a section of its own, and link the line beside the sentence that tells it. One more paragraph at the end of every page answers nobody, and a link without its sentence counts for nothing.',
    `- A place no reader of the Wiki needs goes into the manifest’s \`leftOut\` as { "path", "line", "reason" }, each with a reason of its own of at most ${MAX_REASON} characters.`,
    ...untoldLineOf(citations, open), ...faultLinesOf(leftOut, open),
    'Then run --render-only and publish again. The places are chosen from the source alone, so your answers bring up no others in the same files.',
  ];
}
