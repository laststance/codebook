/**
 * Codebook's Explainer Patterns: figures a learner operates, written by a chat as plain records and drawn by Codebook alone.
 *
 * This module is the frame: it reads a page's records, checks each with its kind, puts the figures into their slots and says what a page needs for them. The kinds stand in the modules of their families (`explainer-families.mjs`), so a new kind changes nothing here.
 * Nothing of a record ever runs or becomes markup: the drawing accepts only listed elements and attributes (`explainer-kit.mjs`), every text is printed as text, and each script changes what is printed or builds it from closed lists.
 *
 * Called by `render-wiki.mjs` for each page of a Wiki that has an `explainers` field.
 */
import { EXPLAINER_FAMILIES, EXPLAINER_KINDS } from './explainer-families.mjs';
import { checkFields, createReport, element, elementCountOf, excerptOf, IDENTIFIER, isRecord, printed, TEXT_LIMITS, textOf } from './explainer-kit.mjs';
import { contentIdsOf, figureSlotsOf, isFigureIdTaken, slotAncestorsOf, withFilledSlots } from './render-wiki-diagrams.mjs';

/** The version of the `explainers` field this module knows: that of its newest family. A family that is added later raises it, so an older Codebook tells a record it cannot know from a mistake ({@link isFromNewerCodebook}). */
const EXPLAINER_VERSION = Math.max(...EXPLAINER_FAMILIES.map(({ since }) => since));
/** The attribute of the empty figure an agent writes where a figure belongs. */
const EXPLAINER_SLOT = 'data-codebook-explainer';
/** Bounds of one page: its records, the characters of all of them as JSON, and the elements Codebook draws for them. */
const PAGE_LIMITS = { records: 24, characters: 100_000, elements: 6_000 };
/** The characters, as JSON, that the records of a page may hold which only a newer Codebook knows: nobody can check them here, so the page keeps a few and not as much as its own figures. */
const NEWER_CHARACTERS = 16_000;
/** How many problems one refusal names; the rest are counted. */
const NAMED_PROBLEMS = 20;

// ---- Checks: no word repeats what Codebook hides ----

/** Lists the names of the fields of a form, those nested in it too. Called for {@link FIELD_NAMES}. @example namesIn({ fields: { code: { fields: { path: {} } } } }) // => ['code', 'path'] */
const namesIn = ({ fields = {}, named, byType = {} }) => [...Object.keys(fields), ...[...Object.values(fields), named, ...Object.values(byType)].filter(Boolean).flatMap(namesIn)];
/** Every name this version gives a field. An author cannot choose another word for one, so none is taken for a repeated secret ({@link textsIn}). */
const FIELD_NAMES = new Set([...EXPLAINER_KINDS.values()].flatMap(({ form }) => namesIn(form)));
/** The place of a field that holds the number of a line. */
const LINE_PLACE = /\.(?:line|endLine)$/;
/** Lists what stands directly in a value with its place and, in an object, its name; a text or a number holds nothing. Called by {@link textsIn}. @example partsOf({ value: { id: 'a' }, place: 'records[0]' }) // => [{ value: 'a', place: 'records[0].id', name: 'id' }] */
function partsOf({ value, place }) {
  if (Array.isArray(value)) return value.map((nested, index) => ({ value: nested, place: `${place}[${index}]` }));
  if (!isRecord(value)) return [];
  return Object.entries(value).map(([name, nested]) => ({ value: nested, place: `${place}.${excerptOf(name)}`, name }));
}
/**
 * Lists every text of a value with its place: texts, numbers and the names of fields, however deep they stand and whether this version knows them or not.
 * Called by {@link hiddenRepeatsIn}. A field whose own name repeats something hidden is not entered, so no place ever holds that name.
 * @param value - A record, or what else a page's field holds.
 * @param place - Where it stands.
 * @param isHidden - Whether a text repeats something hidden.
 * @returns The texts with their places.
 * @example textsIn({ id: 'a', rows: [{ line: 3 }] }, 'records[0]', () => false) // => [{ text: 'id', place: 'the name of a field in records[0]' }, …, { text: 'a', place: 'records[0].id' }]
 */
