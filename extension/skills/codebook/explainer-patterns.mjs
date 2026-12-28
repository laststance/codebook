/**
 * Codebook's Explainer Patterns: figures a learner operates, written by a chat as plain records and drawn by Codebook alone.
 *
 * This module is the frame: it reads a page's records, checks each with its kind, puts the figures into their slots and says what a page needs for them. The kinds stand in the modules of their families (`explainer-families.mjs`), so a new kind changes nothing here.
 * Nothing a source of the page hides leaves it: the kinds read the sources behind one gate ({@link readBehindGate}), and what they draw and what a refusal says passes the same gate once more on its way out.
 * Nothing of a record ever runs or becomes markup: the drawing accepts only listed elements and attributes (`explainer-kit.mjs`), every text is printed as text, and each script changes what is printed or builds it from closed lists.
 *
 * Called by `render-wiki.mjs` for each page of a Wiki that has an `explainers` field.
 */
import { EXPLAINER_FAMILIES, EXPLAINER_KINDS } from './explainer-families.mjs';
import { behindGate, checkFields, createReport, element, elementCountOf, excerptOf, IDENTIFIER, isRecord, MASK, printed, TEXT_LIMITS, textOf, withOwnWordsDeclared } from './explainer-kit.mjs';
import { contentIdsOf, figureSlotsOf, isEnglish, isFigureIdTaken, slotAncestorsOf, withFilledSlots } from './render-wiki-diagrams.mjs';

/** The version of the `explainers` field this module knows. A family (`since`) or a field (`newerField` of `explainer-kit.mjs`) that is added later raises it, so an older Codebook tells a record it cannot know from a mistake ({@link isFromNewerCodebook}). */
export const EXPLAINER_VERSION = 4;
/** The attribute of the empty figure an agent writes where a figure belongs. */
export const EXPLAINER_SLOT = 'data-codebook-explainer';
/** Bounds of one page: the characters of all its records as JSON, and the elements Codebook draws for them. They protect the browser that opens the page and the size of its file; how many figures there are makes no difference to either, so nothing counts them. A page above them is refused with its number and the bound. */
const PAGE_LIMITS = { characters: 100_000, elements: 6_000 };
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
 * Refuses every word of a value that repeats what Codebook hides in a source of the page, before anything of it is drawn, kept or repeated by a sentence. The words of one figure can repeat a value of the next one's file, or of a file a figure only reads.
 * Called by {@link renderWikiExplainers} for each record, whatever its version, and for what else the field holds; and by {@link repeatsOf} for the words a kind puts together, and for pieces of a value that stand in the record beside each other. A refusal names the place and the source's line, never the value.
 * @param read - The sources behind their gate ({@link readBehindGate}).
 * @param isMeant - Which repeated values count; pieces are left to the kind, which names what it makes of them.
 * @returns The sentences.
 * @example hiddenRepeatsIn({ point: 'It is low-entropy.' }, 'records[0]', read) // => ['records[0].point repeats a text that Codebook hides on line 3 of a.ts, because it can be a secret. Say or cite something else.']
 */
