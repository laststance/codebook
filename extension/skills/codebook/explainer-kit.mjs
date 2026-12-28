/**
 * What every family of Explainer Patterns is made of: the checks of a record's fields and of its citations, the drawing from closed lists of elements and attributes, and the parts of a page script that more than one family needs.
 *
 * It knows no family and no page: a family's module (`explainer-lines.mjs`, `explainer-models.mjs`, …) imports from here, `explainer-families.mjs` lists the families, and `explainer-patterns.mjs` reads a page's records with that list. A new family changes nothing here, unless it needs a check or a part of a drawing that others need as well.
 */
import { cutNoteOf, escapeHtml, MOST_LINE_CHARACTERS, withoutHalfCharacters } from './render-wiki-diagrams.mjs';

/**
 * Bounds of a record's texts, in characters.
 * - `text`: every running text, a reason, a remark, a result. It wraps wherever it stands, so nothing needs it short; the bound only keeps a file that slipped into a field from filling the page. The refusal says how long the text is. 2,000 characters are about 300 words, more than anybody reads beside a line, so no condition and no exception has to be cut away.
 * - `title`: the heading of a figure or of a part. It wraps; longer than two lines it is no heading any more.
 * - `name`: a name of the source, or the head of a row or a column. It wraps, and the names of a source are taken whole, however long a language makes them.
 * - `part` and `step`: words inside a drawing, in a column of a few characters or above an arrow. Longer ones would run over their neighbours.
 * - `path` and `piece`: a file's path, and the piece of a line that finds the line again.
 */
export const TEXT_LIMITS = { text: 2_000, title: 200, name: 200, part: 24, step: 40, path: 1_000, piece: 200 };
/** The fewest characters of a line a citation repeats, so that it can be found. */
export const PIECE_MIN = 3;
/**
 * Bounds of shown code: the most lines a figure shows as one piece (`shown`) and lights at once (`lit`), the lines shown around lit ones, and the characters shown of one line.
 * They keep the code beside the words that explain it: `lit` is about what a window shows without scrolling, `shown` five times as much, which a reader still finds their way in. A larger piece is refused with the last line that fits. Figures that leave lines out by themselves have no such bound; the elements of a page end them.
 */
export const CODE_LIMITS = { shown: 200, lit: 40, around: 2, line: MOST_LINE_CHARACTERS };
/** The most parts that stand side by side in a drawing, each with its name above a lane of its own. In the width of an article eight lanes keep about four letters' width each, enough for a name that wraps; with more, names and arrows run into each other. */
export const MOST_LANES = 8;
/** Stands for the largest number of a list that needs none of its own: the characters and the elements a page may hold (`explainer-patterns.mjs`) end it. */
export const ANY_NUMBER = Infinity;
export const IDENTIFIER = /^[A-Za-z][\w-]{0,47}$/;
const CONTROL_CHARACTER = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
/** A character a reader sees: neither white space nor an invisible format character. */
const VISIBLE_CHARACTER = /[^\s\p{Cf}]/u;

// ---- Checks: every field of a record is the text, number or list its kind names ----

/**
 * Collects what is wrong with the records of a page, each with its place, so a chat corrects all of it at once.
 * Called by `explainer-patterns.mjs` for each record.
 * @returns
 * - `problems`: the sentences so far
 * - `add`: notes a problem at a place
 * - `addUnknown`: notes a field or kind this version does not have
 * - `hasUnknown`: whether one was noted
 * - `addNewer`, `newer`: notes, and lists, the places that need a later version of the page's field ({@link newerField})
 * @example const report = createReport(); report.add('title', 'is missing.'); report.problems // => ['title: is missing.']
 */
export function createReport() {
  const problems = [], newer = [];
  let unknown = 0;
  const add = (place, sentence) => { problems.push(`${place}: ${sentence}`); };
  return { problems, add, addUnknown: (place, sentence) => { unknown += 1; add(place, sentence); }, hasUnknown: () => unknown > 0, newer, addNewer: (place, version) => { newer.push({ place, version }); } };
}

