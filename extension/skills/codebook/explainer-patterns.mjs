/**
 * Codebook's Explainer Patterns: figures a learner operates, written by a chat as plain records and drawn by Codebook alone.
 *
 * A record names files and lines and holds short texts. This module checks every field, reads the named lines, prints the figure in its first state and holds the one script that operates a printed figure. Nothing of a record ever runs or becomes markup: the drawing accepts only the elements and attributes listed here ({@link TAGS}, {@link ATTRIBUTES}), and the page script changes attributes of what is printed and builds no element from a text.
 *
 * Called by `render-wiki.mjs` for each page of a Wiki that has an `explainers` field.
 */
import { contentIdsOf, escapeHtml, figureSlotsOf, isFigureIdTaken, withFilledSlots } from './render-wiki-diagrams.mjs';

/** The version of the `explainers` field this module knows. A release that adds a kind or a field raises it, so an older Codebook tells a record it cannot know from a mistake ({@link isFromNewerCodebook}). */
const EXPLAINER_VERSION = 1;
/** The attribute of the empty figure an agent writes where a figure belongs. */
const EXPLAINER_SLOT = 'data-codebook-explainer';
/** Bounds of one page: its records, the characters of all of them as JSON, and the elements Codebook draws for them. */
const PAGE_LIMITS = { records: 24, characters: 100_000, elements: 6_000 };
/** Bounds of a record's texts, in characters. */
const TEXT_LIMITS = { title: 80, point: 200, part: 24, step: 40, condition: 60, result: 120, note: 200, inferred: 120, path: 1_000, piece: 200 };
/** The fewest characters of a line a citation repeats, so that it can be found. */
const PIECE_MIN = 3;
/** The most lines Numbered Callouts show, the most lines one tour step lights, the lines shown around those, and the characters shown of one line. */
const CODE_LIMITS = { callouts: 40, step: 8, around: 2, line: 240 };
/** How many problems one refusal names; the rest are counted. */
const NAMED_PROBLEMS = 20;
const IDENTIFIER = /^[A-Za-z][\w-]{0,47}$/;
const CONTROL_CHARACTER = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

// ---- Checks: every field of a record is the text, number or list its kind names ----

/**
 * Collects what is wrong with the records of a page, each with its place, so a chat corrects all of it at once.
 * Called by {@link readRecord} for each record.
 * @returns
 * - `problems`: the sentences so far
 * - `add`: notes a problem at a place
 * - `addUnknown`: notes a field or kind this version does not have
 * - `hasUnknown`: whether one was noted
 * @example const report = createReport(); report.add('title', 'is missing.'); report.problems // => ['title: is missing.']
 */
function createReport() {
  const problems = [];
  let unknown = 0;
  const add = (place, sentence) => { problems.push(`${place}: ${sentence}`); };
  return { problems, add, addUnknown: (place, sentence) => { unknown += 1; add(place, sentence); }, hasUnknown: () => unknown > 0 };
}

/** Whether a value of the manifest is an object with fields. Called by {@link checkFields} and {@link renderWikiExplainers}. @example isRecord([]) // => false */
const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Checks a plain text of at most `most` characters. An object, a number or markup-building value is refused here, before anything draws it. Used in {@link KINDS}. @example textOf(80)({}, 'title', report) // notes "title: must be a text of 1 to 80 characters." */
const textOf = most => (value, place, report) => {
  if (typeof value !== 'string' || !value.trim()) report.add(place, `must be a text of 1 to ${most} characters.`);
  else if (value.length > most) report.add(place, `has ${value.length} characters; at most ${most} fit.`);
  else if (CONTROL_CHARACTER.test(value)) report.add(place, 'holds a control character; write plain text.');
};
/** Checks a line number, counted from 1. Used in {@link KINDS}. @example lineNumber('4', 'line', report) // notes "line: must be a line number, counted from 1." */
const lineNumber = (value, place, report) => { if (!Number.isSafeInteger(value) || value < 1) report.add(place, 'must be a line number, counted from 1.'); };
/** Checks an id. Used in {@link KINDS} and {@link COMMON_FIELDS}. @example identifier('1st', 'id', report) // notes "id: must start with a letter…" */
const identifier = (value, place, report) => { if (typeof value !== 'string' || !IDENTIFIER.test(value)) report.add(place, 'must start with a letter and hold only letters, digits, “-” or “_”, at most 48.'); };
/** Checks the answers of a table's row: each condition's id with true, false or "any". The ids are compared later ({@link checkDecisionTable}). Used in {@link KINDS}. @example answers({ signedIn: 'yes' }, 'when', report) // notes "when.signedIn: must be true, false or "any"." */
const answers = (value, place, report) => {
  if (!isRecord(value)) return report.add(place, 'must be an object that gives each condition’s id true, false or "any".');
  for (const [id, answer] of Object.entries(value)) if (![true, false, 'any'].includes(answer)) report.add(`${place}.${id}`, 'must be true, false or "any".');
};
/** Marks a field a record may leave out. Used in {@link KINDS}. @example optional(textOf(120)).isOptional // => true */
const optional = check => Object.assign((value, place, report) => check(value, place, report), { isOptional: true });
/** Checks an object with exactly the given fields. Used in {@link KINDS}. @example objectOf({ path: textOf(1000) })([], 'code', report) // notes "code: must be an object with path." */
const objectOf = fields => (value, place, report) => checkFields(value, fields, place, report);
/** Checks a list of objects with the given fields. Used in {@link KINDS}. @example listOf(3, 6, fields)([], 'callouts', report) // notes "callouts: has 0 items; write 3 to 6." */
const listOf = (least, most, fields) => (value, place, report) => {
  if (!Array.isArray(value)) return report.add(place, 'must be a list.');
  if (value.length < least || value.length > most) return report.add(place, `has ${value.length} items; write ${least} to ${most}.`);
  value.forEach((item, index) => checkFields(item, fields, `${place}[${index}]`, report));
};
/**
 * Checks that a value is an object with exactly the given fields, and each field by its own check.
 * Called for a record ({@link readRecord}) and, through {@link objectOf} and {@link listOf}, for everything nested in it.
 * @param fields - Each field's name with its check; {@link optional} ones may be missing.
 * @param place - Where the value stands in the record; empty for the record itself.
 * @example checkFields({ id: 'a', code: '<b>' }, { id: identifier }, '', report) // notes "code: is no field here; the fields are id."
 */
function checkFields(value, fields, place, report) {
  const names = Object.keys(fields).join(', ');
  if (!isRecord(value)) return report.add(place, `must be an object with ${names}.`);
  const at = name => place ? `${place}.${name}` : name;
  for (const name of Object.keys(value)) if (!Object.hasOwn(fields, name)) report.addUnknown(at(excerptOf(name)), `is no field here; the fields are ${names}.`);
  for (const [name, check] of Object.entries(fields)) {
    if (Object.hasOwn(value, name)) check(value[name], at(name), report);
    else if (!check.isOptional) report.add(at(name), 'is missing.');
  }
}

// ---- Checks: every citation stands on its line ----

