/**
 * The family of Explainer Patterns that help to read code: Linked Highlighting, Pseudocode, Details on Demand, Variable Level of Detail, Type Expansion, Faded Worked Example and Railroad Diagram.
 *
 * The chat chooses lines and writes words; Codebook takes the rest from the source: which lines no step names, what shows at which level of detail, which fields a type has in the end, which other pieces an answer is chosen from. A Railroad Diagram is the one kind whose content is written, as a short grammar beside the lines that define it, so Codebook compares it with the regular expression there, and asks for a “Reasoning” where nothing can prove it.
 * The page script changes attributes of what is printed and builds nothing from a text. Everything a reader can open is printed open, and the script closes it, so a page without the script loses no word.
 * Listed in `explainer-families.mjs`.
 */
import { comparedWith } from './explainer-expressions.mjs';
import { ANY_NUMBER, checkCitation, checkRange, CITED_FIELDS, CODE_LIMITS, codeOf, cutNote, drawnEnd, element, elementWith, excerptOf, holdsParts, identifier, INFERRED_FIELD, isCounted, lineNumber, listForm, listOf, markOf, objectOf, optional, pageScriptOf, placeLink, reasoningOf, shownLinesOf, squeezed, TEXT_LIMITS, textOf, toButton, wrappable } from './explainer-kit.mjs';
import { indexedOf, manifestsOf } from './explainer-structure.mjs';

/**
 * Bounds of this family. Its texts have those of every figure ({@link TEXT_LIMITS}).
 * - `rows`, `depth`, `type`, `lookUps`: what a Type Expansion opens, how deep types stand in each other, the characters shown of a written type, and the names looked up. Types can name each other without an end; what is not opened stays a name.
 * - `grammar`, `sample`, `nodes`: the characters of a rule and of a text to try, and the parts of all rules, for which one figure has room.
 * - `work`, `endless`: the steps one try of a text may take, so that no grammar stops the page, and the number that stands for “any number of times”.
 */
const READ_LIMITS = { rows: 150, depth: 4, type: 240, lookUps: 5_000, grammar: 240, sample: 120, nodes: 80, work: 20_000, endless: 1_000_000 };
/** Draws an element of this family: the ones every figure has, a field to type in and the tracks of a Railroad Diagram. */
const draw = elementWith(['g', 'input', 'label', 'path', 'rect', 'svg', 'text'], [
  'aria-pressed', 'autocomplete', 'd', 'data-answer', 'data-blank', 'data-from', 'data-gap', 'data-level', 'data-lit-by', 'data-only', 'data-option', 'data-reason', 'data-right', 'data-rules', 'data-says', 'data-text', 'data-verdict', 'data-way',
  'height', 'maxlength', 'rx', 'spellcheck', 'text-anchor', 'viewBox', 'width', 'x', 'y',
]);
/** The fields of the piece of code a figure shows. */
const SHOWN_CODE = objectOf({ path: textOf(TEXT_LIMITS.path), line: lineNumber, endLine: lineNumber });

/** Checks the piece of code a figure shows, and answers its file. Called by the kinds that show one. @param most - The most lines, for a figure that shows all of them at once; the others fold what the reader did not ask for. @returns The file's lines, or undefined when it cannot be shown. @example checkShownCode({ path: 'a.ts', line: 1, endLine: 9 }, ANY_NUMBER, read, report) */
function checkShownCode(code, most, read, report) {
  const source = read.sourceOf(code.path);
  if (!source) return void report.add('code.path', `“${excerptOf(code.path)}” is no file of the source index (includedSources).`);
  const known = report.problems.length;
  checkRange(code, 'code', { lineCount: source.shown.length, most }, report);
  return report.problems.length === known ? source : undefined;
}

// ---- Words of a text that belong to something: Linked Highlighting and Details on Demand ----

/** Finds every place of some words in a text. Called by {@link checkWords} and {@link cutByWords}. @example placesOfWords('a cat, a dog', 'a ') // => [0, 7] */
function placesOfWords(text, words) {
  const places = [];
  for (let at = text.indexOf(words); at !== -1; at = text.indexOf(words, at + 1)) places.push(at);
  return places;
}
/** Checks that the words of each item stand once in the text and touch no other's. Called by the check of a kind with a text whose words can be pressed. @example checkWords('Only a guest rings.', [{ words: 'visitor' }], 'links', report) // notes "links[0].words: does not stand in text; copy the words as they stand there." */
function checkWords(text, items, place, report) {
  const taken = [];
  items.forEach(({ words }, index) => {
    const places = placesOfWords(text, words), at = `${place}[${index}].words`;
    if (!places.length) return report.add(at, 'does not stand in text; copy the words as they stand there.');
    if (places.length > 1) return report.add(at, `stands ${places.length} times in text; copy more words around it, so that it names one place.`);
    const start = places[0], end = start + words.length, other = taken.find(one => start < one.end && end > one.start);
    if (other) report.add(at, `overlaps the words of ${place}[${other.index}]; each word belongs to one of them.`);
    taken.push({ start, end, index });
  });
}
/** Cuts a text at the words of its items, in the order of the text. Called by the drawing of a kind with such a text. @returns The texts between, as they are, and `{ words, index }` for each item. @example cutByWords('Only a guest rings.', [{ words: 'a guest' }]) // => ['Only ', { words: 'a guest', index: 0 }, ' rings.'] */
function cutByWords(text, items) {
  const parts = [];
  let read = 0;
  for (const { start, index } of items.map(({ words }, at) => ({ start: text.indexOf(words), index: at })).toSorted((one, other) => one.start - other.start)) {
    parts.push(text.slice(read, start), { words: items[index].words, index });
    read = start + items[index].words.length;
  }
  return [...parts, text.slice(read)].filter(part => part !== '');
}
/** The places of the items in the order in which the text names them, so the numbers of what is pressed count up in the page. Called by the drawing of a kind with such a text. @example orderInText('b a', [{ words: 'a' }, { words: 'b' }]) // => [1, 0] */
const orderInText = (text, items) => items.map((_item, index) => index).toSorted((one, other) => text.indexOf(items[one].words) - text.indexOf(items[other].words));

// ---- Linked Highlighting ----

/** Finds the places of a piece in a shown line, whatever white space is between its words: whole words where any stands so, else every place. Called by {@link pieceIn}. @example piecePlacesIn('30 9 * * 1-5', '*') // => [{ start: 5, end: 6 }, { start: 7, end: 8 }] */
function piecePlacesIn(line, piece) {
  const words = piece.trim().split(/\s+/).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  const places = [...line.matchAll(new RegExp(`(?=(${words}))`, 'g'))].map(({ index, 1: found }) => ({ start: index, end: index + found.length }));
  const isWhole = ({ start, end }) => !(/^\w/.test(line.slice(start)) && /\w$/.test(line.slice(0, start))) && !(/\w$/.test(line.slice(0, end)) && /^\w/.test(line.slice(end)));
  const whole = places.filter(isWhole);
  return whole.length ? whole : places;
}
/** The lines a Linked Highlighting shows, a long one cut around its first linked piece. Called by {@link checkLinkedHighlighting} and {@link drawLinkedHighlighting}. @example linkedLinesOf(record, source) // => [{ number: 4, text: 'if (tries < 3)' }] */
const linkedLinesOf = ({ code, links }, { shown }) => shownLinesOf(shown, code.line, code.endLine, links.flatMap(({ pieces }) => pieces));
/** Finds one linked piece in the shown lines, or says why it cannot be shown. Called by {@link checkLinkedHighlighting} and {@link drawLinkedHighlighting}. @returns `place`, or `problem` with the field it belongs to. @example pieceIn(lines, { line: 4, has: '3' }) // => { place: { start: 12, end: 13 } } */
function pieceIn(lines, { line, has, nth }) {
  const shown = lines.find(({ number }) => number === line);
  if (!shown) return { problem: ['line', `lies outside the shown lines ${lines[0].number} to ${lines.at(-1).number}.`] };
  const places = piecePlacesIn(shown.text, has);
  if (!places.length) return { problem: ['has', `does not stand on line ${line} as the figure shows it, which is “${excerptOf(shown.text.trim())}”.`] };
  if (nth === undefined && places.length > 1) return { problem: ['has', `stands ${places.length} times on line ${line}; copy more of the line, or say with nth which one from the left.`] };
  if (nth > places.length) return { problem: ['nth', `line ${line} holds the piece only ${places.length === 1 ? 'once' : `${places.length} times`}.`] };
  return { place: places[(nth ?? 1) - 1] };
}
/** Checks what the fields of a Linked Highlighting say together. Called once every field has its form. @example checkLinkedHighlighting(record, read, report) */
function checkLinkedHighlighting(record, read, report) {
  const source = checkShownCode(record.code, CODE_LIMITS.shown, read, report);
  checkWords(record.text, record.links, 'links', report);
  if (!source) return;
  const lines = linkedLinesOf(record, source);
  record.links.forEach(({ pieces }, index) => pieces.forEach((piece, at) => {
    const { problem } = pieceIn(lines, piece);
    if (problem) report.add(`links[${index}].pieces[${at}].${problem[0]}`, problem[1]);
  }));
}
/** Cuts a line of code where a linked piece begins or ends, and tells for each part the links it belongs to, the one with the shortest piece first. Called by {@link drawLinkedHighlighting}. @example linkedPartsOf('a < 3', [{ start: 4, end: 5, link: 0 }]) // => [{ text: 'a < ', links: [] }, { text: '3', links: [0] }] */
function linkedPartsOf(text, places) {
  const cuts = [...new Set([0, text.length, ...places.flatMap(({ start, end }) => [start, end])])].toSorted((one, other) => one - other);
  return cuts.slice(1).map((end, index) => {
    const holding = places.filter(place => place.start <= cuts[index] && place.end >= end).toSorted((one, other) => (one.end - one.start) - (other.end - other.start));
    return { text: text.slice(cuts[index], end), links: [...new Set(holding.map(({ link }) => link))] };
  });
}
/** The class of a part that is lit in the first state: the first link shows how the figure works. Called by the drawing of the kinds with links. @example litFirst('xr-word', true) // => 'xr-word xp-lit' */
const litFirst = (name, isFirst) => isFirst ? `${name} xp-lit` : name;
/** Draws a Linked Highlighting: the explanation with its words marked, the code with its pieces marked, and for a page without the script the list of what belongs together. Called for its records. @example drawLinkedHighlighting(record, read) */
function drawLinkedHighlighting(record, read) {
  const { text, code, links } = record, order = orderInText(text, links), lines = linkedLinesOf(record, read.sourceOf(code.path));
  const places = links.flatMap(({ pieces }, link) => pieces.map(piece => ({ ...pieceIn(lines, piece).place, line: piece.line, link: order.indexOf(link) })));
  const saysOf = ({ pieces }) => pieces.map(({ line, has }) => `${has} on line ${line}`).join(', ');
  const drawnPart = ({ text: part, links: held }) => held.length ? draw('span', { class: litFirst('xr-piece', held.includes(0)), 'data-lit-by': held.join(' ') }, part) : part;
  return [
    element('p', { class: 'xr-told' }, cutByWords(text, links).map(part => typeof part === 'string' ? part : draw('span', { class: litFirst('xr-word', order[0] === part.index), 'data-press': true, 'data-go': order.indexOf(part.index), 'data-says': `${part.words}: ${saysOf(links[part.index])}.` }, part.words))),
    links.filter(({ inferred }) => inferred !== undefined).map(link => element('p', { class: 'xr-linked-why' }, `${link.words}:`, reasoningOf(link))),
    element('p', { class: 'xp-at' }, placeLink(read, code)),
    element('pre', { class: 'xp-code' }, element('code', {}, lines.map(line => element('span', { class: 'xp-line', 'data-line': line.number },
      linkedPartsOf(line.text, places.filter(place => place.line === line.number)).map(drawnPart), cutNote(line), '\n')))),
    element('ol', { class: 'xp-still' }, order.map(index => element('li', {}, `${links[index].words}: `, element('code', {}, links[index].pieces.map(({ has }) => has).join(' … ')), ` (line ${[...new Set(links[index].pieces.map(({ line }) => line))].join(', ')})`))),
  ];
}

// ---- Pseudocode ----

/** The last line a step of Pseudocode or a detail names. @example lastLineOf({ line: 3 }) // => 3 */
const lastLineOf = ({ line, endLine = line }) => endLine;
/** Checks what the fields of Pseudocode say together: every step cites lines of its own, in the order of the code. Called once every field has its form. @example checkPseudocode(record, read, report) */
function checkPseudocode({ code, steps }, read, report) {
  if (!checkShownCode(code, ANY_NUMBER, read, report)) return;
  steps.forEach((step, index) => {
    const place = `steps[${index}]`, before = steps[index - 1];
    checkCitation({ ...step, path: code.path }, place, read, report);
    if (step.line < code.line || step.line > code.endLine) report.add(`${place}.line`, `lies outside the shown lines ${code.line} to ${code.endLine}.`);
    else if (lastLineOf(step) < step.line || lastLineOf(step) > code.endLine) report.add(`${place}.endLine`, `must be a line from ${step.line} to ${code.endLine}.`);
    if (before && step.line <= lastLineOf(before)) report.add(`${place}.line`, `must lie behind line ${lastLineOf(before)}, where steps[${index - 1}] ends: the steps follow the code, and each line belongs to one of them. A step for an “if” names the line of its condition, and what stands in it has a step of its own.`);
  });
}
/** Whether a line holds anything but signs; one that only closes a bracket is left out of nothing. Called by {@link stepRowsOf}. @example holdsWords('  })') // => false */
const holdsWords = ({ text }) => /[\p{L}\p{N}]/u.test(text);
/**
 * Cuts the shown code into rows: the lines of each step, and between them the lines no step names. Lines without a word belong to the row before them.
 * Called by {@link drawPseudocode}.
 * @returns For each row its lines and the step's place, which is -1 for lines that are left out.
 * @example stepRowsOf(lines, [{ line: 1, endLine: 2 }]) // => [{ index: 0, lines: [line 1, line 2] }, { index: -1, lines: [line 3] }]
 */
function stepRowsOf(lines, steps) {
  const rows = [];
  for (const line of lines) {
    const index = steps.findIndex(step => line.number >= step.line && line.number <= lastLineOf(step));
    const isBefore = index === -1 && !holdsWords(line);
    if (!rows.length || !(isBefore || rows.at(-1).index === index)) rows.push({ index, lines: [] });
    rows.at(-1).lines.push(line);
  }
  // An empty line at the end of a row shows nothing.
  return rows.map(({ index, lines: own }) => ({ index, lines: own.slice(0, own.findLastIndex(({ text }) => text !== '') + 1) }));
}
/** The most levels a step moves in, and the class of each. */
const MOST_INDENT = 4;
/** Tells how far each step moves in: as its first line does among the first lines of all steps. Called by {@link drawPseudocode}. @example indentsOf([{ line: 1 }, { line: 2 }], lines) // => [0, 1] */
function indentsOf(steps, lines) {
  const widths = steps.map(({ line }) => { const { text } = lines.find(({ number }) => number === line); return text.length - text.trimStart().length; });
  const levels = [...new Set(widths)].toSorted((one, other) => one - other);
  return widths.map(width => Math.min(levels.indexOf(width), MOST_INDENT));
}
/** Draws Pseudocode: each step in words beside its own lines, and what no step says, marked as left out. Called for its records. @example drawPseudocode(record, read) */
function drawPseudocode({ code, steps }, read) {
  const lines = shownLinesOf(read.sourceOf(code.path).shown, code.line, code.endLine, steps), indents = indentsOf(steps, lines);
  const spanOf = step => lastLineOf(step) === step.line ? `line ${step.line}` : `lines ${step.line} to ${lastLineOf(step)}`;
  const drawnStep = index => element('div', { class: `xr-saying xr-in-${indents[index]}` },
    draw('span', { class: 'xp-press', 'data-press': true, 'data-go': index, 'data-says': `Step ${index + 1}: ${spanOf(steps[index])}.` }, markOf(index), ' ', element('span', {}, steps[index].text)), reasoningOf(steps[index]));
  const drawnRow = ({ index, lines: own }) => draw('li', { class: index === -1 ? 'xr-beside xr-left-out' : 'xr-beside', 'data-lit-by': index === -1 ? undefined : String(index) },
    index === -1 ? element('p', { class: 'xr-saying' }, 'Left out') : drawnStep(index),
    codeOf(own, () => ({ class: 'xp-line' })));
  return [
    element('p', { class: 'xp-bar', 'data-control': true, hidden: true }, draw('button', { type: 'button', 'data-only': true }, 'Only the steps')),
    element('p', { class: 'xp-at' }, placeLink(read, code)),
    element('ol', { class: 'xr-steps' }, stepRowsOf(lines, steps).map(drawnRow)),
  ];
}