/** Whether a value of the manifest is an object with fields. Called wherever a value of a record is read. @example isRecord([]) // => false */
export const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value);
/** Checks a plain text of at most `most` characters. An object, a number or markup-building value is refused here, before anything draws it. Used for the fields of a kind. @example textOf(200)({}, 'title', report) // notes "title: must be a text of 1 to 200 characters." */
export const textOf = most => (value, place, report) => {
  if (typeof value !== 'string' || !VISIBLE_CHARACTER.test(value)) report.add(place, `must be a text of 1 to ${most} characters.`);
  else if (value.length > most) report.add(place, `has ${value.length} characters; at most ${most} fit.`);
  else if (CONTROL_CHARACTER.test(value)) report.add(place, 'holds a control character; write plain text.');
};
/** Checks a line number, counted from 1. Used for the fields of a kind. @example lineNumber('4', 'line', report) // notes "line: must be a line number, counted from 1." */
export const lineNumber = (value, place, report) => { if (!Number.isSafeInteger(value) || value < 1) report.add(place, 'must be a line number, counted from 1.'); };
/** Checks an id. Used for the fields of a kind and of every record. @example identifier('1st', 'id', report) // notes "id: must start with a letter…" */
export const identifier = (value, place, report) => { if (typeof value !== 'string' || !IDENTIFIER.test(value)) report.add(place, 'must start with a letter and hold only letters, digits, “-” or “_”, at most 48.'); };
/** Marks a field a record may leave out. Used for the fields of a kind. @example optional(textOf(120)).isOptional // => true */
export const optional = check => Object.assign((value, place, report) => check(value, place, report), check, { isOptional: true });
/**
 * Marks a field that a later version of a page's `explainers` field gave to a kind that was there before. A page that uses it has to say that version: an older Codebook then prints a notice in the figure's place and does not take the field for a mistake.
 * Used for the fields of a kind; `explainer-patterns.mjs` compares the version once the record is read.
 * @param version - The first version with the field. The newest one is `EXPLAINER_VERSION` of `explainer-patterns.mjs`.
 * @example newerField(4, textOf(200)).isOptional // => true
 */
export const newerField = (version, check) => Object.assign((value, place, report) => { report.addNewer(place, version); check(value, place, report); }, check, { isOptional: true });
/** Checks an object with exactly the given fields. Used for the fields of a kind. @example objectOf({ path: textOf(1000) })([], 'code', report) // notes "code: must be an object with path." */
export const objectOf = fields => Object.assign((value, place, report) => checkFields(value, fields, place, report), { fields });
/** Says how many items a list needs, for its refusal. Called by {@link listOf} and {@link listForm}. @example numberWords(2, ANY_NUMBER) // => 'at least 2' */
const numberWords = (least, most) => most === ANY_NUMBER ? `at least ${least}` : `${least} to ${most}`;
/** Checks a list of objects with the given fields. Used for the fields of a kind. The least number is what the drawing needs to show anything, such as two for an order. @example listOf(2, 6, fields)([], 'parts', report) // notes "parts: has 0 items; write 2 to 6." */
export const listOf = (least, most, fields) => Object.assign((value, place, report) => {
  if (!Array.isArray(value)) return report.add(place, 'must be a list.');
  if (value.length < least || value.length > most) return report.add(place, `has ${value.length} items; write ${numberWords(least, most)}.`);
  value.forEach((item, index) => checkFields(item, fields, `${place}[${index}]`, report));
}, { fields });
/**
 * Checks that a value is an object with exactly the given fields, and each field by its own check.
 * Called for a record and, through {@link objectOf} and {@link listOf}, for everything nested in it.
 * @param fields - Each field's name with its check; {@link optional} ones may be missing.
 * @param place - Where the value stands in the record; empty for the record itself.
 * @example checkFields({ id: 'a', code: '<b>' }, { id: identifier }, '', report) // notes "code: is no field here; the fields are id."
 */
export function checkFields(value, fields, place, report) {
  const names = Object.keys(fields).join(', ');
  if (!isRecord(value)) return report.add(place, `must be an object with ${names}.`);
  const at = name => place ? `${place}.${name}` : name;
  for (const name of Object.keys(value)) if (!Object.hasOwn(fields, name)) report.addUnknown(at(excerptOf(name)), `is no field here; the fields are ${names}.`);
  for (const [name, check] of Object.entries(fields)) {
    if (Object.hasOwn(value, name)) check(value[name], at(name), report);
    else if (!check.isOptional) report.add(at(name), 'is missing.');
  }
}
/** Checks a list whose items have a form of their own, such as {@link variantForm}. Used for the fields of a kind; {@link listOf} is the shorter one for a list of objects. @example listForm(1, 4, textOf(40))([], 'show', report) // notes "show: has 0 items; write 1 to 4." */
export const listForm = (least, most, items) => Object.assign((value, place, report) => {
  if (!Array.isArray(value)) return report.add(place, 'must be a list.');
  if (value.length < least || value.length > most) return report.add(place, `has ${value.length} items; write ${numberWords(least, most)}.`);
  value.forEach((item, index) => items(item, `${place}[${index}]`, report));
}, { items });
/** The form of an object that tells it by its `type`, or undefined. Called by {@link variantForm} and by whoever reads a record by its forms. @example variantFormOf({ bars }, { type: 'bars' }) // => bars */
export const variantFormOf = (variants, value) => typeof value?.type === 'string' && Object.hasOwn(variants, value.type) ? variants[value.type] : undefined;
/** Checks an object that has one of several forms, told apart by `type`. Used for the fields of a kind. @example variantForm({ bars })({ type: 'pie' }, 'show[0]', report) // notes "show[0]: needs a “type”, one of bars." */
export const variantForm = variants => Object.assign((value, place, report) => {
  const form = variantFormOf(variants, value);
  if (form) form(value, place, report);
  else report.addUnknown(place, `needs a “type”, one of ${Object.keys(variants).join(', ')}.`);
}, { variants });
/**
 * Tells what a check reads, without its rules: which fields an object has, and what stands below them.
 * Called by `explainer-families.mjs` for each kind. The page's reader counts the cited files by it, and the extension's question guide reads it as `src/explainerFamilies.ts`.
 * @param check - A check of this file or of a family.
 * @returns `fields` for an object, `named` for one whose names the author chooses, `byType` for one of several forms, nothing for what is not looked into; a list has the form of its items.
 * @example formOf(objectOf({ path: textOf(9) })) // => { fields: { path: {} } }
 */