/** A text with its runs of white space as one space, as citations are compared. Called by {@link linesHolding} and {@link citationProblemOf}. @example squeezed('  if  (a)') // => 'if (a)' */
const squeezed = text => text.replace(/\s+/g, ' ').trim();
/** The start of a text for a refusal. @example excerptOf('a'.repeat(300)).length // => 120 */
const excerptOf = text => text.length > 120 ? `${text.slice(0, 119)}…` : text;
/** The numbers of the lines that hold a piece, as the file has them and as Codebook shows them: a piece that touches a hidden part stands only on the first. Called by {@link citationProblemOf}. @example linesHolding({ raw: ["key = 'x1'"], shown: ['key = [masked]'] }, "'x1'") // => { inFile: [1], shown: [] } */
function linesHolding({ raw, shown }, piece) {
  const inFile = raw.flatMap((line, index) => squeezed(line).includes(piece) ? [index + 1] : []);
  return { inFile, shown: inFile.filter(number => squeezed(shown[number - 1]).includes(piece)) };
}
/** Says that a cited piece touches a part hidden as a possible secret, without repeating it. */
const HIDDEN_PIECE = 'the piece in “has” touches a part that Codebook hides because it can be a secret. Cite another piece of the line, or another line.';
/**
 * Says what is wrong with one citation and names the right line where the piece stands elsewhere.
 * The sentence never repeats the cited piece, and quotes a line only as Codebook shows it, with possible secrets hidden.
 * Called by {@link checkCitation}.
 * @param cited - `path`, `line` and `has` of an item.
 * @param source - The file's lines as they are (`raw`) and as they may be shown (`shown`).
 * @returns The sentence, or undefined for a citation that holds.
 * @example citationProblemOf({ path: 'auth.ts', line: 12, has: 'return false' }, source) // => 'auth.ts:12 does not hold the piece in “has”. It stands on line 13.'
 */
function citationProblemOf({ path, line, has }, source) {
  const found = linesHolding(source, squeezed(has));
  if (found.shown.includes(line)) return undefined;
  if (found.inFile.includes(line) || (found.inFile.length && !found.shown.length)) return HIDDEN_PIECE;
  if (found.shown.length) return `${path}:${line} does not hold the piece in “has”. It stands on line ${found.shown.slice(0, 5).join(', ')}.`;
  if (line > source.shown.length) return `${path} has only ${source.shown.length} lines, and none holds the piece in “has”.`;
  return `${path}:${line} does not hold the piece in “has”, and no other line does. Line ${line} is “${excerptOf(squeezed(source.shown[line - 1]))}”.`;
}
/**
 * Checks one cited line of a record against its file.
 * Called for every item that cites a line.
 * @param read - How the caller reads a source: `sourceOf(path)` answers its lines, or undefined for a file the Wiki does not index.
 * @returns The file's lines, or undefined when the citation does not hold.
 * @example checkCitation({ path: 'auth.ts', line: 12, has: 'return true' }, 'rows[0]', read, report)
 */
function checkCitation(cited, place, read, report) {
  const source = read.sourceOf(cited.path);
  if (!source) return void report.add(`${place}.path`, `“${excerptOf(cited.path)}” is no file of the source index (includedSources).`);
  if (squeezed(cited.has).length < PIECE_MIN) return void report.add(`${place}.has`, `is too short to be found; copy at least ${PIECE_MIN} characters of the line.`);
  const sentence = citationProblemOf(cited, source);
  if (sentence) return void report.add(`${place}.line`, sentence);
  return source;
}
/** Checks the last line of a range against its first line, its file and the most lines it may hold. Called by {@link checkNumberedCallouts} and {@link checkCodeStepTour}. @example checkRange({ line: 4, endLine: 2 }, 'code', { lineCount: 40, most: 40 }, report) // notes "code.endLine: must be a line from 4 to 40." */
function checkRange({ line, endLine }, place, { lineCount, most }, report) {
  const last = Math.min(lineCount, line + most - 1);
  if (line > lineCount) report.add(`${place}.line`, `lies after the last line of the file, ${lineCount}.`);
  else if (endLine < line || endLine > last) report.add(`${place}.endLine`, `must be a line from ${line} to ${last}.`);
}
/** Checks that no id of a list stands twice, and answers the ids. Called by the check of each kind with ids. @example checkDistinctIds([{ id: 'a' }, { id: 'a' }], 'parts', report) // notes "parts[1].id: “a” stands twice." */
function checkDistinctIds(items, place, report) {
  const ids = new Set();
  items.forEach(({ id }, index) => { if (ids.has(id)) report.add(`${place}[${index}].id`, `“${id}” stands twice.`); ids.add(id); });
  return ids;
}

// ---- Decision Table ----

/** A row's answers as one letter for each condition, `y`, `n` or `-` for either: the form the page script reads too. Called by {@link checkDecisionTable} and {@link drawDecisionTable}. @example answersTextOf({ a: true, b: 'any' }, [{ id: 'a' }, { id: 'b' }]) // => 'y-' */
const answersTextOf = (when, conditions) => conditions.map(({ id }) => when[id] === 'any' ? '-' : when[id] ? 'y' : 'n').join('');
/** Checks that a row answers each condition and nothing else. Called by {@link checkDecisionTable}. @example checkRowAnswers({ a: true }, new Set(['a', 'b']), 'rows[0].when', report) // notes "rows[0].when.b: is missing…" */
function checkRowAnswers(when, ids, place, report) {
  for (const id of ids) if (!Object.hasOwn(when, id)) report.add(`${place}.${id}`, 'is missing; write true, false or "any".');
  for (const id of Object.keys(when)) if (!ids.has(id)) report.add(`${place}.${excerptOf(id)}`, 'is no id of conditions.');
}
/** Checks that exactly one row answers every combination of the conditions, so no case is forgotten or answered twice. Called by {@link checkDecisionTable} once the rows are complete. @example checkEveryCombination({ conditions, rows }, report) // notes "rows: no row answers signedIn false." */
function checkEveryCombination({ conditions, rows }, report) {
  const texts = rows.map(row => answersTextOf(row.when, conditions));
  for (const combination of combinationsOf(conditions.length)) {
    const fitting = texts.flatMap((text, index) => fitsAnswers(text, combination) ? [index] : []);
    const named = conditions.map(({ id }, index) => `${id} ${combination[index] === 'y'}`).join(', ');
    if (!fitting.length) report.add('rows', `no row answers ${named}.`);
    if (fitting.length > 1) report.add('rows', `rows ${fitting.join(' and ')} both answer ${named}; each combination needs exactly one row.`);
  }
}
/** Checks what the fields of a Decision Table say together. Called by {@link readRecord} once every field has its form. @example checkDecisionTable(record, read, report) */
function checkDecisionTable(record, read, report) {
  const ids = checkDistinctIds(record.conditions, 'conditions', report);
  record.conditions.forEach((condition, index) => checkCitation(condition, `conditions[${index}]`, read, report));
  record.rows.forEach((row, index) => {
    checkCitation(row, `rows[${index}]`, read, report);
    checkRowAnswers(row.when, ids, `rows[${index}].when`, report);
  });
  // Combinations are counted only over rows that name every condition.
  if (!report.problems.length) checkEveryCombination(record, report);
}

// ---- Numbered Callouts ----

/** Checks what the fields of Numbered Callouts say together. Called by {@link readRecord} once every field has its form. @example checkNumberedCallouts(record, read, report) */
function checkNumberedCallouts({ code, callouts }, read, report) {
  const source = read.sourceOf(code.path);
  if (!source) return report.add('code.path', `“${excerptOf(code.path)}” is no file of the source index (includedSources).`);
  checkRange(code, 'code', { lineCount: source.shown.length, most: CODE_LIMITS.callouts }, report);
  const lines = new Set();
  callouts.forEach((callout, index) => {
    const place = `callouts[${index}]`;
    checkCitation({ ...callout, path: code.path }, place, read, report);
    if (callout.line < code.line || callout.line > code.endLine) report.add(`${place}.line`, `lies outside the shown lines ${code.line} to ${code.endLine}.`);
    if (lines.has(callout.line)) report.add(`${place}.line`, `line ${callout.line} has a callout already.`);
    lines.add(callout.line);
  });
}