// ---- Details on Demand ----

/** Checks what the fields of Details on Demand say together. Called once every field has its form. @example checkDetailsOnDemand(record, read, report) */
function checkDetailsOnDemand({ text, details }, read, report) {
  checkWords(text, details, 'details', report);
  details.forEach((detail, index) => {
    const place = `details[${index}]`, source = checkCitation(detail, place, read, report);
    if (source && detail.endLine !== undefined) checkRange(detail, place, { lineCount: source.shown.length, most: CODE_LIMITS.lit }, report);
  });
}
/** Draws Details on Demand: the text with its words marked, and below it what each of them opens. Called for its records. @example drawDetailsOnDemand(record, read) */
function drawDetailsOnDemand({ text, details }, read) {
  const order = orderInText(text, details);
  const drawnDetail = (detail, index) => element('div', { class: 'xr-detail', 'data-panel': index },
    element('p', {}, element('b', {}, detail.words), detail.text === undefined ? undefined : `: ${detail.text}`),
    codeOf(shownLinesOf(read.sourceOf(detail.path).shown, detail.line, lastLineOf(detail), [detail]), () => ({ class: 'xp-line' })),
    element('p', { class: 'xp-at' }, placeLink(read, detail)), reasoningOf(detail));
  return [
    element('p', { class: 'xr-told' }, cutByWords(text, details).map(part => typeof part === 'string' ? part : element('span', { class: 'xr-word', 'data-press': true, 'data-go': order.indexOf(part.index) }, part.words))),
    order.map((at, index) => drawnDetail(details[at], index)),
  ];
}

// ---- Variable Level of Detail ----

/** The names of the three levels, from the least detail to all of it. */
const LEVEL_NAMES = ['Names', 'Main calls', 'All code'];
/** Lists the lines a source gives a name on, within the shown code. Called by {@link checkVariableLevel}. @example namesWithin({ line: 1, endLine: 9 }, source) // => [2, 7] */
const namesWithin = ({ line, endLine }, source) => source.levels().names.filter(number => number >= line && number <= endLine);
/** Checks what the fields of a Variable Level of Detail say together: Codebook finds names in the code, and every sentence stands at one of them. Called once every field has its form. @example checkVariableLevel(record, read, report) */
function checkVariableLevel({ code, parts }, read, report) {
  const source = checkShownCode(code, ANY_NUMBER, read, report);
  if (!source) return;
  if (!source.levels().isRead) return report.add('code.path', `Codebook cannot read ${code.path}: its syntax has a mistake. Take another file, or numbered-callouts for a part of it.`);
  const names = namesWithin(code, source), known = new Set();
  if (!names.length) return report.add('code', 'begins no function and no type that Codebook reads there, so its level “Names” would be empty. Show the lines where one begins, or take pseudocode or numbered-callouts.');
  parts.forEach((part, index) => {
    const place = `parts[${index}]`;
    if (!checkCitation({ ...part, path: code.path }, place, read, report)) return;
    if (!names.includes(part.line)) report.add(`${place}.line`, `begins no function and no type that Codebook reads. In the shown code they begin on lines ${names.slice(0, 20).join(', ')}.`);
    if (known.has(part.line)) report.add(`${place}.line`, `line ${part.line} has a sentence already.`);
    known.add(part.line);
  });
}
/** Lists the runs of lines a level leaves out, each with the line it stands behind and the number of its lines that hold a word. Called by {@link drawVariableLevel}. @example gapsOf([1, 3, 3], lines, 1) // => [{ behind: 0, count: 2 }] */
function gapsOf(levels, lines, level) {
  const gaps = [];
  lines.forEach((line, index) => {
    if (levels[index] <= level) return;
    if (!index || levels[index - 1] <= level) gaps.push({ behind: index - 1, count: 0 });
    if (holdsWords(line)) gaps.at(-1).count += 1;
  });
  return gaps.filter(({ count }) => count > 0);
}
/** The words for the lines a level shows. Called by {@link drawVariableLevel}. @example levelWordsOf([1, 3, 2], 1) // => '1 of 3 lines' */
const levelWordsOf = (levels, level) => `${levels.filter(one => one <= level).length} of ${levels.length} lines`;
/** Draws a Variable Level of Detail: the names with a sentence each, and hidden among them the lines the other two levels add. Called for its records. @example drawVariableLevel(record, read) */
function drawVariableLevel({ code, parts }, read) {
  const source = read.sourceOf(code.path), lines = shownLinesOf(source.shown, code.line, code.endLine, parts);
  const levels = source.levels().levels.slice(code.line - 1, code.endLine), gaps = [1, 2].map(level => gapsOf(levels, lines, level));
  const gapsBehind = at => gaps.flatMap((found, index) => found.filter(({ behind }) => behind === at).map(({ count }) =>
    draw('span', { class: 'xr-gap', 'data-gap': index + 1, hidden: index > 0 || undefined }, ` ⋯ ${count} ${count === 1 ? 'line' : 'lines'}`)));
  const sentenceAt = number => {
    const part = parts.find(({ line }) => line === number);
    return part && element('span', { class: 'xr-sentence' }, part.text, part.inferred === undefined ? undefined : reasoningOf(part), '\n');
  };
  return [
    element('p', { class: 'xp-bar xr-levels', 'data-control': true, hidden: true },
      LEVEL_NAMES.map((name, index) => draw('button', { type: 'button', 'data-level': index + 1, 'data-says': `${name}: ${levelWordsOf(levels, index + 1)}.` }, name)),
      element('span', { 'data-count': true }, levelWordsOf(levels, 1))),
    element('p', { class: 'xp-at' }, placeLink(read, code)),
    element('pre', { class: 'xp-code xr-leveled' }, element('code', {}, gapsBehind(-1), lines.map(({ number, text, ...line }, index) => [
      draw('span', { class: levels[index] === 1 ? 'xp-line xr-named' : 'xp-line', 'data-line': number, 'data-from': levels[index], hidden: levels[index] > 1 || undefined }, text, cutNote(line), gapsBehind(index), '\n'),
      sentenceAt(number)]))),
  ];
}

// ---- Type Expansion ----

/** The names of TypeScript that change the fields of another type, each with what it does to them. */
const TYPE_CHANGES = {
  Omit: (row, keys) => keys.includes(row.name) ? { ...row, leftOutBy: 'Omit' } : row,
  Pick: (row, keys) => keys.includes(row.name) ? row : { ...row, leftOutBy: 'Pick' },
  Partial: row => ({ ...row, isOptional: true }),
  Required: row => ({ ...row, isOptional: false }),
  Readonly: row => ({ ...row, isReadonly: true }),
};
/** The two that name the fields they take or leave. */
const KEYED_CHANGES = ['Omit', 'Pick'];
/** The deepest a type is calculated through others, so types that name each other come to an end; and the most files a name is followed through. */
const MOST_TYPES_THROUGH = 12, MOST_FILES_THROUGH = 200;
/** How closely the parts of a type hold together where a text joins it with others (`TYPE_BINDING` of `src/utils/writtenType.ts`): a member of `A & B`, and one before a bracket. */
const JOINED = { both: 2, single: 4 };
/** The text that stands for a hidden name: two of them are not the same name. */
const HIDDEN_NAME = '[masked]';
/** Files a parser reads, in which a name of another file comes through an import. */
const SCRIPT_PATH = /\.(?:[cm]?tsx?|vue|svelte|astro)$/i;
/** The files of Rust, in which it comes through the path of a `use`. */
const RUST_PATH = /\.rs$/i;
/** The files a Type Expansion reads beyond those it cites: an import and a `use` can lead through a file that only hands types on. */
const filesOfTypes = ({ declarations }, paths) => [SCRIPT_PATH, RUST_PATH].filter(kind => declarations.some(({ path }) => kind.test(path))).flatMap(kind => [...kind === SCRIPT_PATH ? manifestsOf(paths) : [], ...paths.filter(path => kind.test(path))]);