export function formOf({ fields, items, named, variants }) {
  const formsOf = checks => Object.fromEntries(Object.entries(checks).map(([name, check]) => [name, formOf(check)]));
  if (items) return formOf(items);
  if (variants) return { byType: formsOf(variants) };
  if (named) return { named: formOf(named) };
  return fields ? { fields: formsOf(fields) } : {};
}

// ---- Checks: every citation stands on its line ----

/** A text with its runs of white space as one space, as citations are compared. Called by {@link linesHolding}, {@link citationProblemOf}, {@link checkCitation} and a kind that compares a piece itself. @example squeezed('  if  (a)') // => 'if (a)' */
export const squeezed = text => text.replace(/\s+/g, ' ').trim();
/** The start of a text for a refusal. @example excerptOf('a'.repeat(300)).length // => 120 */
export const excerptOf = text => text.length > 120 ? `${text.slice(0, 119)}…` : text;
/** The numbers of the lines that hold a piece, as the file has them and as Codebook shows them: a piece that touches a hidden part stands only on the first. Called by {@link citationProblemOf}. @example linesHolding({ raw: ["key = 'x1'"], shown: ['key = [masked]'] }, "'x1'") // => { inFile: [1], shown: [] } */
function linesHolding({ raw, shown }, piece) {
  const inFile = raw.flatMap((line, index) => squeezed(line).includes(piece) ? [index + 1] : []);
  return { inFile, shown: inFile.filter(number => squeezed(shown[number - 1]).includes(piece)) };
}
/** The text that stands for a hidden part of a line. */
export const MASK = '[masked]';
/** Whether a line shows nothing a citation could copy, because it is hidden as a possible secret. Called by {@link hiddenPieceProblemOf}. @example isHiddenWhole({ shown: ['  [masked]'] }, 1) // => true */
const isHiddenWhole = ({ shown }, number) => (shown[number - 1] ?? '').includes(MASK) && squeezed(shown[number - 1].replaceAll(MASK, '')).length < PIECE_MIN;
/**
 * Says that a cited piece touches a part hidden as a possible secret, without repeating it, and names the lines around when nothing of the line is shown.
 * Called by {@link citationProblemOf}.
 * @example hiddenPieceProblemOf('a.ts', 2, { shown: ['key = [masked]', '  [masked]', '[masked]'] }) // => 'nothing of a.ts:2 is shown, because lines 2 to 3 can hold a secret. Cite a line outside them, or say it in a sentence.'
 */
function hiddenPieceProblemOf(path, line, source) {
  if (!isHiddenWhole(source, line)) return 'the piece in “has” touches a part that Codebook hides because it can be a secret. Cite another piece of the line, or another line.';
  // An empty line between two hidden ones shows nothing either.
  const isWithout = number => number >= 1 && number <= source.shown.length && (isHiddenWhole(source, number) || !source.shown[number - 1].trim());
  let first = line, last = line;
  for (let number = line - 1; isWithout(number); number -= 1) if (isHiddenWhole(source, number)) first = number;
  for (let number = line + 1; isWithout(number); number += 1) if (isHiddenWhole(source, number)) last = number;
  return `nothing of ${path}:${line} is shown, because ${first === last ? 'it' : `lines ${first} to ${last}`} can hold a secret. Cite a line outside ${first === last ? 'it' : 'them'}, or say it in a sentence.`;
}
/**
 * Says what is wrong with one citation and names the right line where the piece stands elsewhere.
 * The sentence never repeats the cited piece, and quotes a line only as Codebook shows it, with possible secrets hidden.
 * Called by {@link checkCitation}.
 * @param cited - `path`, `line` and `has` of an item.
 * @param source - The file's lines as they are (`raw`) and as they may be shown (`shown`).
 * @returns The sentence, or undefined for a citation that holds.
 * @example citationProblemOf({ path: 'tide.rs', line: 12, has: 'Tide::Low' }, source) // => 'tide.rs:12 does not hold the piece in “has”. It stands on line 13.'
 */