// ---- Code Step Tour ----

/** A line that ends its function where it is a statement of its own: `return`, `throw` or `raise`, also after a condition on the same line. Read by {@link endOfFunctionAt}. */
const ENDS_FUNCTION = /^(?:\}\s*)?(?:else\s+)?(?:if\b.*?[)\s{]\s*)?(?:return|throw|raise)\b/;
/** The same line when a condition stands before it, so the function can go on. Read by {@link endOfFunctionAt}. */
const ENDS_ON_CONDITION = /^(?:\}\s*)?(?:else\s+)?if\b/;
/** The first line of a function, or the line that closes its parameters, in the languages a Wiki cites. Read by {@link functionLineOf}. */
const OPENS_FUNCTION = /\bfunction\b|=>\s*[{(]?\s*$|^(?:[\w$]+\s+)*(?:fn|func|def)\s|^(?!(?:if|for|while|switch|catch|else|do|try|with|return)\b)(?:[\w$#]+\s+)*[\w$#]+\s*\(.*\{\s*$|^[}\]]*\)\s*(?::[^{]*)?(?:=>\s*)?\{\s*$/;
/** The number of characters before a line's first word. @example indentOf('  a') // => 2 */
const indentOf = line => line.length - line.trimStart().length;
/**
 * Finds the line that opens the function a line stands in, by indentation, so it reads every language a Wiki cites without a parser.
 * Called by {@link checkOnePath}. Where it finds none, the check says nothing: it refuses only what it can show.
 * @param lines - The file's lines.
 * @param number - The cited line.
 * @returns The opening line's number, or undefined.
 * @example functionLineOf(['function a() {', '  return 1', '}'], 2) // => 1
 */
function functionLineOf(lines, number) {
  let indent = indentOf(lines[number - 1]);
  for (let at = number - 1; at >= 1; at -= 1) {
    const line = lines[at - 1];
    // Only a line further left can hold the cited one.
    if (!line.trim() || indentOf(line) >= indent) continue;
    indent = indentOf(line);
    if (OPENS_FUNCTION.test(line.trim())) return at;
  }
  return undefined;
}
/** How a step's cited lines end their function: `always`, `sometimes` after a condition, or undefined. An expression that goes on below them, such as `return (`, ends nothing yet. Called by {@link checkOnePath}. @example endOfFunctionAt(['if (!user) return null'], { line: 1 }) // => 'sometimes' */
function endOfFunctionAt(lines, { line, endLine = line }) {
  const cited = lines.slice(line - 1, endLine), text = cited.join('\n');
  const isWhole = (text.match(/[([{]/g) ?? []).length <= (text.match(/[)\]}]/g) ?? []).length;
  const ending = isWhole && cited.find(entry => ENDS_FUNCTION.test(entry.trim()));
  if (!ending) return undefined;
  return ENDS_ON_CONDITION.test(ending.trim()) ? 'sometimes' : 'always';
}
/** Whether the record explains how a later step can follow a line that ends its function: the ending line says in `inferred` why it goes on, or the later step why the function runs again. Called by {@link checkOnePath}. @example isExplained('always', {}, { inferred: 'runs again for the next request' }) // => true */
const isExplained = (end, step, later) => Boolean(end === 'sometimes' ? step.inferred ?? later.inferred : later.inferred);
/**
 * Refuses a tour that goes on in a function after a step that ended it: a tour is one path that can really happen, and two returns of one function are two paths.
 * Called by {@link checkCodeStepTour} once every citation holds.
 * @example checkOnePath(steps, read, report) // notes "steps[2].line: goes on in the function that steps[1] left at auth.ts:42 …"
 */
function checkOnePath(steps, read, report) {
  steps.forEach((step, index) => {
    const lines = read.sourceOf(step.path).raw, end = endOfFunctionAt(lines, step), opened = functionLineOf(lines, step.line);
    if (!end || !opened) return;
    const again = steps.findIndex((later, at) => at > index && later.path === step.path && functionLineOf(lines, later.line) === opened);
    if (again === -1 || isExplained(end, step, steps[again])) return;
    const wayOut = end === 'sometimes' ? `If line ${step.line} does not return on this path, say so in steps[${index}].inferred.` : `If the function really runs again, say so in steps[${again}].inferred.`;
    report.add(`steps[${again}].line`, `goes on in the function that steps[${index}] left at ${step.path}:${step.line}. A tour is one path that can really happen: leave out the step of the other case, or show the cases in a decision-table. ${wayOut}`);
  });
}
/** Checks that a tour is connected: every step starts at a part the path has reached, and every part is reached. Called by {@link checkCodeStepTour}. @example checkConnected({ parts, steps }, ids, report) // notes "steps[1].from: “page” is not reached yet…" */
function checkConnected({ parts, steps }, ids, report) {
  const reached = new Set([steps[0].from]);
  steps.forEach((step, index) => {
    for (const end of ['from', 'to']) if (!ids.has(step[end])) report.add(`steps[${index}].${end}`, `“${step[end]}” is no id of parts.`);
    if (ids.has(step.from) && !reached.has(step.from)) report.add(`steps[${index}].from`, `“${step.from}” is not reached yet; a step starts at a part an earlier step reached.`);
    reached.add(step.to);
  });
  parts.forEach(({ id }, index) => { if (!reached.has(id)) report.add(`parts[${index}].id`, `no step reaches “${id}”; take the part out or add its step.`); });
}
/** Checks what the fields of a Code Step Tour say together. Called by {@link readRecord} once every field has its form. @example checkCodeStepTour(record, read, report) */
function checkCodeStepTour(record, read, report) {
  const ids = checkDistinctIds(record.parts, 'parts', report);
  record.parts.forEach((part, index) => checkCitation(part, `parts[${index}]`, read, report));
  record.steps.forEach((step, index) => {
    const place = `steps[${index}]`, source = checkCitation(step, place, read, report);
    if (source && step.endLine !== undefined) checkRange(step, place, { lineCount: source.shown.length, most: CODE_LIMITS.step }, report);
  });
  checkConnected(record, ids, report);
  // The path is read from the cited lines, so each has to be right first.
  if (!report.problems.length) checkOnePath(record.steps, read, report);
}

// ---- Drawing: a closed list of elements and attributes ----

/** The elements a figure is drawn with. */
const TAGS = new Set(['a', 'b', 'button', 'code', 'figcaption', 'figure', 'i', 'li', 'ol', 'p', 'div', 'pre', 'span', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'wbr']);
/** The attributes a drawn element may carry. None holds a style or runs a script, and `href` takes only the address the caller makes for a cited line. */
const ATTRIBUTES = new Set(['aria-disabled', 'aria-hidden', 'aria-labelledby', 'aria-live', 'class', 'colspan', 'data-condition', 'data-control', 'data-count', 'data-explainer', 'data-go', 'data-line', 'data-move', 'data-note', 'data-panel', 'data-press', 'data-said', 'data-step', 'data-when', 'hidden', 'href', 'id', 'scope', 'type']);
/** The elements this module drew: {@link printed} prints no other object, so an object of a record can never pass as one. */
const drawnElements = new WeakSet();
/**
 * Draws one element of a figure.
 * Called by the drawing of each kind; a text among the children is printed as text.
 * @param tag - One of {@link TAGS}.
 * @param attributes - Attributes of {@link ATTRIBUTES}; `true` prints an attribute without a value, `undefined` none.
 * @param children - Elements this function drew, texts and numbers.
 * @returns The element.
 * @throws For an element or an attribute that is not listed: a mistake of this module, never of a record.
 * @example element('p', { class: 'xp-why' }, 'a < b')
 */
function element(tag, attributes, ...children) {
  const unlisted = Object.keys(attributes).find(name => !ATTRIBUTES.has(name));
  if (!TAGS.has(tag) || unlisted) throw new Error(`An Explainer Pattern is not drawn with <${tag}${unlisted ? ` ${unlisted}` : ''}>.`);
  const drawn = Object.freeze({ tag, attributes: { ...attributes }, children: children.flat(2).filter(child => child !== undefined) });
  drawnElements.add(drawn);
  return drawn;
}
/** Prints one attribute of a drawn element. Called by {@link printed}. @example printedAttribute(['id', 'a"b']) // => ' id="a&quot;b"' */
const printedAttribute = ([name, value]) => value === undefined ? '' : value === true ? ` ${name}` : ` ${name}="${escapeHtml(value)}"`;
/** Prints a drawn element as HTML. Every text goes through {@link escapeHtml}, so this is the one place where a record's words meet markup. Called by {@link renderWikiExplainers}. @throws For an object this module did not draw. @example printed(element('p', {}, 'a < b')) // => '<p>a &lt; b</p>' */
function printed(node) {
  if (typeof node === 'string' || typeof node === 'number') return escapeHtml(node);
  if (!drawnElements.has(node)) throw new Error('An Explainer Pattern prints only what Codebook drew.');
  const start = `<${node.tag}${Object.entries(node.attributes).map(printedAttribute).join('')}>`;
  return node.tag === 'wbr' ? start : `${start}${node.children.map(printed).join('')}</${node.tag}>`;
}
/** The number of elements of a drawn figure, for {@link PAGE_LIMITS}. Called by {@link renderWikiExplainers}. @example elementCountOf(element('p', {}, element('b', {}, 'a'))) // => 2 */
const elementCountOf = node => drawnElements.has(node) ? 1 + node.children.reduce((sum, child) => sum + elementCountOf(child), 0) : 0;
/** The longest names that stay on one line: in a table or a list, and above an arrow, where a column is narrow. */
const WHOLE_NAME = 16, WHOLE_PART = 8;
/** Lets a long name wrap where a reader would cut it, after a sign or before a capital. Called for the names of parts, files and conditions. @example wrappable('fetchFilteredInvoices') // => ['fetch', wbr, 'Filtered', wbr, 'Invoices'] */
const wrappable = (text, whole = WHOLE_NAME) => text.split(/(\s+)/).flatMap(word => word.length > whole ? word.split(/(?<=[/._-])(?=[^/._-])|(?<=[a-z0-9])(?=[A-Z])/).flatMap((piece, index) => index ? [element('wbr', {}), piece] : [piece]) : [word]);

/** A link to a cited line, which opens in the editor that serves the page. Called by the drawing of each kind. @example placeLink(read, { path: 'auth.ts', line: 12 }) */
const placeLink = (read, { path, line, endLine = line }, label) => element('a', { href: read.hrefOf(path, line) }, label ?? wrappable(`${path}:${line}${endLine === line ? '' : `–${endLine}`}`));
/** The label of what goes beyond the cited line: the same in a table's row, a step and a callout. Called by the drawing of each kind. @example reasoningOf({ inferred: 'Auth.js throws it' }) */
const reasoningOf = ({ inferred }) => inferred === undefined ? undefined : element('span', { class: 'xp-why' }, element('b', {}, 'Reasoning'), ` ${inferred}`);
/** The number that joins a line or an arrow with its words. @example markOf(0) // draws 1 */
const markOf = index => element('b', { class: 'xp-mark' }, index + 1);
/**
 * Reads lines of a file as a figure shows them: possible secrets hidden, the indentation they share taken off, a very long line cut.
 * Called by {@link codeOf} and by the source column of {@link drawDecisionTable}.
 * @param shown - The file's lines, already with possible secrets hidden.
 * @returns Each line with its number.
 * @example shownLinesOf(['a', '  b', '    c'], 2, 3) // => [{ number: 2, text: 'b' }, { number: 3, text: '  c' }]
 */
function shownLinesOf(shown, first, last) {
  const lines = shown.slice(first - 1, last);
  const shared = Math.min(...lines.filter(line => line.trim()).map(indentOf), CODE_LIMITS.line);
  return lines.map((line, index) => {
    const text = line.slice(shared).trimEnd();
    return { number: first + index, text: text.length > CODE_LIMITS.line ? `${text.slice(0, CODE_LIMITS.line - 1)}…` : text };
  });
}
/** Draws lines of code. `lineOf` gives a line its class, attributes and mark. Called by {@link drawNumberedCallouts} and {@link drawCodeStepTour}. @example codeOf(lines, () => ({ class: 'xp-line' })) */
const codeOf = (lines, lineOf) => element('pre', { class: 'xp-code' }, element('code', {}, lines.map(({ number, text }) => {
  const { mark, ...attributes } = lineOf(number);
  return element('span', { 'data-line': number, ...attributes }, mark, `${text}\n`);
})));

/** Draws a Decision Table: every row with its result and the code that gives it, and a row of buttons that only the page script shows. Called by {@link drawFigure}. @example drawDecisionTable(record, read) */
function drawDecisionTable({ conditions, rows }, read) {
  const words = { true: 'yes', false: 'no', any: 'either' };
  const head = element('tr', {}, conditions.map(condition => element('th', { scope: 'col' }, wrappable(condition.label), element('span', { class: 'xp-at' }, placeLink(read, condition)))), ['Result', 'Source'].map(name => element('th', { scope: 'col' }, name)));
  const tried = element('tr', { class: 'xp-try', 'data-control': true, hidden: true },
    conditions.map((condition, index) => element('td', {}, element('button', { type: 'button', 'data-condition': index }, element('span', { class: 'sr-only' }, `${condition.label}: `), element('span', {}, 'yes')))),
    element('td', { colspan: 2 }, 'Press yes or no: the row that fits lights up.'));
  const drawnRow = row => element('tr', { 'data-when': answersTextOf(row.when, conditions) },
    conditions.map(({ id }) => element('td', {}, words[row.when[id]])),
    element('td', {}, row.result, reasoningOf(row)),
    element('td', {}, element('code', {}, shownLinesOf(read.sourceOf(row.path).shown, row.line, row.line)[0].text), element('span', { class: 'xp-at' }, placeLink(read, row))));
  return [element('div', { class: 'xp-scroll' }, element('table', {}, element('thead', {}, head, tried), element('tbody', {}, rows.map(drawnRow))))];
}
/** The longest shown line that still stands beside its callouts in a column of the Wiki; longer code gets the whole width. */
const CODE_BESIDE_NOTES = 46;
/** Draws Numbered Callouts: the code with a number at each line that matters, and the notes with the same numbers. Called by {@link drawFigure}. @example drawNumberedCallouts(record, read) */
function drawNumberedCallouts({ code, callouts }, read) {
  const lines = shownLinesOf(read.sourceOf(code.path).shown, code.line, code.endLine);
  // Numbered from top to bottom, whatever order the record has.
  const notes = callouts.toSorted((one, other) => one.line - other.line);
  const noteAt = number => notes.findIndex(({ line }) => line === number);
  const isLong = lines.some(({ text }) => text.length > CODE_BESIDE_NOTES);
  return [element('div', { class: isLong ? 'xp-pair xp-long' : 'xp-pair' },
    element('div', {}, element('p', { class: 'xp-at' }, placeLink(read, code)),
      codeOf(lines, number => noteAt(number) === -1 ? { class: 'xp-line' } : { class: 'xp-line xp-noted', 'data-note': noteAt(number), mark: markOf(noteAt(number)) })),
    element('ol', { class: 'xp-notes' }, notes.map((note, index) => element('li', {},
      element('span', { class: 'xp-press', 'data-press': true, 'data-go': index }, markOf(index), ' ', element('span', {}, note.text)),
      element('span', { class: 'xp-at' }, placeLink(read, { path: code.path, line: note.line }, `line ${note.line}`)),
      reasoningOf(note)))))];
}
/** Groups a tour's steps by the file they run in, in order; a file the path comes back to stands again. Called by {@link drawCodeStepTour}. @example fileGroupsOf([{ path: 'a' }, { path: 'a' }, { path: 'b' }]) // => [{ path: 'a', first: 0, steps: […] }, { path: 'b', first: 2, steps: […] }] */
function fileGroupsOf(steps) {
  const groups = [];
  steps.forEach((step, index) => {
    if (groups.at(-1)?.path !== step.path) groups.push({ path: step.path, first: index, steps: [] });
    groups.at(-1).steps.push({ step, index });
  });
  return groups;
}
/** Draws the code of one step: the lines that run, lit, with a few lines around them, and what the step adds in words. Called by {@link drawCodeStepTour}. @example drawStepCode(step, 0, read) */
function drawStepCode(step, index, read) {
  const { shown } = read.sourceOf(step.path), endLine = step.endLine ?? step.line;
  let first = Math.max(1, step.line - CODE_LIMITS.around), last = Math.min(shown.length, endLine + CODE_LIMITS.around);
  // An empty line at the edge shows nothing.
  while (first < step.line && !shown[first - 1].trim()) first += 1;
  while (last > endLine && !shown[last - 1].trim()) last -= 1;
  const lines = shownLinesOf(shown, first, last);
  const isRunning = number => number >= step.line && number <= endLine;
  return element('div', { class: 'xp-panel', 'data-panel': index, hidden: index > 0 || undefined },
    element('p', { class: 'xp-at' }, placeLink(read, step)),
    codeOf(lines, number => ({ class: isRunning(number) ? 'xp-line xp-lit' : 'xp-line' })),
    step.text === undefined ? undefined : element('p', {}, step.text),
    reasoningOf(step));
}
/** Draws a Code Step Tour: the files with their steps on the left, an arrow between the acting parts for each step, and below the code of one step. Called by {@link drawFigure}. @example drawCodeStepTour(record, read) */
function drawCodeStepTour({ parts, steps }, read) {
  const columnOf = id => parts.findIndex(part => part.id === id), labelOf = id => parts[columnOf(id)].label;
  const drawnStep = ({ step, index }) => element('li', { class: index ? 'xp-step' : 'xp-step xp-lit', 'data-step': index },
    element('span', { class: 'xp-press xp-row', 'data-press': true, 'data-go': index },
      element('span', { class: 'xp-words' }, markOf(index), ' ', element('span', {}, step.label, step.inferred === undefined ? undefined : element('i', {}, ' reasoning'), element('span', { class: 'xp-line-number' }, ` :${step.line}`))),
      element('span', { class: `xp-lanes xp-from-${columnOf(step.from)} xp-to-${columnOf(step.to)}${arrowClassOf(columnOf(step.from), columnOf(step.to))}` }, element('span', { class: 'xp-arrow' }), element('span', { class: 'sr-only' }, step.from === step.to ? ` in ${labelOf(step.from)}` : ` ${labelOf(step.from)} to ${labelOf(step.to)}`))));
  return [
    element('div', { class: `xp-tour xp-parts-${parts.length}` },
      element('div', { class: 'xp-row xp-heads' }, element('span', {}), element('span', { class: 'xp-names' }, parts.map(part => placeLink(read, part, wrappable(part.label, WHOLE_PART))))),
      element('ol', {}, fileGroupsOf(steps).map(group => element('li', {},
        element('span', { class: 'xp-press xp-row xp-file', 'data-press': true, 'data-go': group.first }, element('span', {}, wrappable(group.path)), element('span', { class: 'xp-lanes' })),
        element('ol', {}, group.steps.map(drawnStep)))))),
    element('p', { class: 'xp-bar', 'data-control': true, hidden: true },
      element('button', { type: 'button', 'data-move': -1 }, 'Back'), element('button', { type: 'button', 'data-move': 1 }, 'Next'),
      element('span', { 'data-count': true }, `Step 1 of ${steps.length}`)),
    element('div', { class: 'xp-panels' }, steps.map((step, index) => drawStepCode(step, index, read))),
  ];
}
/** The class of an arrow that points back or stays in its part. Called by {@link drawCodeStepTour}. @example arrowClassOf(2, 0) // => ' xp-back' */
const arrowClassOf = (from, to) => from === to ? ' xp-inside' : from > to ? ' xp-back' : '';

// ---- The kinds ----

/** The fields of a cited line. */
const CITED_FIELDS = { path: textOf(TEXT_LIMITS.path), line: lineNumber, has: textOf(TEXT_LIMITS.piece) };
/** What an item says beyond its cited line. */
const INFERRED_FIELD = { inferred: optional(textOf(TEXT_LIMITS.inferred)) };
/** The fields of every record. */
const COMMON_FIELDS = { id: identifier, kind: textOf(TEXT_LIMITS.title), title: textOf(TEXT_LIMITS.title), point: textOf(TEXT_LIMITS.point) };
/** Every kind this version draws, by its name on the Explainer Pattern page: its own fields, the check of what they say together, the drawing, and the texts that are explanation. */
const KINDS = new Map([
  ['decision-table', {
    fields: {
      conditions: listOf(1, 4, { id: identifier, label: textOf(TEXT_LIMITS.condition), ...CITED_FIELDS }),
      rows: listOf(2, 16, { when: answers, result: textOf(TEXT_LIMITS.result), ...CITED_FIELDS, ...INFERRED_FIELD }),
    },
    check: checkDecisionTable, draw: drawDecisionTable, explanationOf: ({ rows }) => rows.map(row => row.result),
  }],
  ['code-step-tour', {
    fields: {
      parts: listOf(2, 6, { id: identifier, label: textOf(TEXT_LIMITS.part), ...CITED_FIELDS }),
      steps: listOf(2, 12, { from: identifier, to: identifier, label: textOf(TEXT_LIMITS.step), ...CITED_FIELDS, endLine: optional(lineNumber), text: optional(textOf(TEXT_LIMITS.note)), ...INFERRED_FIELD }),
    },
    check: checkCodeStepTour, draw: drawCodeStepTour, explanationOf: ({ steps }) => steps.map(step => step.text),
  }],
  ['numbered-callouts', {
    fields: {
      code: objectOf({ path: textOf(TEXT_LIMITS.path), line: lineNumber, endLine: lineNumber }),
      callouts: listOf(3, 6, { line: lineNumber, has: textOf(TEXT_LIMITS.piece), text: textOf(TEXT_LIMITS.note), ...INFERRED_FIELD }),
    },
    check: checkNumberedCallouts, draw: drawNumberedCallouts, explanationOf: ({ callouts }) => callouts.map(callout => callout.text),
  }],
]);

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
/** What a figure shows while its controls do not run: in a reader that does not know this script. */
const STILL_FIGURE = 'To operate this figure, open this Wiki with the newest Codebook.';
/** The end of an operable figure: the sentence for a page without its script, and the place where the script says what is shown now. Called by {@link renderWikiExplainers}. @example drawnEnd() */
const drawnEnd = () => [element('p', { class: 'xp-still' }, STILL_FIGURE), element('p', { class: 'sr-only', 'data-said': true, 'aria-live': 'polite' })];

// ---- A page's records ----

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
 * Checks one record and draws it.
 * Called by {@link renderWikiExplainers} for each record of a page.
 * @param record - The record as the chat wrote it.
 * @param version - The version its field carries.
 * @param read - How to read a cited file (`sourceOf`) and address a line (`hrefOf`).
 * @returns `figure` for a record that is drawn, or `problems` that name each place to correct.
 * @example readRecord({ kind: 'quiz' }, 1, read).problems[0] // => 'kind: “quiz” is no kind this Codebook draws; it draws decision-table, code-step-tour, numbered-callouts.'
 */
function readRecord(record, version, read) {
  const report = createReport(), kind = KINDS.get(record.kind);
  if (kind) checkFields(record, { ...COMMON_FIELDS, ...kind.fields }, '', report);
  else report.addUnknown('kind', `${typeof record.kind === 'string' ? `“${excerptOf(record.kind)}”` : 'this'} is no kind this Codebook draws; it draws ${[...KINDS.keys()].join(', ')}.`);
  if (isFromNewerCodebook(version, report)) return { figure: drawNotice(record), problems: [] };
  // What the fields say together is read only once each has its form.
  if (!report.problems.length) kind.check(record, read, report);
  if (report.problems.length) return { problems: report.problems };
  return { figure: drawFigure(record, record.kind, [...kind.draw(record, read), ...drawnEnd()]), problems: [] };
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
/** Checks that each record has one slot of its own and each slot its record, with the reading of slots diagrams have too. Called by {@link renderWikiExplainers}. @returns The sentences of what is wrong. @example slotProblemsOf('<figure data-codebook-explainer="open"></figure>', []) // => ['the slot “open” has no record in explainers.records.'] */
function slotProblemsOf(contentHtml, ids) {
  const { ids: slotIds, hasCommentedSlot, attributeCount } = figureSlotsOf(contentHtml, EXPLAINER_SLOT), contentIds = [...contentIdsOf(contentHtml)];
  const problems = [];
  if (hasCommentedSlot) problems.push('a slot stands inside an HTML comment, where no reader sees its figure.');
  if (attributeCount !== slotIds.length) problems.push(`an element with ${EXPLAINER_SLOT} is no empty <figure ${EXPLAINER_SLOT}="ID"></figure>.`);
  for (const id of new Set(ids)) problems.push(...placeProblemsOf(id, { slotIds, ids, contentIds }).map(sentence => `“${id}” ${sentence}`));
  for (const slot of new Set(slotIds)) if (!ids.includes(slot)) problems.push(`the slot “${slot}” has no record in explainers.records.`);
  return problems;
}
/** Reads the records of a page's `explainers` field after checking the field's own form and bounds; a page without the field has none. Called by {@link renderWikiExplainers}. @throws When the field is no `{ version, records }`, or holds more than {@link PAGE_LIMITS}. @example recordsOf({ version: 1, records: [] }) // => { version: 1, records: [] } */
function recordsOf(explainers) {
  if (explainers === undefined) return { version: EXPLAINER_VERSION, records: [] };
  if (!isRecord(explainers) || !Number.isSafeInteger(explainers.version) || explainers.version < 1 || !Array.isArray(explainers.records)) throw new Error(`explainers must be { "version": ${EXPLAINER_VERSION}, "records": [ … ] }.`);
  const { version, records } = explainers;
  if (records.length > PAGE_LIMITS.records) throw new Error(`a page holds at most ${PAGE_LIMITS.records} figures; this one has ${records.length}.`);
  if (JSON.stringify(records).length > PAGE_LIMITS.characters) throw new Error(`the records of a page hold at most ${PAGE_LIMITS.characters} characters; write shorter texts or split the page.`);
  if (!records.every(record => isRecord(record) && typeof record.id === 'string' && IDENTIFIER.test(record.id))) throw new Error('every record needs an id that starts with a letter and holds only letters, digits, “-” or “_”, at most 48.');
  return { version, records };
}
/**
 * Draws the Explainer Patterns of a page into their slots.
 *
 * Every record is checked and every cited line read before anything is printed, and one refusal names every place to correct. A record this version cannot know ({@link isFromNewerCodebook}) keeps its place with a notice.
 * Called by `render-wiki.mjs` for each page, before its diagrams are drawn.
 *
 * @param page - The page's `contentHtml` with its slots, and its `explainers` field, if any.
 * @param read - How to read a cited file: `sourceOf(path)` answers `{ raw, shown }`, its lines as they are and as they may be shown, or undefined for a file outside the index; `hrefOf(path, line)` answers the address of a line.
 * @returns The content with its figures, and whether it has one, so a page without figures gets no style and no script.
 * @throws Naming each place that is wrong and, for a cited line, the right one.
 * @example
 * renderWikiExplainers({ contentHtml: '<p>Text</p>' }, read) // => { contentHtml: '<p>Text</p>', hasFigures: false }
 */
export function renderWikiExplainers({ contentHtml, explainers }, read) {
  const { version, records } = recordsOf(explainers);
  const problems = slotProblemsOf(contentHtml, records.map(({ id }) => id)), figures = new Map();
  let elements = 0;
  for (const record of records) {
    const { figure, problems: found } = readRecord(record, version, read);
    problems.push(...found.map(sentence => `“${record.id}” ${sentence}`));
    if (figure) { elements += elementCountOf(figure); figures.set(record.id, printed(figure)); }
  }
  if (elements > PAGE_LIMITS.elements) problems.push(`the figures of this page need ${elements} elements; at most ${PAGE_LIMITS.elements} fit. Move some to another page.`);
  if (problems.length) throw new Error(`${problems.length} ${problems.length === 1 ? 'place' : 'places'} in the figures (explainers) must be corrected:\n${problems.slice(0, NAMED_PROBLEMS).map(sentence => `- ${sentence}`).join('\n')}${problems.length > NAMED_PROBLEMS ? `\n- and ${problems.length - NAMED_PROBLEMS} more` : ''}`);
  return { contentHtml: withFilledSlots(contentHtml, EXPLAINER_SLOT, figures), hasFigures: records.length > 0 };
}
/** The source paths a page's records name, also those of a kind this version does not draw, for the coverage rule and for reading the files first. Called by `render-wiki.mjs`. @example explainerPathsOf({ explainers: { version: 1, records: [{ code: { path: 'a.ts' } }] } }) // => ['a.ts'] */
export const explainerPathsOf = page => (Array.isArray(page.explainers?.records) ? page.explainers.records : []).filter(isRecord)
  .flatMap(record => Object.values(record).flat()).filter(isRecord).map(({ path }) => path).filter(path => typeof path === 'string');
/** The sentences of a page's figures that explain, for the depth rule: each figure's answer and the words of its rows, steps and callouts, never quoted code. Called by `render-wiki.mjs` once the page is drawn. @example explainerSentencesOf({}) // => [] */
export const explainerSentencesOf = page => (page.explainers?.records ?? []).filter(({ kind }) => KINDS.has(kind))
  .flatMap(record => [record.point, ...KINDS.get(record.kind).explanationOf(record)]).filter(text => text !== undefined);

// ---- The page script: it operates what is printed and builds nothing from a text ----

/** Lists every combination of yes and no for a number of conditions. Called by {@link checkEveryCombination} and, in a page, by {@link isWholeTable}. @example combinationsOf(1) // => ['y', 'n'] */
function combinationsOf(count) {
  let combinations = [''];
  for (let index = 0; index < count; index += 1) combinations = combinations.flatMap(start => [`${start}y`, `${start}n`]);
  return combinations;
}
/** Whether a row's answers fit the chosen ones; `-` fits both. Called by {@link checkEveryCombination} and, in a page, by {@link operateDecisionTable}. @example fitsAnswers('y-', 'yn') // => true */
function fitsAnswers(row, chosen) {
  return [...row].every((answer, index) => answer === '-' || answer === chosen[index]);
}
/** Whether a printed table is one the script may operate: 1 to 4 conditions and exactly one row for every combination, as the publisher checked it before it printed it. Called by {@link operateDecisionTable}. @example isWholeTable(1, ['y', 'n']) // => true */
function isWholeTable(count, rows) {
  if (count < 1 || count > 4 || !rows.every(row => row.length === count && /^[yn-]+$/.test(row))) return false;
  return combinationsOf(count).every(combination => rows.filter(row => fitsAnswers(row, combination)).length === 1);
}
/** Whether printed parts carry the numbers 0, 1, 2 … in order, so a press always finds its part. Called by {@link operateCallouts} and {@link operateTour}. @example isCounted([part], 'step') */
function isCounted(parts, name) {
  return parts.length > 0 && parts.every((part, index) => part.dataset[name] === String(index));
}
/** Turns a printed text into a button that holds the same nodes: without the script it stays a text, so a page has no dead button. Called by {@link operateCallouts} and {@link operateTour}. @returns The button. @example toButton(document.querySelector('[data-press]')) */
function toButton(text) {
  const button = text.ownerDocument.createElement('button');
  button.type = 'button';
  button.className = text.className;
  button.dataset.go = text.dataset.go;
  button.append(...text.childNodes);
  text.replaceWith(button);
  return button;
}
/** Lights the row of a Decision Table that fits the chosen conditions. Called by {@link startExplainers}. @returns Whether the printed table is one the script may operate. @example operateDecisionTable(figure) // => true */
function operateDecisionTable(figure) {
  const buttons = [...figure.querySelectorAll('button[data-condition]')], rows = [...figure.querySelectorAll('tr[data-when]')];
  const answers = rows.map(row => row.dataset.when);
  if (!isWholeTable(buttons.length, answers)) return false;
  let chosen = answers[0].replaceAll('-', 'y');
  const show = () => {
    buttons.forEach((button, index) => { button.lastElementChild.textContent = chosen[index] === 'y' ? 'yes' : 'no'; });
    rows.forEach((row, index) => row.classList.toggle('xp-lit', fitsAnswers(answers[index], chosen)));
  };
  buttons.forEach((button, index) => button.addEventListener('click', () => {
    chosen = chosen.slice(0, index) + (chosen[index] === 'y' ? 'n' : 'y') + chosen.slice(index + 1);
    show();
    figure.querySelector('[data-said]').textContent = figure.querySelector('tr.xp-lit').cells[buttons.length].textContent;
  }));
  show();
  return true;
}
/** Lights the line of the callout a learner presses; a second press puts it out. Called by {@link startExplainers}. @returns Whether the printed figure is one the script may operate. @example operateCallouts(figure) // => true */
function operateCallouts(figure) {
  const texts = [...figure.querySelectorAll('[data-press]')], lines = [...figure.querySelectorAll('[data-note]')];
  if (!isCounted(texts, 'go') || !isCounted(lines, 'note') || texts.length !== lines.length) return false;
  const buttons = texts.map(toButton);
  let chosen = -1;
  const show = () => buttons.forEach((button, index) => {
    button.setAttribute('aria-pressed', String(index === chosen));
    lines[index].classList.toggle('xp-lit', index === chosen);
  });
  buttons.forEach((button, index) => button.addEventListener('click', () => {
    chosen = chosen === index ? -1 : index;
    show();
    figure.querySelector('[data-said]').textContent = chosen === -1 ? 'No line is lit.' : `Line ${lines[index].dataset.line} is lit.`;
  }));
  show();
  return true;
}
/** Walks a Code Step Tour: Back and Next move one step, a file or a step is chosen by pressing it. Called by {@link startExplainers}. @returns Whether the printed figure is one the script may operate. @example operateTour(figure) // => true */
function operateTour(figure) {
  const steps = [...figure.querySelectorAll('[data-step]')], panels = [...figure.querySelectorAll('[data-panel]')];
  const isTarget = text => Number(text.dataset.go) in steps;
  const texts = [...figure.querySelectorAll('[data-press]')], moves = [...figure.querySelectorAll('button[data-move]')];
  if (!isCounted(steps, 'step') || !isCounted(panels, 'panel') || steps.length !== panels.length || !texts.every(isTarget)) return false;
  let current = 0;
  const show = () => {
    steps.forEach((step, index) => {
      step.classList.toggle('xp-lit', index === current);
      step.classList.toggle('xp-ahead', index > current);
      if (index === current) step.firstElementChild.setAttribute('aria-current', 'step');
      else step.firstElementChild.removeAttribute('aria-current');
      panels[index].hidden = index !== current;
    });
    // The end keeps the keyboard's place: a disabled button would lose it.
    for (const button of moves) button.setAttribute('aria-disabled', String(!(current + Number(button.dataset.move) in steps)));
    figure.querySelector('[data-count]').textContent = `Step ${current + 1} of ${steps.length}`;
  };
  const go = index => {
    if (!(index in steps)) return;
    current = index;
    show();
    const [words, between] = ['.xp-words > span', '.sr-only'].map(part => steps[current].querySelector(part));
    figure.querySelector('[data-said]').textContent = `Step ${current + 1} of ${steps.length}: ${words.firstChild.data},${between.textContent}`;
  };
  for (const button of texts.map(toButton)) button.addEventListener('click', () => go(Number(button.dataset.go)));
  for (const button of moves) button.addEventListener('click', () => go(current + Number(button.dataset.move)));
  show();
  return true;
}
/**
 * Makes the figures of a page operable. A figure is taken over only when what is printed has the form its kind needs, read again here; any other figure stays as printed and readable.
 * Runs once at the end of a page that has figures, as the last line of {@link explainerScript}.
 * @param root - The document.
 * @example startExplainers(document)
 */
function startExplainers(root) {
  const operate = new Map([['decision-table', operateDecisionTable], ['numbered-callouts', operateCallouts], ['code-step-tour', operateTour]]);
  for (const figure of root.querySelectorAll('figure[data-explainer]')) {
    const start = operate.get(figure.dataset.explainer);
    if (!start || !start(figure)) continue;
    figure.dataset.live = '';
    for (const control of figure.querySelectorAll('[data-control]')) control.hidden = false;
  }
}
/** Every function of the page script, each written so that it needs only the others of this list and the page. */
const PAGE_FUNCTIONS = [combinationsOf, fitsAnswers, isWholeTable, isCounted, toButton, operateDecisionTable, operateCallouts, operateTour, startExplainers];
/**
 * Writes the script a page with figures carries after the shell's own.
 *
 * The page's policy names it by its hash, and so does the reader's list `WIKI_FIGURE_SCRIPT_HASHES`: a change here needs its new hash there. A script found unsafe later is taken off that list; its pages then show each figure's first state, and the next update prints them with the current script.
 * Called by `render-wiki.mjs`. Line ends are LF, as a browser reads them before it hashes the script, also from a checkout with CRLF.
 * @returns The script's text.
 * @example explainerScript().startsWith("(function () {\n'use strict';") // => true
 */
export const explainerScript = () => `(function () {\n'use strict';\n${PAGE_FUNCTIONS.map(String).join('\n')}\nstartExplainers(document);\n})();`.replace(/\r\n?/g, '\n');
/** The style of the figures, in the colours, sizes and spacing of the Wiki's shell: one accent, for what is chosen now, and no motion. Printed only into a page with figures. No rule needs a style attribute, which the Study's policy refuses. */
export const EXPLAINER_STYLES = `
.codebook-explainer{--lit:color-mix(in srgb,var(--link) 14%,transparent);container-type:inline-size;margin:1.5rem 0;padding:.8rem 0 .9rem;border-block:1px solid var(--border);font-size:.875rem}
.wiki-article .codebook-explainer p{margin:.35rem 0}.codebook-explainer figcaption{font-size:1rem;margin-bottom:.6rem}.codebook-explainer figcaption p{margin:.1rem 0 0}
.xp-at{font-size:.75rem;font-weight:400;overflow-wrap:break-word}.xp-why{display:block;margin-top:.15rem;font-size:.8rem;color:var(--muted)}.xp-still{font-size:.75rem;color:var(--muted)}[data-live] .xp-still{display:none}
.xp-mark{flex:none;display:inline-block;min-width:1.2rem;border-radius:.6rem;background:var(--panel-2);color:var(--text);font:600 .7rem/1.2rem system-ui,sans-serif;text-align:center}
.xp-scroll{overflow-x:auto}.wiki-article .codebook-explainer table{font-size:.875rem}.wiki-article .codebook-explainer :is(th,td){padding:.4rem .6rem;vertical-align:top}.codebook-explainer th .xp-at,.codebook-explainer td .xp-at{display:block}.codebook-explainer td code{white-space:pre-wrap;overflow-wrap:anywhere}.codebook-explainer td:last-child{min-width:11rem}
.xp-try td{color:var(--muted);font-size:.8rem}.xp-try button{min-width:3.2rem;color:var(--text)}
.codebook-explainer .xp-lit{background:var(--lit)}.codebook-explainer tr.xp-lit td:first-child,.codebook-explainer .xp-line.xp-lit{box-shadow:inset 3px 0 var(--link)}
.codebook-explainer .xp-code{margin:.3rem 0 0;padding:.4rem 0}.xp-code code{display:block}.xp-line{display:block;position:relative;padding:0 .7rem 0 3.3rem;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2}.xp-line::before{content:attr(data-line);position:absolute;left:0;width:2.5rem;text-align:right;color:var(--muted)}.xp-panel .xp-line:not(.xp-lit){color:var(--muted)}
.xp-pair .xp-line{padding-left:4.6rem}.xp-pair .xp-line::before{left:1.3rem}.xp-pair .xp-mark{border:1px solid var(--border);line-height:1.1rem;background:var(--panel)}.xp-line .xp-mark{position:absolute;left:.5rem;top:.05rem;min-width:1rem;font-size:.625rem;line-height:.95rem}
.xp-line.xp-lit .xp-mark,[aria-pressed=true] .xp-mark,.xp-step.xp-lit .xp-mark{background:var(--link);border-color:var(--link);color:var(--bg)}
.wiki-article .codebook-explainer ol{list-style:none;margin:0;padding:0}.wiki-article .codebook-explainer .xp-notes{margin-top:.5rem}.xp-notes li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:0 .8rem;align-items:baseline;padding:.1rem 0}.xp-notes .xp-why{margin:0 0 0 1.8rem}
.xp-press{display:flex;gap:.6rem;align-items:baseline}button.xp-press{width:100%;padding:.15rem 0;border:0;border-radius:4px;background:none;text-align:left}button.xp-press:hover{background:var(--panel-2)}
.xp-parts-2{--parts:2}.xp-parts-3{--parts:3}.xp-parts-4{--parts:4}.xp-parts-5{--parts:5}.xp-parts-6{--parts:6}
.xp-from-0{--from:0}.xp-from-1{--from:1}.xp-from-2{--from:2}.xp-from-3{--from:3}.xp-from-4{--from:4}.xp-from-5{--from:5}.xp-to-0{--to:0}.xp-to-1{--to:1}.xp-to-2{--to:2}.xp-to-3{--to:3}.xp-to-4{--to:4}.xp-to-5{--to:5}
.codebook-explainer .xp-row{display:grid;grid-template-columns:minmax(0,17rem) minmax(0,1fr);gap:0;align-items:stretch;padding:0}.xp-names{display:grid;grid-template-columns:repeat(var(--parts),minmax(0,1fr));align-items:end;text-align:center;font-size:.8rem;line-height:1.25}.xp-names a{padding:0 .2rem .3rem;overflow-wrap:anywhere}
.codebook-explainer .xp-file{font-size:.75rem;color:var(--muted)}.xp-file>:first-child{padding:.3rem 0 .05rem;overflow-wrap:anywhere}.xp-words{display:flex;gap:.6rem;align-items:baseline;padding:.1rem .5rem}.xp-line-number,.xp-words i{font-size:.75rem;color:var(--muted)}
.xp-lanes{position:relative;background:repeating-linear-gradient(to right,transparent 0 calc(50%/var(--parts) - .5px),var(--border) 0 calc(50%/var(--parts) + .5px),transparent 0 calc(100%/var(--parts)))}.xp-arrow{--ink:var(--muted);position:absolute;top:calc(50% - 1px);left:calc((min(var(--from),var(--to)) + .5)*100%/var(--parts));width:calc((max(var(--from),var(--to)) - min(var(--from),var(--to)))*100%/var(--parts));border-top:2px solid var(--ink)}.xp-arrow::after{content:"";position:absolute;right:0;top:-6px;border:5px solid transparent;border-left:8px solid var(--ink);border-right:0}.xp-back .xp-arrow::after{right:auto;left:0;border-right:8px solid var(--ink);border-left:0}
.xp-inside .xp-arrow{width:10px;height:10px;margin:-4px 0 0 -5px;border:2px solid var(--ink);border-radius:50%;background:var(--bg)}.xp-inside .xp-arrow::after{content:none}
.xp-step.xp-lit .xp-arrow{--ink:var(--link)}.xp-ahead .xp-arrow{--ink:var(--border)}.xp-ahead .xp-words{color:var(--muted)}
.xp-bar{display:flex;gap:.5rem;align-items:center}.xp-bar [aria-disabled=true]{color:var(--muted);cursor:default}.xp-panels{display:grid}[data-live] .xp-panel{grid-area:1/1;min-width:0}[data-live] .xp-panel[hidden]{display:block!important;visibility:hidden}
@container (max-width:36rem){.codebook-explainer .xp-row{grid-template-columns:minmax(0,11rem) minmax(0,1fr)}.xp-names{font-size:.7rem}.xp-names a{padding-inline:0}}@container (min-width:40rem){.xp-pair:not(.xp-long){display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:1.2rem}}@container (min-width:60rem){.xp-pair.xp-long{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:1.2rem}}
`.trim();