/** Whether a cited file is the one a specifier means whose folder stands in a configuration nobody read: `types/ship` and `#ship` for `src/types/ship.ts`. A package has no such path. Called by {@link typeFinderOf}. @example endsWithSpecifier('src/types/ship.ts', 'types/ship') // => true */
function endsWithSpecifier(path, specifier) {
  const tail = specifier.replace(/^[@~#$]\/?/, ''), isOwn = tail.includes('/') || /^[~#$]/.test(specifier);
  return isOwn && `/${path}`.replace(/(?:\/index)?\.[^/]+$/, '').endsWith(`/${tail.replace(/\.\w+$/, '')}`);
}
/**
 * Makes the look-up of a type's name: in the file that names it, then where its imports lead. A name of a library, or one nobody here can follow, is none.
 * Called by {@link typeTreeOf}.
 * @returns A function that answers the file and the type, and whether the figure cites that file; undefined for a name this figure cannot follow.
 * @example typeFinderOf(declarations, read)('Row', { path: 'src/a.ts', line: 3 }) // => { path: 'src/a.ts', type: { name: 'Row', … }, isCited: true }
 */
function typeFinderOf(declarations, read) {
  const cited = new Set(declarations.map(({ path }) => path)), indexed = indexedOf(read), typesOf = path => read.sourceOf(path)?.types();
  const folderOf = path => path.slice(0, path.lastIndexOf('/') + 1), endOf = path => path.slice(path.lastIndexOf('.'));
  /** Follows what a file gives under a name, also through files that only hand it on. */
  const givenIn = (path, exported, met) => {
    const key = `${path} ${exported}`;
    // One that was looked at has answered already.
    if (met.has(key) || met.size >= MOST_FILES_THROUGH) return [];
    met.add(key);
    return (typesOf(path)?.given(exported) ?? []).flatMap(way => way.kind ? behind(way, path, met) : [{ path, type: way }]);
  };
  /** The files a module can be. Only one nobody can follow is looked for among the cited files: what a manifest lists is a package, whatever file has a similar name. */
  const filesOf = (specifier, path) => read.sourceOf(path).modulesAt(specifier, indexed) ?? [...cited].filter(other => endsWithSpecifier(other, specifier)).slice(0, 1).map(other => ({ path: other, inside: '' }));
  /** Follows a way out of a file: to the module it names, or among the cited files of the same language where the source names none. */
  const behind = ({ kind, specifier, exported }, path, met) => {
    if (kind !== 'module') return [...cited].filter(other => other !== path && endOf(other) === endOf(path) && (kind === 'project' || folderOf(other) === folderOf(path))).flatMap(other => givenIn(other, exported, met));
    return filesOf(specifier, path).flatMap(({ path: file, inside }) => givenIn(file, inside ? `${inside}::${exported}` : exported, met));
  };
  let left = READ_LIMITS.lookUps;
  return (name, { path, line }) => {
    // Types that double each other's parts would never come to an end.
    left -= 1;
    if (left < 0) return undefined;
    const own = typesOf(path).named(name, line), way = own ? undefined : typesOf(path).wayOf(name, line);
    const [found, other] = own ? [{ path, type: own }] : way ? behind(way, path, new Set()) : [];
    // Two files that declare the name leave open which one is meant.
    return found && !(other && other.type !== found.type) ? { ...found, isCited: cited.has(found.path) } : undefined;
  };
}
/** Puts a text in brackets where what stands beside it binds closer than its own parts. Called wherever texts of types are joined. @example bracketed({ text: 'A | B', binding: 1 }, 4) // => '(A | B)' */
const bracketed = ({ text, binding }, needed) => binding < needed ? `(${text})` : text;
/** Puts what a type is given in the place of its parameters: `rows: T[]` of `Page<A | B>` is `rows: (A | B)[]`. Called wherever a written type is shown. @returns The text, how closely its parts hold together, and its names, each with the scope it stands in. */
function withGiven({ text, names, binding }, scope) {
  const placed = [];
  let whole = '', read = 0, held = binding;
  for (const { name, at, binding: needed, given } of names) {
    const put = scope.given.get(name), start = whole.length + at - read;
    // Worked out once: types that double what they are given would grow without an end.
    const inner = put && (put.written ??= shortened(withGiven(put.shape, put.scope)));
    whole += text.slice(read, at);
    if (inner) {
      const shift = start + (inner.binding < needed ? 1 : 0);
      placed.push(...inner.names.map(one => ({ ...one, at: one.at + shift })));
      whole += bracketed(inner, needed);
      if (name === text) held = inner.binding;
    } else {
      if (!scope.parameters.includes(name)) placed.push({ name, at: start, given, scope });
      whole += text.slice(at, at + name.length);
    }
    read = at + name.length;
  }
  return { text: whole + text.slice(read), names: placed, binding: held };
}
/** Keeps the start of a very long type; its line has all of it. Called by {@link typeTreeOf} for each row that is drawn, and by {@link withGiven}. */
function shortened(type) {
  const { text, names } = type, most = READ_LIMITS.type - 1;
  return text.length <= READ_LIMITS.type ? type : { ...type, text: `${text.slice(0, most)}…`, names: names.filter(({ name, at }) => at + name.length <= most) };
}
/** The file, the line and the parameters in which the parts of a found type are read; one that was given nothing stands for its default, where it has one. Called by {@link fieldsOfName} and {@link typeNodeOf}. @example scopeOf({ path: 'a.ts', type }, [], scope).given.size // => 0 */
function scopeOf({ path, type }, given, outer) {
  const scope = { path, line: type.line, through: (outer?.through ?? 0) + 1, parameters: [], given: new Map() };
  type.parameters.forEach(({ name, default: other }, index) => {
    // The first type is nobody's: what it is given stays open.
    const shape = given[index] ?? (outer && other);
    if (shape) scope.given.set(name, { shape, scope: given[index] ? outer : scope });
    else scope.parameters.push(name);
  });
  return scope;
}
/** Whether two rows name one field. What is called itself has no name, and nobody can compare two hidden ones. Called by {@link joinedRows}. */
const isSameField = (one, other) => one.name !== '' && one.name !== HIDDEN_NAME && one.name === other.name;
/** What a field is that two parts of `&` have: both of its types, and optional or readonly only where it is so in both. Called by {@link joinedRows}. @example bothOf({ type: { text: 'string', … }, isOptional: false }, { type: { text: 'string', … }, isOptional: true }).isOptional // => false */
function bothOf(one, other) {
  const isSameType = one.type.text === other.type.text, first = bracketed(one.type, JOINED.both);
  const type = isSameType ? other.type : { text: `${first} & ${bracketed(other.type, JOINED.both)}`, binding: JOINED.both, names: [
    ...one.type.names.map(name => ({ ...name, at: name.at + (one.type.binding < JOINED.both ? 1 : 0) })),
    ...other.type.names.map(name => ({ ...name, at: name.at + first.length + 3 + (other.type.binding < JOINED.both ? 1 : 0) }))] };
  return { ...other, type, from: one.from === other.from ? one.from : undefined, isOptional: one.isOptional && other.isOptional, isReadonly: one.isReadonly && other.isReadonly };
}
/** Puts the fields of several parts together: a field of an interface stands for the one it extends, and one that two parts of `&` have is both. A field one part leaves out and another one has the same way is not left out. Called by {@link fieldsOfAll}. */
function joinedRows(rows, added, doesOwnWin) {
  const joined = [...rows];
  for (const row of added) {
    // Two of one part are two ways to call one function.
    const at = row.leftOutBy ? -1 : rows.findIndex((one, index) => isSameField(one, row) && !one.leftOutBy && joined[index] === one);
    if (at === -1) joined.push(row);
    else joined[at] = doesOwnWin ? row : bothOf(joined[at], row);
  }
  const isBack = struck => struck.leftOutBy && joined.some(row => !row.leftOutBy && isSameField(row, struck) && row.type.text === struck.type.text);
  return joined.filter(row => !isBack(row));
}
/** Reads the fields of a list of parts; a part whose fields cannot be read is named in `rest`. Called by {@link fieldsOf}. */
function fieldsOfAll({ parts, doesOwnWin }, scope, find) {
  let rows = [];
  const rest = [], through = [];
  for (const part of parts) {
    const found = fieldsOf(part, scope, find) ?? { rows: [], rest: [withGiven(part, scope)], through: [] };
    rows = joinedRows(rows, found.rows, doesOwnWin);
    rest.push(...found.rest);
    through.push(...found.through);
  }
  return rows.length || through.length ? { rows, rest, through } : undefined;
}
/** Reads the names that a type of names stands for: what a parameter was given, or a declared type. Called by {@link keysOf}. */
function keysOfName({ name, given: list }, scope, find) {
  const given = scope.given.get(name), found = given || scope.parameters.includes(name) ? undefined : find(name, scope);
  if (given) return keysOf(given.shape, given.scope, find);
  return found?.isCited && scope.through < MOST_TYPES_THROUGH ? keysOf(found.type.shape, scopeOf(found, list, scope), find) : undefined;
}
/** Whether a field can be named from outside, as `keyof` does: what is private or belongs to the class itself cannot. Called where fields are named by their keys. */
const isKeyOf = ({ name, marks }) => name !== '' && !name.startsWith('#') && !marks.length;
/** The names of all fields of a type, or undefined where some of them are not known: a part nobody can read, a hidden name, or `[key: string]`. Called by {@link keysOf}. */
function knownKeysOf(shape, scope, find) {
  const fields = fieldsOf(shape, scope, find);
  if (!fields || fields.rest.length) return undefined;
  const names = fields.rows.filter(row => !row.leftOutBy && isKeyOf(row)).map(({ name }) => name);
  return names.some(isOpenName) ? undefined : names;
}
/** Whether a name stands for many, or for one nobody can tell. Called by {@link knownKeysOf} and {@link fieldsOfChanged}. @example isOpenName('[key: string]') // => true */
const isOpenName = name => name.startsWith('[');
/** Reads the names a written type lists: texts in quotes, a type of them, or `keyof` a type. Called by {@link fieldsOfChanged}. @returns The names, or undefined when one cannot be read. @example keysOf({ form: 'literal', value: 'id' }, scope, find) // => ['id'] */
function keysOf(shape, scope, find) {
  if (shape.form === 'literal') return shape.value === undefined ? undefined : [shape.value];
  if (shape.form === 'keys') return knownKeysOf(shape.of, scope, find);
  if (shape.form === 'name') return keysOfName(shape, scope, find);
  if (shape.form !== 'one') return undefined;
  const lists = shape.parts.map(part => keysOf(part, scope, find));
  return lists.includes(undefined) ? undefined : lists.flat();
}
/** The fields that `Pick` takes by name from a type nobody can read here, each with the type it has there. Called by {@link fieldsOfChanged}. @example fieldsByName(['id'], { text: 'Row', … }, scope).rows[0].type.text // => "Row['id']" */
function fieldsByName(names, shape, scope) {
  const of = withGiven(shape, scope), text = bracketed(of, JOINED.single), shift = text === of.text ? 0 : 1;
  const typeOf = name => ({ text: `${text}['${name}']`, binding: JOINED.single, names: of.names.map(one => ({ ...one, at: one.at + shift })) });
  return { rows: names.map(name => ({ name, marks: [], isOptional: false, isReadonly: false, isMethod: false, hasColon: true, type: typeOf(name), line: shape.line, path: scope.path, from: of.text })), rest: [], through: [] };
}
/** Writes a changed type around a part of what it changes: `Omit<Theirs, 'id'>` for the part `Theirs` of `Omit<Row & Theirs, 'id'>`. Called by {@link fieldsOfChanged}. */
function changedText({ name: change, given: [of], text, names }, one, scope) {
  const end = text.indexOf(of.text) + of.text.length, front = change.length + 1;
  const behind = withGiven({ text: text.slice(end), names: names.filter(({ at }) => at >= end).map(name => ({ ...name, at: name.at - end })), binding: JOINED.single }, scope);
  const movedBy = (shift, list) => list.map(name => ({ ...name, at: name.at + shift }));
  return { text: `${change}<${one.text}${behind.text}`, binding: JOINED.single, names: [...movedBy(front, one.names), ...movedBy(front + one.text.length, behind.names)] };
}
/** The names of the fields a change takes or leaves: none for one that treats all alike, undefined where they cannot be read. Called by {@link fieldsOfChanged}. */
const keysOfChange = ({ name, given: [, list] }, scope, find) => KEYED_CHANGES.includes(name) ? list && keysOf(list, scope, find) : [];
/** The fields of what a change is made of, as far as it can name them. Called by {@link fieldsOfChanged}. @returns Undefined where they cannot be read, or where `[key: string]` holds every name, so nobody can take one away. */
function changeableFields({ name, given: [of] }, keys, scope, find) {
  const base = fieldsOf(of, scope, find) ?? (name === 'Pick' ? fieldsByName(keys, of, scope) : undefined);
  if (!base || !KEYED_CHANGES.includes(name)) return base;
  return base.rows.some(row => isOpenName(row.name)) ? undefined : { ...base, rows: base.rows.filter(isKeyOf) };
}
/** Reads the fields of a type that another one changes: `Omit<Row, 'id'>`. Called by {@link fieldsOfName}. */
function fieldsOfChanged(shape, scope, find) {
  const keys = shape.given.length ? keysOfChange(shape, scope, find) : undefined, base = keys && changeableFields(shape, keys, scope, find);
  return base && { rows: base.rows.map(row => row.leftOutBy ? row : TYPE_CHANGES[shape.name](row, keys)), rest: base.rest.map(one => changedText(shape, one, scope)), through: base.through };
}
/** Whether a name is one of TypeScript that changes another type. Called by {@link fieldsOfName} for a name the project does not declare. */
const isChange = ({ name }, { path }) => Object.hasOwn(TYPE_CHANGES, name) && SCRIPT_PATH.test(path);
/** Reads the fields of the type a name stands for. Called by {@link fieldsOf}. */
function fieldsOfName(shape, scope, find) {
  const given = scope.given.get(shape.name);
  if (given) return fieldsOf(given.shape, given.scope, find);
  // A parameter that was given nothing is no type, also when a type has its name.
  const found = scope.parameters.includes(shape.name) ? undefined : find(shape.name, scope);
  if (!found) return isChange(shape, scope) ? fieldsOfChanged(shape, scope, find) : undefined;
  if (!found.isCited || scope.through >= MOST_TYPES_THROUGH) return undefined;
  const fields = fieldsOf(found.type.shape, scopeOf(found, shape.given, scope), find);
  return fields && { ...fields, rows: fields.rows.map(row => ({ ...row, from: row.from ?? found.type.name })), through: [{ path: found.path, name: found.type.name }, ...fields.through] };
}
/**
 * Works out which fields a type has in the end, through `extends`, `&`, `Omit`, `Pick` and the names it uses.
 * Called by {@link typeNodeOf} and for each part of a type.
 * @param shape - The type as `sourceTypesOf` read it.
 * @param scope - The file and the line it stands in, and what its parameters were given.
 * @param find - The look-up of a name ({@link typeFinderOf}).
 * @returns `rows` with each field, the type it comes from (`from`) and what left it out (`leftOutBy`), `rest` with the parts whose fields cannot be read, and `through` with every declaration that was read on the way, also one that gives no field; undefined for a type without fields.
 * @example fieldsOf(shapeOfOmit, scope, find).rows // => [{ name: 'id', leftOutBy: 'Omit', … }, { name: 'total', … }]
 */
function fieldsOf(shape, scope, find) {
  if (shape.form === 'fields') return { rows: shape.fields.map(field => ({ ...field, type: withGiven(field.type, scope), path: scope.path })), rest: [], through: [] };
  if (shape.form === 'all') return fieldsOfAll(shape, scope, find);
  return shape.form === 'name' ? fieldsOfName(shape, scope, find) : undefined;
}
/** The row that shows how a type is written. Called by {@link typeNodeOf}. */
const writtenRow = (shape, scope, line = shape.line) => ({ name: '', marks: [], isOptional: false, isReadonly: false, isMethod: false, hasColon: false, type: withGiven(shape, scope), path: scope.path, line });
/** Reads one opened type: its fields in the end, its choices or the text it is written with. Called by {@link typeTreeOf}. @returns The type's name, place and rows; `says` tells what the rows are. */
function typeNodeOf(found, given, outer, find) {
  const { path, type } = found, { shape } = type, scope = scopeOf(found, given, outer), fields = fieldsOf(shape, scope, find);
  const node = { path, scope, name: type.name, line: type.line, parameters: type.parameters.map(({ name }) => name), written: undefined, rows: [], functions: [], rest: [], through: [], says: 'fields' };
  if (shape.form === 'cases') return { ...node, says: 'cases', rows: shape.fields.map(field => ({ ...field, type: withGiven(field.type, scope), path })) };
  if (shape.form === 'one') return { ...node, says: 'choices', rows: shape.parts.map(part => writtenRow(part, scope)) };
  // What an interface extends stands before its brace, so its rows name it; the text of an alias shows how the fields come about.
  const written = shape.form === 'fields' || shape.doesOwnWin ? undefined : writtenRow(shape, scope);
  if (!fields) return { ...node, says: 'text', written, rest: shape.doesOwnWin ? shape.parts.slice(0, -1).map(part => withGiven(part, scope)) : [] };
  // The functions of a class are no fields; a sentence names them.
  const functions = fields.rows.filter(({ isMethod, leftOutBy }) => isMethod && !leftOutBy);
  return { ...node, written, rest: fields.rest, through: fields.through, rows: fields.rows.filter(({ isMethod }) => !isMethod), functions: functions.filter(({ name }, index) => functions.findIndex(one => one.name === name) === index) };
}
/** Finds the names in a written type that open, each once. Called by {@link typeTreeOf}. @example openableIn({ text: 'Row[]', names: [{ name: 'Row', at: 0, … }] }, find) // => [{ name: 'Row', at: 0, found, … }] */
function openableIn({ names }, find) {
  const met = new Set();
  return names.flatMap(one => {
    const found = met.has(one.name) ? undefined : find(one.name, one.scope);
    if (!found?.isCited) return [];
    met.add(one.name);
    return [{ ...one, found }];
  });
}
/**
 * Lays out what a Type Expansion opens: the first declaration, and below each name of a field the type it stands for, the nearest first, until the figure holds enough rows. A type that is open around a name does not open in itself again.
 * Called by {@link checkTypeExpansion} and {@link drawTypeExpansion}.
 * @returns The first type; every row lists what opens in it (`openers`).
 * @example typeTreeOf([{ path: 'a.ts', line: 1 }], read).rows[0].openers[0].node.name // => 'Row'
 */
function typeTreeOf(declarations, read) {
  const find = typeFinderOf(declarations, read), [{ path, line }] = declarations, first = { path, type: read.sourceOf(path).types().at(line) };
  const root = { ...typeNodeOf(first, [], undefined, find), above: [first.type] }, waiting = [root];
  let rows = root.rows.length;
  const open = (node, { name, at, given, scope, found }) => {
    if (node.above.includes(found.type) || node.above.length >= READ_LIMITS.depth) return [];
    const opened = { ...typeNodeOf(found, given(), scope, find), above: [...node.above, found.type] };
    if (rows + opened.rows.length + 1 > READ_LIMITS.rows) return [];
    rows += opened.rows.length + 1;
    waiting.push(opened);
    return [{ name, at, node: opened }];
  };
  // The list grows while it is read, so the nearest names open first.
  for (const node of waiting) for (const row of [node.written, ...node.rows].filter(Boolean)) {
    row.type = shortened(row.type);
    row.openers = row.leftOutBy ? [] : openableIn(row.type, find).flatMap(opener => open(node, opener));
  }
  return root;
}
/** Lists every opened type of a tree. Called by {@link checkTypeExpansion}. @example nodesOf(root).map(({ name }) => name) // => ['Voyage', 'Berth'] */
const nodesOf = node => [node, ...[node.written, ...node.rows].filter(Boolean).flatMap(({ openers }) => openers.flatMap(opener => nodesOf(opener.node)))];
/** Finds the declarations behind the names of written types, each with the name. Called by {@link checkRootFields} and {@link isOnTheWay}. @example declaredBehind([{ text: 'Row', names }], find) // => [{ name: 'Row', found: { path: 'a.ts', type, isCited: true } }] */
const declaredBehind = (types, find) => types.flatMap(({ names }) => names).flatMap(({ name, scope }) => {
  const found = find(name, scope);
  return found ? [{ name, found }] : [];
});
/** Checks that the first type is read as far as this project declares it: a part whose declaration stands in a file nobody cited has to be cited. Called by {@link checkTypeExpansion}. */
function checkRootFields(root, find, report) {
  const unread = root.rows.length || root.functions.length ? root.rest : [root.written?.type, ...root.rest].filter(Boolean);
  const missing = new Map(declaredBehind(unread, find).filter(({ found }) => !found.isCited).map(({ name, found: { path, type } }) => [`${path}:${type.line}`, { name, declared: type.name }]));
  for (const [place, { name, declared }] of missing) report.add('declarations', `“${root.name}” has fields of “${name}”, which ${place} declares${name === declared ? '' : ` as “${declared}”`}. Add that line.`);
}
/** Whether a cited type has a part in the figure: it opens there, it was read for the fields of one that does, also when it gives none that shows, or it is named as not read. Called by {@link checkTypeExpansion}. @example isOnTheWay({ path: 'src/h.ts', name: 'Handler' }, [nodeOfA], find) // => true for `class A extends Handler` */
function isOnTheWay(cited, nodes, find) {
  const isCited = ({ path, name }) => path === cited.path && name === cited.name;
  return nodes.some(node => isCited(node) || node.through.some(isCited) || declaredBehind(node.rest, find).some(({ found: { path, type } }) => isCited({ path, name: type.name })));
}
/** Says why a cited line opens no type: this figure does not read the language, the file cannot be read, or another line begins the type. Called by {@link checkDeclarations}. @param types - What the file declares (`SourceTypes` of `src/utils/writtenType.ts`). @example undeclaredWords('a.ts', { isKnownLanguage: true, isRead: true, lines: [3] }) // => 'begins no type that Codebook reads; in a.ts they begin on lines 3.' */
function undeclaredWords(path, { isKnownLanguage, isRead, lines }) {
  const reads = 'interface, type, class and enum in TypeScript, struct and enum in Rust, struct, class, actor and enum in Swift, and struct and interface in Go';
  if (!isKnownLanguage) return `is not read: this figure does not know the language of ${path}, whatever the line declares. It reads ${reads}. Take another kind of figure, such as numbered-callouts.`;
  if (!isRead) return `Codebook cannot read ${path}: its syntax has a mistake. Take another declaration, or another kind of figure.`;
  return lines.length ? `begins no type that Codebook reads; in ${path} they begin on lines ${lines.slice(0, 20).join(', ')}.` : `${path} declares no type that Codebook reads. It reads ${reads}.`;
}
/** Checks that each cited line begins a type Codebook reads. Called by {@link checkTypeExpansion}. */
function checkDeclarations(declarations, read, report) {
  declarations.forEach((cited, index) => {
    const place = `declarations[${index}]`, source = checkCitation(cited, place, read, report);
    if (!source || source.types().at(cited.line)) return;
    report.add(`${place}.line`, undeclaredWords(cited.path, source.types()));
  });
}
/** Checks what the fields of a Type Expansion say together: the first declaration opens into something, every other one is met on the way, and every note stands at a field. Called once every field has its form. @example checkTypeExpansion(record, read, report) */
function checkTypeExpansion({ declarations, notes = [] }, read, report) {
  checkDeclarations(declarations, read, report);
  if (report.problems.length) return;
  const root = typeTreeOf(declarations, read), nodes = nodesOf(root), names = new Set(nodes.map(({ name }) => name)), find = typeFinderOf(declarations, read);
  checkRootFields(root, find, report);
  if (report.problems.length) return;
  declarations.forEach(({ path, line }, index) => {
    const { name } = read.sourceOf(path).types().at(line);
    if (!isOnTheWay({ path, name }, nodes, find)) report.add(`declarations[${index}]`, `no field on the way from “${root.name}” leads to this “${name}”, so nobody can open it; take it out.`);
  });
  notes.forEach(({ type, field }, index) => {
    const rows = nodes.filter(({ name }) => name === type).flatMap(node => node.rows);
    if (!rows.length) report.add(`notes[${index}].type`, `“${excerptOf(type)}” is no type this figure opens; it opens ${[...names].join(', ')}.`);
    else if (!rows.some(({ name }) => name === field)) report.add(`notes[${index}].field`, `“${excerptOf(field)}” is no field of ${type}; it has ${[...new Set(rows.map(({ name }) => name))].slice(0, 20).join(', ')}.`);
  });
}
/** The words above the rows of an opened type. */
const ROW_WORDS = { fields: undefined, cases: 'One of these cases:', choices: 'One of these:', text: undefined };
/** Up to this many fields that were left out stand in the list, struck through; more of them stand in one sentence. And the most names such a sentence lists. */
const STRUCK_ROWS = 3, MOST_NAMED = 12;
/** Lists names in a sentence, the first of many. Called by {@link leftOutWords} and {@link drawnTypeNode}. @example namesInWords(['a', 'b']) // => 'a, b' */
const namesInWords = names => `${names.slice(0, MOST_NAMED).join(', ')}${names.length > MOST_NAMED ? ' …' : ''}`;
/** Draws a written type with the names in it that open. Called by {@link drawnTypeRow}. @param count - The number of openers so far, which count up in the order of the page, and the types that stand open. */
function drawnTypeText({ type: { text }, openers }, count) {
  const parts = [];
  let read = 0;
  for (const opener of openers) {
    opener.number = count.openers;
    count.openers += 1;
    parts.push(...wrappable(text.slice(read, opener.at)), element('span', { class: 'xr-word', 'data-press': true, 'data-go': opener.number }, opener.name));
    read = opener.at + opener.name.length;
  }
  return [...parts, ...wrappable(text.slice(read))];
}
/** What stands between the name of a row and its type, as the source writes it: a colon, a blank, or nothing before the brackets of a function. Called by {@link drawnTypeRow}. @example betweenOf({ name: 'id', type: { text: 'string' }, hasColon: true }) // => ': ' */
function betweenOf({ name, type: { text }, hasColon }) {
  if (hasColon) return ': ';
  return name === '' || text === '' || /^[(<]/.test(text) && name !== '=' ? '' : ' ';
}
/** The words for where a field comes from, or what left it out; none for a field of the type itself. Called by {@link drawnTypeRow}. @example originOf({ from: 'Row' }, { name: 'Page' }) // => 'from Row' */
function originOf({ leftOutBy, from }, node) {
  if (leftOutBy) return `left out by ${leftOutBy}`;
  return from === undefined || from === node.name ? undefined : `from ${from}`;
}
/** The words before the name of a field: whose it is, and that nobody writes it. Called by {@link drawnTypeRow}. @example marksOf({ marks: ['private'], isReadonly: true }) // => 'private readonly ' */
const marksOf = ({ marks, isReadonly }) => [...marks, ...isReadonly ? ['readonly'] : []].map(mark => `${mark} `).join('');
/** Draws one field with its type, where it comes from, what the chat says of it, and below it what its type opens. Called by {@link drawnTypeNode}. */
function drawnTypeRow(row, node, { notes, count, read }) {
  const note = row.leftOutBy ? undefined : notes.find(({ type, field }) => type === node.name && field === row.name);
  const name = row.isOptional ? `${row.name}?` : row.name;
  const origin = originOf(row, node);
  return element('li', { class: row.leftOutBy ? 'xr-field-row xr-off' : 'xr-field-row' },
    element('p', {}, element('code', {}, marksOf(row), element('b', {}, name), betweenOf(row), drawnTypeText(row, count)), origin && element('i', {}, ` ${origin}`), ' ', element('span', { class: 'xp-at' }, placeLink(read, row, row.path === node.path ? `line ${row.line}` : undefined))),
    note && element('p', { class: 'xr-field-note' }, note.text, reasoningOf(note)),
    row.openers.map(({ node: opened, number }) => {
      // Without the script every type stands open, but only once.
      const isAgain = count.opened.has(opened.above.at(-1));
      count.opened.add(opened.above.at(-1));
      return element('div', { class: isAgain ? 'xr-opened xr-again' : 'xr-opened', 'data-panel': number, hidden: isAgain || undefined }, drawnTypeNode(opened, { notes, count, read }));
    }));
}
/** Says in a sentence for each of `Omit` and `Pick` which fields it left out. Called by {@link drawnTypeNode} where they are too many for rows. @example leftOutWords([{ name: 'id', leftOutBy: 'Pick' }]) // => ['Pick leaves out 1 field: id'] */
const leftOutWords = struck => [...new Set(struck.map(({ leftOutBy }) => leftOutBy))].map(change => {
  const names = struck.filter(({ leftOutBy }) => leftOutBy === change).map(({ name }) => name);
  return `${change} leaves out ${names.length} ${names.length === 1 ? 'field' : 'fields'}: ${namesInWords(names)}`;
});
/** Says which functions a type has beside its fields, its own ones first, and which come from another type. Called by {@link sentencesOf}. @example functionWords([{ name: 'open' }, { name: 'run', from: 'Handler' }], 'Door') // => ['and a function: open', 'and a function from Handler: run'] */
function functionWords(functions, owner) {
  const originOfOne = ({ from }) => from === undefined || from === owner ? '' : ` from ${from}`;
  const origins = [...new Set(['', ...functions.map(originOfOne)])];
  return origins.flatMap(origin => {
    const names = functions.filter(one => originOfOne(one) === origin).map(({ name }) => name);
    return names.length ? [`and ${names.length === 1 ? 'a function' : `${names.length} functions`}${origin}: ${namesInWords(names)}`] : [];
  });
}
/** The rows of an opened type that stand in its list, and the sentences below them. Called by {@link drawnTypeNode}. */
function sentencesOf({ name, rows, functions }) {
  const struck = rows.filter(({ leftOutBy }) => leftOutBy), isMany = struck.length > STRUCK_ROWS;
  return { shown: isMany ? rows.filter(({ leftOutBy }) => !leftOutBy) : rows, sentences: [...isMany ? leftOutWords(struck) : [], ...functionWords(functions, name)] };
}
/** The types an opened type is given, as its language writes them. Called by {@link drawnTypeNode}. @example parameterText({ path: 'a.go', parameters: ['T'] }) // => '[T]' */
function parameterText({ path, parameters }) {
  const [open, close] = path.endsWith('.go') ? '[]' : '<>';
  return parameters.length ? `${open}${parameters.join(', ')}${close}` : '';
}
/** Draws an opened type: its name and place, how it is written where that is more than its fields, and its rows. Called by {@link drawTypeExpansion} and for each type inside. */
function drawnTypeNode(node, tools) {
  const { written, rest, says } = node, { shown, sentences } = sentencesOf(node);
  return [
    element('p', { class: 'xr-type-name' }, element('code', {}, element('b', {}, `${node.name}${parameterText(node)}`)), ' ', element('span', { class: 'xp-at' }, placeLink(tools.read, node))),
    element('ol', { class: 'xr-fields-list' },
      written && drawnTypeRow({ ...written, name: '=' }, { ...node, says: 'text' }, tools),
      ROW_WORDS[says] && element('li', { class: 'xr-field-row' }, ROW_WORDS[says]),
      shown.map(row => drawnTypeRow(row, node, tools)),
      sentences.map(words => element('li', { class: 'xr-field-row' }, element('i', {}, words))),
      rest.map(({ text }) => element('li', { class: 'xr-field-row' }, 'and what ', element('code', {}, wrappable(shortened({ text, names: [] }).text)), ' has, which this figure does not read'))),
  ];
}
/** Draws a Type Expansion: the first type with its fields, and in each field what its type opens. Called for its records. @example drawTypeExpansion(record, read) */
const drawTypeExpansion = ({ declarations, notes = [] }, read) => [element('div', { class: 'xr-type' }, drawnTypeNode(typeTreeOf(declarations, read), { notes, read, count: { openers: 0, opened: new Set() } }))];

// ---- Faded Worked Example ----

/** How many of its last steps an example leaves to the reader: none in the first, all in the last, one at least in each between, and never fewer than in the one before. Called by {@link blanksOf}. @example stepsLeft(1, { examples: 3, steps: 3 }) // => 1 */
const stepsLeft = (index, { examples, steps }) => index && Math.max(1, Math.floor(index * steps / (examples - 1)));
/** A piece as it is compared and shown: with its runs of white space as one space. @example plainPiece('a  b ') // => 'a b' */
const plainPiece = text => text.replace(/\s+/g, ' ').trim();
/**
 * Lists the steps an example leaves to the reader, each with the pieces to choose from: its own and those the other examples have at this step, in the order of the alphabet, so the place of the right one tells nothing. A step that is the same everywhere asks nothing and stays shown.
 * Called by {@link checkFadedExample} and {@link drawFadedExample}.
 * @returns For each step the choices, or undefined where the step is shown.
 * @example blanksOf(examples, 1, 2)[1] // => [{ piece: 'add(note)', example: 1, … }, { piece: 'remove(id)', example: 0, … }]
 */
function blanksOf(examples, index, steps) {
  const first = steps - stepsLeft(index, { examples: examples.length, steps });
  return examples[index].lines.map((_line, step) => {
    if (step < first) return undefined;
    const others = examples.keys().filter(other => other !== index), choices = [];
    for (const example of [index, ...others]) {
      const cited = examples[example].lines[step], piece = plainPiece(cited.has);
      if (!choices.some(choice => choice.piece === piece)) choices.push({ piece, example, cited });
    }
    return choices.length > 1 ? choices.toSorted((one, other) => one.piece < other.piece ? -1 : 1) : undefined;
  });
}
/** Checks what the fields of a Faded Worked Example say together: each example has a line for every step, and each but the first asks something. Called once every field has its form. @example checkFadedExample(record, read, report) */
function checkFadedExample({ steps, examples }, read, report) {
  examples.forEach(({ lines }, index) => {
    lines.forEach((line, at) => checkCitation(line, `examples[${index}].lines[${at}]`, read, report));
    if (lines.length !== steps.length) report.add(`examples[${index}].lines`, `has ${lines.length} lines; write one for each of the ${steps.length} steps, in their order.`);
  });
  if (report.problems.length) return;
  examples.forEach((_example, index) => {
    if (index && !blanksOf(examples, index, steps.length).some(Boolean)) report.add(`examples[${index}]`, 'leaves nothing to choose, because the steps it leaves to the reader have the same pieces in every example. Cite the part of the line that differs, or take another place of the source.');
  });
}
/** What an example says of how much it leaves. Called by {@link drawFadedExample}. @example leftWords(2, 3) // => '2 steps are yours' */
function leftWords(count, steps) {
  if (count === 0) return 'every step is shown';
  if (count === steps) return 'every step is yours';
  return count === 1 ? 'one step is yours' : `${count} steps are yours`;
}
/** Draws a Faded Worked Example: the same steps at each place of the source, all of them filled in; the script takes the later ones out again and asks for them. Called for its records. @example drawFadedExample(record, read) */
function drawFadedExample({ steps, examples }, read) {
  const drawnChoice = (index, { piece, example, cited }) => {
    const isRight = example === index;
    const says = isRight ? `Right: ${cited.why}` : `No, that is “${examples[example].title}”: ${cited.why}`;
    return draw('button', { type: 'button', 'data-option': true, 'data-right': isRight || undefined, 'data-says': says }, element('code', {}, piece));
  };
  const drawnStep = (index, choices, line, at) => draw('li', { class: 'xr-worked', 'data-blank': choices ? true : undefined },
    element('span', { class: 'xr-worked-step' }, markOf(at), ' ', element('span', {}, steps[at])),
    choices && element('p', { class: 'xr-choices', 'data-control': true, hidden: true }, choices.map(choice => drawnChoice(index, choice)), draw('span', { 'data-reason': true })),
    // Below the choices, so nothing moves under the pressed one.
    draw('div', { 'data-answer': true }, element('code', {}, plainPiece(line.has)), element('span', { class: 'xr-worked-why' }, line.why), reasoningOf(line), element('span', { class: 'xp-at' }, placeLink(read, line))));
  return [element('ol', { class: 'xr-examples' }, examples.map((example, index) => {
    const blanks = blanksOf(examples, index, steps.length);
    return element('li', {},
      element('p', { class: 'xr-example-name' }, element('b', {}, `${index + 1}. ${example.title}`), element('i', {}, ` ${leftWords(blanks.filter(Boolean).length, steps.length)}`)),
      element('ol', {}, example.lines.map((line, at) => drawnStep(index, blanks[at], line, at))));
  }))];
}

// ---- Railroad Diagram: the grammar, read by the publisher and by the page ----

/** The parts a grammar is written with: a text in quotes, signs in brackets, a word for anything, how often, a rule's name, or a sign. */
const GRAMMAR_PART = /\s*(?:'(?<single>[^']+)'|"(?<double>[^"]+)"|\[(?<set>(?:\\.|[^\]\\])+)\]|(?<short>\\[dws])|<(?<any>[^<>]+)>|\{(?<times>\d+(?:,\d*)?)\}|(?<name>[A-Za-z][\w-]*)|(?<sign>[()|?*+.]))/y;
/** How often a part stands that is followed by a sign: at least, at most. */
const REPEATS = { '?': [0, 1], '*': [0, READ_LIMITS.endless], '+': [1, READ_LIMITS.endless] };
/** The signs nobody sees, each by the letter that writes it behind a backslash, with the word of the drawing. */
const UNSEEN_SIGNS = { t: ['\t', 'tab'], n: ['\n', 'new line'], r: ['\r', 'return'] };
/** What a letter behind a backslash stands for: its signs, and the words of the drawing. */
const SIGN_SETS = { d: [[[48, 57]], '0-9'], w: [[[97, 122], [65, 90], [48, 57], [95, 95]], 'a-z A-Z 0-9 _'], s: [[[9, 13], [32, 32], [160, 160], [5760, 5760], [8192, 8202], [8232, 8233], [8239, 8239], [8287, 8287], [12288, 12288], [65279, 65279]], '␣'] };
/** Stops the reading of a grammar with a sentence that says what is wrong. Called by the parts below. @example refuse('It ends too early.') */
function refuse(sentence) {
  throw new Error(sentence);
}
/** How often `{2}`, `{2,}` and `{2,4}` let a part stand. Called by {@link grammarPartOf}. @example timesIn('2,') // => { kind: 'times', least: 2, most: 1000000 } */
function timesIn(text) {
  const [least, most = least] = text.split(',');
  return { kind: 'times', least: Number(least), most: Number(most || READ_LIMITS.endless) };
}
/** The part of a grammar one match of {@link GRAMMAR_PART} stands for. Called by {@link grammarPartsOf}. */
function grammarPartOf({ groups: { single, double, set, short, any, times, name, sign } }) {
  const text = single ?? double, signs = set ?? short;
  if (text) return { kind: 'text', text };
  if (signs) return { kind: 'set', ...signSetOf(signs) };
  if (any) return { kind: 'any', name: any.trim() };
  if (times) return timesIn(times);
  return name ? { kind: 'rule', name } : { kind: 'sign', sign };
}
/** Reads the signs in brackets: single ones, ranges, and `\d`, `\w` and `\s` as in a regular expression. Called by {@link grammarPartOf}. @returns The ranges of code points, whether they are the ones that do not fit, and the words of the drawing. @example signSetOf('0-9') // => { isNot: false, ranges: [[48, 57]], label: '0-9' } */
function signSetOf(text) {
  const isNot = text.startsWith('^'), ranges = [], words = [];
  for (const [, letter, from, to] of text.slice(isNot ? 1 : 0).matchAll(/\\([dws])|(\\?[^])(?:-(\\?[^\]]))?/gu)) {
    const [signs, word] = letter ? SIGN_SETS[letter] : signRangeOf(from, to ?? from);
    ranges.push(...signs);
    words.push(word);
  }
  return { isNot, ranges, label: `${isNot ? 'not ' : ''}${words.join(' ')}` };
}
/** Reads one sign or a range of signs in brackets. Called by {@link signSetOf}. @example signRangeOf('a', 'f') // => [[[97, 102]], 'a-f'] */
function signRangeOf(from, to) {
  const [[first, firstWord], [last, lastWord]] = [from, to].map(written => {
    const isEscaped = written.length > 1 && written.startsWith('\\'), sign = isEscaped ? written.slice(1) : written;
    if (isEscaped && UNSEEN_SIGNS[sign]) return UNSEEN_SIGNS[sign];
    if (isEscaped && /[A-Za-z0-9]/.test(sign)) refuse(`has “${written}” in brackets, which means nothing here. Write the signs, such as [^0-9] for every sign but a digit.`);
    return [sign, sign === ' ' ? '␣' : sign];
  });
  if (first.codePointAt(0) > last.codePointAt(0)) refuse(`has the range “${from}-${to}”, which runs backwards.`);
  return [[[first.codePointAt(0), last.codePointAt(0)]], first === last ? firstWord : `${firstWord}-${lastWord}`];
}
/** Cuts a grammar into its parts. Called by {@link readGrammar}. @throws For a sign no grammar has. @example grammarPartsOf("'a'?").length // => 2 */
function grammarPartsOf(text) {
  const parts = [], end = text.trimEnd().length;
  GRAMMAR_PART.lastIndex = 0;
  while (GRAMMAR_PART.lastIndex < end) {
    const at = GRAMMAR_PART.lastIndex, found = GRAMMAR_PART.exec(text);
    if (!found) refuse(`cannot be read from “${text.slice(at).trim().slice(0, 20)}” on. Texts stand in quotes, signs in brackets, and ( ) | ? * + { } say how they are joined.`);
    parts.push(grammarPartOf(found));
  }
  return parts;
}
/** Whether the next part of a grammar is one of the given signs. Called by the readers below. @example isNextSign(reader, ')') // => true */
const isNextSign = ({ parts, at }, signs) => parts[at]?.kind === 'sign' && signs.includes(parts[at].sign);
/** Reads ways that stand for each other, separated by `|`. Called by {@link readGrammar} and for what stands in brackets. */
function readWays(reader) {
  const ways = [readRow(reader)];
  while (isNextSign(reader, '|')) {
    reader.at += 1;
    ways.push(readRow(reader));
  }
  return ways.length > 1 ? { kind: 'ways', parts: ways } : ways[0];
}
/** Reads parts that stand one behind the other. Called by {@link readWays}. */
function readRow(reader) {
  const parts = [];
  while (reader.at < reader.parts.length && !isNextSign(reader, '|)')) {
    const part = readRepeated(reader);
    // A row in brackets is a part of the row around it.
    parts.push(...(part.kind === 'row' ? part.parts : [part]));
  }
  if (!parts.length) refuse('has an empty part; write what stands there, or put ? behind the part that may be missing.');
  return parts.length > 1 ? { kind: 'row', parts } : parts[0];
}
/** Reads one part and how often it stands. Called by {@link readRow}. */
function readRepeated(reader) {
  let part = readOne(reader);
  for (let next = reader.parts[reader.at]; next?.kind === 'times' || isNextSign(reader, '?*+'); next = reader.parts[reader.at]) {
    const [least, most] = next.kind === 'times' ? [next.least, next.most] : REPEATS[next.sign];
    if (most < least || most === 0) refuse(`cannot have a part ${least} to ${most} times.`);
    part = { kind: 'repeat', least, most, parts: [part] };
    reader.at += 1;
  }
  return part;
}
/** Reads a text, a set of signs, a name, or what stands in brackets. Called by {@link readRepeated}. */
function readOne(reader) {
  const part = reader.parts[reader.at];
  reader.at += 1;
  if (part.kind === 'times') refuse('has a number of times without a part before it.');
  if (part.kind !== 'sign') return part;
  if (part.sign === '.') return { kind: 'set', isNot: true, ranges: [], label: 'any sign' };
  if (part.sign !== '(') refuse(`has “${part.sign}” where a part is needed.`);
  const inside = readWays(reader);
  if (!isNextSign(reader, ')')) refuse('has a bracket that is not closed.');
  reader.at += 1;
  return inside;
}
/** Reads the grammar of one rule. Called by {@link readRules}. @throws With the sentence for its author. @example readGrammar("'a' | 'b'").kind // => 'ways' */
function readGrammar(text) {
  const reader = { parts: grammarPartsOf(text), at: 0 }, tree = readWays(reader);
  if (reader.at < reader.parts.length) refuse('has a bracket too many.');
  return tree;
}
/** Gives every part of a grammar its number, from left to right, and lists them. Called by {@link readRules}. */
const numberedParts = (part, all) => {
  part.id = all.length;
  all.push(part);
  for (const inside of part.parts ?? []) numberedParts(inside, all);
  return all;
};
/**
 * Reads the rules of a Railroad Diagram, in the publisher and again in the page.
 * Called by {@link checkRules}, {@link drawRailroad} and {@link operateTracks}.
 * @param rules - Each rule's name and grammar.
 * @returns The rules by name, each with its place and its tree, and all parts of them.
 * @throws With the sentence for the author and the rule's place (`rule`).
 * @example readRules([['sign', "'+' | '-'"]]).parts.length // => 3
 */
function readRules(rules) {
  const named = new Map(), parts = [];
  rules.forEach(([name, text], index) => {
    try {
      const tree = readGrammar(text);
      numberedParts(tree, parts);
      named.set(name, { index, name, tree });
    } catch (error) { throw Object.assign(error, { rule: index }); }
  });
  return { named, parts, first: rules[0][0] };
}

// ---- Railroad Diagram: whether a text gets through ----

/** Said of a text whose ways are too many to try. */
const TOO_MANY_TRIES = 'This text needs too many tries.';

/** Goes on along a way and remembers it; a way that leads nowhere is forgotten again. Called by the walks below. */
function goAlong(run, way, go) {
  run.ways.push(way);
  if (go()) return true;
  run.ways.pop();
  return false;
}
/** Notes that a text stops at a place, and what could have stood there; the farthest place counts. Called by {@link walkSigns} and {@link travel}. */
function noteStop(run, at, wanted) {
  if (at < run.stop) return;
  if (at > run.stop) Object.assign(run, { stop: at, wanted: [], stopWays: [...run.ways] });
  if (!run.wanted.includes(wanted)) run.wanted.push(wanted);
}
/** The words for a part that takes signs, a blank as ␣. Called by {@link walkSigns}, {@link stopLayout} and {@link spokenOf}. @example labelOf({ kind: 'text', text: ' a' }) // => '␣a' */
function labelOf({ kind, text, label, name }) {
  if (kind === 'text') return text.replaceAll(' ', '␣');
  return kind === 'set' ? label : name;
}
/** Whether a sign is one of a set; no sign, behind the end of a text, is none. Called by {@link endsOf}. @example isInSet({ ranges: [[48, 57]], isNot: false }, '7') // => true */
function isInSet({ ranges, isNot }, sign) {
  const code = sign?.codePointAt(0);
  return code !== undefined && ranges.some(([from, to]) => code >= from && code <= to) !== isNot;
}
/** Lists the places a text can have reached behind a part that takes signs, the farthest first; `<word>` takes any signs but a blank. Called by {@link walk}. */
function endsOf(part, at, { signs }) {
  if (part.kind === 'text') {
    const wanted = [...part.text];
    return wanted.every((sign, index) => signs[at + index] === sign) ? [at + wanted.length] : [];
  }
  if (part.kind === 'set') return isInSet(part, signs[at]) ? [at + 1] : [];
  const ends = [];
  for (let end = at; /^\S/.test(signs[end] ?? ''); end += 1) ends.unshift(end + 1);
  return ends;
}
/** Goes past a part that takes signs, or notes that the text stops there. Called by {@link walk}. */
function walkSigns(part, at, run, next) {
  const ends = endsOf(part, at, run);
  if (!ends.length) noteStop(run, at, `“${labelOf(part)}”`);
  return ends.some(end => goAlong(run, String(part.id), () => next(end)));
}
/** Goes through the parts of a row, one behind the other. Called by {@link walk}. */
function walkRow(part, index, at, run, next) {
  if (index === part.parts.length) return goAlong(run, `${part.id}-out`, () => next(at));
  const go = () => walk(part.parts[index], at, run, end => walkRow(part, index + 1, end, run, next));
  return index ? goAlong(run, `${part.id}-${index}`, go) : go();
}
/** Goes through a part as often as it may stand: once more first, then on. A round that takes nothing is no further round. Called by {@link walk}. */
function walkRepeat(part, count, at, run, next) {
  const again = () => walk(part.parts[0], at, run, end => (end > at || count < part.least) && walkRepeat(part, count + 1, end, run, next));
  if (count < part.most && goAlong(run, count ? `${part.id}-again` : `${part.id}-in`, again)) return true;
  return count >= part.least && goAlong(run, count ? `${part.id}-out` : `${part.id}-skip`, () => next(at));
}
/** Goes through one of the ways that stand for each other. Called by {@link walk}. */
const walkWay = (part, index, at, run, next) => goAlong(run, `${part.id}-${index}`, () => walk(part.parts[index], at, run, end => goAlong(run, `${part.id}-${index}-out`, () => next(end))));
/** Goes through the tracks of a rule. Called by {@link walk} and {@link travel}. */
const walkRule = ({ index, tree }, at, run, next) => goAlong(run, `r${index}`, () => walk(tree, at, run, end => goAlong(run, `r${index}-end`, () => next(end))));
/** Goes through one part of a grammar from a place of the text. Called by the walks above. @param next - What to do behind it, with the place reached; it answers whether the text got through. @throws When the text needs too many tries. */
function walk(part, at, run, next) {
  run.work -= 1;
  if (run.work < 0) refuse(TOO_MANY_TRIES);
  if (part.kind === 'row') return goAlong(run, String(part.id), () => walkRow(part, 0, at, run, next));
  if (part.kind === 'ways') return part.parts.some((_way, index) => walkWay(part, index, at, run, next));
  if (part.kind === 'repeat') return walkRepeat(part, 0, at, run, next);
  if (part.kind === 'rule') return goAlong(run, String(part.id), () => walkRule(run.rules.named.get(part.name), at, run, next));
  return walkSigns(part, at, run, next);
}
/**
 * Sends a text over the tracks.
 * Called by {@link checkSamples} for the samples of a record and, in a page, for what the reader types.
 * @param rules - The rules as {@link readRules} read them.
 * @param text - The text.
 * @returns `isThrough`, the `ways` it took, or as far as it got, and in `says` the sentence for the reader.
 * @throws When it needs too many tries.
 * @example travel(readRules([['yes', "'y' 'es'?"]]), 'no').says // => '“no” stops at its sign 1, “n”. There the tracks go on with “y”.'
 */
function travel(rules, text) {
  const run = { rules, signs: [...text], ways: [], work: READ_LIMITS.work, stop: -1, wanted: [], stopWays: [] };
  let isThrough = false;
  try {
    isThrough = walkRule(rules.named.get(rules.first), 0, run, at => {
      if (at === run.signs.length) return true;
      noteStop(run, at, 'the end');
      return false;
    });
  } catch { refuse(TOO_MANY_TRIES); } // The bound on tries, or a grammar that nests deeper than the stack.
  if (isThrough) return { isThrough, ways: run.ways, says: `“${text}” gets through to the end.` };
  const place = run.stop < run.signs.length ? `at its sign ${run.stop + 1}, “${run.signs[run.stop]}”` : 'behind its last sign';
  return { isThrough, ways: run.stopWays, says: `“${text}” stops ${place}. There the tracks go on with ${run.wanted.join(' or ')}.` };
}

// ---- Railroad Diagram: checks and drawing ----

/** Whether a part of a grammar can be passed without a sign. Called by {@link startsOf}. */
function canBeEmpty(part, rules, open = new Set()) {
  if (part.kind === 'repeat') return part.least === 0 || canBeEmpty(part.parts[0], rules, open);
  if (part.kind === 'row') return part.parts.every(inside => canBeEmpty(inside, rules, open));
  if (part.kind === 'ways') return part.parts.some(inside => canBeEmpty(inside, rules, open));
  if (part.kind !== 'rule' || open.has(part.name)) return false;
  return canBeEmpty(rules.named.get(part.name).tree, rules, new Set([...open, part.name]));
}
/** Lists the rules a part of a grammar can begin with, before it took a sign. Called by {@link checkRules}. */
function startsOf(part, rules) {
  if (part.kind === 'rule') return [part.name];
  if (part.kind === 'row') return part.parts.slice(0, part.parts.findIndex(inside => !canBeEmpty(inside, rules)) + 1 || part.parts.length).flatMap(inside => startsOf(inside, rules));
  return (part.parts ?? []).flatMap(inside => startsOf(inside, rules));
}
/** Whether a rule can come back to itself before it took a sign, so no text would ever end it. Called by {@link checkRules}. */
function beginsWithItself(name, rules) {
  const met = new Set(), waiting = startsOf(rules.named.get(name).tree, rules);
  for (const next of waiting) if (!met.has(next)) { met.add(next); waiting.push(...startsOf(rules.named.get(next).tree, rules)); }
  return met.has(name);
}
/** Reads the rules of a record and checks that they name each other. Called by {@link checkRailroad}. @returns The rules, or undefined when one cannot be read. */
function checkRules(rules, report) {
  let read;
  try { read = readRules(rules.map(({ name, is }) => [name, is])); } catch (error) { return void report.add(`rules[${error.rule}].is`, error.message); }
  const known = report.problems.length, named = new Set([rules[0].name, ...read.parts.filter(({ kind }) => kind === 'rule').map(({ name }) => name)]);
  for (const name of named) if (!read.named.has(name)) report.add('rules', `“${excerptOf(name)}” is no rule. Write its rule, or <${excerptOf(name)}> for any signs but a blank.`);
  rules.forEach(({ name }, index) => { if (!named.has(name)) report.add(`rules[${index}].name`, `no rule names “${name}”; take it out, or name it where it belongs.`); });
  if (read.parts.length > READ_LIMITS.nodes) report.add('rules', `have ${read.parts.length} parts; at most ${READ_LIMITS.nodes} fit into one figure. Leave out a rule and write <its-name> where it stands.`);
  if (report.problems.length > known) return undefined;
  rules.forEach(({ name }, index) => { if (beginsWithItself(name, read)) report.add(`rules[${index}].is`, 'begins with itself, so no text would ever get past it. Write one and then more of it, such as item (\',\' item)*.'); });
  return report.problems.length > known ? undefined : read;
}
/** Checks that every sample gets through, or stops, as its author says. Called by {@link checkRailroad}. */
function checkSamples(samples, rules, report) {
  samples.forEach(({ text, fits }, index) => {
    try {
      const { isThrough, says } = travel(rules, text);
      if (isThrough !== fits) report.add(`samples[${index}].fits`, `is ${fits}, but ${says} Correct the rule, or fits when the source does the same.`);
    } catch (error) { report.add(`samples[${index}].text`, `cannot be tried. ${error.message}`); }
  });
  if (!samples.some(({ fits }) => fits) || samples.every(({ fits }) => fits)) report.add('samples', 'need at least one text that fits and one that does not.');
}
/** A text in a sentence; one without a sign has no quotes to stand in. Called by {@link checkAgainstSource}. @example quotedText('') // => 'the empty text' */
const quotedText = text => text === '' ? 'the empty text' : `“${text.replaceAll('\t', '\\t')}”`;
/** Whether a regular expression is bound to both ends of a text, so it takes whole texts and nothing around them. Called by {@link againstLine}. @example isBound('^a$') // => true */
const isBound = source => source.startsWith('^') && /(?:^|[^\\])(?:\\\\)*\$$/.test(source);
/** The expressions of a line that a cited piece means: the one it is, or else those it holds whole, those it is a part of, or else the one that follows it (`LAST =` of `FIRST = /a/, LAST = /b/`). Called by {@link expressionsAt}. @returns All of them where the piece says nothing. @example expressionsMeantBy('/b/', [{ written: '/a/' }, { written: '/b/' }], 'A = /a/, B = /b/') // => [{ written: '/b/' }] */
function expressionsMeantBy(piece, found, line) {
  const has = squeezed(piece), named = [written => written === has, written => has.includes(written), written => written.includes(has)].map(isNamed => found.filter(({ written }) => isNamed(squeezed(written)))).find(({ length }) => length);
  if (named) return named;
  const behind = squeezed(line).split(has).slice(1).join(has), places = found.map(one => ({ one, at: behind.indexOf(squeezed(one.written)) })).filter(({ at }) => at !== -1);
  const next = places.toSorted((one, other) => one.at - other.at)[0];
  // A comma or a semicolon ends what the piece names.
  return next && !/[,;]/.test(behind.slice(0, next.at)) ? [next.one] : found;
}
/** The regular expressions a rule cites. Called by {@link againstLine}. @returns `found`, or `why` there is none to compare with. */
function expressionsAt({ path, line, has }, read) {
  const source = read.sourceOf(path), all = source.expressions()?.filter(one => one.line === line), shown = squeezed(source.shown[line - 1]);
  if (!all) return { why: `Codebook cannot read ${path}: its syntax has a mistake.` };
  // A file of another language has no syntax here, and may well hold an expression.
  if (!source.syntax()) return { why: `Codebook reads regular expressions of JavaScript and TypeScript only, so it does not compare the tracks with ${path}:${line}.` };
  if (!all.length) return { why: `Codebook finds no regular expression on ${path}:${line} to compare the tracks with.` };
  const found = expressionsMeantBy(has, all, source.raw[line - 1]);
  // What it takes could tell what the line hides.
  return found.every(({ written }) => shown.includes(squeezed(written))) ? { found } : { why: `A part of ${path}:${line} is hidden, so Codebook does not compare the tracks with it.` };
}
/** Says how the tracks and an expression differ. Called by {@link againstLine}. @returns `refusal` where the expression is all there is to the form, else `why` nobody can say here. */
function differenceWords({ difference: { text, isTakenByTracks }, isWhole, source }, place) {
  const [tracks, other] = isTakenByTracks ? ['take', 'does not'] : ['do not take', 'does'];
  return isWhole && isBound(source)
    ? { refusal: `the tracks ${tracks} ${quotedText(text)}, but the regular expression on ${place} ${other}.` }
    : { why: `The tracks ${tracks} ${quotedText(text)}, but the regular expression on ${place} by itself ${other}, so something else decides as well.` };
}
/**
 * Compares the tracks of a rule with the regular expression it cites. Where the cited piece names several, or a line holds several and the piece none, the tracks have to be those of each.
 * Called by {@link checkAgainstSource}.
 * @returns `isSame`, or `refusal` for tracks the expression proves wrong, or `why` nobody can say here; with `isOpen` where the piece leaves open which expression is meant, and with `takes(text)` where only signs such as 😀 tell the two apart.
 */
function againstLine(rule, rules, read) {
  const { found, why } = expressionsAt(rule, read), place = `${rule.path}:${rule.line}`;
  if (why) return { why };
  const treeOf = name => rules.named.get(name).tree, tracks = { name: rule.name, tree: treeOf(rule.name), treeOf, isInSet, endless: READ_LIMITS.endless };
  const compared = found.map(one => ({ ...one, ...comparedWith(tracks, one) })), [first] = compared;
  if (compared.every(({ isSame }) => isSame)) return { isSame: true };
  if (compared.length > 1) return { isOpen: true, why: `${place} holds ${compared.length} regular expressions, and “has” does not say which one the tracks show.` };
  return first.difference ? differenceWords(first, place) : { why: `The regular expression on ${place} ${first.undecided}.`, takes: first.takes };
}
/** Checks the samples with a sign such as 😀 by the expression itself, where it counts them otherwise than the tracks do. Called by {@link checkAgainstSource}. @example checkPairedSamples([{ text: '😀', fits: true }], () => false, 'a.ts:1', report) // notes "samples[0].fits: is true, but …" */
function checkPairedSamples(samples, takes, place, report) {
  samples.forEach(({ text, fits }, index) => {
    if (/[\u{10000}-\u{10ffff}]/u.test(text) && takes(text) !== fits) report.add(`samples[${index}].fits`, `is ${fits}, but the regular expression on ${place} ${fits ? 'does not take' : 'takes'} ${quotedText(text)}: it counts a sign such as “😀” as two. Correct fits, or take a sample without such a sign.`);
  });
}
/** Whether a rule cites only a part of the regular expression on its line, for which it stands: `\d+` of `/^\d+px$/`. Called by {@link checkAgainstSource}. */
const isPartOfLine = ({ path, line, has }, read) => read.sourceOf(path).expressions()?.some(one => one.line === line && one.written !== has && one.written.includes(has));
/** Whether a rule cites the line of the whole form without naming another expression there, so it stands for a part of that form. Called by {@link checkAgainstSource}. @example isPartOfWhole({ path: 'a.ts', line: 1, has: 'const ID' }, { path: 'a.ts', line: 1, has: 'const ID' }, read) // => true */
function isPartOfWhole(rule, whole, read) {
  if (rule.path !== whole.path || rule.line !== whole.line) return false;
  const [own, form] = [rule, whole].map(one => expressionsAt(one, read).found ?? []);
  return own.length !== 1 || form.includes(own[0]);
}
/**
 * Compares the tracks with the source: the whole form with the regular expression that defines it, and each further rule with the one it cites whole. The tracks of the whole form are what the chat read out of the source, unless that expression proves them, so they carry a “Reasoning”.
 * Called by {@link checkRailroad} once the samples hold.
 */
function checkAgainstSource({ rules: [whole, ...others], samples }, rules, read, report) {
  const { refusal, why, takes } = againstLine(whole, rules, read);
  if (takes) checkPairedSamples(samples, takes, `${whole.path}:${whole.line}`, report);
  if (refusal) report.add('rules', `${refusal} Correct the rules.`);
  else if (why && whole.inferred === undefined) report.add('rules[0].inferred', `is missing. ${why} Correct the rules, cite the line with the regular expression that defines the whole form, or write here what in the source takes these forms.`);
  others.forEach((rule, index) => {
    if (isPartOfWhole(rule, whole, read) || isPartOfLine(rule, read)) return;
    const found = againstLine(rule, rules, read);
    if (found.refusal) report.add(`rules[${index + 1}].is`, `${found.refusal} Correct the rule, or copy into “has” the part of the expression it stands for.`);
    else if (found.isOpen && rule.inferred === undefined) report.add(`rules[${index + 1}].has`, `is not enough. ${found.why} Copy the expression this rule stands for into “has”.`);
  });
}
/** Checks what the fields of a Railroad Diagram say together. Called once every field has its form. @example checkRailroad(record, read, report) */
function checkRailroad({ rules, samples }, read, report) {
  rules.forEach((rule, index) => checkCitation(rule, `rules[${index}]`, read, report));
  const names = new Set();
  rules.forEach(({ name }, index) => { if (names.has(name)) report.add(`rules[${index}].name`, `“${name}” stands twice.`); names.add(name); });
  const readable = checkRules(rules, report);
  if (readable) checkSamples(samples, readable, report);
  if (!report.problems.length) checkAgainstSource({ rules, samples }, readable, read, report);
}

/** The texts a grammar writes one behind the other, joined, so a hidden value in pieces is found like one in a sentence. Called for the kind's words ({@link READING_KINDS}). @example joinedTextsIn(readGrammar("'ab' 'cd'")) // => ['abcd'] */
function joinedTextsIn({ kind, parts = [], text }) {
  if (kind !== 'row') return kind === 'text' ? [text] : parts.flatMap(joinedTextsIn);
  return [parts.map(part => part.kind === 'text' ? part.text : '\n').join(''), ...parts.flatMap(joinedTextsIn)];
}
/** The measures of a track in pixels: the width of a sign, the height of a stop, the gap between two, the radius of a bend, the gap between ways, and the space of a number of times. */
const TRACK = { sign: 7.8, stop: 26, gap: 14, bend: 8, between: 12, times: 15 };
/** The room a figure is laid out for, each with the width of the page it belongs to: a phone, a column of the Wiki, a wide article. */
const TRACK_ROOMS = [['xr-narrow', 284], ['xr-middle', 460], ['xr-wide', 660]];
/** Draws a piece of track that lights when a text took this way. Called by the layouts below. */
const rail = (way, d) => draw('path', { class: 'xr-rail', 'data-way': way, d });
/** The path from one height to another and on to the right: down, up or straight. Called by the layouts below. @example bendTo(0, 0, 20) // => 'M0 0 q8 0 8 8 V12 q0 8 8 8' */
function bendTo(x, from, to) {
  const { bend } = TRACK, turn = to > from ? bend : -bend;
  return from === to ? `M${x} ${from} h${2 * bend}` : `M${x} ${from} q${bend} 0 ${bend} ${turn} V${to - turn} q0 ${turn} ${bend} ${turn}`;
}
/** The space beside ways and loops in which the track bends. */
const SIDE = 2 * TRACK.bend + 2;
/** Lays out a stop: a text, a set of signs, any word, or the name of a rule. Called by {@link layoutOf}. */
function stopLayout(part) {
  const label = labelOf(part), width = [...label].length * TRACK.sign + 20, half = TRACK.stop / 2;
  return {
    width, up: half, down: half, drop: 0,
    drawAt: (x, y) => [draw('g', { class: `xr-stop xr-stop-${part.kind}`, 'data-way': String(part.id) },
      draw('rect', { x, y: y - half, width, height: TRACK.stop, rx: part.kind === 'text' || part.kind === 'set' ? half : 3 }), draw('text', { x: x + width / 2, y: y + 4.5, 'text-anchor': 'middle' }, label))],
  };
}
/** Cuts a row into lines that fit the room. Called by {@link rowLayout}. */
function linesThatFit(boxes, room) {
  const lines = [];
  let width = Infinity;
  boxes.forEach((box, index) => {
    if (width + TRACK.gap + box.width > room) { lines.push({ boxes: [], width: -TRACK.gap, up: 0, down: 0 }); width = -TRACK.gap; }
    const line = lines.at(-1);
    width += TRACK.gap + box.width;
    line.boxes.push({ box, index });
    Object.assign(line, { width, up: Math.max(line.up, box.up), down: Math.max(line.down, box.down) });
  });
  return lines;
}
/** Lays out parts that stand one behind the other, in as many lines as the room asks for; the track leads from the end of a line back to the start of the next. Called by {@link layoutOf}. */
function rowLayout(part, room) {
  const { gap, bend, between } = TRACK, whole = part.parts.map(inside => layoutOf(inside, room));
  const isOneLine = whole.reduce((sum, box) => sum + box.width + gap, -gap) <= room;
  const lines = linesThatFit(isOneLine ? whole : part.parts.map(inside => layoutOf(inside, room - 4 * bend)), isOneLine ? room : room - 4 * bend);
  const side = isOneLine ? 0 : 2 * bend, width = Math.max(...lines.map(line => line.width)) + 2 * side;
  const heights = lines.map(() => 0);
  lines.forEach((line, index) => { if (index) heights[index] = heights[index - 1] + lines[index - 1].down + 2 * between + line.up; });
  const drawLine = (line, at, x, y) => {
    const height = y + heights[at];
    let left = x + side;
    return line.boxes.flatMap(({ box, index }, place) => {
      const start = left;
      left += box.width + gap;
      return [place ? rail(`${part.id}-${index}`, `M${start - gap} ${height} h${gap}`) : undefined, ...box.drawAt(start, height)];
    });
  };
  // From the end of a line down, back to the left, and down to the next.
  const drawTurn = (line, at, x, y) => {
    const height = y + heights[at], middle = height + line.down + between, end = x + side + line.width, next = y + heights[at + 1];
    return rail(`${part.id}-${lines[at + 1].boxes[0].index}`, `M${end} ${height} q${bend} 0 ${bend} ${bend} V${middle - bend} q0 ${bend} ${-bend} ${bend} H${x + side} q${-bend} 0 ${-bend} ${bend} V${next - bend} q0 ${bend} ${bend} ${bend}`);
  };
  const last = lines.at(-1), end = heights.at(-1);
  return {
    width, up: lines[0].up, down: end + last.down, drop: end,
    drawAt: (x, y) => [
      side ? rail(String(part.id), `M${x} ${y} h${side}`) : undefined,
      ...lines.flatMap((line, at) => [...drawLine(line, at, x, y), at < lines.length - 1 ? drawTurn(line, at, x, y) : undefined]),
      side + last.width < width ? rail(`${part.id}-out`, `M${x + side + last.width} ${y + end} H${x + width}`) : undefined,
    ],
  };
}
/** Lays out ways that stand for each other, one below the other. Called by {@link layoutOf}. */
function waysLayout(part, room) {
  const boxes = part.parts.map(inside => layoutOf(inside, room - 2 * SIDE)), width = Math.max(...boxes.map(box => box.width)) + 2 * SIDE, heights = [0];
  boxes.slice(1).forEach((box, index) => heights.push(heights[index] + boxes[index].down + TRACK.between + box.up));
  const drawWay = (box, index, x, y) => {
    const way = `${part.id}-${index}`, height = y + heights[index], end = height + box.drop, merge = x + width - 2 * TRACK.bend;
    return [rail(way, `${bendTo(x, y, height)} H${x + SIDE}`), ...box.drawAt(x + SIDE, height), rail(`${way}-out`, `M${x + SIDE + box.width} ${end} H${merge} ${bendTo(merge, end, y)}`)];
  };
  return { width, up: boxes[0].up, down: heights.at(-1) + boxes.at(-1).down, drop: 0, drawAt: (x, y) => boxes.flatMap((box, index) => drawWay(box, index, x, y)) };
}
/** The words for how often a part stands, where the track alone does not say it. Called by {@link repeatLayout} and {@link spokenOf}. @example timesOf({ least: 2, most: 4 }) // => '2 to 4 times' */
function timesOf({ least, most }) {
  if (least < 2 && (most === 1 || most === READ_LIMITS.endless)) return undefined;
  if (most === READ_LIMITS.endless) return `${least} times or more`;
  return least === most ? `${least} times` : `${least} to ${most} times`;
}
/** Lays out a part that may be passed or taken again: the way around it runs above, the way back below. Called by {@link layoutOf}. */
function repeatLayout(part, room) {
  const { bend, between, times } = TRACK, box = layoutOf(part.parts[0], room - 2 * SIDE), words = timesOf(part);
  const width = Math.max(box.width + 2 * SIDE, words ? words.length * 6.6 + 2 * SIDE : 0), doesLoop = part.most > 1, canPass = part.least === 0;
  const up = box.up + (canPass ? between + 2 : 0), down = box.down + (doesLoop ? between : 0) + (words ? times : 0);
  const drawLoop = (x, y) => {
    const from = x + SIDE + box.width, back = y + box.down + between, middle = x + SIDE + box.width / 2;
    const d = `M${from} ${y + box.drop} q${bend} 0 ${bend} ${bend} V${back - bend} q0 ${bend} ${-bend} ${bend} H${x + SIDE} q${-bend} 0 ${-bend} ${-bend} V${y + bend} q0 ${-bend} ${bend} ${-bend} M${middle + 4} ${back - 4} l-6 4 l6 4`;
    return [rail(`${part.id}-again`, d), words && draw('text', { class: 'xr-times', x: middle, y: back + times, 'text-anchor': 'middle' }, words)];
  };
  return {
    width, up, down, drop: 0,
    drawAt: (x, y) => [
      canPass ? rail(`${part.id}-skip`, `${bendTo(x, y, y - up)} H${x + width - 2 * bend} ${bendTo(x + width - 2 * bend, y - up, y)}`) : undefined,
      rail(`${part.id}-in`, `M${x} ${y} H${x + SIDE}`), ...box.drawAt(x + SIDE, y),
      rail(`${part.id}-out`, box.drop ? `M${x + SIDE + box.width} ${y + box.drop} H${x + width - 2 * bend} ${bendTo(x + width - 2 * bend, y + box.drop, y)}` : `M${x + SIDE + box.width} ${y} H${x + width}`),
      ...(doesLoop ? drawLoop(x, y) : []),
    ],
  };
}
/**
 * Lays out a part of a grammar in a room.
 * Called by {@link drawnTracks} for each rule and room, and by the layouts for what stands inside.
 * @returns `width`, `up` and `down` from the line it is entered on, `drop` to the line it is left on, and `drawAt`, which draws it from a point.
 */
function layoutOf(part, room) {
  if (part.kind === 'row') return rowLayout(part, room);
  if (part.kind === 'ways') return waysLayout(part, room);
  return part.kind === 'repeat' ? repeatLayout(part, room) : stopLayout(part);
}
/** Says how often a part stands. Called by {@link spokenOf}. @example oftenOf({ least: 0, most: 1 }) // => 'optionally' */
function oftenOf(part) {
  if (timesOf(part)) return timesOf(part);
  if (part.most === 1) return 'optionally';
  return part.least ? 'once or more' : 'any number of times';
}
/** Says a part of a grammar in words, for a reader who does not see the tracks. Called by {@link drawRailroad}. @example spokenOf({ kind: 'repeat', least: 0, most: 1, parts: [{ kind: 'text', text: '-' }] }) // => 'optionally “-”' */
function spokenOf(part) {
  const inside = part.parts?.map(spokenOf);
  if (part.kind === 'row') return inside.join(', then ');
  if (part.kind === 'ways') return `either ${inside.join(', or ')}`;
  if (part.kind === 'repeat') return `${oftenOf(part)} ${inside[0]}`;
  if (part.kind === 'text') return `“${part.text}”`;
  return part.kind === 'set' ? `one sign of ${labelOf(part)}` : labelOf(part);
}
/** Draws the tracks of one rule for each room; rooms in which they look the same share one drawing. Called by {@link drawRailroad}. */
function drawnTracks({ tree, index }) {
  const drawings = [];
  for (const [name, room] of TRACK_ROOMS) {
    const box = layoutOf(tree, room - 32), key = `${box.width} ${box.up} ${box.down}`;
    if (drawings.at(-1)?.key === key) drawings.at(-1).names.push(name);
    else drawings.push({ key, names: [name], box });
  }
  return drawings.map(({ names, box }) => {
    const width = Math.ceil(box.width + 32), height = Math.ceil(box.up + box.down + 9), line = box.up + 3, end = line + box.drop;
    return element('div', { class: `xp-scroll xr-tracks ${names.join(' ')}` }, draw('svg', { viewBox: `0 0 ${width} ${height}`, width, height, 'aria-hidden': 'true' },
      rail(`r${index}`, `M2 ${line - 8} v16 M2 ${line} H16`), ...box.drawAt(16, line), rail(`r${index}-end`, `M${16 + box.width} ${end} H${width - 2} M${width - 2} ${end - 8} v16`)));
  });
}
/** Draws a Railroad Diagram: the tracks of each rule beside the line that defines it, the samples, and the field in which the reader tries a text. Called for its records. @example drawRailroad(record, read) */
function drawRailroad({ rules, samples }, read) {
  const written = rules.map(({ name, is }) => [name, is]), { named } = readRules(written);
  return [
    draw('div', { 'data-rules': JSON.stringify(written) }, rules.map(rule => element('div', { class: 'xr-rule' },
      element('p', {}, element('b', {}, wrappable(rule.name)), rule.text === undefined ? undefined : `: ${rule.text}`, ' ', element('span', { class: 'xp-at' }, placeLink(read, rule))),
      reasoningOf(rule), drawnTracks(named.get(rule.name)), element('p', { class: 'sr-only' }, `${rule.name}: ${spokenOf(named.get(rule.name).tree)}.`)))),
    element('p', { class: 'xr-samples' }, samples.map(({ text, fits }, index) => element('span', { class: 'xr-sample' }, element('span', { class: 'xr-sample-text', 'data-press': true, 'data-go': index }, element('code', {}, text)), fits ? ' fits' : ' does not fit'))),
    draw('label', { class: 'xr-try-text', 'data-control': true, hidden: true }, element('span', {}, 'Try a text'), draw('input', { type: 'text', 'data-text': true, maxlength: READ_LIMITS.sample, autocomplete: 'off', spellcheck: 'false' })),
    draw('p', { class: 'xr-verdict', 'data-verdict': true }),
  ];
}

// ---- The page script: it changes attributes of what is printed and builds nothing from a text ----

/** Makes a printed text answer to a press by mouse and by keyboard, and keeps it a part of its line, which a button is not. Called by the operations below. @example pressable(word, () => show(0)) */
function pressable(text, press) {
  text.setAttribute('role', 'button');
  text.tabIndex = 0;
  text.addEventListener('click', press);
  text.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    // A key that is held is one press.
    if (!event.repeat) press();
  });
}
/** The links a printed part belongs to, the closest first. Called by {@link operateLinks}. @example linksOf(part) // => [1, 0] */
const linksOf = part => part.dataset.litBy.split(' ').map(Number);
/** Whether each link of a figure has its words and at least one part, and no part another link. Called by {@link operateLinks}. */
function isLinkedWhole(figure, words, parts) {
  const held = new Set(parts.flatMap(linksOf));
  return holdsParts(figure, ['[data-said]']) && isCounted(words, 'go') && words.length === held.size && words.every((_word, index) => held.has(index));
}
/**
 * Lights what belongs together: the words of a link and its pieces of code, or a step and its lines. A press keeps it lit, a second press puts it out; the mouse over a part lights it for as long as it stays.
 * Called by {@link startReading} for Linked Highlighting and Pseudocode.
 * @returns Whether the printed figure is one the script may operate.
 */