function citationProblemOf({ path, line, has }, source) {
  const found = linesHolding(source, squeezed(has));
  if (found.shown.includes(line)) return undefined;
  if (found.inFile.includes(line)) return hiddenPieceProblemOf(path, line, source);
  if (found.inFile.length && !found.shown.length) return hiddenPieceProblemOf(path, found.inFile[0], source);
  if (found.shown.length) return `${path}:${line} does not hold the piece in “has”. It stands on line ${found.shown.slice(0, 5).join(', ')}.`;
  if (line > source.shown.length) return `${path} has only ${source.shown.length} lines, and none holds the piece in “has”.`;
  return `${path}:${line} does not hold the piece in “has”, and no other line does. Line ${line} is “${excerptOf(squeezed(source.shown[line - 1]))}”.`;
}
/**
 * Checks one cited line of a record against its file.
 * Called for every item that cites a line.
 * @param read - How the caller reads a source: `sourceOf(path)` answers its lines, or undefined for a file the Wiki does not index.
 * @returns The file's lines, or undefined when the citation does not hold.
 * @example checkCitation({ path: 'tide.rs', line: 12, has: 'Tide::High' }, 'rows[0]', read, report)
 */
export function checkCitation(cited, place, read, report) {
  const source = read.sourceOf(cited.path);
  if (!source) return void report.add(`${place}.path`, `“${excerptOf(cited.path)}” is no file of the source index (includedSources).`);
  if (squeezed(cited.has).length < PIECE_MIN) return void report.add(`${place}.has`, `is too short to be found; copy at least ${PIECE_MIN} characters of the line.`);
  const sentence = citationProblemOf(cited, source);
  if (sentence) return void report.add(`${place}.line`, sentence);
  return source;
}
/** Checks the last line of a range against its first line, its file and, where a figure has a bound ({@link CODE_LIMITS}), the most lines it may hold. Called by the checks of the kinds that show a range. @example checkRange({ line: 4, endLine: 2 }, 'code', { lineCount: 40 }, report) // notes "code.endLine: must be a line from 4 to 40." */
export function checkRange({ line, endLine }, place, { lineCount, most = ANY_NUMBER }, report) {
  const last = Math.min(lineCount, line + most - 1);
  if (line > lineCount) report.add(`${place}.line`, `lies after the last line of the file, ${lineCount}.`);
  else if (endLine < line || endLine > last) report.add(`${place}.endLine`, `must be a line from ${line} to ${last}${last < lineCount ? `, because at most ${most} lines stand here at once` : ''}.`);
}
/** Checks that no id of a list stands twice, and answers the ids. Called by the check of each kind with ids. @example checkDistinctIds([{ id: 'a' }, { id: 'a' }], 'parts', report) // notes "parts[1].id: “a” stands twice." */
export function checkDistinctIds(items, place, report) {
  const ids = new Set();
  items.forEach(({ id }, index) => { if (ids.has(id)) report.add(`${place}[${index}].id`, `“${id}” stands twice.`); ids.add(id); });
  return ids;
}
/** The fields of a cited line. */
export const CITED_FIELDS = { path: textOf(TEXT_LIMITS.path), line: lineNumber, has: textOf(TEXT_LIMITS.piece) };
/** What an item says beyond its cited line. */
export const INFERRED_FIELD = { inferred: optional(textOf(TEXT_LIMITS.text)) };
/** The fields of a cited line an item may leave out; it then needs `inferred` ({@link checkPlace}). */
export const PLACE_FIELDS = Object.fromEntries(Object.entries(CITED_FIELDS).map(([name, check]) => [name, optional(check)]));
/** Checks a mark that is either there or left out. Used for the fields of a kind. @example marked('yes', 'opens', report) // notes "opens: must be true, or left out." */
export const marked = (value, place, report) => { if (value !== true) report.add(place, 'must be true, or left out.'); };
/** Whether an item cites a line. Called by {@link checkPlace} and the drawings. @example isCited({ path: 'a.ts', line: 3, has: 'save' }) // => true */
export const isCited = item => item.path !== undefined && item.line !== undefined && item.has !== undefined;
/**
 * Checks the place of an item whose cited line may be left out: all three fields or none, and where none stands, how its author knows it.
 * Called by the checks of the kinds.
 * @param needsReason - Whether an item without a line has to say `inferred`.
 * @returns The source, or undefined for an item without a line or with a wrong one.
 * @example checkPlace({ label: 'Reader' }, 'boxes[0]', read, report) // notes "boxes[0]: needs a cited line (path, line, has), or “inferred” with how you know it."
 */