function textsIn(value, place, isHidden) {
  const texts = [], waiting = [{ value, place }];
  // A list that grows while it is read, so a deep record needs no deep call.
  for (const entry of waiting) {
    if (['string', 'number'].includes(typeof entry.value)) texts.push({ text: String(entry.value), place: entry.place });
    for (const part of partsOf(entry)) {
      const isKnownName = part.name === undefined || FIELD_NAMES.has(part.name);
      if (!isKnownName) texts.push({ text: part.name, place: `the name of a field in ${entry.place}` });
      if (isKnownName || !isHidden(part.name)) waiting.push(part);
    }
  }
  return texts;
}
/** The indexed file a word names: its path alone, or with a line behind it as a newer version may write it (`a.ts:12`, `a.ts#L12`). Called by {@link filesNamedIn} and {@link hiddenRepeatsIn}. @example fileNamedBy('a.ts:12', path => path === 'a.ts') // => 'a.ts' */
const fileNamedBy = (word, isIndexed) => [word, word.replace(/[:#]L?\d[\dL:,–-]*$/, ''), word.replace(/[.,:!?…]+$/, '')].find(isIndexed);
/** The indexed files a value names, in any field and anywhere in its texts: a newer version may name them otherwise than `path`. Called by {@link explainerPathsOf}. @example filesNamedIn({ from: { file: 'a.ts' } }, path => path === 'a.ts') // => ['a.ts'] */
const filesNamedIn = (value, isIndexed) => [...new Set(textsIn(value, '', () => false).flatMap(({ text }) => [text, ...text.split(/[\s"'`()<>,;]+/)]).map(word => fileNamedBy(word, isIndexed)).filter(path => path !== undefined))];
/**
 * Refuses every word of a value that repeats what Codebook hides in a file the page's figures name, before anything of it is drawn, kept or repeated by a sentence. The words of one figure can repeat a value of the next one's file.
 * Called by {@link renderWikiExplainers} for each record, whatever its version, and for what else the field holds. A refusal names the place and the source's line, never the value.
 * @param read - How to read a cited file: `sourceOf(path).hiddenLineOf(text)` answers the line whose hidden part a text repeats.
 * @param files - The files to check against ({@link explainerPathsOf}).
 * @returns The sentences.
 * @example hiddenRepeatsIn({ point: 'It is low-entropy.' }, 'records[0]', read, ['a.ts']) // => ['records[0].point repeats a text that Codebook hides on line 3 of a.ts, because it can be a secret. Say or cite something else.']
 */
function hiddenRepeatsIn(value, place, read, files) {
  const isIndexed = text => read.sourceOf(text) !== undefined;
  const holderOf = text => files.find(path => read.sourceOf(path).repeatsHidden(text));
  // The number of a line is no value of the source, as long as a named file has such a line.
  const isLine = ({ text, place: at }) => LINE_PLACE.test(at) && files.some(path => Number(text) <= read.sourceOf(path).raw.length);
  return textsIn(value, place, text => holderOf(text) !== undefined)
    // A file's own name is no value of it.
    .filter(entry => fileNamedBy(entry.text, isIndexed) === undefined && !isLine(entry) && holderOf(entry.text) !== undefined)
    .map(({ text, place: at }) => `${at} repeats a text that Codebook hides on line ${read.sourceOf(holderOf(text)).hiddenLineOf(text)} of ${holderOf(text)}, because it can be a secret. Say or cite something else.`);
}

/** The id of a printed figure. Its start is no id of the reader and of no diagram, so the two cannot meet; the length keeps one figure's ids from starting like another's. Called by {@link drawFigure} and {@link checkSlots}. @example figureIdOf('open') // => 'codebook-explainer-4-open' */
const figureIdOf = id => `codebook-explainer-${id.length}-${id}`;
/**
 * Draws a figure with its title, its answer and what a reader without the page script sees.
 * Called by {@link renderWikiExplainers} for each record.
 * @param body - What the kind draws.
 * @returns The figure.
 * @example drawFigure(record, 'decision-table', drawDecisionTable(record, read))
 */
function drawFigure({ id, title, point }, kind, body) {
  const figureId = figureIdOf(id);
  return element('figure', { class: 'codebook-explainer', id: figureId, 'data-explainer': kind, 'aria-labelledby': `${figureId}-title` },
    element('figcaption', {}, element('strong', { id: `${figureId}-title` }, title), point === undefined ? undefined : element('p', {}, point)), body);
}

// ---- A page's records ----

/** The kinds that show recorded values: a Wiki documents source and has no recording, so a page refuses them ({@link unknownKindOf}). The extension draws them in a saved replay; `explainerFamilies.test.ts` compares the list with `references/explainer-recorded.md`. */
const RECORDED_KINDS = new Set(['trace-table', 'carry', 'state-machine-replay', 'place-your-bets', 'scenario-switch', 'operation-state-chain', 'flow-dots']);
/** Says why a page draws no figure of a kind. Called by {@link readRecord}. @example unknownKindOf('quiz') // => '“quiz” is no kind this Codebook draws; it draws decision-table, code-step-tour, …' */
const unknownKindOf = kind => `${typeof kind === 'string' ? `“${excerptOf(kind)}”` : 'this'} is ${RECORDED_KINDS.has(kind) ? 'drawn from a recording and stands only in a saved replay; a Wiki page' : 'no kind this Codebook draws; it'} draws ${[...EXPLAINER_KINDS.keys()].join(', ')}.`;
/** A kind's name as a reader knows it. Called by {@link drawNotice}. @example kindNameOf('trace-table') // => 'Trace Table' */
const kindNameOf = kind => typeof kind === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(kind) ? kind.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ') : 'A new kind';
/** Whether a record that did not pass may come from a newer Codebook: its field has a newer version and it holds a kind or a field this version does not have. At this version's own number the same is a mistake, and the chat is told. Called by {@link readRecord}. @example isFromNewerCodebook(2, report) // => true */
const isFromNewerCodebook = (version, report) => version > EXPLAINER_VERSION && report.hasUnknown();
/**
 * Draws the place of a record this version cannot draw, so the page stays whole and says what is missing; the record stays in the manifest as it is.
 * Called by {@link readRecord}.
 * @example drawNotice({ id: 'x', kind: 'trace-table', title: 'Values' }) // draws "Trace Table: this figure needs a newer Codebook."
 */
function drawNotice({ id, kind, title, point }) {
  const isText = (value, most) => { const report = createReport(); textOf(most)(value, '', report); return !report.problems.length; };
  const words = { id, title: isText(title, TEXT_LIMITS.title) ? title : 'Figure', point: isText(point, TEXT_LIMITS.point) ? point : undefined };
  return drawFigure(words, 'unknown', [element('p', {}, `${kindNameOf(kind)}: this figure needs a newer Codebook.`)]);
}
/**
 * Checks what the fields of a record say together: once each has its form, or beside other mistakes for a kind that names all at once. The words such a kind puts together itself are compared with what Codebook hides, too.
 * Called by {@link readRecord} for a record of a known kind.
 * @param page - The version of the page's field, how to read a cited file, and the files the page's figures name.
 * @example checkMeaning(record, EXPLAINER_KINDS.get('live-figure'), { version: 1, read, files: [] }, report) // notes "kind: “live-figure” needs "version": 2 in explainers."
 */
function checkMeaning(record, kind, { version, read, files }, report) {
  const isReadable = kind.namesAllAtOnce || !report.problems.length, { since } = kind.family;
  if (version < since) report.add('kind', `“${record.kind}” needs "version": ${since} in explainers.`);
  if (isReadable) kind.check(record, read, report);
  if (kind.wordsOf && !report.problems.length) report.problems.push(...hiddenRepeatsIn(kind.wordsOf(record, read), 'what the figure shows', read, files));
}
/**
 * Checks one record and draws it.
 * Called by {@link renderWikiExplainers} for each record of a page.
 * @param record - The record as the chat wrote it.
 * @param page - The version its field carries (`version`), how to read a cited file and address a line (`read`), and the files the page's figures name (`files`).
 * @returns `figure` for a record that is drawn, with `isNotice` for one of which only a notice is, or `problems` that name each place to correct.
 * @example readRecord({ kind: 'quiz' }, { version: 1, read, files: [] }).problems[0] // => 'kind: “quiz” is no kind this Codebook draws; it draws decision-table, code-step-tour, …'
 */
function readRecord(record, page) {
  const report = createReport(), kind = EXPLAINER_KINDS.get(record.kind);
  if (kind) checkFields(record, kind.fields, '', report);
  else report.addUnknown('kind', unknownKindOf(record.kind));
  if (isFromNewerCodebook(page.version, report)) return { figure: drawNotice(record), isNotice: true, problems: [] };
  if (kind) checkMeaning(record, kind, page, report);
  if (report.problems.length) return { problems: report.problems };
  return { figure: drawFigure(record, record.kind, kind.draw(record, page.read)), problems: [] };
}
/** What is wrong with the place of one record: its slot, its id beside the other records', and its figure's id beside the article's. Called by {@link slotProblemsOf}. @example placeProblemsOf('open', { slotIds: [], ids: ['open'], contentIds: [] }) // => ['has no place in contentHtml; …'] */
function placeProblemsOf(id, { slotIds, ids, contentIds }) {
  const count = slotIds.filter(slot => slot === id).length;
  return [
    count === 0 && `has no place in contentHtml; write one empty <figure ${EXPLAINER_SLOT}="${id}"></figure> where it belongs.`,
    count > 1 && `stands ${count} times in contentHtml; a record has one place.`,
    ids.indexOf(id) !== ids.lastIndexOf(id) && 'is the id of two records of this page.',
    isFigureIdTaken(contentIds, figureIdOf(id)) && `needs the id ${figureIdOf(id)}, which an element of contentHtml carries.`,
  ].filter(Boolean);
}
/** The elements that take a press for themselves, so a figure inside one could not be operated or would lead the reader away. */
const PRESSED_ELEMENTS = new Set(['a', 'button', 'summary', 'label']);
/** Says which slots stand inside an element that takes a press ({@link PRESSED_ELEMENTS}). Called by {@link slotProblemsOf} for slots that are all empty figures of their own, so each start tag is the slot at the same place in the page. @example pressedSlotsOf('<a href="#x"><figure data-codebook-explainer="open"></figure></a>', ['open']) // => ['“open” stands inside <a>, …'] */
const pressedSlotsOf = (contentHtml, slotIds) => slotAncestorsOf(contentHtml, EXPLAINER_SLOT).flatMap((ancestors, index) => {
  const holder = ancestors.findLast(name => PRESSED_ELEMENTS.has(name));
  return holder === undefined ? [] : [`“${slotIds[index]}” stands inside <${holder}>, whose press would be taken for the figure’s; put its slot outside.`];
});
/** Checks that each record has one slot of its own and each slot its record, with the reading of slots diagrams have too. Called by {@link renderWikiExplainers}. @returns The sentences of what is wrong. @example slotProblemsOf('<figure data-codebook-explainer="open"></figure>', []) // => ['the slot “open” has no record in explainers.records.'] */
function slotProblemsOf(contentHtml, ids) {
  const { ids: slotIds, hasCommentedSlot, attributeCount } = figureSlotsOf(contentHtml, EXPLAINER_SLOT), contentIds = [...contentIdsOf(contentHtml)];
  const problems = [];
  if (hasCommentedSlot) problems.push('a slot stands inside an HTML comment, where no reader sees its figure.');
  if (attributeCount === slotIds.length) problems.push(...pressedSlotsOf(contentHtml, slotIds));
  else problems.push(`an element with ${EXPLAINER_SLOT} is no empty <figure ${EXPLAINER_SLOT}="ID"></figure>.`);
  for (const id of new Set(ids)) problems.push(...placeProblemsOf(id, { slotIds, ids, contentIds }).map(sentence => `“${id}” ${sentence}`));
  for (const slot of new Set(slotIds)) if (!ids.includes(slot)) problems.push(`the slot “${slot}” has no record in explainers.records.`);
  return problems;
}
/** Whether a value is a page's `explainers` field: a version from 1 on and a list of records. Called by {@link recordsOf}. @example hasFieldForm({ version: 1, records: [] }) // => true */
const hasFieldForm = field => isRecord(field) && Number.isSafeInteger(field.version) && field.version >= 1 && Array.isArray(field.records);
/** Reads the records of a page's `explainers` field after checking the field's own form and bounds; a page without the field has none. Called by {@link renderWikiExplainers}. @throws When the field is no `{ version, records }`, or holds more than {@link PAGE_LIMITS}. @returns The version, the records, and what else the field of a newer version holds. @example recordsOf({ version: 1, records: [] }) // => { version: 1, records: [], rest: {} } */
function recordsOf(explainers) {
  if (explainers === undefined) return { version: EXPLAINER_VERSION, records: [], rest: {} };
  if (!hasFieldForm(explainers)) throw new Error(`explainers must be { "version": ${EXPLAINER_VERSION}, "records": [ … ] }.`);
  const { version, records, ...rest } = explainers;
  if (version <= EXPLAINER_VERSION && Object.keys(rest).length) throw new Error('explainers holds only version and records.');
  if (records.length > PAGE_LIMITS.records) throw new Error(`a page holds at most ${PAGE_LIMITS.records} figures; this one has ${records.length}.`);
  if (JSON.stringify(records).length > PAGE_LIMITS.characters) throw new Error(`the records of a page hold at most ${PAGE_LIMITS.characters} characters; write shorter texts or split the page.`);
  if (!records.every(record => isRecord(record) && typeof record.id === 'string' && IDENTIFIER.test(record.id))) throw new Error('every record needs an id that starts with a letter and holds only letters, digits, “-” or “_”, at most 48.');
  return { version, records, rest };
}
/** Refuses a page's figures with every place to correct, or the first {@link NAMED_PROBLEMS}. Called by {@link renderWikiExplainers}. @throws When there is one. @example requireNone(['“open” title: is missing.']) // throws "1 place in the figures (explainers) must be corrected:\n- “open” title: is missing." */
function requireNone(problems) {
  if (!problems.length) return;
  const named = problems.slice(0, NAMED_PROBLEMS).map(sentence => `- ${sentence}`).join('\n');
  const more = problems.length > NAMED_PROBLEMS ? `\n- and ${problems.length - NAMED_PROBLEMS} more` : '';
  throw new Error(`${problems.length} ${problems.length === 1 ? 'place' : 'places'} in the figures (explainers) must be corrected:\n${named}${more}`);
}
/** Checks what the figures of a page need together: the elements of all of them, and the characters of what only a newer Codebook knows. Called by {@link renderWikiExplainers}. @returns The sentences of what is too much. @example pageProblemsOf(7_000, 0) // => ['the figures of this page need 7000 elements; at most 6000 fit. Move some to another page.'] */
const pageProblemsOf = (elements, newerCharacters) => [
  elements > PAGE_LIMITS.elements && `the figures of this page need ${elements} elements; at most ${PAGE_LIMITS.elements} fit. Move some to another page.`,
  newerCharacters > NEWER_CHARACTERS && `what only a newer Codebook knows of this page’s figures holds ${newerCharacters} characters; this version keeps at most ${NEWER_CHARACTERS}. Update Codebook before you update this Wiki.`,
].filter(Boolean);
/** Lists the files a drawn record cites: the `path` of every object, however deep, that names a line as well. Where an author chose the names of the fields, one may be “path” and cites nothing. Called by {@link countedOf}. @example citedPathsIn([{ path: 'a.ts', line: 3 }], { fields: { path: {}, line: {} } }) // => ['a.ts'] */
function citedPathsIn(value, form) {
  if (Array.isArray(value)) return value.flatMap(item => citedPathsIn(item, form));
  if (!isRecord(value)) return [];
  const { fields = {} } = form.byType?.[value.type] ?? form;
  const isCitation = fields.path && fields.line && value.line !== undefined;
  return [...(isCitation ? [value.path] : []), ...Object.entries(fields).flatMap(([name, nested]) => citedPathsIn(value[name], nested))];
}
/** The paths and the sentences of a drawn record: its cited files, which the check has verified, for the coverage rule, and the words that explain, never quoted code, for the depth rule. Called by {@link renderWikiExplainers}. @example countedOf(record) // => { citedPaths: ['src/a.ts'], sentences: ['Only ok may.', 'Yes.'], family: LINES } */
function countedOf(record) {
  const { family, form, explanationOf } = EXPLAINER_KINDS.get(record.kind);
  return { citedPaths: citedPathsIn(record, form), sentences: [record.point, ...explanationOf(record)].filter(text => text !== undefined), family };
}
/**
 * Draws the Explainer Patterns of a page into their slots.
 *
 * Every word is first checked against what Codebook hides of the files the page's figures name ({@link hiddenRepeatsIn}), whatever its version, before anything is drawn, kept or said about it. Then every record is checked and every cited line read, and one refusal names every place to correct. A record this version cannot know ({@link isFromNewerCodebook}) keeps its place with a notice and counts for nothing.
 * Called by `render-wiki.mjs` for each page, before its diagrams are drawn.
 *
 * @param page - The page's `contentHtml` with its slots, and its `explainers` field, if any.
 * @param read - How to read a cited file: `sourceOf(path)` answers a file as `readFigureSource` of the extension reads it (`raw`, `shown`, `repeatsHidden`, `hiddenLineOf`, `flow`), or undefined for a file outside the index; `hrefOf(path, line)` answers the address of a line; `paths` lists every indexed file.
 * @returns
 * - `contentHtml`: the content with its figures
 * - `families`: the families whose style and script the page needs, in the order of the list; none for a page without a figure
 * - `citedPaths`, `sentences`: what the drawn figures count for the coverage rule and the depth rule
 * @throws Naming each place that is wrong and, for a cited line, the right one.
 * @example
 * renderWikiExplainers({ contentHtml: '<p>Text</p>' }, read) // => { contentHtml: '<p>Text</p>', families: [], citedPaths: [], sentences: [] }
 */
export function renderWikiExplainers({ contentHtml, explainers }, read) {
  const { version, records, rest } = recordsOf(explainers);
  const named = filesNamedIn(explainers, path => read.sourceOf(path) !== undefined);
  requireNone([...records.flatMap((record, index) => hiddenRepeatsIn(record, `records[${index}]`, read, named)), ...hiddenRepeatsIn(rest, 'explainers', read, named)]);
  const problems = slotProblemsOf(contentHtml, records.map(({ id }) => id)), figures = new Map(), counted = [];
  let elements = 0, newerCharacters = Object.keys(rest).length ? JSON.stringify(rest).length : 0;
  for (const record of records) {
    const { figure, isNotice, problems: found } = readRecord(record, { version, read, files: named });
    problems.push(...found.map(sentence => `“${record.id}” ${sentence}`));
    if (!figure) continue;
    elements += elementCountOf(figure);
    figures.set(record.id, printed(figure));
    if (isNotice) newerCharacters += JSON.stringify(record).length;
    else counted.push(countedOf(record));
  }
  requireNone([...problems, ...pageProblemsOf(elements, newerCharacters)]);
  return {
    contentHtml: withFilledSlots(contentHtml, EXPLAINER_SLOT, figures), families: records.length ? EXPLAINER_FAMILIES.filter(family => family.isInEveryPage || counted.some(record => record.family === family)) : [],
    citedPaths: counted.flatMap(({ citedPaths }) => citedPaths), sentences: counted.flatMap(({ sentences }) => sentences),
  };
}
/** The files the kinds of some records read beyond those the records name, such as all below a folder ({@link EXPLAINER_KINDS}, `filesOf`). A record whose fields have not their form is passed over; its refusal comes later. Called by {@link explainerPathsOf}. @example furtherPathsOf([{ kind: 'decision-table' }], ['src/a.ts']) // => [] */
const furtherPathsOf = (records, paths) => records.filter(isRecord).flatMap(record => {
  const kind = EXPLAINER_KINDS.get(record.kind), report = createReport();
  if (!kind?.filesOf) return [];
  checkFields(record, kind.fields, '', report);
  return report.problems.length ? [] : kind.filesOf(record, paths);
});
/** The indexed files the figures of a page read: those they name, in any field and any version, so each is read before a word of them is checked, and those their kinds read by themselves. It tells nothing about a citation: only a drawn figure cites ({@link renderWikiExplainers}). Called by `render-wiki.mjs`. @example explainerPathsOf({ explainers: { version: 1, records: [{ code: { path: 'a.ts' } }] } }, ['a.ts', 'b.ts']) // => ['a.ts'] */
export function explainerPathsOf({ explainers }, paths) {
  const indexed = new Set(paths), records = Array.isArray(explainers?.records) ? explainers.records : [];
  return [...new Set([...filesNamedIn(explainers, path => indexed.has(path)), ...furtherPathsOf(records, paths)])];
}