function operateLinks(figure) {
  const words = [...figure.querySelectorAll('[data-press]')], parts = [...figure.querySelectorAll('[data-lit-by]')], only = figure.querySelector('[data-only]');
  if (!isLinkedWhole(figure, words, parts)) return false;
  const said = figure.querySelector('[data-said]');
  let chosen = words.findIndex(word => word.classList.contains('xp-lit')), pointed = -1;
  const show = () => {
    const lit = pointed === -1 ? chosen : pointed;
    words.forEach((word, index) => { word.classList.toggle('xp-lit', index === lit); word.setAttribute('aria-pressed', String(index === chosen)); });
    for (const part of parts) part.classList.toggle('xp-lit', linksOf(part).includes(lit));
  };
  const choose = index => {
    chosen = chosen === index ? -1 : index;
    show();
    said.textContent = chosen === -1 ? 'Nothing is lit.' : words[index].dataset.says;
  };
  const point = (part, index) => {
    part.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') { pointed = index; show(); } });
    part.addEventListener('pointerleave', () => { pointed = -1; show(); });
  };
  words.forEach((word, index) => { pressable(word, () => choose(index)); point(word, index); });
  if (only) operateOnlySteps(figure, only, said);
  else for (const part of parts) { part.addEventListener('click', () => choose(linksOf(part)[0])); point(part, linksOf(part)[0]); }
  show();
  return true;
}
/** Shows the steps of Pseudocode with their lines or alone; the lines of the pressed step stay. Called by {@link operateLinks}. */
function operateOnlySteps(figure, button, said) {
  const list = figure.querySelector('.xr-steps');
  button.setAttribute('aria-pressed', 'false');
  button.addEventListener('click', () => {
    const isOnly = list.classList.toggle('xr-only');
    button.setAttribute('aria-pressed', String(isOnly));
    said.textContent = isOnly ? 'Only the steps are shown; press a step for its lines.' : 'The steps are shown with their lines.';
  });
}
/** Opens and closes what stands behind a word: every word starts closed. Called by {@link startReading} for Details on Demand and Type Expansion. @returns Whether the printed figure is one the script may operate. */
function operateOpeners(figure) {
  const words = [...figure.querySelectorAll('[data-press]')], panels = words.map((_word, index) => figure.querySelectorAll(`[data-panel="${index}"]`));
  const isWhole = panels.every(found => found.length === 1) && figure.querySelectorAll('[data-panel]').length === words.length;
  if (!isWhole || !holdsParts(figure, ['[data-said]']) || !isCounted(words, 'go')) return false;
  words.forEach((word, index) => {
    const [panel] = panels[index];
    const show = isOpen => { panel.hidden = !isOpen; word.setAttribute('aria-expanded', String(isOpen)); };
    pressable(word, () => {
      show(panel.hidden);
      figure.querySelector('[data-said]').textContent = `${word.textContent} is ${panel.hidden ? 'closed' : 'open'}.`;
    });
    show(false);
  });
  return true;
}
/** Shows the code with the names alone, with the main calls or whole. Called by {@link startReading}. @returns Whether the printed figure is one the script may operate. */
function operateLevels(figure) {
  const buttons = [...figure.querySelectorAll('button[data-level]')], lines = [...figure.querySelectorAll('[data-from]')], gaps = [...figure.querySelectorAll('[data-gap]')];
  const isLevel = value => ['1', '2', '3'].includes(value);
  if (!holdsParts(figure, ['[data-said]', '[data-count]', 'button[data-level="1"]', 'button[data-level="2"]', 'button[data-level="3"]']) || !lines.length || !lines.every(({ dataset }) => isLevel(dataset.from)) || !gaps.every(({ dataset }) => isLevel(dataset.gap))) return false;
  const show = level => {
    for (const line of lines) line.hidden = Number(line.dataset.from) > level;
    for (const gap of gaps) gap.hidden = Number(gap.dataset.gap) !== level;
    for (const button of buttons) button.setAttribute('aria-pressed', String(Number(button.dataset.level) === level));
    figure.querySelector('[data-count]').textContent = `${lines.filter(line => !line.hidden).length} of ${lines.length} lines`;
  };
  for (const button of buttons) button.addEventListener('click', () => {
    show(Number(button.dataset.level));
    figure.querySelector('[data-said]').textContent = button.dataset.says;
  });
  show(1);
  return true;
}
/** Takes a filled step out again and asks for it: the pressed piece answers at once with its reason, and the right one fills the step. Called by {@link operateAnswers} for each step that is asked. */
function askForStep(blank, said) {
  const answer = blank.querySelector('[data-answer]'), reason = blank.querySelector('[data-reason]'), choices = [...blank.querySelectorAll('button[data-option]')];
  answer.hidden = true;
  for (const choice of choices) choice.addEventListener('click', () => {
    if (!answer.hidden) return;
    const isRight = 'right' in choice.dataset;
    choice.classList.add(isRight ? 'xr-right' : 'xr-wrong');
    answer.hidden = !isRight;
    reason.textContent = isRight ? '' : choice.dataset.says;
    if (isRight) for (const other of choices) other.setAttribute('aria-disabled', 'true');
    said.textContent = choice.dataset.says;
  });
}
/** Asks for the steps an example leaves to the reader. Nothing of an answer is kept. Called by {@link startReading}. @returns Whether the printed figure is one the script may operate. */
function operateAnswers(figure) {
  const blanks = [...figure.querySelectorAll('[data-blank]')];
  const isWhole = blanks.length > 0 && blanks.every(blank => holdsParts(blank, ['[data-answer]', '[data-reason]', 'button[data-right]']) && blank.querySelectorAll('button[data-option]').length > 1);
  if (!isWhole || !holdsParts(figure, ['[data-said]'])) return false;
  for (const blank of blanks) askForStep(blank, figure.querySelector('[data-said]'));
  return true;
}
/** Lists the ways a text can take through one part of a grammar. Called by {@link waysThrough}. */
function waysOfPart({ id, kind, parts = [] }) {
  if (kind === 'repeat') return ['in', 'again', 'skip', 'out'].map(way => `${id}-${way}`);
  return [String(id), `${id}-out`, ...parts.flatMap((_part, index) => [`${id}-${index}`, `${id}-${index}-out`])];
}
/** Lists the ways a text can take through the tracks. Called by {@link operateTracks}, which operates only tracks its grammar has. */
const waysThrough = ({ named, parts }) => new Set([...[...named.values()].flatMap(({ index }) => [`r${index}`, `r${index}-end`]), ...parts.flatMap(waysOfPart)]);
/** Sends what the reader types, or a pressed sample, over the tracks and lights the way it took. Called by {@link startReading}. @returns Whether the printed figure is one the script may operate. */
function operateTracks(figure) {
  const texts = [...figure.querySelectorAll('[data-press]')], drawnWays = [...figure.querySelectorAll('[data-way]')];
  if (!holdsParts(figure, ['[data-rules]', 'input[data-text]', '[data-verdict]', '[data-said]']) || !isCounted(texts, 'go')) return false;
  const rules = readRules(JSON.parse(figure.querySelector('[data-rules]').dataset.rules)), known = waysThrough(rules), input = figure.querySelector('input[data-text]');
  if (!drawnWays.length || !drawnWays.every(({ dataset }) => known.has(dataset.way))) return false;
  const answerTo = text => {
    if (text === '') return { ways: [], says: '' };
    try { return travel(rules, text); } catch (error) { return { ways: [], says: error.message }; }
  };
  const show = () => {
    const { ways, says } = answerTo(input.value), lit = new Set(ways);
    for (const way of drawnWays) way.classList.toggle('xp-lit', lit.has(way.dataset.way));
    for (const part of ['[data-verdict]', '[data-said]']) figure.querySelector(part).textContent = says;
  };
  for (const button of texts.map(toButton)) button.addEventListener('click', () => { input.value = button.textContent; show(); });
  input.addEventListener('input', show);
  return true;
}
/** Starts one figure: it says that it is live and shows its controls once its operation took it over; one that cannot be taken over, or fails to start, stays as printed. Called by {@link startReading}. */
function startFigure(figure, operate) {
  try {
    if (!operate || !operate(figure)) return;
    figure.dataset.live = '';
    figure.querySelectorAll('[data-control]').forEach(control => { control.hidden = false; });
  } catch { delete figure.dataset.live; }
}
/**
 * Makes the figures of this family operable. One whose printed form is not what its kind needs stays as printed, whole and readable, and one that fails to start stops no other.
 * Runs once at the end of a page that has one, as the last line of this family’s script.
 * @param root - The document.
 * @example startReading(document)
 */