export function checkPlace(item, place, read, report, needsReason = true) {
  if (isCited(item)) return checkCitation(item, place, read, report);
  const hasPart = item.path !== undefined || item.line !== undefined || item.has !== undefined;
  if (hasPart) report.add(place, 'needs path, line and has together, or none of them.');
  else if (needsReason && item.inferred === undefined) report.add(place, 'needs a cited line (path, line, has), or “inferred” with how you know it.');
  return undefined;
}

// ---- Drawing: a closed list of elements and attributes ----

/** The elements every figure may be drawn with; a family adds its own with {@link elementWith}. */
const TAGS = ['a', 'b', 'button', 'code', 'figcaption', 'figure', 'i', 'li', 'ol', 'p', 'div', 'pre', 'span', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'wbr'];
/** The attributes every drawn element may carry. None holds a style or runs a script, and `href` takes only the address the caller makes for a cited line. */
const ATTRIBUTES = ['aria-disabled', 'aria-hidden', 'aria-labelledby', 'aria-live', 'class', 'colspan', 'data-condition', 'data-control', 'data-count', 'data-explainer', 'data-go', 'data-line', 'data-move', 'data-note', 'data-panel', 'data-press', 'data-said', 'data-step', 'data-when', 'hidden', 'href', 'id', 'lang', 'scope', 'type'];
/** What no family may add: an element that loads or runs something, and an attribute that holds a style, an address or a script. */
const REFUSED_TAG = /^(?:script|style|link|meta|base|iframe|object|embed|form|img|image|use|foreignobject|animate.*|set)$/i, REFUSED_ATTRIBUTE = /^(?:on|style$|src|href$|xlink|action$|formaction$|srcdoc$|ping$|target$)/i;
/** The elements that hold nothing and have no end tag. */
const VOID_TAGS = new Set(['input', 'wbr']);
/** The elements this module drew: {@link printed} prints no other object, so an object of a record can never pass as one. */
const drawnElements = new WeakSet();
/**
 * Makes the function a family draws its elements with, from the lists every figure has and those the family adds.
 * Called once by each family that needs an element or an attribute more; the others take {@link element}.
 * @param tags - The further elements.
 * @param attributes - The further attributes.
 * @returns A function like {@link element}.
 * @throws For an element or an attribute that could load, style or run something.
 * @example elementWith(['svg', 'rect'], ['width'])('rect', { width: '10%' })
 */
export function elementWith(tags, attributes) {
  const refused = tags.find(tag => REFUSED_TAG.test(tag)) ?? attributes.find(name => REFUSED_ATTRIBUTE.test(name));
  if (refused) throw new Error(`No Explainer Pattern may be drawn with “${refused}”.`);
  const allowedTags = new Set([...TAGS, ...tags]), allowedAttributes = new Set([...ATTRIBUTES, ...attributes]);
  return (tag, given, ...children) => {
    const unlisted = Object.keys(given).find(name => !allowedAttributes.has(name));
    if (!allowedTags.has(tag) || unlisted) throw new Error(`An Explainer Pattern is not drawn with <${tag}${unlisted ? ` ${unlisted}` : ''}>.`);
    const drawn = Object.freeze({ tag, attributes: { ...given }, children: children.flat(2).filter(child => child !== undefined) });
    drawnElements.add(drawn);
    return drawn;
  };
}
/**
 * Draws one element of a figure.
 * Called by the drawing of each kind; a text among the children is printed as text.
 * @param tag - One of the listed elements.
 * @param attributes - Listed attributes; `true` prints an attribute without a value, `undefined` none.
 * @param children - Elements this function drew, texts and numbers.
 * @returns The element.
 * @throws For an element or an attribute that is not listed: a mistake of this module, never of a record.
 * @example element('p', { class: 'xp-why' }, 'a < b')
 */