function hiddenRepeatsIn(value, place, read, isMeant = ({ isInPieces }) => !isInPieces) {
  const holderOf = text => { const holder = read.holderOf(text); return holder && isMeant(holder) ? holder : undefined; };
  const isIndexed = text => read.paths.includes(text) || read.sourceOf(text) !== undefined;
  // The number of a line is no value of the source, as long as a named file has such a line.
  const isLine = ({ text, place: at }) => LINE_PLACE.test(at) && read.named.some(([, source]) => Number(text) <= source.raw.length);
  return textsIn(value, place, text => holderOf(text) !== undefined)
    // A file's own name is no value of it.
    .filter(entry => fileNamedBy(entry.text, isIndexed) === undefined && !isLine(entry) && holderOf(entry.text) !== undefined)
    .map(({ text, place: at }) => { const { line, name } = holderOf(text); return `${at} repeats a text that Codebook hides on line ${line} of ${name}, because it can be a secret. Say or cite something else.`; });
}
/** Every indexed file the figures of a page read: those they name, and those their kinds follow a name to. Called by {@link readBehindGate}. @returns The paths. @example pathsReadBy({ records: [{ code: { path: 'a.ts' } }] }, read) // => ['a.ts'] */
function pathsReadBy(explainers, read) {
  const known = new Set();
  let next = explainerPathsOf({ explainers }, read.paths);
  while (next.length) {
    for (const path of next) known.add(path);
    next = explainerPathsOf({ explainers }, read.paths, path => known.has(path) ? read.sourceOf(path) : undefined).filter(path => !known.has(path));
  }
  return [...known].filter(path => read.sourceOf(path) !== undefined);
}
/** Whether a hidden text is a part of the path of an indexed file: every page of a Wiki lists those. Called by {@link readBehindGate}. @example isPartOfPath('src/door', ['src/door.ts']) // => true */
const isPartOfPath = (text, paths) => paths.some(path => [path, path.replace(/\.[^/.]+$/, '')].some(name => `/${name}/`.includes(`/${text.replace(/^[./]+|\/+$/g, '')}/`)));
/** The gate of each page that is drawn, by what it reads with, and the field of figures it was made for. Read by {@link gatedOnPage}. */
const gates = new WeakMap();
/** Collects every source of a page and makes their one gate: the files its figures read, also those they reach by themselves, the earlier versions they show, and what else the page cites. Called by {@link readBehindGate} and {@link pageGuardOf}, so that figures, diagrams and links of a page hide the same. */
function gatedOnPage(explainers, read) {
  if (gates.get(read)?.explainers !== explainers || !gates.has(read)) {
    const own = pathsReadBy(explainers, read).map(path => [path, read.sourceOf(path)]), earlier = read.earlierSources ?? [], all = [...own, ...earlier, ...read.furtherSources ?? []];
    const [first, ...others] = all.map(([, source]) => source);
    gates.set(read, { explainers, own, earlier, all, gate: first?.gateWith(others) });
  }
  return gates.get(read);
}
/**
 * Tells what the parts of a page may show that no Explainer Pattern draws: the quotations and words of its diagrams, and the words its links were found by.
 * Called by `render-wiki.mjs` for a page with figures.
 * @param page - The page with its `explainers`.
 * @param read - How the page's figures read its sources ({@link renderWikiExplainers}), with `furtherSources`, what else the page cites.
 * @returns `hiddenLineOf(path, line, endLine)`: the first line of a range that may not be shown, undefined also for a file outside the index, which is refused where it is cited; `isHidden(text)`: whether a text repeats a hidden value.
 * @example pageGuardOf(page, read).hiddenLineOf('src/env.ts', 1, 3) // => 2
 */
export function pageGuardOf({ explainers }, read) {
  const { all, gate } = gatedOnPage(explainers, read), sources = new Map(all);
  return {
    hiddenLineOf: (path, line, endLine) => {
      const source = sources.get(path);
      if (source === undefined) return undefined;
      const { shown } = source.behind(gate), at = source.raw.findIndex((text, index) => index >= line - 1 && index < endLine && shown[index] !== text);
      return at === -1 ? undefined : at + 1;
    },
    isHidden: text => gate?.repeatIn(text, written => isPartOfPath(written, read.paths)) !== undefined,
  };
}
/**
 * Puts the sources of a page behind one gate (`createFigureGate` of the extension): the values every source and every earlier version hides are worked out once, for all of them, and no kind reads a source another way.
 *
 * Why here and not where a figure shows something: a value was hidden at each place by a comparison of its own, and stood open at the next place somebody added.
 * Called by {@link renderWikiExplainers}.
 * @param read - How to read an indexed file and an earlier version of one ({@link renderWikiExplainers}).
 * @returns
 * - `paths`, `hrefOf`, `sourceOf`, `earlierOf`: as before, each source as a page may show it; a file no figure asked for is not there
 * - `named`: the sources the page's figures name and the earlier versions they show, by name: no word may repeat even a common word they hide
 * - `versions`: what stands beside an earlier version in a figure: all earlier versions, and today's files of the records that compare
 * - `holderOf(text)`: the line and the name of the source whose hidden part an author's text repeats, and whether it holds it in pieces (`isInPieces`)
 * - `isHidden(text)`: whether a text, whoever wrote it, repeats a hidden value
 */