function startReading(root) {
  const operations = new Map([['linked-highlighting', operateLinks], ['pseudocode', operateLinks], ['details-on-demand', operateOpeners], ['type-expansion', operateOpeners], ['variable-level-of-detail', operateLevels], ['faded-worked-example', operateAnswers], ['railroad-diagram', operateTracks]]);
  root.querySelectorAll('figure[data-explainer]').forEach(figure => startFigure(figure, operations.get(figure.dataset.explainer)));
}
/** Every function of the page script, each written so that it needs only the others of this list, {@link pageLines} and the page. */
const PAGE_FUNCTIONS = [
  isCounted, holdsParts, toButton, pressable, isLinkedWhole, operateLinks, operateOnlySteps, operateOpeners, operateLevels, askForStep, operateAnswers,
  refuse, timesIn, grammarPartOf, signSetOf, signRangeOf, grammarPartsOf, readWays, readRow, readRepeated, readOne, readGrammar, readRules,
  goAlong, noteStop, labelOf, isInSet, endsOf, walkSigns, walkRow, walkRepeat, walk, travel, waysOfPart, operateTracks, startFigure, startReading,
];
/** The constants and the short functions of the page script, each as a line of code. Called by the `script` of {@link READING}. */
const pageLines = () => [
  ...Object.entries({ READ_LIMITS, REPEATS, SIGN_SETS, UNSEEN_SIGNS, TOO_MANY_TRIES }).map(([name, value]) => `const ${name} = ${JSON.stringify(value)};`),
  `const GRAMMAR_PART = ${String(GRAMMAR_PART)};`,
  ...Object.entries({ linksOf, waysThrough, isNextSign, numberedParts, walkRule, walkWay }).map(([name, value]) => `const ${name} = ${String(value)};`),
];
/** The style of this family, on top of the one every figure shares. Its own classes begin with `xr-`, so it meets no other family's on a page that has both. */
const READING_STYLES = `
.wiki-article .codebook-explainer .xr-told{margin:.4rem 0 .8rem;font-size:1.05rem;line-height:1.9}.xr-word{border-bottom:2px dotted var(--link);border-radius:2px;padding:.05rem .1rem;-webkit-box-decoration-break:clone;box-decoration-break:clone}[data-live] :is(.xr-word,.xr-piece){cursor:pointer}[data-live] .xr-word:hover{background:var(--panel-2)}
.codebook-explainer [role=button]:focus-visible{outline:2px solid var(--link);outline-offset:2px}.xr-word[aria-expanded=true]{border-bottom-style:solid;background:var(--lit)}
.xr-piece{border-bottom:1px dotted var(--muted)}.codebook-explainer :is(.xr-word,.xr-piece).xp-lit{border-bottom:2px solid var(--link);background:color-mix(in srgb,var(--link) 26%,transparent)}.xr-linked-why .xp-why{display:inline}
.xr-steps .xr-beside{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);gap:0 1rem;align-items:start;padding:.35rem 0;border-top:1px solid var(--border)}.codebook-explainer .xr-beside .xp-code{margin:0;padding:.1rem 0}.xr-beside .xp-line{padding-left:2.7rem}.xr-beside .xp-line::before{width:2rem}.xr-beside .xr-saying{margin:0}.codebook-explainer .xr-beside.xp-lit{box-shadow:inset 3px 0 var(--link)}
.xr-saying{padding-left:.5rem}.xr-in-1{padding-left:1.6rem}.xr-in-2{padding-left:2.7rem}.xr-in-3{padding-left:3.8rem}.xr-in-4{padding-left:4.9rem}[data-live] .xr-saying .xp-press{cursor:pointer}.wiki-article .codebook-explainer .xr-left-out>p{font-size:.8rem;font-style:italic;color:var(--muted)}.xr-left-out .xp-line{color:var(--muted)}.codebook-explainer .xr-saying .xp-press.xp-lit{background:none}.xr-beside.xp-lit .xp-mark{background:var(--link);color:var(--bg)}
.xr-only .xr-beside:not(.xp-lit) .xp-code,.xr-only .xr-left-out{display:none}
.xr-detail{margin:.4rem 0;padding:.1rem 0 .2rem .9rem;border-left:3px solid var(--link)}.codebook-explainer .xr-detail p{margin:.15rem 0}
.xr-named{font-weight:600}.xr-sentence{display:block;padding:0 .7rem .35rem 3.3rem;font:.875rem/1.45 system-ui,sans-serif;white-space:normal;color:var(--text)}.xr-gap{white-space:nowrap;font-weight:400;font-size:.75rem;color:var(--muted)}.xr-levels [aria-pressed=true],.xp-bar [data-only][aria-pressed=true]{border-color:var(--link);background:var(--lit)}
.xr-levels{flex-wrap:wrap}.xr-levels [data-count]{color:var(--muted);font-size:.8rem}
.wiki-article .codebook-explainer .xr-type p{margin:0}.xr-field-row{padding:.25rem 0;border-top:1px solid var(--border)}.xr-type code{overflow-wrap:anywhere}.xr-type i{font-size:.8rem;color:var(--muted)}.wiki-article .codebook-explainer .xr-type-name{margin:.2rem 0 .3rem}.xr-off code{text-decoration:line-through;color:var(--muted)}.xr-opened{margin:.3rem 0 .2rem;padding-left:.8rem;border-left:3px solid var(--link)}.wiki-article .codebook-explainer .xr-field-note{margin:.1rem 0 0 1rem}
.xr-examples>li{margin:0 0 1rem}.codebook-explainer .xr-example-name i{font-size:.8rem;color:var(--muted)}.xr-worked{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr);gap:.1rem 1rem;align-items:baseline;padding:.35rem 0;border-top:1px solid var(--border)}.xr-worked code{overflow-wrap:anywhere}.xr-worked-why{display:block}.wiki-article .codebook-explainer .xr-choices{display:grid;gap:.3rem;justify-items:start;margin:0}.xr-worked>:is([data-answer],.xr-choices){grid-column:2}
.xr-choices:not([hidden])+[data-answer]>code{display:none}.xr-choices button{position:relative;max-width:100%;padding-left:1.7rem;text-align:left}.xr-choices button::before{position:absolute;left:.5rem}.xr-choices .xr-right{border-color:var(--current);background:color-mix(in srgb,var(--current) 14%,transparent)}.xr-choices .xr-right::before{content:"✓";color:var(--current);font-weight:700}.xr-choices .xr-wrong{border-color:var(--changed)}.xr-choices .xr-wrong::before{content:"✗";color:var(--changed);font-weight:700}.xr-choices [aria-disabled=true]:not(.xr-right){color:var(--muted);cursor:default}[data-reason]:empty{display:none}
.xr-rule{margin:.4rem 0 .9rem}.xr-tracks{display:none;margin-top:.3rem}.xr-tracks svg{display:block}.xr-rail{fill:none;stroke:var(--muted);stroke-width:1.5}.xr-stop rect{fill:var(--panel);stroke:var(--muted)}.xr-stop text{fill:var(--text);font:13px ui-monospace,Menlo,Consolas,monospace}.xr-stop:is(.xr-stop-any,.xr-stop-rule) rect{fill:var(--panel-2)}.xr-stop-any text{font-style:italic}.xr-times{fill:var(--muted);font:11.5px system-ui,sans-serif}
.codebook-explainer .xr-rail.xp-lit{background:none;stroke:var(--link);stroke-width:3.5}.codebook-explainer .xr-stop.xp-lit{background:none}.xr-stop.xp-lit rect{fill:var(--link);stroke:var(--link)}.xr-stop.xp-lit text{fill:var(--bg)}
.xr-samples{display:flex;flex-wrap:wrap;gap:.3rem 1.2rem;align-items:baseline;color:var(--muted);font-size:.8rem}.xr-samples code{color:var(--text)}.xr-samples button{padding:.1rem .5rem}.xr-try-text{display:flex;align-items:center;gap:.7rem;font-weight:600}.xr-try-text input{flex:1;max-width:22rem;min-width:0;padding:.25rem .5rem;border:1px solid var(--border);border-radius:6px;background:var(--panel);font:.875rem ui-monospace,Menlo,Consolas,monospace}.xr-try-text input:focus-visible{outline:2px solid var(--link);outline-offset:2px}.wiki-article .codebook-explainer .xr-verdict{min-height:1.5em;white-space:pre-wrap;overflow-wrap:anywhere}
@container (max-width:30rem){.xr-tracks.xr-narrow{display:block}}@container (min-width:30.01rem) and (max-width:43rem){.xr-tracks.xr-middle{display:block}}@container (min-width:43.01rem){.xr-tracks.xr-wide{display:block}}
@container (max-width:36rem){.xr-steps .xr-beside,.xr-worked{grid-template-columns:minmax(0,1fr)}.xr-worked>:is([data-answer],.xr-choices){grid-column:1}}
@media print{.codebook-explainer .xr-opened[hidden]:not(.xr-again),.codebook-explainer .xr-detail[hidden]{display:block!important}}
`.trim();