export const element = elementWith([], []);
/** Prints one attribute of a drawn element. Called by {@link printed}. @example printedAttribute(['id', 'a"b']) // => ' id="a&quot;b"' */
const printedAttribute = ([name, value]) => value === undefined ? '' : value === true ? ` ${name}` : ` ${name}="${escapeHtml(value)}"`;
/** Prints a drawn element as HTML. Every text goes through {@link escapeHtml}, so this is the one place where a record's words meet markup. Called by `explainer-patterns.mjs`. @throws For an object this module did not draw. @example printed(element('p', {}, 'a < b')) // => '<p>a &lt; b</p>' */
export function printed(node) {
  if (typeof node === 'string' || typeof node === 'number') return escapeHtml(node);
  if (!drawnElements.has(node)) throw new Error('An Explainer Pattern prints only what Codebook drew.');
  const start = `<${node.tag}${Object.entries(node.attributes).map(printedAttribute).join('')}>`;
  return VOID_TAGS.has(node.tag) ? start : `${start}${node.children.map(printed).join('')}</${node.tag}>`;
}
/** The words of a drawn element, as a reader sees them one behind the other. Called by {@link behindGate}. @example wordsIn(element('p', {}, 'a', element('wbr', {}), 'b')) // => 'ab' */
const wordsIn = node => drawnElements.has(node) ? node.children.map(wordsIn).join('') : String(node);
/** The attributes of a drawn element without the values that repeat something hidden. A link is no such value: the caller makes it from the path and the line of an indexed file, which the page lists as its source anyway. Called by {@link behindGate}. @example shownAttributes({ title: 'x1' }, () => true) // => { title: '[masked]' } */
const shownAttributes = (attributes, isHidden) => Object.fromEntries(Object.entries(attributes).map(([name, value]) => [name, name !== 'href' && ['string', 'number'].includes(typeof value) && isHidden(String(value)) ? MASK : value]));
/**
 * Hides in a drawn figure what repeats a hidden value: the last look before anything is printed, whichever kind drew it and wherever its words come from. An element with words of its own is read as a whole, so a value that a line break or a mark cuts in two is found.
 * Called by `explainer-patterns.mjs` for every figure.
 * @param isHidden - Whether a text repeats something hidden.
 * @returns The figure, each such text and each such attribute as the mask.
 * @example behindGate(element('p', {}, 'low-', element('wbr', {}), 'entropy'), text => text === 'low-entropy') // draws <p>[masked]</p>
 */
export function behindGate(node, isHidden) {
  if (!drawnElements.has(node)) return node;
  const holdsWords = node.children.some(child => typeof child !== 'object');
  const children = holdsWords && isHidden(wordsIn(node)) ? [MASK] : node.children.map(child => behindGate(child, isHidden));
  const shown = Object.freeze({ tag: node.tag, attributes: shownAttributes(node.attributes, isHidden), children });
  drawnElements.add(shown);
  return shown;
}
/** Says whose words an element holds: `own` for Codebook's alone, `author` where the record's stand among them, undefined for none. Code belongs to nobody's language. Called by {@link withOwnWordsDeclared}. @example wordsOwnerOf(element('b', {}, 'Reasoning'), () => false) // => 'own' */
function wordsOwnerOf(node, isAuthored) {
  if (!drawnElements.has(node)) return !/\p{L}/u.test(node) ? undefined : isAuthored(String(node)) ? 'author' : 'own';
  if (node.tag === 'code') return undefined;
  const owners = node.children.map(child => wordsOwnerOf(child, isAuthored));
  return owners.includes('author') ? 'author' : owners.find(Boolean);
}
/**
 * Declares the words Codebook itself puts into a figure (“Reasoning”, “Next”) as English, for a page in another language: a screen reader then changes its voice for them, and a browser its font.
 * Called by `explainer-patterns.mjs` for every figure of such a page. A text that holds the author's words too keeps the language of the page.
 * @param isAuthored - Whether a text holds words of the record.
 * @returns The figure with `lang` on the outermost elements whose words are all Codebook's.
 * @example withOwnWordsDeclared(element('p', {}, element('b', {}, 'Reasoning'), ' 時刻は世界時'), text => text.includes('時刻')) // draws <p><b lang="en">Reasoning</b> 時刻は世界時</p>
 */