function readBehindGate(explainers, read) {
  const { own, earlier, all, gate } = gatedOnPage(explainers, read);
  const shown = new Map(all.map(([, source]) => [source, source.behind(gate)])), nameOf = new Map(all.map(([name, source]) => [source.guarded(), name]));
  const viewsOf = entries => entries.map(([name, source]) => [name, shown.get(source)]), byPath = new Map(viewsOf(own));
  const namedBy = value => { const paths = new Set(filesNamedIn(value, path => byPath.has(path))); return own.filter(([path]) => paths.has(path)); };
  const named = viewsOf([...namedBy(explainers), ...earlier]);
  // A page prints the same class, number and name many times.
  const judged = new Map(), repeatIn = text => {
    if (!judged.has(text)) judged.set(text, gate?.repeatIn(text, written => isPartOfPath(written, read.paths)));
    return judged.get(text);
  };
  return {
    // Nothing else of what was given goes on, so no kind can read a source past the gate.
    paths: read.paths, hrefOf: read.hrefOf, sourceOf: path => byPath.get(path), named, versions: viewsOf([...earlier, ...namedBy(recordListOf(explainers).filter(record => askedBy({ records: [record] }, 'earlierOf').length))]),
    earlierOf: (commit, path) => { const found = read.earlierOf(commit, path); return found.source ? { ...found, source: shown.get(found.source) } : found; },
    holderOf: text => {
      const holder = named.find(([, source]) => source.repeatsHidden(text));
      if (holder) return { name: holder[0], line: holder[1].hiddenLineOf(text), isInPieces: false };
      const found = repeatIn(text);
      return found && { name: nameOf.get(found.source), line: found.line, isInPieces: found.isInPieces };
    },
    isHidden: text => repeatIn(text) !== undefined,
  };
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
 * Draws the place of a record this version cannot draw, so the page stays whole and says what is missing; the record stays in the manifest as it is. Of a kind whose reader answers first it shows no `point`, which is the answer.
 * Called by {@link readRecord}.
 * @example drawNotice({ id: 'x', kind: 'trace-table', title: 'Values' }) // draws "Trace Table: this figure needs a newer Codebook."
 */
function drawNotice({ id, kind, title, point }) {
  // The answer of a kind that asks first never stands without its question.
  const isAnswer = EXPLAINER_KINDS.get(kind)?.isAnsweredFirst;
  const isText = (value, most) => { const report = createReport(); textOf(most)(value, '', report); return !report.problems.length; };
  const words = { id, title: isText(title, TEXT_LIMITS.title) ? title : 'Figure', point: !isAnswer && isText(point, TEXT_LIMITS.text) ? point : undefined };
  return drawFigure(words, 'unknown', [element('p', {}, `${kindNameOf(kind)}: this figure needs a newer Codebook.`)]);
}
/** Lists where a figure would repeat what Codebook hides: in the words its kind puts together, or else in the record's own. Called by {@link checkMeaning}. @example repeatsOf(record, EXPLAINER_KINDS.get('quiz'), read) // => ['question repeats a text that Codebook hides on line 3 of a.ts, …'] */
function repeatsOf(record, kind, read) {
  const inShownWords = kind.wordsOf ? hiddenRepeatsIn(kind.wordsOf(record, read), 'what the figure shows', read) : [];
  if (inShownWords.length) return inShownWords;
  return hiddenRepeatsIn(record, '', read, () => true).map(sentence => sentence.replace(/^\./, ''));
}
/**
 * Checks what the fields of a record say together: once each has its form, or beside other mistakes for a kind that names all at once. A record without a mistake is then compared with what Codebook hides ({@link repeatsOf}).
 * Called by {@link readRecord} for a record of a known kind.
 * @param page - The version of the page's field, and the sources behind their gate.
 * @example checkMeaning(record, EXPLAINER_KINDS.get('live-figure'), { version: 1, read }, report) // notes "kind: “live-figure” needs "version": 2 in explainers."
 */
function checkMeaning(record, kind, { version, read }, report) {
  const isReadable = kind.namesAllAtOnce || !report.problems.length, { since } = kind.family;
  if (version < since) report.add('kind', `“${record.kind}” needs "version": ${since} in explainers.`);
  for (const { place, version: needed } of report.newer) if (version < needed) report.add(place, `needs "version": ${needed} in explainers.`);
  if (isReadable) kind.check(record, read, report);
  if (!report.problems.length) report.problems.push(...repeatsOf(record, kind, read));
}
/**
 * Checks one record and draws it.
 * Called by {@link renderWikiExplainers} for each record of a page.
 * @param record - The record as the chat wrote it.
 * @param page - The version its field carries (`version`), and the sources behind their gate (`read`).
 * @returns `figure` for a record that is drawn, with `isNotice` for one of which only a notice is, or `problems` that name each place to correct.
 * @example readRecord({ kind: 'quiz' }, { version: 1, read }).problems[0] // => 'kind: “quiz” is no kind this Codebook draws; it draws decision-table, code-step-tour, …'
 */
function readRecord(record, page) {
  const report = createReport(), kind = EXPLAINER_KINDS.get(record.kind);
  if (kind) checkFields(record, kind.fields, '', report);
  else report.addUnknown('kind', unknownKindOf(record.kind));
  if (isFromNewerCodebook(page.version, report)) return { figure: drawNotice(record), isNotice: true, problems: [] };
  if (kind) checkMeaning(record, kind, page, report);
  if (report.problems.length) return { problems: report.problems };
  // Where the reader answers first, the answer does not stand above the question.
  const caption = kind.isAnsweredFirst ? { ...record, point: undefined } : record;
  return { figure: drawFigure(caption, record.kind, kind.draw(record, page.read)), problems: [] };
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
  const { length } = JSON.stringify(records);
  if (length > PAGE_LIMITS.characters) throw new Error(`the records of this page hold ${length} characters; at most ${PAGE_LIMITS.characters} fit. Move a figure to another page, or write shorter texts.`);
  if (!records.every(record => isRecord(record) && typeof record.id === 'string' && IDENTIFIER.test(record.id))) throw new Error('every record needs an id that starts with a letter and holds only letters, digits, “-” or “_”, at most 48.');
  return { version, records, rest };
}
/** A sentence of a refusal without what repeats a hidden value: its quotes are hidden first, and where that is not enough only its place is left. Called by {@link requireNone}. @example shownSentence('rows: is “low-entropy”.', text => text.includes('low-entropy')) // => 'rows: is “[masked]”.' */
function shownSentence(sentence, isHidden) {
  const shown = isHidden(sentence) ? sentence.replace(/“[^”]*”/g, quote => isHidden(quote) ? `“${MASK}”` : quote) : sentence;
  if (!isHidden(shown)) return shown;
  const [place] = shown.split(':');
  return `${isHidden(place) ? 'a place' : place}: is wrong, and Codebook cannot say why without a text that it hides, because it can be a secret. Say or cite something else.`;
}
/** Refuses a page's figures with every place to correct, or the first {@link NAMED_PROBLEMS}; no sentence repeats a hidden value. Called by {@link renderWikiExplainers}. @throws When there is one. @example requireNone(['“open” title: is missing.'], () => false) // throws "1 place in the figures (explainers) must be corrected:\n- “open” title: is missing." */
function requireNone(problems, isHidden) {
  if (!problems.length) return;
  const named = problems.slice(0, NAMED_PROBLEMS).map(sentence => `- ${shownSentence(sentence, isHidden)}`).join('\n');
  const more = problems.length > NAMED_PROBLEMS ? `\n- and ${problems.length - NAMED_PROBLEMS} more` : '';
  throw new Error(`${problems.length} ${problems.length === 1 ? 'place' : 'places'} in the figures (explainers) must be corrected:\n${named}${more}`);
}
/** Checks what the figures of a page need together: the elements of all of them, and the characters of what only a newer Codebook knows. Called by {@link renderWikiExplainers}. @returns The sentences of what is too much. @example pageProblemsOf(7_000, 0) // => ['the figures of this page need 7000 elements; at most 6000 fit. Move a figure to another page, or show less in the largest one.'] */
const pageProblemsOf = (elements, newerCharacters) => [
  elements > PAGE_LIMITS.elements && `the figures of this page need ${elements} elements; at most ${PAGE_LIMITS.elements} fit. Move a figure to another page, or show less in the largest one.`,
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
/** The cited files of a drawn record, which the check has verified, and its family. Called by {@link renderWikiExplainers}. @example countedOf(record) // => { citedPaths: ['src/a.ts'], family: LINES } */
function countedOf(record) {
  const { family, form } = EXPLAINER_KINDS.get(record.kind);
  return { citedPaths: citedPathsIn(record, form), family };
}
/** Makes the question whether a drawn text holds words of its record: it is a piece of one of the record's texts, as a wrapped name is, or it has one of them inside. Called by {@link renderWikiExplainers} for a page in another language than English. @example authoredBy({ title: '満潮の見張り' })('満潮') // => true */
function authoredBy(record) {
  // A name inside the record is drawn nowhere, so it says nothing about a drawn word.
  const texts = textsIn(record, '', () => false).filter(({ place }) => !/(?:^|\.)id$/.test(place)).map(({ text }) => text);
  return drawn => { const words = drawn.trim(); return texts.some(text => text.includes(words) || text.length > 2 && words.includes(text)); };
}
/**
 * Draws the Explainer Patterns of a page into their slots.
 *
 * The sources are first put behind one gate ({@link readBehindGate}). Every word is then checked against what they hide ({@link hiddenRepeatsIn}), whatever its version, before anything is drawn, kept or said about it. Then every record is checked and every cited line read, and one refusal names every place to correct. A record this version cannot know ({@link isFromNewerCodebook}) keeps its place with a notice and counts for nothing.
 * Called by `render-wiki.mjs` for each page, before its diagrams are drawn.
 *
 * @param page - The page's `contentHtml` with its slots, its `explainers` field, if any, and the `language` its author writes in, if the Wiki names one.
 * @param sources - How to read a cited file: `sourceOf(path)` answers a file as `readFigureSource` of the extension reads it, or undefined for a file outside the index; `hrefOf(path, line)` answers the address of a line; `paths` lists every indexed file; `earlierOf(commit, path)` and `earlierSources` answer what {@link explainerEarlierOf} asked for.
 * @returns
 * - `contentHtml`: the content with its figures
 * - `families`: the families whose style and script the page needs, in the order of the list; none for a page without a figure
 * - `citedPaths`: the files the drawn figures cite
 * @throws Naming each place that is wrong and, for a cited line, the right one.
 * @example
 * renderWikiExplainers({ contentHtml: '<p>Text</p>' }, read) // => { contentHtml: '<p>Text</p>', families: [], citedPaths: [] }
 */
export function renderWikiExplainers({ contentHtml, explainers, language }, sources) {
  const { version, records, rest } = recordsOf(explainers), read = readBehindGate(explainers, sources);
  requireNone([...records.flatMap((record, index) => hiddenRepeatsIn(record, `records[${index}]`, read)), ...hiddenRepeatsIn(rest, 'explainers', read)], read.isHidden);
  const problems = slotProblemsOf(contentHtml, records.map(({ id }) => id)), figures = new Map(), counted = [];
  let elements = 0, newerCharacters = Object.keys(rest).length ? JSON.stringify(rest).length : 0;
  for (const record of records) {
    const { figure, isNotice, problems: found } = readRecord(record, { version, read });
    problems.push(...found.map(sentence => `“${record.id}” ${sentence}`));
    if (!figure) continue;
    elements += elementCountOf(figure);
    const shown = behindGate(figure, read.isHidden);
    figures.set(record.id, printed(isEnglish(language) ? shown : withOwnWordsDeclared(shown, authoredBy(record))));
    if (isNotice) newerCharacters += JSON.stringify(record).length;
    else counted.push(countedOf(record));
  }
  requireNone([...problems, ...pageProblemsOf(elements, newerCharacters)], read.isHidden);
  return {
    contentHtml: withFilledSlots(contentHtml, EXPLAINER_SLOT, figures), families: records.length ? EXPLAINER_FAMILIES.filter(family => family.isInEveryPage || counted.some(record => record.family === family)) : [],
    citedPaths: counted.flatMap(({ citedPaths }) => citedPaths),
  };
}
/** The records of a page's field, whatever else it holds. Called by {@link explainerPathsOf} and {@link askedBy}. @example recordListOf({ records: 7 }) // => [] */
const recordListOf = explainers => Array.isArray(explainers?.records) ? explainers.records : [];
/** What the kinds of a page's records ask for through one of their functions ({@link EXPLAINER_KINDS}): `filesOf` or `earlierOf`. A record whose fields have not their form is passed over; its refusal comes later. Called by {@link explainerPathsOf} and {@link explainerEarlierOf}. @example askedBy({ records: [{ kind: 'decision-table' }] }, 'filesOf', ['src/a.ts']) // => [] */
const askedBy = (explainers, name, ...given) => recordListOf(explainers).filter(isRecord).flatMap(record => {
  const kind = EXPLAINER_KINDS.get(record.kind), report = createReport();
  if (!kind?.[name]) return [];
  checkFields(record, kind.fields, '', report);
  return report.problems.length ? [] : kind[name](record, ...given);
});
/**
 * The indexed files the figures of a page read: those they name, in any field and any version, so each is read before a word of them is checked, and those their kinds read by themselves. It tells nothing about a citation: only a drawn figure cites ({@link renderWikiExplainers}).
 * Called by `render-wiki.mjs`, again after each reading, until it answers no new file: a figure can follow a name from one file to the next.
 * @param page - The page with its `explainers` field.
 * @param paths - Every indexed file.
 * @param sourceOf - Answers a file that is read already; none is at first.
 * @returns The paths, each once.
 * @example explainerPathsOf({ explainers: { version: 1, records: [{ code: { path: 'a.ts' } }] } }, ['a.ts', 'b.ts']) // => ['a.ts']
 */
export function explainerPathsOf({ explainers }, paths, sourceOf = () => undefined) {
  const indexed = new Set(paths);
  return [...new Set([...filesNamedIn(explainers, path => indexed.has(path)), ...askedBy(explainers, 'filesOf', paths, sourceOf)])];
}
/** The earlier versions of files a page's figures show. Called by `render-wiki.mjs`, which reads them from Git before the figures are checked. @returns Each with `commit` and `path`; one may stand twice. @example explainerEarlierOf({ explainers }) // => [{ commit: '3f2a91c', path: 'src/a.ts' }] for a toggle */
export const explainerEarlierOf = ({ explainers }) => askedBy(explainers, 'earlierOf');