// ---- The family ----

/** Checks a number of a place, counted from 1. Used in {@link READING_KINDS}. @example ordinal(0, 'nth', report) // notes "nth: must be a whole number, counted from 1." */
const ordinal = (value, place, report) => { if (!Number.isSafeInteger(value) || value < 1) report.add(place, 'must be a whole number, counted from 1.'); };
/** Checks a yes or no. Used in {@link READING_KINDS}. @example yesOrNo('yes', 'fits', report) // notes "fits: must be true or false." */
const yesOrNo = (value, place, report) => { if (typeof value !== 'boolean') report.add(place, 'must be true or false.'); };
/** Checks a sample: a text of one line, as the field of the figure takes it. Used in {@link READING_KINDS}. @example sampleText('a\nb', 'text', report) // notes "text: must be a text of one line, as the reader can type it." */
const sampleText = (value, place, report) => {
  textOf(READ_LIMITS.sample)(value, place, report);
  if (/[\r\n]/.test(value)) report.add(place, 'must be a text of one line, as the reader can type it.');
};
/** Ends the drawing of a kind with the sentence for a page without its script and the place where the script speaks. Used in {@link READING_KINDS}. */
const withEnd = drawBody => (record, read) => [...drawBody(record, read), ...drawnEnd()];
/** A line of a file the record names once, and what the chat says of it. */
const LINE_OF_CODE = { line: lineNumber, has: textOf(TEXT_LIMITS.piece) };
/** The kinds of this family by their name on the Explainer Pattern page. */
const READING_KINDS = new Map([
  ['linked-highlighting', {
    fields: { text: textOf(TEXT_LIMITS.text), code: SHOWN_CODE, links: listOf(1, ANY_NUMBER, { words: textOf(TEXT_LIMITS.text), pieces: listOf(1, ANY_NUMBER, { ...LINE_OF_CODE, nth: optional(ordinal) }), ...INFERRED_FIELD }) },
    check: checkLinkedHighlighting, draw: withEnd(drawLinkedHighlighting),
  }],
  ['pseudocode', {
    fields: { code: SHOWN_CODE, steps: listOf(1, ANY_NUMBER, { ...LINE_OF_CODE, endLine: optional(lineNumber), text: textOf(TEXT_LIMITS.text), ...INFERRED_FIELD }) },
    check: checkPseudocode, draw: withEnd(drawPseudocode),
  }],
  ['details-on-demand', {
    fields: { text: textOf(TEXT_LIMITS.text), details: listOf(1, ANY_NUMBER, { words: textOf(TEXT_LIMITS.text), ...CITED_FIELDS, endLine: optional(lineNumber), text: optional(textOf(TEXT_LIMITS.text)), ...INFERRED_FIELD }) },
    check: checkDetailsOnDemand, draw: withEnd(drawDetailsOnDemand),
  }],
  ['variable-level-of-detail', {
    fields: { code: SHOWN_CODE, parts: listOf(1, ANY_NUMBER, { ...LINE_OF_CODE, text: textOf(TEXT_LIMITS.text), ...INFERRED_FIELD }) },
    check: checkVariableLevel, draw: withEnd(drawVariableLevel),
  }],
  ['type-expansion', {
    fields: { declarations: listOf(1, ANY_NUMBER, CITED_FIELDS), notes: optional(listOf(1, ANY_NUMBER, { type: textOf(TEXT_LIMITS.name), field: textOf(TEXT_LIMITS.name), text: textOf(TEXT_LIMITS.text), ...INFERRED_FIELD })) },
    check: checkTypeExpansion, draw: withEnd(drawTypeExpansion), filesOf: filesOfTypes,
  }],
  ['faded-worked-example', {
    fields: { steps: listForm(1, ANY_NUMBER, textOf(TEXT_LIMITS.text)), examples: listOf(2, ANY_NUMBER, { title: textOf(TEXT_LIMITS.title), lines: listOf(1, ANY_NUMBER, { ...CITED_FIELDS, why: textOf(TEXT_LIMITS.text), ...INFERRED_FIELD }) }) },
    check: checkFadedExample, draw: withEnd(drawFadedExample),
  }],
  ['railroad-diagram', {
    fields: { rules: listOf(1, ANY_NUMBER, { name: identifier, is: textOf(READ_LIMITS.grammar), ...CITED_FIELDS, text: optional(textOf(TEXT_LIMITS.text)), ...INFERRED_FIELD }), samples: listOf(2, ANY_NUMBER, { text: sampleText, fits: yesOrNo }) },
    wordsOf: ({ rules }) => rules.flatMap(({ is }) => joinedTextsIn(readGrammar(is))).join('\n'),
    check: checkRailroad, draw: withEnd(drawRailroad),
  }],
]);
/** The family as `explainer-families.mjs` lists it. */
export const READING = {
  module: 'explainer-reading.mjs', reference: 'explainer-reading.md', since: 3,
  kinds: READING_KINDS, styles: READING_STYLES, script: () => pageScriptOf(pageLines(), PAGE_FUNCTIONS, 'startReading(document);'),
};