export function withOwnWordsDeclared(node, isAuthored) {
  const owner = drawnElements.has(node) ? wordsOwnerOf(node, isAuthored) : undefined;
  if (owner === undefined) return node;
  const declared = Object.freeze(owner === 'own' ? { ...node, attributes: { ...node.attributes, lang: 'en' } } : { ...node, children: node.children.map(child => withOwnWordsDeclared(child, isAuthored)) });
  drawnElements.add(declared);
  return declared;
}
/** The number of elements of a drawn figure, for the bound of a page. Called by `explainer-patterns.mjs`. @example elementCountOf(element('p', {}, element('b', {}, 'a'))) // => 2 */
export const elementCountOf = node => drawnElements.has(node) ? 1 + node.children.reduce((sum, child) => sum + elementCountOf(child), 0) : 0;
/** The longest name that stays on one line in a table or a list. */
const WHOLE_NAME = 16;
/** The same above an arrow, where {@link MOST_LANES} names have to stand side by side. */
export const WHOLE_PART = 5;
/** Lets a long name wrap where a reader would cut it, after a sign or before a capital. Called for the names of parts, files and conditions. @example wrappable('sendQueuedLetters') // => ['send', wbr, 'Queued', wbr, 'Letters'] */
export const wrappable = (text, whole = WHOLE_NAME) => text.split(/(\s+)/).flatMap(word => word.length > whole ? word.split(/(?<=[/._-])(?=[^/._-])|(?<=[a-z0-9])(?=[A-Z])/).flatMap((piece, index) => index ? [element('wbr', {}), piece] : [piece]) : [word]);
/** A link to a cited line, which opens in the editor that serves the page. Called by the drawing of each kind. @example placeLink(read, { path: 'tide.rs', line: 12 }) */
export const placeLink = (read, { path, line, endLine = line }, label) => element('a', { href: read.hrefOf(path, line) }, label ?? wrappable(`${path}:${line}${endLine === line ? '' : `–${endLine}`}`));
/** What goes beyond the cited line, with the label that says so: the same in a table's row, a step and a callout, in the size and colour of the words around it, because it is mostly what explains. Called by the drawing of each kind. @example reasoningOf({ inferred: 'the scheduler counts in UTC' }) */
export const reasoningOf = ({ inferred }) => inferred === undefined ? undefined : element('span', { class: 'xp-why' }, element('b', {}, 'Reasoning'), ` ${inferred}`);
/** The number that joins a line or an arrow with its words. @example markOf(0) // draws 1 */
export const markOf = index => element('b', { class: 'xp-mark' }, index + 1);
/** The number of characters before a line's first word. Called by {@link shownLinesOf}. @example indentOf('  a') // => 2 */
const indentOf = line => line.length - line.trimStart().length;
/** Finds where a cited piece stands in a line, whatever white space is between its words; at the start when nothing is cited. Called by {@link cutLine}. @example placeOf('a  b c', 'b c') // => { start: 3, end: 6 } */
function placeOf(text, piece) {
  if (piece === undefined) return { start: 0, end: 0 };
  const words = squeezed(piece).split(' ').map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const found = new RegExp(words.join('\\s+')).exec(text);
  return found ? { start: found.index, end: found.index + found[0].length } : { start: 0, end: 0 };
}
/**
 * Cuts a very long line so that the piece a figure cites of it, or the place where it changed, stays in view.
 * Called by {@link shownLinesOf}.
 * @param piece - The cited piece, or the number of characters before the place; undefined for a line of which the start is shown.
 * @example cutLine('a'.repeat(500), undefined).length // => 400
 */
function cutLine(text, piece) {
  const most = CODE_LIMITS.line, width = most - 2;
  if (text.length <= most) return text;
  const { start, end } = typeof piece === 'number' ? { start: piece, end: piece + 1 } : placeOf(text, piece);
  if (!start || end < most) return `${withoutHalfCharacters(text.slice(0, most - 1))}…`;
  // The piece stands in the middle, or as far right as the line's end lets it.
  const from = Math.min(start, Math.max(1, Math.round((start + end - width) / 2)), text.length - width);
  return `…${withoutHalfCharacters(text.slice(from, from + width))}${from + width < text.length ? '…' : ''}`;
}
/**
 * Reads lines of a file as a figure shows them: possible secrets hidden, the indentation they share taken off, a very long line cut around the piece the figure cites.
 * Called by {@link codeOf} and by the source column of {@link drawDecisionTable}.
 * @param shown - The file's lines, already with possible secrets hidden.
 * @param cited - What has to stay in view of these lines, each with `line` and the cited piece as `has`, or with `at`, the number of characters before the place.
 * @returns Each line with its number; one that is cut also with `wholeLength`, the characters the line has in its file, which {@link cutNote} says behind it.
 * @example shownLinesOf(['a', '  b', '    c'], 2, 3, []) // => [{ number: 2, text: 'b' }, { number: 3, text: '  c' }]
 */
export function shownLinesOf(shown, first, last, cited) {
  const lines = shown.slice(first - 1, last);
  const shared = Math.min(...lines.filter(line => line.trim()).map(indentOf), CODE_LIMITS.line);
  return lines.map((line, index) => {
    const number = first + index;
    const { has, at } = cited.find(item => item.line === number) ?? {};
    const own = line.slice(shared).trimEnd();
    return { number, text: cutLine(own, at === undefined ? has : Math.max(0, at - shared)), ...(own.length > CODE_LIMITS.line ? { wholeLength: line.length } : {}) };
  });
}
/** Says behind a cut line how long it is; nothing behind a whole one. Called wherever a line of {@link shownLinesOf} is drawn. @example cutNote({ number: 2, text: 'b' }) // => undefined */
export const cutNote = ({ wholeLength }) => wholeLength === undefined ? undefined : element('i', { class: 'line-cut', lang: 'en' }, cutNoteOf(wholeLength));
/** The same as one text, for a line that a figure moves as a whole. Called by the drawing of a Parsons Problem. @example cutText({ text: 'a…', wholeLength: 900 }) // => 'a… [cut: this line has 900 characters]' */
export const cutText = ({ text, wholeLength }) => wholeLength === undefined ? text : text + cutNoteOf(wholeLength);
/** Draws lines of code. `lineOf` gives a line its class, attributes and mark; an entry with `leftOut` stands for so many lines that are not shown, and says it. Called by {@link drawNumberedCallouts} and {@link drawCodeStepTour}. @example codeOf(lines, () => ({ class: 'xp-line' })) */
export const codeOf = (lines, lineOf) => element('pre', { class: 'xp-code' }, element('code', {}, lines.map(line => {
  const { number, text, leftOut } = line;
  if (leftOut) return element('span', { class: 'xp-cut' }, `⋯ ${leftOut} lines not shown\n`);
  const { mark, ...attributes } = lineOf(number);
  return element('span', { 'data-line': number, ...attributes }, mark, text, cutNote(line), '\n');
})));
/** Draws the lines something cites, lit, with a few lines around them. Called by the drawing of a tour's step and of what a sketch shows. @param cited - `path`, `line`, `has` and, for several lines, `endLine`. @example codeAround(read, { path: 'tide.rs', line: 12, has: 'Tide::High' }) */
export function codeAround(read, cited) {
  const { shown } = read.sourceOf(cited.path), { line, endLine = line } = cited;
  let first = Math.max(1, line - CODE_LIMITS.around), last = Math.min(shown.length, endLine + CODE_LIMITS.around);
  // An empty line at the edge shows nothing.
  while (first < line && !shown[first - 1].trim()) first += 1;
  while (last > endLine && !shown[last - 1].trim()) last -= 1;
  return codeOf(shownLinesOf(shown, first, last, [cited]), number => ({ class: number >= line && number <= endLine ? 'xp-line xp-lit' : 'xp-line' }));
}
/** What a figure shows while its controls do not run: in a reader that does not know this script. */
export const STILL_FIGURE = 'To operate this figure, open this Wiki with the newest Codebook.';
/** The end of an operable figure: the sentence for a page without its script, and the place where the script says what is shown now. Called by the drawing of each kind whose script speaks there. @example drawnEnd() */
export const drawnEnd = () => [element('p', { class: 'xp-still' }, STILL_FIGURE), element('p', { class: 'sr-only', 'data-said': true, 'aria-live': 'polite' })];

// ---- A family's page script ----

/** Whether printed parts carry the numbers 0, 1, 2 … in order, so a press always finds its part. Called by {@link operateCallouts} and {@link operateTour}. @example isCounted([part], 'step') */
export function isCounted(parts, name) {
  return parts.length > 0 && parts.every((part, index) => part.dataset[name] === String(index));
}
/** Turns a printed text into a button that holds the same nodes: without the script it stays a text, so a page has no dead button. Called by {@link operateCallouts} and {@link operateTour}. @returns The button. @example toButton(document.querySelector('[data-press]')) */
export function toButton(text) {
  const button = text.ownerDocument.createElement('button');
  button.type = 'button';
  button.className = text.className;
  button.dataset.go = text.dataset.go;
  button.append(...text.childNodes);
  text.replaceWith(button);
  return button;
}
/** Whether a figure holds one element for each selector, so its operation finds every part it writes to. Called by the operation of each kind before it changes anything. @example holdsParts(figure, ['[data-said]']) // => true */
export function holdsParts(figure, selectors) {
  return selectors.every(selector => figure.querySelectorAll(selector).length === 1);
}
/**
 * Writes the script of a family: functions that need only each other, the given constants and the page, closed in one function of their own, and the line that starts them.
 *
 * The page's policy names it by its hash, and so does the reader's list `WIKI_FIGURE_SCRIPT_HASHES`: a change needs its new hash there, and older ones stay. A script found unsafe later is taken off that list; its pages then show each figure's first state, and the next update prints them with the current script.
 * Line ends are LF, as a browser reads them before it hashes the script, also from a checkout with CRLF.
 * Called by the `script` of each family.
 * @param lines - Constants the functions read, each a line of code.
 * @param functions - The functions.
 * @param last - The line that starts them.
 * @returns The script's text.
 * @example pageScriptOf([], [start], 'start(document);') // => "(function () {\n'use strict';\nfunction start…\nstart(document);\n})();"
 */
export const pageScriptOf = (lines, functions, last) => ['(function () {', "'use strict';", ...lines, ...functions.map(String), last, '})();'].join('\n').replace(/\r\n?/g, '\n');
